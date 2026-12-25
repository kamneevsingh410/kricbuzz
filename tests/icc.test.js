import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer, api } from './helpers.js';

let feedServer;
let feedHits = 0;
let feedUrl;
let srv;

const feedPayload = {
  scores: [
    {
      leagues: [{ id: '8048', name: 'ICC Test Championship' }],
      events: [
        {
          id: '1001',
          date: '2026-12-25T04:00:00Z',
          name: 'South Africa v Australia',
          status: { type: { state: 'in', description: 'Day 4: Session 1, Lunch' }, summary: 'Australia trail by 356 runs' },
          competitions: [
            {
              venue: { fullName: 'SuperSport Park, Centurion' },
              competitors: [
                { order: 1, homeAway: 'home', score: '425/9 d', team: { displayName: 'South Africa', shortDisplayName: 'SA' } },
                { order: 2, homeAway: 'away', score: '69/6 (33.0)', team: { displayName: 'Australia', shortDisplayName: 'AUS' } },
              ],
            },
          ],
          links: [{ rel: ['summary'], href: 'https://www.espn.in/cricket/series/8048/game/1001' }],
          class: { eventType: 'TEST' },
        },
        {
          id: '1002',
          date: '2026-12-26T09:00:00Z',
          name: 'India v England',
          status: { type: { state: 'pre', description: 'Scheduled' } },
          competitions: [
            {
              venue: { fullName: 'Wankhede Stadium, Mumbai' },
              competitors: [
                { order: 1, score: '', team: { displayName: 'India', shortDisplayName: 'IND' } },
                { order: 2, score: '', team: { displayName: 'England', shortDisplayName: 'ENG' } },
              ],
            },
          ],
          class: { eventType: 'ODI' },
        },
        {
          id: '1003',
          date: '2026-12-24T09:00:00Z',
          name: 'Afghanistan Under-19 v Bangladesh Under-19',
          status: { type: { state: 'post', description: 'Result' }, summary: 'Bangladesh Under-19 won by 5 wickets' },
          competitions: [
            {
              venue: { fullName: 'Dubai International Stadium' },
              competitors: [
                { order: 1, score: '237', team: { displayName: 'Afghanistan Under-19', shortDisplayName: 'AFG-U19' } },
                { order: 2, score: '238/5 (46.2)', team: { displayName: 'Bangladesh Under-19', shortDisplayName: 'BAN-U19' } },
              ],
            },
          ],
          class: { eventType: 'Youth ODI' },
        },
      ],
    },
  ],
};

before(async () => {
  feedServer = createServer((req, res) => {
    feedHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(feedPayload));
  });
  await new Promise((resolve) => feedServer.listen(0, '127.0.0.1', resolve));
  const address = feedServer.address();
  feedUrl = `http://127.0.0.1:${address.port}/feed`;
  srv = await startServer({ ICC_FEED_URL: feedUrl, ICC_CACHE_MS: '60000', ICC_ENRICH_LIVE: '0' });
});

after(async () => {
  await srv?.stop();
  await new Promise((resolve) => feedServer.close(resolve));
});

test('icc wire: live matches are normalized, sorted and cached', async () => {
  const first = await api(srv.base, '/api/icc/matches');
  assert.equal(first.status, 200);
  assert.match(first.data.source_url, /icc-cricket\.com\/fixtures-results/);
  assert.equal(first.data.stale, false);
  assert.ok(Date.parse(first.data.updated_at) > 0);
  assert.equal(first.data.matches.length, 3);

  const [live, upcoming, completed] = first.data.matches;
  assert.equal(live.id, 'icc-1001');
  assert.equal(live.status, 'live');
  assert.equal(live.status_text, 'Day 4: Session 1, Lunch');
  assert.equal(live.series, 'ICC Test Championship');
  assert.equal(live.team_a.name, 'South Africa');
  assert.equal(live.team_a.score, '425/9 d');
  assert.equal(live.team_b.name, 'Australia');
  assert.equal(live.venue, 'SuperSport Park, Centurion');
  assert.equal(live.url, 'https://www.espn.in/cricket/series/8048/game/1001');
  assert.equal(upcoming.status, 'upcoming');
  assert.equal(completed.status, 'completed');
  assert.equal(feedHits, 1);

  // Second call is served from the in-memory cache.
  const second = await api(srv.base, '/api/icc/matches');
  assert.equal(second.status, 200);
  assert.equal(second.data.matches.length, 3);
  assert.equal(feedHits, 1);
});

test('icc wire: live matches include innings, officials and leaders from the match summary', async () => {
  const summaryPayload = {
    header: {
      competitions: [
        {
          competitors: [
            { team: { shortDisplayName: 'SA' }, linescores: [{ runs: 425, wickets: 9, overs: 120, score: '425/9 d', isBatting: false, description: 'complete' }] },
            { team: { shortDisplayName: 'AUS' }, linescores: [{ runs: 69, wickets: 6, overs: 33, score: '69/6', isBatting: true, description: 'live' }] },
          ],
        },
      ],
    },
    gameInfo: {
      venue: { fullName: 'SuperSport Park, Centurion' },
      officials: [{ displayName: 'Umpire One', position: { displayName: 'umpire' } }, { displayName: 'Ref One', position: { displayName: 'referee' } }],
    },
    leaders: [
      {
        team: { shortDisplayName: 'AUS' },
        linescores: [{ leaders: [{ displayName: 'Wickets', leaders: [{ athlete: { displayName: 'Pat Cummins' }, displayValue: '5/40' }] }, { displayName: 'Runs', leaders: [{ athlete: { displayName: 'Steve Smith' }, displayValue: '120' }] }] }],
      },
    ],
  };
  let summaryHits = 0;
  const summaryServer = createServer((req, res) => {
    summaryHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(summaryPayload));
  });
  await new Promise((resolve) => summaryServer.listen(0, '127.0.0.1', resolve));
  const summaryBase = `http://127.0.0.1:${summaryServer.address().port}/cricket`;
  const enriched = await startServer({
    ICC_FEED_URL: feedUrl,
    ICC_SUMMARY_BASE: summaryBase,
    ICC_ENRICH_LIVE: '1',
    ICC_CACHE_MS: '60000',
  });
  try {
    const res = await api(enriched.base, '/api/icc/matches');
    assert.equal(res.status, 200);
    const live = res.data.matches.find((m) => m.status === 'live');
    assert.ok(live, 'live match is present');
    assert.ok(summaryHits >= 1, 'summary endpoint is called for live matches');
    assert.equal(live.innings.length, 2);
    assert.equal(live.innings[0].score, '425/9 d');
    assert.equal(live.innings[1].is_batting, true);
    assert.equal(live.officials.length, 2);
    assert.equal(live.leaders[0].player, 'Pat Cummins');
    assert.equal(live.venue, 'SuperSport Park, Centurion');
    const upcoming = res.data.matches.find((m) => m.status === 'upcoming');
    assert.equal(upcoming.innings.length, 0);
    assert.equal('_leagueId' in live, false);
  } finally {
    await enriched.stop();
    await new Promise((resolve) => summaryServer.close(resolve));
  }
});

test('icc wire: upstream failure returns 502 when nothing is cached', async () => {
  const broken = await startServer({ ICC_FEED_URL: 'http://127.0.0.1:1/feed', ICC_CACHE_MS: '60000', ICC_ENRICH_LIVE: '0' });
  try {
    const res = await api(broken.base, '/api/icc/matches');
    assert.equal(res.status, 502);
    assert.deepEqual(res.data.matches, []);
    assert.match(res.data.error, /unavailable/i);
  } finally {
    await broken.stop();
  }
});
