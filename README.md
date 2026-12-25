# Krikbuzz Live

A full-stack, always-live cricket match centre: mobile-first React client, Express + WebSocket API, SQLite persistence, a built-in ball simulator, and **Krikbuzz's own small AI engine written in Python** (standard library only, no external LLM and no API keys).

## What is inside

<<<<<<< HEAD
- **Live scoreboard** — runs, wickets, overs (legal balls only), run rate, current innings, batting side, chase target, required run rate and a result line when a match is decided.
- **Chase and target engine** — innings are paired: odd innings sets a total, even innings chases it. The server stores one result per pair, broadcasts a `result` event, and the AI can answer target, runs needed, required rate, balls left and result questions.
- **Match charts** — runs-per-over bars (with wicket markers) and a cumulative-runs worm, drawn as SVG from ball data already in the client.
=======
- **Live scoreboard** — runs, wickets, overs (legal balls only), run rate, current innings and batting side.
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
- **Ball-by-ball feed** — every delivery stored with a per-match sequence number; wides and no-balls do not count as legal balls.
- **Realtime WebSocket hub** — every ball is fanned out to every connected fan; a reconnecting fan sends its last `seq` and gets every missed ball, in order, before live ones.
- **Over predictions** — choose a runs bucket (`0-5`, `6-10`, `11+`) for the next over. Locked when the over starts, one pick per fan per over, 10 points exact / 3 points adjacent, live leaderboard.
- **Fan chat** — realtime per match, 5 messages per 10 seconds, AI moderation blocks abuse with HTTP 422.
<<<<<<< HEAD
- **Own AI engine (Python)** — one line of commentary per ball, grounded "Ask the match" (including chase and result questions), chat moderation and an innings summary with 3 highlights when an innings ends.
- **PWA + extras** — offline scorecard from a service worker + local snapshot, browser push notifications for wickets, optional Redis pub/sub for scaling the WebSocket hub across instances.
- **Production basics** — request ids, security headers, structured access logs, `/api/status`, `/api/metrics`, and rate limits on login, signup and Ask.
=======
- **Own AI engine (Python)** — one line of commentary per ball, grounded "Ask the match", chat moderation and an innings summary with 3 highlights when an innings ends.
- **PWA + extras** — offline scorecard from a service worker + local snapshot, browser push notifications for wickets, optional Redis pub/sub for scaling the WebSocket hub across instances.
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e

## Architecture

```
 React client (Vite, mobile-first PWA)
        │  REST /api/*            │  WebSocket /ws?matchId=demo&since=<seq>
        ▼                         ▼
 Express API + WebSocket hub (Node)
   ├── auth (bcrypt + JWT, roles fan/admin enforced on the server)
   ├── matches, balls, predictions, chat, ask, admin simulate
   ├── SQLite (better-sqlite3, WAL)  ← single source of truth
   ├── ball simulator (demo match, one ball every 2.5 s, loops innings forever)
   ├── event bus (in-process, or Redis pub/sub when REDIS_URL is set)
   └── AI bridge (newline JSON over stdio, with deterministic fallback)
             │
             ▼
   Python AI engine  ai/krikbuzz_ai.py (pure standard library)
     ├── moderation.py  lexicon + pattern classifier (leetspeak, repeats, spaced letters)
     ├── commentary.py  seeded template grammar for ONE delivery only
     ├── intent.py      small Naive Bayes intent classifier (trained at start-up)
     ├── answer.py      grounded Q&A + numeric guardrail
     └── summary.py     innings summary + exactly 3 grounded highlights
```

No Groq, OpenAI or other external AI provider is used. The previous Groq integration and its environment variables are removed.

## Requirements

- Node.js 20 or newer (tested on Node 24)
- Python 3.9 or newer (tested on Python 3.13). On Windows the server auto-detects the `py -3` launcher, then `python`, then `python3`. Set `PYTHON_BIN` to force a specific interpreter.

## Run locally

```bash
npm install
cp .env.example .env      # optional: set JWT_SECRET and admin credentials
npm run dev
```

Open http://127.0.0.1:5173. The API and WebSocket hub run on http://127.0.0.1:3001 (Vite proxies `/api` and `/ws`).

For a single production-style server:

```bash
npm run build
npm start
```

Then open http://127.0.0.1:3001. The server serves `dist/` when it exists.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | API + WebSocket port (`0` picks a free port). |
| `JWT_SECRET` | dev value | Signing secret for bearer tokens. Set a long random value in production. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `admin@krikbuzz.local` / `ChangeMe123!` | Signing up with both values creates an `admin` account. Signup with `ADMIN_EMAIL` and another password returns `403`, so a fan cannot take the admin email. Never keep defaults in production. |
| `DB_PATH` | `data/krikbuzz.sqlite` | SQLite file path. |
| `PYTHON_BIN` | auto-detect | Python interpreter for the AI engine. |
| `SIM_INTERVAL_MS` | `2500` | Simulator tick. Default is under the 3-second limit. |
<<<<<<< HEAD
| `SIM_OVERS` | `6` | Overs per simulated innings (also stored as the demo match `max_overs` for target and result maths). The simulator then starts the next innings and loops forever. |
| `LOGIN_RATE_LIMIT` | `10` | Login attempts per email per IP in 60 seconds. Extra attempts get `429` with `Retry-After`. |
| `SIGNUP_RATE_LIMIT` | `20` | Signup attempts per IP in 10 minutes. |
| `ASK_RATE_LIMIT` | `30` | "Ask the match" requests per IP in 60 seconds. |
| `TRUST_PROXY` | unset | Makes rate limits use the client IP from `X-Forwarded-For` when the app runs behind a reverse proxy. Accepts a hop count (for example `1`), an IP/CIDR list, or express keywords such as `loopback`. When unset, the header is ignored and the socket address is used, so a fan cannot spoof a new IP. |
| `ICC_FEED_URL` | ESPN public cricket scorepanel | JSON feed for live ICC and world cricket matches. |
| `ICC_CACHE_MS` | `30000` | In-memory cache time for the live cricket feed. |
=======
| `SIM_OVERS` | `6` | Overs per simulated innings. The simulator then starts the next innings and loops forever. |
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
| `DISABLE_SIMULATOR` | unset | Set to `1` to turn the demo simulator off (used by tests). |
| `REDIS_URL` | unset | Enables Redis pub/sub fan-out across multiple WebSocket instances. |
| `SERVE_STATIC` | unset | Set to `0` to never serve `dist/` from the API server. |

### Admin account and simulate endpoint

Create the admin through the normal signup screen using `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The role is stored server-side and checked from the database on every request.

```bash
curl -X POST http://127.0.0.1:3001/api/matches/demo/simulate \
  -H "Authorization: Bearer YOUR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"innings":1,"over_no":0,"ball_no":1,"batter":"Demo Batter","bowler":"Demo Bowler","runs":4}'
```

A fan token gets `403`; no token gets `401`.

## API contract

| Method and path | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup` `{email,password,name}` | `201 {token, user}`; `400` invalid input; `403` admin email with a wrong password; `409` duplicate email. Password 8-200 characters. |
| `POST /api/auth/login` `{email,password}` | `200 {token, user}`; `401` wrong credentials. |
<<<<<<< HEAD
| `GET /api/matches` | `{ matches: [{ id, title, team_a, team_b, status, max_overs, innings, score, chase, result }] }`. `chase` is `null` outside a second innings; otherwise it has `target`, `runsNeeded`, `ballsLeft`, `oversLeft`, `requiredRunRate`, `chasingTeam` and `defendingTeam`. `result` is `null` until a pair of innings is decided. The web client shows this server state directly and does not recompute targets or results. |
=======
| `GET /api/matches` | `{ matches: [{ id, title, team_a, team_b, status, innings, score }] }` |
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }` — every ball with `seq > since`, ascending. Each ball has `type: "ball"`, integer `seq`, score fields and `commentary`. |
| `GET /api/matches/:id/leaderboard` | `{ leaderboard: [{ id, name, points, predictions, exact }] }` |
| `GET /api/matches/:id/chat` | `{ messages: [...] }` last 50, oldest first. |
| `POST /api/matches/:id/chat` `{text}` | Bearer required. `201 {message}`; `429` rate limit; `422` blocked by AI moderation; `400` bad length. |
<<<<<<< HEAD
| `POST /api/matches/:id/ask` `{question}` | `{ answer }` — grounded answer or a refusal. Covers score, players, target, runs needed, required rate, balls left and the result. Rate limited per IP (`429` + `Retry-After`). |
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` | Bearer required. Bucket `0-5`, `6-10` or `11+`; `over` is zero-based. `201 {ok:true, prediction}`; `409` locked / duplicate / wrong innings; `400` invalid input. |
| `GET /api/matches/:id/predictions/me` | Bearer required. `{ predictions: [...] }` for the logged-in fan. |
| `GET /api/matches/:id/summaries` | `{ summaries: [{ innings, team, summary, highlights }] }` |
| `GET /api/icc/matches` | `{ source, source_url, icc_url, note, updated_at, stale, matches }`. Each match has `id`, `title`, `series`, `format`, `status` (`live`, `upcoming` or `completed`), `status_text`, `start_time`, `venue`, `team_a`, `team_b` and `url`. Cached for `ICC_CACHE_MS`; `502` when the feed fails and nothing is cached. |
| `GET /api/ai/status` | `{ engine: "krikbuzz-ai", ready, stats }` |
| `GET /api/status` | Readiness: `{ status, uptimeSec, db, ai, simulator, realtime }`. |
| `GET /api/metrics` | Simple operations metrics: request totals by status class, average latency, WebSocket clients and peak, AI stats and row counts. |
=======
| `POST /api/matches/:id/ask` `{question}` | `{ answer }` — grounded answer or a refusal. |
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` | Bearer required. Bucket `0-5`, `6-10` or `11+`; `over` is zero-based. `201 {ok:true, prediction}`; `409` locked / duplicate / wrong innings; `400` invalid input. |
| `GET /api/matches/:id/predictions/me` | Bearer required. `{ predictions: [...] }` for the logged-in fan. |
| `GET /api/matches/:id/summaries` | `{ summaries: [{ innings, team, summary, highlights }] }` |
| `GET /api/ai/status` | `{ engine: "krikbuzz-ai", ready, stats }` |
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
| `POST /api/matches/:id/simulate` | Admin bearer only. `201 { ball, score }`. |
| `GET /ws?matchId=<id>&since=<seq>` | WebSocket. Replays every stored ball with `seq > since` in order, then live events. |

### WebSocket messages

All messages are JSON objects with a `type`:

- `ball` — the delivery. Has `type: "ball"`, increasing integer `seq`, `innings`, `over_no`, `over_number` (1-based prose), `over_label` (cricket notation), `ball_no`, `batter`, `bowler`, `runs`, `extras`, `extra_type`, `is_wicket`, `wicket_type`, `commentary` and a `score` snapshot.
- `commentary` — `{ type, seq, innings, commentary }`, sent after the ball as soon as the AI line is ready.
- `ready` — `{ type, matchId, seq }`, sent after replay finishes and the socket is live.
- `chat` — `{ type, message }`.
- `leaderboard` — `{ type, matchId, innings, over, results }` when an over is scored.
<<<<<<< HEAD
- `result` — `{ type, matchId, match_no, innings, winner, margin, result }`, sent once when a second innings reaches the target or finishes. `winner` is `null` for a tie.
- `summary` — `{ type, innings, team, score, summary, highlights }` when an innings ends.

Every HTTP response carries an `X-Request-Id` header. A safe incoming value is echoed; otherwise the server generates one. API requests log one JSON line with the request id, method, path, status and duration, and errors with status 500 include `requestId` in the JSON body.

## Login page and live ICC wire

The web client has a dedicated sign-in page at `/login` (log in or create an account). After sign-in it returns to the match centre. The header and the fan prompts open the page directly.

`GET /api/icc/matches` returns live ICC and world cricket matches for the home page. The official ICC fixtures page (`icc-cricket.com/fixtures-results`) blocks direct server reads with HTTP 403, so the server reads the public ESPN cricket scoreboard feed, which carries ICC matches, and caches the result in memory. Set `ICC_FEED_URL` to point at another JSON feed in the same `scores[].events[]` shape.

Match priority on the home page:

- When the feed has at least one live match (`status: "live"`), the main match centre shows the first live ICC match with its scoreboard, status, series, format, venue, start time, innings, top performers and officials. The demo match and its tabs are hidden.
- When no ICC match is live (or the feed is unavailable), the demo match is shown with its live feed, predictions, chat, Ask and leaderboard.
- Live matches are enriched from the match summary endpoint (`ICC_SUMMARY_BASE`, default ESPN public summary). Set `ICC_ENRICH_LIVE=0` to skip enrichment.

## Deploy on Vercel

`vercel.json` builds the Vite frontend to `dist/` and sends `/api/*` to the serverless function in `api/index.js`, which uses the same Express app (`server/app.js`). SPA routes such as `/login` are rewritten to `index.html`.

1. Import the project in Vercel.
2. Set environment variables in Project Settings: `JWT_SECRET` (long random value, required), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and optionally `TRUST_PROXY=1`, `LOGIN_RATE_LIMIT`, `SIGNUP_RATE_LIMIT`, `ASK_RATE_LIMIT`, `ICC_CACHE_MS`.
3. Deploy. The build command is `npm run build` and the output folder is `dist`.

Serverless limits on Vercel:

- WebSockets are not available on a serverless function. The web client retries the socket briefly, then switches to HTTP polling (`/api/matches/demo/balls?since=`) every 3 seconds.
- SQLite is stored at `/tmp/krikbuzz.sqlite` and is not shared between instances. Demo users, chat, predictions and balls reset when an instance restarts.
- The Python AI child process is not available. The Node bridge automatically uses its built-in JavaScript fallbacks for moderation, commentary, answers and summaries.
- In-memory rate limits apply per instance.
- The demo simulator does not run in the serverless function. Live scores on the home page come from `/api/icc/matches`. For the full realtime demo with WebSockets, SQLite persistence and the Python AI engine, run the Node server (`npm start`).

=======
- `summary` — `{ type, innings, team, score, summary, highlights }` when an innings ends.

>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
## Own AI engine (Python)

The engine is a child process of the Node server: `ai/krikbuzz_ai.py` reads newline-delimited JSON on stdin and writes JSON on stdout. Requests are matched by `id` and each task has a timeout. If Python is missing, busy or crashes, the Node bridge logs one warning, keeps serving with a small deterministic fallback, and restarts the engine with backoff. AI work never blocks the ball broadcast: the ball is published first, commentary is attached later.

Protocol:

```
stdin : {"id": 1, "task": "ask", "payload": {...}}
stdout: {"id": 1, "ok": true, "result": {...}}
tasks : moderate | commentary | ask | summary | ping
```

### Commentary

`engine/commentary.py` is a template grammar with seeded variation per delivery. It receives only the fields of one ball (batter, bowler, runs, extras, extra type, wicket flag, wicket type, over and ball numbers). It never sees totals or match history, so it cannot invent context.

### Grounded "Ask the match"

1. The Node server builds a fact sheet from SQLite for the current innings: score, batters (runs, balls, fours, sixes, boundaries, dismissal, strike rate), bowlers (balls, runs conceded, wickets, economy), recent balls, last wicket, last over, top over, extras, current bowler, recent batters, prediction leaderboard and stored innings summaries.
2. `engine/answer.py` detects high-precision statistical cues with rules. When several cues match, the small Naive Bayes classifier `engine/intent.py` picks the intent.
3. Handlers build the answer from the fact sheet only.
4. **Numeric guardrail:** `text.is_grounded()` collects every number reachable in the fact sheet (including numeric strings such as overs `"5.5"`). If the answer contains a number that is not in the facts, the engine returns a refusal instead. This is tested directly and across every supported question.
<<<<<<< HEAD
5. Questions about the future, weather, toss, career records, other tournaments, opinions or unknown players return a refusal with no numbers: "I can't answer that from the recorded match data…". Target, runs needed, required rate, balls left and the current result are part of the fact sheet, so the AI answers them from data and refuses them outside a chase. "Who will win" stays a refusal because it asks for a prediction.
=======
5. Questions about the future, weather, toss, career records, other tournaments, opinions or unknown players return a refusal with no numbers: "I can't answer that from the recorded match data…"
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
6. Fact sheets use a lean ball projection without ids or timestamps, so the guardrail cannot be loosened by date digits.

### Moderation

`engine/moderation.py` normalises the message (Unicode, leetspeak such as `sh1t`, repeated letters such as `fuuuck`, zero-width characters, spaced letters such as `f u c k` / `f.u.c.k`) and checks categories in order: threats, sexual content involving minors, slurs, profanity, insults, direct abuse. Ordinary cricket banter is allowed. Blocked messages return HTTP 422, are not stored, and do not consume the fan's rate limit.

### Innings summary (G2)

When an innings ends (all out or `SIM_OVERS` overs bowled), the simulator starts the next innings immediately and asynchronously asks the AI for a summary: one summary line plus exactly three grounded highlights (top scorer, best bowler, biggest over, with safe fillers when data is thin). The result is stored in `innings_summaries` and broadcast as a `summary` event.

### AI unit tests

```bash
py -3 -m unittest discover -s ai -t ai -p "test_*.py"
```

Covers moderation, commentary, the Naive Bayes classifier, grounded answers, refusals, the numeric guardrail, summary generation and the stdio protocol end to end.

## Predictions rules

- Only the current innings can be predicted. Predictions are open until the first ball of that over is recorded.
- One prediction per fan per (`match`, `innings`, `over`) — enforced by a unique database constraint.
- An over is scored exactly once, when it has 6 legal balls. Total over runs = batter runs + extras. Bucket: `0-5` (≤ 5), `6-10` (6–10), `11+` (≥ 11). 10 points exact, 3 points adjacent bucket, 0 otherwise.
- Leaderboard is computed from scored predictions, sorted by points, exact hits, then predictions.

## Fan chat rules

- 5 accepted messages per 10 seconds per user (sliding window, `429` after that). A slot is reserved before awaiting moderation, so concurrent requests cannot bypass the limit.
- AI moderation runs before storage; abuse gets `422`.
- Messages are persisted and fanned out as `chat` events to every connected fan.

## Testing

```bash
npm test
```

`node --test` runs:

- `tests/ai.test.js` — runs the Python AI unit suite and the Node → Python bridge (moderation, commentary, ask, summary).
<<<<<<< HEAD
- `tests/api.test.js` — contract tests: health shape, auth/roles, admin-only simulate, ball sequencing and scorecard maths (wide not a legal ball), prediction locking/duplicates/scoring/leaderboard, chat rate limit (including concurrent requests) and moderation (422), grounded ask answers and refusals, commentary for every ball, chase target/required rate/result and grounded AI answers, plus edge cases (admin email squatting, runs off a wide, invalid JSON, invalid `since`).
- `tests/realtime.test.js` — WebSocket replay order, live delivery under 1 second, reconnection with `since` receiving missed balls before live ones, 50 concurrent clients all receiving a ball within 1 second, unknown match close code `4404`, a bad `since` value falling back to `0`, the live simulator (ball every 3 seconds or faster, innings summary with 3 highlights, innings loop), and one `result` event when a chase reaches its target.
- `tests/ops.test.js` — `/api/health` stays exact, `/api/status` and `/api/metrics` report live checks, request ids and security headers are set, and login, signup and Ask return `429` with `Retry-After` when their limits are reached.
=======
- `tests/api.test.js` — contract tests: health shape, auth/roles, admin-only simulate, ball sequencing and scorecard maths (wide not a legal ball), prediction locking/duplicates/scoring/leaderboard, chat rate limit (including concurrent requests) and moderation (422), grounded ask answers and refusals, commentary for every ball, plus edge cases (admin email squatting, runs off a wide, invalid JSON, invalid `since`).
- `tests/realtime.test.js` — WebSocket replay order, live delivery under 1 second, reconnection with `since` receiving missed balls before live ones, 50 concurrent clients all receiving a ball within 1 second, unknown match close code `4404`, a bad `since` value falling back to `0`, and the live simulator (ball every 3 seconds or faster, innings summary with 3 highlights, innings loop).
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e

Each test file starts its own server on a random port with a temporary database.

## Bonus features

<<<<<<< HEAD
- **Chase and target engine** with stored results, a `result` WebSocket event and grounded AI answers for target, required rate, balls left and result questions.
- **Match charts** for runs per over and cumulative runs, built from the client's ball history.
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
- **G2 AI innings summary** with 3 grounded highlights, broadcast live and stored.
- **G1 Redis pub/sub** for multi-instance WebSocket fan-out (optional).
- **Wicket push notifications** in the browser (side panel toggle, Notification API).
- **PWA offline scorecard** — service worker app shell + last scorecard snapshot in local storage; an offline banner appears when the snapshot is shown.

### Running 2 instances with Redis pub/sub (G1)

Install Redis and start it, then run one simulator + two API/WebSocket instances behind a load balancer (or test both directly):

```bash
# instance A: owns the simulator and serves WebSocket clients
PORT=3001 REDIS_URL=redis://127.0.0.1:6379 node server/index.js
# instance B: no simulator, same database, same Redis bus
PORT=3002 DISABLE_SIMULATOR=1 DB_PATH=data/krikbuzz.sqlite REDIS_URL=redis://127.0.0.1:6379 node server/index.js
```

Both instances subscribe to `krikbuzz:match:<id>`. Any ball published by instance A reaches fans connected to instance A and instance B. For a real deployment, move storage from SQLite to PostgreSQL so both instances share writes safely, and keep exactly one simulator or elect one leader for it.

## Walkthrough answers

### How does a reconnecting fan get missed balls?

The client stores the highest `seq` it has received and reconnects with `/ws?matchId=demo&since=<lastSeq>`. On the server, every socket goes through a race-free handoff:

1. Subscribe the socket to the match bus and buffer live events while `replay.active` is true.
2. Query SQLite for all balls with `seq > since`, ordered ascending, and send them.
3. Flush the buffer, dropping buffered `ball` messages with `seq <= replay.maxSeq` and forwarding the rest.
4. Mark replay finished and send `ready`, then continue with live fan-out.

Because the socket is registered before the replay query, no event can slip between replay and live. Sequence numbers give ordering, deduplication and idempotent reconnect for free. The client also uses `mergeBalls` by `seq`, so duplicates are harmless.

### How do you stop the AI from inventing stats?

The language layer never receives raw SQL or free-form totals it can alter. The Node server computes the fact sheet; Python phrasing handlers only quote fields from that fact sheet. Before an answer is returned, `is_grounded()` extracts every number from the answer and checks it against every number in the fact sheet. If anything is missing, the answer is replaced by a refusal with no numbers. Unsupported topics (future predictions, weather, career records, other tournaments, unknown players, opinions) are refused by the intent layer. Refusals themselves contain no digits. Commentary receives only one delivery's fields, so it cannot claim totals or form.

### What breaks first at 100,000 fans?

A single Node process holding 100k WebSocket connections runs out of memory and CPU for fan-out long before the database notices. In order:

1. **Connection memory and file descriptors** — each socket costs memory and kernel buffers; use many stateless hub instances behind a load balancer and raise `ulimit`/tune keep-alive.
2. **Fan-out CPU and egress bandwidth** — serialising JSON per socket and sending N copies per ball. Use Redis pub/sub or a message broker to spread instances, shard rooms by match, send compact deltas, and consider a dedicated gateway with backpressure. The hub already drops slow consumers (`bufferedAmount` limit) instead of buffering without bound.
3. **SQLite write contention** — synchronous writes and single-writer locks do not survive multiple API instances. Move to PostgreSQL (or another shared database) with indexed `(match_id, seq)` and per-match serialised writers, and use a durable stream/outbox so replay works across instances.
4. **Commentary/AI load** — one AI task per ball is small, but at scale queue it with bounded concurrency and cache per ball; never make ball broadcast wait for AI.
5. **Replay cost for very long matches** — a reconnecting client asking for `since=0` after thousands of balls can be expensive; serve a compacted snapshot plus the tail, and cap replay size.

Then add caching/CDN for match snapshots, load tests with realistic mobile networks, and monitoring for event-loop lag and send latency.

## Project structure

```
ai/
  krikbuzz_ai.py        stdio JSON service (own AI engine entry point)
  engine/
    text.py             normalisation, number collection, grounding guardrail
    moderation.py       chat moderation classifier
    commentary.py       one-line commentary generator
    intent.py           tiny Naive Bayes intent classifier
    answer.py           grounded "Ask the match"
    summary.py          innings summary + 3 highlights
  test_ai.py            unit + protocol tests
server/
  index.js              Express API, auth, routes, WebSocket hub
  store.js              SQLite queries, score maths, predictions, facts
  db.js                 schema + demo match
  events.js             ball/commentary/summary event pipeline
  simulator.js          persistent demo ball simulator (loops innings)
  bus.js                in-process or Redis pub/sub event bus
  ai.js                 Python bridge + deterministic fallback
client/src/
  App.jsx               responsive mobile-first UI, reconnect logic, PWA cache
  api.js                fetch wrapper + session/snapshot storage
  style.css             responsive styles, focus states, reduced motion
  main.jsx              React entry + service worker registration
public/                 manifest, icon, service worker
tests/                  contract, realtime and AI tests
```
