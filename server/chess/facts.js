// The FACTS block: a compact, computed list of the board facts Voss may state out loud (issue #25).
// Every speaking call gets it, and the persona tells Voss to state only board facts found here or in an
// engine-verified line. The attacker/defender lists are complete, so "not listed" means "not true".
// The text is deterministic for a given position and move list (same order every time).
import { Chess } from 'chess.js';
import * as B from './board.js';
import { computeFeatures, summarizeFeatures } from './features.js';

const { NAMES, LETTER, sqName, other } = B;
const C = B.COLOR_NAME;
const ORDER = { q: 0, r: 1, b: 2, n: 3, p: 4, k: 5 };
const short = (board, i) => (board[i].t === 'p' ? `${sqName(i)}-pawn` : `${LETTER[board[i].t]}${sqName(i)}`);
const list = (board, sqs) => sqs.map((i) => short(board, i)).join(', ');

// Who castled in this game, from the move list: { w: '10.O-O' | null, b: ... }.
export function castledInGame(moves = []) {
  const out = { w: null, b: null };
  for (const m of moves) if (/^O-O/.test(m.san) && !out[m.color]) out[m.color] = m.label;
  return out;
}

function materialLine(f) {
  const m = f.material;
  const side = (c) => {
    const k = m.counts[c];
    const parts = [['q', 'Q'], ['r', 'R'], ['b', 'B'], ['n', 'N']].filter(([t]) => k[t]).map(([t, l]) => (k[t] > 1 ? `${k[t]}${l}` : l));
    return `${C[c]} ${m.points[c]} (${[...parts, `${k.p} pawn${k.p === 1 ? '' : 's'}`].join(' ')})`;
  };
  const bal = m.diff === 0 ? 'level' : `${m.diff > 0 ? 'White' : 'Black'} up ${Math.abs(m.diff)}`;
  return `Material: ${side('w')}, ${side('b')}: ${bal}.${m.imbalances.length ? ` ${m.imbalances.join('; ')}.` : ''}`;
}

function kingLine(f, c, castled, custom) {
  const k = f.king[c];
  if (!k) return null;
  const rights = k.castlingRights === 'none' ? 'no castling rights left'
    : `can still castle ${k.castlingRights.length === 2 ? 'either side' : /k/i.test(k.castlingRights) ? 'kingside' : 'queenside'}`;
  const bits = [castled ? `castled (${castled}), king on ${k.square}` : `has not castled${custom ? ' in this game' : ''}, king on ${k.square}, ${rights}`];
  if (k.pressure >= 6 && k.attackers.length) bits.push(`king zone hit by ${k.attackers.join(', ')}`);
  return `${C[c]}: ${bits.join('; ')}.`;
}

function pawnLine(board, f, c) {
  const sq = [];
  for (let i = 0; i < 64; i++) if (board[i]?.t === 'p' && board[i].c === c) sq.push(sqName(i));
  sq.sort();
  const p = f.pawns[c];
  const bits = [];
  if (p.doubled.length) bits.push(`doubled on the ${p.doubled.join(', ')}-file`);
  if (p.isolated.length) bits.push(`isolated ${p.isolated.join(', ')}`);
  if (p.passed.length) bits.push(`passed ${p.passed.map((x) => x.square).join(', ')}`);
  if (p.backward.length) bits.push(`backward ${p.backward.join(', ')}`);
  return `${C[c]} pawns: ${sq.join(' ') || 'none'}${bits.length ? ` (${bits.join('; ')})` : ' (none doubled, isolated or passed)'}.`;
}

// One line per side: every piece other than the king, plus every attacked pawn, with its complete attacker and
// defender lists. Pawns that nothing attacks are left out (their defenders rarely matter and cost tokens).
function relationLine(board, c) {
  const items = [];
  const sqs = [];
  for (let i = 0; i < 64; i++) if (board[i]?.c === c && board[i].t !== 'k') sqs.push(i);
  sqs.sort((a, b) => ORDER[board[a].t] - ORDER[board[b].t] || a - b);
  for (const i of sqs) {
    const att = B.attackersOf(board, i, other(c));
    if (board[i].t === 'p' && !att.length) continue;
    const def = B.attackersOf(board, i, c);
    items.push(`${short(board, i)}: ${att.length ? `attacked by ${list(board, att)}; ` : ''}${def.length ? `defended by ${list(board, def)}` : 'undefended'}`);
  }
  return `${C[c]} piece safety: ${items.join(' | ') || 'only the king'}.`;
}

// fen: the position; moves: the game's moves up to it (rec.moves entries with san, color, label).
// strategic: also add the positional summary (open files, activity, threats) that the deliberation weighs.
export function factsBlock(fen, { moves = [], custom = false, strategic = false } = {}) {
  const f = computeFeatures(fen);
  const { board } = B.parseFen(fen);
  const chess = new Chess(fen);
  const turn = chess.turn();
  const castled = castledInGame(moves);
  const lines = [];
  const last = moves.at(-1);
  const kingSq = B.kingSquare(board, turn);
  const checkers = kingSq >= 0 ? B.attackersOf(board, kingSq, other(turn)) : [];
  let state = `${C[turn]} to move`;
  if (chess.isCheckmate()) state = `${C[turn]} is checkmated by ${list(board, checkers)}`;
  else if (chess.isStalemate()) state = `${C[turn]} is stalemated`;
  else if (checkers.length) state += `, in check from ${list(board, checkers)}`;
  else state += ', not in check';
  lines.push(`Position${last ? ` after ${last.label}` : ''}: ${state}.`);
  lines.push(materialLine(f));
  for (const c of ['w', 'b']) lines.push(kingLine(f, c, castled[c], custom));
  for (const c of ['w', 'b']) lines.push(pawnLine(board, f, c));
  lines.push('Attacker and defender lists below are complete; a piece with no "attacked by" is not attacked.');
  for (const c of ['w', 'b']) lines.push(relationLine(board, c));
  for (const c of ['w', 'b']) {
    const h = f.tactics.hanging[c];
    if (h.length) lines.push(`${C[c]} en prise (loses material if captured now): ${h.map((x) => `${LETTER[x.piece] || ''}${x.square}${x.piece === 'p' ? '-pawn' : ''} (~${x.seeGain})`).join(', ')}.`);
    for (const p of f.tactics.pins[c]) lines.push(`Pin: ${C[c]} ${NAMES[p.pinnedPiece]} ${p.pinned} is ${p.absolute ? 'absolutely ' : ''}pinned to the ${NAMES[p.toPiece]} on ${p.to} by the ${NAMES[p.pinnerPiece]} on ${p.pinner}.`);
  }
  const s = f.tactics.forSideToMove;
  if (s && !chess.isGameOver()) {
    if (s.mates.length) lines.push(`${C[turn]} has mate in one: ${s.mates.join(', ')}.`);
    lines.push(`Checks ${C[turn]} can give now: ${s.checks.join(', ') || 'none'}.`);
  }
  if (strategic) {
    // The positional summary minus what is already stated above (material, kings, pawns, en prise, pins, check).
    const skip = /^(Material is|(White|Black) is up|White king safety|Black king safety|White pawns|Black pawns|White pieces en prise|Black pieces en prise|Pin:|White is in check|Black is in check)/;
    for (const l of summarizeFeatures(f)) if (!skip.test(l)) lines.push(l);
    for (const c of ['w', 'b']) {
      const p = f.pawns[c];
      const extra = [];
      if (p.islands >= 3) extra.push(`${p.islands} pawn islands`);
      if (p.majorities.length) extra.push(`${p.majorities.join(' & ')} majority`);
      const ops = p.outposts.filter((o) => !o.occupiedBy && o.central).map((o) => o.square);
      if (ops.length) extra.push(`potential outposts ${ops.join(', ')}`);
      const k = f.king[c];
      if (k?.castled && k.shieldMissing.length) extra.push(`king's pawn shield missing on ${k.shieldMissing.join(',')}-file`);
      if (k?.openFilesNear.length) extra.push(`open/semi-open files near the king: ${k.openFilesNear.join(',')}`);
      if (extra.length) lines.push(`${C[c]} structure: ${extra.join('; ')}.`);
    }
  }
  return lines.filter(Boolean).map((l) => `- ${l}`).join('\n');
}
