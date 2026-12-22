# Krikbuzz Live

A full-stack, always-live cricket demo match centre. The project uses React + Vite, Express, SQLite, native WebSockets (`ws`), JWT auth.

## Requirements

- Node.js 20 or newer (18.18+ may work)
- npm

## Run locally

```bash
npm install
cp .env.example .env
# Edit JWT_SECRET and admin credentials in .env
npm run dev
```

Open http://localhost:5173. The API runs on http://localhost:3001.

For a production-style single-server run:

```bash
npm run build
npm start
```

Then open http://localhost:3001.

## Admin account

The account whose email matches `ADMIN_EMAIL` AND whose password matches `ADMIN_PASSWORD` in `.env` receives the `admin` role at signup. Create that account through the signup screen using both values. Never deploy with the example credentials or development JWT secret.

Admin-only ball injection:

```bash
curl -X POST http://localhost:3001/api/matches/demo/simulate \
  -H "Authorization: Bearer YOUR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"over_no":0,"ball_no":1,"batter":"Demo Batter","bowler":"Demo Bowler","runs":4}'
```

##  AI


## API contract

- `GET /api/health`
- `POST /api/auth/signup` `{email,password,name}`
- `POST /api/auth/login` `{email,password}`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>`
- `GET /ws?matchId=demo&since=<seq>` — sends replayed ball messages first, then live ball events.
- `POST /api/matches/:id/predictions` `{innings,over,bucket}`
- `GET /api/matches/:id/leaderboard`
- `GET /api/matches/:id/chat`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}`
- `POST /api/matches/:id/simulate` — admin only.

All ball messages include `type: "ball"` and a monotonically increasing per-match integer `seq`.

## Design notes / walkthrough answers

### Reconnect and missed balls

The client stores the highest sequence it has received. It reconnects with `since=<lastSeq>`. The server queries SQLite for all rows with `seq > since`, ordered ascending, and sends them synchronously before the socket is used for live fan-out. Sequence numbers make duplicate suppression and ordering explicit. For production-grade race-free replay/live handoff under concurrent writes, use a per-match serialized event loop or a durable stream (e.g. Redis Streams) and atomically establish the replay watermark before subscribing to live events.

### Scorecard correctness

The score is derived from persisted deliveries. Wides and no-balls do not increment legal-ball count. Runs include batter runs and extras. Run rate is total runs divided by legal overs. The demo simulator generates at least one delivery every 2.5 seconds.

### Prediction locking and scoring

A unique constraint enforces one prediction per fan per innings/over. A prediction is rejected once any ball in that over exists. When six legal balls have been recorded, predictions are scored: 10 points for the exact bucket, 3 for an adjacent bucket, otherwise 0. Production code should handle innings completion, abandoned overs, and transactionally finalize each over exactly once.

### AI grounding

Every generated commentary prompt contains only that delivery's fields and explicitly forbids extra context. The feed is broadcast before commentary generation completes. Ask-the-match builds facts from SQLite and directly answers common numeric questions from those facts. The LLM is instructed to answer only from the supplied JSON and decline unsupported facts. For high-assurance numeric answers, extend the deterministic query handlers rather than trusting free-form model output.

### 100,000 concurrent fans

A single Node process and in-memory WebSocket set are not enough. First bottlenecks are connection memory, fan-out CPU/network bandwidth, and SQLite write contention. Deploy multiple stateless API/WebSocket instances behind a load balancer; move persistence to PostgreSQL; publish sequenced match events through Redis Streams or Kafka; use Redis Pub/Sub for low-latency fan-out; partition subscriptions by match; batch/compact updates; add backpressure and slow-client eviction; use CDN caching for snapshots; and load-test with realistic network conditions. For 50-client evaluation, run the server on a publicly reachable host and ensure WebSocket upgrades are passed through by the proxy.
