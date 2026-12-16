// What one instance of a habit is about, read from its tag (analysis.js): the piece left en prise (not always the piece
// that moved), and the kind of a development or king-safety problem. Used for the callback facts (callbacks.js), their
// checks (verify-callbacks.js) and the scouting report's counts (profile.js), so all three count the same way.
import { Chess } from 'chess.js';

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
// Every piece a hung-piece instance left en prise: the one in the tag, and the piece that moved when it was taken where
// it landed or stood there en prise itself (5.Bh6 "left the knight on d4 en prise" and Voss took the bishop: both count;
// 6.Qg3 "left the rook on h1 en prise" with the queen safe on g3: the rook only).
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
function moverEnPrise(fenBefore, san, reply) {
  try {
    const c = new Chess(fenBefore);
    const mv = c.move(san);
    if (reply?.uci ? reply.uci.slice(2, 4) === mv.to : reply?.san && /x/.test(reply.san) && reply.san.replace(/[+#!?]/g, '').endsWith(mv.to)) return true;
    const opp = mv.color === 'w' ? 'b' : 'w';
    const att = c.attackers(mv.to, opp);
    if (!att.length) return false;
    const def = c.attackers(mv.to, mv.color);
    return !def.length || Math.min(...att.map((sq) => VALUE[c.get(sq).type])) < VALUE[mv.piece];
  } catch { return false; }
}
export function piecesOfTag(t, hm, reply) {
  const main = pieceOfTag(t, hm?.san);
  if (t?.tag !== 'hung_piece') return [main];
  const mover = pieceOfSan(hm?.san);
  return mover !== main && hm?.fenBefore && moverEnPrise(hm.fenBefore, hm.san, reply) ? [main, mover] : [main];
}

// One kind of a habit, from its tag detail (analysis.js), so a count of one kind is never mixed up with the habit's
// total (Arbiter, 6c04da2: "the seventh time you've hit move ten uncastled" used the development total of 7, which
// also held two early queen moves and a same-piece move; move ten uncastled was the 4th).
export const SUBTYPES = {
  development_issue: [
    ['uncastled at move 10', /^By move 10\b/],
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
