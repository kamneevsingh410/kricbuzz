import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, adminLogin, simulateBall, openSocket } from './helpers.js';

let srv;
let adminToken;

before(async () => {
  srv = await startServer();
  adminToken = await adminLogin(srv.base);
});

after(async () => {
  await srv.stop();
});

test('M3 realtime: replay missed balls in order, then deliver live balls within 1 second', async () => {
  for (let index = 1; index <= 3; index += 1) {
    await simulateBall(srv.base, adminToken, { innings: 1, over_no: 0, ball_no: index, batter: 'Live Batter', bowler: 'Live Bowler', runs: 1 });
  }

  const first = openSocket(`${srv.wsBase}/ws?matchId=demo&since=0`);
  await first.opened();
  await first.waitFor((msg) => msg.type === 'ready', 2000);
  const replayed = first.messages.filter((msg) => msg.type === 'ball');
  assert.deepEqual(replayed.map((msg) => msg.seq), [1, 2, 3], 'stored balls replay in seq order');
  assert.ok(replayed.every((msg) => msg.type === 'ball' && Number.isInteger(msg.seq)));

  const liveStart = Date.now();
  await simulateBall(srv.base, adminToken, { innings: 1, over_no: 0, ball_no: 4, batter: 'Live Batter', bowler: 'Live Bowler', runs: 2 });
  const live = await first.waitFor((msg) => msg.type === 'ball' && msg.seq === 4, 1000);
  assert.ok(Date.now() - liveStart < 1000, `live ball arrived in ${Date.now() - liveStart}ms`);
  assert.equal(live.type, 'ball');
  assert.equal(live.runs, 2);
  first.close();

  // Disconnect while two balls are bowled, then reconnect with the last seq.
  await simulateBall(srv.base, adminToken, { innings: 1, over_no: 0, ball_no: 5, batter: 'Live Batter', bowler: 'Live Bowler', runs: 1 });
  await simulateBall(srv.base, adminToken, { innings: 1, over_no: 0, ball_no: 6, batter: 'Live Batter', bowler: 'Live Bowler', runs: 1 });

  const second = openSocket(`${srv.wsBase}/ws?matchId=demo&since=4`);
  await second.opened();
  await second.waitFor((msg) => msg.type === 'ready', 2000);
  const missed = second.messages.filter((msg) => msg.type === 'ball');
  assert.deepEqual(missed.map((msg) => msg.seq), [5, 6], 'only missed balls replay, in order');

  await simulateBall(srv.base, adminToken, { innings: 1, over_no: 1, ball_no: 1, batter: 'Live Batter', bowler: 'Live Bowler', runs: 4 });
  await second.waitFor((msg) => msg.type === 'ball' && msg.seq === 7, 1000);
  const ordered = second.messages.filter((msg) => msg.type === 'ball').map((msg) => msg.seq);
  assert.deepEqual(ordered, [5, 6, 7], 'missed balls arrive before live ones, without duplicates');
  second.close();

  // Commentary arrives as a separate event and is stored on the ball.
  const commentary = await second.waitFor((msg) => msg.type === 'commentary' && msg.seq === 7, 3000).catch(() => null);
  assert.ok(commentary, 'commentary event is broadcast');
  assert.equal(typeof commentary.commentary, 'string');
  assert.ok(commentary.commentary.includes('Live Batter'));

  const stored = await api(srv.base, '/api/matches/demo/balls?since=6');
  assert.equal(stored.data.balls.length, 1);
  assert.equal(stored.data.balls[0].seq, 7);
});

test('M3 realtime: 50 concurrent fans get every ball within one second', async () => {
  const first = await api(srv.base, '/api/matches/demo/balls?since=0');
  const lastSeq = first.data.balls.reduce((max, ball) => Math.max(max, ball.seq), 0);
  const nextSeq = lastSeq + 1;

  const clients = [];
  for (let index = 0; index < 50; index += 1) {
    const client = openSocket(`${srv.wsBase}/ws?matchId=demo&since=${lastSeq}`);
    clients.push(client);
  }
  await Promise.all(clients.map((client) => client.opened()));
  await Promise.all(clients.map((client) => client.waitFor((msg) => msg.type === 'ready', 4000)));

  const started = Date.now();
  await simulateBall(srv.base, adminToken, { innings: 1, over_no: 1, ball_no: 2, batter: 'Fan Favourite', bowler: 'Live Bowler', runs: 6 });
  await Promise.all(clients.map((client) => client.waitFor((msg) => msg.type === 'ball' && msg.seq === nextSeq, 1000)));
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `all 50 fans received ball #${nextSeq} in ${elapsed}ms`);
  for (const client of clients) client.close();
});

test('M3 realtime edge: unknown match closes with 4404 and a bad since value still replays in order', async () => {
  const bad = openSocket(`${srv.wsBase}/ws?matchId=nope&since=0`);
  const closeCode = await new Promise((resolve) => bad.ws.on('close', resolve));
  assert.equal(closeCode, 4404);

  const client = openSocket(`${srv.wsBase}/ws?matchId=demo&since=not-a-number`);
  await client.opened();
  const ready = await client.waitFor((msg) => msg.type === 'ready', 2000);
  assert.ok(Number.isInteger(ready.seq) && ready.seq >= 0);
  const seqs = client.messages.filter((msg) => msg.type === 'ball').map((msg) => msg.seq);
  assert.ok(seqs.length >= 1, 'stored balls replay from seq 0');
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(seqs).size, seqs.length, 'no duplicate balls');
  client.close();
});

test('demo simulator: always live (ball every 3 seconds or faster), innings summary with 3 highlights, loops innings', async () => {
  const simSrv = await startServer({ DISABLE_SIMULATOR: '0', SIM_INTERVAL_MS: '200', SIM_OVERS: '1' });
  try {
    const client = openSocket(`${simSrv.wsBase}/ws?matchId=demo&since=0`);
    await client.opened();
    const firstStart = Date.now();
    const firstBall = await client.waitFor((msg) => msg.type === 'ball', 2000);
    assert.ok(Date.now() - firstStart < 3000, 'first simulated ball is live quickly');
    const t1 = Date.now();
    const secondBall = await client.waitFor((msg) => msg.type === 'ball' && msg.seq > firstBall.seq, 3000);
    assert.ok(Date.now() - t1 < 3000, 'next ball arrives within 3 seconds');
    assert.ok(secondBall.seq > firstBall.seq, 'seq increases');
    assert.equal(firstBall.type, 'ball');

    const summaryEvent = await client.waitFor((msg) => msg.type === 'summary', 10000);
    assert.equal(summaryEvent.highlights.length, 3, 'innings summary has exactly 3 highlights');
    assert.equal(typeof summaryEvent.summary, 'string');
    assert.ok(summaryEvent.highlights.every((line) => typeof line === 'string' && line.length > 0));

    const stored = await api(simSrv.base, '/api/matches/demo/summaries');
    assert.ok(stored.data.summaries.length >= 1, 'summary is persisted');

    const nextInnings = await client.waitFor((msg) => msg.type === 'ball' && msg.innings >= 2, 5000);
    assert.ok(nextInnings.innings >= 2, 'simulator starts the next innings and keeps looping');

    const balls = await api(simSrv.base, '/api/matches/demo/balls?since=0');
    assert.ok(balls.data.balls.length >= 7, 'balls keep accumulating across innings');
    client.close();
  } finally {
    await simSrv.stop();
  }
});
<<<<<<< HEAD

test('chase result: a result event is broadcast once when the second innings reaches the target', async () => {
  const before = await api(srv.base, '/api/matches/demo/balls?since=0');
  const lastSeq = before.data.balls.reduce((max, ball) => Math.max(max, ball.seq), 0);
  const client = openSocket(`${srv.wsBase}/ws?matchId=demo&since=${lastSeq}`);
  await client.opened();
  await client.waitFor((msg) => msg.type === 'ready', 2000);

  // Pair 3: innings 5 sets 9, innings 6 chases 10 and wins on its first ball.
  await simulateBall(srv.base, adminToken, { innings: 5, over_no: 0, ball_no: 1, batter: 'Pair Bat', bowler: 'Pair Bowl', runs: 9 });
  await simulateBall(srv.base, adminToken, { innings: 6, over_no: 0, ball_no: 1, batter: 'Chase Bat', bowler: 'Pair Bowl', runs: 10 });

  const result = await client.waitFor((msg) => msg.type === 'result', 2000);
  assert.equal(result.innings, 6);
  assert.equal(result.winner, 'Australia');
  assert.equal(result.result, 'Australia won by 10 wickets');
  const results = client.messages.filter((msg) => msg.type === 'result');
  assert.equal(results.length, 1, 'result is broadcast once per pair');
  client.close();
});
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
