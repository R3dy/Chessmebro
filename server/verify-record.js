// The compact reply, the full score sheet and the analysis attached to a
// human move can contain different subsets of the evidence. None may
// contradict the board. Only replay up to the move being checked.
import { Chess } from 'chess.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
const sameBoard = (fen, board) => fen === board.fen() || new Chess(fen).fen() === board.fen();

// Keep every copy, including duplicates. They must agree at that ply.
function entriesByPly({ moves = [], humanMoves = [] }) {
  const index = new Map();
  const add = (ply, row) => {
    if (!index.has(ply)) index.set(ply, []);
    index.get(ply).push(row);
  };
  for (const m of moves) add(m.ply, m);
  for (const h of humanMoves) {
    add(h.ply, h);
    if (h.reply) add(h.ply + 1, h.reply);
  }
  return index;
}

function playRecorded(g, x, board, indexByPly) {
  const color = board.turn();
  const label = board.moveNumber() + (color === 'w' ? '.' : '...') + x.san;
  if (x.ply !== 2 * board.moveNumber() - (color === 'w' ? 1 : 0) || x.human !== (color === g.humanColor) || norm(x.label) !== norm(label)) return null;
  const rows = indexByPly.get(x.ply);
  if (!rows?.length || rows.some((r) => (r.ply != null && r.ply !== x.ply)
    || (r.human != null && r.human !== x.human) || (r.color && r.color !== color) || (r.by && r.by !== (x.human ? 'human' : 'ai'))
    || r.san !== x.san || norm(r.label) !== norm(label) || (r.fenBefore && !sameBoard(r.fenBefore, board)))) return null;
  // UCI avoids parsing all candidate SANs. The generated SAN and every
  // saved copy of the move and both positions must still agree.
  const played = board.move(x.uci ? { from: x.uci.slice(0, 2), to: x.uci.slice(2, 4), promotion: x.uci[4] } : x.san);
  if (norm(played.san) !== norm(x.san) || rows.some((r) =>
    (r.uci && r.uci !== played.lan) || (r.fenAfter && !sameBoard(r.fenAfter, board)))) return null;
  return played;
}

// A saved position can establish later events after a gap. Exact totals
// need every transition from the start of the game.
export function verifiedGame(g, { unrelatedTo } = {}) {
  if (g.rec.status !== 'over' || !g.rec.startFen || !['w', 'b'].includes(g.humanColor)) return null;
  if (g.rec.aiColor && g.rec.aiColor !== (g.humanColor === 'w' ? 'b' : 'w')) return null;
  const moves = [...g.moves.values()];
  const rows = g.rec.moves?.length || g.rec.humanMoves?.reduce((n, m) => n + (m.reply ? 2 : 1), 0);
  if (!rows || moves.length !== rows || g.rec.humanMoves?.some((m) => m.ply > moves.at(-1).ply)) return null;
  // A grade at the old ply cannot stand in for a changed score row.
  if (g.rec.moves?.some((m, i) => m.ply !== moves[i]?.ply)) return null;
  const played = [];
  try {
    const indexByPly = entriesByPly(g.rec);
    const board = new Chess(g.rec.startFen);
    // Compact Black records begin with the player's first turn. Accept
    // the omitted opening only if its saved position identifies the move.
    if (g.rec.compact && g.humanColor === 'b' && moves[0]?.ply === 2) {
      const opening = board.moves({ verbose: true }).filter((m) => m.after === moves[0].fenBefore);
      if (opening.length !== 1) return null;
      played.push(board.move(opening[0].san));
    }
    for (const x of moves) {
      // For a square-specific claim only, bridge an unrelated omitted ply
      // if the next position identifies one legal transition. Never infer
      // a visit, departure or capture on the square under investigation.
      if (unrelatedTo && x.ply === played.length + 2 && x.fenBefore && !indexByPly.has(x.ply - 1)) {
        const candidates = board.moves({ verbose: true }).filter((m) => m.after === x.fenBefore);
        if (candidates.length !== 1) return null;
        const before = board.get(unrelatedTo);
        const inferred = board.move(candidates[0].san);
        const after = board.get(unrelatedTo);
        if (before?.type !== after?.type || before?.color !== after?.color) return null;
        played.push(inferred);
      }
      const move = playRecorded(g, x, board, indexByPly);
      if (!move) return null;
      played.push(move);
    }
    // Compare after reconstructing Black's omitted opening ply. Old
    // compact records have no length witness, so never synthesize one.
    if (g.rec.compact && g.rec.scorePlies !== undefined && g.rec.scorePlies !== played.length) return null;
    return played;
  } catch { return null; }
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
    const indexByPly = entriesByPly(g.rec);
    const board = new Chess(fen);
    let played;
    for (let i = start; i <= index; i++) {
      const x = moves[i];
      played = playRecorded(g, x, board, indexByPly);
      if (!played) return null;
    }
    if (indexByPly.get(m.ply + 1)?.some((r) => r.fenBefore && !sameBoard(r.fenBefore, board))) return null;
    return played;
  } catch { return null; }
}
