import 'dotenv/config';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ensureDemoMatch } from './db.js';
import * as store from './store.js';
import * as ai from './ai.js';
import { createBus } from './bus.js';
import { createEvents } from './events.js';
import { startSimulator } from './simulator.js';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);
const SIM_INTERVAL_MS = Number(process.env.SIM_INTERVAL_MS || 2500);
const SIM_OVERS = Number(process.env.SIM_OVERS || 6);

ensureDemoMatch(SIM_OVERS);

const bus = await createBus();
const events = createEvents({ bus });
ai.warmup();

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
  metrics.wsPeak = Math.max(metrics.wsPeak, wss.clients.size);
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

// ------------------------------------------------------------- the simulator
const simulatorEnabled = process.env.DISABLE_SIMULATOR !== '1';
if (simulatorEnabled) {
  simulator = startSimulator({
    matchId: 'demo',
    events,
    intervalMs: SIM_INTERVAL_MS,
    maxOvers: SIM_OVERS,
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
