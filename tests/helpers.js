import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ADMIN = { email: 'admin@test.local', password: 'AdminPass123!', name: 'Test Admin' };

export async function startServer(env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'krikbuzz-test-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: '0',
      DB_PATH: path.join(dir, 'test.sqlite'),
      JWT_SECRET: 'test-secret-do-not-use-in-production',
      ADMIN_EMAIL: ADMIN.email,
      ADMIN_PASSWORD: ADMIN.password,
      DISABLE_SIMULATOR: '1',
      SERVE_STATIC: '0',
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.setEncoding('utf8');

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Server did not start in time.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 15000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/http:\/\/localhost:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}).\nstdout: ${stdout}\nstderr: ${stderr}`));
    });
  });

  const base = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  async function stop() {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch { /* temp folder cleanup is best effort on Windows */ }
  }

  return { base, wsBase, port, child, stop, logs: () => ({ stdout, stderr }) };
}

export async function api(base, route, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

export async function signup(base, name, email, password = 'Password123!') {
  const res = await api(base, '/api/auth/signup', { method: 'POST', body: { name, email, password } });
  if (res.status !== 201) throw new Error(`signup failed (${res.status}): ${JSON.stringify(res.data)}`);
  return res.data;
}

export function openSocket(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const messages = [];
  const waiters = [];
  let closed = false;

  ws.on('message', (raw) => {
    let message;
    try { message = JSON.parse(String(raw)); } catch { return; }
    messages.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  ws.on('close', () => { closed = true; });
  ws.on('error', () => { /* close follows */ });

  function waitFor(predicate, timeoutMs = 3000) {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for WebSocket message. Received: ${JSON.stringify(messages.map((m) => ({ type: m.type, seq: m.seq })))}`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }

  function waitForCount(predicate, count, timeoutMs = 3000) {
    const matching = () => messages.filter(predicate);
    if (matching().length >= count) return Promise.resolve(matching());
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = () => {
        if (matching().length >= count) { resolve(matching()); return; }
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timed out waiting for ${count} messages. Got ${matching().length}.`));
          return;
        }
        setTimeout(poll, 15);
      };
      poll();
    });
  }

  function opened() {
    if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket did not open')), 3000);
      ws.once('open', () => { clearTimeout(timer); resolve(); });
      ws.once('close', () => { clearTimeout(timer); resolve(); });
    });
  }

  return { ws, messages, waitFor, waitForCount, opened, isClosed: () => closed, close: () => { try { ws.close(); } catch { /* ignore */ } } };
}

export async function adminLogin(base) {
  const res = await api(base, '/api/auth/signup', { method: 'POST', body: ADMIN });
  if (res.status === 201) return res.data.token;
  const login = await api(base, '/api/auth/login', { method: 'POST', body: { email: ADMIN.email, password: ADMIN.password } });
  if (login.status !== 200) throw new Error(`admin login failed (${login.status}): ${JSON.stringify(login.data)}`);
  return login.data.token;
}

export async function simulateBall(base, token, ball) {
  const res = await api(base, '/api/matches/demo/simulate', { method: 'POST', token, body: ball });
  if (res.status !== 201) throw new Error(`simulate failed (${res.status}): ${JSON.stringify(res.data)}`);
  return res.data.ball;
}
