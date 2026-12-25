import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, adminLogin, signup } from './helpers.js';

let srv;

before(async () => {
  srv = await startServer({
    LOGIN_RATE_LIMIT: '3',
    SIGNUP_RATE_LIMIT: '2',
    ASK_RATE_LIMIT: '2',
  });
});

after(async () => {
  await srv.stop();
});

test('ops: health stays exact, status and metrics expose live checks', async () => {
  const health = await api(srv.base, '/api/health');
  assert.deepEqual(health.data, { status: 'ok' });

  const status = await api(srv.base, '/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.status, 'ok');
  assert.equal(status.data.db, 'ok');
  assert.equal(status.data.ai.engine, 'krikbuzz-ai');
  assert.equal(status.data.simulator.enabled, false);
  assert.equal(typeof status.data.uptimeSec, 'number');
  assert.equal(status.data.realtime.transport, 'memory');

  const metrics = await api(srv.base, '/api/metrics');
  assert.equal(metrics.status, 200);
  assert.ok(metrics.data.requests.total >= 2);
  assert.ok(metrics.data.requests.byStatus['2xx'] >= 2);
  assert.equal(typeof metrics.data.requests.avgLatencyMs, 'number');
  assert.ok(metrics.data.db.matches >= 1);
  assert.equal(metrics.data.ai.engine, 'krikbuzz-ai');
});

test('ops: request id and security headers are set on responses', async () => {
  const response = await fetch(`${srv.base}/api/health`, { headers: { 'X-Request-Id': 'my-check-42' } });
  assert.equal(response.headers.get('x-request-id'), 'my-check-42');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');

  const unsafe = await fetch(`${srv.base}/api/health`, { headers: { 'X-Request-Id': 'bad id with spaces' } });
  const generated = unsafe.headers.get('x-request-id');
  assert.ok(generated && generated !== 'my-check-42');
  assert.match(generated, /^[A-Za-z0-9-]{8,64}$/);
});

test('ops: login, signup and ask are rate limited with 429 and Retry-After', async () => {
  // Signup budget is 2: admin + one fan succeed, the next signup is blocked.
  const adminToken = await adminLogin(srv.base);
  assert.ok(adminToken);
  const fan = await signup(srv.base, 'Ops Fan', 'ops@test.local');
  assert.ok(fan.token);
  const blockedSignup = await fetch(`${srv.base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Third', email: 'third@test.local', password: 'Password123!' })
  });
  assert.equal(blockedSignup.status, 429);
  assert.ok(Number(blockedSignup.headers.get('retry-after')) >= 1);

  // Login budget is 3 per email: three wrong tries, then even the right password is blocked.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const wrong = await api(srv.base, '/api/auth/login', { method: 'POST', body: { email: 'ops@test.local', password: 'WrongPass123!' } });
    assert.equal(wrong.status, 401);
  }
  const blockedLogin = await api(srv.base, '/api/auth/login', { method: 'POST', body: { email: 'ops@test.local', password: 'Password123!' } });
  assert.equal(blockedLogin.status, 429);

  // Ask budget is 2 per IP.
  const first = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'What is the score?' } });
  assert.equal(first.status, 200);
  const second = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'Who is bowling?' } });
  assert.equal(second.status, 200);
  const third = await fetch(`${srv.base}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is the score?' })
  });
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get('retry-after')) >= 1);
});

async function postJson(base, route, body, extraHeaders = {}) {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body)
  });
}

test('ops: rate limits follow the forwarded client IP only behind a trusted proxy', async () => {
  const trusted = await startServer({ TRUST_PROXY: '1', ASK_RATE_LIMIT: '1' });
  try {
    const first = await postJson(trusted.base, '/api/matches/demo/ask', { question: 'What is the score?' }, { 'X-Forwarded-For': '203.0.113.10' });
    assert.equal(first.status, 200);

    // The same forwarded client shares one bucket, even from a different proxy socket.
    const sameClient = await postJson(trusted.base, '/api/matches/demo/ask', { question: 'What is the score?' }, { 'X-Forwarded-For': '203.0.113.10' });
    assert.equal(sameClient.status, 429);
    assert.ok(Number(sameClient.headers.get('retry-after')) >= 1);

    // A different forwarded client gets its own bucket.
    const otherClient = await postJson(trusted.base, '/api/matches/demo/ask', { question: 'Who is bowling?' }, { 'X-Forwarded-For': '203.0.113.11' });
    assert.equal(otherClient.status, 200);
  } finally {
    await trusted.stop();
  }

  const direct = await startServer({ ASK_RATE_LIMIT: '1' });
  try {
    // Without TRUST_PROXY the header is ignored, so a spoofed address cannot get a fresh bucket.
    const first = await postJson(direct.base, '/api/matches/demo/ask', { question: 'What is the score?' }, { 'X-Forwarded-For': '198.51.100.1' });
    assert.equal(first.status, 200);
    const spoofed = await postJson(direct.base, '/api/matches/demo/ask', { question: 'What is the score?' }, { 'X-Forwarded-For': '198.51.100.2' });
    assert.equal(spoofed.status, 429);
  } finally {
    await direct.stop();
  }
});
