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

// Quiet opening repeats while at least two minors are home. Count moves, including
// pawns, independently of the engine grade and of which tag won priority.
export function openingRepeats(g, num, ago, moves, cutoff, live) {
  const color = g.humanColor;
  const moved = new Set();
  const instances = [];
  const initial = g.startFen && boardOf(g.startFen);
  const atHome = (board) => HOME[color]?.filter((p) => board[p.slice(1)]?.color === color && board[p.slice(1)].type === p[0].toLowerCase());
  let home = initial ? atHome(initial) : HOME[color];
  let uncertain = !home;
  let lastPly = 0;
  let expected = color === 'b' ? 2 : 1;
  for (const m of moves) {
    if (m.ply > 24 || (cutoff != null && m.ply >= cutoff && !(live && m.ply === cutoff))) break;
    if (m.ply > lastPly + 1 && !m.fenBefore && lastPly) uncertain = true;
    lastPly = m.ply;
    const uci = coordinates(m);
    const to = uci?.slice(2, 4);
    if (m.ply % 2 !== expected % 2) {
      if (m.color === color || m.by === 'human') uncertain = true;
      if (home && /x/.test(m.san)) home = home.filter((p) => p.slice(1) !== to);
      continue;
    }
    if (m.ply !== expected || !uci || !home || (m.color && m.color !== color)) { uncertain = true; break; }
    expected += 2;
    const from = uci.slice(0, 2);
    if (m.fenBefore) home = atHome(boardOf(m.fenBefore));
    home = home.filter((p) => p.slice(1) !== from);
    const piece = pieceOfSan(m.san);
    const back = HOME[color].find((p) => p.slice(1) === to && pieceOfSan(p) === piece);
    if (back) home = [...home, back];
    if (moved.has(from) && !/x/.test(m.san) && home.length >= 2) {
      instances.push({ gameId: g.id, num, ago, ply: m.ply, label: m.label, piece, pieces: [piece], home, color, live: m.ply === cutoff });
    }
    moved.delete(from);
    moved.add(to);
    if (/^O-O/.test(m.san)) moved.add((/^O-O-O/.test(m.san) ? 'd' : 'f') + from[1]);
  }
  if (live && cutoff <= 24 && lastPly < cutoff) uncertain = true;
  return { instances, uncertain };
}
