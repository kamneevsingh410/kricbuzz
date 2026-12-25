import { EventEmitter } from 'node:events';

// In-process pub/sub for a single instance. Optional Redis pub/sub lets several
// WebSocket instances fan out every match event through one bus (G1).
function createLocalBus() {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return {
    async subscribe(matchId, handler) {
      emitter.on(matchId, handler);
      return () => emitter.off(matchId, handler);
    },
    async publish(matchId, message) {
      emitter.emit(matchId, message);
    },
    async close() {
      emitter.removeAllListeners();
    },
  };
}

async function createRedisBus(url) {
  const { createClient } = await import('redis');
  const publisher = createClient({ url });
  const subscriber = publisher.duplicate();
  publisher.on('error', (error) => console.warn('[bus] Redis publisher error:', error.message));
  subscriber.on('error', (error) => console.warn('[bus] Redis subscriber error:', error.message));
  await publisher.connect();
  await subscriber.connect();

  const channelPrefix = 'krikbuzz:match:';
  const topics = new Map(); // matchId -> Set<handler>
  await subscriber.pSubscribe(`${channelPrefix}*`, (raw, channel) => {
    if (typeof raw !== 'string') return;
    const matchId = String(channel).slice(channelPrefix.length);
    const handlers = topics.get(matchId);
    if (!handlers) return;
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    for (const handler of [...handlers]) handler(message);
  });

  return {
    async subscribe(matchId, handler) {
      const key = String(matchId);
      if (!topics.has(key)) topics.set(key, new Set());
      topics.get(key).add(handler);
      return () => {
        const handlers = topics.get(key);
        if (!handlers) return;
        handlers.delete(handler);
        if (!handlers.size) topics.delete(key);
      };
    },
    async publish(matchId, message) {
      try {
        await publisher.publish(`${channelPrefix}${matchId}`, JSON.stringify(message));
      } catch (error) {
        console.warn('[bus] Redis publish failed, delivering locally:', error.message);
        const handlers = topics.get(String(matchId));
        if (handlers) for (const handler of [...handlers]) handler(message);
      }
    },
    async close() {
      topics.clear();
      await Promise.allSettled([subscriber.quit(), publisher.quit()]);
    },
  };
}

export async function createBus() {
  const url = process.env.REDIS_URL;
  if (url) {
    try {
      const bus = await createRedisBus(url);
      console.log(`[bus] Redis pub/sub enabled: ${url}`);
      return bus;
    } catch (error) {
      console.warn(`[bus] Redis unavailable (${error.message}); using in-process fan-out.`);
    }
  }
  return createLocalBus();
}
