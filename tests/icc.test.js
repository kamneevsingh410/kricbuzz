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
  assert.equal(first.data.source_url, undefined);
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
  assert.equal(live.url, undefined);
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

test('icc wire: scorecard endpoint builds batting, bowling and extras from the match summary', async () => {
  const scorecardPayload = {
    header: {
      competitions: [
        {
          competitors: [
            {
              team: { id: 'sa', abbreviation: 'SA', shortDisplayName: 'SA', displayName: 'South Africa' },
              linescores: [
                {
                  period: 1, runs: 425, wickets: 9, overs: 120, isBatting: true, description: 'complete',
                  statistics: { categories: [{ stats: [
                    { name: 'extras', displayValue: '10' }, { name: 'byes', displayValue: '2' }, { name: 'legbyes', displayValue: '3' },
                    { name: 'wides', displayValue: '4' }, { name: 'noballs', displayValue: '1' },
                  ] }] },
                },
              ],
            },
            {
              team: { id: 'aus', abbreviation: 'AUS', shortDisplayName: 'AUS', displayName: 'Australia' },
              linescores: [
                {
                  period: 2, runs: 69, wickets: 6, overs: 33, isBatting: true, description: 'live',
                  statistics: { categories: [{ stats: [{ name: 'extras', displayValue: '5' }] }] },
                },
              ],
            },
          ],
        },
      ],
    },
    rosters: [
      {
        team: { id: 'sa', abbreviation: 'SA', shortDisplayName: 'SA', displayName: 'South Africa' },
        roster: [
          {
            athlete: { displayName: 'Batter One' },
            linescores: [{
              period: 1,
              statistics: {
                categories: [{ stats: [
                  { name: 'batted', displayValue: '1' }, { name: 'battingPosition', displayValue: '1' }, { name: 'inningsNumber', displayValue: '1' },
                  { name: 'runs', displayValue: '120' }, { name: 'ballsFaced', displayValue: '100' }, { name: 'fours', displayValue: '10' },
                  { name: 'sixes', displayValue: '3' }, { name: 'strikeRate', displayValue: '120.00' }, { name: 'outs', displayValue: '1' },
                ] }],
                batting: { outDetails: { shortText: 'c Keeper b Bowler One' } },
              },
            }],
          },
          {
            athlete: { displayName: 'Batter Three' },
            linescores: [{
              period: 1,
              statistics: {
                categories: [{ stats: [
                  { name: 'batted', displayValue: '0' }, { name: 'inningsNumber', displayValue: '1' }, { name: 'runs', displayValue: '0' },
                  { name: 'ballsFaced', displayValue: '0' },
                ] }],
              },
            }],
          },
        ],
      },
      {
        team: { id: 'aus', abbreviation: 'AUS', shortDisplayName: 'AUS', displayName: 'Australia' },
        roster: [
          {
            athlete: { displayName: 'Bowler One' },
            linescores: [{
              period: 1,
              statistics: {
                categories: [{ stats: [
                  { name: 'bowlingPosition', displayValue: '1' }, { name: 'inningsBowled', displayValue: '1' }, { name: 'inningsNumber', displayValue: '1' },
                  { name: 'overs', displayValue: '30' }, { name: 'maidens', displayValue: '2' }, { name: 'conceded', displayValue: '100' },
                  { name: 'wickets', displayValue: '4' }, { name: 'economyRate', displayValue: '3.33' },
                ] }],
              },
            }],
          },
          {
            athlete: { displayName: 'Batter Two' },
            linescores: [{
              period: 2,
              statistics: {
                categories: [{ stats: [
                  { name: 'batted', displayValue: '1' }, { name: 'battingPosition', displayValue: '2' }, { name: 'inningsNumber', displayValue: '2' },
                  { name: 'runs', displayValue: '40' }, { name: 'ballsFaced', displayValue: '50' }, { name: 'fours', displayValue: '4' },
                  { name: 'sixes', displayValue: '1' }, { name: 'strikeRate', displayValue: '80.00' }, { name: 'outs', displayValue: '0' },
                ] }],
              },
            }],
          },
        ],
      },
    ],
  };
  let summaryHits = 0;
  const summaryServer = createServer((req, res) => {
    summaryHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scorecardPayload));
  });
  await new Promise((resolve) => summaryServer.listen(0, '127.0.0.1', resolve));
  const summaryBase = `http://127.0.0.1:${summaryServer.address().port}/cricket`;
  const scoreSrv = await startServer({
    ICC_FEED_URL: feedUrl,
    ICC_SUMMARY_BASE: summaryBase,
    ICC_ENRICH_LIVE: '0',
    ICC_CACHE_MS: '60000',
  });
  try {
    const feedRes = await api(scoreSrv.base, '/api/icc/matches');
    assert.equal(feedRes.status, 200);
    assert.equal(feedRes.data.matches[0].url, undefined);
    assert.equal(feedRes.data.source_url, undefined);

    const res = await api(scoreSrv.base, '/api/icc/matches/icc-1001/scorecard');
    assert.equal(res.status, 200);
    assert.equal(res.data.match.id, 'icc-1001');
    assert.equal(res.data.innings.length, 2);

    const [first, second] = res.data.innings;
    assert.equal(first.team, 'South Africa');
    assert.equal(first.score, '425/9');
    assert.equal(first.overs, '120');
    assert.equal(first.run_rate, '3.54');
    assert.equal(first.extras.total, 10);
    assert.equal(first.extras.legbyes, 3);
    assert.equal(first.batting.length, 1);
    assert.equal(first.batting[0].name, 'Batter One');
    assert.equal(first.batting[0].runs, 120);
    assert.equal(first.batting[0].strike_rate, '120.00');
    assert.equal(first.batting[0].dismissal, 'c Keeper b Bowler One');
    assert.deepEqual(first.did_not_bat, ['Batter Three']);
    assert.equal(first.bowling.length, 1);
    assert.equal(first.bowling[0].name, 'Bowler One');
    assert.equal(first.bowling[0].wickets, 4);
    assert.equal(first.bowling[0].economy, '3.33');
    assert.equal(first.bowling_team, 'Australia');

    assert.equal(second.team, 'Australia');
    assert.equal(second.score, '69/6');
    assert.equal(second.batting[0].name, 'Batter Two');
    assert.equal(second.batting[0].dismissal, 'not out');
    assert.ok(summaryHits >= 1);

    const missing = await api(scoreSrv.base, '/api/icc/matches/icc-9999/scorecard');
    assert.equal(missing.status, 404);
  } finally {
    await scoreSrv.stop();
    await new Promise((resolve) => summaryServer.close(resolve));
  }
});

test('icc wire: live match analysis includes run rates, projection, win estimate, bowlers and recent overs', async () => {
  const analysisPayload = {
    header: {
      competitions: [
        {
          competitors: [
            {
              team: { id: 'sa', abbreviation: 'SA', shortDisplayName: 'SA', displayName: 'South Africa' },
              linescores: [{ period: 1, runs: 180, wickets: 7, overs: 20, isBatting: true }],
            },
            {
              team: { id: 'ind', abbreviation: 'IND', shortDisplayName: 'IND', displayName: 'India' },
              linescores: [{
                period: 2, runs: 120, wickets: 4, overs: 14, isBatting: true, isCurrent: 1, target: 181,
                statistics: { categories: [{ stats: [{ name: 'ballLimit', value: 120, displayValue: '120' }] }] },
              }],
            },
          ],
          commentaries: {
            1: {
              sequence: 1, sortOrder: 13.1, over: { number: 13, overs: 12.1, ball: 1, runs: 7, wickets: 0 },
              bowler: { athlete: { displayName: 'Bowler One' }, overs: 4, maidens: 0, conceded: 30, wickets: 2, balls: 24 },
              otherBowler: { athlete: { displayName: 'Bowler Two' }, overs: 3, maidens: 1, conceded: 18, wickets: 1, balls: 18 },
              batsman: { athlete: { displayName: 'Batter One' }, totalRuns: 50, faced: 30, fours: 5, sixes: 1 },
              otherBatsman: { athlete: { displayName: 'Batter Two' }, totalRuns: 20, faced: 18, fours: 2, sixes: 0 },
            },
            2: { sequence: 2, sortOrder: 14.1, over: { number: 14, runs: 3, wickets: 1 }, bowler: { athlete: { displayName: 'Bowler One' }, overs: 4.1, conceded: 33, wickets: 2, balls: 25 }, batsman: { athlete: { displayName: 'Batter One' }, totalRuns: 50, faced: 30 } },
            3: {
              sequence: 3, sortOrder: 14.2, over: { number: 14, overs: 14.2, ball: 2, runs: 9, wickets: 1 },
              bowler: { athlete: { displayName: 'Bowler One' }, overs: 4.2, conceded: 39, wickets: 2, balls: 26 },
              batsman: { athlete: { displayName: 'Batter One' }, totalRuns: 56, faced: 32, fours: 6, sixes: 1 },
              shortText: 'Bowler One to Batter One, FOUR', text: 'Driven through the covers for four.',
              scoreValue: 4, boundary: true, homeScore: '120/4',
            },
          },
        },
      ],
    },
    rosters: [
      {
        team: { id: 'ind', abbreviation: 'IND' },
        roster: [
          { athlete: { displayName: 'Bowler One', style: [{ type: 'bowling', description: 'Right-arm offbreak' }] }, linescores: [] },
          { athlete: { displayName: 'Bowler Two', style: [{ type: 'bowling', description: 'Right-arm fast' }] }, linescores: [] },
        ],
      },
    ],
  };
  const analysisServer = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(analysisPayload));
  });
  await new Promise((resolve) => analysisServer.listen(0, '127.0.0.1', resolve));
  const analysisBase = `http://127.0.0.1:${analysisServer.address().port}/cricket`;
  const analysisSrv = await startServer({
    ICC_FEED_URL: feedUrl,
    ICC_SUMMARY_BASE: analysisBase,
    ICC_ENRICH_LIVE: '1',
    ICC_CACHE_MS: '60000',
  });
  try {
    const res = await api(analysisSrv.base, '/api/icc/matches');
    assert.equal(res.status, 200);
    const live = res.data.matches.find((m) => m.status === 'live');
    const analysis = live.analysis;
    assert.ok(analysis, 'live analysis is present');
    assert.equal(analysis.batting_team, 'India');
    assert.equal(analysis.run_rate, 8.57);
    assert.equal(analysis.target, 181);
    assert.equal(analysis.runs_needed, 61);
    assert.equal(analysis.balls_left, 36);
    assert.equal(analysis.required_run_rate, 10.17);
    assert.equal(analysis.projected_score, 171);
    assert.ok(analysis.win.batting >= 5 && analysis.win.batting <= 95);
    assert.equal(analysis.win.batting + analysis.win.bowling, 100);
    assert.equal(analysis.current_bowler.name, 'Bowler One');
    assert.equal(analysis.current_bowler.style, 'Right-arm offbreak');
    assert.equal(analysis.current_bowler.economy, 9);
    assert.equal(analysis.current_batter.name, 'Batter One');
    assert.equal(analysis.other_bowler.name, 'Bowler Two');
    assert.deepEqual(analysis.recent_overs, [
      { over: 12, runs: 7, wickets: 0 },
      { over: 13, runs: 9, wickets: 1 },
    ]);
    assert.equal(analysis.deliveries.length, 3);
    const latestBall = analysis.deliveries[0];
    assert.equal(latestBall.over, '14.2');
    assert.equal(latestBall.badge, '4');
    assert.equal(latestBall.boundary, true);
    assert.equal(latestBall.wicket, false);
    assert.equal(latestBall.batter, 'Batter One');
    assert.equal(latestBall.bowler, 'Bowler One');
    assert.equal(latestBall.text, 'Driven through the covers for four.');
    assert.equal(latestBall.short_text, 'Bowler One to Batter One, FOUR');
    assert.equal(latestBall.score, '120/4');
    assert.equal(analysis.deliveries[2].over, '12.1');
    assert.equal(analysis.deliveries[2].badge, '0');
  } finally {
    await analysisSrv.stop();
    await new Promise((resolve) => analysisServer.close(resolve));
  }
});

test('icc wire: live matches put a limited-overs chase first in the list', async () => {
  const makeEvent = (id, name) => ({
    id,
    date: `2026-12-26T0${id === '2001' ? '3' : '9'}:00:00Z`,
    name,
    status: { type: { state: 'in', description: 'Live' } },
    season: { type: '8048' },
    competitions: [{
      competitors: [
        { order: 1, score: '180/7 (20 ov)', team: { displayName: `${name} A`, shortDisplayName: 'TEA' } },
        { order: 2, score: '120/4 (14 ov)', team: { displayName: `${name} B`, shortDisplayName: 'TEB' } },
      ],
    }],
  });
  const twoLiveFeed = {
    scores: [{
      leagues: [{ id: '8048', name: 'ICC Limited Overs' }],
      events: [makeEvent('2001', 'Test Match'), makeEvent('2002', 'Chase Match')],
    }],
  };
  const chaseSummary = {
    header: { competitions: [{ competitors: [
      { team: { displayName: 'Chase Match A' }, linescores: [{ period: 1, runs: 180, wickets: 7, overs: 20, isBatting: true }] },
      { team: { displayName: 'Chase Match B' }, linescores: [{
        period: 2, runs: 120, wickets: 4, overs: 14, isBatting: true, isCurrent: 1, target: 181,
        statistics: { categories: [{ stats: [{ name: 'ballLimit', value: 120, displayValue: '120' }] }] },
      }] },
    ] }] },
  };
  const testSummary = {
    header: { competitions: [{ competitors: [
      { team: { displayName: 'Test Match A' }, linescores: [{ period: 1, runs: 100, wickets: 5, overs: 30, isBatting: true, isCurrent: 1 }] },
      { team: { displayName: 'Test Match B' }, linescores: [] },
    ] }] },
  };
  const feedSrv = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(twoLiveFeed));
  });
  const summarySrv = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.url.includes('event=2002') ? chaseSummary : testSummary));
  });
  await new Promise((resolve) => feedSrv.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => summarySrv.listen(0, '127.0.0.1', resolve));
  const featured = await startServer({
    ICC_FEED_URL: `http://127.0.0.1:${feedSrv.address().port}/feed`,
    ICC_SUMMARY_BASE: `http://127.0.0.1:${summarySrv.address().port}/cricket`,
    ICC_ENRICH_LIVE: '1',
    ICC_CACHE_MS: '60000',
  });
  try {
    const res = await api(featured.base, '/api/icc/matches');
    assert.equal(res.status, 200);
    const live = res.data.matches.filter((m) => m.status === 'live');
    assert.deepEqual(live.map((m) => m.id), ['icc-2002', 'icc-2001']);
    assert.equal(live[0].analysis.required_run_rate, 10.17);
    assert.equal(live[1].analysis.win, null);
  } finally {
    await featured.stop();
    await new Promise((resolve) => feedSrv.close(resolve));
    await new Promise((resolve) => summarySrv.close(resolve));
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
