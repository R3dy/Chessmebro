/* OUTPLAYED: page behaviour. Chess data below was checked with Stockfish 19. */
(() => {
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const COL = {threat: '#f2545b', insight: '#7fe0c8', lamp: '#f0b867', you: '#8fb7ff', bone: '#efe6d6'};
const wait = ms => new Promise(r => setTimeout(r, reduce ? Math.min(ms, 120) : ms));

/* ================= Voss portraits ================= */
const FACES = ['calm', 'pleased', 'impressed', 'think'];
let faceURL = f => `img/voss-${f}.jpg`;
// Drawn stand-in, used only if the photographic portraits are not present.
function drawnFace(f) {
  const eyeY = f === 'think' ? 176 : 166, lid = f === 'pleased' ? 4 : f === 'impressed' ? 7 : 5;
  const brow = f === 'impressed' ? 146 : f === 'pleased' ? 152 : 150;
  const mouth = f === 'pleased' ? 'M180 222q22 12 44 -2' : f === 'think' ? 'M184 224h34' : 'M182 222q20 4 40 0';
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 440'><defs><radialGradient id='g' cx='.82' cy='.12' r='1'><stop offset='0' stop-color='#6b4518'/><stop offset='.38' stop-color='#21170e'/><stop offset='1' stop-color='#0c0a08'/></radialGradient><linearGradient id='r' x1='1' y1='0' x2='.35' y2='.2'><stop offset='0' stop-color='#ffd59a'/><stop offset='1' stop-color='#ffd59a' stop-opacity='0'/></linearGradient><linearGradient id='s' x1='1' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#3a2a1a'/><stop offset='.5' stop-color='#15100b'/></linearGradient></defs><rect width='400' height='440' fill='url(#g)'/><path d='M30 440c8-70 52-110 110-126 18-5 30-14 34-30h52c4 16 16 25 34 30 58 16 102 56 110 126z' fill='url(#s)'/><path d='M200 70c-48 0-80 38-80 92 0 62 36 110 80 110s80-48 80-110c0-54-32-92-80-92z' fill='#16110c' stroke='url(#r)' stroke-width='5'/><path d='M126 128c10-50 44-70 78-70 38 0 66 22 74 62-20-22-44-30-76-30-30 0-56 12-76 38z' fill='#0a0806'/><path d='M164 ${brow}q16-7 30 0M210 ${brow}q16-7 30 0' stroke='#f0b867' stroke-opacity='.35' stroke-width='3' fill='none' stroke-linecap='round'/><ellipse cx='179' cy='${eyeY}' rx='9' ry='${lid}' fill='#f0b867' fill-opacity='.55'/><ellipse cx='225' cy='${eyeY}' rx='9' ry='${lid}' fill='#ffd59a' fill-opacity='.8'/><path d='${mouth}' stroke='#f0b867' stroke-opacity='.4' stroke-width='3' fill='none' stroke-linecap='round'/><path d='M262 300l6 140M138 300l-6 140' stroke='#0a0806' stroke-width='3'/></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
function paintFaces() {
  $$('.portrait').forEach(p => { p.style.backgroundImage = `url("${faceURL(p.dataset.face || 'calm')}")`; });
  $$('[data-bg]').forEach(p => { p.style.backgroundImage = `url("${faceURL(p.dataset.bg)}")`; });
  $$('[data-faces]').forEach(el => { el.querySelectorAll('.face').forEach(n => n.remove()); const n = document.createElement('div'); n.className = 'face on'; n.style.backgroundImage = `url("${faceURL(el.dataset.faces)}")`; el.prepend(n); });
  $$('[data-ava], .pbar .pa:not(.me), [data-cam]').forEach(el => { el.style.backgroundImage = `url("${faceURL(el.dataset.cam !== undefined ? 'pleased' : 'calm')}")`; });
  buildMatchFaces();
}
let faceEls = {};
function buildMatchFaces() {
  const host = $('#mFaces'); host.querySelectorAll('.face').forEach(n => n.remove()); faceEls = {};
  FACES.forEach(f => { const n = document.createElement('div'); n.className = 'face'; n.style.backgroundImage = `url("${faceURL(f)}")`; host.prepend(n); faceEls[f] = n; });
  setFace(curFace, true);
}
let curFace = 'calm';
const MOODS = {calm: 'Watching', pleased: 'Interested', impressed: 'Impressed', think: 'Thinking'};
function setFace(f, force) {
  if (f === curFace && !force) return; curFace = f;
  Object.entries(faceEls).forEach(([k, n]) => { n.classList.toggle('on', k === f); n.classList.toggle('breathe', k === f); });
  const m = $('#mood'); m.textContent = MOODS[f];
  m.style.color = f === 'impressed' ? COL.insight : f === 'pleased' ? COL.lamp : ''; m.style.borderColor = f === 'impressed' ? '#7fe0c866' : f === 'pleased' ? '#f0b86766' : '';
}
{ const probe = new Image(); probe.onload = paintFaces; probe.onerror = () => { faceURL = drawnFace; paintFaces(); }; probe.src = faceURL('calm'); }

/* ================= audio ================= */
const CLIPS = {
  watched: {src: 'audio/watched.mp3', text: 'I’ve watched your last three games. You kick knights with h3. Let’s see if you do it again.'},
  yourmove: {src: 'audio/your-move.mp3', text: 'Your move. Take all the time you need.'},
  kicked: {src: 'audio/kicked.mp3', text: 'You kicked my knight. It didn’t go home. It went to f2.'},
  sawit: {src: 'audio/saw-it.mp3', text: 'Rook to e2. Fine. You saw it. I’ll find something else.'}
};
let audio = null, audioBtn = null;
function stopClip() { if (audio) { audio.pause(); audio = null; } if (audioBtn) { audioBtn.classList.remove('playing'); const u = audioBtn.querySelector('use'); if (u && u.getAttribute('href') === '#i-stop') u.setAttribute('href', '#i-play'); audioBtn = null; } $('#caption').classList.remove('on'); $('#speech').classList.remove('talk'); }
function playClip(name, btn, {caption = false} = {}) {
  const was = audioBtn === btn && btn; stopClip(); if (was) return;
  const c = CLIPS[name]; audio = new Audio(c.src); audioBtn = btn || null;
  if (btn) { btn.classList.add('playing'); const u = btn.querySelector('use'); if (u) u.setAttribute('href', '#i-stop'); }
  if (caption) { const cap = $('#caption'); cap.textContent = '“' + c.text + '”'; cap.classList.add('on'); }
  const me = audio, end = () => { if (audio === me) stopClip(); };
  audio.onended = end;
  audio.onerror = () => setTimeout(end, 3800); // no file: keep the caption up long enough to read
  audio.play().catch(() => {});
  return audio;
}
$('#hear').addEventListener('click', e => playClip('watched', e.currentTarget, {caption: true}));
$$('.play[data-clip]').forEach(b => b.addEventListener('click', () => playClip(b.dataset.clip, b)));

/* ================= board ================= */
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

/* ================= positions ================= */
// 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3 d6 6.O-O O-O 7.Re1 a6 8.Bb3 Ba7 9.Nbd2 Ng4. White to move.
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

/* ================= tone ================= */
let tone = 'rival';
const L = {
  start: {coach: 'Look at my knight on g4 and my bishop on a7. Where are they both pointing?', rival: 'Your f2 pawn looks lonely.', ruthless: 'You have one good move here. Maybe two. Most people find neither.'},
  watch: {coach: 'His knight and bishop point the same way. Count what each side has on that square.', rival: 'He keeps glancing at your kingside.', ruthless: 'He isn’t hiding it. He doesn’t think he has to.'},
  found: {coach: 'Exactly. Two attackers, one defender. Now find a move that adds a second defender.', rival: 'You noticed. Most people don’t, at this point in a game.', ruthless: 'Seeing it is half. Stopping it is the half that counts.'},
  e1e2: {coach: 'Re2 guards f2 from the side. One of only two moves that hold here, and you found it.', rival: 'Rook to e2. Fine. You saw it. I’ll find something else.', ruthless: 'Re2. Correct. Don’t expect applause.'},
  e1f1: {coach: 'Rf1 guards f2 again. Admitting the rook belonged there is a good habit.', rival: 'Back to f1. Humble. It works.', ruthless: 'Retreating already? It holds. Barely.'},
  tempt: {coach: 'Before you commit, look at what my pieces can reach.', rival: 'Go on. Play it.', ruthless: 'Please. Play it.'},
  punish: {coach: 'Here’s what that allowed. Watch the knight.', rival: 'I was hoping you’d play that.', ruthless: 'Thank you.'},
  kicked: {coach: 'h3 kicks the knight, but it doesn’t retreat. It takes on f2.', rival: 'You kicked my knight. It didn’t go home. It went to f2.', ruthless: 'h3. Every time. f2, thank you.'}
};
const ANSWERS = {
  want: {coach: 'f2. Only your king guards it, and I have two pieces aimed at it.', rival: 'Your f2 pawn. I thought that was obvious.', ruthless: 'f2. Then your rook on e1. In that order.'},
  h3: {coach: 'Because the knight doesn’t have to retreat. Nxf2 hits your queen, and Nxd3+ next is a discovered check.', rival: 'Try it. I’d enjoy explaining.', ruthless: 'Because I’ve watched you play it in three games. Go ahead.'},
  plan: {coach: 'My king steps off the diagonal first. Next I want …f5, to open the f-file toward your king.', rival: 'Kh8 first. Then f5, and we talk about your king.', ruthless: 'f5. You’ll see it soon enough.'},
  worried: {coach: 'h3. Now that f2 is covered, kicking my knight actually works, and it has to go back.', rival: 'h3. Now it works. Don’t tell anyone I said that.', ruthless: 'Nothing. Fine: h3, now that f2 is safe.'}
};

/* ================= the match ================= */
const strip = $('#strip');
function drawStrip(extra = []) {
  const all = HISTORY.concat(extra);
  strip.innerHTML = all.map((m, i) => (i % 2 ? '' : `<span class="n">${i / 2 + 1}.</span>`) + `<span class="${i === all.length - 1 ? 'cur' : ''}">${m}</span>`).join(' ');
}
let mb, legal = null, state = 'start', sel = null, pending = null, voiceOn = true, strength = 'Grandmaster';
const rbody = $('#rbody'), answer = $('#answer');
function vsay(text, meta, clip) {
  const q = $('#vsay'); q.textContent = text; $('#vsayMeta').textContent = meta || '';
  const sp = $('#speech'); sp.classList.add('talk'); clearTimeout(vsay.t);
  vsay.t = setTimeout(() => sp.classList.remove('talk'), Math.min(4200, 900 + text.length * 45));
  if (clip && voiceOn && tone === 'rival') { stopClip(); playClip(clip); }
}
function setState(txt, kind = '', sub = '') {
  const s = $('#state'); s.className = 'state ' + kind; $('#stateTxt').textContent = txt; $('#stateSub').textContent = sub;
}
function setClock(who) { $('#yClock').classList.toggle('run', who === 'you'); $('#vClock').classList.toggle('run', who === 'voss'); }
function body(html) { rbody.innerHTML = html; rbody.style.animation = 'none'; rbody.offsetHeight; rbody.style.animation = ''; }
function asks(list) {
  answer.textContent = '';
  $('#askRow').innerHTML = list.map(([k, t]) => `<button type="button" class="chip" data-ask="${k}">${t}</button>`).join('');
}
function tryChips() {
  return `<div class="lbl">Or try a move</div><div class="tries">${TRIES.map(u => `<button type="button" class="chip" data-try="${u}"><span class="san">${ALL[u][0]}</span></button>`).join('')}</div>`;
}

function matchStart() {
  state = 'start'; sel = null; pending = null;
  mb.set(MAIN); mb.last('f6', 'g4'); mb.tell('f2');
  drawStrip(); setFace('think'); setClock('you');
  setState('Your move', '', 'move 10');
  vsay(L.start[tone], '9…Ng4');
  $('#watchTxt').textContent = L.watch[tone];
  $('#watch').style.display = '';
  body(`<h3>Something just changed. <em>Can you see it?</em></h3>
    <p>His knight jumped to g4. He’s looking at your kingside and the board is glowing where he’s looking.</p>
    <div class="acts"><button class="btn p" type="button" data-act="call">Call his tell</button></div>
    ${tryChips()}`);
  asks([['want', 'What do you want?'], ['h3', 'Why not h3?']]);
}
function callMode() {
  state = 'call'; mb.tell(); setFace('calm');
  setState('Call it', 'think', 'tap a square');
  body(`<h3>Tap the square <em>he’s after.</em></h3><p>One of your pieces or pawns. Take your time; your clock is the only one running.</p>
    <div class="acts"><button class="btn" type="button" data-act="start">Never mind</button></div>`);
}
function found() {
  state = 'found'; mb.dim(false); setFace('impressed');
  mb.shapes({arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat']], rings: [['f2', 'insight']]});
  mb.stamp('You read it', 'good'); setTimeout(() => state === 'found' && mb.stamp(), 1600);
  setState('You read it', 'insight', 'f2');
  vsay(L.found[tone], 'Voss');
  body(`<h3>Two attackers. <em>One defender.</em></h3>
    <div class="fact"><i style="background:${COL.threat}"></i><span>His knight on g4 and bishop on a7 both hit <span class="san">f2</span>. Only your king guards it.</span></div>
    <div class="fact"><i style="background:${COL.lamp}"></i><span>If he takes, the knight forks your queen and the d3 pawn, and <span class="san">Nxd3+</span> next is a discovered check.</span></div>
    <p>Find a move that guards f2 a second time. There are only two. Play it on the board.</p>
    ${tryChips()}`);
  asks([['want', 'What do you want?'], ['h3', 'Why not h3?']]);
}
function hint(sq) {
  const near = sq === 'g4' || sq === 'a7';
  const p = $('.rbody p', rbody);
  if (p) p.innerHTML = near ? `That’s one of <em>his</em> pieces. What is it looking at?` : `Not there. Follow the line from his bishop on a7.`;
  if (!near) mb.shapes({arrows: [['a7', 'b6', 'lamp', 1]]});
}

function matchTap(sq) {
  if (state === 'busy' || state === 'warn') return;
  if (state === 'call') { if (sq === 'f2') found(); else hint(sq); return; }
  if (state === 'done') return;
  const p = mb.at[sq], mine = p && p.className.includes(' w');
  if (sel && sq !== sel && !mine) { tryMove(sel + sq); return; }
  if (sel === sq) { sel = null; mb.select(); mb.dots(); return; }
  if (mine) { sel = sq; mb.select(sq); mb.dots(targets(sq)); return; }
  sel = null; mb.select(); mb.dots();
}
function targets(from) {
  if (legal) return legal.moves({square: from, verbose: true}).map(m => m.to);
  return Object.keys(ALL).filter(u => u.startsWith(from)).map(u => u.slice(2));
}
function tryMove(uci) {
  sel = null; mb.select(); mb.dots();
  const m = ALL[uci]; if (!m) return;
  mb.stamp();
  if (m[1] > -1) return goodMove(uci);
  // second look: show the move, dim the board, show what he answers
  state = 'warn'; pending = uci; mb.tell();
  const [f, t] = [uci.slice(0, 2), uci.slice(2, 4)], r = m[2];
  mb.move(f, t, true); mb.dim(true, [t, r.slice(0, 2), 'f2', 'e1', 'd1']);
  mb.shapes({arrows: [[r.slice(0, 2), r.slice(2, 4), 'threat']], rings: [[r.slice(2, 4), 'threat']]});
  setFace('pleased'); vsay(L.tempt[tone], 'Voss');
  setState('Second look', 'threat', m[0]);
  const why = WHY[uci] || `${m[0]} doesn’t do anything about f2. <span class="san">${m[3].split(' ')[0]}</span> comes next, and his pieces pour in.`;
  body(`<h3>He wants you <em>to play that.</em></h3><p>${why}</p>
    <div class="line">His line: <b>${m[3]}</b></div>
    <div class="acts"><button class="btn p" type="button" data-act="back">Take it back</button><button class="btn" type="button" data-act="anyway">Play ${m[0]} anyway</button></div>`);
  $$('[data-try]', rbody).forEach(b => b.classList.toggle('bad', b.dataset.try === uci));
}
function takeBack() {
  const uci = pending; pending = null;
  matchStart();
  mb.tell(); setFace('calm');
  setState('Your move', '', 'move 10');
  vsay(tone === 'coach' ? 'Good. Count the attackers on f2 first.' : tone === 'ruthless' ? 'Pity.' : 'Changed your mind? Interesting.', 'Voss');
  body(`<h3>Back to move 10. <em>Look again.</em></h3>
    <p>Count the attackers on <span class="san">f2</span>, then the defenders. Your move has to change that count.</p>
    <div class="acts"><button class="btn" type="button" data-act="call">Call his tell</button></div>${tryChips()}`);
  $$('[data-try]', rbody).forEach(b => b.classList.toggle('bad', b.dataset.try === uci));
}
async function playAnyway() {
  const uci = pending, m = ALL[uci]; state = 'busy';
  const piece = mb.at[uci.slice(2, 4)]; if (piece) piece.classList.remove('ghost');
  mb.dim(false); mb.shapes(); setClock('voss'); setFace('think');
  setState('He’s thinking', 'think', ''); drawStrip([m[0]]);
  body(`<h3>${m[0]}. <em>Played.</em></h3><p>He doesn’t look surprised.</p>`);
  await wait(1100);
  const r = m[2]; mb.move(r.slice(0, 2), r.slice(2, 4)); drawStrip([m[0], m[3].split(' ')[0]]);
  mb.shapes({rings: [[r.slice(2, 4), 'threat']]}); mb.stamp('Mistake', 'bad'); setFace('pleased'); setClock('you');
  const kicked = uci === 'h2h3';
  vsay(kicked ? L.kicked[tone] : L.punish[tone], '10…' + m[3].split(' ')[0], kicked ? 'kicked' : null);
  setState('He took it', 'threat', `${m[0]} → ${m[3].split(' ')[0]}`);
  state = 'done';
  body(`<h3>That’s the trap. <em>Now you’ve seen it.</em></h3>
    <p>${WHY[uci] || `${m[0]} left f2 with a single defender, and he took it.`}</p>
    <div class="line">What comes next: <b>${m[3]}</b></div>
    <div class="fact"><i style="background:${COL.lamp}"></i><span>He’ll remember you played this. Expect to see f2 again.</span></div>
    <div class="acts"><button class="btn p" type="button" data-act="rewind">Rewind to move 10</button></div>`);
  asks([['want', 'What do you want?']]);
}
async function goodMove(uci) {
  const m = ALL[uci], sawFirst = state !== 'found'; state = 'busy'; mb.tell(); mb.shapes();
  mb.move(uci.slice(0, 2), uci.slice(2, 4)); drawStrip([m[0]]);
  mb.shapes({rings: [['f2', 'insight']]}); mb.stamp(uci === 'e1e2' ? 'You held f2' : 'f2 is safe', 'good');
  setFace('impressed'); setClock('voss');
  setState('You held f2', 'insight', m[0]);
  vsay(L[uci][tone], '10.' + m[0], uci === 'e1e2' ? 'sawit' : null);
  body(`<h3>${m[0]}. <em>${sawFirst ? 'You saw it on your own.' : 'Read it, then stopped it.'}</em></h3>
    <p>${uci === 'e1e2' ? 'The rook guards f2 from the side. Now it has two defenders, and his attack has nothing to take.' : 'Back on f1, the rook guards f2 again. Less ambitious than Re2, but it holds just as well.'}</p>
    <div class="fact"><i style="background:${COL.insight}"></i><span>Only two of your 28 legal moves held here. You found one.</span></div>`);
  await wait(1500);
  mb.stamp(); mb.move('g8', 'h8'); drawStrip([m[0], 'Kh8']); setClock('you'); setFace('calm');
  setState('Your move', '', 'move 11'); state = 'done';
  if (!(voiceOn && tone === 'rival' && uci === 'e1e2')) vsay(tone === 'coach' ? 'I’ll tuck my king into the corner. Your move.' : tone === 'ruthless' ? 'Kh8. Try to keep up.' : 'Kh8. We go again.', '10…Kh8');
  rbody.insertAdjacentHTML('beforeend', `<p>He tucked his king into the corner with <span class="san">Kh8</span>. Ask him what he’s planning, or play the position again.</p><div class="acts"><button class="btn" type="button" data-act="rewind">Play move 10 again</button></div>`);
  asks([['plan', 'What’s your plan?'], ['worried', 'What worries you?']]);
}
function ask(k) {
  answer.textContent = '“' + ANSWERS[k][tone] + '”';
  $$('[data-ask]').forEach(b => b.classList.toggle('on', b.dataset.ask === k));
  if (k === 'plan') mb.shapes({arrows: [['f7', 'f5', 'lamp']], rings: [['f2', 'insight']]});
  if (k === 'worried') mb.shapes({arrows: [['h2', 'h3', 'you']], rings: [['g4', 'lamp']]});
  if (k === 'want' && (state === 'start' || state === 'found')) mb.shapes({arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat', 1]]});
  if (k === 'h3' && state === 'start') mb.shapes({arrows: [['h2', 'h3', 'you'], ['g4', 'f2', 'threat', 1]]});
}

function initMatch() {
  mb = new Board($('#matchBoard'), {label: 'Your game against Voss. You play White.', tap: matchTap});
  matchStart();
  $('.win.app').addEventListener('click', e => {
    const a = e.target.closest('[data-act]'), t = e.target.closest('[data-try]'), q = e.target.closest('[data-ask]');
    if (a) ({call: callMode, start: matchStart, back: takeBack, anyway: playAnyway, rewind: matchStart})[a.dataset.act]();
    if (t && (state === 'start' || state === 'found')) tryMove(t.dataset.try);
    if (q) ask(q.dataset.ask);
  });
  $('#voiceToggle').addEventListener('click', e => { voiceOn = !voiceOn; e.currentTarget.setAttribute('aria-pressed', voiceOn); if (!voiceOn) stopClip(); toast(voiceOn ? 'Voss will speak out loud' : 'Voss will stay in text'); });
  // chess.js for full legal-move dots (falls back to the move table if unavailable)
  import('/vendor/chess.js/chess.js').then(mod => { legal = new mod.Chess(MAIN); }).catch(() => {});
}

/* ================= tone controls (shared) ================= */
const TONE_DESC = {coach: 'Patient. Explains his ideas and points you toward the answer.', rival: 'Competitive and dry. Gives you tells, not answers.', ruthless: 'Says as little as possible. Punishes everything.'};
function setTone(t) {
  tone = t;
  $$('#tone button, #tone2 button').forEach(b => { const on = b.dataset.tone === t; b.setAttribute('aria-pressed', on); b.classList.toggle('lampon', on); });
  $('#toneDesc').textContent = TONE_DESC[t];
  // re-voice the current moment
  if (state === 'start') { vsay(L.start[t], '9…Ng4'); $('#watchTxt').textContent = L.watch[t]; }
  else if (state === 'found') vsay(L.found[t], 'Voss');
  else if (state === 'warn') vsay(L.tempt[t], 'Voss');
  const on = $('[data-ask].on'); if (on) ask(on.dataset.ask);
}
$$('#tone button, #tone2 button').forEach(b => b.addEventListener('click', () => setTone(b.dataset.tone)));

/* ================= mini boards ================= */
const MINI = {
  tell: {fen: MAIN, last: ['f6', 'g4'], tell: 'f2'},
  call: {fen: MAIN, last: ['f6', 'g4'], shapes: {arrows: [['g4', 'f2', 'threat'], ['a7', 'f2', 'threat']], rings: [['f2', 'insight']]}},
  hide: {fen: AFTER_KH8, last: ['g8', 'h8']},
  n1: {fen: 'r1bq1rk1/bpp2ppp/p1np4/4p3/4P1n1/1BPP1N1P/PP1N1PP1/R1BQR1K1 b - - 0 10', last: ['h2', 'h3'], shapes: {arrows: [['g4', 'f2', 'threat']]}},
  n2: {fen: 'r5qk/1pN3p1/p2n3p/3n1r2/8/4RN1P/PP3PP1/R2Q2K1 b - - 0 26', last: ['e6', 'c7'], shapes: {arrows: [['d5', 'e3', 'threat']]}},
  n3: {fen: 'r1bq1r1k/bpp3pp/p1n5/5nN1/2Bp4/5N1P/PP2RPP1/R1BQ2K1 b - - 0 17', last: ['b3', 'c4'], shapes: {arrows: [['c4', 'g8', 'insight', 1]]}},
  stream: {fen: MAIN, last: ['f6', 'g4'], tell: 'f2'}
};
function initMinis() {
  $$('[data-mini]').forEach(el => {
    const d = MINI[el.dataset.mini], b = new Board(el, {fen: d.fen, coords: false, label: 'Chess position'});
    if (d.last) b.last(...d.last); if (d.tell) b.tell(d.tell); if (d.shapes) b.shapes(d.shapes);
  });
  const hb = new Board($('#heroBoard'), {fen: MAIN, coords: false, label: 'Your game against Voss'}); hb.last('f6', 'g4'); hb.tell('f2');
}

/* ================= rivalry ================= */
function initRivalry() {
  const games = 'LLWLDLWLLWWLWLW'.split(''), trap = [4, 9, 12, 15];
  $('#ledger').innerHTML = games.map((r, i) => `<span class="${r}${trap.includes(i + 1) ? ' trap' : ''}" title="Game ${i + 1}">${r}</span>`).join('');
  $('#ledger').setAttribute('aria-label', 'Game by game: ' + games.join(' '));
  // illustrative trend: threats spotted per 10, games 1..15
  const pts = [1, 1, 2, 2, 3, 2, 3, 4, 4, 5, 5, 6, 6, 7, 7];
  const xy = pts.map((v, i) => [i / (pts.length - 1) * 300, 104 - v * 12]);
  const path = xy.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ');
  $('#trend').innerHTML = `<defs><linearGradient id="tg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fe0c8" stop-opacity=".35"/><stop offset="1" stop-color="#7fe0c8" stop-opacity="0"/></linearGradient></defs>
    ${[1, 2, 3].map(k => `<line x1="0" x2="300" y1="${104 - k * 30}" y2="${104 - k * 30}" stroke="#2a2621" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join('')}
    <path d="${path} L300 110 L0 110Z" fill="url(#tg)"/><path d="${path}" fill="none" stroke="#7fe0c8" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    <circle cx="${xy.at(-1)[0] - 3}" cy="${xy.at(-1)[1]}" r="4" fill="#7fe0c8"/>`;
  // tabs
  $$('.riv [role=tab]').forEach(t => t.addEventListener('click', () => {
    $$('.riv [role=tab]').forEach(x => { const on = x === t; x.classList.toggle('on', on); x.setAttribute('aria-selected', on); $('#' + x.dataset.pane).hidden = !on; });
  }));
  // sealed plan
  const s = $('#sealed');
  s.addEventListener('click', () => {
    s.classList.remove('shake'); s.offsetWidth; s.classList.add('shake');
    $('#sealedTxt').textContent = 'Not yet. He doesn’t show his hand before the game.';
    clearTimeout(s.t); s.t = setTimeout(() => { $('#sealedTxt').textContent = 'Sealed. Opens after you play it.'; }, 3200);
  });
  initDebrief();
}

// Game 14: White's eval after each ply (Stockfish 19), 90 plies.
const WC = [.41,.37,.26,.25,.1,.1,.19,.26,.2,.13,.14,.14,.09,.25,.08,.1,.11,.13,.08,.17,.03,.05,.14,0,0,.09,.15,.12,.11,.15,.06,.12,.09,.07,.12,.1,.08,.95,.55,.56,.44,.45,.41,.36,.49,.51,.48,.39,.33,.48,-3.14,-3.02,-3.33,-3.23,-3.28,-3.21,-3.34,-3.24,-3.25,-3.15,-3.5,-3.4,-3.51,-3.45,-3.71,-3.55,-3.6,-3.58,-3.52,-3.49,-3.54,-3.54,-3.49,-3.53,-3.81,-3.68,-3.79,-3.79,-3.75,-3.89,-3.99,-4.19,-4.49,-3.94,-4.68,-4.64,-4.52,-4.56,-4.78,-4.57];
const P26 = 'r5qk/1pp3p1/p2nN2p/3n1r2/8/4RN1P/PP3PP1/R2Q2K1 w - - 4 26';
const MOMENTS = [
  {fen: MAIN, last: ['f6', 'g4'], ply: 19, shapes: {arrows: [['e1', 'e2', 'insight']], rings: [['f2', 'insight']]},
    html: `<h3>10.Re2. <em>You held f2.</em></h3><p>Two attackers on f2, and you found one of only two moves that held. He tucked his king away and tried something else.</p>`},
  {fen: 'r2q1r1k/bpp3pp/p1nn4/5bN1/8/3B1N1P/PP3PP1/R1BQR1K1 w - - 1 20', last: ['c8', 'f5'], ply: 38, shapes: {arrows: [['c8', 'f5', 'lamp']], rings: [['f5', 'lamp']]},
    html: `<h3>19…Bf5. <em>He slipped.</em></h3><p>The steadier move was <span class="san">…h6</span>. After Bf5 you were better, about a pawn’s worth. You traded bishops and half of that edge went with them.</p><div class="fact"><i style="background:${COL.lamp}"></i><span>He’s human here too. On Grandmaster strength he’ll miss things sometimes. Learn to notice when he does.</span></div>`},
  {fen: P26, last: ['b4', 'd5'], ply: 50, rematch: true}
];
const REMATCH = {
  e3e1: {ok: true, san: 'Re1', reply: ['c7', 'c6'], say: 'Re1. You’ve been paying attention.', txt: 'The rook steps out of the knight’s reach and keeps the e-file. Your edge survives.'},
  e3e2: {ok: true, san: 'Re2', reply: ['a8', 'e8'], say: 'Re2. Fine. Now it’s a game again.', txt: 'Out of the knight’s reach, and the e6 knight is still covered. About level, and nothing lost.'},
  e6c7: {san: 'Nxc7', reply: ['d5', 'e3'], line: 'Nxe3 Qxd6 Rd8', say: 'Same pawn. Same price.', txt: 'Nxc7 grabs a pawn, and <span class="san">Nxe3</span> takes your rook. That’s what happened in game 14.'},
  e3d3: {san: 'Rd3', reply: ['g8', 'e6'], line: 'Qxe6', say: 'You moved the only piece guarding e6.', txt: 'The rook was the only guard on your e6 knight. <span class="san">Qxe6</span> wins it.'}
};
let db, dState = 'idle', dSel = null, dLegal = null;
function initDebrief() {
  const pts = WC.map((v, i) => [i / (WC.length - 1) * 300, 60 - Math.max(-5, Math.min(5, v)) * 10]);
  const line = pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ');
  $('#curve').innerHTML = `<line x1="0" x2="300" y1="60" y2="60" stroke="#3a352e" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <path d="${line} L300 60 L0 60Z" fill="#efe6d60f"/><path d="${line}" fill="none" stroke="#efe6d6" stroke-width="1.8" vector-effect="non-scaling-stroke"/>
    <line id="cmark" x1="0" x2="0" y1="0" y2="120" stroke="#f0b867" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
  db = new Board($('#debBoard'), {label: 'Game 14 position', tap: debTap});
  $$('#moments button').forEach(b => b.addEventListener('click', () => showMoment(+b.dataset.m)));
  $('#debBody').addEventListener('click', e => { const a = e.target.closest('[data-dact]'); if (a) showMoment(2); });
  showMoment(2);
  import('/vendor/chess.js/chess.js').then(mod => { dLegal = new mod.Chess(P26); }).catch(() => {});
}
function showMoment(i) {
  $$('#moments button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.m === i));
  const m = MOMENTS[i]; db.set(m.fen); db.last(...m.last); dSel = null;
  const x = (m.ply - 1) / (WC.length - 1) * 300; const mk = $('#cmark'); mk.setAttribute('x1', x); mk.setAttribute('x2', x);
  if (m.rematch) {
    dState = 'play';
    db.shapes({arrows: [['d5', 'e3', 'threat', 1]]});
    $('#debBody').innerHTML = `<h3>Move 26. <em>Play it again.</em></h3><p>His knight on d5 is eyeing your rook on e3. In game 14 you took on c7 instead. Find a better move.</p><div class="lbl">Tap your piece, then its square</div>`;
  } else { dState = 'idle'; db.shapes(m.shapes); $('#debBody').innerHTML = m.html; }
}
function debTap(sq) {
  if (dState !== 'play') return;
  const p = db.at[sq], mine = p && p.className.includes(' w');
  if (dSel && sq !== dSel && !mine) return debMove(dSel + sq);
  if (mine && dSel !== sq) { dSel = sq; db.select(sq); db.dots(dLegal ? dLegal.moves({square: sq, verbose: true}).map(m => m.to) : Object.keys(REMATCH).filter(u => u.startsWith(sq)).map(u => u.slice(2))); return; }
  dSel = null; db.select(); db.dots();
}
async function debMove(uci) {
  dSel = null; db.select(); db.dots();
  if (dLegal && !dLegal.moves({verbose: true}).some(m => m.from + m.to === uci)) return;
  const r = REMATCH[uci];
  if (!r) {
    db.shapes({arrows: [['d5', 'e3', 'threat']], rings: [['e3', 'threat'], ['e6', 'lamp']]});
    $('#debBody').innerHTML = `<h3>Not that one. <em>He has an answer.</em></h3><p>Two things to keep in view: his knight on d5 is eyeing your rook on e3, and that rook is the only guard on your knight on e6.</p><div class="lbl">Tap your piece, then its square</div>`;
    return;
  }
  dState = 'busy'; db.move(uci.slice(0, 2), uci.slice(2, 4)); db.shapes();
  await wait(900);
  db.move(r.reply[0], r.reply[1]);
  if (r.ok) { db.stamp('Held', 'good'); db.shapes({rings: [[uci.slice(2, 4), 'insight']]}); }
  else { db.stamp('Same mistake', 'bad'); db.shapes({rings: [[r.reply[1], 'threat']]}); }
  $('#debBody').innerHTML = `<h3>${r.san}. <em>${r.ok ? 'That’s the move.' : 'He was ready.'}</em></h3><p class="answer" style="margin:0">“${r.say}”</p><p>${r.txt}</p><div class="acts"><button class="btn${r.ok ? '' : ' p'}" type="button" data-dact="again">${r.ok ? 'Try the other one' : 'Try again'}</button></div>`;
  dState = 'done';
}

/* ================= start ================= */
const STR_DESC = {Club: 'Plays like a strong club player. Misses things, and sometimes lets you off the hook.', Master: 'Rarely hangs anything. Punishes loose pieces.', Grandmaster: 'Plays like a grandmaster, not an engine. Sharp, practical, occasionally human.'};
function setStrength(v) {
  strength = v;
  $$('#strength button').forEach(b => { const on = b.dataset.v === v; b.setAttribute('aria-pressed', on); b.classList.toggle('lampon', on); });
  $('#strDesc').textContent = STR_DESC[v];
}
$$('#strength button').forEach(b => b.addEventListener('click', () => setStrength(b.dataset.v)));
$('#playVoss').addEventListener('click', () => {
  $('#gmeta').textContent = `Game 15 · Italian · 15+10 · ${strength}`;
  $('#match').scrollIntoView({behavior: reduce ? 'auto' : 'smooth', block: 'start'});
  matchStart();
  toast(`He’s waiting. ${strength}, ${tone[0].toUpperCase() + tone.slice(1)} voice.`);
});

/* ================= chrome ================= */
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2600); }
const nav = $('#nav'); const onScroll = () => nav.classList.toggle('solid', scrollY > 40); addEventListener('scroll', onScroll, {passive: true}); onScroll();
const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); $$('[data-w]', e.target).forEach(b => { b.style.width = `calc(${b.dataset.w} - 6px)`; }); io.unobserve(e.target); } }), {threshold: .15});
$$('.reveal').forEach(el => io.observe(el));

initMatch(); initMinis(); initRivalry(); setStrength('Grandmaster'); setTone('rival');
})();
