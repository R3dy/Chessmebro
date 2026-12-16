// Low-level board geometry: FEN parsing, attack maps, static exchange evaluation,
// pins. Everything here is deterministic and works on hypothetical boards, which
// chess.js alone cannot do (needed for SEE, x-rays and "what if" questions).

export const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
export const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const LETTER = { p: '', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };
export const COLOR_NAME = { w: 'White', b: 'Black' };

export const other = (c) => (c === 'w' ? 'b' : 'w');
export const fileOf = (i) => i & 7;
export const rankOf = (i) => i >> 3; // 0 = rank 1
export const idx = (sq) => (sq.charCodeAt(1) - 49) * 8 + (sq.charCodeAt(0) - 97);
export const sqName = (i) => String.fromCharCode(97 + (i & 7)) + String.fromCharCode(49 + (i >> 3));
export const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;
export const isLight = (i) => ((fileOf(i) + rankOf(i)) & 1) === 1;

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
export const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

export function parseFen(fen) {
  const [placement, turn = 'w', castling = '-', ep = '-', half = '0', full = '1'] = fen.trim().split(/\s+/);
  const board = new Array(64).fill(null);
  const rows = placement.split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) { f += Number(ch); continue; }
      const c = ch === ch.toUpperCase() ? 'w' : 'b';
      board[(7 - r) * 8 + f] = { t: ch.toLowerCase(), c };
      f++;
    }
  }
  return { board, turn, castling, ep, halfmove: Number(half), fullmove: Number(full) };
}

export function placementOf(board) {
  let out = '';
  for (let r = 7; r >= 0; r--) {
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = board[r * 8 + f];
      if (!p) { empty++; continue; }
      if (empty) { out += empty; empty = 0; }
      out += p.c === 'w' ? p.t.toUpperCase() : p.t;
    }
    if (empty) out += empty;
    if (r) out += '/';
  }
  return out;
}

// Squares attacked by the piece standing on square i (sliders stop at the first blocker, inclusive).
export function attacksFrom(board, i) {
  const p = board[i];
  if (!p) return [];
  const f = fileOf(i), r = rankOf(i);
  const out = [];
  const step = (dirs, slide) => {
    for (const [df, dr] of dirs) {
      let nf = f + df, nr = r + dr;
      while (onBoard(nf, nr)) {
        const j = nr * 8 + nf;
        out.push(j);
        if (!slide || board[j]) break;
        nf += df; nr += dr;
      }
    }
  };
  switch (p.t) {
    case 'p': {
      const dr = p.c === 'w' ? 1 : -1;
      for (const df of [-1, 1]) if (onBoard(f + df, r + dr)) out.push((r + dr) * 8 + f + df);
      break;
    }
    case 'n': step(KNIGHT, false); break;
    case 'k': step(KING, false); break;
    case 'b': step(DIAG, true); break;
    case 'r': step(ORTHO, true); break;
    case 'q': step(DIAG, true); step(ORTHO, true); break;
  }
  return out;
}

// All squares attacked by color, as a map square -> list of attacker squares.
export function attackMap(board, color) {
  const map = new Map();
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.c !== color) continue;
    for (const j of attacksFrom(board, i)) {
      if (!map.has(j)) map.set(j, []);
      map.get(j).push(i);
    }
  }
  return map;
}

export function attackersOf(board, target, color) {
  const out = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.c !== color) continue;
    if (attacksFrom(board, i).includes(target)) out.push(i);
  }
  return out;
}

export function kingSquare(board, color) {
  for (let i = 0; i < 64; i++) if (board[i] && board[i].t === 'k' && board[i].c === color) return i;
  return -1;
}

function leastValuable(board, squares) {
  let best = -1, bv = Infinity;
  for (const s of squares) {
    const v = VALUES[board[s].t];
    if (v < bv) { bv = v; best = s; }
  }
  return best;
}

// Whether the piece on `from` may not take on `target` because of a pin: pinned to its king (the capture is illegal)
// or to its queen by a lesser piece (the capture loses the queen), unless the capture stays on the pin's line.
function pinStops(board, from, target) {
  const p = board[from];
  if (!p || p.t === 'k') return false;
  return pinsAgainst(board, p.c).some((pin) => {
    if (idx(pin.pinned) !== from || !(pin.absolute || pin.toPiece === 'q')) return false;
    if (!pin.absolute && VALUES[board[target]?.t] >= VALUES.q) return false; // taking a queen is worth the queen
    // still on the line between the pinner and the piece behind (taking the pinner included)
    const a = idx(pin.pinner), z = idx(pin.to);
    const df = Math.sign(fileOf(z) - fileOf(a)), dr = Math.sign(rankOf(z) - rankOf(a));
    for (let f = fileOf(a), r = rankOf(a); onBoard(f, r) && r * 8 + f !== z; f += df, r += dr) if (r * 8 + f === target) return false;
    return true;
  });
}

// Static exchange evaluation: material (pawn units) that `side` expects to win by
// initiating captures on `target`, with both sides allowed to stop. Handles x-rays by
// recomputing attackers after every capture. Pins are ignored (an approximation) unless
// `pins` is set: then a piece pinned to its king or queen takes no part (issue #74: a
// knight pinned to the queen does not defend the d4 pawn).
export function see(board, target, side, { pins = false } = {}) {
  const b = board.slice();
  if (!b[target]) return 0;
  const gain = [];
  let d = 0;
  let mover = side;
  const takers = (c) => { const all = attackersOf(b, target, c); return pins ? all.filter((s) => !pinStops(b, s, target)) : all; };
  let attackers = takers(mover);
  let a = leastValuable(b, attackers);
  if (a < 0) return 0;
  gain[0] = VALUES[b[target].t];
  for (;;) {
    // king may only capture if the square is not defended afterwards
    if (b[a].t === 'k') {
      const tmp = b.slice(); tmp[target] = tmp[a]; tmp[a] = null;
      if (attackersOf(tmp, target, other(mover)).length) { if (d === 0) return 0; break; }
    }
    const capturedNow = b[a];
    b[target] = capturedNow; b[a] = null;
    mover = other(mover);
    attackers = takers(mover);
    a = leastValuable(b, attackers);
    if (a < 0) break;
    d++;
    gain[d] = VALUES[capturedNow.t] - gain[d - 1];
    if (Math.max(-gain[d - 1], gain[d]) < 0) break; // pruning
  }
  while (d > 0) { gain[d - 1] = -Math.max(-gain[d - 1], gain[d]); d--; }
  return gain[0];
}

// Pieces of `color` that the opponent could win material from right now (static).
export function hangingPieces(board, color) {
  const out = [];
  const opp = other(color);
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.c !== color || p.t === 'k') continue;
    const attackers = attackersOf(board, i, opp);
    if (!attackers.length) continue;
    const gain = see(board, i, opp);
    if (gain > 0) {
      const defenders = attackersOf(board, i, color);
      out.push({ square: sqName(i), piece: p.t, value: VALUES[p.t], seeGain: gain,
        attackers: attackers.map((s) => describePiece(board, s)), defended: defenders.length > 0 });
    }
  }
  return out.sort((x, y) => y.seeGain - x.seeGain);
}

export function describePiece(board, i) {
  const p = board[i];
  if (!p) return sqName(i);
  return `${LETTER[p.t]}${sqName(i)}`;
}

// Human readable: "knight on d5" / "White knight on d5"
export function pieceLabel(board, i, withColor = false) {
  const p = board[i];
  if (!p) return sqName(i);
  return `${withColor ? COLOR_NAME[p.c] + ' ' : ''}${NAMES[p.t]} on ${sqName(i)}`;
}

// Pins against `color`: a `color` piece stuck on a line between an enemy slider and
// a more valuable `color` piece (king => absolute pin).
export function pinsAgainst(board, color) {
  const pins = [];
  const opp = other(color);
  for (let i = 0; i < 64; i++) {
    const s = board[i];
    if (!s || s.c !== opp || !['b', 'r', 'q'].includes(s.t)) continue;
    const dirs = s.t === 'b' ? DIAG : s.t === 'r' ? ORTHO : [...DIAG, ...ORTHO];
    for (const [df, dr] of dirs) {
      let f = fileOf(i) + df, r = rankOf(i) + dr;
      let first = -1;
      while (onBoard(f, r)) {
        const j = r * 8 + f;
        const q = board[j];
        if (q) {
          if (first < 0) {
            if (q.c !== color) break;
            first = j;
          } else {
            const behindUndefended = !attackersOf(board, j, color).length;
            const meaningful = q.t === 'k' || (VALUES[q.t] > VALUES[board[first].t] && (VALUES[q.t] > VALUES[s.t] || behindUndefended));
            if (q.c === color && q.t !== 'p' && meaningful) {
              pins.push({ pinner: sqName(i), pinnerPiece: s.t, pinned: sqName(first), pinnedPiece: board[first].t,
                to: sqName(j), toPiece: q.t, absolute: q.t === 'k' });
            }
            break;
          }
        }
        f += df; r += dr;
      }
    }
  }
  return pins;
}

// Slider x-ray: pieces of `victimColor` that a slider on `i` hits through exactly one blocker.
export function xrayTargets(board, i) {
  const s = board[i];
  if (!s || !['b', 'r', 'q'].includes(s.t)) return [];
  const dirs = s.t === 'b' ? DIAG : s.t === 'r' ? ORTHO : [...DIAG, ...ORTHO];
  const out = [];
  for (const [df, dr] of dirs) {
    let f = fileOf(i) + df, r = rankOf(i) + dr, blocker = -1;
    while (onBoard(f, r)) {
      const j = r * 8 + f;
      if (board[j]) {
        if (blocker < 0) blocker = j;
        else { out.push({ front: blocker, back: j }); break; }
      }
      f += df; r += dr;
    }
  }
  return out;
}

// FEN with the side to move flipped ("null move"), or null if that would be illegal
// (the side that would be to move could capture the king, i.e. the current side is in check).
export function nullMoveFen(fen) {
  const pos = parseFen(fen);
  const mover = pos.turn;
  const k = kingSquare(pos.board, mover);
  if (k >= 0 && attackersOf(pos.board, k, other(mover)).length) return null; // side to move is in check
  const parts = fen.trim().split(/\s+/);
  parts[1] = other(mover);
  parts[3] = '-';
  return parts.join(' ');
}

export const PIECE_SQUARE_START = {
  w: { n: ['b1', 'g1'], b: ['c1', 'f1'], r: ['a1', 'h1'], q: ['d1'], k: ['e1'] },
  b: { n: ['b8', 'g8'], b: ['c8', 'f8'], r: ['a8', 'h8'], q: ['d8'], k: ['e8'] },
};
