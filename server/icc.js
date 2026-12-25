// Live cricket wire for Krikbuzz.
// The official ICC fixtures page (icc-cricket.com/fixtures-results) blocks direct server reads
// with Akamai 403 responses, so live match data comes from the public ESPN cricket scoreboard
// feed, which carries ICC and world cricket matches. Live matches are enriched with the match
// summary (innings, officials, top performers). Results are cached in memory.

const FEED_URL = process.env.ICC_FEED_URL || 'https://site.web.api.espn.com/apis/site/v2/sports/cricket/scorepanel';
const SUMMARY_BASE = (process.env.ICC_SUMMARY_BASE || 'https://site.api.espn.com/apis/site/v2/sports/cricket').replace(/\/+$/, '');
const ENRICH_LIVE = process.env.ICC_ENRICH_LIVE !== '0';
const CACHE_MS = Math.max(1000, Number(process.env.ICC_CACHE_MS) || 30000);
const SOURCE_URL = 'https://www.icc-cricket.com/fixtures-results';
const MAX_MATCHES = 12;
const FETCH_TIMEOUT_MS = 8000;
const SUMMARY_TIMEOUT_MS = 6000;

let cache = { at: 0, matches: [] };
let inflight = null;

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

function eventUrl(event) {
  const links = Array.isArray(event.links) ? event.links : [];
  const preferred = links.find((link) => Array.isArray(link.rel) && (link.rel.includes('scorecard') || link.rel.includes('summary') || link.rel.includes('game')))
    || links.find((link) => link.href);
  return preferred?.href || event.link || SOURCE_URL;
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
    url: eventUrl(event),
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

function summaryDetails(payload) {
  const competition = payload?.header?.competitions?.[0] || {};
  const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
  const innings = [];
  for (const competitor of competitors) {
    const team = competitor?.team?.shortDisplayName || competitor?.team?.abbreviation || competitor?.team?.displayName || '';
    for (const line of Array.isArray(competitor?.linescores) ? competitor.linescores : []) {
      const runs = Number(line.runs) || 0;
      const wickets = Number(line.wickets) || 0;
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

async function enrichLiveMatch(match) {
  if (!match._leagueId || !match._eventId) return;
  try {
    const url = `${SUMMARY_BASE}/${encodeURIComponent(match._leagueId)}/summary?event=${encodeURIComponent(match._eventId)}`;
    const payload = await fetchJson(url, SUMMARY_TIMEOUT_MS);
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
    source_url: SOURCE_URL,
    icc_url: SOURCE_URL,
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

export function resetIccCache() {
  cache = { at: 0, matches: [] };
  inflight = null;
}
