// OUTPLAYED client: board, live event stream, voice, transcript, inspector, reports.
import { Chessground } from '/vendor/chessground/chessground.js';
import { Chess } from '/vendor/chess.js/chess.js';
import { streamEvents, getJson, postJson, setStatelessHooks } from './api.js';
import * as store from './store.js';
import { Voice } from './voice.js';
import { renderInspector, renderReview, renderReport, esc, squaresIn, teachBoard } from './views.js';
import { splitSentences, receiptHtml, tally, withheldHtml } from './receipts.js';
import { mountTeachBoards } from './teachboard.js';
import { bubbleRows } from './receipt-checks.js';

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
  coach: { revealPly: null, revealed: null }, checking: false, safety: null,
  // the engine half of the Read (his threat, what he fears) per ply; it streams in before his decision record
  reads: {},
  // the Read's selected lens (your pick, kept across turns) and a one-off pick for the current coach state
  lens: 'threat', lensPick: null, lensClosed: null,
  // every line Voss has said this game, by transcript id: what the receipts are built from
  receipts: new Map(), rcBoards: [], lastSentence: null,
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
    drawable: { enabled: true, visible: true, brushes: READ_BRUSHES },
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
    streamDone();
    if (S.resyncPending && !S.streaming && !ctrl.signal.aborted) { S.resyncPending = false; resync(); }
  }
}

// A fear that never arrived (engine error, aborted stream) stops loading once no stream is open.
function streamDone() {
  if (S.streaming) return;
  let changed = false;
  for (const r of Object.values(S.reads)) if (r.fearDue) { r.fearDue = false; changed = true; }
  if (changed) renderCoach();
}

// Current game state from the server (stateless servers compute it from the browser's stored copy).
async function fetchState(id) {
  if (!S.stateless) return getJson(`/api/game/${id}`);
  const st = await postJson(`/api/game/${id}/state`, {});
  // the server re-checked the saved lines with a newer verifier (#44): keep its updated record
  if (st?.sync) { onSync(st.sync); delete st.sync; }
  return st;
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
  const m = url.match(/^\/api\/game\/([^/]+)\/(\w+)/);
  if (m) {
    const id = decodeURIComponent(m[1]), action = m[2];
    const rec = store.get(id);
    // the safety check reads only the moves and Voss's last plan; it needs no earlier games
    if (action === 'check') return { game: store.forRequest(rec, 'check') };
    // loading a game may re-check its saved lines (#44), which needs the whole record
    if (action === 'state') return { game: rec, history: store.history(id) };
    return { game: store.forRequest(rec, 'turn', S.verifier), history: store.history(id) };
  }
  if (/^\/api\/game\/new/.test(url)) return { history: store.history(), num: store.nextNum() };
  if (/^\/api\/(profile|report)/.test(url)) return { history: store.history() };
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
    case 'speech_start': S.speech.set(ev.id, { id: ev.id, kind: ev.kind, ply: ev.ply, el: null, parts: [] }); break;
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
    case 'fear': Object.assign(S.reads[ev.ply] ||= {}, { fear: ev.fear, fearDue: false }); renderCoach(); break;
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
  // the engine's fear for this position streams in a moment later; until then "He fears" shows a loading state
  (S.reads[ev.ply] ||= {}).fearDue = true;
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
  if (d.complete !== false) syncDecisionWithheld(d);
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
  if (!s) { s = { id: ev.id, kind: ev.kind, ply: ev.ply, el: null, parts: [] }; S.speech.set(ev.id, s); }
  if (!s.el) {
    s.el = addBubble({ id: ev.id, speaker: 'ai', kind: ev.kind, ply: ev.ply, text: '', live: true });
    const p = S.pending;
    if (p && ev.ply >= p.ply && p.firstText == null && ev.kind !== 'intro') { p.firstText = performance.now() - p.t0; renderLatency(); }
  }
  s.parts.push(ev.text);
  setBubbleText(s.el, s.parts.join(' '));
  setCaption(ev.text, ev.id);
  scrollTranscript();
  voice.enqueue({ id: ev.id, ply: ev.ply, kind: ev.kind, text: ev.text });
}

function onSpeechEnd(ev) {
  const s = S.speech.get(ev.id);
  if (ev.error && !(s && s.el)) { sysMsg(`Voss could not speak (${ev.error.slice(0, 160)})`, true); return; }
  // every sentence of the line was withheld: nothing is shown, but it still counts towards this game's withheld claims
  if (!s?.el) { if (ev.verification?.removed?.length) addHiddenReceipt(ev.id, ev.kind, ev.ply, ev.verification); return; }
  s.el.classList.remove('now');
  s.el.querySelector('.text').classList.remove('typing');
  const text = ev.text || s.parts.join(' ');
  setBubbleText(s.el, text);
  finalizeBubble(s.el, text, ev.verification);
  S.lastSpoken = ev.text || s.parts.join(' ');
}

function addBubble({ id, speaker, kind, ply, text, live = false, verification = null, category }) {
  const tr = $('transcript');
  tr.querySelector('.empty')?.remove();
  const el = document.createElement('div');
  el.className = `msg ${speaker === 'human' ? 'human' : kind === 'lesson' ? 'lesson' : 'ai'}${live ? ' now' : ''}`;
  const moveLbl = ply ? S.moves.find((m) => m.ply === ply)?.label : null;
  const kindName = speaker === 'human' ? 'You asked' : KIND[kind] || kind;
  el.innerHTML = `<div class="meta"><span class="kind">${esc(kindName)}</span>${moveLbl && speaker !== 'human' && kind !== 'intro' ? `<span>${esc(moveLbl)}</span>` : ''}${category ? `<span>${esc(category.replace(/_/g, ' '))}</span>` : ''}</div><div class="text${live ? ' typing' : ''}"></div>`;
  if (speaker === 'human') el.querySelector('.text').textContent = text;
  else {
    // every line Voss says on screen gets a receipt: tap a sentence to see what was checked
    el.dataset.rid = id || `local_${S.receipts.size}_${Date.now()}`;
    S.receipts.set(el.dataset.rid, { id: el.dataset.rid, kind, ply, kindName: KIND[kind] || kind, label: ply && kind !== 'intro' ? moveLbl : null,
      sentences: [], verification: null, live, lesson: kind === 'lesson' });
    setBubbleText(el, text);
  }
  tr.appendChild(el);
  if (!live && speaker === 'ai') finalizeBubble(el, text, verification);
  scrollTranscript();
  return el;
}

// Each sentence is its own tappable span; the receipt for it opens on tap (no hover anywhere).
function setBubbleText(el, text) {
  const R = S.receipts.get(el.dataset.rid);
  const box = el.querySelector('.text');
  if (!R) { box.textContent = text; return; }
  R.sentences = splitSentences(text);
  box.innerHTML = R.sentences.map((x, i) => `<span class="sent" role="button" tabindex="0" data-i="${i}">${esc(x)}</span>`).join(' ');
  // On touch screens a long line (3+ sentences or over 20 words) reads one sentence per row; a short one stays on one
  // row, so beats like "Not f3? Surprised." stay together and its whole text box is the touch target (see CSS).
  box.classList.toggle('rows', bubbleRows(R.sentences));
  // the one-row text box is a tap target in its own right (#48): with a click listener of its own, the browser's touch
  // adjustment no longer pulls taps on its padding onto the Replay or chip buttons next to it. The transcript's
  // listener does the work (nearest sentence).
  if (!box.dataset.tap) { box.dataset.tap = '1'; box.addEventListener('click', () => {}); }
  if (!R.lesson) S.lastSentence = { rid: R.id, i: R.sentences.length - 1 };
}

function finalizeBubble(el, text, verification) {
  const meta = el.querySelector('.meta');
  const R = S.receipts.get(el.dataset.rid);
  if (R) { R.live = false; R.verification = verification || null; }
  if (verification) {
    const checks = (verification.checks || []).filter((c) => c.ok && c.removedIndex == null);
    const removed = verification.removed || [];
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `ver${removed.length ? ' warn' : ''}`;
    chip.dataset.i = '0';
    if (removed.length) chip.textContent = `⚠ ${removed.length} withheld`;
    // scoped on purpose: the chip says how much was checked, never that the line is verified
    else if (checks.length) { chip.textContent = `${checks.length} checked · rest not`; chip.classList.add('part'); }
    if (chip.textContent) meta.appendChild(chip);
  }
  renderWithheld();
  const btn = document.createElement('button');
  btn.className = 'replay'; btn.title = 'Replay'; btn.textContent = '↻';
  btn.onclick = () => voice.replay(text);
  meta.appendChild(btn);
}

function setCaption(text, rid) {
  $('caption').textContent = `“${text}”`;
  $('caption').dataset.rid = rid || '';
}

// ---------------- receipts ----------------
function openReceipt(rid, i) {
  const R = S.receipts.get(rid);
  if (!R) return;
  const body = $('receipt-body');
  $('receipt-title').textContent = 'What was checked';
  body.innerHTML = receiptHtml(R, Math.max(0, Math.min(i, R.sentences.length - 1)), S,
    ({ fen, san }) => teachBoard({ fen, orientation: S.game?.humanColor === 'b' ? 'black' : 'white', arrows: [{ san, brush: 'you' }], keys: [['you', `${san} on this board`]] }));
  showReceipt();
}

function openWithheld() {
  $('receipt-title').textContent = 'Fact-check: this game';
  $('receipt-body').innerHTML = withheldHtml(S.receipts, S);
  showReceipt();
}

function showReceipt() {
  const dlg = $('dlg-receipt');
  if (!dlg.open) dlg.showModal();
  mountTeachBoards($('receipt-body'), S.rcBoards);
  dlg.querySelector('.dlg-scroll').scrollTop = 0;
}

function addHiddenReceipt(id, kind, ply, verification) {
  if (S.receipts.has(id)) return;
  S.receipts.set(id, { id, kind, ply, kindName: KIND[kind] || kind, label: S.moves.find((m) => m.ply === ply)?.label || null,
    sentences: [], verification, hidden: true });
  renderWithheld();
}

// A line whose every sentence was withheld is saved in the transcript with empty text (see Game.speak). Games saved
// before that only note withheld move commentary in the decision record ("withheld N commentary sentence(s) ...:
// Nf3,Bb5; Qh5"); that note is used when the transcript has no move line for the ply.
function syncDecisionWithheld(d) {
  const issue = (d.issues || []).find((x) => /^withheld \d+ commentary sentence/.test(x));
  if (!issue) return;
  for (const R of S.receipts.values()) if (R.kind === 'move' && R.ply === d.ply) return;
  const n = Number(issue.match(/^withheld (\d+)/)[1]);
  const groups = (issue.split(': ').slice(1).join(': ') || '').split('; ');
  const removed = Array.from({ length: n }, (_, i) => ({ sentence: '(sentence text not kept: nothing from this line was shown)', bad: (groups[i] || '').split(',').filter(Boolean) }));
  addHiddenReceipt(`dec_${d.ply}`, 'move', d.ply, { checks: [], removed });
}

function renderWithheld() {
  const t = tally(S.receipts);
  const b = $('withheld');
  b.textContent = `${t.withheldClaims} withheld`;
  b.classList.toggle('warn', t.withheldClaims > 0);
  b.setAttribute('aria-label', `${t.withheldClaims} claims withheld this game, ${t.checked} passed. Tap for details.`);
}

function wireReceipts() {
  // On touch screens each sentence has a 44 px tall touch box, so boxes on neighbouring lines overlap. A tap opens the
  // sentence whose text (the box minus its padding) is nearest the finger, not whichever box happens to be on top.
  const nearestSentence = (msg, x, y) => {
    let best = null, bestD = Infinity;
    for (const el of msg.querySelectorAll('.sent')) {
      const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
      for (const r of el.getClientRects()) {
        const top = r.top + pad, bottom = r.bottom - pad;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = el; }
      }
    }
    return best;
  };
  const tap = (e) => {
    // a tap on a sentence, or anywhere in a one-row bubble's text box (its touch target), opens the nearest sentence
    let sent = e.target.closest('.sent, .ver') || e.target.closest('.msg .text:not(.rows)')?.querySelector('.sent') || null;
    if (sent?.classList.contains('sent') && e.clientX != null && (e.clientX || e.clientY)) sent = nearestSentence(sent.closest('.msg'), e.clientX, e.clientY) || sent;
    const msg = sent?.closest('.msg');
    if (!sent || !msg?.dataset.rid) return;
    if (sent.classList.contains('ver') && sent.classList.contains('warn')) { openWithheld(); return; }
    openReceipt(msg.dataset.rid, Number(sent.dataset.i || 0));
  };
  $('transcript').addEventListener('click', tap);
  $('transcript').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { if (e.target.closest('.sent')) { e.preventDefault(); tap(e); } } });
  const cap = () => { const l = S.lastSentence; const rid = $('caption').dataset.rid || l?.rid; if (rid) openReceipt(rid, rid === l?.rid ? l.i : 0); };
  $('caption').addEventListener('click', cap);
  $('caption').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cap(); } });
  $('withheld').onclick = openWithheld;
  $('receipt-close').onclick = () => $('dlg-receipt').close();
  $('dlg-receipt').addEventListener('click', (e) => { if (e.target === $('dlg-receipt')) $('dlg-receipt').close(); });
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
  S.receipts = new Map();
  if (!S.transcript.length) tr.innerHTML = '<div class="empty">Voss is getting ready…</div>';
  for (const t of S.transcript) {
    if (t.speaker === 'system' && t.kind === 'lesson') { S.lessonShown.add(t.ply); addBubble({ speaker: 'system', kind: 'lesson', text: t.text, category: t.category }); }
    // a line whose every sentence was withheld: no bubble, but its withheld claims still count
    else if (t.speaker === 'ai' && !t.text) { if (t.verification?.removed?.length) addHiddenReceipt(t.id, t.kind, t.ply, t.verification); }
    else addBubble({ id: t.id, speaker: t.speaker, kind: t.kind, ply: t.ply, text: t.text, verification: t.verification });
  }
  for (const d of S.decisions) syncDecisionWithheld(d);
  renderWithheld();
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
    const title = a ? `${a.classLabel}${a.isBest ? ', the engine\'s first choice' : ` (the engine's first choice was ${a.bestSan})`}` : m.by === 'ai' ? 'Voss\'s move' : '';
    el.insertAdjacentHTML('beforeend', `<span class="m${i === S.moves.length - 1 ? ' last' : ''}" role="button" tabindex="0" data-ply="${m.ply}" data-note="${esc(`${m.label}: ${title}`)}">${esc(m.san)}${ann ? `<sup class="${cls}">${ann}</sup>` : ''}</span>`);
  });
  // the list is a grid on wide screens and a single swipeable line on phones: follow the latest move either way
  el.parentElement.scrollTop = el.parentElement.scrollHeight;
  el.parentElement.scrollLeft = el.parentElement.scrollWidth;
}

// tap a move in the list to see what the engine made of it (replaces the old hover title)
function wireMoves() {
  const show = (e) => {
    const m = e.target.closest('.m[data-ply]');
    const note = $('move-note');
    if (!m) return;
    const same = !note.hidden && note.dataset.ply === m.dataset.ply;
    note.hidden = same;
    note.dataset.ply = m.dataset.ply;
    note.textContent = m.dataset.note.replace(/: $/, '');
  };
  $('moves').addEventListener('click', show);
  $('moves').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(e); } });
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

// ---------------- the Read (under the board) ----------------
// Four colours, always visible while you play, each one tappable (VISION Decision 1): his threat (red), what he
// fears (green), his plan (amber), you and the safety check (blue). The selected lens draws its arrows on the board
// in the same colour. Threat, fear and the safety check are engine output; the plan is Voss's own note.
// capitalise the first letter, but never a square or move ("e5 comes with tempo" must not become "E5")
const sentence = (t) => { t = String(t || '').trim().replace(/[.;:,\s]+$/, ''); return t ? `${/^[a-h][1-8]|^[a-h]x/.test(t) ? t[0] : t[0].toUpperCase()}${t.slice(1)}.` : ''; };
const LENS_NAME = { threat: 'His threat', fear: 'He fears', plan: 'His plan', you: 'You · safety check' };
const READ_BRUSHES = {
  threat: { key: 'rt', color: '#ff5c7a', opacity: 0.95, lineWidth: 11 },
  fear: { key: 'rf', color: '#41d99b', opacity: 0.95, lineWidth: 11 },
  plan: { key: 'rp', color: '#ffb547', opacity: 0.9, lineWidth: 10 },
  you: { key: 'ry', color: '#70a7ff', opacity: 0.95, lineWidth: 11 },
};

function sanSquares(fen, san) {
  try { const m = new Chess(fen).move(san); return { from: m.from, to: m.to }; } catch { return null; }
}

function coachState() {
  if (!S.game || S.game.status !== 'active') return null;
  // The Read shows as soon as his move is on the board, while he is still recording his plan: the engine parts
  // (threat, fear) do not wait for the LLM. While your move is being checked it is still your turn, so the other
  // lenses keep showing this position.
  if (humansTurn() || S.safety || S.checking) {
    const ply = S.moves.length;
    const d = S.decisions.find((x) => x.ply === ply) || null;
    const mode = S.safety ? 'safety' : S.checking ? 'checking' : 'turn';
    return { mode, key: `${mode}:${ply}`, ply, d, read: S.reads[ply] || {}, pending: !!S.intentPending };
  }
  const last = [...S.moves].reverse().find((m) => m.by === 'human');
  return { mode: 'wait', key: `wait:${S.moves.length}`, a: last ? S.humanMoves[last.ply] : null, label: last?.label, uci: last?.uci };
}

// Which lens is showing: on your turn, the one you picked last (his threat by default); while your move is being
// checked or he is replying, your own lens, until you tap another one.
// null = the player closed the open lens by tapping it again (the four lenses stay visible; the readout folds away).
// The safety warning cannot be folded away: its Take back / Play it anyway buttons live there.
function currentLens(st) {
  if (S.lensClosed === st.key && st.mode !== 'safety') return null;
  if (S.lensPick?.key === st.key) return S.lensPick.lens;
  return st.mode === 'turn' ? S.lens : 'you';
}

const coachThreat = (st) => st.d?.threat || st.read?.threat || null;
// What he fears: the LLM's worry once the engine has audited it, else the engine's strongest reply (streamed with
// the move). Once revealed, the answer the player saw stays put for that turn.
function coachWorry(st) {
  if (S.coach.revealPly === st.ply && S.coach.revealed?.ply === st.ply) return S.coach.revealed.worry;
  const audited = st.d?.intent?.predictionCheck ? st.d.intent.predictions?.worry?.[0] : null;
  return audited || st.read?.fear || null;
}

// Everything each lens shows for the current state: { status, html, src, shapes }.
function lensContent(lens, st) {
  const fen = S.chess.fen();
  const waiting = { status: '…', html: '<div class="coach-muted">Waiting for his move. The read updates the moment he plays.</div>', src: '', shapes: [] };
  if (lens === 'you') {
    const on = $('safety-on').checked;
    if (st.mode === 'safety') {
      const s = S.safety;
      const shapes = [{ orig: s.from, dest: s.to, brush: 'you' }];
      if (s.showReply) shapes.push({ orig: s.reply.from, dest: s.reply.to, brush: 'threat' });
      return { status: '⚠ careful', src: 'engine-checked', shapes, html: `<div class="coach-warn">⚠ ${esc(s.sentence)}</div>
        ${s.showReply ? `<div class="coach-muted">His answer: <b>${esc(s.reply.san)}</b></div>` : ''}
        <div class="coach-actions">
          ${s.showReply ? '' : '<button type="button" class="btn ghost" data-act="show">Show his answer</button>'}
          <button type="button" class="btn primary" data-act="back">Take back</button>
          <button type="button" class="btn ghost" data-act="play">Play it anyway</button>
        </div>` };
    }
    if (st.mode === 'checking') return { status: 'checking', src: 'engine', shapes: [], html: '<div class="coach-muted"><span class="spinner"></span>Checking your move…</div>' };
    if (st.mode === 'wait') {
      const fb = st.a?.feedback;
      const shapes = st.uci ? [{ orig: st.uci.slice(0, 2), dest: st.uci.slice(2, 4), brush: 'you' }] : [];
      return { status: fb ? (fb.tone === 'good' ? 'good' : fb.tone === 'bad' ? 'ouch' : 'ok') : '…', src: fb ? 'engine-checked' : '', shapes,
        html: `${st.label ? `<div class="coach-muted">Your move <b>${esc(st.label)}</b></div>` : ''}${fb ? `<div class="coach-fb ${fb.tone}">${esc(fb.text)}</div>`
          : `<div class="coach-muted">${st.a ? '' : '<span class="spinner"></span>'}${st.label ? 'Looking at your move…' : 'Voss is thinking…'}</div>`}` };
    }
    // your turn
    const lastHuman = [...S.moves].reverse().find((m) => m.by === 'human');
    const fb = lastHuman ? S.humanMoves[lastHuman.ply]?.feedback : null;
    return { status: on ? 'check on' : 'check off', src: on ? 'engine' : '',
      shapes: [],
      html: `<div>${on ? '<b>Safety check is on.</b> Before your move is sent, the engine looks at it. If it hands him a strong answer, you get a warning and a choice.'
        : '<b>Safety check is off.</b> Your moves go straight to Voss.'}</div>${fb ? `<div class="coach-muted">Last move ${esc(lastHuman.label)}: ${esc(fb.text)}</div>` : ''}` };
  }
  if (st.mode === 'wait') return waiting;
  // nothing to read before his first move (a custom position with you to move)
  if (!S.moves.some((m) => m.by === 'ai') && !st.read?.threat && !st.d) {
    return { status: '—', src: '', shapes: [], html: '<span class="coach-muted">He has not moved yet, so there is nothing of his to read. The blue lens checks your move.</span>' };
  }
  if (lens === 'threat') {
    const t = coachThreat(st);
    if (S.chess.inCheck()) return { status: 'check!', src: 'board', shapes: [], html: '<b>You are in check.</b> Every legal move must deal with it.' };
    if (t?.sentence) {
      const shapes = t.real && t.uci ? [{ orig: t.uci.slice(0, 2), dest: t.uci.slice(2, 4), brush: 'threat' }] : [];
      return { status: t.real ? t.san : 'none', src: 'engine-checked', shapes, html: esc(t.sentence) };
    }
    return { status: '…', src: '', shapes: [], html: '<span class="coach-muted"><span class="spinner"></span>Checking his threats…</span>' };
  }
  if (lens === 'fear') {
    const worry = coachWorry(st);
    if (!worry) {
      const none = st.d && !st.read?.fearDue;
      return { status: none ? 'none' : '…', src: '', shapes: [], html: `<span class="coach-muted">${none ? 'He has not named a move he is afraid of here.' : '<span class="spinner"></span>Looking for what he fears…'}</span>` };
    }
    if (S.coach.revealPly !== st.ply) {
      return { status: 'find it', src: '', shapes: [], html: `<div>Can you see the move he's afraid of? Look for it on the board first.</div>
        <div class="coach-actions"><button type="button" class="btn ghost" data-act="reveal">Show me</button></div>` };
    }
    const m = sanSquares(fen, worry.move);
    const why = worry.source === 'engine' ? '' : ` ${esc(sentence(worry.why))}`;
    return { status: worry.move, src: worry.source === 'engine' ? 'engine: his worst reply' : 'engine-audited', shapes: m ? [{ orig: m.from, dest: m.to, brush: 'fear' }] : [],
      html: `He's afraid of <b>${esc(worry.move)}</b>.${why}` };
  }
  // plan: Voss's own objective, recorded before your move; not an engine claim
  const d = st.d;
  const obj = d?.intent?.objectives?.[0]?.text;
  const weak = d?.intent?.predictions?.invalidated_if?.[0];
  if (obj) {
    const rings = squaresIn(`${obj} ${weak || ''}`).map((sq) => ({ orig: sq, brush: 'plan' }));
    return { status: 'read it', src: 'his note, not engine-checked', shapes: rings,
      html: `<b>${esc(sentence(obj))}</b>${weak ? ` <span class="k">It breaks if:</span> ${esc(sentence(weak))}` : ''}` };
  }
  if (st.pending || !d) return { status: '…', src: '', shapes: [], html: '<span class="coach-muted"><span class="spinner"></span>He is still writing his plan down…</span>' };
  return { status: 'none', src: '', shapes: [], html: '<span class="coach-muted">He has not written a plan down for this position.</span>' };
}

function renderCoach() {
  document.body.classList.toggle('playing', !!(S.game && S.game.status === 'active'));
  const card = $('coach');
  const st = coachState();
  card.hidden = !st;
  if (!st) { applyCoachShapes(); return; }
  const lens = currentLens(st);
  for (const b of $('read-lenses').querySelectorAll('button[data-lens]')) {
    const k = b.dataset.lens;
    b.setAttribute('aria-pressed', String(k === lens));
    b.querySelector('.ls').textContent = lensContent(k, st).status;
  }
  $('readout').hidden = !lens;
  if (!lens) { applyCoachShapes(); return; }
  const c = lensContent(lens, st);
  $('readout').className = `readout ${lens}`;
  $('coach-title').querySelector('span').textContent = LENS_NAME[lens];
  $('coach-src').textContent = c.src;
  $('coach-body').innerHTML = c.html.trimStart().startsWith('<div') ? c.html : `<div>${c.html}</div>`;
  $('safety-wrap').hidden = !(lens === 'you' && st.mode === 'turn');
  applyCoachShapes();
}

// Arrows on the live board, in the selected lens's colour.
function applyCoachShapes() {
  if (!S.cg) return;
  // a move pinned in the Inspector (tapped) stays drawn until it is tapped again or the Inspector closes
  const pin = S.inspOpen && S.inspArrow ? arrowShape(S.inspArrow) : null;
  if (pin) { S.cg.setAutoShapes([pin]); return; }
  const st = coachState();
  const lens = st && currentLens(st);
  S.cg.setAutoShapes(lens ? lensContent(lens, st).shapes : []);
}

function wireCoach() {
  $('read-lenses').addEventListener('click', (e) => {
    const k = e.target.closest('button[data-lens]')?.dataset.lens;
    const st = coachState();
    if (!k || !st) return;
    // tapping the open lens closes it; tapping any lens opens that one
    if (k === currentLens(st) && st.mode !== 'safety') { S.lensClosed = st.key; renderCoach(); return; }
    S.lensClosed = null;
    if (st.mode === 'turn') S.lens = k;
    S.lensPick = { key: st.key, lens: k };
    renderCoach();
  });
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
  });
  const saved = localStorage.getItem('outplayed.safety');
  if (saved != null) $('safety-on').checked = saved === '1';
  $('safety-on').onchange = (e) => { localStorage.setItem('outplayed.safety', e.target.checked ? '1' : '0'); renderCoach(); };
  const savedLens = localStorage.getItem('outplayed.lens');
  if (LENS_NAME[savedLens]) S.lens = savedLens;
  $('read-lenses').addEventListener('click', () => localStorage.setItem('outplayed.lens', S.lens));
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

// Inspector rows that name a move draw it on the live board: on hover with a mouse, and on tap (toggle) anywhere.
function arrowShape(spec) {
  const [fen, san, brush] = spec.split('|');
  try { const m = new Chess(fen).move(san); return { orig: m.from, dest: m.to, brush: brush || 'paleBlue' }; } catch { return null; }
}
function bindArrows(root) {
  const draw = (el) => { const sh = arrowShape(el.dataset.arrow); if (sh) S.cg.setAutoShapes([sh]); };
  for (const el of root.querySelectorAll('[data-arrow]')) {
    if (S.inspArrow && el.dataset.arrow === S.inspArrow) el.classList.add('on');
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    // hover preview for a real mouse only, and never over a row the player has pinned with a tap
    const pinned = () => !!root.querySelector('[data-arrow].on');
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && !pinned()) draw(el); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pinned()) applyCoachShapes(); });
    const toggle = () => {
      const on = !el.classList.contains('on');
      for (const x of root.querySelectorAll('[data-arrow].on')) x.classList.remove('on');
      el.classList.toggle('on', on);
      S.inspArrow = on ? el.dataset.arrow : null;
      applyCoachShapes();
    };
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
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
// No key on this server and none connected in this browser: one tap to OpenRouter's sign-in (server/oauth.js).
// It comes back to the settings page with the key saved; the settings page links back to the board.
async function signInOpenRouter(errEl) {
  try {
    const { url } = await postJson('/api/auth/openrouter/start', {});
    location.assign(url);
  } catch (err) {
    if (errEl) { errEl.hidden = false; errEl.textContent = `${err.message} You can still paste a key on the settings page.`; } else location.assign('/settings.html');
  }
}

function openNewDialog() {
  $('new-err').textContent = '';
  $('new-needkey').hidden = S.configured !== false;
  $('dlg-new').showModal();
}

async function startGame({ color, fen, strength }) {
  S.ctrl.abort();
  S.ctrl = new AbortController();
  S.moveChain = Promise.resolve();
  voice.stop();
  voice.staleBefore = -1;
  Object.assign(S, { pending: null, clientLat: {}, speech: new Map(), lessonShown: new Set(), reviewShown: false, toasted: new Set(), inspFollow: true,
    coach: { revealPly: null, revealed: null }, checking: false, safety: null, reads: {}, lensPick: null, lensClosed: null, receipts: new Map(), lastSentence: null });
  renderWithheld();
  $('lat').innerHTML = '';
  $('last-class').textContent = ''; $('last-class').className = 'last-class';
  setCaption('', '');
  $('caption').textContent = '';
  $('move-note').hidden = true;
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
      streamDone();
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
  wireReceipts();
  wireMoves();
  $('btn-new').onclick = openNewDialog;
  $('banner-openrouter').onclick = () => signInOpenRouter($('banner-err'));
  $('new-openrouter').onclick = () => signInOpenRouter($('new-err'));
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
  $('insp-close').onclick = () => { S.inspOpen = false; S.inspArrow = null; $('inspector').hidden = true; applyCoachShapes(); };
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
    S.verifier = meta.verifier || null;
    if (S.stateless) setStatelessHooks({ context: requestContext, onSync });
  } catch {}
  try {
    const s = await getJson('/api/settings');
    S.configured = !!s.configured;
    $('config-banner').hidden = S.configured;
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
