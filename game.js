/* =========================================================
   Get Your Bit Together — version 1 (alpha)
   One file runs both modes:
     • Host screen (TV/laptop): the game brain. Runs timers, deals prompts,
       counts votes, keeps score, and tells every phone what to show.
     • Phone controller: joins by room code, sends picks, pitches and votes.
   Messages travel through Firebase under rooms/{CODE}/ only.
   Hidden test mode: add ?test to the host address.
   ========================================================= */
(() => {
'use strict';

/* ---------------------------------------------------------
   TEXT — every word players see lives here.
   [BRACKETS] are placeholders for Cole's own lines.
   --------------------------------------------------------- */
const TEXT = {
  gameName: ['Get Your', 'Bit', 'Together'],

  // Cole's draft (from the Prompt Bank, Rules tab)
  titleCard: 'You are all sketch comedy writers, brought here in a desperate attempt to sell sponsorships on YouTube. Brainstorm bits and compete for the highest honor: bitch pig money printer.',

  // Stand-in round intros approved for version 1 (Prototype Plan doc)
  intros: {
    round1:     { name: 'Round 1',    text: 'Pick a prompt for the player shown. Then write a pitch for the prompt someone picked for you. Vote for your favorites.' },
    fixit:      { name: 'Fix It',     text: "You'll get a subject. Pitch one ridiculous change that fixes it. Two rounds, no points. Most votes picks the finale prompt." },
    gueststar:  { name: 'Guest Star', text: "You'll get a celebrity. Pitch the situation you want to see them in. Two rounds, no points. Most votes picks the finale prompt." },
    finale:     { name: 'Finale',     text: 'Everyone gets the same prompt. Votes are worth double. Write your best pitch.' },
    tiebreaker: { name: 'Tiebreaker', text: 'The tied players write one more pitch. Everyone else votes.' }
  },

  // Still to be written by Cole
  finalePickLine: '[FINALE PICK LINE]',
  sweepCallout:   '[SWEEP CALLOUT]',
  winnerLine:     '[WINNER LINE]',
  randomWinner:   '[RANDOM WINNER LINE]',
  noPitch:        '[NO PITCH]',
  phoneJoined:    '[JOINED LINE]',
  phoneLockedIn:  '[LOCKED IN LINE]',
  phoneEyesUp:    '[EYES ON THE SCREEN LINE]',

  // Button words (from the plan; swap for your own)
  buttons: { host: 'Host Game', join: 'Join', start: 'Start', submit: 'Submit', vote: 'Vote', playAgain: 'Play Again' },

  // Plain working labels
  ui: {
    roomCode: 'Room code',
    joinAt: 'Join at',
    yourName: 'Your name',
    players: 'players',
    picking: 'Players are picking prompts',
    pickFor: 'Pick for',
    yourFinalePick: 'Pick the finale prompt',
    choosing: 'is choosing',
    voteOne: 'Tap your favorite',
    voteRanked: n => `Tap your top ${n} in order`,
    vote: 'Vote',
    votes: n => `${n} vote${n === 1 ? '' : 's'}`,
    points: n => `+${n}`,
    scores: 'Scores',
    finalScores: 'Final scores',
    place: 'place',
    pts: 'pts',
    errNoRoom: 'No room with that code.',
    errInProgress: 'That game already started. You can join when they hit Play Again.',
    errFull: 'That room is full (10 players).',
    errCode: 'Room codes are 4 letters.',
    errName: 'Type a name.',
    errNameBot: 'That name is taken.',
    errConnect: "Couldn't reach the game server. Check your connection and try again.",
    needPlayers: n => `Need ${n} more to start`
  }
};

/* ---------------------------------------------------------
   Settings
   --------------------------------------------------------- */
const CFG = {
  timers:  { pick: 20, writeLong: 90, writeShort: 45, vote: 30, finalePick: 20 },   // seconds
  display: { title: 12, intro: 10, results: 14, scoreboard: 9, revealBlank: 3 },     // seconds
  fastTimer: 10,      // test mode "fast timers": every countdown
  fastDisplay: 3,     // test mode "fast timers": every show-and-tell screen
  graceMs: 1500,      // late pitches still count for this long after the clock hits 0
  minPlayers: 3,
  maxPlayers: 10,
  maxBitLength: 280,
  maxNameLength: 16
};

const TIMED = ['pick', 'write', 'vote', 'finalePick'];
const DISPLAY = ['title', 'intro', 'reveal', 'results', 'scoreboard'];

/* ---------------------------------------------------------
   Setup
   --------------------------------------------------------- */
const $app = document.getElementById('app');
const params = new URLSearchParams(location.search);
const TEST = params.has('test');

firebase.initializeApp(firebaseConfig);
const db = firebase.database();
const TS = firebase.database.ServerValue.TIMESTAMP;
let clockOffset = 0;
db.ref('.info/serverTimeOffset').on('value', s => { clockOffset = s.val() || 0; });
const now = () => Date.now() + clockOffset;

let CONTENT = null;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shuffle = arr => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pickRand = arr => arr[Math.floor(Math.random() * arr.length)];
const rid = () => Math.random().toString(36).slice(2, 10);
const room = code => db.ref('rooms/' + code);
const tilt = i => ['tilt-a', 'tilt-b', 'tilt-c', 'tilt-d'][i % 4];
const cleanText = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, CFG.maxBitLength);
const secsLeft = deadline => Math.max(0, Math.ceil((deadline - now()) / 1000));

function logoHtml() {
  const [a, b, c] = TEXT.gameName;
  return `<h1 class="logo"><span class="l1 outline">${esc(a)}</span><span class="l2 outline">${esc(b)}</span><span class="l3 outline">${esc(c)}</span></h1>`;
}

/* =========================================================
   START
   ========================================================= */
async function boot() {
  try {
    const r = await fetch('content.json', { cache: 'no-cache' });
    CONTENT = await r.json();
  } catch (e) {
    $app.innerHTML = `<div class="landing"><div class="card plain">content.json didn't load.</div></div>`;
    return;
  }

  if (params.has('new')) localStorage.removeItem('gybt_host');

  const joinCode = (params.get('room') || '').toUpperCase();
  if (joinCode) return phoneStartFromLink(joinCode);

  // Host refreshed? Pick the game back up from the last saved step.
  const saved = readJSON('gybt_host');
  if (saved && saved.code && Date.now() - (saved.at || 0) < 12 * 3600 * 1000) {
    try {
      const snap = await room(saved.code).child('game').once('value');
      if (snap.exists()) {
        const G = JSON.parse(snap.val());
        if (G.phase !== 'winner') return hostResume(saved.code, G);
      }
    } catch (e) { /* fall through to landing */ }
  }
  renderLanding();
}

function readJSON(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }

/* =========================================================
   LANDING + JOIN
   ========================================================= */
function renderLanding() {
  $app.innerHTML = `
    <div class="landing animate">
      <div style="text-align:center">
        ${logoHtml()}
        <div class="landing-actions fade-in">
          <button class="btn big" data-act="host">${esc(TEXT.buttons.host)}</button>
          <button class="btn big dark" data-act="show-join">${esc(TEXT.buttons.join)}</button>
        </div>
      </div>
    </div>`;
}

function renderJoin(code = '', name = '', error = '') {
  $app.innerHTML = `
    <div class="landing animate">
      <div class="join-wrap">
        <div style="text-align:center">${logoHtml()}</div>
        <form class="card tape fade-in tilt-c" id="joinForm" autocomplete="off">
          <label class="field"><span>${esc(TEXT.ui.roomCode)}</span>
            <input class="input code" id="codeIn" maxlength="4" value="${esc(code)}" autocapitalize="characters" spellcheck="false" inputmode="text"></label>
          <label class="field"><span>${esc(TEXT.ui.yourName)}</span>
            <input class="input" id="nameIn" maxlength="${CFG.maxNameLength}" value="${esc(name)}" spellcheck="false"></label>
          <button class="btn block big" type="submit" id="joinBtn">${esc(TEXT.buttons.join)}</button>
          ${error ? `<div class="error">${esc(error)}</div>` : ''}
        </form>
      </div>
    </div>`;
  const form = document.getElementById('joinForm');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = document.getElementById('joinBtn');
    btn.disabled = true;
    const c = document.getElementById('codeIn').value;
    const n = document.getElementById('nameIn').value;
    try { await phoneJoin(c, n); }
    catch (err) { renderJoin(c.toUpperCase(), n, err.message || TEXT.ui.errConnect); }
  });
  (code ? document.getElementById('nameIn') : document.getElementById('codeIn')).focus();
}

/* =========================================================
   HOST
   ========================================================= */
const H = {
  code: null, G: null, players: {}, inbox: {}, inboxRef: null,
  playersReady: false, inboxReady: false, busy: false,
  botTimers: [], lastViews: '', lastStepKey: '', testOpen: true
};

function newGame() {
  return {
    gameNo: 0, phase: 'lobby', stepNo: 0, stepId: 'lobby', deadline: null,
    roster: [], names: {}, scores: {}, htVotes: {},
    used: { p: [], f: [], g: [] },
    settings: { fast: false, forceMode: null, forceTie: false },
    r1: null, cur: null, ht: null, fp: null, tb: null,
    introWhich: null, sbAfter: null, winner: null, winnerHow: null
  };
}

async function hostCreate() {
  const letters = 'BCDFGHJKLMNPQRSTVWXZ';
  let code = null;
  for (let t = 0; t < 25 && !code; t++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += letters[Math.floor(Math.random() * letters.length)];
    const s = await room(c).child('meta').once('value');
    if (!s.exists()) code = c;
  }
  if (!code) throw new Error('no code');
  await room(code).child('meta').set({ createdAt: TS, version: 1 });
  H.code = code;
  H.G = newGame();
  localStorage.setItem('gybt_host', JSON.stringify({ code, at: Date.now() }));
  hostAttach();
  save();
  publish(true);
}

function hostResume(code, G) {
  H.code = code;
  H.G = G;
  localStorage.setItem('gybt_host', JSON.stringify({ code, at: Date.now() }));
  hostAttach();
  subscribeInbox();
  publish(true);
  scheduleBots();
}

function hostAttach() {
  room(H.code).child('players').on('value', s => {
    H.players = s.val() || {};
    H.playersReady = true;
    hostChanged();
  });
  if (!H.tickTimer) H.tickTimer = setInterval(hostTick, 250);
  hostRender();
}

function subscribeInbox() {
  if (H.inboxRef) H.inboxRef.off();
  H.inbox = {};
  H.inboxReady = false;
  H.inboxRef = room(H.code).child('inbox/' + H.G.stepId);
  H.inboxRef.on('value', s => {
    H.inbox = s.val() || {};
    H.inboxReady = true;
    hostChanged();
  });
}

function hostChanged() { publish(); hostRender(); }

function save() {
  const G = H.G;
  room(H.code).child('game').set(JSON.stringify(G));
  room(H.code).child('state').set({ phase: G.phase, gameNo: G.gameNo, stepId: G.stepId });
}

/* ----- who is around ----- */
const isBot = pid => !!(H.players[pid] && H.players[pid].isBot);
const isLive = pid => { const p = H.players[pid]; return !!p && (p.isBot || p.connected !== false); };
function livePlayers() {
  return Object.keys(H.players)
    .filter(isLive)
    .sort((a, b) => (H.players[a].joinedAt || 0) - (H.players[b].joinedAt || 0))
    .slice(0, CFG.maxPlayers);
}

/* ----- content pools (no repeats within a session until a pool runs dry) ----- */
function poolSize(k) { return k === 'p' ? CONTENT.prompts.length : k === 'f' ? CONTENT.fixIt.length : CONTENT.guestStars.length; }
function draw(k, n) {
  const G = H.G;
  let avail = [...Array(poolSize(k)).keys()].filter(i => !G.used[k].includes(i));
  if (avail.length < n) { G.used[k] = []; avail = [...Array(poolSize(k)).keys()]; }
  const out = shuffle(avail).slice(0, n);
  G.used[k].push(...out);
  return out;
}
const promptOf = i => CONTENT.prompts[i] || { label: '', text: '' };

/* ----- timing ----- */
function T(name) {
  const fast = H.G.settings.fast;
  if (name in CFG.timers) return fast ? CFG.fastTimer : CFG.timers[name];
  return fast ? CFG.fastDisplay : CFG.display[name];
}
function revealSeconds() {
  const c = H.G.cur, it = c.items[c.revealIdx];
  if (H.G.settings.fast) return CFG.fastDisplay;
  if (!it || !it.text) return CFG.display.revealBlank;
  if (c.kind === 'r1') return Math.min(20, 7 + Math.round((promptOf(it.promptIdx).text.length + it.text.length) / 30));
  if (c.kind === 'ht') return Math.min(12, 4 + Math.round(it.text.length / 28));
  return Math.min(16, 5 + Math.round(it.text.length / 25));
}

/* ----- step engine ----- */
function enter(phase, seconds) {
  const G = H.G;
  G.phase = phase;
  G.stepNo++;
  G.stepId = `g${G.gameNo}s${G.stepNo}`;
  G.deadline = seconds == null ? null : now() + seconds * 1000;
  subscribeInbox();
  save();
  publish(true);
  hostRender();
  scheduleBots();
}

function expected() {
  const G = H.G;
  let list = [];
  if (G.phase === 'pick') list = G.roster;
  else if (G.phase === 'write') list = G.cur.writers;
  else if (G.phase === 'vote') list = G.cur.voters.filter(v => eligibleFor(v).length > 0);
  else if (G.phase === 'finalePick') list = [G.fp.chooser];
  return list.filter(isLive);
}
const allIn = () => expected().every(pid => H.inbox[pid] != null);

function hostTick() {
  const G = H.G;
  if (!G) return;
  updateHostTimer();
  if (H.busy || !H.playersReady || !H.inboxReady) return;
  H.busy = true;
  try {
    if (TIMED.includes(G.phase)) {
      const grace = G.phase === 'write' ? CFG.graceMs : 0;
      if (now() >= G.deadline + grace || allIn()) endTimed();
    } else if (DISPLAY.includes(G.phase) && G.deadline && now() >= G.deadline) {
      advanceDisplay();
    }
  } catch (e) { console.error(e); }
  H.busy = false;
}

function endTimed() {
  const p = H.G.phase;
  if (p === 'pick') endPick();
  else if (p === 'write') endWrite();
  else if (p === 'vote') endVote();
  else if (p === 'finalePick') endFinalePick();
}

function advanceDisplay() {
  const G = H.G;
  switch (G.phase) {
    case 'title': startIntro('round1'); break;
    case 'intro': afterIntro(); break;
    case 'reveal':
      G.cur.revealIdx++;
      if (G.cur.revealIdx < G.cur.items.length) {
        G.deadline = now() + revealSeconds() * 1000;
        save(); publish(true); hostRender();
      } else startVote();
      break;
    case 'results': afterResults(); break;
    case 'scoreboard': afterScoreboard(); break;
  }
}

/* ----- game flow ----- */
function initGame() {
  const G = H.G;
  const roster = livePlayers();
  G.gameNo++;
  G.stepNo = 0;
  G.roster = roster;
  G.names = {}; G.scores = {}; G.htVotes = {};
  roster.forEach(p => { G.names[p] = H.players[p].name; G.scores[p] = 0; G.htVotes[p] = 0; });
  G.r1 = G.cur = G.ht = G.fp = G.tb = null;
  G.winner = G.winnerHow = null;
}

function startGame() {
  if (livePlayers().length < CFG.minPlayers) return;
  H.testOpen = false;   // tuck the test panel away once play starts (tap it to reopen)
  initGame();
  enter('title', T('title'));
}

function startIntro(which) { H.G.introWhich = which; enter('intro', T('intro')); }

function afterIntro() {
  const w = H.G.introWhich;
  if (w === 'round1') startPick();
  else if (w === 'fixit' || w === 'gueststar') startHtWrite();
  else if (w === 'finale') startWrite('finale');
  else if (w === 'tiebreaker') startWrite('tb');
}

// Round 1: each player secretly picks 1 of 2 prompts for another player
function startPick() {
  const G = H.G;
  const order = shuffle(G.roster);
  const assign = {}, options = {};
  order.forEach((p, i) => { assign[p] = order[(i + 1) % order.length]; options[p] = draw('p', 2); });
  G.r1 = { assign, options, promptFor: {} };
  enter('pick', T('pick'));
}

function endPick() {
  const G = H.G;
  G.roster.forEach(p => {
    let c = H.inbox[p];
    if (c !== 0 && c !== 1) c = Math.random() < 0.5 ? 0 : 1;   // didn't pick in time
    G.r1.promptFor[G.r1.assign[p]] = G.r1.options[p][c];
  });
  startWrite('r1');
}

function startWrite(kind) {
  const G = H.G;
  const c = { kind, writers: G.roster.slice(), items: null, revealIdx: 0, voters: null, picks: 1, results: null, promptIdx: null, subject: null };
  if (kind === 'finale') c.promptIdx = G.fp.prompt;
  if (kind === 'tb') { c.writers = G.tb.tied.slice(); c.promptIdx = G.tb.prompt; }
  if (kind === 'ht') c.subject = G.ht.subject;
  G.cur = c;
  enter('write', T(kind === 'ht' ? 'writeShort' : 'writeLong'));
}

function endWrite() {
  const G = H.G, c = G.cur;
  const items = c.writers.map(pid => ({
    pid,
    text: cleanText(H.inbox[pid]),
    promptIdx: c.kind === 'r1' ? G.r1.promptFor[pid] : c.promptIdx
  }));
  c.items = shuffle(items);   // anonymous order
  c.revealIdx = 0;
  enter('reveal', revealSeconds());
}

function picksAllowed() {
  const n = H.G.roster.length;
  if (H.G.cur.kind !== 'r1') return 1;
  return n <= 4 ? 1 : n <= 6 ? 2 : 3;
}
function eligibleFor(voter) {
  const c = H.G.cur;
  if (!c || !c.items) return [];
  return c.items.map((it, i) => ({ it, n: i + 1 })).filter(x => x.it.text && x.it.pid !== voter).map(x => x.n);
}

function startVote() {
  const G = H.G, c = G.cur;
  c.voters = c.kind === 'tb' ? G.tb.voters.slice() : G.roster.slice();
  c.picks = picksAllowed();
  enter('vote', T('vote'));
}

function readBallot(voter) {
  const c = H.G.cur;
  let raw = H.inbox[voter];
  if (raw == null) return [];
  try { if (typeof raw === 'string') raw = JSON.parse(raw); } catch (e) { return []; }
  if (!Array.isArray(raw)) raw = [raw];
  const ok = eligibleFor(voter);
  const out = [];
  raw.forEach(n => { n = Number(n); if (ok.includes(n) && !out.includes(n)) out.push(n); });
  return out.slice(0, Math.min(c.picks, ok.length));
}

function endVote() {
  const G = H.G, c = G.cur;
  const weights = [5, 3, 1];
  const res = c.items.map(it => ({ pid: it.pid, votes: 0, firsts: 0, points: 0, sweep: false }));
  c.voters.forEach(v => {
    readBallot(v).forEach((n, rank) => {
      const r = res[n - 1];
      r.votes++;
      if (rank === 0) r.firsts++;
      if (c.kind === 'r1') r.points += weights[rank] || 0;
    });
  });
  const others = G.roster.length - 1;
  res.forEach(r => {
    if (c.kind === 'r1') {
      r.sweep = others > 0 && r.firsts === others;
      if (r.sweep) r.points += 5;
      G.scores[r.pid] += r.points;
    } else if (c.kind === 'finale') {
      r.sweep = others > 0 && r.votes === others;
      r.points = r.votes * 10 + (r.sweep ? 15 : 0);
      G.scores[r.pid] += r.points;
    } else if (c.kind === 'ht') {
      G.htVotes[r.pid] += r.votes;
    }
  });
  c.results = res;
  enter('results', T('results'));
}

function afterResults() {
  const G = H.G, k = G.cur.kind;
  if (k === 'r1') { G.sbAfter = 'r1'; enter('scoreboard', T('scoreboard')); }
  else if (k === 'ht') { if (G.ht.round < 2) startHtWrite(); else startFinalePick(); }
  else if (k === 'finale') { G.sbAfter = 'finale'; enter('scoreboard', T('scoreboard')); }
  else if (k === 'tb') finishTiebreaker();
}

function afterScoreboard() {
  if (H.G.sbAfter === 'r1') startHalftime();
  else checkTie();
}

// Halftime: one random mode, played twice, no points
function startHalftime() {
  const G = H.G;
  const mode = G.settings.forceMode || pickRand(['fixit', 'gueststar']);
  G.ht = { mode, round: 0, subject: null };
  startIntro(mode);
}

function startHtWrite() {
  const G = H.G;
  G.ht.round++;
  if (G.ht.mode === 'fixit') G.ht.subject = 'Fix It: ' + CONTENT.fixIt[draw('f', 1)[0]];
  else G.ht.subject = CONTENT.guestStars[draw('g', 1)[0]];
  startWrite('ht');
}

// Most halftime votes picks the finale prompt. Ties: more points, then alphabetical.
function finaleChooser() {
  const G = H.G;
  return G.roster.slice().sort((a, b) =>
    (G.htVotes[b] - G.htVotes[a]) ||
    (G.scores[b] - G.scores[a]) ||
    G.names[a].localeCompare(G.names[b], undefined, { sensitivity: 'base' }))[0];
}

function startFinalePick() {
  const G = H.G;
  G.fp = { chooser: finaleChooser(), options: draw('p', 2), prompt: null };
  enter('finalePick', T('finalePick'));
}

function endFinalePick() {
  const G = H.G;
  let c = H.inbox[G.fp.chooser];
  if (c !== 0 && c !== 1) c = Math.random() < 0.5 ? 0 : 1;
  G.fp.prompt = G.fp.options[c];
  startIntro('finale');
}

function sortedByScore() {
  const G = H.G;
  return G.roster.slice().sort((a, b) => (G.scores[b] - G.scores[a]) || G.names[a].localeCompare(G.names[b]));
}

function forceTopTwoTie() {
  const G = H.G;
  const s = sortedByScore();
  const top = Math.max(G.scores[s[0]], 10);
  G.scores[s[0]] = top;
  G.scores[s[1]] = top;
  s.slice(2).forEach(p => { if (G.scores[p] >= top) G.scores[p] = Math.max(0, top - 5); });
  return [s[0], s[1]];
}

function checkTie() {
  const G = H.G;
  if (G.settings.forceTie) { G.settings.forceTie = false; forceTopTwoTie(); }
  const max = Math.max(...G.roster.map(p => G.scores[p]));
  const tied = G.roster.filter(p => G.scores[p] === max);
  if (tied.length === 1) return setWinner(tied[0], 'score');
  if (tied.length === 2) return startTiebreaker(tied);
  return setWinner(pickRand(tied), 'random');   // 3+ way tie
}

// Tiebreaker: one random prompt, only the tied players write, everyone else votes.
// Even number of voters: last place sits out.
function startTiebreaker(tied) {
  const G = H.G;
  let voters = G.roster.filter(p => !tied.includes(p) && isLive(p));
  let sittingOut = null;
  if (voters.length > 0 && voters.length % 2 === 0) {
    const low = Math.min(...voters.map(p => G.scores[p]));
    sittingOut = pickRand(voters.filter(p => G.scores[p] === low));
    voters = voters.filter(p => p !== sittingOut);
  }
  G.tb = { tied, voters, sittingOut, prompt: draw('p', 1)[0] };
  startIntro('tiebreaker');
}

function finishTiebreaker() {
  const G = H.G;
  const votes = {};
  G.tb.tied.forEach(p => { votes[p] = 0; });
  G.cur.results.forEach(r => { votes[r.pid] = (votes[r.pid] || 0) + r.votes; });
  const best = Math.max(...Object.values(votes));
  const top = G.tb.tied.filter(p => votes[p] === best);
  setWinner(top.length === 1 ? top[0] : pickRand(top), top.length === 1 ? 'tiebreaker' : 'random');
}

function setWinner(pid, how) {
  const G = H.G;
  G.winner = pid;
  G.winnerHow = how;
  enter('winner', null);
}

function finalOrder() {
  const G = H.G;
  const s = sortedByScore();
  if (G.winner) { s.splice(s.indexOf(G.winner), 1); s.unshift(G.winner); }
  return s;
}

function playAgain() {
  if (livePlayers().length >= CFG.minPlayers) startGame();
  else { H.G.phase = 'lobby'; enter('lobby', null); }
}

/* ----- test mode tools ----- */
function ensureStarted() {
  const G = H.G;
  if (G.phase === 'lobby' || G.phase === 'winner') {
    if (livePlayers().length < CFG.minPlayers) return false;
    initGame();
  }
  return true;
}

function testAct(act, el) {
  const G = H.G;
  switch (act) {
    case 'bot-add': {
      if (!['lobby', 'winner'].includes(G.phase)) return;
      if (livePlayers().length >= CFG.maxPlayers) return;
      const used = Object.keys(H.players).filter(isBot).map(p => Number(p.replace('bot', '')));
      let n = 1; while (used.includes(n)) n++;
      if (n > 9) return;
      room(H.code).child('players/bot' + n).set({ name: 'Bot ' + n, isBot: true, connected: true, joinedAt: Date.now() });
      break;
    }
    case 'bot-clear':
      if (!['lobby', 'winner'].includes(G.phase)) return;
      Object.keys(H.players).filter(isBot).forEach(p => room(H.code).child('players/' + p).remove());
      break;
    case 'fast':
      G.settings.fast = !G.settings.fast;
      if (G.settings.fast && G.deadline) G.deadline = Math.min(G.deadline, now() + CFG.fastTimer * 1000);
      save(); publish(true); hostRender(); scheduleBots();
      break;
    case 'tie':
      G.settings.forceTie = !G.settings.forceTie;
      save(); hostRender();
      break;
    case 'end-step':
      if (G.deadline) { G.deadline = now() - CFG.graceMs - 1; }
      break;
    case 'skip-ht':
      if (ensureStarted()) startHalftime();
      break;
    case 'skip-finale':
      if (ensureStarted()) startFinalePick();
      break;
    case 'skip-tb':
      if (ensureStarted()) startTiebreaker(forceTopTwoTie());
      break;
    case 'toggle-test':
      H.testOpen = !H.testOpen; hostRender();
      break;
    case 'close-room':
      localStorage.removeItem('gybt_host');
      location.href = location.pathname + '?test';
      break;
  }
}

/* ----- bots (test mode) ----- */
function scheduleBots() {
  H.botTimers.forEach(clearTimeout);
  H.botTimers = [];
  const G = H.G;
  if (!TIMED.includes(G.phase)) return;
  const sid = G.stepId;
  const fast = G.settings.fast;
  expected().filter(isBot).forEach(pid => {
    const delay = fast ? 400 + Math.random() * 1500 : 1500 + Math.random() * 4000;
    H.botTimers.push(setTimeout(() => {
      if (H.G.stepId !== sid || H.inbox[pid] != null) return;
      room(H.code).child(`inbox/${sid}/${pid}`).set(botAnswer(pid));
    }, delay));
  });
}

function botAnswer(pid) {
  const G = H.G;
  if (G.phase === 'pick' || G.phase === 'finalePick') return Math.random() < 0.5 ? 0 : 1;
  if (G.phase === 'write') return 'Test pitch from ' + (G.names[pid] || 'Bot');
  if (G.phase === 'vote') return JSON.stringify(shuffle(eligibleFor(pid)).slice(0, G.cur.picks));
  return 0;
}

/* ----- what each phone shows ----- */
function viewFor(pid) {
  const G = H.G;
  const base = { stepId: G.stepId, deadline: G.deadline };
  const inGame = G.roster.includes(pid);
  const done = H.inbox[pid] != null;

  if (G.phase === 'lobby') return { ...base, screen: 'lobby' };
  if (G.phase === 'winner') {
    if (!inGame) return { ...base, screen: 'lobby' };
    const order = finalOrder();
    return { ...base, screen: 'end', place: order.indexOf(pid) + 1, score: G.scores[pid], total: order.length };
  }
  if (!inGame) return { ...base, screen: 'lobby' };

  const c = G.cur;
  switch (G.phase) {
    case 'pick': {
      const opts = G.r1.options[pid].map(i => promptOf(i));
      return { ...base, screen: 'pick', forName: G.names[G.r1.assign[pid]], options: opts, done };
    }
    case 'finalePick':
      if (pid !== G.fp.chooser) return { ...base, screen: 'watch' };
      return { ...base, screen: 'finalePick', options: G.fp.options.map(i => promptOf(i)), done };
    case 'write': {
      if (!c.writers.includes(pid)) return { ...base, screen: 'watch' };
      let heading, prompt;
      if (c.kind === 'r1') { const p = promptOf(G.r1.promptFor[pid]); heading = p.label; prompt = p.text; }
      else if (c.kind === 'ht') { heading = TEXT.intros[G.ht.mode].name; prompt = c.subject; }
      else { const p = promptOf(c.promptIdx); heading = p.label; prompt = p.text; }
      return { ...base, screen: 'write', kind: c.kind, heading, prompt, done, maxLen: CFG.maxBitLength };
    }
    case 'vote': {
      const ok = eligibleFor(pid);
      if (!c.voters.includes(pid) || ok.length === 0) return { ...base, screen: 'watch' };
      const bits = c.items.map((it, i) => ({
        n: i + 1, text: it.text, label: c.kind === 'r1' ? promptOf(it.promptIdx).label : null,
        mine: it.pid === pid, blank: !it.text
      }));
      return { ...base, screen: 'vote', bits, picks: Math.min(c.picks, ok.length), done };
    }
    default:
      return { ...base, screen: 'watch' };
  }
}

function publish(force) {
  if (!H.G || !H.playersReady) return;
  const out = {};
  Object.keys(H.players).forEach(pid => { if (!isBot(pid)) out[pid] = JSON.stringify(viewFor(pid)); });
  const str = JSON.stringify(out);
  if (!force && str === H.lastViews) return;
  H.lastViews = str;
  room(H.code).child('views').set(out);
}

/* ----- host rendering ----- */
function nameTags(list, doneFn) {
  const G = H.G;
  return `<div class="tags">${list.map(p => {
    const cls = ['tag'];
    if (doneFn && doneFn(p)) cls.push('done');
    if (!isLive(p)) cls.push('off');
    if (isBot(p)) cls.push('bot');
    const nm = G.phase === 'lobby' ? (H.players[p] && H.players[p].name) : (G.names[p] || (H.players[p] && H.players[p].name));
    return `<span class="${cls.join(' ')}">${esc(nm || '?')}</span>`;
  }).join('')}</div>`;
}

function hostRender() {
  const G = H.G;
  if (!G) return;
  const stepKey = G.stepId + '|' + (G.cur ? G.cur.revealIdx : '');
  const animate = stepKey !== H.lastStepKey;
  H.lastStepKey = stepKey;

  const timed = TIMED.includes(G.phase) && G.deadline;
  const left = timed ? secsLeft(G.deadline) : 0;
  const top = `
    <div class="host-top">
      <div class="code-label tape-r">${esc(TEXT.ui.roomCode)} <b>${esc(H.code)}</b></div>
      ${timed ? `<div class="timer ${left <= 5 ? 'low' : ''}" id="hostTimer">${left}</div>` : ''}
    </div>`;
  const nudge = DISPLAY.includes(G.phase) ? `<button class="nudge" data-act="next" title="Next">»</button>` : '';

  $app.innerHTML = `
    <div class="host ${animate ? 'animate' : ''}">
      ${top}
      <main class="host-main">${hostBody()}</main>
      ${nudge}
      ${TEST ? testPanel() : ''}
    </div>`;
}

function updateHostTimer() {
  const el = document.getElementById('hostTimer');
  if (!el || !H.G.deadline) return;
  const left = secsLeft(H.G.deadline);
  if (el.textContent !== String(left)) el.textContent = left;
  el.classList.toggle('low', left <= 5);
}

function hostBody() {
  const G = H.G, c = G.cur;
  switch (G.phase) {
    case 'lobby': {
      const live = livePlayers();
      const all = Object.keys(H.players).sort((a, b) => (H.players[a].joinedAt || 0) - (H.players[b].joinedAt || 0));
      const url = location.origin + location.pathname + '?room=' + H.code;
      const need = CFG.minPlayers - live.length;
      return `
        <div class="lobby-grid">
          <div>
            <div class="outline headline small offset-l">${esc(TEXT.ui.roomCode)}</div>
            <div class="outline bigcode fade-in">${esc(H.code)}</div>
            <div class="card plain join-card torn tilt-b">
              <div>${esc(TEXT.ui.joinAt)}</div>
              <div class="url">${esc(url)}</div>
            </div>
          </div>
          <div>
            <div class="outline count" style="margin-bottom:1rem">${live.length} / ${CFG.maxPlayers} ${esc(TEXT.ui.players)}</div>
            ${nameTags(all)}
            <div style="margin-top:2.2rem;display:flex;gap:1.2rem;align-items:center;flex-wrap:wrap">
              <button class="btn big" data-act="start" ${need > 0 ? 'disabled' : ''}>${esc(TEXT.buttons.start)}</button>
              ${need > 0 ? `<span class="outline count">${esc(TEXT.ui.needPlayers(need))}</span>` : ''}
            </div>
          </div>
        </div>`;
    }
    case 'title':
      return `<div class="card premise tape fade-in tilt-a">${esc(TEXT.titleCard)}</div>`;
    case 'intro': {
      const it = TEXT.intros[G.introWhich];
      return `
        <div class="outline headline offset-l fade-in">${esc(it.name)}</div>
        <div class="card intro-card tape fade-in tilt-b offset-r">${esc(it.text)}</div>`;
    }
    case 'pick':
      return `
        <div class="outline headline mid offset-l">${esc(TEXT.ui.picking)}</div>
        ${nameTags(G.roster, p => H.inbox[p] != null)}`;
    case 'write': {
      let head = '';
      if (c.kind === 'r1') head = `<div class="outline headline offset-l fade-in">${esc(TEXT.intros.round1.name)}</div>`;
      else if (c.kind === 'ht') head = `<div class="outline subject offset-l fade-in">${esc(c.subject)}</div>`;
      else {
        const p = promptOf(c.promptIdx);
        head = `<div class="outline headline mid offset-l">${esc(p.label)}</div>
                <div class="card prompt-card tape fade-in tilt-c">${esc(p.text)}</div>`;
      }
      return `${head}${nameTags(c.writers, p => H.inbox[p] != null)}`;
    }
    case 'reveal': {
      const it = c.items[c.revealIdx];
      const bit = it.text ? `<div class="card bit-card tape fade-in ${tilt(c.revealIdx)}">${esc(it.text)}</div>`
                          : `<div class="card bit-card blank fade-in ${tilt(c.revealIdx)}">${esc(TEXT.noPitch)}</div>`;
      let head;
      if (c.kind === 'ht') head = `<div class="outline headline mid offset-l">${esc(c.subject)}</div>`;
      else {
        const p = promptOf(it.promptIdx);
        head = `<div class="outline headline mid offset-l">${esc(p.label)}</div>
                ${c.kind === 'r1' ? `<div class="card plain prompt-card alt tilt-b fade-in">${esc(p.text)}</div>` : ''}`;
      }
      return `${head}${bit}<div class="progress">${c.revealIdx + 1} / ${c.items.length}</div>`;
    }
    case 'vote': {
      const head = c.kind === 'ht' ? c.subject : c.kind === 'r1' ? TEXT.ui.vote : promptOf(c.promptIdx).label;
      return `
        <div class="outline headline mid offset-l">${esc(head)}</div>
        <div class="bit-grid">${c.items.map((it, i) => `
          <div class="card bit ${it.text ? '' : 'blank'} ${tilt(i)} fade-in">
            <span class="num">${i + 1}</span>
            ${c.kind === 'r1' ? `<span class="label">${esc(promptOf(it.promptIdx).label)}</span>` : ''}
            ${esc(it.text || TEXT.noPitch)}
          </div>`).join('')}</div>
        ${nameTags(c.voters, p => H.inbox[p] != null)}`;
    }
    case 'results': {
      const scored = c.kind === 'r1' || c.kind === 'finale';
      const rows = c.items.map((it, i) => ({ it, r: c.results[i] }))
        .sort((a, b) => scored ? (b.r.points - a.r.points) || (b.r.votes - a.r.votes) : b.r.votes - a.r.votes);
      const best = rows.length ? (scored ? rows[0].r.points : rows[0].r.votes) : 0;
      const head = c.kind === 'ht' ? c.subject : c.kind === 'r1' ? TEXT.intros.round1.name : c.kind === 'tb' ? TEXT.intros.tiebreaker.name : TEXT.intros.finale.name;
      return `
        <div class="outline headline mid offset-l">${esc(head)}</div>
        <div class="bit-grid">${rows.map(({ it, r }, i) => `
          <div class="card bit ${it.text ? '' : 'blank'} ${tilt(i)} ${best > 0 && (scored ? r.points : r.votes) === best ? 'top' : ''} fade-in">
            ${c.kind === 'r1' ? `<span class="label">${esc(promptOf(it.promptIdx).label)}</span>` : ''}
            ${esc(it.text || TEXT.noPitch)}
            <div><span class="author">${esc(G.names[it.pid])}</span></div>
            ${r.sweep ? `<div><span class="sweep">${esc(TEXT.sweepCallout)}</span></div>` : ''}
            <span class="score">${scored ? esc(TEXT.ui.points(r.points)) : esc(TEXT.ui.votes(r.votes))}</span>
          </div>`).join('')}</div>`;
    }
    case 'scoreboard':
      return `
        <div class="outline headline mid offset-l">${esc(TEXT.ui.scores)}</div>
        ${scoreList(sortedByScore())}`;
    case 'finalePick':
      return `
        <div class="card intro-card tape tilt-a fade-in">${esc(TEXT.finalePickLine)}</div>
        <div class="outline winner-name fade-in">${esc(G.names[G.fp.chooser])}</div>
        <div class="outline headline small offset-r">${esc(TEXT.ui.choosing)}</div>`;
    case 'winner':
      return `
        <div class="lobby-grid">
          <div style="display:flex;flex-direction:column;gap:2rem">
            <div class="card intro-card tape tilt-b">${esc(G.winnerHow === 'random' ? TEXT.randomWinner : TEXT.winnerLine)}</div>
            <div class="outline winner-name fade-in">${esc(G.names[G.winner])}</div>
            <div><button class="btn big" data-act="again">${esc(TEXT.buttons.playAgain)}</button></div>
          </div>
          ${scoreList(finalOrder())}
        </div>`;
  }
  return '';
}

function scoreList(order) {
  const G = H.G;
  return `<div class="scores">${order.map((p, i) => `
    <div class="score-row ${i === 0 ? 'first' : ''} fade-in" style="animation-delay:${i * 60}ms">
      <span class="rank">${i + 1}.</span><span>${esc(G.names[p])}</span><span>${G.scores[p]}</span>
    </div>`).join('')}</div>`;
}

function testPanel() {
  const G = H.G;
  if (!H.testOpen) return `<div class="test-panel closed"><h4 data-act="toggle-test">Test mode ▸</h4></div>`;
  const bots = Object.keys(H.players).filter(isBot).length;
  const inLobby = ['lobby', 'winner'].includes(G.phase);
  return `
    <div class="test-panel">
      <h4 data-act="toggle-test"><span>Test mode</span><span>▾</span></h4>
      <div class="row">Bots: ${bots}
        <button data-act="bot-add" ${inLobby ? '' : 'disabled'}>+ Bot</button>
        <button data-act="bot-clear" ${inLobby && bots ? '' : 'disabled'}>Remove bots</button></div>
      <div class="row"><button data-act="fast" class="${G.settings.fast ? 'on' : ''}">Fast timers (10s): ${G.settings.fast ? 'ON' : 'off'}</button></div>
      <div class="row">Halftime:
        <select data-change="mode">
          <option value="" ${!G.settings.forceMode ? 'selected' : ''}>Random</option>
          <option value="fixit" ${G.settings.forceMode === 'fixit' ? 'selected' : ''}>Fix It</option>
          <option value="gueststar" ${G.settings.forceMode === 'gueststar' ? 'selected' : ''}>Guest Star</option>
        </select></div>
      <div class="row"><button data-act="tie" class="${G.settings.forceTie ? 'on' : ''}">Force a tie after finale: ${G.settings.forceTie ? 'ON' : 'off'}</button></div>
      <div class="row">Skip to:
        <button data-act="skip-ht">Halftime</button>
        <button data-act="skip-finale">Finale</button>
        <button data-act="skip-tb">Tiebreaker</button></div>
      <div class="row"><button data-act="end-step" ${G.deadline ? '' : 'disabled'}>End this step now</button>
        <button data-act="close-room">Close room</button></div>
      <p class="note">Phase: ${esc(G.phase)}${G.cur ? ' (' + esc(G.cur.kind) + ')' : ''} · Game ${G.gameNo}</p>
    </div>`;
}

/* =========================================================
   PHONE
   ========================================================= */
const P = { code: null, pid: null, name: null, view: null, viewStr: null, picks: [], picksStep: null, sentStep: null, draft: '', draftStep: null, autoSent: null, lastStepKey: '' };

async function phoneStartFromLink(code) {
  const saved = readJSON('gybt_player');
  if (saved && saved.code === code && saved.pid) {
    try {
      const s = await room(code).child('players/' + saved.pid).once('value');
      if (s.exists()) return phoneConnect(code, saved.pid, s.val().name);
    } catch (e) { /* show the form */ }
  }
  renderJoin(code, saved && saved.name ? saved.name : '');
}

async function phoneJoin(codeRaw, nameRaw) {
  const code = String(codeRaw || '').trim().toUpperCase();
  const name = String(nameRaw || '').replace(/\s+/g, ' ').trim().slice(0, CFG.maxNameLength);
  if (!/^[A-Z]{4}$/.test(code)) throw new Error(TEXT.ui.errCode);
  if (!name) throw new Error(TEXT.ui.errName);

  let meta;
  try { meta = await room(code).child('meta').once('value'); }
  catch (e) { throw new Error(TEXT.ui.errConnect); }
  if (!meta.exists()) throw new Error(TEXT.ui.errNoRoom);

  const [ps, ss] = await Promise.all([room(code).child('players').once('value'), room(code).child('state').once('value')]);
  const players = ps.val() || {};
  const state = ss.val() || { phase: 'lobby' };

  // Same name = same player (rejoining after a locked phone or a closed tab)
  let pid = Object.keys(players).find(k => (players[k].name || '').toLowerCase() === name.toLowerCase());
  if (pid && players[pid].isBot) throw new Error(TEXT.ui.errNameBot);
  if (!pid) {
    if (!['lobby', 'winner'].includes(state.phase)) throw new Error(TEXT.ui.errInProgress);
    const live = Object.values(players).filter(p => p.isBot || p.connected !== false).length;
    if (live >= CFG.maxPlayers) throw new Error(TEXT.ui.errFull);
    pid = 'p' + rid();
    await room(code).child('players/' + pid).set({ name, joinedAt: TS, connected: true });
  }
  localStorage.setItem('gybt_player', JSON.stringify({ code, pid, name }));
  phoneConnect(code, pid, name);
}

function phoneConnect(code, pid, name) {
  P.code = code; P.pid = pid; P.name = name;
  if (!location.search.includes('room=')) history.replaceState(null, '', location.pathname + '?room=' + code);
  const me = room(code).child('players/' + pid);
  db.ref('.info/connected').on('value', s => {
    if (s.val() === true) {
      me.child('connected').onDisconnect().set(false);
      me.child('connected').set(true);
    }
  });
  room(code).child('views/' + pid).on('value', s => {
    const str = s.val();
    if (str === P.viewStr) return;
    P.viewStr = str;
    try { P.view = str ? JSON.parse(str) : null; } catch (e) { P.view = null; }
    phoneRender();
  });
  setInterval(phoneTick, 250);
  phoneRender();
}

function phoneSend(value) {
  const v = P.view;
  if (!v || !v.stepId) return;
  room(P.code).child(`inbox/${v.stepId}/${P.pid}`).set(value);
  P.sentStep = v.stepId;
  phoneRender();
}

function phoneRender() {
  const v = P.view || { screen: 'lobby', stepId: 'none' };
  const stepKey = v.stepId + '|' + v.screen;
  const animate = stepKey !== P.lastStepKey;
  P.lastStepKey = stepKey;
  if (P.picksStep !== v.stepId) { P.picks = []; P.picksStep = v.stepId; }

  const locked = v.done || P.sentStep === v.stepId;
  const timed = ['pick', 'finalePick', 'write', 'vote'].includes(v.screen) && v.deadline && !locked;
  const left = timed ? secsLeft(v.deadline) : 0;
  const top = `
    <div class="phone-top">
      <div class="me">${esc(P.name)}</div>
      ${timed ? `<div class="mini-timer ${left <= 5 ? 'low' : ''}" id="phoneTimer">${left}</div>` : ''}
    </div>`;

  let body;
  if (locked && ['pick', 'finalePick', 'write', 'vote'].includes(v.screen)) {
    body = `<div class="phone-main center"><div class="outline say fade-in">${esc(TEXT.phoneLockedIn)}</div></div>`;
  } else switch (v.screen) {
    case 'pick':
    case 'finalePick': {
      const head = v.screen === 'pick'
        ? `<div class="outline say small">${esc(TEXT.ui.pickFor)}</div><div class="outline say">${esc(v.forName)}</div>`
        : `<div class="outline say small">${esc(TEXT.ui.yourFinalePick)}</div>`;
      body = `
        <div class="phone-main">
          ${head}
          ${v.options.map((o, i) => `
            <button class="card option ${tilt(i)} fade-in" data-act="choose" data-i="${i}">
              <span class="label">${esc(o.label)}</span>${esc(o.text)}
            </button>`).join('')}
        </div>`;
      break;
    }
    case 'write': {
      const draft = P.draftStep === v.stepId ? P.draft : '';
      body = `
        <div class="phone-main">
          <div class="outline heading">${esc(v.heading)}</div>
          ${v.kind === 'ht' ? '' : `<div class="card prompt tape tilt-c fade-in">${esc(v.prompt)}</div>`}
          ${v.kind === 'ht' ? `<div class="outline say">${esc(v.prompt)}</div>` : ''}
          <textarea class="input" id="bitIn" maxlength="${v.maxLen}" rows="5">${esc(draft)}</textarea>
          <div class="counter" id="bitCount">${draft.length} / ${v.maxLen}</div>
          <button class="btn big block" data-act="submit-bit">${esc(TEXT.buttons.submit)}</button>
        </div>`;
      break;
    }
    case 'vote': {
      const ranked = v.picks > 1;
      body = `
        <div class="phone-main">
          <div class="outline say small">${esc(ranked ? TEXT.ui.voteRanked(v.picks) : TEXT.ui.voteOne)}</div>
          ${v.bits.map((b, i) => {
            const rank = P.picks.indexOf(b.n);
            const cls = ['card', 'vote-item', tilt(i)];
            if (b.mine) cls.push('mine');
            if (b.blank) cls.push('blank');
            if (rank >= 0) cls.push('chosen');
            return `
              <button class="${cls.join(' ')}" data-act="vote-tap" data-n="${b.n}" ${b.mine || b.blank ? 'disabled' : ''}>
                <span class="num" style="position:absolute;left:0.5em;top:0.6em;font-family:var(--title);font-weight:400">${b.n}</span>
                ${b.label ? `<span class="label" style="display:block;font-family:var(--title);font-weight:400;font-size:0.8em">${esc(b.label)}</span>` : ''}
                ${esc(b.text || TEXT.noPitch)}
                ${rank >= 0 && ranked ? `<span class="rank-badge">${rank + 1}</span>` : ''}
              </button>`;
          }).join('')}
          <button class="btn big block" data-act="submit-vote" ${P.picks.length === v.picks ? '' : 'disabled'}>${esc(TEXT.buttons.vote)}</button>
        </div>`;
      break;
    }
    case 'end':
      body = `
        <div class="phone-main center">
          <div class="outline place fade-in">#${v.place}</div>
          <div class="outline say small">${v.score} ${esc(TEXT.ui.pts)}</div>
        </div>`;
      break;
    case 'watch':
      body = `<div class="phone-main center"><div class="outline say fade-in">${esc(TEXT.phoneEyesUp)}</div></div>`;
      break;
    default:
      body = `<div class="phone-main center"><div class="outline say fade-in">${esc(TEXT.phoneJoined)}</div>
              <div class="code-label" style="margin-top:1.5rem">${esc(TEXT.ui.roomCode)} <b>${esc(P.code)}</b></div></div>`;
  }

  $app.innerHTML = `<div class="phone ${animate ? 'animate' : ''}">${top}${body}</div>`;

  const ta = document.getElementById('bitIn');
  if (ta) {
    ta.addEventListener('input', () => {
      P.draft = ta.value; P.draftStep = v.stepId;
      const cnt = document.getElementById('bitCount');
      if (cnt) cnt.textContent = `${ta.value.length} / ${v.maxLen}`;
    });
    if (animate) setTimeout(() => ta.focus(), 50);
  }
}

function phoneTick() {
  const v = P.view;
  if (!v || !v.deadline) return;
  const el = document.getElementById('phoneTimer');
  const left = secsLeft(v.deadline);
  if (el) { if (el.textContent !== String(left)) el.textContent = left; el.classList.toggle('low', left <= 5); }
  // Time's up: send whatever is typed so a half-written pitch still counts
  if (v.screen === 'write' && !v.done && P.sentStep !== v.stepId && P.autoSent !== v.stepId &&
      v.deadline - now() <= 400 && P.draftStep === v.stepId && cleanText(P.draft)) {
    P.autoSent = v.stepId;
    phoneSend(cleanText(P.draft));
  }
}

function phoneAct(act, el) {
  const v = P.view;
  if (!v) return;
  if (act === 'choose') phoneSend(Number(el.dataset.i));
  else if (act === 'submit-bit') {
    const ta = document.getElementById('bitIn');
    const text = cleanText(ta ? ta.value : '');
    if (!text) { if (ta) ta.focus(); return; }
    P.draft = text; P.draftStep = v.stepId;
    phoneSend(text);
  } else if (act === 'vote-tap') {
    const n = Number(el.dataset.n);
    const i = P.picks.indexOf(n);
    if (i >= 0) P.picks.splice(i, 1);
    else if (v.picks === 1) P.picks = [n];
    else if (P.picks.length < v.picks) P.picks.push(n);
    phoneRender();
  } else if (act === 'submit-vote') {
    if (P.picks.length !== v.picks) return;
    phoneSend(JSON.stringify(P.picks));
  }
}

/* =========================================================
   CLICKS
   ========================================================= */
$app.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;

  if (act === 'host') {
    el.disabled = true;
    try { await hostCreate(); }
    catch (err) { console.error(err); el.disabled = false; alert(TEXT.ui.errConnect); }
    return;
  }
  if (act === 'show-join') return renderJoin();

  if (H.G) {
    if (act === 'start') return startGame();
    if (act === 'again') return playAgain();
    if (act === 'next') { if (H.G.deadline) H.G.deadline = now() - 1; return; }
    if (TEST) return testAct(act, el);
    return;
  }
  if (P.pid) phoneAct(act, el);
});

$app.addEventListener('change', e => {
  const el = e.target.closest('[data-change]');
  if (!el || !H.G || !TEST) return;
  if (el.dataset.change === 'mode') {
    H.G.settings.forceMode = el.value || null;
    save();
  }
});

boot();
})();
