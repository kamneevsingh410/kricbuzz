import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, getToken, getStoredUser, saveSession, clearSession, saveSnapshot, loadSnapshot } from './api.js';

const MATCH_ID = 'demo';
const TABS = [
  ['live', 'Live feed'],
  ['predict', 'Predict'],
  ['chat', 'Fan chat'],
  ['ask', 'Ask the match'],
  ['leaderboard', 'Leaderboard'],
  ['account', 'Account']
];
const BUCKETS = [
  ['0-5', 'Quiet over', '0 to 5 runs'],
  ['6-10', 'Steady', '6 to 10 runs'],
  ['11+', 'Go big', '11 runs or more']
];
const SUGGESTED_QUESTIONS = [
  'Who is the top scorer?',
  'What is the score?',
  'Who hit the most sixes?',
  'Who took the most wickets?',
  'What happened on the last ball?'
];
const SNAPSHOT_BALL_LIMIT = 300;
const BALL_HISTORY_LIMIT = 1000;

function extraType(ball) {
  return String(ball.extra_type || '').toLowerCase().replace(/[\s_]+/g, '-');
}

function isLegal(ball) {
  const type = extraType(ball);
  return type !== 'wide' && type !== 'no-ball';
}

function scoreFromBalls(balls) {
  if (!balls.length) return { innings: 1, runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: '0.00' };
  const innings = balls.reduce((max, ball) => Math.max(max, Number(ball.innings) || 1), 1);
  let runs = 0;
  let wickets = 0;
  let legal = 0;
  for (const ball of balls) {
    if ((Number(ball.innings) || 1) !== innings) continue;
    runs += (Number(ball.runs) || 0) + (Number(ball.extras) || 0);
    if (ball.is_wicket) wickets += 1;
    if (isLegal(ball)) legal += 1;
  }
  return {
    innings,
    runs,
    wickets,
    legalBalls: legal,
    overs: `${Math.floor(legal / 6)}.${legal % 6}`,
    runRate: legal ? (runs / (legal / 6)).toFixed(2) : '0.00'
  };
}

function inningsLabel(innings) {
  const mod100 = innings % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${innings}th innings`;
  if (innings % 10 === 1) return `${innings}st innings`;
  if (innings % 10 === 2) return `${innings}nd innings`;
  if (innings % 10 === 3) return `${innings}rd innings`;
  return `${innings}th innings`;
}

function mergeBalls(oldBalls, incoming) {
  if (!incoming || incoming.seq === undefined) return oldBalls;
  const index = oldBalls.findIndex((ball) => ball.seq === incoming.seq);
  if (index >= 0) {
    const existing = oldBalls[index];
    if (existing.commentary && !incoming.commentary) return oldBalls;
    const next = oldBalls.slice();
    next[index] = { ...existing, ...incoming };
    return next;
  }
  const next = [...oldBalls, incoming].sort((a, b) => a.seq - b.seq);
  return next.length > BALL_HISTORY_LIMIT ? next.slice(-BALL_HISTORY_LIMIT) : next;
}

function ballBadge(ball) {
  if (ball.is_wicket) return 'W';
  const type = extraType(ball);
  if (type === 'wide') return `wd${ball.runs ? `+${ball.runs}` : ''}`;
  if (type === 'no-ball') return `nb${ball.runs ? `+${ball.runs}` : ''}`;
  return String(ball.runs ?? 0);
}

function buildInningsChart(balls, innings, maxOvers) {
  const overs = Array.from({ length: Math.max(1, maxOvers) }, (_, index) => ({ over: index, runs: 0, wickets: 0, legal: 0 }));
  for (const ball of balls) {
    if ((Number(ball.innings) || 1) !== innings) continue;
    const overNo = Math.max(0, Number(ball.over_no) || 0);
    while (overs.length <= overNo) overs.push({ over: overs.length, runs: 0, wickets: 0, legal: 0 });
    const slot = overs[overNo];
    slot.runs += (Number(ball.runs) || 0) + (Number(ball.extras) || 0);
    if (ball.is_wicket) slot.wickets += 1;
    if (isLegal(ball)) slot.legal += 1;
  }
  const used = overs.filter((slot) => slot.over < maxOvers || slot.legal || slot.runs || slot.wickets);
  let total = 0;
  let legalTotal = 0;
  // The worm only covers overs that have started; future overs are not drawn as flat runs.
  const worm = used
    .filter((slot) => slot.legal || slot.runs || slot.wickets)
    .map((slot) => {
      total += slot.runs;
      legalTotal += slot.legal;
      return { over: slot.over + 1, runs: total, overs: legalTotal / 6 };
    });
  const maxRuns = Math.max(1, ...used.map((slot) => slot.runs));
  const maxTotal = Math.max(1, ...worm.map((point) => point.runs));
  return { overs: used, worm, maxRuns, maxTotal, hasData: used.some((slot) => slot.legal || slot.runs || slot.wickets) };
}

function currentPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

function winPercent(probability) {
  const scaled = Number.isFinite(probability) ? probability * 100 : 50;
  return Math.max(5, Math.min(95, Math.round(scaled)));
}

function sigmoid(value) {
  return 1 / (1 + Math.exp(-value));
}

// Pick the live match with the most useful analysis: a limited-overs chase first.
function liveMatchScore(match) {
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

function pickFeaturedLiveMatch(matches) {
  const live = (matches || []).filter((item) => item?.status === 'live');
  if (!live.length) return null;
  return live.reduce((best, item) => (liveMatchScore(item) > liveMatchScore(best) ? item : best), live[0]);
}

// Guide estimate from the recorded score only. Demo and live matches share the same idea.
function demoAnalysis(score, chase, maxOvers) {
  const runRate = Number(score.runRate) || 0;
  const projected = score.legalBalls > 0 && maxOvers > 0 ? Math.round(runRate * maxOvers) : null;
  let win = null;
  if (chase && chase.ballsLeft > 0 && chase.requiredRunRate !== null && chase.requiredRunRate !== undefined) {
    const wicketsLeft = Math.max(0, 10 - score.wickets);
    const batting = winPercent(sigmoid((runRate - Number(chase.requiredRunRate)) * 0.45 + (wicketsLeft - 5) * 0.09));
    win = { batting, bowling: 100 - batting };
  } else if (projected !== null) {
    const par = maxOvers >= 45 ? 280 : maxOvers >= 18 ? 160 : maxOvers >= 8 ? 95 : 60;
    const batting = winPercent(sigmoid((projected - par) / 22));
    win = { batting, bowling: 100 - batting };
  }
  return { projected, win };
}

export default function App() {
  const [user, setUser] = useState(getStoredUser);
  const [path, setPath] = useState(currentPath);
  const [tab, setTab] = useState('live');
  const [matches, setMatches] = useState([]);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chat, setChat] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
  const [iccFeed, setIccFeed] = useState({ state: 'loading', matches: [], updatedAt: null, error: '', source: '' });
  const [scorecard, setScorecard] = useState(null);
  const [loadState, setLoadState] = useState('loading');
  const [loadError, setLoadError] = useState('');
  const [offline, setOffline] = useState(false);
  const [conn, setConn] = useState('connecting');
  const [toast, setToast] = useState(null);
  const [announcement, setAnnouncement] = useState('');

  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '' });
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  const [pick, setPick] = useState('6-10');
  const [predictBusy, setPredictBusy] = useState(false);
  const [predictError, setPredictError] = useState('');
  const [predictNotice, setPredictNotice] = useState('');

  const [chatText, setChatText] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState('');

  const [question, setQuestion] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState('');
  const [answer, setAnswer] = useState('');
  const [lastQuestion, setLastQuestion] = useState('');

  const [alertsOn, setAlertsOn] = useState(() => {
    try { return localStorage.getItem('krikbuzz_alerts') === '1' && typeof Notification !== 'undefined' && Notification.permission === 'granted'; } catch { return false; }
  });

  const lastSeqRef = useRef(0);
  const matchRefreshTimerRef = useRef(null);
  const connectedOnceRef = useRef(false);
  const chatListRef = useRef(null);
  const alertsRef = useRef(false);
  alertsRef.current = alertsOn;

  const match = matches.find((item) => item.id === MATCH_ID) || {
    id: MATCH_ID,
    title: 'India vs Australia · Demo Match',
    team_a: 'India',
    team_b: 'Australia',
    status: 'live',
    max_overs: 6,
    chase: null,
    result: null
  };
  const score = useMemo(() => scoreFromBalls(balls), [balls]);
  const battingTeam = score.innings % 2 === 1 ? match.team_a : match.team_b;
  const bowlingTeam = score.innings % 2 === 1 ? match.team_b : match.team_a;
  const nextOver = Math.ceil(score.legalBalls / 6);
  const liveIccMatch = useMemo(() => pickFeaturedLiveMatch(iccFeed.matches), [iccFeed.matches]);
  const latestSummary = summaries.length ? summaries[summaries.length - 1] : null;
  const myPickForNextOver = myPredictions.find((item) => item.innings === score.innings && item.over_no === nextOver);
  const recentBalls = useMemo(() => [...balls].reverse(), [balls]);
  const matchMaxOvers = Number(match.max_overs) || 6;
  // Chase and result state comes from the server (`GET /api/matches`, WS `result`), never recomputed here.
  const chase = match.chase || null;
  const resultText = match.result?.result || '';
  const chartData = useMemo(() => buildInningsChart(balls, score.innings, matchMaxOvers), [balls, score.innings, matchMaxOvers]);
  const demoStats = useMemo(() => demoAnalysis(score, chase, matchMaxOvers), [score, chase, matchMaxOvers]);

  const loadAll = useCallback(async () => {
    setLoadState('loading');
    setLoadError('');
    try {
      const [matchRes, ballsRes, boardRes, chatRes, summaryRes] = await Promise.all([
        api('/matches'),
        api(`/matches/${MATCH_ID}/balls?since=0`),
        api(`/matches/${MATCH_ID}/leaderboard`),
        api(`/matches/${MATCH_ID}/chat`),
        api(`/matches/${MATCH_ID}/summaries`).catch(() => ({ summaries: [] }))
      ]);
      const ballList = ballsRes.balls || [];
      setMatches(matchRes.matches || []);
      setBalls(ballList.slice(-BALL_HISTORY_LIMIT));
      lastSeqRef.current = ballList.reduce((max, ball) => Math.max(max, Number(ball.seq) || 0), 0);
      setLeaderboard(boardRes.leaderboard || []);
      setChat(chatRes.messages || []);
      setSummaries(summaryRes.summaries || []);
      setOffline(false);
      setLoadState('ready');
      saveSnapshot(MATCH_ID, {
        balls: ballList.slice(-SNAPSHOT_BALL_LIMIT),
        chat: chatRes.messages || [],
        leaderboard: boardRes.leaderboard || [],
        summaries: summaryRes.summaries || []
      });
      if (getToken()) {
        api(`/matches/${MATCH_ID}/predictions/me`).then((res) => setMyPredictions(res.predictions || [])).catch(() => {});
      }
    } catch (error) {
      const cached = loadSnapshot(MATCH_ID);
      if (cached) {
        setMatches([{ id: MATCH_ID, title: 'India vs Australia · Demo Match', team_a: 'India', team_b: 'Australia', status: 'live', max_overs: 6, chase: null, result: null }]);
        setBalls(cached.balls || []);
        lastSeqRef.current = (cached.balls || []).reduce((max, ball) => Math.max(max, Number(ball.seq) || 0), 0);
        setLeaderboard(cached.leaderboard || []);
        setChat(cached.chat || []);
        setSummaries(cached.summaries || []);
        setOffline(true);
        setLoadState('ready');
      } else {
        setLoadError(error.message || 'Could not load the match.');
        setLoadState('error');
      }
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  useEffect(() => {
    const onPop = () => setPath(currentPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  function navigate(next) {
    const target = next === '/login' ? '/login' : '/';
    if (currentPath() !== target) window.history.pushState({}, '', target);
    setPath(target);
    try { window.scrollTo(0, 0); } catch { /* ignore */ }
  }

  const loadIcc = useCallback(async () => {
    try {
      const res = await api('/icc/matches');
      setIccFeed({
        state: 'ready',
        matches: res.matches || [],
        updatedAt: res.updated_at || null,
        error: '',
        source: res.source || ''
      });
    } catch (error) {
      setIccFeed((old) => (old.matches.length ? { ...old, state: 'ready' } : { ...old, state: 'error', error: error.message || 'Live cricket feed is unavailable.' }));
    }
  }, []);

  useEffect(() => {
    loadIcc();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') loadIcc();
    }, 8000);
    const onVisible = () => { if (document.visibilityState === 'visible') loadIcc(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadIcc]);

  const loadScorecard = useCallback(async (matchId, { silent = false, title = '' } = {}) => {
    if (!matchId) return;
    if (!silent) setScorecard({ state: 'loading', matchId, title, data: null, error: '' });
    try {
      const data = await api(`/icc/matches/${encodeURIComponent(matchId)}/scorecard`, { timeoutMs: 15000 });
      setScorecard((old) => {
        if (old && old.matchId !== matchId) return old;
        return { state: 'ready', matchId, title: data?.match?.title || title || old?.title || '', data, error: '' };
      });
    } catch (error) {
      setScorecard((old) => {
        if (old && old.matchId !== matchId) return old;
        if (silent && old?.state === 'ready') return old;
        return { state: 'error', matchId, title: title || old?.title || '', data: null, error: error.message || 'Scorecard is unavailable right now.' };
      });
    }
  }, []);

  const openScorecard = useCallback((matchItem) => {
    if (!matchItem?.id) return;
    loadScorecard(matchItem.id, { title: matchItem.title || '' });
  }, [loadScorecard]);

  const closeScorecard = useCallback(() => setScorecard(null), []);

  useEffect(() => {
    if (!scorecard || scorecard.state !== 'ready' || scorecard.data?.match?.status !== 'live') return undefined;
    const timer = setInterval(() => loadScorecard(scorecard.matchId, { silent: true, title: scorecard.title }), 8000);
    return () => clearInterval(timer);
  }, [scorecard?.matchId, scorecard?.state, scorecard?.data?.match?.status, scorecard?.title, loadScorecard]);

  const refreshMatches = useCallback(async () => {
    try {
      const res = await api('/matches');
      if (Array.isArray(res?.matches)) setMatches(res.matches);
    } catch { /* keep the last known server state */ }
  }, []);

  // One refresh per burst (for example during replay) keeps the chase panel in step with the server.
  const scheduleMatchRefresh = useCallback(() => {
    if (matchRefreshTimerRef.current) return;
    matchRefreshTimerRef.current = setTimeout(() => {
      matchRefreshTimerRef.current = null;
      refreshMatches();
    }, 200);
  }, [refreshMatches]);

  useEffect(() => () => clearTimeout(matchRefreshTimerRef.current), []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const handleMessage = useCallback((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ball') {
      lastSeqRef.current = Math.max(lastSeqRef.current, Number(msg.seq) || 0);
      setBalls((old) => mergeBalls(old, msg));
      scheduleMatchRefresh();
      if (msg.is_wicket) {
        const text = `${msg.batter} is out (${msg.wicket_type || 'wicket'}) off ${msg.bowler}.`;
        setAnnouncement(text);
        if (alertsRef.current && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try { new Notification('Wicket!', { body: text, icon: '/icon.svg', tag: `wicket-${msg.seq}` }); } catch { /* ignore */ }
        }
      } else if (!msg.extra_type && Number(msg.runs) >= 4) {
        setAnnouncement(`${msg.batter} scores ${msg.runs} off ${msg.bowler}.`);
      }
    } else if (msg.type === 'commentary') {
      setBalls((old) => old.map((ball) => (ball.seq === msg.seq ? { ...ball, commentary: msg.commentary } : ball)));
    } else if (msg.type === 'ready') {
      lastSeqRef.current = Math.max(lastSeqRef.current, Number(msg.seq) || 0);
      if (connectedOnceRef.current) {
        // Chat, leaderboard and picks are not replayed by seq, so refresh them after a reconnect.
        api(`/matches/${MATCH_ID}/chat`).then((res) => setChat(res.messages || [])).catch(() => {});
        api(`/matches/${MATCH_ID}/leaderboard`).then((res) => setLeaderboard(res.leaderboard || [])).catch(() => {});
        if (getToken()) {
          api(`/matches/${MATCH_ID}/predictions/me`).then((res) => setMyPredictions(res.predictions || [])).catch(() => {});
        }
        refreshMatches();
      }
      connectedOnceRef.current = true;
    } else if (msg.type === 'chat' && msg.message) {
      setChat((old) => (old.some((item) => item.id === msg.message.id) ? old : [...old, msg.message].slice(-100)));
    } else if (msg.type === 'leaderboard') {
      api(`/matches/${MATCH_ID}/leaderboard`).then((res) => setLeaderboard(res.leaderboard || [])).catch(() => {});
      if (getToken()) {
        api(`/matches/${MATCH_ID}/predictions/me`).then((res) => setMyPredictions(res.predictions || [])).catch(() => {});
      }
    } else if (msg.type === 'result' && typeof msg.result === 'string') {
      const result = {
        match_no: msg.match_no,
        innings: msg.innings,
        winner: msg.winner || null,
        margin: msg.margin || null,
        result: msg.result
      };
      setMatches((old) => old.map((item) => (item.id === MATCH_ID ? { ...item, result } : item)));
      setAnnouncement(msg.result);
      refreshMatches();
    } else if (msg.type === 'summary') {
      setSummaries((old) => {
        const entry = { innings: msg.innings, team: msg.team, summary: msg.summary, highlights: msg.highlights || [] };
        if (old.some((item) => item.innings === msg.innings)) {
          return old.map((item) => (item.innings === msg.innings ? { ...item, ...entry } : item));
        }
        return [...old, entry];
      });
    }
  }, [refreshMatches, scheduleMatchRefresh]);

  // Live socket with reconnect + replay: every reconnect sends since=<last seq>.
  useEffect(() => {
    if (loadState !== 'ready') return undefined;
    let disposed = false;
    let socket = null;
    let retryTimer = null;
    let pollTimer = null;
    let polling = false;
    let pollBusy = false;
    let lastAuxPoll = 0;
    let attempt = 0;

    // Static/serverless hosts have no WebSocket. After two failed socket attempts, poll the API instead.
    const pollOnce = async () => {
      if (disposed || pollBusy) return;
      pollBusy = true;
      try {
        const res = await api(`/matches/${MATCH_ID}/balls?since=${lastSeqRef.current || 0}`);
        for (const ball of res.balls || []) handleMessage(ball);
        if (Date.now() - lastAuxPoll > 12000) {
          lastAuxPoll = Date.now();
          scheduleMatchRefresh();
          api(`/matches/${MATCH_ID}/chat`).then((r) => setChat(r.messages || [])).catch(() => {});
          api(`/matches/${MATCH_ID}/leaderboard`).then((r) => setLeaderboard(r.leaderboard || [])).catch(() => {});
          if (getToken()) {
            api(`/matches/${MATCH_ID}/predictions/me`).then((r) => setMyPredictions(r.predictions || [])).catch(() => {});
          }
        }
        setOffline(false);
      } catch { /* keep the last state and try again on the next tick */ }
      finally { pollBusy = false; }
    };

    const startPolling = () => {
      if (disposed || polling) return;
      polling = true;
      clearTimeout(retryTimer);
      setConn('polling');
      pollOnce();
      pollTimer = setInterval(pollOnce, 3000);
    };

    const scheduleRetry = () => {
      if (disposed || polling) return;
      if (attempt >= 2) {
        startPolling();
        return;
      }
      const delay = Math.min(5000, 400 * (2 ** attempt));
      attempt += 1;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, delay);
    };

    const connect = () => {
      if (disposed) return;
      setConn(attempt === 0 ? 'connecting' : 'reconnecting');
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${scheme}://${window.location.host}/ws?matchId=${MATCH_ID}&since=${lastSeqRef.current || 0}`;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleRetry();
        return;
      }
      socket.onopen = () => {
        if (disposed) return;
        setConn('live');
        setOffline(false);
      };
      socket.onmessage = (event) => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message?.type === 'ready') attempt = 0;
        handleMessage(message);
      };
      socket.onerror = () => { /* onclose follows and schedules the retry */ };
      socket.onclose = () => {
        if (disposed || polling) return;
        setConn('reconnecting');
        scheduleRetry();
      };
    };

    connect();
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      clearInterval(pollTimer);
      try { socket?.close(); } catch { /* ignore */ }
    };
  }, [loadState, handleMessage, scheduleMatchRefresh]);

  // Keep a local snapshot so the scorecard still opens when offline.
  useEffect(() => {
    if (loadState !== 'ready') return undefined;
    const timer = setTimeout(() => {
      saveSnapshot(MATCH_ID, {
        balls: balls.slice(-SNAPSHOT_BALL_LIMIT),
        chat,
        leaderboard,
        summaries
      });
    }, 600);
    return () => clearTimeout(timer);
  }, [balls, chat, leaderboard, summaries, loadState]);

  useEffect(() => {
    if (tab === 'chat' && chatListRef.current) chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
  }, [chat, tab]);

  async function submitAuth(event) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError('');
    try {
      const mode = authMode === 'signup' ? 'signup' : 'login';
      const body = mode === 'signup'
        ? { name: authForm.name, email: authForm.email, password: authForm.password }
        : { email: authForm.email, password: authForm.password };
      const data = await api(`/auth/${mode}`, { method: 'POST', body, token: null });
      saveSession(data);
      setUser(data.user);
      setAuthForm({ name: '', email: '', password: '' });
      setToast({ kind: 'ok', text: mode === 'signup' ? `Welcome to Krikbuzz, ${data.user.name}!` : `Welcome back, ${data.user.name}!` });
      if (currentPath() === '/login') navigate('/');
      try {
        const mine = await api(`/matches/${MATCH_ID}/predictions/me`);
        setMyPredictions(mine.predictions || []);
      } catch { /* ignore */ }
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthBusy(false);
    }
  }

  function logout() {
    clearSession();
    setUser(null);
    setMyPredictions([]);
    setToast({ kind: 'ok', text: 'You are logged out.' });
  }

  async function submitPrediction(event) {
    event.preventDefault();
    if (!user || predictBusy) return;
    setPredictBusy(true);
    setPredictError('');
    setPredictNotice('');
    try {
      await api(`/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        body: { innings: score.innings, over: nextOver, bucket: pick }
      });
      const mine = await api(`/matches/${MATCH_ID}/predictions/me`);
      setMyPredictions(mine.predictions || []);
      setPredictNotice(`Prediction saved for over ${nextOver + 1}. It locks when that over starts.`);
    } catch (error) {
      setPredictError(error.message);
    } finally {
      setPredictBusy(false);
    }
  }

  async function sendChat(event) {
    event.preventDefault();
    const text = chatText.trim();
    if (!text || chatBusy) return;
    setChatBusy(true);
    setChatError('');
    try {
      const res = await api(`/matches/${MATCH_ID}/chat`, { method: 'POST', body: { text } });
      setChat((old) => (old.some((item) => item.id === res.message.id) ? old : [...old, res.message].slice(-100)));
      setChatText('');
    } catch (error) {
      setChatError(error.message);
    } finally {
      setChatBusy(false);
    }
  }

  async function askQuestion(event, preset) {
    if (event) event.preventDefault();
    const text = String(preset ?? question).trim();
    if (!text || askBusy) return;
    setAskBusy(true);
    setAskError('');
    setAnswer('');
    setLastQuestion(text);
    try {
      const res = await api(`/matches/${MATCH_ID}/ask`, { method: 'POST', body: { question: text } });
      setAnswer(res.answer || '');
    } catch (error) {
      setAskError(error.message);
    } finally {
      setAskBusy(false);
    }
  }

  async function toggleAlerts() {
    if (typeof Notification === 'undefined') {
      setToast({ kind: 'error', text: 'This browser does not support notifications.' });
      return;
    }
    if (alertsOn) {
      setAlertsOn(false);
      try { localStorage.setItem('krikbuzz_alerts', '0'); } catch { /* ignore */ }
      return;
    }
    let permission = Notification.permission;
    if (permission === 'default') {
      try { permission = await Notification.requestPermission(); } catch { permission = 'denied'; }
    }
    if (permission === 'granted') {
      setAlertsOn(true);
      try { localStorage.setItem('krikbuzz_alerts', '1'); } catch { /* ignore */ }
      setToast({ kind: 'ok', text: 'Wicket alerts are on.' });
    } else {
      setToast({ kind: 'error', text: 'Notification permission was not granted.' });
    }
  }

  function retryFromSnapshot() {
    setOffline(false);
    loadAll();
  }

  if (path === '/login') {
    return (
      <div className="app-shell">
        <header className="topbar">
          <a className="brand" href="/" aria-label="Krikbuzz Live home" onClick={(event) => { event.preventDefault(); navigate('/'); }}>
            <span className="brand-mark" aria-hidden="true">K</span>
            <span>KRIKBUZZ <b>LIVE</b></span>
          </a>
          <div className="top-actions">
            <button type="button" className="ghost-btn" onClick={() => navigate('/')}>← Back to match centre</button>
          </div>
        </header>
        <main id="main">
          <LoginPage
            user={user}
            mode={authMode}
            setMode={(mode) => { setAuthMode(mode); setAuthError(''); }}
            form={authForm}
            setForm={setAuthForm}
            busy={authBusy}
            error={authError}
            onSubmit={submitAuth}
            onBack={() => navigate('/')}
            onLogout={logout}
          />
        </main>
        <footer>
          <span>© 2026 KRIKBUZZ LIVE</span>
          <span>BUILT FOR THE LOVE OF THE GAME</span>
        </footer>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to match centre</a>

      <header className="topbar">
        <a className="brand" href="/" aria-label="Krikbuzz Live home" onClick={(event) => { event.preventDefault(); navigate('/'); }}>
          <span className="brand-mark" aria-hidden="true">K</span>
          <span>KRIKBUZZ <b>LIVE</b></span>
        </a>
        <div className="top-actions">
          <span className="live-pill"><i aria-hidden="true" /> {liveIccMatch ? 'LIVE ICC' : 'LIVE DEMO'}</span>
          {user ? (
            <>
              <span className="user-name">{user.name} · {user.role}</span>
              <button type="button" className="ghost-btn" onClick={logout}>Log out</button>
            </>
          ) : (
            <button type="button" className="ghost-btn" onClick={() => navigate('/login')}>Sign in</button>
          )}
        </div>
      </header>

      <main id="main">
        <section className="hero" aria-labelledby="hero-title">
          <div>
            <p className="eyebrow">THE GAME, AS IT HAPPENS</p>
            <h1 id="hero-title">Every ball.<br /><em>Every moment.</em></h1>
            <p className="hero-copy">Live scores, grounded AI commentary, over predictions and the fans who make the game.</p>
          </div>
          <div className="hero-orb" aria-hidden="true">
            <div className="orb-inner">🏏</div>
            <span className="orb-tag">BALL BY BALL</span>
          </div>
        </section>

        {toast && (
          <div className={`notice ${toast.kind === 'error' ? 'notice-error' : 'notice-ok'}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} aria-label="Dismiss message">×</button>
          </div>
        )}

        {liveIccMatch ? (
          <>
            <IccLiveCentre match={liveIccMatch} onScorecard={openScorecard} />
            <IccWire feed={iccFeed} excludeId={liveIccMatch.id} onScorecard={openScorecard} />
          </>
        ) : null}

        {offline && (
          <div className="notice notice-warn" role="status">
            <span>You are offline. Showing the last saved scorecard.</span>
            <button type="button" className="text-btn" onClick={retryFromSnapshot}>Retry</button>
          </div>
        )}

        {!liveIccMatch && iccFeed.state === 'loading' && (
          <div className="loading" role="status">
            <span className="spinner" aria-hidden="true" />
            Checking for live ICC matches…
          </div>
        )}

        {loadState === 'loading' && !liveIccMatch && iccFeed.state !== 'loading' && (
          <div className="loading" role="status">
            <span className="spinner" aria-hidden="true" />
            Loading the demo match…
          </div>
        )}

        {loadState === 'error' && !liveIccMatch && iccFeed.state !== 'loading' && (
          <div className="error-card" role="alert">
            <h2>We could not load the match</h2>
            <p>{loadError}</p>
            <button type="button" className="primary-btn" onClick={loadAll}>Try again</button>
          </div>
        )}

        {loadState === 'ready' && (liveIccMatch || iccFeed.state !== 'loading') && (
          <>
            {!liveIccMatch && <IccWire feed={iccFeed} onScorecard={openScorecard} />}
            {liveIccMatch && (
              <div className="section-heading fan-zone-head">
                <div>
                  <p className="eyebrow">DEMO MATCH · FAN ZONE</p>
                  <h2>Predict, chat and ask</h2>
                </div>
                <span className="subtle">The live ICC score stays above. These fan features run on the demo match.</span>
              </div>
            )}
            <MatchCard match={match} score={score} battingTeam={battingTeam} bowlingTeam={bowlingTeam} conn={conn} online={!offline} chase={chase} resultText={resultText} />
            <Tabs active={tab} onChange={setTab} />

            <div className="content-grid">
              <section className="main-panel" id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={-1}>
                {tab === 'live' && (
                  <LivePanel recentBalls={recentBalls} totalBalls={balls.length} summary={latestSummary} chart={chartData} innings={score.innings} />
                )}
                {tab === 'predict' && (
                  <PredictPanel
                    user={user}
                    score={score}
                    nextOver={nextOver}
                    pick={pick}
                    setPick={setPick}
                    myPickForNextOver={myPickForNextOver}
                    myPredictions={myPredictions}
                    busy={predictBusy}
                    error={predictError}
                    notice={predictNotice}
                    onSubmit={submitPrediction}
                    onSignIn={() => navigate('/login')}
                  />
                )}
                {tab === 'chat' && (
                  <ChatPanel
                    user={user}
                    chat={chat}
                    listRef={chatListRef}
                    text={chatText}
                    setText={setChatText}
                    busy={chatBusy}
                    error={chatError}
                    onSubmit={sendChat}
                    onSignIn={() => navigate('/login')}
                  />
                )}
                {tab === 'ask' && (
                  <AskPanel
                    question={question}
                    setQuestion={setQuestion}
                    busy={askBusy}
                    error={askError}
                    answer={answer}
                    lastQuestion={lastQuestion}
                    onSubmit={askQuestion}
                  />
                )}
                {tab === 'leaderboard' && <LeaderboardPanel leaderboard={leaderboard} user={user} />}
                {tab === 'account' && (user ? (
                  <AccountPanel user={user} onLogout={logout} />
                ) : (
                  <>
                    <div className="section-heading">
                      <div>
                        <p className="eyebrow">YOUR KRICKBUZZ</p>
                        <h2>Join the fans</h2>
                      </div>
                    </div>
                    <AuthPrompt text="Sign in or create an account to predict overs, join the fan chat and track your points." onClick={() => navigate('/login')} />
                  </>
                ))}
              </section>

              <aside className="side-panel" aria-label="Match information">
                <div className="side-card">
                  <div className="side-title"><span>LIVE MATCH</span><span className="live-pill"><i aria-hidden="true" /> ON AIR</span></div>
                  <div className="side-score"><strong>{score.runs}/{score.wickets}</strong><span>{score.overs} overs</span></div>
                  <div className="stat-line"><span>Run rate</span><b>{score.runRate}</b></div>
                  <div className="stat-line"><span>Legal balls</span><b>{score.legalBalls}</b></div>
                  <div className="stat-line"><span>Batting</span><b>{battingTeam}</b></div>
                  {chase && !resultText && (
                    <>
                      <div className="stat-line"><span>Target</span><b>{chase.target}</b></div>
                      <div className="stat-line"><span>Need</span><b>{chase.runsNeeded} off {chase.ballsLeft}</b></div>
                      <div className="stat-line"><span>Req. rate</span><b>{chase.requiredRunRate ?? '—'}</b></div>
                    </>
                  )}
                  {resultText && <div className="stat-line"><span>Result</span><b>{resultText}</b></div>}
                  {!resultText && demoStats.projected !== null && (
                    <div className="stat-line"><span>Expected score</span><b>{demoStats.projected}</b></div>
                  )}
                  {!resultText && demoStats.win && (
                    <div className="win-line">
                      <div className="stat-line">
                        <span>Win estimate</span>
                        <b>{battingTeam} {demoStats.win.batting}% · {bowlingTeam} {demoStats.win.bowling}%</b>
                      </div>
                      <div className="win-bar" role="img" aria-label={`Win estimate: ${battingTeam} ${demoStats.win.batting} percent, ${bowlingTeam} ${demoStats.win.bowling} percent`}>
                        <i style={{ width: `${demoStats.win.batting}%` }} />
                      </div>
                    </div>
                  )}
                </div>

                <div className="side-card">
                  <div className="side-title"><span>WICKET ALERTS</span><span aria-hidden="true">🔔</span></div>
                  <p className="side-copy">Get a browser notification every time a wicket falls.</p>
                  <button type="button" className={alertsOn ? 'primary-btn wide' : 'ghost-btn wide'} aria-pressed={alertsOn} onClick={toggleAlerts}>
                    {alertsOn ? 'Alerts are on' : 'Turn on wicket alerts'}
                  </button>
                </div>

                <div className="side-card">
                  <div className="side-title"><span>HOW TO PLAY</span><span aria-hidden="true">✦</span></div>
                  <p className="side-copy">Pick a runs bucket before an over begins. Your prediction locks at the first ball of that over.</p>
                  <div className="points"><b>10 pts</b><span>Exact bucket</span></div>
                  <div className="points"><b>3 pts</b><span>Adjacent bucket</span></div>
                </div>

                <div className="side-card ai-side">
                  <span className="ai-tag">✦ OWN AI ENGINE</span>
                  <h3>Cricket, with context.</h3>
                  <p className="side-copy">Commentary and answers come from Krikbuzz's own small Python AI. It only uses recorded match data.</p>
                  <button type="button" className="text-btn" onClick={() => setTab('ask')}>Ask a question ↗</button>
                </div>
              </aside>
            </div>
          </>
        )}
      </main>

      <footer>
        <span>© 2026 KRIKBUZZ LIVE</span>
        <span>BUILT FOR THE LOVE OF THE GAME</span>
      </footer>

      <div className="sr-only" role="status" aria-live="polite">{announcement}</div>

      {scorecard && (
        <IccScorecardModal
          scorecard={scorecard}
          onClose={closeScorecard}
          onRetry={() => loadScorecard(scorecard.matchId, { title: scorecard.title })}
        />
      )}
    </div>
  );
}

function MatchCard({ match, score, battingTeam, bowlingTeam, conn, online, chase, resultText }) {
  const isLive = (conn === 'live' || conn === 'polling') && online;
  const statusText = online
    ? isLive ? 'LIVE' : conn === 'connecting' ? 'CONNECTING…' : 'RECONNECTING…'
    : 'OFFLINE';
  return (
    <section className="match-card" aria-label="Live scoreboard">
      <div className="match-meta">
        <span className={`live-dot ${isLive ? '' : 'idle'}`} aria-hidden="true" />
        <span>INTERNATIONAL · DEMO MATCH</span>
        <span className="meta-right"><span className={`conn-chip ${isLive ? 'on' : ''}`}>{statusText}</span> · {inningsLabel(score.innings)}</span>
      </div>
      <div className="teams">
        <div className="team">
          <div className="flag">{battingTeam.slice(0, 3).toUpperCase()}</div>
          <div><strong>{battingTeam.toUpperCase()}</strong><small>Batting</small></div>
        </div>
        <div className="score-main" aria-label={`${battingTeam} ${score.runs} for ${score.wickets} after ${score.overs} overs`}>
          <strong>{score.runs}<small>/{score.wickets}</small></strong>
          <span>{score.overs} overs <b>·</b> CRR {score.runRate}</span>
        </div>
        <div className="team team-right">
          <div><strong>{bowlingTeam.toUpperCase()}</strong><small>Bowling</small></div>
          <div className="flag">{bowlingTeam.slice(0, 3).toUpperCase()}</div>
        </div>
      </div>
      {resultText ? (
        <div className="result-banner" role="status"><b>RESULT</b><span>{resultText}</span></div>
      ) : chase ? (
        <div className="chase-strip" role="status">
          <span><b>{chase.chasingTeam}</b> need <b>{chase.runsNeeded}</b> runs from <b>{chase.ballsLeft}</b> balls</span>
          <span className="chase-sub">Target {chase.target} · RRR {chase.requiredRunRate ?? '—'}</span>
        </div>
      ) : null}
      <div className="match-bottom">
        <span>{match.title}</span>
        <span>Live demo · one ball every 2.5 seconds</span>
      </div>
    </section>
  );
}

function Tabs({ active, onChange }) {
  const refs = useRef({});
  function onKeyDown(event, index) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = TABS.length - 1;
    const [nextId] = TABS[nextIndex];
    onChange(nextId);
    refs.current[nextId]?.focus();
  }
  return (
    <nav className="tabs" role="tablist" aria-label="Match sections">
      {TABS.map(([id, label], index) => (
        <button
          key={id}
          id={`tab-${id}`}
          ref={(element) => { refs.current[id] = element; }}
          type="button"
          role="tab"
          aria-selected={active === id}
          aria-controls={`panel-${id}`}
          tabIndex={active === id ? 0 : -1}
          className={active === id ? 'active' : ''}
          onClick={() => onChange(id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

function LivePanel({ recentBalls, totalBalls, summary, chart, innings }) {
  return (
    <>
      {summary && (
        <section className="summary-card" aria-labelledby="summary-title">
          <div className="summary-head">
            <span className="ai-tag">✦ AI INNINGS SUMMARY</span>
            <span className="subtle">{summary.team} · {inningsLabel(summary.innings)}</span>
          </div>
          <h3 id="summary-title">{summary.summary}</h3>
          <ul className="highlights">
            {(summary.highlights || []).map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        </section>
      )}

      <MatchCharts chart={chart} innings={innings} />

      <div className="section-heading">
        <div>
          <p className="eyebrow">THE ACTION</p>
          <h2>Ball-by-ball</h2>
        </div>
        <span className="subtle">{totalBalls} {totalBalls === 1 ? 'delivery' : 'deliveries'} recorded</span>
      </div>

      {recentBalls.length ? (
        <div className="feed">
          {recentBalls.slice(0, 80).map((ball) => {
            const boundary = !ball.extra_type && (Number(ball.runs) === 4 || Number(ball.runs) === 6);
            return (
              <article className="ball-row" key={`${ball.innings}-${ball.seq}`}>
                <div className={`ball-badge ${ball.is_wicket ? 'wicket' : boundary ? 'boundary' : ''}`} aria-hidden="true">{ballBadge(ball)}</div>
                <div className="ball-detail">
                  <strong>{ball.over_no}.{ball.ball_no} <span>· {ball.batter}</span></strong>
                  <p>
                    {ball.is_wicket && <span className="sr-only">Wicket. </span>}
                    {ball.commentary ? ball.commentary : <span className="pending">Commentary is on the way…</span>}
                  </p>
                  <small className="ball-sub">{ball.bowler}{ball.is_wicket ? ` · ${ball.wicket_type || 'out'}` : ''}</small>
                </div>
                <small className="seq">#{ball.seq}</small>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="empty">Waiting for the first delivery…</div>
      )}
    </>
  );
}

function MatchCharts({ chart, innings }) {
  const heading = (
    <div className="section-heading">
      <div>
        <p className="eyebrow">MOMENTUM</p>
        <h2>Match charts</h2>
      </div>
      <span className="subtle">{inningsLabel(innings)}</span>
    </div>
  );
  if (!chart || !chart.hasData) {
    return (
      <>
        {heading}
        <div className="empty small chart-empty">Charts appear after the first delivery of this innings.</div>
      </>
    );
  }
  const { overs, worm, maxRuns, maxTotal } = chart;
  const barW = 360; const barH = 138; const left = 12; const right = 12; const top = 22; const base = 114;
  const plotW = barW - left - right; const plotH = base - top;
  const slotW = plotW / Math.max(1, overs.length);
  const rectW = Math.max(8, Math.min(28, slotW * 0.55));
  const wormW = 360; const wormH = 126; const wLeft = 30; const wRight = 12; const wTop = 12; const wBase = 102;
  const wPlotW = wormW - wLeft - wRight; const wPlotH = wBase - wTop;
  const maxOver = Math.max(1, ...overs.map((slot) => slot.over + 1));
  const wormPoints = [
    { x: wLeft, y: wBase },
    ...worm.map((point) => ({
      x: wLeft + (point.over / maxOver) * wPlotW,
      y: wBase - (point.runs / maxTotal) * wPlotH
    }))
  ];
  const polyline = wormPoints.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  return (
    <>
      {heading}
      <div className="charts-grid">
        <figure className="chart-card">
          <figcaption><b>Runs per over</b><span className="subtle">max {maxRuns}</span></figcaption>
          <svg viewBox={`0 0 ${barW} ${barH}`} role="img" aria-label={`Runs per over, ${inningsLabel(innings)}`}>
            <title>Runs per over</title>
            <line x1={left} y1={base} x2={barW - right} y2={base} stroke="var(--line-strong)" strokeWidth="1" />
            {overs.map((slot, index) => {
              const x = left + index * slotW + (slotW - rectW) / 2;
              const h = slot.runs ? Math.max(3, (slot.runs / maxRuns) * plotH) : 0;
              const y = base - h;
              return (
                <g key={slot.over}>
                  {h > 0 && <rect x={x} y={y} width={rectW} height={h} rx="3" fill={slot.wickets ? '#ef6a7a' : 'var(--chart-bar)'} opacity="0.9" />}
                  {slot.wickets > 0 && <circle cx={x + rectW / 2} cy={Math.max(top - 8, y - 8)} r="3" fill="var(--danger)" />}
                  {slot.runs > 0 && <text x={x + rectW / 2} y={Math.max(12, y - 5)} textAnchor="middle" className="chart-value">{slot.runs}</text>}
                  <text x={left + index * slotW + slotW / 2} y={base + 16} textAnchor="middle" className="chart-label">{slot.over + 1}</text>
                </g>
              );
            })}
          </svg>
        </figure>
        <figure className="chart-card">
          <figcaption><b>Cumulative runs</b><span className="subtle">max {maxTotal}</span></figcaption>
          <svg viewBox={`0 0 ${wormW} ${wormH}`} role="img" aria-label={`Cumulative runs by over, ${inningsLabel(innings)}`}>
            <title>Cumulative runs by over</title>
            <line x1={wLeft} y1={wBase} x2={wormW - wRight} y2={wBase} stroke="var(--line-strong)" strokeWidth="1" />
            <line x1={wLeft} y1={wTop} x2={wLeft} y2={wBase} stroke="var(--line-strong)" strokeWidth="1" />
            <text x={wLeft - 5} y={wBase + 4} textAnchor="end" className="chart-label">0</text>
            <text x={wLeft - 5} y={wTop + 4} textAnchor="end" className="chart-label">{maxTotal}</text>
            <polyline points={polyline} fill="none" stroke="var(--sky)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
            {wormPoints.slice(1).map((point, index) => (
              <circle key={index} cx={point.x} cy={point.y} r="2.6" fill="var(--panel)" stroke="var(--sky)" strokeWidth="1.5" />
            ))}
            <text x={wLeft} y={wormH - 6} textAnchor="start" className="chart-label">Ov 1</text>
            <text x={wormW - wRight} y={wormH - 6} textAnchor="end" className="chart-label">Ov {maxOver}</text>
          </svg>
        </figure>
      </div>
    </>
  );
}

function PredictPanel({ user, score, nextOver, pick, setPick, myPickForNextOver, myPredictions, busy, error, notice, onSubmit, onSignIn }) {
  const myPicks = myPredictions.filter((item) => item.innings === score.innings).slice().reverse().slice(0, 8);
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">CALL THE OVER</p>
          <h2>Make your prediction</h2>
        </div>
      </div>
      <p className="muted">Predict the total runs in the next over. You earn 10 points for the exact bucket, or 3 points for an adjacent bucket.</p>

      {!user ? (
        <AuthPrompt text="Sign in to predict overs and climb the leaderboard." onClick={onSignIn} />
      ) : (
        <>
          <form className="prediction-box" onSubmit={onSubmit}>
            <label>Next over to predict <b>Over {nextOver + 1}</b> <span className="subtle">({inningsLabel(score.innings)})</span></label>
            {myPickForNextOver ? (
              <div className="pick-saved" role="status">
                Your prediction for over {nextOver + 1} is <b>{myPickForNextOver.bucket}</b>. It locks when that over starts.
              </div>
            ) : (
              <>
                <div className="bucket-options" role="group" aria-label="Runs bucket">
                  {BUCKETS.map(([value, title, description]) => (
                    <button
                      type="button"
                      key={value}
                      className={pick === value ? 'chosen' : ''}
                      aria-pressed={pick === value}
                      onClick={() => setPick(value)}
                    >
                      {value}
                      <small>{title} · {description}</small>
                    </button>
                  ))}
                </div>
                <button className="primary-btn" type="submit" disabled={busy}>{busy ? 'Saving…' : `Predict ${pick} runs`}</button>
              </>
            )}
            {error && <p className="form-error" role="alert">{error}</p>}
            {notice && <p className="form-ok" role="status">{notice}</p>}
          </form>

          <div className="picks-list">
            <h3>Your picks this innings</h3>
            {myPicks.length ? myPicks.map((item) => (
              <div className="pick-row" key={item.id}>
                <span>Over {item.over_no + 1}</span>
                <b>{item.bucket}</b>
                <span className={item.scored ? 'pts scored' : 'pts'}>{item.scored ? `${item.points} pts` : 'Pending'}</span>
              </div>
            )) : <div className="empty small">No picks yet. Choose a bucket above.</div>}
          </div>
        </>
      )}
    </>
  );
}

function ChatPanel({ user, chat, listRef, text, setText, busy, error, onSubmit, onSignIn }) {
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">THE FAN STAND</p>
          <h2>Fan chat</h2>
        </div>
        <span className="subtle">5 messages / 10 sec · AI moderated</span>
      </div>

      <div className="chat-list" ref={listRef} aria-label="Chat messages" tabIndex={0}>
        {chat.length ? chat.map((item) => (
          <div className="chat-message" key={item.id}>
            <span className="avatar" aria-hidden="true">{(item.user_name || '?')[0].toUpperCase()}</span>
            <div><strong>{item.user_name}</strong><p>{item.text}</p></div>
          </div>
        )) : <div className="empty">No messages yet. Be the first to join the conversation.</div>}
      </div>

      {user ? (
        <form className="chat-form" onSubmit={onSubmit}>
          <label className="sr-only" htmlFor="chat-input">Chat message</label>
          <input
            id="chat-input"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Say something about the match…"
            maxLength={400}
            autoComplete="off"
          />
          <button className="primary-btn" type="submit" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
          <span className="char-count" aria-hidden="true">{text.length}/400</span>
        </form>
      ) : (
        <AuthPrompt text="Sign in to join the fan chat." onClick={onSignIn} />
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}

function AskPanel({ question, setQuestion, busy, error, answer, lastQuestion, onSubmit }) {
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">MATCH INTELLIGENCE</p>
          <h2>Ask the match</h2>
        </div>
        <span className="ai-tag">✦ OWN AI</span>
      </div>
      <p className="muted">Ask about the score, top scorer, wickets, sixes or the last ball. Answers use stored match data only. The AI refuses what the data cannot answer.</p>

      <div className="chips" role="group" aria-label="Suggested questions">
        {SUGGESTED_QUESTIONS.map((item) => (
          <button type="button" key={item} className="chip" onClick={() => { setQuestion(item); onSubmit(null, item); }} disabled={busy}>{item}</button>
        ))}
      </div>

      <form className="ask-form" onSubmit={(event) => onSubmit(event)}>
        <label className="sr-only" htmlFor="ask-input">Your question about the match</label>
        <input
          id="ask-input"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Who is the top scorer?"
          maxLength={500}
          autoComplete="off"
        />
        <button className="primary-btn" type="submit" disabled={busy || !question.trim()}>{busy ? 'Thinking…' : 'Ask'}</button>
      </form>

      {error && <p className="form-error" role="alert">{error}</p>}

      <div aria-live="polite">
        {busy && <div className="answer-card pending-answer"><span>✦ MATCH ANSWER</span><p>Checking the recorded match data…</p></div>}
        {!busy && answer && (
          <div className="answer-card">
            <span>✦ MATCH ANSWER{lastQuestion ? ` · ${lastQuestion}` : ''}</span>
            <p>{answer}</p>
          </div>
        )}
      </div>
    </>
  );
}

function LeaderboardPanel({ leaderboard, user }) {
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">FAN LEAGUE</p>
          <h2>Leaderboard</h2>
        </div>
        <span className="subtle">Live scoring</span>
      </div>
      {leaderboard.length ? (
        <div className="leader-list">
          {leaderboard.map((player, index) => (
            <div className={`leader-row ${user && player.id === user.id ? 'me' : ''}`} key={player.id}>
              <span className="rank">{String(index + 1).padStart(2, '0')}</span>
              <span className="avatar" aria-hidden="true">{(player.name || '?')[0].toUpperCase()}</span>
              <strong>{player.name}{user && player.id === user.id ? ' (you)' : ''}</strong>
              <small>{player.predictions} {player.predictions === 1 ? 'pick' : 'picks'}</small>
              <b>{player.points} pts</b>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty">No predictions scored yet. Make a pick and be the first on the board.</div>
      )}
    </>
  );
}

function IccLiveCentre({ match, onScorecard }) {
  const teamA = match.team_a || {};
  const teamB = match.team_b || {};
  const innings = Array.isArray(match.innings) ? match.innings : [];
  const officials = Array.isArray(match.officials) ? match.officials : [];
  const leaders = Array.isArray(match.leaders) ? match.leaders : [];
  const analysis = match.analysis || null;
  const start = match.start_time
    ? new Date(match.start_time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : '';
  return (
    <section className="icc-live" aria-labelledby="icc-live-title">
      <div className="match-meta">
        <span className="live-dot" aria-hidden="true" />
        <span>ICC LIVE MATCH · {String(match.format || 'CRICKET').toUpperCase()}</span>
        <span className="meta-right"><span className="conn-chip on">LIVE</span> · {match.series || 'International cricket'}</span>
      </div>
      <h2 id="icc-live-title" className="icc-live-title">{match.title}</h2>
      <div className="icc-live-scoreboard">
        <div className="icc-live-team">
          <strong>{teamA.name || 'Team A'}</strong>
          <span>{teamA.score || '—'}</span>
        </div>
        <div className="icc-live-vs" aria-hidden="true">vs</div>
        <div className="icc-live-team right">
          <strong>{teamB.name || 'Team B'}</strong>
          <span>{teamB.score || '—'}</span>
        </div>
      </div>
      <div className="icc-live-status" role="status">{match.status_text || match.note || 'Match in progress'}</div>
      {match.note && match.note !== match.status_text && <p className="icc-live-note">{match.note}</p>}
      <LiveAnalysis analysis={analysis} />
      <dl className="icc-facts">
        {match.series && <div><dt>Series</dt><dd>{match.series}</dd></div>}
        {match.format && <div><dt>Format</dt><dd>{match.format}</dd></div>}
        {match.venue && <div><dt>Venue</dt><dd>{match.venue}</dd></div>}
        {start && <div><dt>Start</dt><dd>{start}</dd></div>}
      </dl>
      {innings.length > 0 && (
        <div className="icc-live-block">
          <h3>Innings</h3>
          <div className="icc-innings-list">
            {innings.map((inn, index) => (
              <div className="icc-innings-row" key={index}>
                <span>{inn.team}</span>
                <b>{inn.score || `${inn.runs}/${inn.wickets}`}</b>
                <small>{inn.overs ? `${inn.overs} overs` : ''}{inn.is_batting ? ' · batting' : ''}</small>
              </div>
            ))}
          </div>
        </div>
      )}
      {leaders.length > 0 && (
        <div className="icc-live-block">
          <h3>Top performers</h3>
          <div className="icc-leader-grid">
            {leaders.map((item, index) => (
              <div key={index}>
                <span>{item.team ? `${item.team} · ` : ''}{item.label}</span>
                <b>{item.player}</b>
                <small>{item.value}</small>
              </div>
            ))}
          </div>
        </div>
      )}
      {officials.length > 0 && (
        <p className="icc-officials">Officials: {officials.map((official) => `${official.name} (${official.role})`).join(', ')}</p>
      )}
      <div className="icc-live-foot">
        <button type="button" className="scorecard-btn" onClick={() => onScorecard(match)}>View scorecard</button>
      </div>
    </section>
  );
}

function LiveAnalysis({ analysis }) {
  if (!analysis) return null;
  const win = analysis.win;
  const bowlers = [
    analysis.current_bowler ? { ...analysis.current_bowler, label: 'Current bowler' } : null,
    analysis.other_bowler ? { ...analysis.other_bowler, label: 'Other bowler' } : null,
  ].filter(Boolean);
  const batters = [
    analysis.current_batter ? { ...analysis.current_batter, label: 'On strike' } : null,
    analysis.other_batter ? { ...analysis.other_batter, label: 'At the other end' } : null,
  ].filter(Boolean);
  const showChase = analysis.runs_needed !== null && analysis.runs_needed !== undefined;
  const deliveries = Array.isArray(analysis.deliveries) ? analysis.deliveries : [];
  return (
    <div className="live-analysis">
      <div className="analysis-grid">
        <div className="stat-tile">
          <span>Current run rate</span>
          <b>{analysis.run_rate ?? '—'}</b>
        </div>
        <div className="stat-tile">
          <span>Required run rate</span>
          <b>{analysis.required_run_rate ?? '—'}</b>
          {analysis.required_run_rate === null || analysis.required_run_rate === undefined ? <small>Shown when a team chases</small> : null}
        </div>
        <div className="stat-tile">
          <span>Expected score</span>
          <b>{analysis.projected_score ?? '—'}</b>
          {analysis.projected_score === null || analysis.projected_score === undefined
            ? <small>Needs an overs limit</small>
            : <small>at current run rate</small>}
        </div>
        <div className="stat-tile win-tile">
          <span>Win estimate</span>
          {win ? (
            <>
              <b>{analysis.batting_team} {win.batting}% · {analysis.bowling_team} {win.bowling}%</b>
              <div className="win-bar" role="img" aria-label={`Win estimate: ${analysis.batting_team} ${win.batting} percent, ${analysis.bowling_team} ${win.bowling} percent`}>
                <i style={{ width: `${win.batting}%` }} />
              </div>
            </>
          ) : (
            <>
              <b>—</b>
              <small>Not available for this match state</small>
            </>
          )}
        </div>
      </div>
      {showChase && (
        <p className="analysis-line">
          <b>{analysis.batting_team}</b> need <b>{analysis.runs_needed}</b> runs
          {analysis.balls_left !== null && analysis.balls_left !== undefined ? <> from <b>{analysis.balls_left}</b> balls</> : null}
          {' '}to reach <b>{analysis.target}</b>.
        </p>
      )}
      {bowlers.length > 0 && (
        <div className="icc-live-block">
          <h3>Bowlers</h3>
          <div className="bowler-grid">
            {bowlers.map((bowler, index) => (
              <div className="bowler-card" key={`${bowler.name}-${index}`}>
                <span>{bowler.label}</span>
                <b>{bowler.name}</b>
                {bowler.style && <small>{bowler.style}</small>}
                <p>{bowler.wickets}/{bowler.runs} in {bowler.overs} overs{bowler.economy !== null && bowler.economy !== undefined ? ` · economy ${bowler.economy}` : ''}</p>
              </div>
            ))}
          </div>
        </div>
      )}
      {batters.length > 0 && (
        <div className="icc-live-block">
          <h3>Batters</h3>
          <div className="bowler-grid">
            {batters.map((batter, index) => (
              <div className="bowler-card" key={`${batter.name}-${index}`}>
                <span>{batter.label}</span>
                <b>{batter.name}</b>
                <p>{batter.runs} runs off {batter.balls} balls · {batter.fours} fours, {batter.sixes} sixes</p>
              </div>
            ))}
          </div>
        </div>
      )}
      {deliveries.length > 0 && (
        <div className="icc-live-block">
          <h3>Ball-by-ball</h3>
          <div className="feed icc-timeline">
            {deliveries.map((ball, index) => (
              <article className="ball-row" key={`${ball.over}-${index}`}>
                <div className={`ball-badge ${ball.wicket ? 'wicket' : ball.boundary ? 'boundary' : ''}`} aria-hidden="true">{ball.badge}</div>
                <div className="ball-detail">
                  <strong>
                    {ball.over || '—'}
                    {ball.bowler || ball.batter ? <span> · {ball.bowler}{ball.batter ? ` to ${ball.batter}` : ''}</span> : null}
                  </strong>
                  <p>
                    {ball.wicket && <span className="sr-only">Wicket. </span>}
                    {ball.text || ball.short_text || 'No commentary yet.'}
                  </p>
                  {(ball.short_text || ball.score) && (
                    <small className="ball-sub">{[ball.short_text, ball.score].filter(Boolean).join(' · ')}</small>
                  )}
                </div>
              </article>
            ))}
          </div>
          <p className="analysis-note">Latest deliveries from the live match feed, newest first.</p>
        </div>
      )}
      <LiveCharts analysis={analysis} />
      <p className="analysis-note">Run rates, expected score and win estimate use the recorded score only. They are a guide, not a prediction.</p>
    </div>
  );
}

function LiveCharts({ analysis }) {
  const overs = Array.isArray(analysis.recent_overs) ? analysis.recent_overs : [];
  const hasProjected = analysis.projected_score !== null && analysis.projected_score !== undefined;
  if (!overs.length && !hasProjected) return null;
  const bars = [
    { label: 'Current', value: analysis.runs, kind: 'current' },
    hasProjected ? { label: 'Expected', value: analysis.projected_score, kind: 'expected' } : null,
    analysis.target ? { label: 'Target', value: analysis.target, kind: 'target' } : null,
  ].filter(Boolean);
  const maxBar = Math.max(1, ...bars.map((item) => Number(item.value) || 0));
  const barW = 360; const barH = 138; const left = 12; const right = 12; const top = 22; const base = 114;
  const plotW = barW - left - right; const plotH = base - top;
  const slotW = plotW / Math.max(1, overs.length);
  const rectW = Math.max(8, Math.min(28, slotW * 0.55));
  const maxRuns = Math.max(1, ...overs.map((slot) => slot.runs));
  return (
    <div className="live-charts">
      <div className="section-heading">
        <div>
          <p className="eyebrow">MOMENTUM</p>
          <h3>Match charts</h3>
        </div>
      </div>
      <div className="charts-grid">
        {overs.length > 0 && (
          <figure className="chart-card">
            <figcaption><b>Runs per over</b><span className="subtle">recent overs</span></figcaption>
            <svg viewBox={`0 0 ${barW} ${barH}`} role="img" aria-label={`Runs per over for the recent overs of ${analysis.batting_team}`}>
              <title>Runs per over</title>
              <line x1={left} y1={base} x2={barW - right} y2={base} stroke="var(--line-strong)" strokeWidth="1" />
              {overs.map((slot, index) => {
                const x = left + index * slotW + (slotW - rectW) / 2;
                const h = slot.runs ? Math.max(3, (slot.runs / maxRuns) * plotH) : 0;
                const y = base - h;
                return (
                  <g key={slot.over}>
                    {h > 0 && <rect x={x} y={y} width={rectW} height={h} rx="3" fill={slot.wickets ? '#ef6a7a' : 'var(--chart-bar)'} opacity="0.9" />}
                    {slot.wickets > 0 && <circle cx={x + rectW / 2} cy={Math.max(top - 8, y - 8)} r="3" fill="var(--danger)" />}
                    {slot.runs > 0 && <text x={x + rectW / 2} y={Math.max(12, y - 5)} textAnchor="middle" className="chart-value">{slot.runs}</text>}
                    <text x={left + index * slotW + slotW / 2} y={base + 16} textAnchor="middle" className="chart-label">{slot.over + 1}</text>
                  </g>
                );
              })}
            </svg>
          </figure>
        )}
        {bars.length > 1 && (
          <figure className="chart-card">
            <figcaption><b>Score projection</b><span className="subtle">at current run rate</span></figcaption>
            <div className="projection-bars">
              {bars.map((item) => (
                <div className="projection-row" key={item.kind}>
                  <span>{item.label}</span>
                  <div className="projection-track">
                    <i className={`projection-fill ${item.kind}`} style={{ width: `${Math.round(((Number(item.value) || 0) / maxBar) * 100)}%` }} />
                  </div>
                  <b>{item.value}</b>
                </div>
              ))}
            </div>
          </figure>
        )}
      </div>
    </div>
  );
}

function IccWire({ feed, excludeId, onScorecard }) {
  const matches = (feed.matches || []).filter((item) => item.id !== excludeId);
  const statusLabel = (status) => (status === 'live' ? 'LIVE' : status === 'upcoming' ? 'UPCOMING' : 'RESULT');
  return (
    <section className="icc-wire" aria-labelledby="icc-wire-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">LIVE FROM THE ICC WIRE</p>
          <h2 id="icc-wire-title">Real cricket, live scores</h2>
        </div>
        <span className="subtle">
          {feed.state === 'ready' && feed.updatedAt
            ? `Updated ${new Date(feed.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : feed.state === 'loading' ? 'Loading…' : ''}
        </span>
      </div>
      {feed.state === 'error' ? (
        <div className="empty small">Live cricket feed is unavailable right now. The demo match below still works.</div>
      ) : matches.length === 0 ? (
        <div className="empty small">{feed.state === 'loading' ? 'Fetching live matches…' : excludeId ? 'No other matches on the wire right now.' : 'No live or upcoming matches right now.'}</div>
      ) : (
        <div className="icc-grid">
          {matches.map((item) => (
            <article className="icc-card" key={item.id}>
              <div className="icc-card-top">
                <span className={`status-chip ${item.status}`}>{statusLabel(item.status)}</span>
                <span className="icc-series">{item.series || item.format}</span>
              </div>
              <div className="icc-teams">
                <div><strong>{item.team_a?.name || 'Team A'}</strong><span>{item.team_a?.score || '—'}</span></div>
                <div><strong>{item.team_b?.name || 'Team B'}</strong><span>{item.team_b?.score || '—'}</span></div>
              </div>
              <p className="icc-status">{item.status_text || item.note || (item.status === 'upcoming' ? 'Scheduled' : '')}</p>
              <div className="icc-card-foot">
                <span>{item.venue || item.format || ''}</span>
                <button type="button" className="scorecard-btn small" onClick={() => onScorecard(item)}>View scorecard</button>
              </div>
            </article>
          ))}
        </div>
      )}
      <p className="icc-source">
        {feed.source ? `Data: ${feed.source}. ` : ''}
        Every scorecard opens inside Krikbuzz Live.
      </p>
    </section>
  );
}

function ScorecardInnings({ innings }) {
  const batting = Array.isArray(innings.batting) ? innings.batting : [];
  const bowling = Array.isArray(innings.bowling) ? innings.bowling : [];
  const extras = innings.extras || {};
  const didNotBat = Array.isArray(innings.did_not_bat) ? innings.did_not_bat : [];
  const oversLabel = innings.overs ? `${innings.overs} overs` : '';
  const hasExtras = ['total', 'byes', 'legbyes', 'wides', 'noballs'].some((key) => Number(extras[key]) > 0);
  const scoreLabel = innings.score || `${innings.runs}/${innings.wickets}`;
  return (
    <section className="scorecard-innings">
      <div className="scorecard-innings-head">
        <h3>
          {innings.team || 'Innings'} <b>{scoreLabel}</b>
          {oversLabel && <small>({oversLabel}{innings.run_rate ? ` · RR ${innings.run_rate}` : ''})</small>}
        </h3>
        {innings.note && <span className="scorecard-note">{innings.note}</span>}
      </div>

      {batting.length > 0 ? (
        <>
          <div className="table-scroll">
            <table className="score-table" aria-label={`${innings.team || 'Innings'} batting`}>
              <thead>
                <tr>
                  <th scope="col">Batter</th>
                  <th scope="col" className="num">R</th>
                  <th scope="col" className="num">B</th>
                  <th scope="col" className="num">4s</th>
                  <th scope="col" className="num">6s</th>
                  <th scope="col" className="num">SR</th>
                </tr>
              </thead>
              <tbody>
                {batting.map((row, index) => (
                  <tr key={`${row.name}-${index}`}>
                    <th scope="row">{row.name}<small>{row.dismissal || '—'}</small></th>
                    <td className="num"><b>{row.runs}</b></td>
                    <td className="num">{row.balls}</td>
                    <td className="num">{row.fours}</td>
                    <td className="num">{row.sixes}</td>
                    <td className="num">{row.strike_rate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasExtras && (
            <p className="scorecard-extras">
              <b>Extras</b> {extras.total} (b {extras.byes || 0}, lb {extras.legbyes || 0}, w {extras.wides || 0}, nb {extras.noballs || 0})
            </p>
          )}
          <div className="scorecard-total">
            <span>Total</span>
            <b>{scoreLabel}</b>
            {oversLabel && <small>{oversLabel}</small>}
          </div>
          {didNotBat.length > 0 && (
            <p className="scorecard-dnb"><b>Did not bat:</b> {didNotBat.join(', ')}</p>
          )}
        </>
      ) : (
        <p className="muted">The batting card is not available for this innings yet.</p>
      )}

      {bowling.length > 0 && (
        <>
          <h4 className="scorecard-subhead">Bowling{innings.bowling_team ? ` · ${innings.bowling_team}` : ''}</h4>
          <div className="table-scroll">
            <table className="score-table" aria-label={`${innings.bowling_team || 'Bowling'} bowling`}>
              <thead>
                <tr>
                  <th scope="col">Bowler</th>
                  <th scope="col" className="num">O</th>
                  <th scope="col" className="num">M</th>
                  <th scope="col" className="num">R</th>
                  <th scope="col" className="num">W</th>
                  <th scope="col" className="num">Econ</th>
                </tr>
              </thead>
              <tbody>
                {bowling.map((row, index) => (
                  <tr key={`${row.name}-${index}`}>
                    <th scope="row">{row.name}</th>
                    <td className="num">{row.overs}</td>
                    <td className="num">{row.maidens}</td>
                    <td className="num">{row.runs}</td>
                    <td className="num"><b>{row.wickets}</b></td>
                    <td className="num">{row.economy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function IccScorecardModal({ scorecard, onClose, onRetry }) {
  const closeRef = useRef(null);
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const previous = document.activeElement;
    try { closeRef.current?.focus(); } catch { /* ignore */ }
    return () => {
      document.removeEventListener('keydown', onKey);
      try { previous?.focus?.(); } catch { /* ignore */ }
    };
  }, [onClose]);

  const data = scorecard.data;
  const match = data?.match;
  const innings = Array.isArray(data?.innings) ? data.innings : [];

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="scorecard-modal" role="dialog" aria-modal="true" aria-labelledby="scorecard-title">
        <div className="scorecard-head">
          <div>
            <p className="eyebrow">KRICKBUZZ SCORECARD</p>
            <h2 id="scorecard-title">{match?.title || scorecard.title || 'Match scorecard'}</h2>
            {(match?.series || match?.format || match?.venue) && (
              <p className="scorecard-sub">{[match?.series, match?.format, match?.venue].filter(Boolean).join(' · ')}</p>
            )}
          </div>
          <button ref={closeRef} type="button" className="modal-close" onClick={onClose} aria-label="Close scorecard">×</button>
        </div>

        {scorecard.state === 'loading' && (
          <div className="loading" role="status">
            <span className="spinner" aria-hidden="true" />
            Loading the scorecard…
          </div>
        )}

        {scorecard.state === 'error' && (
          <div className="error-card" role="alert">
            <h3>Scorecard is not available</h3>
            <p>{scorecard.error}</p>
            <button type="button" className="primary-btn" onClick={onRetry}>Try again</button>
          </div>
        )}

        {scorecard.state === 'ready' && match && (
          <>
            {(match.status_text || match.note) && (
              <div className="icc-live-status">{match.status_text || match.note}</div>
            )}
            {innings.length > 0 ? (
              innings.map((inn) => <ScorecardInnings key={inn.number} innings={inn} />)
            ) : (
              <div className="empty small">The scorecard is not available for this match yet. It appears when play starts.</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function LoginPage({ user, mode, setMode, form, setForm, busy, error, onSubmit, onBack, onLogout }) {
  if (user) {
    return (
      <section className="login-page single" aria-labelledby="login-title">
        <div className="login-card signed-in">
          <div className="avatar large" aria-hidden="true">{user.name[0]?.toUpperCase()}</div>
          <h1 id="login-title">You are signed in</h1>
          <p className="login-sub">{user.name} · {user.email}</p>
          <span className="role-chip">{user.role}</span>
          <div className="login-actions">
            <button type="button" className="primary-btn wide" onClick={onBack}>Go to the match centre</button>
            <button type="button" className="ghost-btn wide" onClick={onLogout}>Log out</button>
          </div>
        </div>
      </section>
    );
  }
  return (
    <section className="login-page" aria-labelledby="login-title">
      <div className="login-intro">
        <p className="eyebrow">WELCOME TO KRICKBUZZ LIVE</p>
        <h1 id="login-title">Sign in.<br /><em>Join the game.</em></h1>
        <p className="login-copy">One account for live predictions, the fan stand and your place on the leaderboard.</p>
        <ul className="login-features">
          <li>Cricket ball-by-ball with grounded AI commentary</li>
          <li>Predict each over and earn points</li>
          <li>Chat with fans in a moderated stand</li>
          <li>Ask the match about scores, players and targets</li>
        </ul>
        <div className="login-orb" aria-hidden="true">🏏</div>
      </div>
      <div className="login-card">
        <p className="login-card-title">{mode === 'signup' ? 'Create your fan account' : 'Welcome back'}</p>
        <div className="auth-switch" role="group" aria-label="Account action">
          <button type="button" className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => setMode('login')}>Log in</button>
          <button type="button" className={mode === 'signup' ? 'selected' : ''} aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>Create account</button>
        </div>
        <form className="auth-form login-form" onSubmit={onSubmit}>
          {mode === 'signup' && (
            <label>Your name
              <input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="e.g. Rahul" autoComplete="name" maxLength={60} />
            </label>
          )}
          <label>Email address
            <input required type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="you@example.com" autoComplete="email" />
          </label>
          <label>Password
            <input required type="password" minLength={8} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="At least 8 characters" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-btn wide" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Log in'}</button>
        </form>
        <button type="button" className="text-btn login-back" onClick={onBack}>← Back to match centre</button>
      </div>
    </section>
  );
}

function AccountPanel({ user, mode, setMode, form, setForm, busy, error, onSubmit, onLogout }) {
  if (user) {
    return (
      <>
        <div className="section-heading">
          <div>
            <p className="eyebrow">YOUR KRICKBUZZ</p>
            <h2>Your account</h2>
          </div>
        </div>
        <div className="account-card">
          <div className="avatar large" aria-hidden="true">{user.name[0]?.toUpperCase()}</div>
          <h3>{user.name}</h3>
          <p>{user.email}</p>
          <span className="role-chip">{user.role}</span>
          <button type="button" className="ghost-btn" onClick={onLogout}>Log out</button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">YOUR KRICKBUZZ</p>
          <h2>Join the fans</h2>
        </div>
      </div>
      <form className="auth-form" onSubmit={onSubmit}>
        <div className="auth-switch" role="group" aria-label="Account action">
          <button type="button" className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => setMode('login')}>Log in</button>
          <button type="button" className={mode === 'signup' ? 'selected' : ''} aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>Create account</button>
        </div>
        {mode === 'signup' && (
          <label>Your name
            <input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="e.g. Rahul" autoComplete="name" maxLength={60} />
          </label>
        )}
        <label>Email address
          <input required type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="you@example.com" autoComplete="email" />
        </label>
        <label>Password
          <input required type="password" minLength={8} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="At least 8 characters" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary-btn" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Log in'}</button>
      </form>
    </>
  );
}

function AuthPrompt({ text, onClick }) {
  return (
    <div className="auth-prompt">
      <p>{text}</p>
      <button type="button" className="primary-btn" onClick={onClick}>Sign in / Create account</button>
    </div>
  );
}
