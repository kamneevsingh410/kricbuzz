import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { db } from './db.js';
import * as store from './store.js';
import * as ai from './ai.js';
import * as icc from './icc.js';

const SECRET = process.env.JWT_SECRET || 'development-only-change-me';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@krikbuzz.local').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10000;
const CHAT_MAX_LENGTH = 400;
const RATE_LIMITS = {
  login: { max: Math.max(1, Number(process.env.LOGIN_RATE_LIMIT || 10)), windowMs: 60_000 },
  signup: { max: Math.max(1, Number(process.env.SIGNUP_RATE_LIMIT || 20)), windowMs: 10 * 60_000 },
  ask: { max: Math.max(1, Number(process.env.ASK_RATE_LIMIT || 30)), windowMs: 60_000 },
};

// Behind a reverse proxy, client IPs come from X-Forwarded-For. Only trust that header when
// TRUST_PROXY names the proxy (hop count, IP/CIDR list, or express keywords such as "loopback").
function parseTrustProxy(raw) {
  const value = String(raw ?? '').trim();
  if (!value || /^(false|0|off|no)$/i.test(value)) return false;
  if (/^(true|on|yes)$/i.test(value)) return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// Express resolves req.ip from X-Forwarded-For only for trusted hops. Normalise IPv4-mapped IPv6.
function clientIp(req) {
  const raw = String(req.ip || req.socket?.remoteAddress || '');
  return raw.replace(/^::ffff:/i, '');
}

export function createApp({
  bus,
  events,
  staticDir = null,
  getRealtime = () => ({ clients: 0, rooms: 0, peak: 0 }),
  getSimulator = () => ({ enabled: false }),
} = {}) {
  const app = express();
  const rateBuckets = new Map(); // "bucket:key" -> [timestamps]

  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  app.use(cors({ exposedHeaders: ['X-Request-Id', 'Retry-After'] }));

  const metrics = {
    requests: 0,
    statuses: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
    latencyMs: 0,
    wsPeak: 0,
  };

  if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
    console.warn('[auth] JWT_SECRET is not set. Set a long random secret in production.');
  }

  // Request id, light security headers and one structured access log line per API call.
  app.use((req, res, next) => {
    const incoming = String(req.headers['x-request-id'] || '').trim();
    const requestId = /^[A-Za-z0-9._-]{1,64}$/.test(incoming) ? incoming : randomUUID();
    req.id = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    const isApi = req.path.startsWith('/api');
    const started = process.hrtime.bigint();
    if (isApi) metrics.requests += 1;
    res.on('finish', () => {
      if (!isApi) return;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const bucket = `${Math.floor(res.statusCode / 100)}xx`;
      if (metrics.statuses[bucket] !== undefined) metrics.statuses[bucket] += 1;
      metrics.latencyMs += ms;
      if (req.path !== '/api/metrics') {
        console.log(JSON.stringify({
          t: new Date().toISOString(),
          level: res.statusCode >= 500 ? 'error' : 'info',
          reqId: requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ms: Math.round(ms * 10) / 10,
        }));
      }
    });
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  function takeRateLimit(bucket, key) {
    const rule = RATE_LIMITS[bucket];
    const fullKey = `${bucket}:${key}`;
    const now = Date.now();
    const list = (rateBuckets.get(fullKey) || []).filter((at) => now - at < rule.windowMs);
    if (list.length >= rule.max) {
      const retryAfter = Math.max(1, Math.ceil((rule.windowMs - (now - list[0])) / 1000));
      rateBuckets.set(fullKey, list);
      return { allowed: false, retryAfter };
    }
    list.push(now);
    rateBuckets.set(fullKey, list);
    if (rateBuckets.size > 5000) {
      for (const [entryKey, slots] of rateBuckets) {
        if (!slots.length || now - slots[slots.length - 1] > 10 * 60_000) rateBuckets.delete(entryKey);
      }
    }
    return { allowed: true };
  }

  function rejectRateLimit(res, rule) {
    res.setHeader('Retry-After', String(rule.retryAfter));
    return res.status(429).json({ error: `Too many requests. Try again in ${rule.retryAfter} seconds.` });
  }

  function signToken(user) {
    return jwt.sign({ id: user.id, email: user.email, role: user.role, name: user.name }, SECRET, { expiresIn: '7d' });
  }

  function auth(req, res, next) {
    const header = String(req.headers.authorization || '');
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    try {
      const payload = jwt.verify(token, SECRET);
      const user = db.prepare('SELECT id, email, name, role FROM users WHERE id=?').get(payload.id);
      if (!user) return res.status(401).json({ error: 'Authentication required.' });
      req.user = { id: Number(user.id), email: user.email, name: user.name, role: user.role };
      return next();
    } catch {
      return res.status(401).json({ error: 'Authentication required.' });
    }
  }

  function adminOnly(req, res, next) {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
    return next();
  }

  function requireMatch(req, res, next) {
    const match = store.getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    req.match = match;
    return next();
  }

  // --------------------------------------------------------------- health/API
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  // ---------------------------------------------------------------- auth API
  app.post('/api/auth/signup', asyncRoute(async (req, res) => {
    const limit = takeRateLimit('signup', clientIp(req));
    if (!limit.allowed) return rejectRateLimit(res, limit);
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!EMAIL_RE.test(email) || email.length > 200) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (password.length < 8 || password.length > 200) return res.status(400).json({ error: 'Password must be 8-200 characters.' });
    if (name.length < 1 || name.length > 60) return res.status(400).json({ error: 'Enter your name (1-60 characters).' });
    if (email === ADMIN_EMAIL && password !== ADMIN_PASSWORD) {
      return res.status(403).json({ error: 'This email is reserved for the match administrator.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const role = email === ADMIN_EMAIL ? 'admin' : 'fan';
    try {
      const info = db.prepare('INSERT INTO users(email, password_hash, name, role) VALUES (?,?,?,?)').run(email, passwordHash, name, role);
      const user = db.prepare('SELECT id, email, name, role FROM users WHERE id=?').get(Number(info.lastInsertRowid));
      return res.status(201).json({ token: signToken(user), user });
    } catch (error) {
      if (String(error?.code || '').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: 'An account with this email already exists.' });
      throw error;
    }
  }));

  app.post('/api/auth/login', asyncRoute(async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const limit = takeRateLimit('login', `${clientIp(req)}:${email}`);
    if (!limit.allowed) return rejectRateLimit(res, limit);
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }
    const safeUser = { id: Number(user.id), email: user.email, name: user.name, role: user.role };
    return res.json({ token: signToken(safeUser), user: safeUser });
  }));

  // --------------------------------------------------------------- match API
  app.get('/api/matches', (_req, res) => {
    res.json({ matches: store.listMatches() });
  });

  app.get('/api/matches/:id/balls', requireMatch, (req, res) => {
    const raw = Number(req.query.since ?? 0);
    const since = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
    res.json({ balls: store.getBallsAfter(req.params.id, since) });
  });

  app.get('/api/matches/:id/summaries', requireMatch, (req, res) => {
    res.json({ summaries: store.getSummaries(req.params.id, 10) });
  });

  app.get('/api/matches/:id/predictions/me', auth, requireMatch, (req, res) => {
    res.json({ predictions: store.getUserPredictions(req.params.id, req.user.id) });
  });

  app.post('/api/matches/:id/predictions', auth, requireMatch, (req, res) => {
    const prediction = store.createPrediction(req.params.id, req.user.id, req.body || {});
    res.status(201).json({ ok: true, prediction });
  });

  app.get('/api/matches/:id/leaderboard', requireMatch, (req, res) => {
    res.json({ leaderboard: store.getLeaderboard(req.params.id, 50) });
  });

  // --------------------------------------------------------- ICC live wire API
  app.get('/api/icc/matches', asyncRoute(async (_req, res) => {
    try {
      const data = await icc.getLiveMatches();
      res.json(data);
    } catch (error) {
      console.error('[icc] live feed request failed:', error.message);
      res.status(502).json({ matches: [], error: 'Live cricket feed is unavailable.' });
    }
  }));

  // Our own scorecard page reads batting, bowling and extras from the match summary.
  app.get('/api/icc/matches/:id/scorecard', asyncRoute(async (req, res) => {
    try {
      const data = await icc.getScorecard(req.params.id);
      res.json(data);
    } catch (error) {
      const status = error.status || 502;
      console.error('[icc] scorecard request failed:', error.message);
      res.status(status).json({ error: error.message || 'Scorecard is unavailable right now.' });
    }
  }));

  // ----------------------------------------------------------------- chat API
  const chatAttempts = new Map(); // userId -> [{ id, at }]
  let chatSlotId = 0;

  function recentAttempts(userId, now) {
    const list = (chatAttempts.get(userId) || []).filter((slot) => now - slot.at < RATE_LIMIT_WINDOW_MS);
    chatAttempts.set(userId, list);
    if (chatAttempts.size > 5000) {
      for (const [key, slots] of chatAttempts) {
        if (!slots.length || now - slots[slots.length - 1].at > RATE_LIMIT_WINDOW_MS) chatAttempts.delete(key);
      }
    }
    return list;
  }

  app.get('/api/matches/:id/chat', requireMatch, (req, res) => {
    res.json({ messages: store.getChat(req.params.id, 50) });
  });

  app.post('/api/matches/:id/chat', auth, requireMatch, asyncRoute(async (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    if (!text || text.length > CHAT_MAX_LENGTH) {
      return res.status(400).json({ error: `Message must be 1-${CHAT_MAX_LENGTH} characters.` });
    }

    const now = Date.now();
    const attempts = recentAttempts(req.user.id, now);
    if (attempts.length >= RATE_LIMIT_MAX) {
      return res.status(429).json({ error: 'Rate limit: 5 messages per 10 seconds.' });
    }
    // Reserve the slot before awaiting moderation so concurrent requests cannot bypass the limit.
    const slot = { id: ++chatSlotId, at: now };
    attempts.push(slot);

    let moderation;
    try {
      moderation = await ai.moderateMessage(text);
    } catch {
      moderation = { allowed: false, reason: 'Message blocked by moderation.' };
    }
    if (!moderation.allowed) {
      // Blocked messages do not use up the fan's rate limit.
      const current = chatAttempts.get(req.user.id);
      const index = current ? current.indexOf(slot) : -1;
      if (index >= 0) current.splice(index, 1);
      return res.status(422).json({ error: moderation.reason || 'Message blocked by moderation.' });
    }

    const message = store.addChat(req.params.id, req.user, text);
    await bus.publish(req.params.id, { type: 'chat', message });
    return res.status(201).json({ message });
  }));

  // ------------------------------------------------------------- ask / AI API
  app.post('/api/matches/:id/ask', requireMatch, asyncRoute(async (req, res) => {
    const limit = takeRateLimit('ask', clientIp(req));
    if (!limit.allowed) return rejectRateLimit(res, limit);
    const question = String(req.body?.question ?? '').trim();
    if (!question || question.length > 500) {
      return res.status(400).json({ error: 'Enter a question (maximum 500 characters).' });
    }
    const facts = store.getFacts(req.params.id);
    const answer = await ai.askWithGroundedData(question, facts);
    return res.json({ answer });
  }));

  app.get('/api/ai/status', (_req, res) => {
    res.json(ai.aiStatus());
  });

  // ---------------------------------------------------- admin: ball injection
  app.post('/api/matches/:id/simulate', auth, adminOnly, requireMatch, (req, res) => {
    const body = req.body || {};
    const payload = {
      innings: body.innings,
      over_no: body.over_no ?? body.over,
      ball_no: body.ball_no ?? body.ball,
      batter: body.batter,
      bowler: body.bowler,
      runs: body.runs,
      extras: body.extras,
      extra_type: body.extra_type,
      is_wicket: body.is_wicket,
      wicket_type: body.wicket_type,
    };
    const created = events.createBallAndPublish(req.params.id, payload);
    res.status(201).json({ ball: created.ball, score: created.score });
  });

  // ------------------------------------------------------------ status/metrics
  app.get('/api/status', (_req, res) => {
    let dbOk = false;
    try { db.prepare('SELECT 1').get(); dbOk = true; } catch { dbOk = false; }
    const realtime = getRealtime();
    res.json({
      status: dbOk ? 'ok' : 'degraded',
      uptimeSec: Math.round(process.uptime()),
      db: dbOk ? 'ok' : 'error',
      ai: ai.aiStatus(),
      simulator: getSimulator(),
      realtime: { clients: realtime.clients, rooms: realtime.rooms, transport: process.env.REDIS_URL ? 'redis' : 'memory' },
    });
  });

  app.get('/api/metrics', (_req, res) => {
    let counts = { matches: 0, balls: 0, users: 0, chat: 0 };
    try {
      counts = {
        matches: Number(db.prepare('SELECT COUNT(*) AS n FROM matches').get().n),
        balls: Number(db.prepare('SELECT COUNT(*) AS n FROM balls').get().n),
        users: Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n),
        chat: Number(db.prepare('SELECT COUNT(*) AS n FROM chat').get().n),
      };
    } catch { /* keep zeros when the database is unavailable */ }
    const realtime = getRealtime();
    res.json({
      uptimeSec: Math.round(process.uptime()),
      requests: {
        total: metrics.requests,
        byStatus: metrics.statuses,
        avgLatencyMs: metrics.requests ? Number((metrics.latencyMs / metrics.requests).toFixed(2)) : 0,
      },
      realtime: { clients: realtime.clients, peakClients: realtime.peak ?? metrics.wsPeak, rooms: realtime.rooms },
      ai: ai.aiStatus(),
      db: counts,
    });
  });

  // ------------------------------------------------------------ static frontend
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

  if (staticDir && fs.existsSync(path.join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, {
      index: false,
      maxAge: '1h',
      setHeaders(res, filePath) {
        if (/[\\/]sw\.js$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      },
    }));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      if (req.path === '/ws' || req.path.startsWith('/api')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, _next) => {
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
    if (error instanceof store.HttpError) return res.status(error.status).json({ error: error.message });
    console.error(`[api] ${req.id || '-'}`, error);
    return res.status(500).json({ error: 'Internal server error.', requestId: req.id });
  });

  return { app, metrics };
}
