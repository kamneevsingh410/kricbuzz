import * as store from './store.js';
import * as ai from './ai.js';

// Creates the ball and summary event pipeline.
// The ball is published to the bus immediately. AI commentary is generated
// asynchronously and published later, so it never blocks the live feed.
export function createEvents({ bus }) {
  function generateCommentary(ball, matchId) {
    Promise.resolve()
      .then(() => ai.commentaryForBall(ball))
      .then((line) => {
        const text = String(line || '').trim();
        if (!text) return;
        store.setCommentary(ball.id, text);
        return bus.publish(matchId, {
          type: 'commentary',
          matchId,
          seq: ball.seq,
          innings: ball.innings,
          commentary: text,
        });
      })
      .catch(() => { /* commentary is best effort and never breaks the feed */ });
  }

  function createBallAndPublish(matchId, data) {
    const created = store.createBall(matchId, data);
    const { ball, score, overResult } = created;

    bus.publish(matchId, { ...ball, score });

    if (overResult) {
      bus.publish(matchId, {
        type: 'leaderboard',
        matchId,
        innings: overResult.innings,
        over: overResult.over,
        results: overResult.scored,
      });
    }

<<<<<<< HEAD
    // A second innings (even number) can decide a result on any ball.
    if (Number(ball.innings) % 2 === 0) {
      try {
        const decided = store.ensureResult(matchId, ball.innings);
        if (decided?.created) {
          bus.publish(matchId, {
            type: 'result',
            matchId,
            match_no: decided.result.match_no,
            innings: decided.result.innings,
            winner: decided.result.winner,
            margin: decided.result.margin,
            result: decided.result.result,
          });
        }
      } catch { /* the result is retried on the next ball and is also stored */ }
    }

=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
    generateCommentary(ball, matchId);
    return created;
  }

  async function createInningsSummary(matchId, innings) {
    const existing = store.getInningsSummary(matchId, innings);
    if (existing) return existing;
    const facts = store.getFacts(matchId, { innings });
    if (!facts || !facts.batters.length) return null;
    const generated = await ai.generateInningsSummary(facts);
    if (!generated || !generated.summary || !Array.isArray(generated.highlights) || generated.highlights.length < 3) return null;
    const saved = store.saveSummary(matchId, innings, facts.teamBatting, generated.summary, generated.highlights.slice(0, 3));
    await bus.publish(matchId, {
      type: 'summary',
      matchId,
      innings,
      team: facts.teamBatting,
      score: facts.score,
      summary: saved.summary,
      highlights: saved.highlights,
    });
    return saved;
  }

  return { createBallAndPublish, createInningsSummary };
}
