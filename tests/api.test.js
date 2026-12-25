import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, signup, adminLogin, simulateBall, ADMIN } from './helpers.js';

let srv;
let adminToken;
let fanAToken;
let fanAName = 'Fan Alpha';

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntil(fn, timeoutMs = 5000, intervalMs = 100) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  return last;
}

before(async () => {
  srv = await startServer();
  adminToken = await adminLogin(srv.base);
});

after(async () => {
  await srv.stop();
});

test('GET /api/health returns the exact contract object', async () => {
  const res = await api(srv.base, '/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { status: 'ok' });
});

test('M1 auth: signup, login, roles and bearer protection', async () => {
  const fan = await signup(srv.base, fanAName, 'fan1@test.local');
  fanAToken = fan.token;
  assert.equal(fan.user.role, 'fan');
  assert.equal(fan.user.email, 'fan1@test.local');
  assert.ok(fan.token);

  const duplicate = await api(srv.base, '/api/auth/signup', { method: 'POST', body: { name: 'Copy', email: 'FAN1@test.local', password: 'Password123!' } });
  assert.equal(duplicate.status, 409);

  const squat = await api(srv.base, '/api/auth/signup', { method: 'POST', body: { name: 'Squatter', email: ADMIN.email, password: 'NotTheAdminPass1!' } });
  assert.equal(squat.status, 403, 'admin email cannot be taken with a wrong password');

  const badEmail = await api(srv.base, '/api/auth/signup', { method: 'POST', body: { name: 'Bad', email: 'not-an-email', password: 'Password123!' } });
  assert.equal(badEmail.status, 400);
  const shortPassword = await api(srv.base, '/api/auth/signup', { method: 'POST', body: { name: 'Bad', email: 'short@test.local', password: 'short' } });
  assert.equal(shortPassword.status, 400);

  const login = await api(srv.base, '/api/auth/login', { method: 'POST', body: { email: 'fan1@test.local', password: 'Password123!' } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.role, 'fan');
  assert.ok(login.data.token);

  const wrong = await api(srv.base, '/api/auth/login', { method: 'POST', body: { email: 'fan1@test.local', password: 'WrongPassword1!' } });
  assert.equal(wrong.status, 401);

  const adminLoginRes = await api(srv.base, '/api/auth/login', { method: 'POST', body: { email: ADMIN.email, password: ADMIN.password } });
  assert.equal(adminLoginRes.status, 200);
  assert.equal(adminLoginRes.data.user.role, 'admin');

  const noToken = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', body: { innings: 1, over: 0, bucket: '0-5' } });
  assert.equal(noToken.status, 401);
  const badToken = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: 'not-a-jwt', body: { innings: 1, over: 0, bucket: '0-5' } });
  assert.equal(badToken.status, 401);
});

test('POST /api/matches/:id/simulate is admin only', async () => {
  const fan = await api(srv.base, '/api/matches/demo/simulate', { method: 'POST', token: fanAToken, body: { runs: 1 } });
  assert.equal(fan.status, 403);
  const anon = await api(srv.base, '/api/matches/demo/simulate', { method: 'POST', body: { runs: 1 } });
  assert.equal(anon.status, 401);
  const missingMatch = await api(srv.base, '/api/matches/nope/simulate', { method: 'POST', token: adminToken, body: { runs: 1 } });
  assert.equal(missingMatch.status, 404);
});

test('M2 live feed: sequenced balls, replay filter and ball-accurate scorecard', async () => {
  const deliveries = [
    { innings: 1, over_no: 0, ball_no: 1, batter: 'Test Opener', bowler: 'Test Bowler', runs: 4 },
    { innings: 1, over_no: 0, ball_no: 2, batter: 'Test Opener', bowler: 'Test Bowler', runs: 0, extras: 1, extra_type: 'wide' },
    { innings: 1, over_no: 0, ball_no: 2, batter: 'Test Opener', bowler: 'Test Bowler', runs: 1 },
    { innings: 1, over_no: 0, ball_no: 3, batter: 'Test Opener', bowler: 'Test Bowler', runs: 0, is_wicket: true, wicket_type: 'bowled' }
  ];
  for (const delivery of deliveries) await simulateBall(srv.base, adminToken, delivery);

  let matches = await api(srv.base, '/api/matches');
  assert.equal(matches.status, 200);
  let demo = matches.data.matches.find((m) => m.id === 'demo');
  assert.ok(demo, 'demo match exists');
  assert.equal(demo.score.runs, 6, '4 + 0 + 1 + 0 + 1 wide extra');
  assert.equal(demo.score.wickets, 1);
  assert.equal(demo.score.legalBalls, 3, 'wide does not count as a legal ball');
  assert.equal(demo.score.overs, '0.3');
  assert.equal(demo.score.runRate, '12.00');

  for (const delivery of [
    { innings: 1, over_no: 0, ball_no: 4, batter: 'Test Middle', bowler: 'Test Bowler', runs: 6 },
    { innings: 1, over_no: 0, ball_no: 5, batter: 'Test Middle', bowler: 'Test Bowler', runs: 0 },
    { innings: 1, over_no: 0, ball_no: 6, batter: 'Test Middle', bowler: 'Test Bowler', runs: 1 }
  ]) await simulateBall(srv.base, adminToken, delivery);

  const all = await api(srv.base, '/api/matches/demo/balls?since=0');
  assert.equal(all.status, 200);
  assert.equal(all.data.balls.length, 7);
  const seqs = all.data.balls.map((b) => b.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(all.data.balls[0].type, 'ball');
  assert.equal(all.data.balls[1].extra_type, 'wide');
  assert.equal(all.data.balls[1].extras, 1);
  assert.equal(all.data.balls[1].over_number, 1);

  const replay = await api(srv.base, '/api/matches/demo/balls?since=5');
  assert.deepEqual(replay.data.balls.map((b) => b.seq), [6, 7]);
  const none = await api(srv.base, '/api/matches/demo/balls?since=7');
  assert.deepEqual(none.data.balls, []);

  matches = await api(srv.base, '/api/matches');
  demo = matches.data.matches.find((m) => m.id === 'demo');
  assert.equal(demo.score.runs, 13);
  assert.equal(demo.score.wickets, 1);
  assert.equal(demo.score.legalBalls, 6);
  assert.equal(demo.score.overs, '1.0');
  assert.equal(demo.score.runRate, '13.00');

  const unknown = await api(srv.base, '/api/matches/nope/balls');
  assert.equal(unknown.status, 404);
});

test('M4 predictions: lock on over start, one per fan per over, 10/3/0 scoring, live leaderboard', async () => {
  const fanB = await signup(srv.base, 'Fan Bravo', 'fanb@test.local');
  const fanC = await signup(srv.base, 'Fan Charlie', 'fanc@test.local');
  const fanD = await signup(srv.base, 'Fan Delta', 'fand@test.local');
  const fanE = await signup(srv.base, 'Fan Echo', 'fane@test.local');

  const invalidBucket = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: 1, bucket: '50' } });
  assert.equal(invalidBucket.status, 400);
  const invalidOver = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: -1, bucket: '0-5' } });
  assert.equal(invalidOver.status, 400);
  const hugeOver = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: 1001, bucket: '0-5' } });
  assert.equal(hugeOver.status, 400);
  const lockedOver = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: 0, bucket: '0-5' } });
  assert.equal(lockedOver.status, 409, 'over 0 already started');

  const pA = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: 1, bucket: '6-10' } });
  assert.equal(pA.status, 201);
  const pADup = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: 1, bucket: '0-5' } });
  assert.equal(pADup.status, 409, 'one prediction per fan per over');
  const pB = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanB.token, body: { innings: 1, over: 1, bucket: '0-5' } });
  assert.equal(pB.status, 201);
  const pC = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanC.token, body: { innings: 1, over: 1, bucket: '11+' } });
  assert.equal(pC.status, 201);

  // Over 1: 1,1,1,1,1,2 = 7 runs -> bucket 6-10.
  for (let ballNo = 1; ballNo <= 6; ballNo += 1) {
    await simulateBall(srv.base, adminToken, {
      innings: 1, over_no: 1, ball_no: ballNo, batter: 'Over One Batter', bowler: 'Test Bowler',
      runs: ballNo === 6 ? 2 : 1
    });
  }

  const board = await api(srv.base, '/api/matches/demo/leaderboard');
  assert.equal(board.status, 200);
  const rows = board.data.leaderboard;
  assert.equal(rows[0].name, fanAName);
  assert.equal(rows[0].points, 10);
  assert.equal(rows[0].predictions, 1);
  const fanBRow = rows.find((row) => row.name === 'Fan Bravo');
  const fanCRow = rows.find((row) => row.name === 'Fan Charlie');
  assert.equal(fanBRow.points, 3, '0-5 is adjacent to 6-10');
  assert.equal(fanCRow.points, 3, '11+ is adjacent to 6-10');
  assert.equal(rows[1].name, 'Fan Bravo');
  assert.equal(rows[2].name, 'Fan Charlie');

  const mine = await api(srv.base, '/api/matches/demo/predictions/me', { token: fanAToken });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.predictions.length, 1);
  assert.equal(mine.data.predictions[0].points, 10);
  assert.equal(mine.data.predictions[0].scored, true);

  // Over 2: predict before it starts, then it locks at the first ball.
  const future = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanAToken, body: { innings: 1, over: 2, bucket: '11+' } });
  assert.equal(future.status, 201);
  const farOff = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanD.token, body: { innings: 1, over: 2, bucket: '0-5' } });
  assert.equal(farOff.status, 201);
  await simulateBall(srv.base, adminToken, { innings: 1, over_no: 2, ball_no: 1, batter: 'Ace Striker', bowler: 'Spin Bowler', runs: 6 });
  const late = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanE.token, body: { innings: 1, over: 2, bucket: '11+' } });
  assert.equal(late.status, 409, 'locked once the over started');
  const wrongInnings = await api(srv.base, '/api/matches/demo/predictions', { method: 'POST', token: fanE.token, body: { innings: 3, over: 0, bucket: '11+' } });
  assert.equal(wrongInnings.status, 409);

  // Over 2: 6,6,4,0,0,0 = 16 runs -> bucket 11+. Fan Alpha exact (+10 -> 20), Fan Delta two buckets away (0).
  for (const [ballNo, runs] of [[2, 6], [3, 4], [4, 0], [5, 0], [6, 0]]) {
    await simulateBall(srv.base, adminToken, { innings: 1, over_no: 2, ball_no: ballNo, batter: 'Ace Striker', bowler: 'Spin Bowler', runs });
  }
  const board2 = await api(srv.base, '/api/matches/demo/leaderboard');
  const alphaRow = board2.data.leaderboard.find((row) => row.name === fanAName);
  const deltaRow = board2.data.leaderboard.find((row) => row.name === 'Fan Delta');
  assert.equal(alphaRow.points, 20);
  assert.equal(alphaRow.predictions, 2);
  assert.equal(deltaRow.points, 0, '0-5 is two buckets away from 11+');
});

test('M5 chat: realtime-ready messages, rate limit 5/10s, AI moderation blocks abuse (422)', async () => {
  const chatter = await signup(srv.base, 'Chat Fan', 'chat@test.local');
  for (let index = 1; index <= 5; index += 1) {
    const res = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: chatter.token, body: { text: `Great shot number ${index}!` } });
    assert.equal(res.status, 201, `message ${index} accepted`);
    assert.equal(res.data.message.text, `Great shot number ${index}!`);
  }
  const limited = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: chatter.token, body: { text: 'One too many' } });
  assert.equal(limited.status, 429);

  const abuser = await signup(srv.base, 'Rude Fan', 'rude@test.local');
  const abuse = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: abuser.token, body: { text: 'you are an idiot' } });
  assert.equal(abuse.status, 422);
  const profanity = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: abuser.token, body: { text: 'fuck this umpire' } });
  assert.equal(profanity.status, 422);
  const threat = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: abuser.token, body: { text: 'kys' } });
  assert.equal(threat.status, 422);
  // Blocked messages are not stored and do not use up the rate limit.
  const polite = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: abuser.token, body: { text: 'What a finish!' } });
  assert.equal(polite.status, 201);

  const tooLong = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', token: chatter.token, body: { text: 'x'.repeat(401) } });
  assert.equal(tooLong.status, 400);
  const anon = await api(srv.base, '/api/matches/demo/chat', { method: 'POST', body: { text: 'hello' } });
  assert.equal(anon.status, 401);

  const history = await api(srv.base, '/api/matches/demo/chat');
  assert.equal(history.status, 200);
  const texts = history.data.messages.map((message) => message.text);
  assert.ok(texts.includes('What a finish!'));
  assert.ok(!texts.some((text) => /idiot|fuck|kys/i.test(text)), 'blocked messages are not stored');
  assert.ok(history.data.messages.every((message) => message.user_name && message.text));
});

test('M5 chat: concurrent messages cannot bypass the 5 per 10 second limit', async () => {
  const fan = await signup(srv.base, 'Burst Fan', 'burst@test.local');
  const results = await Promise.all(
    Array.from({ length: 7 }, (_, index) => api(srv.base, '/api/matches/demo/chat', {
      method: 'POST', token: fan.token, body: { text: `Burst message ${index}` }
    }))
  );
  const statuses = results.map((res) => res.status).sort();
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429]);
  const accepted = results.filter((res) => res.status === 201).map((res) => res.data.message.text);
  assert.equal(new Set(accepted).size, 5);
});

test('M6 AI: grounded commentary for every ball and grounded Ask the match', async () => {
  const allBalls = await pollUntil(async () => {
    const res = await api(srv.base, '/api/matches/demo/balls?since=0');
    const balls = res.data.balls;
    return balls.length && balls.every((ball) => ball.commentary) ? balls : null;
  }, 6000);
  assert.ok(allBalls, 'every stored ball gets AI commentary');
  for (const ball of allBalls) {
    assert.equal(typeof ball.commentary, 'string');
    assert.ok(ball.commentary.includes(ball.batter), `commentary mentions the batter: ${ball.commentary}`);
    assert.ok(!ball.commentary.includes('\n'), 'one line of commentary');
  }

  const topScorer = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'Who is the top scorer?' } });
  assert.equal(topScorer.status, 200);
  assert.match(topScorer.data.answer, /Ace Striker/);
  assert.match(topScorer.data.answer, /\b16\b/);

  const score = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'What is the score?' } });
  assert.match(score.data.answer, /36\/1/);
  assert.match(score.data.answer, /3\.0/);
  assert.match(score.data.answer, /12\.00/);

  const player = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'How many runs did Ace Striker score?' } });
  assert.match(player.data.answer, /\b16\b/);

  const leader = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'Who leads the prediction leaderboard?' } });
  assert.match(leader.data.answer, /Fan Alpha/);
  assert.match(leader.data.answer, /\b20\b/);

  for (const question of ['Who will win the World Cup?', 'What is the weather in Mumbai?', 'How many runs did Nobody Here score?', 'How many wickets will India take?']) {
    const res = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question } });
    assert.equal(res.status, 200);
    assert.match(res.data.answer, /can't/i, `refusal for: ${question}`);
    assert.doesNotMatch(res.data.answer, /\d/, 'refusals never invent numbers');
  }

  const empty = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: '' } });
  assert.equal(empty.status, 400);
  const missing = await api(srv.base, '/api/matches/nope/ask', { method: 'POST', body: { question: 'What is the score?' } });
  assert.equal(missing.status, 404);

  const aiStatus = await api(srv.base, '/api/ai/status');
  assert.equal(aiStatus.data.engine, 'krikbuzz-ai');
  assert.equal(aiStatus.data.ready, true, 'own Python AI engine is ready');
});

test('edge cases: wide runs do not count as batter runs, ball payload has matchId, bad input is rejected', async () => {
  const before = await api(srv.base, '/api/matches/demo/balls?since=0');
  const nextSeq = before.data.balls.reduce((max, ball) => Math.max(max, ball.seq), 0) + 1;
  const wide = await simulateBall(srv.base, adminToken, {
    innings: 1, over_no: 3, ball_no: 1, batter: 'Wide Tester', bowler: 'Test Bowler', runs: 1, extras: 1, extra_type: 'wide'
  });
  assert.equal(wide.seq, nextSeq);
  assert.equal(wide.matchId, 'demo');
  assert.equal('match_id' in wide, false);

  const answer = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'How many runs did Wide Tester score?' } });
  assert.match(answer.data.answer, /Wide Tester has scored 0 runs from 0 balls/);

  const negative = await api(srv.base, '/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { innings: 1, over_no: 3, ball_no: 2, runs: -1 } });
  assert.equal(negative.status, 400);

  const badJson = await fetch(`${srv.base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json'
  });
  assert.equal(badJson.status, 400);
  const unknownApi = await api(srv.base, '/api/nope');
  assert.equal(unknownApi.status, 404);
  const badSince = await api(srv.base, '/api/matches/demo/balls?since=abc');
  assert.equal(badSince.status, 200);
  assert.ok(Array.isArray(badSince.data.balls));
});
<<<<<<< HEAD

test('chase engine: target, required rate, result and grounded AI answers', async () => {
  // Still in an odd innings: there is no target yet.
  const noTarget = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'What is the target?' } });
  assert.equal(noTarget.status, 200);
  assert.match(noTarget.data.answer, /can't/i);
  assert.doesNotMatch(noTarget.data.answer, /\d/);

  // Pair 2: innings 3 sets 6, so innings 4 chases 7.
  await simulateBall(srv.base, adminToken, { innings: 3, over_no: 0, ball_no: 1, batter: 'First Innings Opener', bowler: 'Chase Bowler', runs: 4 });
  await simulateBall(srv.base, adminToken, { innings: 3, over_no: 0, ball_no: 2, batter: 'First Innings Opener', bowler: 'Chase Bowler', runs: 2 });
  await simulateBall(srv.base, adminToken, { innings: 4, over_no: 0, ball_no: 1, batter: 'Chaser', bowler: 'Chase Bowler', runs: 3 });

  const matches = await api(srv.base, '/api/matches');
  const demo = matches.data.matches.find((m) => m.id === 'demo');
  assert.equal(demo.max_overs, 6);
  assert.equal(demo.chase.target, 7);
  assert.equal(demo.chase.runsNeeded, 4);
  assert.equal(demo.chase.ballsLeft, 35);
  assert.equal(demo.chase.requiredRunRate, 0.69);
  assert.equal(demo.result, null);

  const target = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'What is the target?' } });
  assert.match(target.data.answer, /\b7\b/);
  const need = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'How many runs do Australia need?' } });
  assert.match(need.data.answer, /4 runs from 35 balls/);
  const rate = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'What is the required run rate?' } });
  assert.match(rate.data.answer, /0\.69/);
  const progress = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'Who won the match?' } });
  assert.match(progress.data.answer, /still in progress/i);

  // Winning ball: 3 + 4 = 7 reaches the target.
  await simulateBall(srv.base, adminToken, { innings: 4, over_no: 0, ball_no: 2, batter: 'Chaser', bowler: 'Chase Bowler', runs: 4 });
  const after = await api(srv.base, '/api/matches');
  const decided = after.data.matches.find((m) => m.id === 'demo');
  assert.equal(decided.result.winner, 'Australia');
  assert.equal(decided.result.result, 'Australia won by 10 wickets');
  assert.equal(decided.chase.runsNeeded, 0);

  const won = await api(srv.base, '/api/matches/demo/ask', { method: 'POST', body: { question: 'Who won the match?' } });
  assert.match(won.data.answer, /Australia won by 10 wickets/);
});
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
