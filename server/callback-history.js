// Board facts that don't follow from the priority tag on a move.
import { Chess } from 'chess.js';
import { pieceOfSan } from './habit-kinds.js';
import { boardOf } from './verify-board.js';

// Legacy compact records have the position and SAN but no coordinates.
const coordinatesByMove = new WeakMap();
function coordinates(m) {
  if (m.uci) return m.uci;
  if (m.fenBefore) {
    const cached = coordinatesByMove.get(m);
    if (cached?.fen === m.fenBefore && cached.san === m.san) return cached.uci;
    try {
      const uci = new Chess(m.fenBefore).move(m.san).lan;
      coordinatesByMove.set(m, { fen: m.fenBefore, san: m.san, uci });
      return uci;
    } catch { return null; }
  }
  return null;
}

// Follow the opportunity on this square only until its occupant moves or is taken.
// A later capture there could be an entirely different piece. A gap proves neither outcome.
export function hangingOutcome(moves, ply, sq) {
  let expected = ply + 1;
  for (const m of moves) {
    if (m.ply <= ply) continue;
    if (m.ply !== expected++) return { unknown: true };
    const uci = coordinates(m);
    const to = uci?.slice(2, 4) || m.san?.match(/([a-h][1-8])(?:=[QRBN])?[+#]?$/)?.[1];
    if ((m.ply - ply) % 2) {
      if (to === sq && /x/.test(m.san)) return { capture: m };
      if (!to && !/^O-O/.test(m.san)) return { unknown: true };
    } else {
      if (!uci || to === sq) return { unknown: true };
      if (uci.slice(0, 2) === sq) return { escaped: m };
    }
  }
  return { pending: true };
}

const HOME = { w: ['Nb1', 'Bc1', 'Bf1', 'Ng1'], b: ['Nb8', 'Bc8', 'Bf8', 'Ng8'] };

// Follow the player's pieces across the entire game. Identity starts on the
// first recorded move of a piece, so two knights' trips never get added up.
// Opening repeat events are just one subset of these moves.
export function historyEvents(g, num, ago, moves, cutoff, live) {
  const color = g.humanColor;
  const turns = [], captures = [];
  const ids = new Map();
  let board = boardOf(g.startFen || new Chess().fen());
  const own = (sq) => board[sq]?.color === color ? pieceOfSan(board[sq].type.toUpperCase()) : null;
  let last = 0, gap = HOME[color] ? Infinity : 1;
  const missing = (ply) => { gap = Math.min(gap, ply); };
  for (const m of moves) {
    if (cutoff != null && (m.ply > cutoff || (m.ply === cutoff && !live))) break;
    const human = m.ply % 2 === (color === 'b' ? 0 : 1);
    // Older records omit some replies. A new position restores the board,
    // but cannot restore the identity of a player move that was omitted.
    if (m.ply !== last + 1 && (m.ply > last + 2 || !human || !m.fenBefore)) {
      missing(last + 1);
      ids.clear();
      board = {};
    }
    last = m.ply;
    if (m.fenBefore) board = boardOf(m.fenBefore);
    if (!HOME[color] || (m.color && (m.color === color) !== human) || (m.by && (m.by === 'human') !== human)) {
      missing(m.ply);
      break;
    }
    const uci = coordinates(m);
    const to = uci?.slice(2, 4) || m.san?.match(/([a-h][1-8])(?:=[QRBN])?[+#]?$/)?.[1];
    const piece = pieceOfSan(m.san);
    const side = human ? color : color === 'w' ? 'b' : 'w';
    if (/x/.test(m.san) && to) {
      // An en passant capture removes a pawn from the mover's original rank.
      const sq = piece === 'pawn' && !board[to] && uci ? to[0] + uci[1] : to;
      const victim = board[sq];
      if (victim && victim.color !== side) {
        captures.push({ gameId: g.id, human, square: sq, victim: pieceOfSan(victim.type.toUpperCase()), move: m });
        delete board[sq];
        ids.delete(sq);
      }
    }
    if (!uci) {
      // A legacy reply can still prove a capture by SAN. No other piece
      // positions can be carried forward through an unknown move.
      if (human) { missing(m.ply); ids.clear(); }
      board = {};
      continue;
    }
    const from = uci.slice(0, 2);
    const id = ids.get(from) ?? m.ply;
    delete board[from];
    board[to] = { color: side, type: uci[4] || (/^[KQRBN]/.test(m.san) ? m.san[0].toLowerCase() : piece === 'king' ? 'k' : 'p') };
    if (/^O-O/.test(m.san)) {
      const long = /^O-O-O/.test(m.san);
      const rook = (long ? 'd' : 'f') + from[1];
      delete board[(long ? 'a' : 'h') + from[1]];
      board[rook] = { color: side, type: 'r' };
      if (human) ids.set(rook, -m.ply);
    }
    if (!human) continue;
    ids.delete(from);
    ids.set(to, id);
    const home = HOME[color].filter((p) => own(p.slice(1)) === pieceOfSan(p));
    const developed = ['bishop', 'knight'].filter((kind) => !home.some((p) => pieceOfSan(p) === kind)
      && Object.keys(board).filter((sq) => own(sq) === kind).length === 2);
    turns.push({ gameId: g.id, num, ago, ply: m.ply, label: m.label, piece, pieces: [piece], home, developed,
      id, repeated: id !== m.ply, color, live: m.ply === cutoff, quiet: !/x/.test(m.san) });
  }
  if (live && last < cutoff) missing(last + 1);
  const instances = turns.filter((x) => x.repeated && x.ply <= 24 && x.quiet && x.home.length >= 2);
  return { turns, instances, captures, gap };
}

// An exact position can come from the ply's saved board or a contiguous
// replay. Never bridge a missing reply with a move that was merely legal.
export function positionAt(game, key, after) {
  const target = game.moves.get(key);
  if (!target) return null;
  const end = target.ply - (after ? 0 : 1);
  const moves = [...game.moves.values()];
  const next = moves.find((m) => m.ply === end + 1);
  try {
    if (next?.fenBefore) return new Chess(next.fenBefore);
    const start = moves.findLast((m) => m.ply <= end && m.fenBefore);
    const fen = start?.fenBefore || game.rec.startFen;
    if (!fen) return null;
    const board = new Chess(fen);
    let ply = start?.ply ?? 1;
    for (const m of moves) {
      if (m.ply < ply || m.ply > end) continue;
      if (m.ply !== ply++) return null;
      board.move(m.san);
    }
    return ply === end + 1 ? board : null;
  } catch { return null; }
}
