// Vercel serverless entry. Rewrites send /api/* here; Express handles the routes.
// Serverless notes:
// - SQLite lives in /tmp and is not shared between instances (demo data resets on cold start).
// - WebSockets are not available on static/serverless hosts; the web client falls back to polling.
// - The Python AI child process is unavailable; server/ai.js uses its built-in JS fallbacks.

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      if (!process.env.DB_PATH) process.env.DB_PATH = '/tmp/krikbuzz.sqlite';
      if (!process.env.JWT_SECRET) {
        console.warn('[vercel] JWT_SECRET is not set. Add a long random value in Project Settings > Environment Variables.');
      }
      const { ensureDemoMatch } = await import('../server/db.js');
      const { createBus } = await import('../server/bus.js');
      const { createEvents } = await import('../server/events.js');
      const { createApp } = await import('../server/app.js');

      ensureDemoMatch(Number(process.env.SIM_OVERS || 6));
      const bus = await createBus();
      const events = createEvents({ bus });
      const { app } = createApp({
        bus,
        events,
        staticDir: null,
        getRealtime: () => ({ clients: 0, rooms: 0, peak: 0 }),
        getSimulator: () => ({ enabled: false }),
      });
      return app;
    })();
  }
  return appPromise;
}

export default async function handler(req, res) {
  const app = await getApp();
  return app(req, res);
}
