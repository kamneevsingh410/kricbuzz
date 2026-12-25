import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const configuredPath = process.env.DB_PATH || path.resolve('data/krikbuzz.sqlite');
if (configuredPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(configuredPath)), { recursive: true });

export const db = new Database(configuredPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'live',
  team_a TEXT NOT NULL, team_b TEXT NOT NULL,
  max_overs INTEGER NOT NULL DEFAULT 6,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS balls (
  id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL REFERENCES matches(id),
  seq INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL,
  ball_no INTEGER NOT NULL, batter TEXT NOT NULL, bowler TEXT NOT NULL,
  runs INTEGER NOT NULL, extras INTEGER NOT NULL DEFAULT 0, extra_type TEXT,
  is_wicket INTEGER NOT NULL DEFAULT 0, wicket_type TEXT, commentary TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(match_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over ON balls(match_id, innings, over_no);
CREATE TABLE IF NOT EXISTS predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, user_id INTEGER NOT NULL,
  innings INTEGER NOT NULL, over_no INTEGER NOT NULL, bucket TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0, scored INTEGER NOT NULL DEFAULT 0,
  UNIQUE(match_id, user_id, innings, over_no)
);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS innings_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, innings INTEGER NOT NULL,
  team TEXT NOT NULL, summary TEXT NOT NULL, highlights TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(match_id, innings)
);
CREATE TABLE IF NOT EXISTS sim_state (
  match_id TEXT PRIMARY KEY, state TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS match_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, match_no INTEGER NOT NULL,
  innings INTEGER NOT NULL, winner TEXT, margin TEXT, result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(match_id, match_no)
);
`);

// Older databases were created before max_overs existed.
const matchColumns = db.prepare('PRAGMA table_info(matches)').all().map((column) => column.name);
if (!matchColumns.includes('max_overs')) db.exec('ALTER TABLE matches ADD COLUMN max_overs INTEGER NOT NULL DEFAULT 6');

export function ensureDemoMatch(maxOvers = Number(process.env.SIM_OVERS || 6)) {
  const overs = Math.max(1, Math.min(50, Number(maxOvers) || 6));
  db.prepare(`INSERT INTO matches(id, title, team_a, team_b, status, max_overs)
    VALUES('demo', 'India vs Australia · Demo Match', 'India', 'Australia', 'live', ?)
    ON CONFLICT(id) DO UPDATE SET max_overs=excluded.max_overs`).run(overs);
}
