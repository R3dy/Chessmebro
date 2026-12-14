/* OUTPLAYED landing page. Chess lines in this file were checked with Stockfish 19. */
(() => {
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = ms => new Promise(r => setTimeout(r, reduce ? 80 : ms));
const COL = {threat: '#ff5c7a', fear: '#41d99b', plan: '#ffb547', you: '#70a7ff', insight: '#41d99b', lamp: '#ffb547', bone: '#f4f4f2'};
class Board {
  constructor(el, {fen, label = 'Chess board', coords = true, tap = null} = {}) {
    this.at = {}; this.tap = tap;
    el.innerHTML = `<div class="bd" role="img" aria-label="${label}"><div class="tell"></div><div class="hl l" style="opacity:0"></div><div class="hl l" style="opacity:0"></div><div class="hl sel" style="opacity:0"></div><svg class="ov" viewBox="0 0 8 8"></svg></div>`;
    this.bd = el.firstChild; this.svg = $('svg', this.bd); this.hls = $$('.hl', this.bd); this.tl = $('.tell', this.bd);
    if (coords) this.coords();
    if (tap) {
      this.bd.setAttribute('role', 'group');
      const g = document.createElement('div'); g.className = 'sqs';
      for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
        const sq = 'abcdefgh'[c] + (8 - r), b = document.createElement('button');
        b.type = 'button'; b.dataset.sq = sq; b.setAttribute('aria-label', sq); g.append(b);
      }
      g.addEventListener('click', e => { const b = e.target.closest('button'); if (b) this.tap(b.dataset.sq); });
      this.bd.append(g);
    }
    if (fen) this.set(fen);
  }
  xy(sq) { return [sq.charCodeAt(0) - 97, 8 - +sq[1]]; }
  place(n, sq) { const [c, r] = this.xy(sq); n.style.left = c * 12.5 + '%'; n.style.top = r * 12.5 + '%'; }
  coords() {
    for (let k = 0; k < 8; k++) {
      const a = document.createElement('span'); a.className = 'coord'; a.textContent = 'abcdefgh'[k];
      a.style.cssText = `left:calc(${(k + 1) * 12.5}% - 9px);bottom:3px;color:${k % 2 ? '#7a6a52' : '#f2ead9'}`;
      const b = document.createElement('span'); b.className = 'coord'; b.textContent = 8 - k;
      b.style.cssText = `left:3px;top:calc(${k * 12.5}% + 3px);color:${k % 2 ? '#f2ead9' : '#7a6a52'}`;
      this.bd.append(a, b);
    }
  }
  set(fen) {
    Object.values(this.at).forEach(n => n.remove()); this.at = {};
    fen.split(' ')[0].split('/').forEach((row, ri) => { let f = 0; for (const ch of row) {
      if (/\d/.test(ch)) { f += +ch; continue; }
      const sq = 'abcdefgh'[f] + (8 - ri), n = document.createElement('div');
      n.className = `pc ${ch === ch.toUpperCase() ? 'w' : 'b'}${ch.toUpperCase()}`; this.place(n, sq); this.bd.insertBefore(n, this.svg); this.at[sq] = n; f++;
    }});
    this.hls.forEach(h => { h.style.transition = 'none'; }); this.last(); this.shapes(); this.select(); this.dots(); this.tell(); this.dim(false); this.stamp();
    requestAnimationFrame(() => requestAnimationFrame(() => this.hls.forEach(h => { h.style.transition = ''; })));
  }
  move(from, to, ghost = false) {
    const n = this.at[from]; if (!n) return;
    const cap = this.at[to];
    if (cap && cap !== n) { cap.classList.add('gone'); setTimeout(() => cap.remove(), 320); }
    this.place(n, to); this.at[to] = n; delete this.at[from]; n.classList.toggle('ghost', ghost);
    this.last(from, to);
  }
  last(a, b) { [a, b].forEach((sq, k) => { const h = this.hls[k]; if (sq) { this.place(h, sq); h.style.opacity = ''; } else h.style.opacity = 0; }); }
  select(sq) { const h = this.hls[2]; if (sq) { this.place(h, sq); h.style.opacity = ''; } else h.style.opacity = 0; }
  tell(sq) { if (sq) { this.place(this.tl, sq); this.tl.classList.add('on'); } else this.tl.classList.remove('on'); }
  dim(on, keep = []) { this.bd.classList.toggle('dim', !!on); Object.entries(this.at).forEach(([sq, n]) => n.classList.toggle('keep', keep.includes(sq))); }
  dots(list = []) {
    $$('.dot', this.bd).forEach(d => d.remove());
    for (const sq of list) { const d = document.createElement('span'); d.className = 'dot' + (this.at[sq] ? ' cap' : ''); this.place(d, sq); this.bd.insertBefore(d, this.svg); }
  }
  shapes({arrows = [], rings = []} = {}) {
    const c = sq => this.xy(sq).map(v => v + .5);
    this.svg.innerHTML =
      rings.map(([sq, col]) => { const [x, y] = c(sq); return `<circle class="ring" cx="${x}" cy="${y}" r=".44" stroke="${COL[col]}"/>`; }).join('') +
      arrows.map(([a, b, col, faint]) => {
        const [x1, y1] = c(a), [x2, y2] = c(b), L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
        const ex = x2 - ux * .42, ey = y2 - uy * .42, hx = x2 - ux * .08, hy = y2 - uy * .08, w = .27;
        return `<g class="arw" opacity="${faint ? .55 : .9}"><line x1="${x1 + ux * .22}" y1="${y1 + uy * .22}" x2="${ex}" y2="${ey}" stroke="${COL[col]}" stroke-width=".19" stroke-linecap="round" pathLength="1"/><polygon points="${hx},${hy} ${ex - uy * w},${ey + ux * w} ${ex + uy * w},${ey - ux * w}" fill="${COL[col]}"/></g>`;
      }).join('');
  }
  stamp(t, kind) {
    $('.stamp', this.bd)?.remove(); if (!t) return;
    const bg = {good: COL.insight, bad: COL.threat, lamp: COL.lamp}[kind] || COL.bone;
    const s = document.createElement('div'); s.className = 'stamp'; s.innerHTML = `<span style="background:${bg};color:#14110d">${t}</span>`; this.bd.append(s);
  }
}

const MAIN = 'r1bq1rk1/bpp2ppp/p1np4/4p3/4P1n1/1BPP1N2/PP1N1PPP/R1BQR1K1 w - - 4 10';
const AFTER_KH8 = 'r1bq1r1k/bpp2ppp/p1np4/4p3/4P1n1/1BPP1N2/PP1NRPPP/R1BQ2K1 w - - 6 11';
const HISTORY = 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O Re1 a6 Bb3 Ba7 Nbd2 Ng4'.split(' ');

// Every legal 10th move for White: [SAN, engine eval for White after Black's best reply, Black's best reply (from-to), his line]
const ALL = {
  b3a4: ['Ba4', -7.3, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kf1 Nxe1'], b3c4: ['Bc4', -7.5, 'g4f2', 'Nxf2 Qe2 Nxd3+'], b3d5: ['Bd5', -7.5, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kf1 Nxe1'],
  b3e6: ['Be6', -9.2, 'g4f2', 'Nxf2 Qe2 Nxd3+'], b3f7: ['Bxf7+', -6.9, 'f8f7', 'Rxf7'], b3c2: ['Bc2', -7.2, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kf1 Nxe1'],
  c3c4: ['c4', -7.9, 'g4f2', 'Nxf2 Qe2 Nxd3+'], d3d4: ['d4', -2.3, 'e5d4', 'exd4 Rf1 dxc3 bxc3 Qf6'], f3d4: ['Nd4', -7.5, 'e5d4', 'exd4 Nf3 dxc3'],
  f3e5: ['Nxe5', -8.3, 'a7f2', 'Bxf2+ Kh1 Ncxe5'], f3g5: ['Ng5', -8.4, 'g4f2', 'Nxf2 Qe2 Nxd3+'], f3h4: ['Nh4', -10.8, 'd8h4', 'Qxh4'],
  a2a3: ['a3', -7.5, 'g4f2', 'Nxf2 Qc2 Nxd3+ Kf1 Nxe1'], a2a4: ['a4', -7.4, 'g4f2', 'Nxf2 Qe2 Nxd3+'], d2c4: ['Nc4', -6.9, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kh1 Nxe1'],
  d2f1: ['Nf1', -6.2, 'g4f2', 'Nxf2 Qe2 Nxd3+'], d2b1: ['Nb1', -7.6, 'g4f2', 'Nxf2 Qe2 Nxd3+'], g2g3: ['g3', -7.7, 'g4f2', 'Nxf2 Qe2 Nxd3+'],
  h2h3: ['h3', -6.8, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kh2 Nxe1'], h2h4: ['h4', -7.0, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kh2 Nxe1'], a1b1: ['Rb1', -7.3, 'g4f2', 'Nxf2 Qe2 Nxd3+ Kf1 Nxe1'],
  d1c2: ['Qc2', -7.0, 'a7f2', 'Bxf2+ Kh1 Bxe1'], d1e2: ['Qe2', -4.8, 'a7f2', 'Bxf2+ Kh1 Bxe1'], e1e2: ['Re2', 0.1, 'g8h8', 'Kh8 h3 f5'],
  e1e3: ['Re3', -6.4, 'g4e3', 'Nxe3 fxe3 Bxe3+'], e1f1: ['Rf1', 0.0, 'g8h8', 'Kh8 h3 Nh6'], g1h1: ['Kh1', -10.0, 'g4f2', 'Nxf2+ Kg1 Nxd1+'],
  g1f1: ['Kf1', -5.2, 'a7f2', 'Bxf2 Nc4 Bxe1']
};
// What each mistake gets wrong, in plain words. Moves not listed here get the general f2 explanation.
const WHY = {
  h2h3: 'h3 kicks the knight, but it doesn’t go home. <span class="san">Nxf2</span> hits your queen, then <span class="san">Nxd3+</span> is a discovered check, and your rook on e1 falls.',
  d1e2: 'Qe2 covers f2, but the bishop takes anyway: <span class="san">Bxf2+</span>, <span class="san">Kh1</span>, and <span class="san">Bxe1</span> wins your rook.',
  d3d4: 'd4 hits back in the center, but after <span class="san">exd4</span> he wins a pawn and f2 is still in his sights.',
  d2f1: 'Nf1 brings a defender toward the king, but not to f2. <span class="san">Nxf2</span> hits your queen and <span class="san">Nxd3+</span> follows.',
  d1c2: 'Qc2 leaves the rook on e1 with no friends. <span class="san">Bxf2+</span>, <span class="san">Kh1</span>, <span class="san">Bxe1</span>.',
  e1e3: 'Re3 blocks the bishop, but <span class="san">Nxe3</span> <span class="san">fxe3</span> <span class="san">Bxe3+</span> comes out a whole exchange and a pawn ahead.',
  b3f7: 'Bxf7+ is a check, not a plan. <span class="san">Rxf7</span> and you’ve given a bishop for a pawn.',
  f3e5: 'Nxe5 grabs a pawn and walks away from f2. <span class="san">Bxf2+</span> comes with check.',
  f3h4: 'Nh4 leaves h4 hanging to his queen: <span class="san">Qxh4</span>, and f2 is still weak.',
  g1f1: 'Kf1 walks into the bishop: <span class="san">Bxf2</span>, and the rook on e1 is next.',
  f3d4: 'Nd4 just loses the knight to <span class="san">exd4</span>.'
};
const TRIES = ['h2h3', 'd1e2', 'd3d4', 'd2f1'];
const WC = [.41,.37,.26,.25,.1,.1,.19,.26,.2,.13,.14,.14,.09,.25,.08,.1,.11,.13,.08,.17,.03,.05,.14,0,0,.09,.15,.12,.11,.15,.06,.12,.09,.07,.12,.1,.08,.95,.55,.56,.44,.45,.41,.36,.49,.51,.48,.39,.33,.48,-3.14,-3.02,-3.33,-3.23,-3.28,-3.21,-3.34,-3.24,-3.25,-3.15,-3.5,-3.4,-3.51,-3.45,-3.71,-3.55,-3.6,-3.58,-3.52,-3.49,-3.54,-3.54,-3.49,-3.53,-3.81,-3.68,-3.79,-3.79,-3.75,-3.89,-3.99,-4.19,-4.49,-3.94,-4.68,-4.64,-4.52,-4.56,-4.78,-4.57];
const P26 = 'r5qk/1pp3p1/p2nN2p/3n1r2/8/4RN1P/PP3PP1/R2Q2K1 w - - 4 26';

/* ---------------- shared bits ---------------- */
const AV = {voss: 'img/voss-av.jpg', calder: 'img/calder-av.jpg', wren: 'img/wren-av.jpg', vale: 'img/vale-av.jpg'};
const san = s => `<span class="san">${s}</span>`;
let legal = null, legal26 = null;
import('/vendor/chess.js/chess.js').then(m => { legal = new m.Chess(MAIN); legal26 = new m.Chess(P26); }).catch(() => {});
function curveSVG(h = 84) {
  const pts = WC.map((v, i) => [i / (WC.length - 1) * 300, h / 2 - Math.max(-5, Math.min(5, v)) * (h / 12)]);
  const d = pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ');
  return `<svg viewBox="0 0 300 ${h}" preserveAspectRatio="none" role="img" aria-label="Game 14: level for 25 moves, then a sharp drop after 26.Nxc7"><line x1="0" x2="300" y1="${h / 2}" y2="${h / 2}" stroke="#2c3036" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/><path d="${d} L300 ${h / 2} L0 ${h / 2}Z" fill="#ffffff0d"/><path d="${d}" fill="none" stroke="#f4f4f2" stroke-width="1.6" vector-effect="non-scaling-stroke"/><line x1="${49 / 89 * 300}" x2="${49 / 89 * 300}" y1="0" y2="${h}" stroke="#ffb547" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>`;
}

/* ---------------- the product tour ---------------- */
const board = new Board($('#board'), {label: 'Your game against Dante Voss. You play White.', tap: sq => onTap(sq)});
const panel = $('#panel');
let tab = 'read', state = 'idle', sel = null, pending = null, lens = 'threat';
const LENS = {
  threat: {c: 'threat', n: 'His threat', t: `${san('Nxf2')}. His knight and bishop both hit f2, and only your king guards it.`, s: {arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat', 1]], rings: [['f2', 'threat']]}},
  fear: {c: 'fear', n: 'He fears', t: `A rook that guards f2 from the side. ${san('Re2')} would leave his attack with nothing to take.`, s: {arrows: [['e1', 'e2', 'fear']], rings: [['f2', 'fear']]}},
  plan: {c: 'plan', n: 'His plan', t: `Pile up on f2. If you cover it, ${san('…Kh8')} and ${san('…f5')} to open the f-file.`, s: {arrows: [['f7', 'f5', 'plan'], ['g8', 'h8', 'plan', 1]]}},
  you: {c: 'you', n: 'Your move', t: `28 legal moves. Only two of them hold. Tap a piece, then a square, and the safety check looks first.`, s: {}}
};
function say(t, who = 'voss') { $('#sayTxt').textContent = t; $('.say img').src = AV[who]; }
function setTab(t) {
  tab = t; state = 'idle'; sel = null; pending = null;
  $$('#tourTabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t));
  board.dots(); board.select(); board.stamp(); board.dim(false);
  $('#topName').textContent = 'Dante Voss'; $('#topSub').textContent = 'Grandmaster strength'; $('.pbar img').src = AV.voss;
  $('#botName').textContent = 'You'; $('#botSub').textContent = 'White';
  $('#ctab').innerHTML = `<img src="${AV.voss}" alt="">vs Dante Voss · Italian`;
  ({read: tabRead, check: tabCheck, fade: tabFade, moment: tabMoment, duel: tabDuel})[t]();
}
function readList(active) {
  return `<div class="read">${Object.entries(LENS).map(([k, l]) => `<button class="ri${k === active ? ' on' : ''}" style="--c:var(--${l.c})" data-lens="${k}"><i></i><span><b>${l.n}</b>${l.t}</span></button>`).join('')}</div>`;
}
function tries() {
  return `<div class="lbl">Try a move</div><div class="tries">${['h2h3', 'd1e2', 'd3d4', 'e1e2', 'd2f1', 'e1f1'].map(u => `<button class="chipb" data-try="${u}">${ALL[u][0]}</button>`).join('')}</div>`;
}
function tabRead() {
  board.set(MAIN); board.last('f6', 'g4'); board.shapes(LENS[lens].s); state = 'play';
  say('“Your f2 pawn looks lonely.”');
  panel.innerHTML = `<div class="ph"><b>The read</b><span>move 10 · tap to see it</span></div>${readList(lens)}${tries()}`;
}
function showLens(k) {
  lens = k; $$('.ri', panel).forEach(b => b.classList.toggle('on', b.dataset.lens === k)); board.shapes(LENS[k].s);
}
function onTap(sq) {
  if (tab === 'moment') return momentTap(sq);
  if (tab === 'fade' && state === 'ask') return fadeTap(sq);
  if (state !== 'play') return;
  const p = board.at[sq], mine = p && p.className.includes(' w');
  if (sel && sq !== sel && !mine) return tryMove(sel + sq);
  if (sel === sq) { sel = null; board.select(); board.dots(); return; }
  if (mine) { sel = sq; board.select(sq); board.dots(legal ? legal.moves({square: sq, verbose: true}).map(m => m.to) : Object.keys(ALL).filter(u => u.startsWith(sq)).map(u => u.slice(2))); return; }
  sel = null; board.select(); board.dots();
}
async function tryMove(uci) {
  sel = null; board.select(); board.dots();
  const m = ALL[uci]; if (!m) return;
  if (m[1] > -1) {
    state = 'busy'; board.move(uci.slice(0, 2), uci.slice(2, 4)); board.shapes({rings: [['f2', 'fear']]}); board.stamp('f2 is safe', 'good');
    panel.innerHTML = `<div class="ph"><b>Safety check</b><span>${m[0]}</span></div><div class="okay"><b>${m[0]} holds.</b>${uci === 'e1e2' ? 'The rook guards f2 from the side. That was the move he was afraid of.' : 'Back on f1, the rook guards f2 again. Humble, and it works.'} Only two of your 28 legal moves did that.</div>`;
    say(uci === 'e1e2' ? '“Rook to e2. Fine. You saw it.”' : '“Back to f1. Humble. It works.”');
    $('#botClock').classList.remove('run'); $('#topClock').classList.add('run');
    await wait(1200); if (tab !== 'read') return;
    board.stamp(); board.move('g8', 'h8'); $('#botClock').classList.add('run'); $('#topClock').classList.remove('run');
    say('“Kh8. We go again.”');
    panel.insertAdjacentHTML('beforeend', `<div class="ri on" style="--c:var(--plan)"><i></i><span><b>His plan now</b>King off the diagonal, then ${san('…f5')}.</span></div><div class="acts"><button class="btn ghost" data-act="reset">Play move 10 again</button></div>`);
    board.shapes({arrows: [['f7', 'f5', 'plan']]}); state = 'done'; return;
  }
  warnMove(uci);
}
function warnMove(uci) {
  const m = ALL[uci], r = m[2]; state = 'warn'; pending = uci;
  board.move(uci.slice(0, 2), uci.slice(2, 4), true); board.dim(true, [uci.slice(2, 4), r.slice(0, 2)]);
  board.shapes({arrows: [[r.slice(0, 2), r.slice(2, 4), 'threat']], rings: [[r.slice(2, 4), 'threat']]});
  say('“Go on. Play it.”');
  const why = WHY[uci] || `${m[0]} doesn’t do anything about f2, and ${san(m[3].split(' ')[0])} comes next.`;
  panel.innerHTML = `<div class="ph"><b>Safety check</b><span>${m[0]}</span></div><div class="warn"><b>Before you send ${m[0]}…</b>${why}</div><div class="line-s">His line: <b>${m[3]}</b></div><div class="acts"><button class="btn" data-act="back">Take it back</button><button class="btn ghost" data-act="anyway">Play it anyway</button></div><p class="note">The safety check only speaks up when a move hands him something real. You can turn it off for any rival.</p>`;
}
async function playAnyway() {
  const uci = pending, m = ALL[uci], r = m[2]; state = 'busy';
  board.at[uci.slice(2, 4)]?.classList.remove('ghost'); board.dim(false); board.shapes();
  await wait(700); board.move(r.slice(0, 2), r.slice(2, 4)); board.stamp('He took it', 'bad'); board.shapes({rings: [[r.slice(2, 4), 'threat']]});
  say(uci === 'h2h3' ? '“You kicked my knight. It didn’t go home. It went to f2.”' : '“I was hoping you’d play that.”');
  panel.innerHTML = `<div class="ph"><b>Moment saved</b><span>${m[0]} → ${m[3].split(' ')[0]}</span></div><div class="warn"><b>That’s the trap.</b>${WHY[uci] || `${m[0]} left f2 with one defender.`}</div><div class="line-s">What comes next: <b>${m[3]}</b></div><p class="note">This position goes into Moments. He’ll set it up again, and you’ll get to replay it.</p><div class="acts"><button class="btn" data-act="reset">Rewind to move 10</button></div>`;
  state = 'done';
}
function tabCheck() { board.set(MAIN); board.last('f6', 'g4'); state = 'play'; warnMove('h2h3'); }
function tabFade() {
  board.set(MAIN); board.last('f6', 'g4'); board.shapes(); state = 'ask';
  say('“What am I threatening? Show me.”');
  panel.innerHTML = `<div class="ph"><b>Coaching that fades</b><span>per habit</span></div>
    <div class="ask"><small>Asked · his threat</small>“What am I threatening? Tap the square.”</div>
    <div id="fadeFb" class="note">Your threat hints are at <b style="color:var(--plan)">Asked</b>: he waits for you to find it before he says anything.</div>
    <div class="lvls">${[['His threat', 1], ['What he fears', 0], ['His plan', 0], ['Safety check', 0]].map(([n, i]) => `<div class="lvl"><span>${n}</span><div class="seg3">${['Shown', 'Asked', 'Silent'].map((s, j) => `<span class="${j === i ? 'on' : ''}">${s}</span>`).join('')}</div></div>`).join('')}</div>
    <p class="note">Spot his threats before he says a word and they go Silent. Miss a few and they come back.</p>`;
}
function fadeTap(sq) {
  const fb = $('#fadeFb');
  if (sq === 'f2') {
    state = 'done'; board.shapes({arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat']], rings: [['f2', 'fear']]}); board.stamp('Found before told', 'good');
    say('“You noticed. Most people don’t, this early.”');
    fb.innerHTML = `<b style="color:var(--fear)">Found it.</b> Knight and bishop on f2, one defender. That’s 10 of your last 13 threats found before he told you. Two more and threat hints go <b style="color:var(--fear)">Silent</b>.`;
    $$('.seg3')[0].children[1].classList.remove('on'); $$('.seg3')[0].children[2].classList.add('on');
  } else {
    fb.innerHTML = sq === 'g4' || sq === 'a7' ? 'That’s one of <i>his</i> pieces. What is it pointing at?' : 'Not there. Follow the line from his bishop on a7.';
    if (!(sq === 'g4' || sq === 'a7')) board.shapes({arrows: [['a7', 'c5', 'plan', 1]]});
  }
}
const REM = {
  e3e1: {ok: 1, san: 'Re1', reply: ['c7', 'c6'], t: 'Out of the knight’s reach, still on the e-file. Your edge survives.'},
  e3e2: {ok: 1, san: 'Re2', reply: ['a8', 'e8'], t: 'Out of the knight’s reach, and your e6 knight stays guarded. Level, and nothing lost.'},
  e6c7: {san: 'Nxc7', reply: ['d5', 'e3'], t: `Same as game 14: the pawn was free, and ${san('Nxe3')} takes your rook.`},
  e3d3: {san: 'Rd3', reply: ['g8', 'e6'], t: `The rook was the only guard on your e6 knight. ${san('Qxe6')}.`}
};
function tabMoment() {
  board.set(P26); board.last('b4', 'd5'); board.shapes({arrows: [['d5', 'e3', 'threat', 1]]}); state = 'play26';
  $('#ctab').innerHTML = `<img src="${AV.voss}" alt="">Game 14 · moment 3`;
  say('“Same position. Let’s see if you remember.”');
  panel.innerHTML = `<div class="ph"><b>Game 14 · Voss won</b><span>45 moves</span></div><div class="curve">${curveSVG()}</div>
    <div class="mom"><button class="g" aria-pressed="false"><span class="mv">10.Re2</span><span>You held f2. One of two moves that worked.</span></button><button class="s" aria-pressed="false"><span class="mv">19…Bf5</span><span>He slipped. You were a pawn better and didn’t notice.</span></button><button class="x" aria-pressed="true"><span class="mv">26.Nxc7?</span><span>The pawn that cost a rook. Replay it.</span></button></div>
    <div id="momFb" class="note">White to move. His knight on d5 is eyeing your rook on e3. Two rook moves hold.</div>`;
}
async function momentTap(sq) {
  if (state !== 'play26') return;
  const p = board.at[sq], mine = p && p.className.includes(' w');
  if (sel && sq !== sel && !mine) {
    const uci = sel + sq; sel = null; board.select(); board.dots();
    if (legal26 && !legal26.moves({verbose: true}).some(m => m.from + m.to === uci)) return;
    const r = REM[uci], fb = $('#momFb');
    if (!r) { fb.innerHTML = 'Not that one. He has an answer. Keep two things in view: the knight on d5 eyes your rook on e3, and that rook is the only guard on your e6 knight.'; board.shapes({arrows: [['d5', 'e3', 'threat']], rings: [['e6', 'plan']]}); return; }
    state = 'busy'; board.move(uci.slice(0, 2), uci.slice(2, 4)); board.shapes(); await wait(800); if (tab !== 'moment') return;
    board.move(r.reply[0], r.reply[1]); board.stamp(r.ok ? 'Held' : 'Same mistake', r.ok ? 'good' : 'bad');
    say(r.ok ? '“You’ve been paying attention.”' : '“Same pawn. Same price.”');
    fb.innerHTML = `<b style="color:${r.ok ? 'var(--fear)' : '#ff9db0'}">${r.san}.</b> ${r.t}`;
    panel.insertAdjacentHTML('beforeend', `<div class="acts"><button class="btn ghost" data-act="moment">Replay it</button></div>`);
    state = 'done'; return;
  }
  if (sel === sq) { sel = null; board.select(); board.dots(); return; }
  if (mine) { sel = sq; board.select(sq); board.dots(legal26 ? legal26.moves({square: sq, verbose: true}).map(m => m.to) : Object.keys(REM).filter(u => u.startsWith(sq)).map(u => u.slice(2))); }
}
function tabDuel() {
  board.set(MAIN); board.last('f6', 'g4'); board.shapes({arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat', 1]]}); state = 'idle';
  $('#topName').textContent = 'Sam K.'; $('#topSub').textContent = 'Friend · Black'; $('.pbar img').src = AV.wren;
  $('#ctab').innerHTML = `<span class="av2" style="background:#70a7ff26;color:var(--you)">SK</span>Duel with Sam · Italian`;
  say('“He’s got two pieces on f2. Your move, and he can’t hear me.”');
  panel.innerHTML = `<div class="ph"><b>Duel</b><span>two players, two private coaches</span></div>
    <div class="dcard"><div class="who"><span class="av2" style="background:#70a7ff26;color:var(--you)">YOU</span>Your read<em>private</em></div>His knight and bishop both hit ${san('f2')}, and only your king guards it. Deal with it first.</div>
    <div class="dcard"><div class="who"><span class="av2" style="background:#ffb54726;color:var(--plan)">SK</span>Sam’s read<em>private to Sam</em></div><span class="lock">If he plays h3, don’t retreat the knight. Look at Nxf2 first.</span></div>
    <p class="note">Each player’s coach is tuned to their own habits, and neither of you can see the other’s. Great moments become Reels you can send to each other.</p>`;
}
panel.addEventListener('click', e => {
  const l = e.target.closest('[data-lens]'), t = e.target.closest('[data-try]'), a = e.target.closest('[data-act]');
  if (l) showLens(l.dataset.lens);
  if (t && state === 'play') tryMove(t.dataset.try);
  if (a) ({reset: () => setTab('read'), back: () => setTab('read'), anyway: playAnyway, moment: () => setTab('moment')})[a.dataset.act]();
});
$$('#tourTabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.t)));
setTab('read');

/* ---------------- phone board ---------------- */
{ const pb = new Board($('#phoneBoard'), {fen: MAIN, coords: false, label: 'Game on a phone'}); pb.last('f6', 'g4'); pb.shapes({arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat', 1]]}); }

/* ---------------- the loop ---------------- */
const tick = `<svg><use href="#i-check"/></svg>`;
const LOOP = {
  moments: {h: 'Don’t review the loss. Replay the moment.', p: 'After every game he picks the two or three moments that decided it, including his own slips, and puts you back at the board. Same position, same rival.', li: ['The moments that mattered, not 40 engine lines', 'His mistakes too, so you learn to punish them', 'He sets the same trap again in a later game'],
    v: () => `<div class="lv-grid"><div class="card"><h4>Game 14 · Voss won<em>45 moves</em></h4>${curveSVG(110)}<div class="mom" style="margin-top:10px"><button class="g"><span class="mv">10.Re2</span><span>You held f2</span></button><button class="s"><span class="mv">19…Bf5</span><span>He slipped</span></button><button class="x" aria-pressed="true"><span class="mv">26.Nxc7?</span><span>The pawn that cost a rook</span></button></div></div><div class="card"><h4>Replay moment 3<em>white to move</em></h4><div data-b="p26"></div></div></div>`},
  notes: {h: 'He keeps notes on you. You get to read them.', p: 'Every rival builds a notebook of your habits from your games, with the positions to prove it. He plays to it. You watch it change.', li: ['Habits named in plain language, with examples', 'His plan for your next game, sealed until it’s over', 'Notes go quiet when the habit goes away'],
    v: () => `<div class="nb"><div class="nbi"><b>Plays Re1 early in the Italian</b><p>4 of 5 games. It leaves f2 guarded by the king alone, and he has started aiming knights and bishops at it.</p><small style="background:#ff5c7a1a;color:#ff9db0">He’s using this</small></div><div class="nbi"><b>Kicks pieces with h3 on reflex</b><p>Three times the knight jumped forward instead of back.</p><small style="background:#ffb5471a;color:var(--plan)">Recurring</small></div><div class="nbi"><b>Takes free pawns before checking threats</b><p>Game 14, 26.Nxc7: the pawn looked free, but his knight was already hitting your rook on e3.</p><small style="background:#ffb5471a;color:var(--plan)">Emerging</small></div><div class="nbi" style="border-style:dashed"><b>His plan for game 16</b><p class="lock">Get the bishop to a7 early, put a knight on g4, and wait for h3.</p><small style="background:#70a7ff1a;color:var(--you)">Opens after you play</small></div></div>`},
  daily: {h: 'One position a day. Read it, don’t solve it.', p: 'The Daily Read is the same position for everyone. Not “find the best move”: name his threat, his fear and his plan, then see how your read compares with your friends’.', li: ['Two minutes, every day', 'Scored on what you saw, not on one move', 'Compare reads with friends'],
    v: () => `<div class="lv-grid"><div class="card"><h4>Daily Read · 14 Dec<em>White to move</em></h4><div data-b="daily"></div></div><div class="card"><h4>Your read<em>3 of 3</em></h4><div class="read" style="margin-bottom:14px"><div class="ri on" style="--c:var(--threat)"><i></i><span><b>His threat</b>No tactic right now. f2 is covered twice.</span></div><div class="ri on" style="--c:var(--plan)"><i></i><span><b>His plan</b>${san('…f5')}, opening the f-file.</span></div><div class="ri on" style="--c:var(--fear)"><i></i><span><b>He fears</b>${san('h3')}: now it kicks the knight for real.</span></div></div><h4>Friends today<em>8 played</em></h4><div class="bars"><div><span>Named his plan</span><i style="--w:62%;--c:var(--plan)"></i><em>5/8</em></div><div><span>Named his fear</span><i style="--w:37%;--c:var(--fear)"></i><em>3/8</em></div><div><span>All three</span><i style="--w:25%;--c:var(--you)"></i><em>2/8</em></div></div></div></div>`},
  reels: {h: 'The best moments, cut for sharing.', p: 'The turning point of a game becomes a ten-second vertical clip with his voice and the arrows. One tap to send it, and a link that drops your friend into the same position.', li: ['Auto-cut from your Moments', 'His voice, your blunder, the arrows', 'Friends can play the position from the link'],
    v: () => `<div class="reel"><div class="top"><span>OUTPLAYED</span><span>MOMENT 3</span></div><div data-b="reel"></div><div class="cap">“You kicked my knight. It didn’t go home. It went to f2.”</div><div style="display:flex;align-items:center;gap:8px;font-size:12px;color:#c9cbcf"><img src="${AV.voss}" alt="" style="width:22px;height:22px;border-radius:6px">Dante Voss · 10.h3?</div><div class="pr"></div></div>`},
  receipts: {h: 'Every sentence comes with a receipt.', p: 'A language model on its own will invent tactics. Voss can’t. Every claim is checked against Stockfish and the board before you see it, and anything that fails is withheld. Tap a sentence to see why it’s true.', li: ['Moves, threats and lines verified first', 'Failed claims never reach you', 'He never says his move was the best one'],
    v: () => `<div class="nb"><div class="nbi"><b style="font-family:var(--voice);font-style:italic;font-weight:400;font-size:17px">“If you play h3, my knight takes on f2, and your rook goes next.”</b><div class="receipt" style="margin-top:10px"><span class="ok">✓ checked</span> · line <b>h3 Nxf2 Qe2 Nxd3+ Kh2 Nxe1</b><br>Stockfish after h3: White −6.8 · every move legal · rook on e1 captured</div></div><div class="nbi"><b style="font-family:var(--voice);font-style:italic;font-weight:400;font-size:17px">“Only two of your moves hold here.”</b><div class="receipt" style="margin-top:10px"><span class="ok">✓ checked</span> · 28 legal moves · <b>Re2 +0.1</b> · <b>Rf1 0.0</b> · next best d4 −2.3</div></div><div class="nbi" style="border-color:#ff5c7a44"><b style="font-family:var(--voice);font-style:italic;font-weight:400;font-size:17px;color:var(--muted)" class="no">“Qe2 defends everything.”</b><div class="receipt" style="margin-top:10px"><span style="color:#ff9db0">✕ withheld</span> · refuted by <b>Bxf2+ Kh1 Bxe1</b> · you never saw this line</div></div></div>`},
  climb: {h: 'A season is a set of habits.', p: 'Progress isn’t a number going up. It’s a path through the habits strong players have, each chapter played against the rival who tests it hardest.', li: ['Chapters you play, not lessons you watch', 'Each rival guards a habit', 'A finished chapter means hints that stay silent'],
    v: () => `<div class="climb"><div class="ch"><img src="${AV.voss}" alt=""><span><b>1 · See his threat</b><small>Dante Voss · 15 games</small></span><span class="st" style="background:#41d99b1a;color:var(--fear)">Silent</span></div><div class="ch"><img src="${AV.calder}" alt=""><span><b>2 · Read his plan</b><small>Ines Calder · in progress</small></span><span class="st" style="background:#ffb5471a;color:var(--plan)">Asked</span></div><div class="ch"><img src="${AV.voss}" alt=""><span><b>3 · Check before you move</b><small>Dante Voss · safety check fades</small></span><span class="st" style="background:#70a7ff1a;color:var(--you)">Shown</span></div><div class="ch lockd"><img src="${AV.vale}" alt=""><span><b>4 · Calculate under fire</b><small>Juno Vale</small></span><span class="st" style="background:#ffffff0d;color:var(--dim)">Locked</span></div><div class="ch lockd"><img src="${AV.wren}" alt=""><span><b>5 · Convert the win</b><small>Tobias Wren</small></span><span class="st" style="background:#ffffff0d;color:var(--dim)">Locked</span></div></div>`}
};
const MB = {
  p26: {fen: P26, last: ['b4', 'd5'], s: {arrows: [['d5', 'e3', 'threat']]}},
  daily: {fen: AFTER_KH8, last: ['g8', 'h8'], s: {arrows: [['f7', 'f5', 'plan']], rings: [['f2', 'fear']]}},
  reel: {fen: 'r1bq1rk1/bpp2ppp/p1np4/4p3/4P3/1BPP1N1P/PP1N1nP1/R1BQR1K1 w - - 0 11', last: ['g4', 'f2'], s: {arrows: [['f2', 'd1', 'threat'], ['f2', 'd3', 'threat', 1]], rings: [['f2', 'threat']]}}
};
function mountBoards(root) {
  $$('[data-b]', root).forEach(el => { const d = MB[el.dataset.b], b = new Board(el, {fen: d.fen, coords: false, label: 'Chess position'}); b.last(...d.last); b.shapes(d.s); });
}
function setLoop(k) {
  $$('#loopTabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.l === k));
  const L = LOOP[k];
  $('#ltext').innerHTML = `<h3>${L.h}</h3><p>${L.p}</p><ul>${L.li.map(x => `<li>${tick}${x}</li>`).join('')}</ul>`;
  const v = $('#lview'); v.innerHTML = L.v(); v.style.animation = 'none'; v.offsetHeight; v.style.animation = ''; mountBoards(v);
}
$$('#loopTabs button').forEach(b => b.addEventListener('click', () => setLoop(b.dataset.l)));
setLoop('moments');
$$('a[href="#daily"]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); setLoop('daily'); $('#loop').scrollIntoView({behavior: reduce ? 'auto' : 'smooth'}); }));

/* ---------------- grid ---------------- */
const G = [
  ['Safety check', 'Before a move goes, he looks at it. If it hands him something real, you see his answer and choose.', `<div class="warn" style="font-size:12.5px"><b>Before you send h3…</b>${san('Nxf2')} hits your queen, then ${san('Nxd3+')} wins the rook.</div><div class="acts"><span class="btn" style="height:28px;font-size:12px">Take it back</span><span class="btn ghost" style="height:28px;font-size:12px">Play it anyway</span></div>`],
  ['Ask him anything', 'What do you want? Why not h3? He answers about the position in front of you, out loud if you like.', `<div class="dcard" style="align-self:flex-end;background:#70a7ff14;border-color:#70a7ff33">Why not h3?</div><div class="dcard" style="font:italic 400 15px/1.35 var(--voice);color:var(--ink)">“Because the knight doesn’t go home. It goes to f2.”</div>`],
  ['Strength you pick', 'Club, Master or Grandmaster, per game. They play like people at that level, slips included.', `<div class="seg3" style="max-width:260px;margin:0 auto;width:100%"><span>Club</span><span>Master</span><span class="on">GM</span></div><p class="note" style="text-align:center">Plays like a grandmaster, not an engine.</p>`],
  ['No numbers mid-game', 'No eval bar, no centipawns. Sentences you can act on, while the move still matters.', `<div class="read"><div class="ri on" style="--c:var(--threat)"><i></i><span><b>His threat</b>Nxf2, hitting your queen.</span></div><div class="ri" style="--c:var(--plan)"><i></i><span><b>His plan</b>…Kh8 and …f5.</span></div></div>`],
  ['Your read, not a rating', 'A record of what you see: threats found before told, plans named, checks before moving.', `<div class="bars"><div><span>Threats found first</span><i style="--w:77%;--c:var(--threat)"></i><em>10/13</em></div><div><span>Plans named</span><i style="--w:40%;--c:var(--plan)"></i><em>4/10</em></div><div><span>Checked first</span><i style="--w:58%;--c:var(--you)"></i><em>7/12</em></div></div>`],
  ['Duels', 'Play a friend with a private coach each. Neither of you can see the other’s read.', `<div style="display:flex;justify-content:center;gap:14px;align-items:center"><span class="av2" style="width:52px;height:52px;line-height:52px;font-size:14px;border-radius:14px;background:#70a7ff26;color:var(--you)">YOU</span><svg style="width:20px;height:20px;color:var(--dim)"><use href="#i-swords"/></svg><span class="av2" style="width:52px;height:52px;line-height:52px;font-size:14px;border-radius:14px;background:#ffb54726;color:var(--plan)">SK</span></div>`],
  ['Voice', 'Say your move, hear his answer. Every rival has a voice of their own.', `<div style="display:flex;align-items:center;gap:3px;justify-content:center;height:60px">${Array.from({length: 34}, (_, i) => `<i style="width:3px;border-radius:2px;background:${i > 22 ? '#2c3036' : '#f4f4f2'};height:${10 + Math.round(Math.abs(Math.sin(i * 1.7)) * 40)}px"></i>`).join('')}</div><p class="note" style="text-align:center">“Rook to e2.”</p>`],
  ['Import your games', 'Bring your history from Lichess or Chess.com and his notebook starts on day one.', `<div class="nb"><div class="nbi" style="padding:9px 12px"><b style="font-size:13px">Lichess · 412 games</b><p>Imported · 3 habits found</p></div><div class="nbi" style="padding:9px 12px"><b style="font-size:13px">Chess.com · 1,086 games</b><p>Importing…</p></div></div>`],
  ['Works everywhere', 'iPhone, Android and the web. Your game, your Moments and your notebook follow you.', `<div style="display:flex;justify-content:center;gap:10px;font:500 12px var(--mono);color:var(--soft)"><span class="chipb">iPhone</span><span class="chipb">Android</span><span class="chipb">Web</span></div>`]
];
$('#grid').innerHTML = G.map(([t, p, v]) => `<div class="gc"><div class="gv">${v}</div><div class="gt"><b>${t}</b><p>${p}</p></div></div>`).join('');

/* ---------------- quotes ---------------- */
const rc = t => `<span class="rcpt"><svg><use href="#i-check"/></svg>${t}</span>`;
const Q = [
  ['hero', 'You kicked my knight. It didn’t go home. It went to f2.', 'voss', 'Dante Voss', 'after 10.h3, game 12', rc('h3 Nxf2 · checked')],
  ['', 'Only two moves hold here. You have twenty-eight to choose from.', 'voss', 'Dante Voss', 'move 10, Italian', rc('28 legal · 2 hold')],
  ['', 'You have plenty of moves. None of them go anywhere.', 'calder', 'Ines Calder', 'The Squeeze', rc('no tactics claimed')],
  ['', 'A pawn up and you’re rushing. I have all night.', 'wren', 'Tobias Wren', 'The Wall', rc('no tactics claimed')],
  ['', 'Nxc7 was free, was it? Count the rook on e3 again.', 'vale', 'Juno Vale', 'reviewing your game 14', rc('Nxc7 Nxe3 · checked')]
];
$('#quotes').innerHTML = Q.map(([c, q, a, n, s, r]) => `<figure class="qc ${c}"><blockquote>“${q}”</blockquote><figcaption class="meta"><img src="${AV[a]}" alt=""><span><b>${n}</b>${s}</span>${r}</figcaption></figure>`).join('');
})();
