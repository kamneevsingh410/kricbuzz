# Krikbuzz Live

A real-time cricket match centre. It shows live ICC match scores, opens a full scorecard inside the app, adds live match analysis and charts, and runs a fan zone with over predictions, moderated chat, a leaderboard and grounded AI answers.

## Features

- **Live ICC match centre**: reads live, upcoming and completed matches from a public cricket feed. When a match is live, the live match is shown first with score, innings, top performers and officials.
- **Live analysis**: current run rate, required run rate (when chasing), expected score at the current run rate, a win estimate, current and other bowler details, batters, runs per over for recent overs and a score projection chart.
- **Live ball-by-ball timeline**: the latest deliveries from the live match feed, newest first, with over, bowler to batter, commentary and score.
- **On-page scorecard**: a "View scorecard" button on every match opens a modal built by Krikbuzz Live. It shows batting, bowling, extras, did-not-bat and totals. No link sends the user to a provider page. Live scorecards refresh every 15 seconds while open.
- **Demo match**: used when no ICC match is live and as the fan zone on the live page. A simulator adds one ball every 2.5 seconds. The demo match has ball-by-ball commentary, charts, predictions, chat, ask and the leaderboard.
- **AI engine**: the project's own small Python AI, written with the standard library only, generates commentary, innings summaries, grounded answers and chat moderation. It refuses questions the recorded data cannot answer. If Python is not available, `server/ai.js` falls back to a small built-in version.
- **Over predictions**: pick a runs bucket (`0-5`, `6-10`, `11+`) before an over starts. Picks lock at the first ball of the over. 10 points for an exact bucket, 3 points for an adjacent bucket. The leaderboard updates live.
- **Fan chat**: 5 messages per 10 seconds per fan, with AI moderation (blocked messages return HTTP 422).
- **Grounded ask**: answers use only stored match data (score, top scorer, sixes, wickets, target, result and more).
- **Accessible, responsive UI**: daylight stadium theme, keyboard-friendly tabs, skip link, ARIA roles, modal focus handling and layouts for desktop and mobile.

## Tech stack

- **Server**: Node.js (>= 20), Express, `ws` WebSocket server, `better-sqlite3`, bcrypt, JWT.
- **Client**: React 18 on Vite.
- **AI**: Python 3, standard library only (`ai/krikbuzz_ai.py`, `ai/engine/`).
- **Live data**: public ESPN cricket scoreboard and summary feeds (see [Live data](#live-data)).

## Quick start

Requirements: Node.js 20 or newer, and Python 3 (optional; the JS fallback keeps the app working without it).

```bash
npm install
npm run dev
```

`npm run dev` starts the API on `http://127.0.0.1:3001` and the Vite client with a proxy for `/api` and `/ws`.

Single-process run with the built client:

```bash
npm run build
npm start
```

Then open `http://127.0.0.1:3001`.

### Default admin account

The admin account is used for `POST /api/matches/:id/simulate` (add a ball by hand).

- Email: `admin@krikbuzz.local`
- Password: `ChangeMe123!`

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to change these values.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | API server and Vite dev client together |
| `npm run dev:server` | API server only, with file watch |
| `npm run dev:client` | Vite dev client only |
| `npm run build` | Build the React client to `dist/` |
| `npm start` | Run `server/index.js` and serve `dist/` when it exists |
| `npm test` | Run the Node test suite (`node --test`) |

Python AI tests:

```bash
py -3 -m unittest discover -s ai -t ai -p "test_*.py"
```

On Linux or macOS use `python3` in place of `py -3`.

## Environment variables

Copy `.env.example` to `.env` and set the values you need. The server loads `.env` with `dotenv`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | HTTP and WebSocket port |
| `DB_PATH` | `data/krikbuzz.sqlite` | SQLite database file |
| `JWT_SECRET` | development placeholder | Signing secret for auth tokens. Set a long random value in production. |
| `ADMIN_EMAIL` | `admin@krikbuzz.local` | Admin account email |
| `ADMIN_PASSWORD` | `ChangeMe123!` | Admin account password |
| `TRUST_PROXY` | off | Express `trust proxy` value when the app runs behind a reverse proxy |
| `SIM_INTERVAL_MS` | `2500` | Demo ball interval |
| `SIM_OVERS` | `6` | Demo overs per innings |
| `DISABLE_SIMULATOR` | off | Set to `1` to stop the demo simulator |
| `SERVE_STATIC` | on | Set to `0` to serve the API only |
| `REDIS_URL` | unset | Use Redis pub/sub instead of the in-process bus |
| `PYTHON_BIN` | auto-detected | Python 3 interpreter for the AI engine |
| `LOGIN_RATE_LIMIT` | `10` | Login attempts per minute per IP and email |
| `SIGNUP_RATE_LIMIT` | `20` | Signups per 10 minutes per IP |
| `ASK_RATE_LIMIT` | `30` | Ask requests per minute per IP |
| `ICC_FEED_URL` | ESPN cricket scorepanel feed | Scoreboard feed URL |
| `ICC_SUMMARY_BASE` | ESPN cricket summary base | Base URL for match summaries |
| `ICC_ENRICH_LIVE` | on | Set to `0` to skip summary enrichment for live matches |
| `ICC_CACHE_MS` | `5000` | Scoreboard cache time in milliseconds |
| `ICC_SUMMARY_CACHE_MS` | `5000` | Summary cache time in milliseconds |
| `VITE_API_TARGET` | `http://127.0.0.1:3001` | API target for the Vite dev proxy |

## Live data

The official ICC website blocks direct server reads with HTTP 403. Krikbuzz Live therefore reads live ICC and world cricket data from the public ESPN cricket scoreboard feed and match summary feed. The app keeps all links on its own pages: it does not send the user to a provider page for a scorecard.

- Scoreboard: `https://site.web.api.espn.com/apis/site/v2/sports/cricket/scorepanel`
- Summary: `https://site.api.espn.com/apis/site/v2/sports/cricket/<leagueId>/summary?event=<eventId>`

Live matches are enriched with the summary: innings, venue, officials, top performers and live analysis. The same summary builds the on-page scorecard. Some matches have an empty provider summary before play starts; the scorecard modal then says the scorecard is not available yet.

When more than one match is live, the app shows the most useful match first: a limited-overs chase, then a limited-overs match with an expected score, then other live matches. Ties keep the feed order.

Refresh times: the browser asks our server for the watch list every 8 seconds (and again when the tab becomes visible), the server caches the scoreboard for 5 seconds and summaries for 5 seconds, and an open live scorecard refreshes every 8 seconds. ESPN sends the scorepanel with `Cache-Control: max-age=3` and summaries with `max-age=9`, so these times stay close to the upstream update speed.

Push updates: no public WebSocket or server-sent event feed was found for live cricket scores from ESPN. The ESPNcricinfo consumer API (`hs-consumer-api.espncricinfo.com`) returned HTTP 403. The app therefore uses short polling for ICC scores. The demo match keeps its own WebSocket stream.

## API

All API routes are prefixed with `/api`. JSON in, JSON out.

### Health and status

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | Returns exactly `{ "status": "ok" }` |
| GET | `/api/status` | Database, AI engine, simulator and realtime status |
| GET | `/api/metrics` | Request, latency, realtime, AI and database counters |
| GET | `/api/ai/status` | AI engine state and call counters |

### Auth

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/auth/signup` | Body `{ name, email, password }`. Returns `201` with `{ token, user }`. |
| POST | `/api/auth/login` | Body `{ email, password }`. Returns `{ token, user }`. |

Send the token as `Authorization: Bearer <token>`.

### Matches (demo match)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/matches` | List matches with score, chase state and result |
| GET | `/api/matches/:id/balls?since=<seq>` | Balls with `seq` greater than `since` (`{ balls }`) |
| GET | `/api/matches/:id/summaries` | AI innings summaries |
| GET | `/api/matches/:id/predictions/me` | Your picks (auth) |
| POST | `/api/matches/:id/predictions` | Body `{ innings, over, bucket }` (auth) |
| GET | `/api/matches/:id/leaderboard` | Ranked fans and points |
| GET | `/api/matches/:id/chat` | Last chat messages |
| POST | `/api/matches/:id/chat` | Body `{ text }` (auth). Returns `422` when moderation blocks the message. |
| POST | `/api/matches/:id/ask` | Body `{ question }`. Returns `{ answer }`. |
| POST | `/api/matches/:id/simulate` | Add one ball by hand (admin only) |

### ICC live wire

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/icc/matches` | `{ source, note, updated_at, stale, matches }` |
| GET | `/api/icc/matches/:id/scorecard` | `{ match, innings }` with batting, bowling, extras, did-not-bat and totals. Accepts `icc-<eventId>` or the raw event id. Returns `404` for an unknown match and `502` when the summary is unavailable. |

Each live match carries an `analysis` object:

```json
{
  "batting_team": "South Africa Women",
  "bowling_team": "India Women",
  "run_rate": 8.63,
  "required_run_rate": null,
  "projected_score": 173,
  "target": null,
  "runs_needed": null,
  "balls_left": null,
  "win": { "batting": 64, "bowling": 36 },
  "current_batter": { "name": "Nadine de Klerk", "runs": 8, "balls": 6, "fours": 1, "sixes": 0 },
  "current_bowler": { "name": "Prema Rawat", "style": "Right-arm offbreak", "overs": "3.5", "maidens": 0, "runs": 21, "wickets": 1, "economy": 5.48 },
  "recent_overs": [{ "over": 15, "runs": 9, "wickets": 0 }],
  "deliveries": [{ "over": "15.5", "runs": 0, "wicket": false, "boundary": false, "badge": "0", "batter": "Nadine de Klerk", "bowler": "Prema Rawat", "short_text": "Rawat to de Klerk, no run", "text": "down the ground but ends up yorking herself. Defended in the end", "score": "134/6" }]
}
```

Run rates, expected score and win estimate use the recorded score only. They are a guide, not a prediction.

### WebSocket

Connect to `/ws?matchId=<id>&since=<seq>`.

- The server subscribes first, replays stored balls after `since`, then sends `{ "type": "ready", "matchId", "seq" }` and switches to live fan-out.
- Ball messages have `type: "ball"` and an increasing integer `seq`. Live fan-out targets under one second.
- Other message types: `commentary`, `chat`, `leaderboard`, `result`, `summary`.
- Static and serverless hosts do not support WebSockets. The client falls back to polling `/api/matches/:id/balls` after two failed socket attempts.

## Scorecard

`GET /api/icc/matches/:id/scorecard` reads the match summary and builds our own scorecard:

- **Innings**: team, score, overs, run rate, note.
- **Batting**: batter, how out, runs, balls, fours, sixes, strike rate.
- **Bowling**: bowler, overs, maidens, runs, wickets, economy.
- **Extras**: total, byes, leg byes, wides, no balls.
- **Did not bat**: squad players who did not bat.

The client shows the scorecard in a modal on the same page. Escape, the close button and the overlay close it. No external scorecard links are shown.

## Own AI engine

`ai/krikbuzz_ai.py` is a long-running JSON-lines worker. `server/ai.js` starts it and sends tasks over stdin/stdout:

- `commentary`: one line for a ball.
- `summary`: innings summary and three highlights.
- `ask`: grounded answer from match facts, with refusals when data is missing.
- `moderate`: chat moderation decision.

The Python engine uses only the standard library. The JS fallback in `server/ai.js` keeps moderation, commentary, ask and summaries working when Python is not found.

## Project structure

```
ai/                 Python AI engine and tests
api/index.js        Vercel serverless entry
client/src/         React client (App.jsx, api.js, style.css)
public/             Static assets and service worker
server/             app.js (routes), index.js (HTTP + WS + simulator)
                    icc.js (live feed, analysis, scorecard)
                    store.js, db.js, ai.js, events.js, bus.js, simulator.js
tests/              Node test suite (API, realtime, ICC wire, AI)
```

## Deployment

`vercel.json` and `api/index.js` provide a Vercel setup. On serverless:

- SQLite lives in `/tmp` and does not persist across cold starts.
- WebSockets are not available; the client uses API polling.
- The Python child process is not available; the JS fallbacks handle AI tasks.
- Set `JWT_SECRET` in the project environment variables.

## Tests

```bash
npm test
```

The suite covers health and auth, sequenced ball replay, WebSocket fan-out and replay, prediction locking and scoring, leaderboard, chat rate limits and moderation, grounded ask, the chase engine, admin simulate, the ICC wire, live analysis and the scorecard endpoint.

Python AI tests:

```bash
py -3 -m unittest discover -s ai -t ai -p "test_*.py"
```
