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

export default function App() {
  const [user, setUser] = useState(getStoredUser);
  const [tab, setTab] = useState('live');
  const [matches, setMatches] = useState([]);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chat, setChat] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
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
  const connectedOnceRef = useRef(false);
  const chatListRef = useRef(null);
  const alertsRef = useRef(false);
  alertsRef.current = alertsOn;

  const match = matches.find((item) => item.id === MATCH_ID) || {
    id: MATCH_ID,
    title: 'India vs Australia · Demo Match',
    team_a: 'India',
    team_b: 'Australia',
    status: 'live'
  };
  const score = useMemo(() => scoreFromBalls(balls), [balls]);
  const battingTeam = score.innings % 2 === 1 ? match.team_a : match.team_b;
  const bowlingTeam = score.innings % 2 === 1 ? match.team_b : match.team_a;
  const nextOver = Math.ceil(score.legalBalls / 6);
  const latestSummary = summaries.length ? summaries[summaries.length - 1] : null;
  const myPickForNextOver = myPredictions.find((item) => item.innings === score.innings && item.over_no === nextOver);
  const recentBalls = useMemo(() => [...balls].reverse(), [balls]);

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
        setMatches([{ id: MATCH_ID, title: 'India vs Australia · Demo Match', team_a: 'India', team_b: 'Australia', status: 'live' }]);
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
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const handleMessage = useCallback((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ball') {
      lastSeqRef.current = Math.max(lastSeqRef.current, Number(msg.seq) || 0);
      setBalls((old) => mergeBalls(old, msg));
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
      }
      connectedOnceRef.current = true;
    } else if (msg.type === 'chat' && msg.message) {
      setChat((old) => (old.some((item) => item.id === msg.message.id) ? old : [...old, msg.message].slice(-100)));
    } else if (msg.type === 'leaderboard') {
      api(`/matches/${MATCH_ID}/leaderboard`).then((res) => setLeaderboard(res.leaderboard || [])).catch(() => {});
      if (getToken()) {
        api(`/matches/${MATCH_ID}/predictions/me`).then((res) => setMyPredictions(res.predictions || [])).catch(() => {});
      }
    } else if (msg.type === 'summary') {
      setSummaries((old) => {
        const entry = { innings: msg.innings, team: msg.team, summary: msg.summary, highlights: msg.highlights || [] };
        if (old.some((item) => item.innings === msg.innings)) {
          return old.map((item) => (item.innings === msg.innings ? { ...item, ...entry } : item));
        }
        return [...old, entry];
      });
    }
  }, []);

  // Live socket with reconnect + replay: every reconnect sends since=<last seq>.
  useEffect(() => {
    if (loadState !== 'ready') return undefined;
    let disposed = false;
    let socket = null;
    let retryTimer = null;
    let attempt = 0;

    const scheduleRetry = () => {
      if (disposed) return;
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
        if (disposed) return;
        setConn('reconnecting');
        scheduleRetry();
      };
    };

    connect();
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      try { socket?.close(); } catch { /* ignore */ }
    };
  }, [loadState, handleMessage]);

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

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to match centre</a>

      <header className="topbar">
        <a className="brand" href="/" aria-label="Krikbuzz Live home">
          <span className="brand-mark" aria-hidden="true">K</span>
          <span>KRIKBUZZ <b>LIVE</b></span>
        </a>
        <div className="top-actions">
          <span className="live-pill"><i aria-hidden="true" /> LIVE DEMO</span>
          {user ? (
            <>
              <span className="user-name">{user.name} · {user.role}</span>
              <button type="button" className="ghost-btn" onClick={logout}>Log out</button>
            </>
          ) : (
            <button type="button" className="ghost-btn" onClick={() => setTab('account')}>Sign in</button>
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

        {offline && (
          <div className="notice notice-warn" role="status">
            <span>You are offline. Showing the last saved scorecard.</span>
            <button type="button" className="text-btn" onClick={retryFromSnapshot}>Retry</button>
          </div>
        )}

        {loadState === 'loading' && (
          <div className="loading" role="status">
            <span className="spinner" aria-hidden="true" />
            Loading the live match…
          </div>
        )}

        {loadState === 'error' && (
          <div className="error-card" role="alert">
            <h2>We could not load the match</h2>
            <p>{loadError}</p>
            <button type="button" className="primary-btn" onClick={loadAll}>Try again</button>
          </div>
        )}

        {loadState === 'ready' && (
          <>
            <MatchCard match={match} score={score} battingTeam={battingTeam} bowlingTeam={bowlingTeam} conn={conn} online={!offline} />
            <Tabs active={tab} onChange={setTab} />

            <div className="content-grid">
              <section className="main-panel" id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={-1}>
                {tab === 'live' && (
                  <LivePanel recentBalls={recentBalls} totalBalls={balls.length} summary={latestSummary} />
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
                    onSignIn={() => setTab('account')}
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
                    onSignIn={() => setTab('account')}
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
                {tab === 'account' && (
                  <AccountPanel
                    user={user}
                    mode={authMode}
                    setMode={(mode) => { setAuthMode(mode); setAuthError(''); }}
                    form={authForm}
                    setForm={setAuthForm}
                    busy={authBusy}
                    error={authError}
                    onSubmit={submitAuth}
                    onLogout={logout}
                  />
                )}
              </section>

              <aside className="side-panel" aria-label="Match information">
                <div className="side-card">
                  <div className="side-title"><span>LIVE MATCH</span><span className="live-pill"><i aria-hidden="true" /> ON AIR</span></div>
                  <div className="side-score"><strong>{score.runs}/{score.wickets}</strong><span>{score.overs} overs</span></div>
                  <div className="stat-line"><span>Run rate</span><b>{score.runRate}</b></div>
                  <div className="stat-line"><span>Legal balls</span><b>{score.legalBalls}</b></div>
                  <div className="stat-line"><span>Batting</span><b>{battingTeam}</b></div>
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
    </div>
  );
}

function MatchCard({ match, score, battingTeam, bowlingTeam, conn, online }) {
  const statusText = online
    ? conn === 'live' ? 'LIVE' : conn === 'connecting' ? 'CONNECTING…' : 'RECONNECTING…'
    : 'OFFLINE';
  return (
    <section className="match-card" aria-label="Live scoreboard">
      <div className="match-meta">
        <span className={`live-dot ${conn === 'live' && online ? '' : 'idle'}`} aria-hidden="true" />
        <span>INTERNATIONAL · DEMO MATCH</span>
        <span className="meta-right"><span className={`conn-chip ${conn === 'live' && online ? 'on' : ''}`}>{statusText}</span> · {inningsLabel(score.innings)}</span>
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

function LivePanel({ recentBalls, totalBalls, summary }) {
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
