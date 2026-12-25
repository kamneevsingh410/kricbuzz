import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AI_SCRIPT = path.resolve(__dirname, '../ai/krikbuzz_ai.py');
const DEFAULT_TIMEOUT = 2500;

export function pythonCandidates() {
  if (process.env.PYTHON_BIN) return [{ cmd: process.env.PYTHON_BIN, args: [] }];
  if (process.platform === 'win32') {
    return [
      { cmd: 'py', args: ['-3'] },
      { cmd: 'python', args: [] },
      { cmd: 'python3', args: [] },
    ];
  }
  return [
    { cmd: 'python3', args: [] },
    { cmd: 'python', args: [] },
  ];
}

class PythonEngine {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.starting = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stopping = false;
    this.restartTimer = null;
    this.restartDelay = 500;
    this.warned = false;
    this.stats = { requests: 0, ok: 0, fallbacks: 0, restarts: 0 };
  }

  isReady() {
    return this.ready;
  }

  _warn(error) {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[ai] Python engine unavailable, using built-in fallback: ${error?.message || error}`);
  }

  start() {
    if (this.ready && this.proc) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => { this.starting = null; });
    return this.starting;
  }

  _start() {
    return new Promise((resolve, reject) => {
      const candidates = pythonCandidates();
      const tryNext = (index, lastError) => {
        if (index >= candidates.length) {
          reject(lastError || new Error('No Python 3 interpreter found. Install Python 3 or set PYTHON_BIN.'));
          return;
        }
        const { cmd, args } = candidates[index];
        let proc;
        try {
          proc = spawn(cmd, [...args, AI_SCRIPT], {
            cwd: path.dirname(AI_SCRIPT),
            env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          });
        } catch (error) {
          tryNext(index + 1, error);
          return;
        }

        let settled = false;
        let buffer = '';
        const fail = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try { proc.kill(); } catch { /* already gone */ }
          tryNext(index + 1, error);
        };
        const timer = setTimeout(() => fail(new Error(`${cmd} did not start the AI engine in time.`)), 5000);

        proc.on('error', (error) => fail(error));
        proc.stderr.setEncoding('utf8');
        proc.stderr.on('data', (chunk) => {
          const text = String(chunk).trim();
          if (text && process.env.AI_DEBUG) console.warn(`[ai] ${text}`);
        });
        proc.on('exit', (code) => {
          if (!settled) {
            fail(new Error(`AI engine exited early (code ${code}).`));
            return;
          }
          if (this.proc === proc) this._handleExit(code);
        });

        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (chunk) => {
          buffer += chunk;
          let newline = buffer.indexOf('\n');
          while (newline >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf('\n');
            if (!line) continue;
            let message;
            try { message = JSON.parse(line); } catch { continue; }
            if (!settled) {
              if (message.type === 'ready') {
                settled = true;
                clearTimeout(timer);
                this.proc = proc;
                this.ready = true;
                this.restartDelay = 500;
                this.warned = false;
                resolve();
              }
            } else {
              this._handleMessage(message);
            }
          }
        });
      };
      tryNext(0, null);
    });
  }

  _handleExit(code) {
    this.proc = null;
    this.ready = false;
    const error = new Error(`AI engine stopped (code ${code}).`);
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    if (this.stopping) return;
    this.stats.restarts += 1;
    clearTimeout(this.restartTimer);
    const delay = this.restartDelay;
    this.restartDelay = Math.min(10000, this.restartDelay * 2);
    this.restartTimer = setTimeout(() => { this.start().catch((err) => this._warn(err)); }, delay);
    this.restartTimer.unref?.();
  }

  _handleMessage(message) {
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.ok) {
      this.stats.ok += 1;
      entry.resolve(message.result);
    } else {
      entry.reject(new Error(message.error || 'AI engine error.'));
    }
  }

  async request(task, payload, timeoutMs = DEFAULT_TIMEOUT) {
    let startTimer;
    await Promise.race([
      this.start(),
      new Promise((_, reject) => {
        startTimer = setTimeout(() => reject(new Error('AI engine start timed out.')), timeoutMs);
        startTimer.unref?.();
      }),
    ]).finally(() => clearTimeout(startTimer));
    const proc = this.proc;
    if (!proc) throw new Error('AI engine is not running.');
    const id = this.nextId++;
    this.stats.requests += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`AI task ${task} timed out.`));
      }, timeoutMs);
      this.pending.set(id, { timer, resolve, reject });
      try {
        proc.stdin.write(`${JSON.stringify({ id, task, payload })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async close() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    const error = new Error('AI engine closed.');
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    if (this.proc) {
      try { this.proc.stdin.end(); } catch { /* ignore */ }
      try { this.proc.kill(); } catch { /* ignore */ }
    }
    this.proc = null;
    this.ready = false;
  }
}

const engine = new PythonEngine();

async function call(task, payload, timeoutMs) {
  try {
    return await engine.request(task, payload, timeoutMs);
  } catch (error) {
    engine.stats.fallbacks += 1;
    engine._warn(error);
    return null;
  }
}

// ------------------------------------------------------- built-in safety net
// The Python engine is the primary AI. These small deterministic fallbacks make
// sure the live feed and moderation never fail if Python is missing or busy.
const FALLBACK_PROFANITY = /\b(fuck\w*|shit\w*|bitch\w*|asshole|arsehole|bastard\w*|cunt\w*|dick\w*|whore\w*|slut\w*|prick|wanker|twat|madarchod|bhosdi\w*|chutiya|chutia|gandu|randi|nigger\w*|nigga\w*|faggot\w*|retard\w*|kys|idiot\w*|moron\w*|imbecile\w*|stfu)\b/i;
const FALLBACK_THREAT = /\b(kill\s+(yourself|urself|you|him|her|them)|go\s+die|hope\s+(you|u)\s+die|you\s+should\s+die|i\s+(will|ll|am\s+going\s+to|gonna)\s+(kill|hurt|stab|shoot)\s+(you|u)|hunt\s+(you|u)\s+down)\b/i;
const FALLBACK_TARGET = /\b(you|u|ur|youre|you're|he|she|they|this|that)\b(?:\s+\w+){0,4}\s+(stupid|dumb|ugly|loser|trash|useless|pathetic|worthless|garbage)\b/i;

function fallbackModerate(text) {
  const value = String(text || '');
  if (FALLBACK_THREAT.test(value) || FALLBACK_PROFANITY.test(value) || FALLBACK_TARGET.test(value)) {
    return { allowed: false, reason: 'Message blocked: abusive language is not allowed.' };
  }
  return { allowed: true, reason: '' };
}

function fallbackCommentary(ball) {
  const batter = ball.batter || 'The batter';
  const bowler = ball.bowler || 'The bowler';
  const runs = Number(ball.runs) || 0;
  const extras = Number(ball.extras) || 0;
  if (ball.is_wicket) return `${bowler} to ${batter}, OUT! ${ball.wicket_type || ''}.`.replace(/\s+\.$/, '.');
  if (ball.extra_type) return `${ball.extra_type} from ${bowler} to ${batter}, ${extras} extra${extras === 1 ? '' : 's'} added.`;
  if (runs === 6) return `Six! ${batter} smashes ${bowler} over the ropes.`;
  if (runs === 4) return `Four! ${batter} finds the gap off ${bowler}.`;
  if (runs === 0) return `Dot ball. ${batter} can't score off ${bowler}.`;
  return `${batter} scores ${runs} run${runs === 1 ? '' : 's'} off ${bowler}.`;
}

function fallbackAsk(question, facts) {
  const q = String(question || '').toLowerCase();
  const score = facts?.score;
  const batters = Array.isArray(facts?.batters) ? facts.batters : [];
  const chase = facts?.chase;
  const result = facts?.result;
  if (/\btarget\b|\bchase\b|\bhow many\b.{0,30}\b(need|needs|left|remaining|required)\b|\b(runs?|balls?|overs?)\s+(needed|required|left|remaining)\b/.test(q)) {
    if (!chase) return "I can't answer that because the recorded data does not include a target for this innings.";
    return `${chase.chasingTeam} need ${chase.runsNeeded} runs from ${chase.ballsLeft} balls to reach ${chase.target}.`;
  }
  if (/\bwho\s+(won|wins|is winning)\b|\bmatch result\b|\bwhat is the result\b/.test(q)) {
    if (result) return result.result;
    if (chase) return `The match is still in progress. ${chase.chasingTeam} need ${chase.runsNeeded} runs from ${chase.ballsLeft} balls.`;
    return "I can't answer that because the match result is not recorded yet.";
  }
  if (/top scorer|most runs|highest scorer|leading run/.test(q)) {
    if (!batters.length) return "I can't answer that yet because no batting data has been recorded for this innings.";
    const top = batters[0];
    return `${top.name} is the top scorer in this innings with ${top.runs} runs from ${top.balls} balls.`;
  }
  if (score && /score|total|run rate|overs|wicket/.test(q)) {
    return `${facts.teamBatting || 'The batting team'} are ${score.runs}/${score.wickets} after ${score.overs} overs, with a run rate of ${score.runRate}.`;
  }
  return "I can't answer that from the recorded match data. Try asking about the score, top scorer, run rate, wickets or the last ball.";
}

function fallbackSummary(facts) {
  const score = facts?.score;
  const batters = Array.isArray(facts?.batters) ? facts.batters : [];
  const bowlers = Array.isArray(facts?.bowlers) ? facts.bowlers : [];
  if (!score || !batters.length) return null;
  const team = facts.teamBatting || 'The batting side';
  const summary = `${team} finished the innings on ${score.runs}/${score.wickets} after ${score.overs} overs.`;
  const top = batters[0];
  const highlights = [`${top.name} top-scored with ${top.runs} run${top.runs === 1 ? '' : 's'} from ${top.balls} balls.`];
  const best = bowlers[0];
  if (best) highlights.push(`${best.name} took ${best.wickets} wicket${best.wickets === 1 ? '' : 's'} for ${best.runsConceded} runs.`);
  if (facts.topOver) highlights.push(`The biggest over was over ${facts.topOver.label}, which went for ${facts.topOver.runs} runs.`);
  while (highlights.length < 3) highlights.push('The innings is complete.');
  return { summary, highlights: highlights.slice(0, 3) };
}

export function warmup() {
  engine.start().catch((error) => engine._warn(error));
}

export function aiStatus() {
  return { engine: 'krikbuzz-ai', ready: engine.isReady(), stats: { ...engine.stats } };
}

export function shutdownAi() {
  return engine.close();
}

// ------------------------------------------------------------- public tasks
export async function moderateMessage(text) {
  const result = await call('moderate', { text }, 1500);
  if (result && typeof result.allowed === 'boolean') {
    return { allowed: result.allowed, reason: typeof result.reason === 'string' ? result.reason : '' };
  }
  return fallbackModerate(text);
}

export async function commentaryForBall(ball) {
  const result = await call('commentary', { ball }, 2000);
  const line = result && typeof result.commentary === 'string' ? result.commentary.trim() : '';
  return line || fallbackCommentary(ball);
}

export async function askWithGroundedData(question, facts) {
  const result = await call('ask', { question, facts }, 3000);
  const answer = result && typeof result.answer === 'string' ? result.answer.trim() : '';
  return answer || fallbackAsk(question, facts);
}

export async function generateInningsSummary(facts) {
  const result = await call('summary', { facts }, 3000);
  if (result && typeof result.summary === 'string' && Array.isArray(result.highlights) && result.highlights.length >= 3) {
    return { summary: result.summary, highlights: result.highlights.slice(0, 3).map(String) };
  }
  return fallbackSummary(facts);
}
