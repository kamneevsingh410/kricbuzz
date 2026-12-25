import 'dotenv/config';
<<<<<<< HEAD
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ensureDemoMatch } from './db.js';
=======
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, ensureDemoMatch } from './db.js';
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
import * as store from './store.js';
import * as ai from './ai.js';
import { createBus } from './bus.js';
import { createEvents } from './events.js';
import { startSimulator } from './simulator.js';
<<<<<<< HEAD
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);
const SIM_INTERVAL_MS = Number(process.env.SIM_INTERVAL_MS || 2500);
const SIM_OVERS = Number(process.env.SIM_OVERS || 6);

ensureDemoMatch(SIM_OVERS);
=======

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);
const SECRET = process.env.JWT_SECRET || 'development-only-change-me';
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
  console.warn('[auth] JWT_SECRET is not set. Set a long random secret in production.');
}
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@krikbuzz.local').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10000;
const CHAT_MAX_LENGTH = 400;

ensureDemoMatch();
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e

const bus = await createBus();
const events = createEvents({ bus });
ai.warmup();

<<<<<<< HEAD
const distDir = path.resolve(__dirname, '../dist');
const serveStatic = process.env.SERVE_STATIC !== '0' && fs.existsSync(path.join(distDir, 'index.html'));

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const rooms = new Map(); // matchId -> Set<ws>
const subscriptions = new Map(); // matchId -> Promise
let simulator = null;

const { app, metrics } = createApp({
  bus,
  events,
  staticDir: serveStatic ? distDir : null,
  getRealtime: () => ({ clients: wss.clients.size, rooms: rooms.size, peak: metrics.wsPeak }),
  getSimulator: () => (simulator ? { enabled: true, intervalMs: simulator.interval, maxOvers: simulator.maxOvers } : { enabled: false }),
});
const server = createServer(app);

// --------------------------------------------------------------- WebSocket hub
=======
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '64kb' }));

// ------------------------------------------------------------------- helpers
function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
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

// ----------------------------------------------------------------- auth API
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.post('/api/auth/signup', asyncRoute(async (req, res) => {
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
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }
  const safeUser = { id: Number(user.id), email: user.email, name: user.name, role: user.role };
  return res.json({ token: signToken(safeUser), user: safeUser });
}));

// ---------------------------------------------------------------- match API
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

// ----------------------------------------------------- admin: ball injection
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

// ----------------------------------------------------------- WebSocket hub
const rooms = new Map(); // matchId -> Set<ws>
const subscriptions = new Map(); // matchId -> Promise

>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
function addClient(matchId, ws) {
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  rooms.get(matchId).add(ws);
}

function removeClient(matchId, ws) {
  const room = rooms.get(matchId);
  if (!room) return;
  room.delete(ws);
  if (!room.size) rooms.delete(matchId);
}

function safeSend(ws, payload) {
  if (ws.readyState !== 1) return;
  if (ws.bufferedAmount > 1_000_000) {
    // Slow consumer: drop it instead of buffering without limit.
    try { ws.terminate(); } catch { /* ignore */ }
    return;
  }
  try { ws.send(payload); } catch { /* socket closed mid-send */ }
}

function deliver(matchId, message) {
  const room = rooms.get(matchId);
  if (!room || !room.size) return;
  const payloadText = JSON.stringify(message);
  for (const ws of room) {
    const replay = ws._kbReplay;
    if (replay && replay.active) {
      replay.buffer.push(message);
      continue;
    }
    safeSend(ws, payloadText);
  }
}

function ensureSubscribed(matchId) {
  let pending = subscriptions.get(matchId);
  if (!pending) {
    pending = Promise.resolve(bus.subscribe(matchId, (message) => deliver(matchId, message)))
      .catch((error) => {
        subscriptions.delete(matchId);
        throw error;
      });
    subscriptions.set(matchId, pending);
  }
  return pending;
}

server.on('upgrade', (request, socket, head) => {
  let url;
  try { url = new URL(request.url, 'http://localhost'); } catch { socket.destroy(); return; }
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
});

wss.on('connection', async (ws, request) => {
  let url;
  try { url = new URL(request.url, 'http://localhost'); } catch { ws.close(1008, 'Bad request'); return; }
  const matchId = url.searchParams.get('matchId') || 'demo';
  const rawSince = Number(url.searchParams.get('since') ?? 0);
  const since = Number.isFinite(rawSince) ? Math.max(0, Math.floor(rawSince)) : 0;

  if (!store.getMatch(matchId)) {
    ws.close(4404, 'Match not found');
    return;
  }

  ws.isAlive = true;
<<<<<<< HEAD
  metrics.wsPeak = Math.max(metrics.wsPeak, wss.clients.size);
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
  ws.on('pong', () => { ws.isAlive = true; });
  const replay = { active: true, buffer: [], maxSeq: since };
  ws._kbReplay = replay;
  const cleanup = () => {
    ws._kbReplay = null;
    removeClient(matchId, ws);
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);

  try {
    // 1. Subscribe and buffer live events first, so no event can slip between replay and live.
    await ensureSubscribed(matchId);
    if (ws.readyState !== 1) return;
    addClient(matchId, ws);

    // 2. Replay every stored ball after the client's last seq, in order.
    const missed = store.getBallsAfter(matchId, since);
    for (const ball of missed) {
      replay.maxSeq = Math.max(replay.maxSeq, Number(ball.seq));
      safeSend(ws, JSON.stringify(ball));
    }

    // 3. Flush events that arrived during replay, dropping balls already replayed.
    const buffered = replay.buffer;
    replay.buffer = [];
    for (const message of buffered) {
      if (message?.type === 'ball') {
        const seq = Number(message.seq);
        if (seq <= replay.maxSeq) continue;
        replay.maxSeq = seq;
      }
      safeSend(ws, JSON.stringify(message));
    }

    replay.active = false;
    safeSend(ws, JSON.stringify({ type: 'ready', matchId, seq: replay.maxSeq }));
  } catch (error) {
    replay.active = false;
    replay.buffer = [];
    console.error('[ws] replay failed:', error.message);
  }
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch { /* ignore */ }
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000);
heartbeat.unref?.();

<<<<<<< HEAD
// ------------------------------------------------------------- the simulator
=======
// ----------------------------------------------------------- static frontend
const distDir = path.resolve(__dirname, '../dist');
const serveStatic = process.env.SERVE_STATIC !== '0' && fs.existsSync(path.join(distDir, 'index.html'));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

if (serveStatic) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    if (req.path === '/ws' || req.path.startsWith('/api')) return next();
    return res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

// eslint-disable-next-line no-unused-vars
app.use((error, _req, res, _next) => {
  if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
  if (error instanceof store.HttpError) return res.status(error.status).json({ error: error.message });
  console.error('[api]', error);
  return res.status(500).json({ error: 'Internal server error.' });
});

// ------------------------------------------------------------- the simulator
let simulator = null;
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
const simulatorEnabled = process.env.DISABLE_SIMULATOR !== '1';
if (simulatorEnabled) {
  simulator = startSimulator({
    matchId: 'demo',
    events,
<<<<<<< HEAD
    intervalMs: SIM_INTERVAL_MS,
    maxOvers: SIM_OVERS,
=======
    intervalMs: Number(process.env.SIM_INTERVAL_MS || 2500),
    maxOvers: Number(process.env.SIM_OVERS || 6),
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
  });
}

server.listen(PORT, () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : PORT;
  console.log(`Krikbuzz API listening on http://localhost:${actualPort}`);
  if (simulator) console.log(`[simulator] demo match live: one ball every ${simulator.interval}ms, ${simulator.maxOvers} overs per innings`);
});

// -------------------------------------------------------------- shutdown
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  simulator?.stop();
  clearInterval(heartbeat);
  for (const ws of wss.clients) {
    try { ws.close(1001, 'Server shutting down'); } catch { /* ignore */ }
  }
  wss.close();
  await Promise.allSettled([bus.close(), ai.shutdownAi()]);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
