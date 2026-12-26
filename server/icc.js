// Live cricket wire for Krikbuzz.
// The official ICC fixtures page (icc-cricket.com/fixtures-results) blocks direct server reads
// with Akamai 403 responses, so live match data comes from the public ESPN cricket scoreboard
// feed, which carries ICC and world cricket matches. Live matches are enriched with the match
// summary (innings, officials, top performers), and the same summary data builds our own
// on-page scorecard (batting, bowling, extras, did not bat). Results are cached in memory.

const FEED_URL = process.env.ICC_FEED_URL || 'https://site.web.api.espn.com/apis/site/v2/sports/cricket/scorepanel';
const SUMMARY_BASE = (process.env.ICC_SUMMARY_BASE || 'https://site.api.espn.com/apis/site/v2/sports/cricket').replace(/\/+$/, '');
const ENRICH_LIVE = process.env.ICC_ENRICH_LIVE !== '0';
const CACHE_MS = Math.max(1000, Number(process.env.ICC_CACHE_MS) || 30000);
const SUMMARY_CACHE_MS = Math.max(1000, Number(process.env.ICC_SUMMARY_CACHE_MS) || 10000);
const MAX_MATCHES = 12;
const FETCH_TIMEOUT_MS = 8000;
const SUMMARY_TIMEOUT_MS = 6000;

let cache = { at: 0, matches: [] };
let inflight = null;
let matchIndex = new Map();
const summaryCache = new Map();

function statusOf(event, competition) {
  const status = event.status || competition?.status || {};
  const state = status.type?.state || 'pre';
  const text = status.type?.description || status.summary || event.summary || '';
  const mapped = state === 'in' ? 'live' : state === 'post' ? 'completed' : 'upcoming';
  return { status: mapped, statusText: text, note: status.summary || event.summary || '' };
}

function teamOf(competitor) {
  const team = competitor?.team || {};
  const name = team.displayName || team.name || team.shortDisplayName || team.abbreviation || 'TBD';
  return {
    name,
    short: team.shortDisplayName || team.abbreviation || name.slice(0, 3).toUpperCase(),
    score: String(competitor?.score ?? '').trim(),
  };
}

function normalizeEvent(event, league) {
  const competition = (Array.isArray(event.competitions) && event.competitions[0]) || {};
  const competitors = (Array.isArray(competition.competitors) && competition.competitors)
    || (Array.isArray(event.competitors) && event.competitors)
    || [];
  const ordered = competitors.slice().sort((a, b) => (Number(a.order) || 99) - (Number(b.order) || 99));
  const [first, second] = ordered;
  const teamA = teamOf(first);
  const teamB = teamOf(second);
  const { status, statusText, note } = statusOf(event, competition);
  const venue = competition.venue?.fullName || event.location || '';
  const format = event.class?.eventType || competition.class?.eventType || league?.abbreviation || 'Cricket';
  return {
    id: `icc-${event.id}`,
    title: `${teamA.name} vs ${teamB.name}`,
    series: league?.name || 'International cricket',
    format,
    status,
    status_text: statusText,
    note,
    start_time: event.date || competition.date || null,
    venue,
    team_a: teamA,
    team_b: teamB,
    innings: [],
    officials: [],
    leaders: [],
    _eventId: String(event.id),
    _leagueId: String(league?.id || event.season?.type || ''),
  };
}

function normalizeFeed(payload) {
  const groups = Array.isArray(payload?.scores) ? payload.scores : [];
  const seen = new Set();
  const matches = [];
  for (const group of groups) {
    const leagues = Array.isArray(group.leagues) ? group.leagues : [];
    const events = Array.isArray(group.events) ? group.events : [];
    for (const event of events) {
      if (!event || !event.id || seen.has(String(event.id))) continue;
      seen.add(String(event.id));
      const leagueId = String(event.season?.type ?? '');
      const league = leagues.find((item) => String(item.id) === leagueId) || leagues[0] || null;
      matches.push(normalizeEvent(event, league));
    }
  }
  const rank = { live: 0, upcoming: 1, completed: 2 };
  matches.sort((a, b) => {
    const byStatus = rank[a.status] - rank[b.status];
    if (byStatus !== 0) return byStatus;
    const timeA = Date.parse(a.start_time || '') || 0;
    const timeB = Date.parse(b.start_time || '') || 0;
    return a.status === 'completed' ? timeB - timeA : timeA - timeB;
  });
  return matches.slice(0, MAX_MATCHES);
}

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'KrikbuzzLive/2.0 (live cricket match centre)',
      },
    });
    if (!res.ok) throw new Error(`Live feed responded with HTTP ${res.status}.`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function statsMap(categories) {
  const result = {};
  for (const category of Array.isArray(categories) ? categories : []) {
    for (const stat of Array.isArray(category?.stats) ? category.stats : []) {
      if (!stat?.name) continue;
      result[stat.name] = stat.displayValue ?? (stat.value !== undefined && stat.value !== null ? String(stat.value) : '');
    }
  }
  return result;
}

function numberStat(stats, key) {
  const value = Number(stats?.[key]);
  return Number.isFinite(value) ? value : 0;
}

function oversToBalls(value) {
  const overs = Number(value);
  if (!Number.isFinite(overs) || overs <= 0) return 0;
  const whole = Math.floor(overs);
  const balls = Math.min(5, Math.max(0, Math.round((overs - whole) * 10)));
  return whole * 6 + balls;
}

function teamKeys(team) {
  return [team?.id, team?.abbreviation, team?.shortDisplayName, team?.displayName, team?.name, team?.shortName]
    .filter((value) => value !== undefined && value !== null && String(value).trim())
    .map(String);
}

function teamLabel(team, fallback = 'Team') {
  return team?.displayName || team?.name || team?.shortDisplayName || team?.abbreviation || fallback;
}

function playerName(player) {
  return player?.athlete?.displayName || player?.athlete?.fullName || player?.athlete?.name || '';
}

function playerLineInfo(line) {
  const outerStats = statsMap(line?.statistics?.categories);
  const innerLine = Array.isArray(line?.linescores) && line.linescores[0] ? line.linescores[0] : null;
  const innerStats = innerLine ? statsMap(innerLine.statistics?.categories) : {};
  const stats = { ...innerStats, ...outerStats };
  const battingInfo = line?.statistics?.batting || innerLine?.statistics?.batting || line?.batting || null;
  const dismissal = battingInfo?.outDetails?.shortText || battingInfo?.shortText || '';
  return { stats, dismissal };
}

function hasBattingStats(stats) {
  return Object.prototype.hasOwnProperty.call(stats, 'batted')
    || Object.prototype.hasOwnProperty.call(stats, 'battingPosition')
    || Object.prototype.hasOwnProperty.call(stats, 'ballsFaced');
}

function hasBowlingStats(stats) {
  return Object.prototype.hasOwnProperty.call(stats, 'inningsBowled')
    || Object.prototype.hasOwnProperty.call(stats, 'bowlingPosition')
    || Object.prototype.hasOwnProperty.call(stats, 'economyRate');
}

function summaryDetails(payload) {
  const competition = payload?.header?.competitions?.[0] || {};
  const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
  const innings = [];
  for (const competitor of competitors) {
    const team = competitor?.team?.shortDisplayName || competitor?.team?.abbreviation || competitor?.team?.displayName || '';
    for (const line of Array.isArray(competitor?.linescores) ? competitor.linescores : []) {
      const runs = Number(line.runs) || 0;
      const wickets = Number(line.wickets) || 0;
      // ESPN adds an empty placeholder line for the innings a team bowls in; skip it.
      if (line?.isBatting === false && runs === 0 && wickets === 0) continue;
      innings.push({
        team,
        runs,
        wickets,
        overs: Number(line.overs) || 0,
        score: line.score || `${runs}/${wickets}`,
        is_batting: !!line.isBatting,
        note: line.description || '',
      });
    }
  }

  const officials = (Array.isArray(payload?.gameInfo?.officials) ? payload.gameInfo.officials : [])
    .map((official) => ({
      name: official?.displayName || '',
      role: official?.position?.displayName || 'official',
    }))
    .filter((official) => official.name)
    .slice(0, 6);

  const leaders = [];
  for (const group of Array.isArray(payload?.leaders) ? payload.leaders : []) {
    const team = group?.team?.shortDisplayName || group?.team?.abbreviation || group?.team?.displayName || '';
    for (const line of Array.isArray(group?.linescores) ? group.linescores : []) {
      for (const category of Array.isArray(line?.leaders) ? line.leaders : []) {
        const top = Array.isArray(category?.leaders) ? category.leaders[0] : null;
        const player = top?.athlete?.displayName || '';
        if (!player) continue;
        leaders.push({
          team,
          label: category.displayName || category.name || 'Leader',
          player,
          value: top.displayValue || String(top.value ?? ''),
        });
      }
    }
  }

  return {
    innings: innings.slice(0, 8),
    officials,
    leaders: leaders.slice(0, 6),
    venue: payload?.gameInfo?.venue?.fullName || '',
  };
}

function emptyExtras() {
  return { total: 0, byes: 0, legbyes: 0, wides: 0, noballs: 0 };
}

function buildScorecard(payload, baseMatch) {
  const headerCompetition = payload?.header?.competitions?.[0] || {};
  const competitors = Array.isArray(headerCompetition.competitors) ? headerCompetition.competitors : [];
  const rosters = Array.isArray(payload?.rosters) ? payload.rosters : [];
  const inningsByNumber = new Map();

  function ensureInnings(number) {
    const key = Number(number) || 1;
    if (!inningsByNumber.has(key)) {
      inningsByNumber.set(key, {
        number: key,
        team: '',
        battingTeamKeys: new Set(),
        bowlingTeam: '',
        batting: [],
        didNotBat: [],
        bowling: [],
        extras: emptyExtras(),
        runs: 0,
        wickets: 0,
        overs: '',
        score: '',
        runRate: '',
        note: '',
        hasHeader: false,
      });
    }
    return inningsByNumber.get(key);
  }

  function applyHeaderLine(entry, line) {
    const stats = statsMap(line?.statistics?.categories);
    entry.runs = Number(line.runs) || 0;
    entry.wickets = Number(line.wickets) || 0;
    entry.overs = line.overs !== undefined && line.overs !== null && line.overs !== '' ? String(line.overs) : '';
    entry.score = `${entry.runs}/${entry.wickets}`;
    entry.note = line.description && !['complete', 'live'].includes(String(line.description).toLowerCase())
      ? String(line.description)
      : '';
    entry.extras = {
      total: numberStat(stats, 'extras'),
      byes: numberStat(stats, 'byes'),
      legbyes: numberStat(stats, 'legbyes'),
      wides: numberStat(stats, 'wides'),
      noballs: numberStat(stats, 'noballs'),
    };
    const balls = oversToBalls(entry.overs);
    entry.runRate = balls > 0 ? (entry.runs / (balls / 6)).toFixed(2) : '';
    entry.hasHeader = true;
  }

  // 1. Innings totals and batting team names from the header scorecard lines.
  for (const competitor of competitors) {
    const team = competitor?.team || {};
    for (const line of Array.isArray(competitor?.linescores) ? competitor.linescores : []) {
      if (!line || line.isBatting !== true) continue;
      const entry = ensureInnings(line.period);
      if (!entry.team) {
        entry.team = teamLabel(team, baseMatch.team_a?.name || 'Team');
        entry.battingTeamKeys = new Set(teamKeys(team));
      } else {
        for (const key of teamKeys(team)) entry.battingTeamKeys.add(key);
      }
      applyHeaderLine(entry, line);
    }
  }

  // 2. Player-by-player batting and bowling rows from the roster linescores.
  for (const group of rosters) {
    const team = group?.team || {};
    const aliases = teamKeys(team);
    for (const player of Array.isArray(group?.roster) ? group.roster : []) {
      const name = playerName(player);
      if (!name) continue;
      for (const line of Array.isArray(player?.linescores) ? player.linescores : []) {
        const { stats, dismissal } = playerLineInfo(line);
        if (hasBattingStats(stats)) {
          const number = numberStat(stats, 'inningsNumber') || Number(line?.period) || 1;
          const entry = ensureInnings(number);
          if (!entry.team) entry.team = teamLabel(team, baseMatch.team_a?.name || 'Team');
          for (const alias of aliases) entry.battingTeamKeys.add(alias);
          if (numberStat(stats, 'batted') === 1) {
            entry.batting.push({
              name,
              dismissal: dismissal || (numberStat(stats, 'outs') === 0 ? 'not out' : '—'),
              runs: numberStat(stats, 'runs'),
              balls: numberStat(stats, 'ballsFaced'),
              fours: numberStat(stats, 'fours'),
              sixes: numberStat(stats, 'sixes'),
              strike_rate: stats.strikeRate || '0',
              position: numberStat(stats, 'battingPosition') || 0,
            });
          } else if (!entry.didNotBat.includes(name)) {
            entry.didNotBat.push(name);
          }
        }
        if (hasBowlingStats(stats)) {
          const didBowl = numberStat(stats, 'inningsBowled') > 0
            || numberStat(stats, 'balls') > 0
            || numberStat(stats, 'overs') > 0;
          if (didBowl) {
            const number = numberStat(stats, 'inningsNumber') || Number(line?.period) || 1;
            const entry = ensureInnings(number);
            if (!entry.bowlingTeam) entry.bowlingTeam = teamLabel(team, '');
            entry.bowling.push({
              name,
              overs: stats.overs || '0',
              maidens: numberStat(stats, 'maidens'),
              runs: numberStat(stats, 'conceded'),
              wickets: numberStat(stats, 'wickets'),
              economy: stats.economyRate || stats.economy || '—',
              position: numberStat(stats, 'bowlingPosition') || 0,
            });
          }
        }
      }
    }
  }

  // 3. Fill totals for innings that had roster data but no isBatting header line.
  for (const entry of inningsByNumber.values()) {
    if (entry.hasHeader) continue;
    let line = null;
    for (const competitor of competitors) {
      const matchesTeam = teamKeys(competitor?.team).some((key) => entry.battingTeamKeys.has(key));
      if (!matchesTeam) continue;
      const lines = Array.isArray(competitor?.linescores) ? competitor.linescores : [];
      line = lines.find((item) => Number(item.period) === entry.number && item.isBatting === true)
        || lines.find((item) => Number(item.period) === entry.number && ((Number(item.runs) || 0) > 0 || (Number(item.wickets) || 0) > 0));
      if (line) break;
    }
    if (!line) {
      for (const competitor of competitors) {
        const lines = Array.isArray(competitor?.linescores) ? competitor.linescores : [];
        line = lines.find((item) => Number(item.period) === entry.number && item.isBatting === true);
        if (line) break;
      }
    }
    if (line) applyHeaderLine(entry, line);
  }

  // 4. Make sure the did-not-bat list covers every squad player who did not bat.
  for (const entry of inningsByNumber.values()) {
    const batted = new Set(entry.batting.map((row) => row.name));
    const group = rosters.find((item) => teamKeys(item?.team).some((key) => entry.battingTeamKeys.has(key)));
    if (!group) continue;
    for (const player of Array.isArray(group.roster) ? group.roster : []) {
      const name = playerName(player);
      if (!name || batted.has(name) || entry.didNotBat.includes(name)) continue;
      entry.didNotBat.push(name);
    }
  }

  const innings = [...inningsByNumber.values()]
    .sort((a, b) => a.number - b.number)
    .map((entry) => ({
      number: entry.number,
      team: entry.team,
      score: entry.score || `${entry.runs}/${entry.wickets}`,
      runs: entry.runs,
      wickets: entry.wickets,
      overs: entry.overs,
      run_rate: entry.runRate,
      note: entry.note,
      extras: entry.extras,
      batting: entry.batting
        .slice()
        .sort((a, b) => (a.position || 99) - (b.position || 99))
        .map(({ position, ...batter }) => batter),
      did_not_bat: entry.didNotBat,
      bowling_team: entry.bowlingTeam,
      bowling: entry.bowling
        .slice()
        .sort((a, b) => (a.position || 99) - (b.position || 99))
        .map(({ position, ...bowler }) => bowler),
    }));

  return { innings };
}

async function getSummaryPayload(matchId, meta) {
  const now = Date.now();
  const cached = summaryCache.get(matchId);
  if (cached && now - cached.at < SUMMARY_CACHE_MS) return cached.payload;
  if (!meta?.eventId || !meta?.leagueId) throw new Error('Match summary is unavailable.');
  const url = `${SUMMARY_BASE}/${encodeURIComponent(meta.leagueId)}/summary?event=${encodeURIComponent(meta.eventId)}`;
  const payload = await fetchJson(url, SUMMARY_TIMEOUT_MS);
  summaryCache.set(matchId, { at: Date.now(), payload });
  if (summaryCache.size > 64) {
    const oldest = [...summaryCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) summaryCache.delete(oldest[0]);
  }
  return payload;
}

async function enrichLiveMatch(match) {
  if (!match._leagueId || !match._eventId) return;
  try {
    const payload = await getSummaryPayload(match.id, { eventId: match._eventId, leagueId: match._leagueId });
    const details = summaryDetails(payload);
    if (details.venue) match.venue = details.venue;
    match.innings = details.innings;
    match.officials = details.officials;
    match.leaders = details.leaders;
  } catch { /* keep the base scoreboard fields when the summary is unavailable */ }
}

async function fetchFeed() {
  const payload = await fetchJson(FEED_URL, FETCH_TIMEOUT_MS);
  const matches = normalizeFeed(payload);
  matchIndex = new Map(matches.map((match) => [match.id, { eventId: match._eventId, leagueId: match._leagueId }]));
  if (ENRICH_LIVE) {
    const live = matches.filter((match) => match.status === 'live');
    await Promise.all(live.map((match) => enrichLiveMatch(match)));
  }
  for (const match of matches) {
    delete match._eventId;
    delete match._leagueId;
  }
  return matches;
}

function view(stale) {
  return {
    source: 'ESPN public cricket feed (ICC and world cricket)',
    note: 'The official ICC fixtures page blocks direct server reads, so live ICC match data is read from the ESPN public cricket feed.',
    updated_at: cache.at ? new Date(cache.at).toISOString() : null,
    stale: !!stale,
    matches: cache.matches,
  };
}

export async function getLiveMatches() {
  const now = Date.now();
  if (cache.at && now - cache.at < CACHE_MS) return view(false);
  if (!inflight) {
    inflight = fetchFeed()
      .then((matches) => {
        cache = { at: Date.now(), matches };
      })
      .finally(() => { inflight = null; });
  }
  try {
    await inflight;
    return view(false);
  } catch (error) {
    if (cache.at) return view(true);
    throw error;
  }
}

export async function getScorecard(rawId) {
  const id = String(rawId || '');
  const now = Date.now();
  if (!cache.at || now - cache.at >= CACHE_MS) {
    try {
      await getLiveMatches();
    } catch (error) {
      if (!cache.at) {
        const unavailable = new Error('Live cricket feed is unavailable.');
        unavailable.status = 502;
        throw unavailable;
      }
    }
  }

  const lookupId = matchIndex.has(id) ? id : (matchIndex.has(`icc-${id}`) ? `icc-${id}` : id);
  const match = cache.matches.find((item) => item.id === lookupId);
  const meta = matchIndex.get(lookupId);
  if (!match || !meta) {
    const missing = new Error('Match not found on the live wire.');
    missing.status = 404;
    throw missing;
  }

  let payload;
  try {
    payload = await getSummaryPayload(lookupId, meta);
  } catch {
    const unavailable = new Error('Scorecard is not available for this match right now.');
    unavailable.status = 502;
    throw unavailable;
  }

  const { innings } = buildScorecard(payload, match);
  return { match, innings };
}

export function resetIccCache() {
  cache = { at: 0, matches: [] };
  inflight = null;
  matchIndex = new Map();
  summaryCache.clear();
}
