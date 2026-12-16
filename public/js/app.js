// OUTPLAYED client: board, live event stream, voice, transcript, inspector, reports.
import { Chessground } from '/vendor/chessground/chessground.js';
import { Chess } from '/vendor/chess.js/chess.js';
import { streamEvents, getJson, postJson, setStatelessHooks } from './api.js';
import * as store from './store.js';
import { Voice } from './voice.js';
import { renderInspector, renderReview, renderReport, esc } from './views.js';
import { mountTeachBoards } from './teachboard.js';

const $ = (id) => document.getElementById(id);
const COLOR = { w: 'white', b: 'black' };
const TRASH = ['Coach', 'Friendly rival', 'Trash talker', 'Ruthless'];
const STRENGTH_DESC = {
  club: 'Strong club player: decent moves with real inaccuracies',
  master: 'Master: solid, with the occasional slip',
  gm: 'Human GM: strong, not always the engine move, rare inaccuracies',
  engine: 'Full engine strength: the top move every time',
};
const ANN = { blunder: '??', mistake: '?', inaccuracy: '?!', great: '!', brilliant: '!!' };
const KIND = { intro: 'Pre-game', reaction: 'Reaction', move: 'His move', answer: 'Answer', gameover: 'Game over', review: 'Review', resign: 'Resigns', lesson: 'Lesson' };
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const S = {
  game: null, chess: new Chess(), cg: null,
  moves: [], decisions: [], humanMoves: {}, objectives: [], latency: [], transcript: [],
  clientLat: {}, speech: new Map(), teachBoards: [], pending: null, lessonShown: new Set(),
  moveChain: Promise.resolve(), ctrl: new AbortController(),
  thinking: null, inspOpen: false, inspTab: 'decision', inspPly: null, inspFollow: true,
  lastSpoken: null, reviewShown: false,
  stateless: false, streaming: 0, resyncPending: false,
  // live coaching card: which ply's "afraid of" hint is revealed, which rows are expanded, the safety check in progress
  coach: { revealPly: null, revealed: null, open: new Set() }, checking: false, safety: null,
  // the engine half of the Read (his threat, what he fears) per ply; it streams in before his decision record
  reads: {},
};

// ---------------- voice ----------------
const voice = new Voice({
  onSpeaking: (on) => { $('avatar').classList.toggle('speaking', on); $('wave').classList.toggle('on', on); },
  onFirstAudio: (item, t) => {
    const p = S.pending;
    if (p && item.ply >= p.ply && p.firstAudio == null && item.kind !== 'intro') { p.firstAudio = t - p.t0; renderLatency(); }
  },
  onUnavailable: (msg) => { const w = $('voice-warn'); w.hidden = false; w.textContent = msg; },
});

// ---------------- board ----------------
function legalDests() {
  const dests = new Map();
  for (const m of S.chess.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    dests.get(m.from).push(m.to);
  }
  return dests;
}
const active = () => S.game && S.game.status === 'active';
const humansTurn = () => active() && S.chess.turn() === S.game.humanColor;
const canMoveNow = () => humansTurn() && !S.intentPending && !S.checking && !S.safety;

function syncBoard() {
  const last = S.moves.at(-1);
  const hc = S.game ? COLOR[S.game.humanColor] : 'white';
  S.cg.set({
    fen: S.chess.fen(),
    orientation: hc,
    // while Voss is still recording his plan the board behaves as if it were his turn (premoves allowed)
    turnColor: S.intentPending && S.game ? COLOR[S.game.aiColor] : COLOR[S.chess.turn()],
    lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined,
    check: S.chess.inCheck() ? COLOR[S.chess.turn()] : false,
    movable: { color: active() ? hc : undefined, dests: canMoveNow() ? legalDests() : new Map() },
    premovable: { enabled: active() },
  });
  renderMaterial();
  renderCoach();
}

function initBoard() {
  S.cg = Chessground($('board'), {
    fen: S.chess.fen(),
    animation: { enabled: true, duration: 220 },
    highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, color: undefined, events: { after: onUserMove } },
    premovable: { enabled: true, showDests: true },
    draggable: { showGhost: true },
    drawable: { enabled: true, visible: true },
    coordinates: true,
  });
  // Chessground caches the board's screen position and only re-measures on scroll / window resize.
  // Content above the board changes height (config banner, Voss's caption, mobile toolbars), which moves the
  // board without either event, so taps would land on the wrong square. Re-measure at the start of every press;
  // pointerdown fires before the touchstart / mousedown chessground listens to.
  $('board').addEventListener('pointerdown', () => S.cg.state.dom?.bounds?.clear?.(), { capture: true });
}

async function onUserMove(orig, dest, meta) {
  const piece = S.chess.get(orig);
  let promotion;
  if (piece?.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
    promotion = meta?.premove ? 'q' : await askPromotion();
    if (!promotion) { syncBoard(); return; }
  }
  // Safety check: the engine looks at the move before it is sent (premoves are not checked).
  if (!meta?.premove && $('safety-on').checked && S.game) {
    const res = await checkMove(orig, dest, promotion);
    if (res?.warn) {
      S.safety = { from: orig, to: dest, promotion, ...res, showReply: false };
      renderCoach();
      return;
    }
  }
  sendMove(orig, dest, promotion);
}

async function checkMove(from, to, promotion) {
  S.checking = true;
  S.cg.set({ movable: { dests: new Map() } }); // keep the piece where it was dropped, block other moves
  renderCoach();
  const id = S.game.id;
  const ctrl = S.ctrl;
  try {
    // stateless: the browser's copy of the game must include Voss's last move first
    const work = S.moveChain.then(() => postJson(`/api/game/${id}/check`, { from, to, promotion }));
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 6000));
    const res = await Promise.race([work, timeout]);
    return ctrl.signal.aborted ? null : res;
  } catch { return null; } finally {
    S.checking = false;
  }
}

function resolveSafety(play) {
  const s = S.safety;
  S.safety = null;
  if (!s) return;
  if (play) sendMove(s.from, s.to, s.promotion);
  else syncBoard();
}

function askPromotion() {
  const dlg = $('dlg-promo');
  return new Promise((resolve) => {
    dlg.returnValue = '';
    dlg.addEventListener('close', () => resolve(dlg.returnValue || null), { once: true });
    dlg.showModal();
  });
}

function sendMove(from, to, promotion) {
  let mv;
  try { mv = S.chess.move({ from, to, promotion }); } catch { syncBoard(); return; }
  const ply = S.moves.length + 1;
  S.moves.push({ ply, san: mv.san, uci: from + to + (promotion || ''), color: mv.color, by: 'human', label: moveLabel(mv, ply) });
  syncBoard();
  renderMoves();
  voice.dropStale(ply);
  S.pending = { ply, t0: performance.now() };
  S.clientLat[ply] = S.pending;
  renderLatency();
  setStatus('Voss is looking at your move…', 'busy');
  const id = S.game.id;
  S.moveChain = S.moveChain.then(() => run(`/api/game/${id}/move`, { from, to, promotion }));
}

function moveLabel(mv, ply) {
  // fullmove number from the FEN before the move
  const before = new Chess(mv.before);
  const n = before.moveNumber();
  return mv.color === 'w' ? `${n}.${mv.san}` : `${n}...${mv.san}`;
}

// ---------------- streaming ----------------
async function run(url, body) {
  const ctrl = S.ctrl;
  S.streaming++;
  try {
    await streamEvents(url, body, (ev) => { if (!ctrl.signal.aborted) handle(ev); }, { signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) return;
    sysMsg(`Error: ${e.message}`, true);
    S.resyncPending = true;
  } finally {
    S.streaming--;
    if (S.resyncPending && !S.streaming && !ctrl.signal.aborted) { S.resyncPending = false; resync(); }
  }
}

// Current game state from the server (stateless servers compute it from the browser's stored copy).
function fetchState(id) {
  return S.stateless ? postJson(`/api/game/${id}/state`, {}) : getJson(`/api/game/${id}`);
}

async function resync() {
  if (!S.game) return;
  // stateless: the updated record arrives at the end of the stream, so reload once every stream has finished
  if (S.stateless && S.streaming) { S.resyncPending = true; return; }
  try { loadState(await fetchState(S.game.id)); } catch {}
}

// ---------------- stateless servers: the browser keeps the games ----------------
function requestContext(url) {
  if (!S.stateless) return null;
  const m = url.match(/^\/api\/game\/([^/]+)\//);
  if (m) { const id = decodeURIComponent(m[1]); return { game: store.get(id), history: store.history(id) }; }
  if (/^\/api\/(game\/new|profile|report)/.test(url)) return { history: store.history() };
  return null;
}

function onSync(rec) {
  const saved = store.put(rec, (r) => { if (S.game?.id === r.id && S.game.trash != null) r.trash = S.game.trash; });
  if (saved && S.game?.id === saved.id) { S.objectives = saved.objectives || S.objectives; refreshInspector(); }
}

function handle(ev) {
  switch (ev.type) {
    case 'game': loadState(ev.state); break;
    case 'move': onMoveEvent(ev); break;
    case 'analysis': onAnalysis(ev); break;
    case 'speech_start': S.speech.set(ev.id, { kind: ev.kind, ply: ev.ply, el: null, parts: [] }); break;
    case 'speech_part': onSpeechPart(ev); break;
    case 'speech_end': onSpeechEnd(ev); break;
    case 'decision': onDecision(ev.decision); break;
    case 'thinking': onThinking(ev.stage); break;
    case 'threat': {
      (S.reads[ev.ply] ||= {}).threat = ev.threat;
      const p = S.pending;
      if (p && p.read == null && ev.ply === p.ply + 1) { p.read = performance.now() - p.t0; renderLatency(); }
      const d = S.decisions.find((x) => x.ply === ev.ply);
      if (d) { d.threat = ev.threat; refreshInspector(); }
      renderCoach();
      break;
    }
    case 'fear': (S.reads[ev.ply] ||= {}).fear = ev.fear; renderCoach(); break;
    case 'latency': S.latency.push(ev.latency); renderLatency(); refreshInspector(); break;
    case 'game_over': onGameOver(ev); break;
    case 'review': onReview(ev.review); break;
    case 'question': addBubble({ speaker: 'human', kind: 'question', text: ev.entry.text }); break;
    case 'error': sysMsg(`Server: ${ev.message}`, true); resync(); break;
    default: break;
  }
}

function onMoveEvent(ev) {
  if (ev.by === 'human') {
    const local = S.moves.find((m) => m.ply === ev.ply);
    if (!local || local.san !== ev.san || S.chess.fen() !== ev.fen) resync();
    else local.label = ev.label;
    return;
  }
  // the rival's move
  try { S.chess.move({ from: ev.uci.slice(0, 2), to: ev.uci.slice(2, 4), promotion: ev.uci[4] }); } catch { resync(); return; }
  S.moves.push({ ply: ev.ply, san: ev.san, uci: ev.uci, color: COLOR[S.game.aiColor][0], by: 'ai', label: ev.label });
  S.thinking = null;
  S.intentPending = !!ev.intentPending;
  $('avatar').classList.remove('thinking');
  syncBoard();
  renderMoves();
  const p = S.pending;
  if (p && p.aiMove == null && ev.ply === p.ply + 1) { p.aiMove = performance.now() - p.t0; renderLatency(); }
  if (S.intentPending) setStatus(`Voss played ${ev.san} and is noting his plan…`, 'busy');
  else if (humansTurn()) { setStatus('Your move', 'yours'); setTimeout(() => S.cg.playPremove(), 30); }
}

function onAnalysis(ev) {
  const a = ev.analysis;
  S.humanMoves[a.ply] = a;
  const p = S.clientLat[a.ply];
  if (p && p.verdict == null) { p.verdict = performance.now() - p.t0; renderLatency(); }
  if (p && p.firstText == null && a.significance?.level === 'silent') { p.firstText = 'silent'; renderLatency(); }
  const lc = $('last-class');
  lc.className = `last-class cls-${a.classification}`;
  lc.textContent = `${a.label}: ${a.classLabel}${ev.final ? '' : ' …'}`;
  lc.title = a.isBest ? 'Engine top choice' : `Engine preferred ${a.bestSan} (${a.bestLine}); cost ${a.cpLoss} cp`;
  if (ev.final || ['blunder', 'brilliant', 'great'].includes(a.classification)) {
    if (!S.toasted?.has(a.ply) && ['blunder', 'mistake', 'brilliant', 'great'].includes(a.classification)) {
      (S.toasted ||= new Set()).add(a.ply);
      toast(a.classLabel, a.classification);
    }
  }
  const ev2 = S.game && { ply: a.ply, cpWhite: S.game.humanColor === 'w' ? a.playedCpHuman : -a.playedCpHuman };
  if (ev2) setEval(ev2.cpWhite);
  renderMoves();
  refreshInspector();
  renderCoach();
}

function onThinking(stage) {
  S.thinking = stage;
  $('avatar').classList.add('thinking');
  const text = { engine: 'Voss is calculating…', llm: 'Voss is weighing his options…', review: 'Voss is writing up your game…' }[stage] || 'Voss is thinking…';
  setStatus(text, 'busy');
  $('mood').textContent = stage === 'review' ? 'Reviewing' : 'Thinking';
}

function onDecision(d) {
  const i = S.decisions.findIndex((x) => x.ply === d.ply);
  if (i >= 0) S.decisions[i] = d; else S.decisions.push(d);
  if (S.intentPending && S.moves.at(-1)?.ply === d.ply) {
    S.intentPending = false;
    syncBoard();
    if (humansTurn()) { setStatus('Your move', 'yours'); setTimeout(() => S.cg.playPremove(), 30); }
  }
  setEval(S.game.aiColor === 'w' ? d.evalCp : -d.evalCp);
  setMood(d.evalCp);
  // the lesson arrives with the completed record, after the move commentary has been spoken
  if (d.complete !== false && d.lesson?.teach && !S.lessonShown.has(d.ply)) { S.lessonShown.add(d.ply); addLesson(d.lesson); }
  // objectives are part of the decision's intent; keep a local copy for the inspector
  refreshObjectives();
  if (S.inspFollow) S.inspPly = d.ply;
  refreshInspector();
  renderCoach();
}

async function refreshObjectives() {
  if (!S.game || S.stateless) return; // stateless: objectives arrive with the synced record
  try { const st = await fetchState(S.game.id); S.objectives = st.objectives; refreshInspector(); } catch {}
}

// ---------------- speech + transcript ----------------
function onSpeechPart(ev) {
  let s = S.speech.get(ev.id);
  if (!s) { s = { kind: ev.kind, ply: ev.ply, el: null, parts: [] }; S.speech.set(ev.id, s); }
  if (!s.el) {
    s.el = addBubble({ speaker: 'ai', kind: ev.kind, ply: ev.ply, text: '', live: true });
    const p = S.pending;
    if (p && ev.ply >= p.ply && p.firstText == null && ev.kind !== 'intro') { p.firstText = performance.now() - p.t0; renderLatency(); }
  }
  s.parts.push(ev.text);
  s.el.querySelector('.text').textContent = s.parts.join(' ');
  $('caption').textContent = `“${ev.text}”`;
  scrollTranscript();
  voice.enqueue({ id: ev.id, ply: ev.ply, kind: ev.kind, text: ev.text });
}

function onSpeechEnd(ev) {
  const s = S.speech.get(ev.id);
  if (ev.error && !(s && s.el)) { sysMsg(`Voss could not speak (${ev.error.slice(0, 160)})`, true); return; }
  if (!s?.el) return;
  s.el.classList.remove('now');
  s.el.querySelector('.text').classList.remove('typing');
  finalizeBubble(s.el, ev.text || s.parts.join(' '), ev.verification);
  S.lastSpoken = ev.text || s.parts.join(' ');
}

function addBubble({ speaker, kind, ply, text, live = false, verification = null, category }) {
  const tr = $('transcript');
  tr.querySelector('.empty')?.remove();
  const el = document.createElement('div');
  el.className = `msg ${speaker === 'human' ? 'human' : kind === 'lesson' ? 'lesson' : 'ai'}${live ? ' now' : ''}`;
  const moveLbl = ply ? S.moves.find((m) => m.ply === ply)?.label : null;
  const kindName = speaker === 'human' ? 'You asked' : KIND[kind] || kind;
  el.innerHTML = `<div class="meta"><span class="kind">${esc(kindName)}</span>${moveLbl && speaker !== 'human' && kind !== 'intro' ? `<span>${esc(moveLbl)}</span>` : ''}${category ? `<span>${esc(category.replace(/_/g, ' '))}</span>` : ''}</div><div class="text${live ? ' typing' : ''}"></div>`;
  el.querySelector('.text').textContent = text;
  tr.appendChild(el);
  if (!live && speaker === 'ai') finalizeBubble(el, text, verification);
  scrollTranscript();
  return el;
}

function finalizeBubble(el, text, verification) {
  const meta = el.querySelector('.meta');
  if (verification) {
    const checks = verification.checks || [];
    const removed = verification.removed || [];
    const span = document.createElement('span');
    span.className = `ver${removed.length ? ' warn' : ''}`;
    if (removed.length) {
      span.textContent = `⚠ ${removed.length} unverifiable sentence${removed.length > 1 ? 's' : ''} withheld`;
      span.title = removed.map((r) => `"${r.sentence}" — unverified: ${r.bad.join(', ')}`).join('\n');
    } else if (checks.length) {
      span.textContent = `✓ ${checks.length} claim${checks.length > 1 ? 's' : ''} verified`;
      span.title = checks.map((c) => `${c.token}: ${c.via}`).join('\n');
    }
    if (span.textContent) meta.appendChild(span);
  }
  const btn = document.createElement('button');
  btn.className = 'replay'; btn.title = 'Replay'; btn.textContent = '↻';
  btn.onclick = () => voice.replay(text);
  meta.appendChild(btn);
}

function addLesson(lesson) {
  addBubble({ speaker: 'system', kind: 'lesson', text: `${lesson.concept} — ${lesson.takeaway}`, category: lesson.category });
}

function sysMsg(text, err = false) {
  const tr = $('transcript');
  tr.querySelector('.empty')?.remove();
  const el = document.createElement('div');
  el.className = `msg ${err ? 'err' : 'sys'}`;
  el.textContent = text;
  tr.appendChild(el);
  scrollTranscript();
}
const scrollTranscript = () => { const t = $('transcript'); t.scrollTop = t.scrollHeight; };

// ---------------- state ----------------
function loadState(st) {
  S.game = st;
  S.intentPending = false;
  S.chess = new Chess(st.startFen);
  S.moves = [];
  for (const m of st.moves) {
    S.chess.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] });
    S.moves.push({ ...m });
  }
  S.decisions = st.decisions || [];
  S.reads = {};
  S.humanMoves = Object.fromEntries((st.humanMoves || []).map((h) => [h.ply, h]));
  S.objectives = st.objectives || [];
  S.latency = st.latency || [];
  S.transcript = st.transcript || [];
  $('trash').value = st.trash; $('trash-name').textContent = TRASH[st.trash];
  $('ai-color').className = `pcolor ${st.aiColor}`;
  $('human-color').className = `pcolor ${st.humanColor}`;
  $('evalbar').classList.toggle('flip', st.humanColor === 'b');
  // transcript (only rebuild if the stream has not already populated it)
  const tr = $('transcript');
  tr.innerHTML = '';
  if (!S.transcript.length) tr.innerHTML = '<div class="empty">Voss is getting ready…</div>';
  for (const t of S.transcript) {
    if (t.speaker === 'system' && t.kind === 'lesson') { S.lessonShown.add(t.ply); addBubble({ speaker: 'system', kind: 'lesson', text: t.text, category: t.category }); }
    else addBubble({ speaker: t.speaker, kind: t.kind, ply: t.ply, text: t.text, verification: t.verification });
  }
  const ev = st.evals?.at(-1);
  setEval(ev ? ev.cpWhite : 0);
  const lastDec = S.decisions.at(-1);
  if (lastDec) setMood(lastDec.evalCp); else { $('mood').textContent = 'Ready'; }
  $('gameover').hidden = true;
  syncBoard();
  renderMoves();
  if (st.status === 'over') showGameOver({ result: st.result, termination: st.termination });
  else setStatus(humansTurn() ? 'Your move' : 'Voss to move', humansTurn() ? 'yours' : 'busy');
  S.inspPly = lastDec?.ply ?? null;
  refreshInspector();
}

function renderMoves() {
  const el = $('moves');
  el.innerHTML = '';
  if (!S.moves.length) return;
  let row = null;
  S.moves.forEach((m, i) => {
    const num = Number(m.label.match(/^(\d+)/)[1]);
    const isWhite = m.color === 'w';
    if (isWhite || i === 0) {
      row = { n: num };
      el.insertAdjacentHTML('beforeend', `<span class="n">${num}.</span>`);
      if (!isWhite) el.insertAdjacentHTML('beforeend', '<span class="m">…</span>');
    }
    const a = S.humanMoves[m.ply];
    const ann = a ? ANN[a.classification] || '' : '';
    const cls = a ? `ann-${a.classification}` : '';
    const title = a ? `${a.classLabel}${a.isBest ? '' : ` — engine preferred ${a.bestSan}`}` : m.by === 'ai' ? 'Voss' : '';
    el.insertAdjacentHTML('beforeend', `<span class="m${i === S.moves.length - 1 ? ' last' : ''}" title="${esc(title)}">${esc(m.san)}${ann ? `<sup class="${cls}">${ann}</sup>` : ''}</span>`);
  });
  // the list is a grid on wide screens and a single swipeable line on phones: follow the latest move either way
  el.parentElement.scrollTop = el.parentElement.scrollHeight;
  el.parentElement.scrollLeft = el.parentElement.scrollWidth;
}

function renderMaterial() {
  const sum = { w: 0, b: 0 };
  for (const row of S.chess.board()) for (const sq of row) if (sq) sum[sq.color] += VALUES[sq.type];
  const diff = sum.w - sum.b;
  if (!S.game) return;
  const ai = S.game.aiColor, hu = S.game.humanColor;
  const adv = (c) => { const d = c === 'w' ? diff : -diff; return d > 0 ? `+${d}` : ''; };
  $('mat-top').textContent = adv(ai);
  $('mat-bottom').textContent = adv(hu);
}

function winChance(cp) { return 2 / (1 + Math.exp(-0.00368208 * cp)) - 1; }
function setEval(cpWhite) {
  const pct = 50 + 50 * winChance(Math.max(-1500, Math.min(1500, cpWhite)));
  $('eval-fill').style.height = `${pct}%`;
  const a = Math.abs(cpWhite);
  $('eval-num').textContent = a >= 9000 ? `M${Math.max(1, Math.round((10000 - a) / 10))}` : (Math.abs(cpWhite / 100)).toFixed(1);
  $('evalbar').title = `Engine evaluation (White's view): ${cpWhite >= 0 ? '+' : ''}${(cpWhite / 100).toFixed(2)}`;
}

function setMood(cpAi) {
  $('avatar').classList.remove('thinking');
  let mood = 'Focused', color = '#8a93a8';
  if (cpAi >= 600) { mood = 'Smelling blood'; color = '#fb5a78'; }
  else if (cpAi >= 150) { mood = 'Pressing'; color = '#fbbf24'; }
  else if (cpAi <= -600) { mood = 'In real trouble'; color = '#22d3ee'; }
  else if (cpAi <= -150) { mood = 'Uncomfortable'; color = '#5b8cff'; }
  $('mood').textContent = mood;
  $('mood-dot').style.background = color;
  $('mood-dot').style.color = color;
}

function setStatus(text, cls = '') {
  $('status').className = `status ${cls}`;
  $('status-text').textContent = text;
}

function renderLatency() {
  const p = S.pending;
  const el = $('lat');
  if (!p) { el.innerHTML = ''; return; }
  const f = (ms) => (ms == null ? '…' : `${(ms / 1000).toFixed(1)}s`);
  const srv = S.latency.find((l) => l.ply === p.ply);
  const chips = [
    ['verdict', p.verdict],
    ['first words', p.firstText],
    ['first audio', voice.muted || !voice.available ? 'off' : p.firstAudio],
    ['his move', p.aiMove],
    ['his threat', p.read],
  ];
  el.innerHTML = chips.map(([k, v]) => `<span title="time from your move">${k} ${typeof v === 'string' ? v : f(v)}</span>`).join('')
    + (srv?.deliberationMs ? `<span title="LLM deliberation time">LLM ${f(srv.deliberationMs)}</span>` : '');
}

function toast(text, cls) {
  const t = document.createElement('div');
  t.className = `class-toast cls-${cls}`;
  t.textContent = text;
  $('toast-layer').appendChild(t);
  setTimeout(() => t.remove(), 1900);
}

// ---------------- live coaching (under the board) ----------------
// The few things a player needs to decide right now, all engine-verified: his threat, what he is afraid of,
// his plan and where it is weak, a safety check on the move, then one sentence on the move just played.
const sentence = (t) => { t = String(t || '').trim().replace(/[.;:,\s]+$/, ''); return t ? `${t[0].toUpperCase()}${t.slice(1)}.` : ''; };

function sanSquares(fen, san) {
  try { const m = new Chess(fen).move(san); return { from: m.from, to: m.to }; } catch { return null; }
}

function coachState() {
  if (!S.game || S.game.status !== 'active') return null;
  if (S.safety) return { mode: 'safety' };
  if (S.checking) return { mode: 'checking' };
  // The Read shows as soon as his move is on the board, while he is still recording his plan: the engine parts
  // (threat, fear) do not wait for the LLM.
  if (humansTurn()) {
    const ply = S.moves.length;
    const d = S.decisions.find((x) => x.ply === ply) || null;
    return { mode: 'turn', ply, d, read: S.reads[ply] || {}, pending: !!S.intentPending };
  }
  const last = [...S.moves].reverse().find((m) => m.by === 'human');
  return { mode: 'wait', a: last ? S.humanMoves[last.ply] : null, label: last?.label };
}

const coachThreat = (st) => st.d?.threat || st.read?.threat || null;
// What he fears: the LLM's worry once the engine has audited it, else the engine's strongest reply (streamed with
// the move). Once revealed, the answer the player saw stays put for that turn.
function coachWorry(st) {
  if (S.coach.revealPly === st.ply && S.coach.revealed?.ply === st.ply) return S.coach.revealed.worry;
  const audited = st.d?.intent?.predictionCheck ? st.d.intent.predictions?.worry?.[0] : null;
  return audited || st.read?.fear || null;
}

function renderCoach() {
  document.body.classList.toggle('playing', !!(S.game && S.game.status === 'active'));
  const card = $('coach');
  const st = coachState();
  card.hidden = !st;
  if (!st) { applyCoachShapes(); return; }
  const body = $('coach-body');
  const title = $('coach-title');
  const row = (cls, icon, html, key) => `<${key ? `button type="button" data-row="${key}"` : 'div'} class="coach-row ${cls}${key && S.coach.open.has(key) ? ' open' : ''}"><span class="ic">${icon}</span><span class="tx">${html}</span></${key ? 'button' : 'div'}>`;
  if (st.mode === 'safety') {
    const s = S.safety;
    title.textContent = 'Safety check';
    body.innerHTML = `<div class="coach-warn">⚠ ${esc(s.sentence)}</div>
      ${s.showReply ? `<div class="coach-muted">His answer: <b>${esc(s.reply.san)}</b></div>` : ''}
      <div class="coach-actions">
        ${s.showReply ? '' : '<button type="button" class="btn ghost" data-act="show">Show his answer</button>'}
        <button type="button" class="btn primary" data-act="back">Take back</button>
        <button type="button" class="btn ghost" data-act="play">Play it anyway</button>
      </div>`;
  } else if (st.mode === 'checking') {
    title.textContent = 'Safety check';
    body.innerHTML = '<div class="coach-muted"><span class="spinner"></span>Checking your move…</div>';
  } else if (st.mode === 'wait') {
    title.textContent = st.label ? `Your move ${st.label}` : 'Voss to move';
    const fb = st.a?.feedback;
    body.innerHTML = fb ? `<div class="coach-fb ${fb.tone}">${esc(fb.text)}</div>`
      : `<div class="coach-muted">${st.a ? '' : '<span class="spinner"></span>'}${st.label ? 'Looking at your move…' : 'Voss is thinking…'}</div>`;
  } else {
    title.textContent = 'Your turn';
    const d = st.d;
    const threat = coachThreat(st);
    const rows = [];
    if (S.chess.inCheck()) rows.push(row('threat full', '⚔', '<b>You are in check.</b> Every legal move must deal with it.'));
    else if (threat?.sentence) rows.push(row(`threat full${threat.real ? '' : ' quiet'}`, '⚔', esc(threat.sentence)));
    else if (d || st.pending) rows.push(row('threat full quiet', '⚔', '<span class="k">Checking his threats…</span>'));
    const obj = d?.intent?.objectives?.[0]?.text;
    const weak = d?.intent?.predictions?.invalidated_if?.[0];
    if (obj) rows.push(row('plan', '♟', `<span class="k">His plan:</span> ${esc(sentence(obj))}${weak ? ` <span class="k">It breaks if:</span> ${esc(sentence(weak))}` : ''}`, 'plan'));
    else if (st.pending) rows.push(row('plan', '♟', '<span class="k">His plan: he is still writing it down…</span>'));
    const worry = coachWorry(st);
    if (worry) {
      if (S.coach.revealPly === st.ply) {
        const why = worry.source === 'engine' ? '' : ` ${esc(sentence(worry.why))}`;
        rows.push(row('worry', '👁', `<span class="k">He's afraid of</span> <b>${esc(worry.move)}</b>.${why}`, 'worry'));
      } else rows.push(`<button type="button" class="coach-row worry" data-act="reveal"><span class="ic">👁</span><span class="tx coach-ask">Can you see what he's afraid of?</span></button>`);
    }
    body.innerHTML = rows.join('') || '<div class="coach-muted">Your move. Look at what each of his pieces attacks before you choose.</div>';
  }
  applyCoachShapes();
}

// Arrows on the live board: his threat (red), the move he fears once revealed (green), the safety-check answer.
function applyCoachShapes() {
  if (!S.cg) return;
  const shapes = [];
  const st = coachState();
  if (st?.mode === 'safety' && S.safety.showReply) shapes.push({ orig: S.safety.reply.from, dest: S.safety.reply.to, brush: 'red' });
  if (st?.mode === 'turn') {
    const t = coachThreat(st);
    if (t?.real && t.uci && !S.chess.inCheck()) shapes.push({ orig: t.uci.slice(0, 2), dest: t.uci.slice(2, 4), brush: 'red' });
    const worry = coachWorry(st);
    if (worry && S.coach.revealPly === st.ply) {
      const m = sanSquares(S.chess.fen(), worry.move);
      if (m) shapes.push({ orig: m.from, dest: m.to, brush: 'green' });
    }
  }
  S.cg.setAutoShapes(shapes);
}

function wireCoach() {
  $('coach-body').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'reveal') {
      const st = coachState();
      S.coach.revealPly = S.moves.length;
      S.coach.revealed = st?.mode === 'turn' ? { ply: st.ply, worry: coachWorry(st) } : null;
      renderCoach();
      return;
    }
    if (act === 'show' && S.safety) { S.safety.showReply = true; renderCoach(); return; }
    if (act === 'back') { resolveSafety(false); return; }
    if (act === 'play') { resolveSafety(true); return; }
    const key = e.target.closest('[data-row]')?.dataset.row;
    if (key) { if (S.coach.open.has(key)) S.coach.open.delete(key); else S.coach.open.add(key); renderCoach(); }
  });
  const saved = localStorage.getItem('outplayed.safety');
  if (saved != null) $('safety-on').checked = saved === '1';
  $('safety-on').onchange = (e) => localStorage.setItem('outplayed.safety', e.target.checked ? '1' : '0');
}

// ---------------- game over / review ----------------
function onGameOver(ev) {
  S.game.status = 'over';
  S.game.result = ev.result;
  S.game.termination = ev.termination;
  syncBoard();
  showGameOver(ev);
}

function showGameOver({ result, termination }) {
  const g = S.game;
  const humanWon = (result === '1-0' && g.humanColor === 'w') || (result === '0-1' && g.humanColor === 'b');
  const big = result === '1/2-1/2' ? 'Draw' : humanWon ? 'You win' : 'Voss wins';
  const el = $('gameover');
  el.hidden = false;
  el.innerHTML = `<div class="box"><div class="big">${big}</div><div class="small">${esc(result || '')} · ${esc(termination || '')}</div>
    <button class="btn ghost" id="go-review">${g.review ? 'Read the review' : 'Review is being written…'}</button>
    <button class="btn primary" id="go-new">New game</button></div>`;
  $('go-new').onclick = openNewDialog;
  $('go-review').onclick = () => { if (S.game.review) openReview(S.game.review); };
  setStatus(`Game over: ${big.toLowerCase()} (${termination || result})`, '');
  $('mood').textContent = humanWon ? 'Stung' : result === '1/2-1/2' ? 'Split the point' : 'Victorious';
}

function onReview(review) {
  S.game.review = review;
  S.thinking = null;
  $('avatar').classList.remove('thinking');
  const b = $('go-review');
  if (b) b.textContent = 'Read the review';
  if (S.game.status === 'over') setStatus('Game over. Review ready.', '');
  if (!S.reviewShown) { S.reviewShown = true; openReview(review); }
}

function openReview(review) {
  $('review-body').innerHTML = renderReview(review, S);
  $('dlg-review').showModal();
}

// ---------------- inspector ----------------
function refreshInspector() {
  if (!S.inspOpen) return;
  const sel = $('insp-ply');
  const opts = S.decisions.map((d) => `<option value="${d.ply}">${esc(d.label)}</option>`).join('');
  if (sel.dataset.sig !== opts) { sel.innerHTML = opts || '<option>no decisions yet</option>'; sel.dataset.sig = opts; }
  if (S.inspPly == null && S.decisions.length) S.inspPly = S.decisions.at(-1).ply;
  if (S.inspPly != null) sel.value = String(S.inspPly);
  const body = $('insp-body');
  const scroll = body.scrollTop;
  body.innerHTML = renderInspector(S.inspTab, S, S.inspPly);
  mountTeachBoards(body, S.teachBoards);
  body.scrollTop = scroll;
  if (S.inspTab === 'player') loadProfileInto(body);
  bindArrows(body);
}

function bindArrows(root) {
  for (const el of root.querySelectorAll('[data-arrow]')) {
    el.addEventListener('mouseenter', () => {
      const [fen, san, brush] = el.dataset.arrow.split('|');
      try {
        const m = new Chess(fen).move(san);
        S.cg.setAutoShapes([{ orig: m.from, dest: m.to, brush: brush || 'paleBlue' }]);
      } catch {}
    });
    el.addEventListener('mouseleave', () => applyCoachShapes());
  }
}

async function loadProfileInto(body) {
  try {
    const prof = await postJson('/api/profile', {});
    const { renderProfile } = await import('./views.js');
    if (S.inspTab === 'player') body.innerHTML = renderProfile(prof);
  } catch (e) { body.innerHTML = `<p class="note">Could not load profile: ${esc(e.message)}</p>`; }
}

// ---------------- report ----------------
async function openReport() {
  $('dlg-report').showModal();
  const body = $('report-body');
  body.innerHTML = '<p class="note"><span class="spinner"></span>Loading…</p>';
  try {
    const r = S.stateless ? store.getReport() : await getJson('/api/report');
    body.innerHTML = r ? renderReport(r) : '<p class="note">No scouting report yet. Play a game or two, then press <b>Generate</b>. Voss only writes what the recorded evidence supports.</p>';
  } catch (e) { body.innerHTML = `<p class="note">${esc(e.message)}</p>`; }
}

async function generateReport() {
  const body = $('report-body');
  const btn = $('report-gen');
  btn.disabled = true;
  body.innerHTML = '<p class="note"><span class="spinner"></span>Voss is going through every recorded game…</p>';
  try {
    const r = await postJson('/api/report', {});
    if (S.stateless && !r.empty) store.setReport(r);
    body.innerHTML = r.empty ? `<p class="note">${esc(r.message)}</p>` : renderReport(r);
  } catch (e) { body.innerHTML = `<p class="note">Report failed: ${esc(e.message)}</p>`; }
  btn.disabled = false;
}

// ---------------- new game ----------------
function openNewDialog() {
  $('new-err').textContent = '';
  $('dlg-new').showModal();
}

async function startGame({ color, fen, strength }) {
  S.ctrl.abort();
  S.ctrl = new AbortController();
  S.moveChain = Promise.resolve();
  voice.stop();
  voice.staleBefore = -1;
  Object.assign(S, { pending: null, clientLat: {}, speech: new Map(), lessonShown: new Set(), reviewShown: false, toasted: new Set(), inspFollow: true,
    coach: { revealPly: null, revealed: null, open: new Set() }, checking: false, safety: null, reads: {} });
  $('lat').innerHTML = '';
  $('last-class').textContent = ''; $('last-class').className = 'last-class';
  $('caption').textContent = '';
  const humanColor = color === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : color;
  const trash = Number($('trash').value);
  setStatus('Setting up the board…', 'busy');
  const ctrl = S.ctrl;
  let started = false;
  try {
    S.streaming++;
    let ready;
    const readyP = new Promise((r) => { ready = r; });
    const p = streamEvents('/api/game/new', { humanColor, fen, trash, strength }, (ev) => {
      if (ctrl.signal.aborted) return;
      if (ev.type === 'game') { started = true; $('dlg-new').close(); }
      if (ev.type === 'ready') { ready(); return; }
      handle(ev);
    }, { signal: ctrl.signal }).finally(() => {
      S.streaming--;
      ready();
      if (S.resyncPending && !S.streaming && !ctrl.signal.aborted) { S.resyncPending = false; resync(); }
    });
    // if Voss moves first, your reply is sent once his first move is done ('ready'); the intro may still be talking
    S.moveChain = readyP;
    await p;
  } catch (e) {
    if (ctrl.signal.aborted) return;
    if (!started) { $('new-err').textContent = e.message; if (!$('dlg-new').open) $('dlg-new').showModal(); setStatus('Start a new game'); }
    else sysMsg(`Error: ${e.message}`, true);
  }
}

// ---------------- wiring ----------------
// phones keep Resign / Scouting report / Inspector / Settings behind the ☰ button
function wireMenu() {
  const nav = $('actions'), btn = $('btn-menu');
  const setOpen = (open) => { nav.classList.toggle('open', open); btn.setAttribute('aria-expanded', String(open)); };
  btn.onclick = (e) => { e.stopPropagation(); setOpen(!nav.classList.contains('open')); };
  // any other tap (including on a menu item, after its own handler runs) closes it
  document.addEventListener('click', (e) => { if (nav.classList.contains('open') && e.target !== btn) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('open')) { setOpen(false); btn.focus(); } });
}

function wire() {
  wireMenu();
  wireCoach();
  $('btn-new').onclick = openNewDialog;
  $('new-form').addEventListener('submit', (e) => {
    if (e.submitter?.value !== 'go') return;
    e.preventDefault();
    const fen = $('fen-input').value.trim();
    if (fen) {
      try { new Chess(fen); } catch (err) { $('new-err').textContent = `Invalid FEN: ${err.message}`; return; }
    }
    const form = new FormData(e.target);
    const strength = form.get('strength') || 'gm';
    localStorage.setItem('outplayed.strength', strength);
    startGame({ color: form.get('color'), fen, strength });
  });
  $('btn-resign').onclick = async () => {
    if (!active()) return;
    if (!confirm('Resign this game?')) return;
    voice.stop();
    const id = S.game.id;
    S.moveChain = S.moveChain.then(() => run(`/api/game/${id}/resign`, {}));
  };
  const showStrength = (v) => { $('strength-desc').textContent = STRENGTH_DESC[v] || ''; };
  for (const el of document.querySelectorAll('input[name="strength"]')) el.addEventListener('change', () => showStrength(el.value));
  const savedStrength = localStorage.getItem('outplayed.strength');
  const savedEl = savedStrength && document.querySelector(`input[name="strength"][value="${savedStrength}"]`);
  if (savedEl) { savedEl.checked = true; showStrength(savedStrength); }
  $('btn-report').onclick = openReport;
  $('report-gen').onclick = generateReport;
  $('report-close').onclick = () => $('dlg-report').close();
  $('review-close').onclick = () => $('dlg-review').close();
  $('review-new').onclick = () => { $('dlg-review').close(); openNewDialog(); };
  $('btn-inspect').onclick = () => { S.inspOpen = !$('inspector').hidden ? false : true; $('inspector').hidden = !S.inspOpen; refreshInspector(); };
  $('insp-close').onclick = () => { S.inspOpen = false; $('inspector').hidden = true; applyCoachShapes(); };
  $('insp-ply').onchange = (e) => { S.inspPly = Number(e.target.value); S.inspFollow = S.inspPly === S.decisions.at(-1)?.ply; refreshInspector(); };
  $('insp-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    S.inspTab = b.dataset.tab;
    for (const x of $('insp-tabs').children) x.classList.toggle('on', x === b);
    refreshInspector();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.inspOpen) $('insp-close').click(); });

  $('trash').addEventListener('input', (e) => { $('trash-name').textContent = TRASH[e.target.value]; });
  $('trash').addEventListener('change', async (e) => {
    localStorage.setItem('outplayed.trash', e.target.value);
    if (!S.game) return;
    const level = Number(e.target.value);
    if (S.stateless) { S.game.trash = level; store.update(S.game.id, (r) => { r.trash = level; }); return; }
    try { await postJson(`/api/game/${S.game.id}/trash`, { level }); S.game.trash = level; } catch {}
  });
  const saved = localStorage.getItem('outplayed.trash');
  if (saved != null) { $('trash').value = saved; $('trash-name').textContent = TRASH[saved]; }

  const muteBtn = $('btn-mute');
  const paintMute = () => { muteBtn.textContent = voice.muted ? '🔇 Muted' : '🔊 Voice on'; };
  paintMute();
  muteBtn.onclick = () => { voice.setMuted(!voice.muted); paintMute(); renderLatency(); };
  $('btn-stop').onclick = () => voice.stop();
  $('btn-replay').onclick = () => { if (S.lastSpoken) voice.replay(S.lastSpoken); };
  $('voice-rate').value = String(voice.rate);
  $('voice-rate').onchange = (e) => voice.setRate(e.target.value);
  voice.init($('voice-select'));

  $('show-lessons').onchange = (e) => $('transcript').classList.toggle('hide-lessons', !e.target.checked);
  $('ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('ask-input').value.trim();
    if (!q) return;
    if (!S.game) { sysMsg('Start a game first.'); return; }
    $('ask-input').value = '';
    voice.stop();
    const id = S.game.id;
    run(`/api/game/${id}/ask`, { question: q });
  });
}

async function boot() {
  initBoard();
  wire();
  try {
    const meta = await getJson('/api/meta');
    S.stateless = !!meta.stateless;
    if (S.stateless) setStatelessHooks({ context: requestContext, onSync });
  } catch {}
  try {
    const s = await getJson('/api/settings');
    $('config-banner').hidden = !!s.configured;
  } catch {}
  try {
    let st = null;
    if (S.stateless) { const rec = store.latestActive(); if (rec) st = await fetchState(rec.id); }
    else st = await getJson('/api/game/latest');
    if (st) {
      loadState(st);
      sysMsg('Resumed your unfinished game.');
      const id = st.id;
      S.moveChain = S.moveChain.then(() => run(`/api/game/${id}/resume`, {}));
    }
  } catch {}
  openFromLink();
}

// /?play=w|b|r (from the landing page) opens the new-game dialog with that colour picked.
// The landing page also saves strength, trash-talk level and safety check in localStorage.
function openFromLink() {
  const params = new URLSearchParams(location.search);
  const color = params.get('play');
  if (!color || !['w', 'b', 'r'].includes(color)) return;
  history.replaceState(null, '', location.pathname);
  const el = document.querySelector(`input[name="color"][value="${color}"]`);
  if (el) el.checked = true;
  if (!$('dlg-new').open) openNewDialog();
}

window.__outplayed = S; // handy for debugging in the console
boot();
