// The compact reply, the full score sheet and the analysis attached to a
// human move can contain different subsets of the evidence. None may
// contradict the board. Only replay up to the move being checked.
import { Chess } from 'chess.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
const sameBoard = (fen, board) => new Chess(fen).fen() === board.fen();

function entries(g, ply) {
  const { moves = [], humanMoves = [] } = g.rec;
  const replies = humanMoves.filter((h) => h.ply === ply - 1 && h.reply).map((h) => h.reply);
  return [...moves.filter((m) => m.ply === ply), ...humanMoves.filter((m) => m.ply === ply), ...replies];
}

// A saved FEN after a gap can establish a position again. For a capture
// following a known move, also check the transition into that position.
export function verifiedMove(g, m, human) {
  if (!g || !m?.san || !m.label || !Number.isInteger(m.ply) || !['w', 'b'].includes(g.humanColor)) return null;
  if (g.rec.aiColor && g.rec.aiColor !== (g.humanColor === 'w' ? 'b' : 'w')) return null;
  const moves = [...g.moves.values()];
  const index = moves.findIndex((x) => x.ply === m.ply);
  const target = moves[index];
  if (!target || target.human !== human || target.san !== m.san || target.label !== m.label) return null;
  let start = index;
  while (start > 0 && moves[start - 1].ply === moves[start].ply - 1) {
    start--;
    if (moves[start].fenBefore) break;
  }
  const first = moves[start];
  const fen = first.fenBefore || (first.ply === 1 && g.rec.startFen);
  if (!fen) return null;
  try {
    const board = new Chess(fen);
    let played;
    for (let i = start; i <= index; i++) {
      const x = moves[i];
      const color = board.turn();
      const label = board.moveNumber() + (color === 'w' ? '.' : '...') + x.san;
      if (x.ply !== 2 * board.moveNumber() - (color === 'w' ? 1 : 0) || x.human !== (color === g.humanColor) || norm(x.label) !== norm(label)) return null;
      const rows = entries(g, x.ply);
      if (!rows.length || rows.some((r) => (r.ply != null && r.ply !== x.ply)
        || (r.human != null && r.human !== x.human) || (r.color && r.color !== color) || (r.by && r.by !== (x.human ? 'human' : 'ai'))
        || r.san !== x.san || norm(r.label) !== norm(label) || (r.fenBefore && !sameBoard(r.fenBefore, board)))) return null;
      played = board.move(x.san);
      if (norm(played.san) !== norm(x.san) || rows.some((r) =>
        (r.uci && r.uci !== played.lan) || (r.fenAfter && !sameBoard(r.fenAfter, board)))) return null;
    }
    if (entries(g, m.ply + 1).some((r) => r.fenBefore && !sameBoard(r.fenBefore, board))) return null;
    return played;
  } catch { return null; }
}
