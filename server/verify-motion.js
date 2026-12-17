import { other } from './chess/board.js';

export const moverType = (h) => /^O-O/.test(h.san) ? 'k' : /^[KQRBN]/.test(h.san) ? h.san[0].toLowerCase() : 'p';

// Castling is recorded as a king move, but the rook also changes squares.
export function motion(h, type) {
  if (!h?.uci) return null;
  if (type === 'r' && /^O-O/.test(h.san)) {
    const rank = h.uci[1], short = h.san === 'O-O';
    return { from: (short ? 'h' : 'a') + rank, to: (short ? 'f' : 'd') + rank };
  }
  return moverType(h) === type ? { from: h.uci.slice(0, 2), to: h.uci.slice(2, 4) } : null;
}

// The destination distinguishes the two paths through a castling ply.
export function piecePath(history, sq, color) {
  const moves = [];
  let at = sq;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.color !== color || !h.uci) continue;
    const from = h.uci.slice(0, 2), to = h.uci.slice(2, 4);
    const castle = /^O-O/.test(h.san) && motion(h, 'r');
    if (to !== at && castle?.to !== at) continue;
    moves.push({ h, to: at });
    at = to === at ? from : castle.from;
  }
  return moves;
}

const types = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

// Resolve a citation inside the event's clause. A later historical
// mention cannot move an earlier "just left" away from the linked turn.
// Bare SAN may repeat, so prefer the local turn and reject ambiguity.
export function eventTurn(text, m, history, current, refs, kind = 'departure') {
  const capture = kind !== 'departure';
  const end = m.index + m[0].length;
  const before = refs.findLast(r => r.end <= m.index && r.cited);
  const gap = before && text.slice(before.end, m.index).replace(/^\s+(?:at|on) ply \d+\b/i, '');

  function resolve(ref, next) {
    if (ref.invalid) return;
    const offset = Number(next);
    let move = ref.move;
    if (!move && !ref.t.numbered) {
      const candidates = history.filter(h => h.san === ref.t.token.replace(/[+#]/g, '') &&
        (!ref.sourceColor || ref.sourceColor === h.color));
      const local = history[history.indexOf(current) - offset];
      move = candidates.includes(local) ? local : candidates.length === 1 ? candidates[0] : undefined;
    }
    if (!move || (/[+#]$/.test(ref.t.token) && !move.label.endsWith(ref.t.token.at(-1)))) return;
    if ((ref.sourceColor && ref.sourceColor !== move.color) || (ref.ply != null && ref.ply !== move.ply)) return;
    return history[history.indexOf(move) + offset];
  }

  // "After exd5 I recaptured" dates the reply, while "Qxd5, I
  // recaptured" cites the move itself. A named SAN subject ("Bxc6
  // took ...") also describes the capture itself.
  let turn = current, bound = false;
  const auxiliary = kind === 'subject' && /^\s+(?:did|just|also|actually)\s+$/i.test(gap);
  if (before && (/^[\s,:–—-]*$/.test(gap) || auxiliary)) {
    turn = resolve(before, capture && kind !== 'subject' && !!before.afterMove);
    bound = true;
  } else if (capture && before && /^(?: (?:did take|took|captured|ate|won|grabbed) one of (?:my|your) \w+)?\s*,?\s*(?:and|then|and then|so)\s+$/i.test(gap)) {
    turn = resolve(before, true);
    bound = true;
  }
  // In "with Y after X" both references must identify the same
  // event. Stop at a clause boundary instead of borrowing its citation.
  if (!capture) return turn;
  let cursor = end;
  for (const ref of refs) {
    if (!ref.cited || ref.start < cursor) continue;
    if (ref.sourceStart == null || ref.sourceStart < cursor || !/^,?\s+$/.test(text.slice(cursor, ref.sourceStart))) break;
    const cited = resolve(ref, ref.afterMove);
    if (bound && cited !== turn) return;
    turn = cited;
    bound = true;
    cursor = ref.end;
  }
  return turn;
}

// A promotion can complete a story about the pawn's earlier departure.
// It cannot change the date of "just left" or a separate clause.
export function movementChecks(text, history, turn, voss, refs, add) {
  if (!history.length || !turn) return;
  for (const m of text.matchAll(/\b(my|your|our)\s+(pawn|knight|bishop|rook|queen|king)\s+(?:has\s+)?(just\s+)?(?:left|(?:stepped|moved|came|went)\s+(?:off|from)|vacated)\s+([a-h][1-8])\b/gi)) {
    if (!voss) continue;
    const piece = types[m[2].toLowerCase()];
    const tail = text.slice(m.index + m[0].length);
    if (piece === 'p' && !m[3] && /^,? (?:and |then )?(?:was a queen|queened|promoted to a queen) on [a-h][18]\b/i.test(tail)) continue;
    const color = /^your$/i.test(m[1]) ? other(voss) : voss;
    const anchor = eventTurn(text, m, history, turn, refs);
    const h = history.slice(0, history.indexOf(anchor) + 1).slice(-2).findLast(s => s.color === color);
    const ok = motion(h, piece)?.from === m[4].toLowerCase();
    add(m[0], h ?? anchor, { ok, span: [m.index, m.index + m[0].length],
      ...(ok ? { via: 'departure on ' + h.label } : { why: 'no matching departure on this turn' }) });
  }

  for (const m of text.matchAll(/\b(?:for\s+the\s+first\s+time|(?:its|his|her|the\s+\w+'s)\s+first\s+move)\b/gi)) {
    const ref = refs.findLast(r => r.end <= m.index);
    if (!ref) continue;
    const gap = text.slice(ref.end, m.index);
    const action = /^[ ,]*(?:and )?(?:(I|you) )?(?:developing|moving|move|moved|moves) (that|the|my|your|this) (pawn|knight|bishop|rook|queen|king) $/i.exec(gap);
    if (/^for/i.test(m[0]) && !action && !/^[ ,]*$/.test(gap)) continue;
    const san = ref.t.token.replace(/[+#]/g, '');
    const h = ref.move ?? history.findLast(s => s.ply <= turn.ply && s.san === san);
    if (!h?.uci) continue;
    const path = piecePath(history.slice(0, history.indexOf(h) + 1), h.uci.slice(2, 4), h.color);
    const sides = action && [action[1], action[2]].filter(word => /^(my|your|I|you)$/i.test(word));
    const ok = path.length === 1 && (!action || (moverType(h) === types[action[3].toLowerCase()] &&
      sides.every(word => !voss || h.color === (/^you/i.test(word) ? other(voss) : voss))));
    const end = m.index + m[0].length;
    add(text.slice(ref.start, end), h, { ok, span: [ref.start, end],
      ...(ok ? { via: 'first move of this piece' } : { why: 'piece or first move disagrees with the game record' }) });
  }
}
