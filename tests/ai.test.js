import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { moderateMessage, commentaryForBall, askWithGroundedData, generateInningsSummary, shutdownAi } from '../server/ai.js';

const FACTS = {
  match: { id: 'demo', title: 'India vs Australia', team_a: 'India', team_b: 'Australia', status: 'live' },
  innings: 1,
  teamBatting: 'India',
  teamBowling: 'Australia',
  score: { runs: 52, wickets: 2, legalBalls: 35, overs: '5.5', runRate: '8.91', extras: 4, wides: 3, noBalls: 1, fours: 5, sixes: 2, boundaries: 7 },
  batters: [
    { name: 'Virat Kohli', runs: 24, balls: 15, fours: 2, sixes: 1, boundaries: 3, out: false, dismissal: null, strikeRate: 160 },
    { name: 'Rohit Sharma', runs: 18, balls: 12, fours: 2, sixes: 1, boundaries: 3, out: true, dismissal: 'bowled', strikeRate: 150 }
  ],
  bowlers: [
    { name: 'Pat Cummins', balls: 12, runsConceded: 14, wickets: 2, economy: 7 },
    { name: 'Adam Zampa', balls: 6, runsConceded: 11, wickets: 0, economy: 11 }
  ],
  recentBalls: [],
  lastBall: null,
  lastWicket: null,
  lastOver: null,
  topOver: { over_no: 2, label: '3', runs: 14, wickets: 0, balls: 6 },
  recentBatters: ['Virat Kohli', 'Rohit Sharma'],
  currentBowler: 'Adam Zampa',
  extras: { total: 4, wides: 3, noBalls: 1 },
  leaderboard: [],
  chatCount: 0,
  summaries: [],
  totalDeliveries: 30
};

function findPython() {
  const candidates = process.env.PYTHON_BIN
    ? [[process.env.PYTHON_BIN]]
    : process.platform === 'win32'
      ? [['py', '-3'], ['python'], ['python3']]
      : [['python3'], ['python']];
  for (const [cmd, ...args] of candidates) {
    const result = spawnSync(cmd, [...args, '--version'], { encoding: 'utf8' });
    if (result.status === 0) return { cmd, args };
  }
  return null;
}

test('own Python AI engine passes its unit test suite', () => {
  const python = findPython();
  assert.ok(python, 'Python 3 is required for the own AI engine. Install Python 3 or set PYTHON_BIN.');
  const result = spawnSync(python.cmd, [...python.args, '-m', 'unittest', 'discover', '-s', 'ai', '-t', 'ai', '-p', 'test_*.py', '-v'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  });
  assert.equal(result.status, 0, `Python AI tests failed:\n${result.stdout}\n${result.stderr}`);
});

test('Node bridge calls the Python engine for moderation, commentary, ask and summary', async () => {
  const blocked = await moderateMessage('you are an idiot');
  assert.equal(blocked.allowed, false);
  const allowed = await moderateMessage('What a shot!');
  assert.equal(allowed.allowed, true);

  const line = await commentaryForBall({
    seq: 9, innings: 1, over_no: 2, over_label: '2', over_number: 3, ball_no: 4,
    batter: 'Rohit Sharma', bowler: 'Pat Cummins', runs: 6, extras: 0,
    extra_type: null, is_wicket: false, wicket_type: null
  });
  assert.equal(typeof line, 'string');
  assert.ok(line.includes('Rohit Sharma'));
  assert.ok(!line.includes('\n'));

  const answer = await askWithGroundedData('Who is the top scorer?', FACTS);
  assert.match(answer, /Virat Kohli/);
  assert.match(answer, /\b24\b/);
  const refusal = await askWithGroundedData('Who will win the World Cup?', FACTS);
  assert.match(refusal, /can't/i);
  assert.doesNotMatch(refusal, /\d/);

  const summary = await generateInningsSummary(FACTS);
  assert.ok(summary);
  assert.equal(summary.highlights.length, 3);
  assert.match(summary.summary, /52\/2/);
});

after(async () => {
  await shutdownAi();
});
