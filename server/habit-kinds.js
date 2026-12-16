// What one instance of a habit is about, read from its tag (analysis.js): the piece left en prise (not always the piece
// that moved), and the kind of a development or king-safety problem. Used for the callback facts (callbacks.js), their
// checks (verify-callbacks.js) and the scouting report's counts (profile.js), so all three count the same way.
import { Chess } from 'chess.js';
import { leftEnPrise } from './chess/motifs.js';
import { HUNG_MIN_GAIN } from './chess/analysis.js';

const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
export const pieceOfSan = (san) => (/^O-O/.test(san || '') ? 'king' : PIECE[String(san || '')[0]] || 'pawn');
// The piece an instance is about. For a hung piece that is the piece left en prise, which is not always the piece that
// moved (Arbiter, 6c04da2: 6.Qg3 "left the rook on h1 en prise" was counted as a queen, so Voss said "the eighth queen"
// when it was the seventh); for a dropped pawn, the pawn. Otherwise the piece that moved.
export function pieceOfTag(t, san) {
  const m = /\bleft the (king|queen|rook|bishop|knight|pawn) on [a-h][1-8] en prise\b/.exec(String(t?.detail || ''));
  if (t?.tag === 'hung_piece' && m) return m[1];
  if (t?.tag === 'dropped_pawn') return 'pawn';
  return pieceOfSan(san);
}
// Every piece a hung-piece instance left en prise: the one in the tag, and the piece that moved when it was hung where it
// landed by the same rule (analysis.js hungPieces: the other side wins at least 1.5 pawns there that hold after the
// exchange). 5.Bh6 "left the knight on d4 en prise" with gxh6 winning the bishop: both count; 6.Qg3 "left the rook on
// h1 en prise" with the queen safe on g3: the rook only; 7.Bd2 taken by 7...Qxd2+ 8.Nxd2, a queen sacrifice: the
// tag's piece only (Arbiter b82f61c, #77: being taken is not being hung).
function moverEnPrise(fenBefore, san) {
  try {
    const to = new Chess(fenBefore).move(san).to;
    return leftEnPrise(fenBefore, san, { minGain: HUNG_MIN_GAIN }).some((p) => p.square === to);
  } catch { return false; }
}
export function piecesOfTag(t, hm, reply) {
  const main = pieceOfTag(t, hm?.san);
  if (t?.tag !== 'hung_piece') return [main];
  const mover = pieceOfSan(hm?.san);
  return mover !== main && hm?.fenBefore && moverEnPrise(hm.fenBefore, hm.san) ? [main, mover] : [main];
}

// The pieces and squares of a hung-piece instance from the move's list of hung pieces (analysis.js hungByPly, or the
// live tag's `pieces`), the tag's own piece first. Another piece of the list counts only when the other side's best
// reply or actual reply took it (the other side can take one piece at a time): 10.Bh6 left the h6 bishop and the e4
// knight, and 10...Nxe4 took the knight, so both count (Arbiter b82f61c); 12.Qd1 left the h6 bishop and the a2 rook,
// and 12...gxh6 took the bishop, so the rook does not. Without a list (no position stored): piecesOfTag, squaresOfTag.
const takesSq = (san, sq) => /x/.test(String(san || '')) && destOf(san) === sq;
export function hungOfTag(t, hm, list, reply) {
  const fallback = { pieces: piecesOfTag(t, hm, reply), squares: squaresOfTag(t, hm) };
  if (t?.tag !== 'hung_piece' || !list?.length) return fallback;
  const main = (/\bleft the \w+ on ([a-h][1-8]) en prise\b/.exec(String(t.detail || '')) || [])[1];
  const ordered = [...list.filter((p) => p.square === main), ...list.filter((p) => p.square !== main && (p.best || takesSq(reply?.san, p.square)))];
  if (!ordered.length || ordered[0].square !== main) return fallback;
  return { pieces: ordered.map((p) => p.name), squares: ordered.map((p) => p.square) };
}

// One kind of a habit, from its tag detail (analysis.js), so a count of one kind is never mixed up with the habit's
// total (Arbiter, 6c04da2: "the seventh time you've hit move ten uncastled" used the development total of 7, which
// also held two early queen moves and a same-piece move; move ten uncastled was the 4th).
export const SUBTYPES = {
  development_issue: [
    // literal: the tag needs two minor pieces at home as well; "reached move ten uncastled" is counted from the moves
    // (callbacks.js uncastled), not from this kind (Arbiter 8409103)
    ['two or more minor pieces at home and uncastled at move 10', /^By move 10\b/],
    ['early queen move', /early queen move/],
    ['same piece moved again', /moved the same piece again/],
  ],
  king_safety_issue: [
    ['gave up castling rights', /gave up castling rights/],
    ['loosened the king\'s pawn cover', /loosened the pawn cover/],
  ],
};
export function subtypeOf(t) {
  const d = String(t?.detail || '');
  return (SUBTYPES[t?.tag] || []).find(([, re]) => re.test(d))?.[0] || null;
}
// "By move 10: Nb1, Bc1 undeveloped ...", "... with Nb1, Bc1 still at home": the minor pieces still at home
export function homePiecesOf(t) {
  const m = /:\s*((?:[NB][a-h][18](?:,\s*)?)+)\s+undeveloped|with\s+((?:[NB][a-h][18](?:,\s*)?)+)\s+still at home/.exec(String(t?.detail || ''));
  return m ? (m[1] || m[2]).split(/,\s*/).filter(Boolean) : null;
}

// ---- the same piece left hanging on several moves (Gambit's ruling on #67) ----
// "The Nth pawn" or "the Nth knight" counts hanging pieces, a piece left en prise over several moves without moving
// once; "the Nth time" counts tagged moves. Arbiter (8409103): 8.b4 and 9.h5 both "dropped the pawn on b4" (one pawn,
// still on b4), and 6.e5, 13.Bd2 and 15.Nh2 all dropped the e5 pawn, so "the eleventh pawn" was the ninth. A piece that
// moved away and was hung again later is a new gift and counts again.
const destOf = (san) => (String(san || '').replace(/[+#!?]/g, '').match(/([a-h][1-8])(?:=[QRBN])?$/) || [])[1] || null;
// The squares the pieces of an instance stand on, parallel to piecesOfTag: the square in the tag detail, and for a
// hung piece the square the move went to (the mover, when it counts as well).
export function squaresOfTag(t, hm) {
  const m = /\b(?:left the (?:king|queen|rook|bishop|knight|pawn)|dropped the pawn) on ([a-h][1-8])\b/.exec(String(t?.detail || ''));
  const main = m ? m[1] : destOf(hm?.san);
  return t?.tag === 'hung_piece' ? [main, destOf(hm?.san)] : [main];
}
// The squares a move of the player's put a piece on (both for castling).
function landed(san, color) {
  const s = String(san || '').replace(/[+#!?]/g, '');
  const back = color === 'b' ? 8 : 1;
  if (/^O-O-O/.test(s)) return [`c${back}`, `d${back}`];
  if (/^O-O/.test(s)) return [`g${back}`, `f${back}`];
  return [destOf(s)];
}
// Whether the piece on square b after the move at ply pb is the one left on the same square after the move at ply pa
// (pa < pb) and never moved in between: no move of the player's in (pa, pb] landed on that square (the player's own
// moves are the only way a piece of theirs gets onto it).
export function samePiece(moves, color, pa, a, pb, b) {
  return a === b && !moves.some((m) => m.ply > pa && m.ply <= pb && landed(m.san, color).includes(b));
}
// Gives every instance (of one habit) `keys`, parallel to its `pieces`: one key per distinct piece, the same key for
// the same piece left hanging again in the same game without moving. `movesOf(gameId)` gives the player's moves of that game and their colour.
export function keyPieces(instances, movesOf) {
  const seen = [];
  for (const x of [...instances].sort((p, q) => String(p.gameId).localeCompare(String(q.gameId)) || p.ply - q.ply)) {
    const sqs = x.squares || [];
    x.keys = (x.pieces || []).map((p, k) => {
      const sq = sqs[k];
      if (!sq) return `${x.gameId}@${x.ply}#${k}`;
      const { moves, color } = movesOf(x.gameId) || {};
      const prev = moves && seen.find((s) => s.gameId === x.gameId && s.piece === p && s.ply < x.ply && samePiece(moves, color, s.ply, s.sq, x.ply, sq));
      const key = prev ? prev.key : `${x.gameId}@${x.ply}:${sq}`;
      seen.push({ gameId: x.gameId, piece: p, ply: x.ply, sq, key });
      return key;
    });
  }
  return instances;
}
// Distinct pieces among instances (in the order given), of one kind of piece or of any: { pieces, first } where
// `first` is how many instances hung a piece not hung before (an instance counts once, however many pieces it hung).
export function distinctPieces(instances, piece = null) {
  const keys = new Set();
  let first = 0;
  for (const x of instances) {
    const ks = (x.keys || (x.pieces || []).map((_, k) => `${x.gameId}@${x.ply}#${k}`)).filter((_, k) => !piece || x.pieces[k] === piece);
    if (!ks.length) continue;
    if (ks.some((k) => !keys.has(k))) first++;
    for (const k of ks) keys.add(k);
  }
  return { pieces: keys.size, first };
}
