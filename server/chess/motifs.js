// Move- and line-level motif detection: what a specific move does on the board.
import { Chess } from 'chess.js';
import * as B from './board.js';

const { VALUES, NAMES, sqName, fileOf, rankOf, other, LETTER } = B;
const lbl = (board, i) => `${LETTER[board[i].t] || ''}${sqName(i)}`;

export function analyzeMove(fenBefore, mv) {
  const chess = new Chess(fenBefore);
  let m;
  try { m = chess.move(mv); } catch { return null; }
  const before = B.parseFen(fenBefore).board;
  const after = B.parseFen(m.after).board;
  const c = m.color, opp = other(c);
  const to = B.idx(m.to), from = B.idx(m.from);
  const tags = [];
  const facts = [];
  const moverType = m.promotion || m.piece;

  if (m.captured) { tags.push('capture'); facts.push(`captures the ${NAMES[m.captured]} on ${m.to}`); }
  if (m.san.endsWith('#')) tags.push('checkmate');
  else if (m.san.includes('+')) tags.push('check');
  if (m.flags.includes('k') || m.flags.includes('q')) { tags.push('castles'); facts.push(`castles ${m.flags.includes('k') ? 'kingside' : 'queenside'}`); }
  if (m.promotion) { tags.push('promotion'); facts.push(`promotes to a ${NAMES[m.promotion]}`); }
  if ((m.piece === 'n' || m.piece === 'b') && B.PIECE_SQUARE_START[c][m.piece].includes(m.from)) { tags.push('develops'); }
  if (m.piece === 'q' && B.parseFen(fenBefore).fullmove <= 6 && !m.captured) tags.push('early_queen');
  const backward = c === 'w' ? rankOf(to) < rankOf(from) : rankOf(to) > rankOf(from);
  if (backward && m.piece !== 'p' && m.piece !== 'k') tags.push('retreat');

  // What the moved piece hits now
  const hits = B.attacksFrom(after, to).filter((j) => after[j] && after[j].c === opp).map((j) => ({
    sq: sqName(j), piece: after[j].t, label: lbl(after, j), defended: B.attackersOf(after, j, opp).length > 0,
  }));
  const valuable = hits.filter((t) => t.piece === 'k' || VALUES[t.piece] > VALUES[moverType] || !t.defended);
  const moverLoss = B.see(after, to, opp); // what the opponent can win on the arrival square
  const movedPieceHangs = moverLoss > 0 && !m.san.includes('#');
  if (valuable.length >= 2 && !movedPieceHangs && valuable.some((t) => t.piece !== 'k' && VALUES[t.piece] >= 3)) {
    tags.push('fork');
    facts.push(`forks ${valuable.map((t) => t.label).join(' and ')}`);
  }
  // squares/pieces newly attacked by the moved piece (intent hints)
  const attacksNow = hits.map((h) => h.label);
  // discovered attacks: other own sliders that newly see enemy pieces
  const discovered = [];
  for (let i = 0; i < 64; i++) {
    const p = after[i];
    if (!p || p.c !== c || i === to || !['b', 'r', 'q'].includes(p.t)) continue;
    const prev = new Set(B.attacksFrom(before, i));
    for (const j of B.attacksFrom(after, i)) {
      if (!prev.has(j) && after[j] && after[j].c === opp && (after[j].t === 'k' || VALUES[after[j].t] >= 3)) discovered.push(`${lbl(after, i)} now hits ${lbl(after, j)}`);
    }
  }
  if (discovered.length) { tags.push('discovered_attack'); facts.push('discovered attack: ' + discovered.join('; ')); }
  // pins created against the opponent
  const pinKey = (p) => `${p.pinner}-${p.pinned}-${p.to}`;
  const pinsBefore = new Set(B.pinsAgainst(before, opp).map(pinKey));
  const newPins = B.pinsAgainst(after, opp).filter((p) => !pinsBefore.has(pinKey(p)));
  if (newPins.length) { tags.push('pin'); facts.push(newPins.map((p) => `pins the ${NAMES[p.pinnedPiece]} on ${p.pinned} to the ${NAMES[p.toPiece]} on ${p.to}`).join('; ')); }
  // skewer: slider now attacks a valuable piece with a lesser piece behind it
  if (['b', 'r', 'q'].includes(moverType)) {
    for (const x of B.xrayTargets(after, to)) {
      const fr = after[x.front], bk = after[x.back];
      if (fr.c === opp && bk.c === opp && (fr.t === 'k' || VALUES[fr.t] > VALUES[bk.t]) && VALUES[fr.t] > VALUES[moverType] - 0.5) {
        tags.push('skewer'); facts.push(`skewers ${lbl(after, x.front)} and ${lbl(after, x.back)}`); break;
      }
    }
  }
  // own pieces left hanging / rescued
  const hangKey = (h) => h.square;
  const ownHangBefore = new Set(B.hangingPieces(before, c).map(hangKey));
  const ownHangAfter = B.hangingPieces(after, c);
  const fairTrade = m.captured && VALUES[m.captured] >= VALUES[moverType] - 0.5;
  const newlyHanging = ownHangAfter.filter((h) => (!ownHangBefore.has(h.square) || h.square === m.to) && !(h.square === m.to && fairTrade));
  const rescued = [...ownHangBefore].filter((s) => s !== m.from && !ownHangAfter.some((h) => h.square === s));
  if (ownHangBefore.has(m.from) && !ownHangAfter.some((h) => h.square === m.to)) rescued.push(m.from);
  if (newlyHanging.length) { tags.push('leaves_material_en_prise'); facts.push('leaves en prise: ' + newlyHanging.map((h) => `${LETTER[h.piece] || ''}${h.square} (attacked by ${h.attackers.join(', ')}${h.defended ? '' : ', undefended'})`).join('; ')); }
  if (rescued.length) { tags.push('defends'); facts.push(`takes care of the attacked piece(s) on ${rescued.join(', ')}`); }
  // new threats created (static): enemy pieces we can now win
  const oppHangBefore = new Set(B.hangingPieces(before, opp).map(hangKey));
  const newThreats = B.hangingPieces(after, opp).filter((h) => !oppHangBefore.has(h.square));
  if (newThreats.length) { tags.push('creates_threat'); facts.push('threatens to win ' + newThreats.map((h) => `${LETTER[h.piece] || 'pawn '}${h.square}`).join(', ')); }
  // king shelter
  if (m.piece === 'p') {
    const k = B.kingSquare(before, c);
    const home = c === 'w' ? 0 : 7;
    if (k >= 0 && rankOf(k) === home && (fileOf(k) >= 6 || fileOf(k) <= 2) && Math.abs(fileOf(from) - fileOf(k)) <= 1) {
      tags.push('weakens_king_shelter'); facts.push(`pushes a pawn from in front of the castled king`);
    }
    const ahead = to + (c === 'w' ? 8 : -8);
    const attacksPawn = B.attacksFrom(after, to).some((j) => after[j] && after[j].c === opp && after[j].t === 'p');
    if (attacksPawn) tags.push('pawn_break');
    void ahead;
  }
  if (m.piece === 'k' && !tags.includes('castles')) {
    const pos = B.parseFen(fenBefore);
    const rights = c === 'w' ? /[KQ]/.test(pos.castling) : /[kq]/.test(pos.castling);
    if (rights) { tags.push('forfeits_castling'); facts.push('gives up the right to castle'); }
  }
  // does it allow mate in one?
  const reply = new Chess(m.after);
  const mateReplies = reply.moves({ verbose: true }).filter((x) => x.san.endsWith('#')).map((x) => x.san);
  if (mateReplies.length) { tags.push('allows_mate_in_one'); facts.push(`allows mate in one: ${mateReplies.join(', ')}`); }
  if (['n', 'b'].includes(m.piece) && [2, 3, 4, 5].includes(fileOf(to)) && [2, 3, 4, 5].includes(rankOf(to))) tags.push('centralizes');
  if (!m.captured && !m.san.includes('+') && !tags.includes('castles') && !m.promotion) tags.push('quiet');

  return {
    san: m.san, uci: m.from + m.to + (m.promotion || ''), color: c, piece: m.piece, from: m.from, to: m.to,
    captured: m.captured || null, fenAfter: m.after, tags: [...new Set(tags)], facts, attacksNow, movedPieceHangs,
    moverLoss: Math.max(0, moverLoss), newlyHanging, newThreats, mateReplies,
  };
}

// Pieces (knight or more) the mover's move leaves en prise: after it, the other side has a legal capture on the piece
// and wins material by static exchange, pins to king or queen counted (issue #72: 11.Bh6 left the bishop to gxh6, but
// the engine's top reply was 11...d3, so the old rule, which read only the engine's top reply, gave no tag). A piece
// already en prise that the move leaves there counts; a capture that is a fair trade does not.
// [{ square, piece, name, value, gain, take }] (take: the least valuable legal capture, in SAN), most valuable first.
// minGain: the least static-exchange gain that counts (pawn units; hungPieces in analysis.js asks for 1.5, #77).
export function leftEnPrise(fenBefore, san, { minGain = 0 } = {}) {
  let c, m;
  try { c = new Chess(fenBefore); m = c.move(san); } catch { return []; }
  if (!m || c.isGameOver()) return [];
  const board = B.parseFen(c.fen()).board;
  const me = m.color, opp = other(me);
  const fairTrade = m.captured && VALUES[m.captured] >= VALUES[m.piece] - 0.5;
  const legal = c.moves({ verbose: true });
  const out = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.c !== me || p.t === 'k' || p.t === 'p') continue;
    const sq = sqName(i);
    if (sq === m.to && fairTrade) continue;
    const takes = legal.filter((x) => x.to === sq && x.color === opp).sort((x, y) => VALUES[x.piece] - VALUES[y.piece]);
    if (!takes.length) continue;
    const gain = B.see(board, i, opp, { pins: true });
    if (gain > 0 && gain >= minGain) out.push({ square: sq, piece: p.t, name: NAMES[p.t], value: VALUES[p.t], gain, take: takes[0].san });
  }
  return out.sort((x, y) => y.value - x.value || y.gain - x.gain);
}

// Convert UCI move list to SAN; stops at the first illegal move.
export function uciLineToSan(fen, uciMoves, max = 99) {
  const chess = new Chess(fen);
  const out = [];
  for (const u of uciMoves.slice(0, max)) {
    try {
      const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      out.push(m.san);
    } catch { break; }
  }
  return out;
}

// "5...Nxe4 6.Nxe4 d5" style formatting
export function formatLine(fen, sans) {
  const pos = B.parseFen(fen);
  let n = pos.fullmove, white = pos.turn === 'w';
  const parts = [];
  sans.forEach((s, k) => {
    if (white) parts.push(`${n}.${s}`);
    else parts.push(k === 0 ? `${n}...${s}` : s);
    if (!white) n++;
    white = !white;
  });
  return parts.join(' ');
}

export function moveLabel(fen, san) { return formatLine(fen, [san]); }

// Material the side to move nets from the run of consecutive captures on the first move's square, as the line
// plays it (e.g. Rxd1+ Bxd1 nets 0: a trade, not a hung rook). Material won later in the line is not counted.
export function exchangeOnSquare(fen, sans) {
  const chess = new Chess(fen);
  const side = chess.turn();
  let sq = null, net = 0;
  for (const s of sans) {
    let m;
    try { m = chess.move(s); } catch { break; }
    if (!m.captured || (sq && m.to !== sq)) break;
    sq ||= m.to;
    net += (m.color === side ? 1 : -1) * VALUES[m.captured];
  }
  return net;
}

// Walk a line, collecting notable motifs and the net material swing.
export function describeLine(fen, sans, maxPlies = 8) {
  const chess = new Chess(fen);
  const start = B.parseFen(fen);
  const side = start.turn;
  const notes = [];
  let cur = fen;
  const played = [];
  for (const s of sans.slice(0, maxPlies)) {
    const a = analyzeMove(cur, s);
    if (!a) break;
    chess.move(s);
    played.push(a.san);
    const key = a.tags.filter((t) => ['fork', 'pin', 'skewer', 'discovered_attack', 'checkmate', 'promotion', 'leaves_material_en_prise'].includes(t));
    if (key.length) notes.push(`${moveLabel(cur, a.san)}: ${a.facts.filter((f) => !f.startsWith('captures')).join('; ')}`);
    cur = a.fenAfter;
  }
  const end = B.parseFen(cur);
  const pts = (bd, c) => bd.reduce((s, p) => s + (p && p.c === c && p.t !== 'k' ? VALUES[p.t] : 0), 0);
  const d0 = pts(start.board, side) - pts(start.board, other(side));
  const d1 = pts(end.board, side) - pts(end.board, other(side));
  return { san: played, text: formatLine(fen, played), notes, materialSwing: d1 - d0, endFen: cur };
}

// Extract SAN-like tokens from free text for verification.
export const SAN_RE = /\b(?:\d+\.(?:\.\.)?\s?)?((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8]|[a-h][1-8])(?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)(?![a-zA-Z0-9])/g;
export function extractSanTokens(text) {
  const out = [];
  for (const m of text.matchAll(SAN_RE)) {
    const tok = m[1];
    // bare squares (e.g. "the f7 square") are not moves; only keep tokens that look like moves
    const bareSquare = /^[a-h][1-8][+#]?$/.test(tok);
    const numbered = /\d+\./.test(m[0]);
    out.push({ token: tok, raw: m[0].trim(), bareSquare, numbered, index: m.index + m[0].indexOf(tok) });
  }
  return out;
}
