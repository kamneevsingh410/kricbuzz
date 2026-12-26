// Live cricket wire for Krikbuzz.
// The official ICC fixtures page (icc-cricket.com/fixtures-results) blocks direct server reads
// with Akamai 403 responses, so live match data comes from the public ESPN cricket scoreboard
// feed, which carries ICC and world cricket matches. Live matches are enriched with the match
// summary (innings, officials, top performers), and the same summary data builds our own
// on-page scorecard (batting, bowling, extras, did not bat). Results are cached in memory.

const FEED_URL = process.env.ICC_FEED_URL || 'https://site.web.api.espn.com/apis/site/v2/sports/cricket/scorepanel';
const SUMMARY_BASE = (process.env.ICC_SUMMARY_BASE || 'https://site.api.espn.com/apis/site/v2/sports/cricket').replace(/\/+$/, '');
const ENRICH_LIVE = process.env.ICC_ENRICH_LIVE !== '0';
// ESPN serves the scorepanel with Cache-Control max-age=3 and summaries with max-age=9.
// A 5 second cache keeps live scores fresh without hitting the feed on every request.
const CACHE_MS = Math.max(1000, Number(process.env.ICC_CACHE_MS) || 5000);
const SUMMARY_CACHE_MS = Math.max(1000, Number(process.env.ICC_SUMMARY_CACHE_MS) || 5000);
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
    analysis: null,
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

function clampPercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(5, Math.min(95, Math.round(value)));
}

function sigmoid(value) {
  return 1 / (1 + Math.exp(-value));
}

function parScore(oversLimit) {
  if (oversLimit >= 45) return 280;
  if (oversLimit >= 18) return 160;
  if (oversLimit >= 8) return 95;
  return 60;
}

function playerStyle(rosters, name, type) {
  for (const group of rosters) {
    for (const player of Array.isArray(group?.roster) ? group.roster : []) {
      if (playerName(player) !== name) continue;
      const styles = Array.isArray(player?.athlete?.style) ? player.athlete.style : [];
      const style = styles.find((item) => String(item?.type || '').toLowerCase() === type);
      return style?.description || '';
    }
  }
  return '';
}

function plainText(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function deliveryOf(item) {
  const over = item?.over || {};
  const overLabel = over.overs !== undefined && over.overs !== null && over.overs !== ''
    ? String(over.overs)
    : (over.number ? `${Math.max(0, Number(over.number) - 1)}.${Number(over.ball) || 0}` : '');
  const runs = Number(item?.scoreValue) || 0;
  const wicket = item?.dismissal?.dismissal === true;
  const boundary = !!item?.boundary || runs === 4 || runs === 6;
  const shortText = plainText(item?.shortText);
  const extra = /wide/i.test(shortText) ? 'wd' : /no\s*ball/i.test(shortText) ? 'nb' : '';
  let badge;
  if (wicket) badge = 'W';
  else if (extra) badge = `${extra}${runs && runs !== 1 ? `+${runs}` : ''}`;
  else badge = String(runs);
  return {
    over: overLabel,
    runs,
    wicket,
    boundary,
    badge,
    batter: item?.batsman?.athlete?.displayName || '',
    bowler: item?.bowler?.athlete?.displayName || '',
    short_text: shortText,
    text: plainText(item?.text) || shortText,
    score: item?.homeScore || '',
  };
}

function recentOversFromCommentary(payload) {
  const competition = payload?.header?.competitions?.[0] || {};
  const map = competition.commentaries;
  if (!map || typeof map !== 'object') return { overs: [], latest: null };
  const list = Object.values(map)
    .filter(Boolean)
    .sort((a, b) => (Number(a.sortOrder) || Number(a.sequence) || 0) - (Number(b.sortOrder) || Number(b.sequence) || 0));
  const byOver = new Map();
  for (const item of list) {
    const number = Number(item?.over?.number);
    if (!Number.isInteger(number) || number < 1) continue;
    const runs = Number(item?.over?.runs) || 0;
    const wickets = Number(item?.over?.wickets) || 0;
    const current = byOver.get(number) || { over: number - 1, runs: 0, wickets: 0 };
    current.runs = Math.max(current.runs, runs);
    current.wickets = Math.max(current.wickets, wickets);
    byOver.set(number, current);
  }
  const overs = [...byOver.values()].sort((a, b) => a.over - b.over).slice(-12);
  const deliveries = list.slice(-12).reverse().map(deliveryOf);
  const fromEnd = [...list].reverse();
  const find = (key) => fromEnd.find((item) => item?.[key])?.[key] || null;
  return {
    overs,
    deliveries,
    batsman: find('batsman'),
    otherBatsman: find('otherBatsman'),
    bowler: find('bowler'),
    otherBowler: find('otherBowler'),
  };
}

function batterFromCommentary(player) {
  if (!player) return null;
  const name = player?.athlete?.displayName || player?.athlete?.name || '';
  if (!name) return null;
  return {
    name,
    runs: Number(player.totalRuns ?? player.runs) || 0,
    balls: Number(player.faced) || 0,
    fours: Number(player.fours) || 0,
    sixes: Number(player.sixes) || 0,
  };
}

function bowlerFromCommentary(player, rosters) {
  if (!player) return null;
  const name = player?.athlete?.displayName || player?.athlete?.name || '';
  if (!name) return null;
  const balls = Number(player.balls) || 0;
  const runs = Number(player.conceded) || 0;
  return {
    name,
    style: playerStyle(rosters, name, 'bowling'),
    overs: player.overs !== undefined && player.overs !== null ? String(player.overs) : '',
    maidens: Number(player.maidens) || 0,
    runs,
    wickets: Number(player.wickets) || 0,
    economy: balls > 0 ? Number((runs / (balls / 6)).toFixed(2)) : null,
  };
}

// Simple public estimate from the recorded score only. It is a guide, not a prediction.
function buildAnalysis(payload, rosters, baseMatch) {
  const competition = payload?.header?.competitions?.[0] || {};
  const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
  const battingLines = [];
  for (const competitor of competitors) {
    const team = teamLabel(competitor?.team, '');
    for (const line of Array.isArray(competitor?.linescores) ? competitor.linescores : []) {
      if (!line || line.isBatting !== true) continue;
      battingLines.push({ line, team });
    }
  }
  battingLines.sort((a, b) => (Number(a.line.period) || 0) - (Number(b.line.period) || 0));
  const current = battingLines.find((item) => Number(item.line.isCurrent) === 1) || battingLines[battingLines.length - 1];
  if (!current) return null;

  const line = current.line;
  const stats = statsMap(line.statistics?.categories);
  const runs = Number(line.runs) || 0;
  const wickets = Number(line.wickets) || 0;
  const oversText = line.overs !== undefined && line.overs !== null && line.overs !== '' ? String(line.overs) : (stats.overs || '');
  const balls = oversToBalls(oversText);
  const runRate = balls > 0 ? runs / (balls / 6) : 0;
  const ballLimit = numberStat(stats, 'ballLimit') || 0;
  let oversLimit = ballLimit > 0 ? ballLimit / 6 : numberStat(stats, 'overLimit') || Number(competition.limitedOvers) || 0;
  if (!oversLimit) {
    const overLimit = String(oversText).match(/\/\s*(\d+(?:\.\d+)?)\s*ov/);
    if (overLimit) oversLimit = Number(overLimit[1]) || 0;
  }
  const ballsLeft = ballLimit > 0 ? Math.max(0, ballLimit - balls) : 0;
  const battingTeam = current.team || baseMatch?.team_a?.name || 'Batting team';
  let target = Number(line.target) || 0;
  if (!target && Number(line.period) > 1) {
    const previous = [...battingLines].reverse().find((item) => (Number(item.line.period) || 0) < (Number(line.period) || 0));
    if (previous) target = (Number(previous.line.runs) || 0) + 1;
  }
  const chasing = target > 0 && runs < target;
  const runsNeeded = chasing ? target - runs : null;
  const requiredRunRate = chasing && ballsLeft > 0 ? Number((runsNeeded / (ballsLeft / 6)).toFixed(2)) : null;
  const projectedScore = oversLimit > 0 && balls > 0 ? Math.round(runRate * oversLimit) : null;
  let winBatting = null;
  if (chasing && requiredRunRate !== null) {
    const wicketsLeft = Math.max(0, 10 - wickets);
    winBatting = clampPercent(sigmoid((runRate - requiredRunRate) * 0.45 + (wicketsLeft - 5) * 0.09) * 100);
  } else if (!chasing && projectedScore !== null) {
    winBatting = clampPercent(sigmoid((projectedScore - parScore(oversLimit)) / 22) * 100);
  }

  const { overs: recentOvers, deliveries, batsman, otherBatsman, bowler, otherBowler } = recentOversFromCommentary(payload);
  return {
    batting_team: battingTeam,
    bowling_team: teamLabel(competitors.find((item) => teamLabel(item?.team, '') !== battingTeam)?.team, ''),
    runs,
    wickets,
    overs: oversText,
    run_rate: balls > 0 ? Number(runRate.toFixed(2)) : null,
    target: target || null,
    runs_needed: runsNeeded,
    balls_left: ballLimit > 0 ? ballsLeft : null,
    overs_limit: oversLimit || null,
    required_run_rate: requiredRunRate,
    projected_score: projectedScore,
    win: winBatting !== null ? { batting: winBatting, bowling: 100 - winBatting } : null,
    current_batter: batterFromCommentary(batsman),
    other_batter: batterFromCommentary(otherBatsman),
    current_bowler: bowlerFromCommentary(bowler, rosters),
    other_bowler: bowlerFromCommentary(otherBowler, rosters),
    recent_overs: recentOvers,
    deliveries,
  };
}

function summaryDetails(payload, baseMatch) {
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

  const rosters = Array.isArray(payload?.rosters) ? payload.rosters : [];
  return {
    innings: innings.slice(0, 8),
    officials,
    leaders: leaders.slice(0, 6),
    venue: payload?.gameInfo?.venue?.fullName || '',
    analysis: buildAnalysis(payload, rosters, baseMatch),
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

// Pick the live match that shows the most useful analysis first:
// a limited-overs chase, then a limited-overs match with a projection, then others.
function livePriority(match) {
  const analysis = match?.analysis || null;
  if (!analysis) return 0;
  let score = 0;
  const chase = Number(analysis.target) > 0 && Number(analysis.runs_needed) > 0;
  if (chase && analysis.required_run_rate !== null && analysis.required_run_rate !== undefined) score += 100;
  else if (analysis.projected_score !== null && analysis.projected_score !== undefined) score += 60;
  if (analysis.win) score += 20;
  if (analysis.overs_limit) score += 10;
  if (Array.isArray(analysis.deliveries) && analysis.deliveries.length) score += 5;
  return score;
}

async function enrichLiveMatch(match) {
  if (!match._leagueId || !match._eventId) return;
  try {
    const payload = await getSummaryPayload(match.id, { eventId: match._eventId, leagueId: match._leagueId });
    const details = summaryDetails(payload, match);
    if (details.venue) match.venue = details.venue;
    match.innings = details.innings;
    match.officials = details.officials;
    match.leaders = details.leaders;
    match.analysis = details.analysis;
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
  // Put the most useful live match first. Upcoming and completed matches keep their order.
  const statusRank = { live: 0, upcoming: 1, completed: 2 };
  matches.sort((a, b) => {
    const byStatus = statusRank[a.status] - statusRank[b.status];
    if (byStatus !== 0) return byStatus;
    if (a.status === 'live') return livePriority(b) - livePriority(a);
    return 0;
  });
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
