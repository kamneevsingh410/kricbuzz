import { db } from './db.js';

export const BUCKETS = ['0-5', '6-10', '11+'];

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normalizeBucket(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase().replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, '');
  if (value === '0-5' || value === '0to5') return '0-5';
  if (value === '6-10' || value === '6to10') return '6-10';
  if (value === '11+' || value === '11plus') return '11+';
  return null;
}

function extraKind(ball) {
  const value = String(ball.extra_type || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (!value) return null;
  if (value === 'wide' || value === 'wides') return 'wide';
  if (value === 'no-ball' || value === 'noball' || value === 'no-balls') return 'no-ball';
  return value;
}

export function isLegalBall(ball) {
  const kind = extraKind(ball);
  return kind !== 'wide' && kind !== 'no-ball';
}

export function computeScore(rows = []) {
  let runs = 0;
  let wickets = 0;
  let legal = 0;
  let fours = 0;
  let sixes = 0;
  let extras = 0;
  let wides = 0;
  let noBalls = 0;
  for (const ball of rows) {
    const r = Number(ball.runs) || 0;
    const e = Number(ball.extras) || 0;
    const kind = extraKind(ball);
    runs += r + e;
    extras += e;
    if (ball.is_wicket) wickets += 1;
    if (kind === 'wide') wides += e || 1;
    else if (kind === 'no-ball') noBalls += e || 1;
    if (isLegalBall(ball)) {
      legal += 1;
      if (!kind) {
        if (r === 4) fours += 1;
        if (r === 6) sixes += 1;
      }
    }
  }
  return {
    runs,
    wickets,
    legalBalls: legal,
    overs: `${Math.floor(legal / 6)}.${legal % 6}`,
    runRate: legal ? (runs / (legal / 6)).toFixed(2) : '0.00',
    extras,
    wides,
    noBalls,
    fours,
    sixes,
    boundaries: fours + sixes,
  };
}

export function ballPayload(row) {
  const overNo = Number(row.over_no);
  return {
    id: row.id,
    type: 'ball',
    matchId: row.match_id,
    seq: Number(row.seq),
    innings: Number(row.innings),
    over_no: overNo,
    over: overNo,
    over_label: String(overNo),
    over_number: overNo + 1,
    ball_no: Number(row.ball_no),
    batter: row.batter,
    bowler: row.bowler,
    runs: Number(row.runs),
    extras: Number(row.extras),
    extra_type: row.extra_type || null,
    is_wicket: !!row.is_wicket,
    wicket_type: row.wicket_type || null,
    commentary: row.commentary || null,
    created_at: row.created_at,
  };
}

// Lean projection for AI facts: no ids and no timestamps, so the numeric guardrail stays tight.
function ballForFacts(row) {
  const payload = ballPayload(row);
  return {
    seq: payload.seq,
    innings: payload.innings,
    over_no: payload.over_no,
    over_label: payload.over_label,
    over_number: payload.over_number,
    ball_no: payload.ball_no,
    batter: payload.batter,
    bowler: payload.bowler,
    runs: payload.runs,
    extras: payload.extras,
    extra_type: payload.extra_type,
    is_wicket: payload.is_wicket,
    wicket_type: payload.wicket_type,
    commentary: payload.commentary,
  };
}

function toInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function cleanText(value, fallback, maxLength) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return (text || fallback).slice(0, maxLength);
}

// ------------------------------------------------------------------- matches
export function getMatch(matchId) {
  return db.prepare('SELECT * FROM matches WHERE id=?').get(String(matchId)) || null;
}

export function getCurrentInnings(matchId, innings) {
  if (Number.isInteger(innings) && innings >= 1) return innings;
  const row = db.prepare('SELECT COALESCE(MAX(innings),1) AS inn FROM balls WHERE match_id=?').get(matchId);
  return Number(row?.inn || 1);
}

export function getInningsRows(matchId, innings) {
  return db.prepare('SELECT * FROM balls WHERE match_id=? AND innings=? ORDER BY seq').all(matchId, innings);
}

export function getScore(matchId, innings) {
  return computeScore(getInningsRows(matchId, getCurrentInnings(matchId, innings)));
}

// The simulator pairs innings: odd innings sets a total, even innings chases it.
// Pair 1 is innings 1 and 2, pair 2 is innings 3 and 4, and so on.
export function computeChase(matchId, innings) {
  const match = getMatch(matchId);
  if (!match) return null;
  const inn = Number(innings);
  if (!Number.isInteger(inn) || inn < 2 || inn % 2 !== 0) return null;
  const maxOvers = Math.max(1, Number(match.max_overs) || 6);
  const firstRows = getInningsRows(matchId, inn - 1);
  if (!firstRows.length) return null;
  const first = computeScore(firstRows);
  const current = computeScore(getInningsRows(matchId, inn));
  const target = first.runs + 1;
  const runsNeeded = Math.max(0, target - current.runs);
  const ballsLeft = Math.max(0, maxOvers * 6 - current.legalBalls);
  const chasingTeam = match.team_b;
  const defendingTeam = match.team_a;
  return {
    match_no: inn / 2,
    innings: inn,
    maxOvers,
    target,
    runsNeeded,
    ballsLeft,
    oversLeft: `${Math.floor(ballsLeft / 6)}.${ballsLeft % 6}`,
    requiredRunRate: ballsLeft > 0 ? Number((runsNeeded / (ballsLeft / 6)).toFixed(2)) : null,
    chasingTeam,
    defendingTeam,
    firstInnings: { runs: first.runs, wickets: first.wickets, overs: first.overs },
    score: current,
  };
}

function describeResult(chase, current) {
  if (current.runs >= chase.target) {
    const wicketsLeft = Math.max(0, 10 - current.wickets);
    const margin = `${wicketsLeft} ${wicketsLeft === 1 ? 'wicket' : 'wickets'}`;
    return { winner: chase.chasingTeam, margin, result: `${chase.chasingTeam} won by ${margin}` };
  }
  const complete = current.legalBalls >= chase.maxOvers * 6 || current.wickets >= 10;
  if (!complete) return null;
  if (current.runs === chase.target - 1) return { winner: null, margin: 'tie', result: 'Match tied' };
  const runs = chase.target - 1 - current.runs;
  const margin = `${runs} ${runs === 1 ? 'run' : 'runs'}`;
  return { winner: chase.defendingTeam, margin, result: `${chase.defendingTeam} won by ${margin}` };
}

function resultView(row) {
  return {
    match_no: Number(row.match_no),
    innings: Number(row.innings),
    winner: row.winner || null,
    margin: row.margin || null,
    result: row.result,
    created_at: row.created_at,
  };
}

export function getResult(matchId, innings) {
  const row = db.prepare('SELECT * FROM match_results WHERE match_id=? AND innings=?').get(String(matchId), Number(innings));
  return row ? resultView(row) : null;
}

// Stores the result once per pair and reports whether this call created it.
export function ensureResult(matchId, innings) {
  const chase = computeChase(matchId, innings);
  if (!chase) return null;
  const existing = getResult(matchId, innings);
  if (existing) return { result: existing, created: false };
  const outcome = describeResult(chase, chase.score);
  if (!outcome) return null;
  const info = db.prepare(`INSERT OR IGNORE INTO match_results(match_id, match_no, innings, winner, margin, result)
    VALUES (?,?,?,?,?,?)`).run(String(matchId), chase.match_no, chase.innings, outcome.winner, outcome.margin, outcome.result);
  const result = getResult(matchId, innings);
  return result ? { result, created: info.changes > 0 } : null;
}

export function listMatches() {
  const matches = db.prepare('SELECT * FROM matches ORDER BY created_at DESC').all();
  return matches.map((match) => {
    const innings = getCurrentInnings(match.id);
    return {
      ...match,
      max_overs: Math.max(1, Number(match.max_overs) || 6),
      innings,
      score: getScore(match.id, innings),
      chase: computeChase(match.id, innings),
      result: getResult(match.id, innings),
    };
  });
}

export function getBallsAfter(matchId, since = 0) {
  return db.prepare('SELECT * FROM balls WHERE match_id=? AND seq>? ORDER BY seq').all(matchId, since).map(ballPayload);
}

function scoreAtBall(matchId, ball) {
  const rows = db.prepare('SELECT * FROM balls WHERE match_id=? AND innings=? AND seq<=? ORDER BY seq').all(matchId, ball.innings, ball.seq);
  return computeScore(rows);
}

// --------------------------------------------------------------------- balls
function scoreOverIfComplete(matchId, innings, overNo) {
  const rows = db.prepare('SELECT * FROM balls WHERE match_id=? AND innings=? AND over_no=? ORDER BY seq').all(matchId, innings, overNo);
  const legal = rows.filter(isLegalBall).length;
  if (legal < 6) return null;
  const pending = db.prepare('SELECT id, bucket FROM predictions WHERE match_id=? AND innings=? AND over_no=? AND scored=0').all(matchId, innings, overNo);
  if (!pending.length) return null;

  const total = rows.reduce((sum, ball) => sum + (Number(ball.runs) || 0) + (Number(ball.extras) || 0), 0);
  const bucket = total <= 5 ? '0-5' : total <= 10 ? '6-10' : '11+';
  const actualIndex = BUCKETS.indexOf(bucket);
  const update = db.prepare('UPDATE predictions SET points=?, scored=1 WHERE id=?');
  let exact = 0;
  for (const prediction of pending) {
    const distance = Math.abs(BUCKETS.indexOf(prediction.bucket) - actualIndex);
    const points = distance === 0 ? 10 : distance === 1 ? 3 : 0;
    update.run(points, prediction.id);
    if (distance === 0) exact += 1;
  }
  return { innings, over: overNo, total, bucket, scored: pending.length, exact };
}

export function createBall(matchId, data = {}) {
  const match = getMatch(matchId);
  if (!match) throw new HttpError(404, 'Match not found.');

  const innings = data.innings === undefined || data.innings === null || data.innings === '' ? getCurrentInnings(matchId) : toInt(data.innings);
  const overNo = data.over_no ?? data.over;
  const ballNo = data.ball_no ?? data.ball;
  const fields = {
    innings,
    over_no: overNo === undefined || overNo === null || overNo === '' ? 0 : toInt(overNo),
    ball_no: ballNo === undefined || ballNo === null || ballNo === '' ? 1 : toInt(ballNo),
    batter: cleanText(data.batter, 'Demo Batter', 60),
    bowler: cleanText(data.bowler, 'Demo Bowler', 60),
    runs: data.runs === undefined || data.runs === null || data.runs === '' ? 0 : toInt(data.runs),
    extras: data.extras === undefined || data.extras === null || data.extras === '' ? 0 : toInt(data.extras),
    extra_type: data.extra_type ? cleanText(data.extra_type, '', 20).toLowerCase().replace(/[\s_]+/g, '-') : null,
    is_wicket: data.is_wicket === true || data.is_wicket === 1 || data.is_wicket === 'true' || data.is_wicket === '1' ? 1 : 0,
    wicket_type: data.wicket_type ? cleanText(data.wicket_type, '', 30) : null,
  };

  if (!Number.isInteger(innings) || innings < 1 || innings > 100000) throw new HttpError(400, 'innings must be a positive integer.');
  if (!Number.isInteger(fields.over_no) || fields.over_no < 0 || fields.over_no > 1000) throw new HttpError(400, 'over_no must be a non-negative integer.');
  if (!Number.isInteger(fields.ball_no) || fields.ball_no < 0 || fields.ball_no > 100) throw new HttpError(400, 'ball_no must be a non-negative integer.');
  if (!Number.isInteger(fields.runs) || fields.runs < 0 || fields.runs > 100) throw new HttpError(400, 'runs must be an integer between 0 and 100.');
  if (!Number.isInteger(fields.extras) || fields.extras < 0 || fields.extras > 100) throw new HttpError(400, 'extras must be an integer between 0 and 100.');

  const insert = db.transaction(() => {
    const seq = Number(db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS next FROM balls WHERE match_id=?').get(matchId).next);
    const info = db.prepare(`INSERT INTO balls(match_id, seq, innings, over_no, ball_no, batter, bowler, runs, extras, extra_type, is_wicket, wicket_type)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      matchId, seq, fields.innings, fields.over_no, fields.ball_no, fields.batter, fields.bowler,
      fields.runs, fields.extras, fields.extra_type, fields.is_wicket, fields.wicket_type
    );
    const row = db.prepare('SELECT * FROM balls WHERE id=?').get(Number(info.lastInsertRowid));
    const overResult = scoreOverIfComplete(matchId, fields.innings, fields.over_no);
    return { row, overResult };
  });

  const { row, overResult } = insert();
  return { ball: ballPayload(row), score: scoreAtBall(matchId, row), overResult };
}

export function setCommentary(ballId, commentary) {
  db.prepare('UPDATE balls SET commentary=? WHERE id=?').run(commentary, ballId);
}

// --------------------------------------------------------------- predictions
function predictionView(row) {
  return {
    id: row.id,
    match_id: row.match_id,
    user_id: row.user_id,
    innings: Number(row.innings),
    over: Number(row.over_no),
    over_no: Number(row.over_no),
    bucket: row.bucket,
    points: Number(row.points),
    scored: !!row.scored,
  };
}

export function createPrediction(matchId, userId, raw = {}) {
  if (!getMatch(matchId)) throw new HttpError(404, 'Match not found.');
  const bucket = normalizeBucket(raw.bucket);
  const innings = Number(raw.innings);
  const overNo = Number(raw.over);
  if (!bucket || !Number.isInteger(innings) || innings < 1 || !Number.isInteger(overNo) || overNo < 0 || overNo > 1000) {
    throw new HttpError(400, "Invalid prediction. Send {innings, over, bucket} with bucket '0-5', '6-10' or '11+'.");
  }
  const currentInnings = getCurrentInnings(matchId);
  if (innings !== currentInnings) throw new HttpError(409, 'Predictions are open only for the current innings.');
  const started = db.prepare('SELECT 1 FROM balls WHERE match_id=? AND innings=? AND over_no=? LIMIT 1').get(matchId, innings, overNo);
  if (started) throw new HttpError(409, 'Predictions lock when the over starts.');
  const existing = db.prepare('SELECT id FROM predictions WHERE match_id=? AND user_id=? AND innings=? AND over_no=?').get(matchId, userId, innings, overNo);
  if (existing) throw new HttpError(409, 'You have already predicted this over.');
  try {
    const info = db.prepare('INSERT INTO predictions(match_id, user_id, innings, over_no, bucket) VALUES (?,?,?,?,?)').run(matchId, userId, innings, overNo, bucket);
    const row = db.prepare('SELECT * FROM predictions WHERE id=?').get(Number(info.lastInsertRowid));
    return predictionView(row);
  } catch (error) {
    if (String(error?.code || '').startsWith('SQLITE_CONSTRAINT')) throw new HttpError(409, 'You have already predicted this over.');
    throw error;
  }
}

export function getUserPredictions(matchId, userId) {
  return db.prepare('SELECT * FROM predictions WHERE match_id=? AND user_id=? ORDER BY innings, over_no').all(matchId, userId).map(predictionView);
}

export function getLeaderboard(matchId, limit = 50) {
  const rows = db.prepare(`SELECT u.id, u.name,
      COALESCE(SUM(p.points),0) AS points,
      COUNT(p.id) AS predictions,
      COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END),0) AS exact
    FROM predictions p JOIN users u ON u.id = p.user_id
    WHERE p.match_id = ?
    GROUP BY u.id, u.name
    ORDER BY points DESC, exact DESC, predictions DESC, u.name ASC
    LIMIT ?`).all(matchId, limit);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    points: Number(row.points),
    predictions: Number(row.predictions),
    exact: Number(row.exact),
  }));
}

// ---------------------------------------------------------------------- chat
export function addChat(matchId, user, text) {
  const info = db.prepare('INSERT INTO chat(match_id, user_id, user_name, text) VALUES (?,?,?,?)').run(matchId, user.id, user.name, text);
  const row = db.prepare('SELECT id, match_id, user_id, user_name, text, created_at FROM chat WHERE id=?').get(Number(info.lastInsertRowid));
  return row;
}

export function getChat(matchId, limit = 50) {
  return db.prepare('SELECT id, match_id, user_id, user_name, text, created_at FROM chat WHERE match_id=? ORDER BY id DESC LIMIT ?').all(matchId, limit).reverse();
}

// ----------------------------------------------------------------- summaries
function summaryFromRow(row) {
  let highlights = [];
  try { highlights = JSON.parse(row.highlights); } catch { highlights = []; }
  return { innings: Number(row.innings), team: row.team, summary: row.summary, highlights: Array.isArray(highlights) ? highlights : [] };
}

export function getInningsSummary(matchId, innings) {
  const row = db.prepare('SELECT * FROM innings_summaries WHERE match_id=? AND innings=?').get(matchId, innings);
  return row ? summaryFromRow(row) : null;
}

export function saveSummary(matchId, innings, team, summary, highlights) {
  db.prepare(`INSERT INTO innings_summaries(match_id, innings, team, summary, highlights) VALUES (?,?,?,?,?)
    ON CONFLICT(match_id, innings) DO UPDATE SET team=excluded.team, summary=excluded.summary, highlights=excluded.highlights`).run(
    matchId, innings, team, summary, JSON.stringify(highlights)
  );
  return getInningsSummary(matchId, innings);
}

export function getSummaries(matchId, limit = 10) {
  return db.prepare('SELECT * FROM innings_summaries WHERE match_id=? ORDER BY innings DESC LIMIT ?').all(matchId, limit).map(summaryFromRow).reverse();
}

// ------------------------------------------------------------------ sim state
export function loadSimState(matchId) {
  const row = db.prepare('SELECT state FROM sim_state WHERE match_id=?').get(matchId);
  if (!row) return null;
  try { return JSON.parse(row.state); } catch { return null; }
}

export function saveSimState(matchId, state) {
  db.prepare(`INSERT INTO sim_state(match_id, state, updated_at) VALUES (?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(match_id) DO UPDATE SET state=excluded.state, updated_at=CURRENT_TIMESTAMP`).run(matchId, JSON.stringify(state));
}

// -------------------------------------------------------------- AI fact sheet
export function getFacts(matchId, options = {}) {
  const match = getMatch(matchId);
  if (!match) return null;
  const innings = getCurrentInnings(matchId, options.innings);
  const rows = getInningsRows(matchId, innings);
  const score = computeScore(rows);
  const teamBatting = innings % 2 === 1 ? match.team_a : match.team_b;
  const teamBowling = innings % 2 === 1 ? match.team_b : match.team_a;

  const batterMap = new Map();
  const bowlerMap = new Map();
  const overMap = new Map();
  let lastWicket = null;

  for (const ball of rows) {
    const kind = extraKind(ball);
    const runs = Number(ball.runs) || 0;
    const extras = Number(ball.extras) || 0;

    let bat = batterMap.get(ball.batter);
    if (!bat) {
      bat = { name: ball.batter, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null };
      batterMap.set(ball.batter, bat);
    }
    if (kind !== 'wide') {
      bat.balls += 1;
      bat.runs += runs;
    }
    if (!kind) {
      if (runs === 4) bat.fours += 1;
      if (runs === 6) bat.sixes += 1;
    }
    if (ball.is_wicket) {
      bat.out = true;
      bat.dismissal = ball.wicket_type || 'out';
    }

    let bowl = bowlerMap.get(ball.bowler);
    if (!bowl) {
      bowl = { name: ball.bowler, balls: 0, runsConceded: 0, wickets: 0 };
      bowlerMap.set(ball.bowler, bowl);
    }
    if (isLegalBall(ball)) bowl.balls += 1;
    bowl.runsConceded += runs + extras;
    if (ball.is_wicket && !/run\s*out/i.test(String(ball.wicket_type || ''))) bowl.wickets += 1;

    const overNo = Number(ball.over_no);
    let over = overMap.get(overNo);
    if (!over) {
      over = { over_no: overNo, label: String(overNo + 1), runs: 0, wickets: 0, legal: 0 };
      overMap.set(overNo, over);
    }
    over.runs += runs + extras;
    if (ball.is_wicket) over.wickets += 1;
    if (isLegalBall(ball)) over.legal += 1;

    if (ball.is_wicket) lastWicket = ballForFacts(ball);
  }

  const batters = [...batterMap.values()].map((bat) => ({
    name: bat.name,
    runs: bat.runs,
    balls: bat.balls,
    fours: bat.fours,
    sixes: bat.sixes,
    boundaries: bat.fours + bat.sixes,
    out: bat.out,
    dismissal: bat.dismissal,
    strikeRate: bat.balls ? Number(((bat.runs / bat.balls) * 100).toFixed(2)) : 0,
  })).sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name));

  const bowlers = [...bowlerMap.values()].map((bowl) => ({
    name: bowl.name,
    balls: bowl.balls,
    runsConceded: bowl.runsConceded,
    wickets: bowl.wickets,
    economy: bowl.balls ? Number((bowl.runsConceded / (bowl.balls / 6)).toFixed(2)) : 0,
  })).sort((a, b) => b.wickets - a.wickets || a.economy - b.economy || a.name.localeCompare(b.name));

  const recentBalls = rows.slice(-12).map(ballForFacts);
  const lastBall = rows.length ? ballForFacts(rows[rows.length - 1]) : null;
  const overList = [...overMap.values()];
  const lastOverRaw = rows.length ? overMap.get(Number(rows[rows.length - 1].over_no)) : null;
  const pickOver = (over) => (over ? { over_no: over.over_no, label: over.label, runs: over.runs, wickets: over.wickets, balls: over.legal } : null);
  const lastOver = pickOver(lastOverRaw);
  const topOver = pickOver(overList.slice().sort((a, b) => b.runs - a.runs || a.over_no - b.over_no)[0] || null);

  const recentBatters = [];
  for (let index = rows.length - 1; index >= 0 && recentBatters.length < 2; index -= 1) {
    if (!recentBatters.includes(rows[index].batter)) recentBatters.push(rows[index].batter);
  }

  return {
    match: { id: match.id, title: match.title, team_a: match.team_a, team_b: match.team_b, status: match.status },
    innings,
    teamBatting,
    teamBowling,
    score,
    batters,
    bowlers,
    recentBalls,
    lastBall,
    lastWicket,
    lastOver,
    topOver,
    recentBatters,
    currentBowler: lastBall ? lastBall.bowler : null,
    extras: { total: score.extras, wides: score.wides, noBalls: score.noBalls },
    leaderboard: getLeaderboard(matchId, 5),
    chatCount: Number(db.prepare('SELECT COUNT(*) AS n FROM chat WHERE match_id=?').get(matchId).n),
    summaries: getSummaries(matchId, 5),
    totalDeliveries: rows.length,
    maxOvers: Math.max(1, Number(match.max_overs) || 6),
    chase: computeChase(matchId, innings),
    result: getResult(matchId, innings),
  };
}
