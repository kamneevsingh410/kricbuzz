import * as store from './store.js';

// Demo match rosters. The simulator uses the match team names to pick a
// batting order and a bowling attack. Any other match gets generic names.
const ROSTERS = {
  india: {
    bat: ['Rohit Sharma', 'Shubman Gill', 'Virat Kohli', 'Suryakumar Yadav', 'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Axar Patel', 'Kuldeep Yadav', 'Arshdeep Singh', 'Jasprit Bumrah'],
    bowl: ['Jasprit Bumrah', 'Arshdeep Singh', 'Kuldeep Yadav', 'Axar Patel', 'Hardik Pandya', 'Ravindra Jadeja'],
  },
  australia: {
    bat: ['Travis Head', 'Mitchell Marsh', 'Steve Smith', 'Marnus Labuschagne', 'Glenn Maxwell', 'Marcus Stoinis', 'Tim David', 'Pat Cummins', 'Mitchell Starc', 'Adam Zampa', 'Josh Hazlewood'],
    bowl: ['Pat Cummins', 'Mitchell Starc', 'Josh Hazlewood', 'Adam Zampa', 'Glenn Maxwell', 'Marcus Stoinis'],
  },
};

const GENERIC_BAT = ['Opener', 'Anchor', 'Striker', 'Finisher', 'Allrounder One', 'Allrounder Two', 'Keeper', 'Spinner One', 'Spinner Two', 'Pacer One', 'Pacer Two'];
const GENERIC_BOWL = ['Pacer One', 'Pacer Two', 'Spinner One', 'Spinner Two', 'Allrounder One', 'Allrounder Two'];

const RUN_TABLE = [0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 3, 4, 4, 6];
const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'caught', 'stumped'];

function rosterFor(teamName) {
  const key = String(teamName || '').trim().toLowerCase();
  return ROSTERS[key] || { bat: GENERIC_BAT, bowl: GENERIC_BOWL };
}

function battingTeamName(match, innings) {
  return innings % 2 === 1 ? match.team_a : match.team_b;
}

function teamsForInnings(match, innings) {
  const battingTeam = battingTeamName(match, innings);
  const bowlingTeam = innings % 2 === 1 ? match.team_b : match.team_a;
  const bat = rosterFor(battingTeam).bat;
  const bowl = rosterFor(bowlingTeam).bowl;
  return { bat, bowl, battingTeam, bowlingTeam };
}

export function startSimulator({ matchId = 'demo', events, intervalMs = 2500, maxOvers = 6, log = console } = {}) {
  const interval = Math.max(100, Number(intervalMs) || 2500);
  const oversLimit = Math.max(1, Math.min(50, Number(maxOvers) || 6));
  const summariesInFlight = new Set();

  function dbState(match) {
    const innings = store.getCurrentInnings(matchId);
    const score = store.computeScore(store.getInningsRows(matchId, innings));
<<<<<<< HEAD
    return { innings, legal: score.legalBalls, wickets: score.wickets, runs: score.runs };
  }

  function freshState(innings) {
    return { innings, legal: 0, wickets: 0, runs: 0, striker: 0, nonStriker: 1, nextBatter: 2 };
=======
    return { innings, legal: score.legalBalls, wickets: score.wickets };
  }

  function freshState(innings) {
    return { innings, legal: 0, wickets: 0, striker: 0, nonStriker: 1, nextBatter: 2 };
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
  }

  function deriveState(match, current) {
    const { bat } = teamsForInnings(match, current.innings);
    const rows = store.getInningsRows(matchId, current.innings);
    const used = new Set(rows.map((row) => row.batter));
    let nextBatter = bat.findIndex((name) => !used.has(name));
    if (nextBatter < 0) nextBatter = bat.length;
    const lastBatter = rows.length ? rows[rows.length - 1].batter : bat[0];
    const striker = Math.max(0, bat.indexOf(lastBatter));
    let nonStriker = bat.findIndex((name, index) => index !== striker && used.has(name));
    if (nonStriker < 0) nonStriker = striker === 0 ? Math.min(1, bat.length - 1) : 0;
    return {
      innings: current.innings,
      legal: current.legal,
      wickets: current.wickets,
<<<<<<< HEAD
      runs: current.runs,
=======
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
      striker,
      nonStriker,
      nextBatter: Math.min(nextBatter, bat.length),
    };
  }

  function resolveState(match, current) {
    const saved = store.loadSimState(matchId);
    const valid = saved
      && saved.innings === current.innings
      && saved.legal === current.legal
      && saved.wickets === current.wickets
      && Number.isInteger(saved.striker)
      && Number.isInteger(saved.nonStriker)
      && Number.isInteger(saved.nextBatter);
<<<<<<< HEAD
    return valid ? { ...saved, runs: current.runs } : deriveState(match, current);
  }

  function inningsOver(state, bat, target) {
    if (target !== null && target !== undefined && state.runs >= target) return true;
=======
    return valid ? saved : deriveState(match, current);
  }

  function inningsOver(state, bat) {
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
    return state.wickets >= bat.length - 1 || state.legal >= oversLimit * 6;
  }

  function tick() {
    try {
      const match = store.getMatch(matchId);
      if (!match) return;

      let state = resolveState(match, dbState(match));
      let teams = teamsForInnings(match, state.innings);
<<<<<<< HEAD
      const chase = store.computeChase(matchId, state.innings);

      if (inningsOver(state, teams.bat, chase?.target)) {
=======

      if (inningsOver(state, teams.bat)) {
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
        const finishedInnings = state.innings;
        // Innings summary is generated asynchronously and never blocks the next ball.
        if (!summariesInFlight.has(finishedInnings)) {
          summariesInFlight.add(finishedInnings);
          Promise.resolve()
            .then(() => events.createInningsSummary(matchId, finishedInnings))
            .catch(() => {})
            .finally(() => summariesInFlight.delete(finishedInnings));
        }
        state = freshState(finishedInnings + 1);
        teams = teamsForInnings(match, state.innings);
      }

      const { bat, bowl } = teams;
      const overNo = Math.floor(state.legal / 6);
      const ballInOver = (state.legal % 6) + 1;
      const bowler = bowl[overNo % bowl.length];
      const batter = bat[Math.min(state.striker, bat.length - 1)];

      const extraRoll = Math.random();
      let extraType = null;
      let extras = 0;
      if (extraRoll < 0.02) {
        extraType = 'wide';
        extras = 1;
      } else if (extraRoll < 0.035) {
        extraType = 'no-ball';
        extras = 1;
      }

      let runs = extraType === 'wide' ? 0 : RUN_TABLE[Math.floor(Math.random() * RUN_TABLE.length)];
      let isWicket = false;
      let wicketType = null;
      if (!extraType && state.wickets < bat.length - 1 && Math.random() < 0.055) {
        isWicket = true;
        wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
        runs = 0;
      }

      events.createBallAndPublish(matchId, {
        innings: state.innings,
        over_no: overNo,
        ball_no: ballInOver,
        batter,
        bowler,
        runs,
        extras,
        extra_type: extraType,
        is_wicket: isWicket,
        wicket_type: wicketType,
      });

      if (!extraType) {
        state.legal += 1;
        if (isWicket) {
          state.wickets += 1;
          const next = state.nextBatter;
          if (next < bat.length) {
            state.striker = next;
            state.nextBatter = next + 1;
          }
        } else if (runs % 2 === 1) {
          const swap = state.striker;
          state.striker = state.nonStriker;
          state.nonStriker = swap;
        }
      }

      store.saveSimState(matchId, state);
    } catch (error) {
      log.error?.(`[simulator] ${error.message}`);
    }
  }

  let timer = null;
  tick();
  timer = setInterval(tick, interval);
  timer.unref?.();
  return {
    interval,
    maxOvers: oversLimit,
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
