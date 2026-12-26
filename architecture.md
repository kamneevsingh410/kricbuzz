# Architecture

Krikbuzz Live is a real-time cricket match centre. It has a Node.js/Express server, a React client built with Vite, a SQLite database, an optional Redis pub/sub bus, a Python AI engine with a JS fallback, and a live cricket feed adapter. The demo match is simulated in process; ICC matches are read from a public feed.

## Components

- `server/index.js` starts the HTTP server, the WebSocket server, the bus, the AI engine, and the demo simulator.
- `server/app.js` builds the Express app: routes, auth, rate limits, metrics, and static file serving.
- `server/store.js` holds all match, ball, score, prediction, chat, summary, and result logic on top of SQLite.
- `server/db.js` opens the SQLite database and creates the schema.
- `server/events.js` creates balls, publishes them, scores overs, computes results, and triggers AI commentary and summaries.
- `server/bus.js` provides in-process pub/sub, with optional Redis for multi-instance fan-out.
- `server/simulator.js` generates demo balls every `SIM_INTERVAL_MS` for the `demo` match.
- `server/icc.js` reads and normalizes the live cricket feed, enriches live matches, builds analysis and scorecards, and caches results.
- `server/ai.js` runs the Python AI engine as a child process and falls back to built-in JS logic.
- `ai/krikbuzz_ai.py` is the Python AI worker (standard library only).
- `client/` is the React 18 app built with Vite.
- `api/index.js` is the Vercel serverless entry.

## Data flow

1. A ball is created by the simulator (`server/simulator.js`) or by an admin via `POST /api/matches/:id/simulate`.
2. `events.createBallAndPublish` stores the ball in SQLite (`store.createBall`), then publishes a `ball` message to the bus for that match.
3. The WebSocket hub in `server/index.js` fans the message out to connected clients for that match.
4. AI commentary is generated asynchronously and published later as a `commentary` message; it never blocks the ball feed.
5. When an over completes, predictions are scored and a `leaderboard` message is published.
6. In a chase, a `result` message is published when the match is decided.
7. ICC matches are read from the public feed by `server/icc.js`, cached in memory, enriched with summaries, and served via `/api/icc/matches` and `/api/icc/matches/:id/scorecard`.

## Storage

SQLite (`better-sqlite3`) with WAL mode. Tables:

- `users` — accounts with role (`fan` or `admin`).
- `matches` — match metadata (id, title, teams, status, max_overs).
- `balls` — sequenced deliveries with `seq` unique per match; indexes on `(match_id, seq)` and `(match_id, innings, over_no)`.
- `predictions` — fan picks per over, scored on over completion.
- `chat` — moderated chat messages.
- `innings_summaries` — AI-generated innings summaries.
- `sim_state` — simulator state for the demo match.
- `match_results` — computed chase results.

The demo match (`demo`) is seeded on startup. Auth uses JWT signed with `JWT_SECRET`.

## Realtime transport

- WebSocket at `/ws?matchId=<id>&since=<seq>`.
- The server subscribes to the bus first, then replays stored balls after `since`, then sends `{type:"ready", matchId, seq}` and switches to live fan-out.
- Slow consumers (buffered amount over 1 MB) are terminated.
- Heartbeat pings every 30 seconds.
- The client falls back to polling `/api/matches/:id/balls` after two failed socket attempts (used on serverless hosts without WebSockets).
- Multi-instance fan-out uses Redis pub/sub when `REDIS_URL` is set.

## AI engine

- `ai/krikbuzz_ai.py` is a long-running JSON-lines worker over stdin/stdout.
- `server/ai.js` spawns it, sends tasks, and restarts it on exit.
- Tasks: `commentary`, `summary`, `ask`, `moderate`.
- The Python engine uses only the standard library.
- If Python is unavailable, built-in JS fallbacks in `server/ai.js` handle moderation, commentary, ask, and summaries.
- Answers are grounded in stored match facts (`store.getFacts`) and refuse questions the data cannot answer.

## ICC live wire

- Source: public ESPN cricket scoreboard feed (`ICC_FEED_URL`) and summary feed (`ICC_SUMMARY_BASE`).
- `normalizeFeed` reads events, ranks by status (live, upcoming, completed), and sorts by time.
- `enrichLiveMatch` fetches the summary for live matches and adds innings, venue, officials, leaders, and analysis.
- `livePriority` orders live matches so a limited-overs chase shows first, then a match with a projection, then others.
- `buildAnalysis` computes run rate, required run rate, projected score, win estimate, current batters/bowlers, recent overs, and deliveries.
- `buildScorecard` builds batting, bowling, extras, did-not-bat, and totals from the summary.
- In-memory caches: scoreboard (`ICC_CACHE_MS`, default 5 s) and summaries (`ICC_SUMMARY_CACHE_MS`, default 5 s).
- No WebSocket push from the provider; the client polls `/api/icc/matches` every 8 seconds.

## Client

- React 18 + Vite. Main component in `client/src/App.jsx`.
- Pages: live ICC centre, demo match fan zone (score, charts, predictions, chat, ask, leaderboard).
- ICC scorecard shown in a modal built from API data, with no redirect to provider pages.
- Polls ICC matches every 8 seconds (skips when tab hidden, refreshes on visibility change).
- Live scorecard modal refreshes every 8 seconds.
- Accessible: skip link, ARIA roles, keyboard tabs, modal focus handling, responsive layout.

## Deployment

- Single process: `npm run build && npm start` serves the built client from `dist/`.
- Dev: `npm run dev` runs API and Vite dev server with proxy.
- Vercel: `vercel.json` and `api/index.js` provide serverless entry. On serverless, SQLite lives in `/tmp` (not persistent), WebSockets are unavailable (client polls), and Python is unavailable (JS fallbacks handle AI).
- Redis optional for multi-instance fan-out.