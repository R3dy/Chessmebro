import { NW, numOf } from './numwords.js';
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

const prefixDate = new RegExp('\\b(?:on|at) (move|ply) (' + NW + '),? $', 'i');
const suffixDate = new RegExp('^ (?:on|at) (move|ply) (' + NW + ')\\b', 'i');

// Dates belong to the event they modify. Keep the dated fallback for
// standalone claims and also require agreement with any relative turn.
const replyPly = String.raw`(after|on) ply (${NW})(?: (by|as) (white|black|me|you))?\b`;
const beforeReply = new RegExp(String.raw`\b${replyPly},? $`, 'i');
const afterReply = new RegExp('^ ' + replyPly, 'i');

export function eventDate(text, start, end, history, color, fallback, roleColor) {
  const prefix = prefixDate.exec(text.slice(0, start));
  const suffix = suffixDate.exec(text.slice(end));
  const before = roleColor && beforeReply.exec(text.slice(0, start));
  const after = roleColor && afterReply.exec(text.slice(end));
  const dates = [prefix, suffix].filter(Boolean);
  const matches = h => dates.every(d => h?.[/^ply$/i.test(d[1]) ? 'ply' : 'num'] === numOf(d[2])) &&
    [before, after].every(d => {
      if (!d) return true;
      const next = /^after$/i.test(d[1]);
      const mover = next && /^by$/i.test(d[3]) ? other(color) : color;
      return h?.ply === numOf(d[2]) + Number(next) && (!d[4] || roleColor(d[4]) === mover);
    });
  return {
    turn: dates.length || before || after ? history.find(h => h.color === color && matches(h)) : fallback,
    matches, end: end + ((after || suffix)?.[0].length ?? 0),
  };
}

// Resolve a citation inside the event's clause. A later historical
// mention cannot move an earlier "just left" away from the linked turn.
// Bare SAN may repeat, so prefer the local turn and reject ambiguity.
export function eventTurn(text, m, history, current, refs, kind = 'position', owner) {
  const departure = kind === 'departure';
  const capture = kind === 'capture' || kind === 'recapture';
  const end = m.index + m[0].length;
  const before = refs.findLast(r => r.end <= m.index && r.cited &&
    !(r.t.bareSquare && !r.t.numbered && /\b(?:on|for|left|from|to) $/i.test(r.lead)));
  const gap = before && text.slice(before.end, m.index).replace(prefixDate, '');
  const lead = text.slice(0, m.index).replace(prefixDate, '');

  // The offset is relative to the cited move, regardless of which
  // clause comes first. "After my e4 my pawn left e2" describes e4
  // itself. After an opponent's move the pawn must move in reply.
  function resolve(ref, relation) {
    if (ref.invalid) return;
    function offset(move) {
      if (relation === 'before') return -1;
      if (relation === 'after' && departure && move.color === owner) return 0;
      return Number(relation === 'after' || relation === 'then');
    }
    let move = ref.move;
    if (!move && !ref.t.numbered) {
      const candidates = history.filter(h => h.san === ref.t.token.replace(/[+#]/g, '') &&
        (!ref.sourceColor || ref.sourceColor === h.color) && (ref.ply == null || ref.ply === h.ply));
      move = candidates.length === 1 ? candidates[0] :
        candidates.find(h => history[history.indexOf(current) - offset(h)] === h);
    }
    if (!move || (/[+#]$/.test(ref.t.token) && !move.label.endsWith(ref.t.token.at(-1)))) return;
    if ((ref.sourceColor && ref.sourceColor !== move.color) || (ref.ply != null && ref.ply !== move.ply)) return;
    return history[history.indexOf(move) + offset(move)];
  }

  let turn = current, bound = false;
  const auxiliary = kind === 'subject' && /^\s+(?:did|just|also|actually)\s+$/i.test(gap);
  if (before && (/^[\s,:–—-]*$/.test(gap) || auxiliary)) {
    turn = resolve(before, capture || departure ? before.relation : undefined);
    bound = true;
  } else if ((capture || departure) && before) {
    // "You played X after I recaptured" puts the recapture before X.
    const reversed = /^,? (?:immediately )?(after|before) $/i.exec(gap);
    const sequence = /^(?: (?:did take|took|captured|ate|won|grabbed) one of (?:my|your) \w+)?\s*,?\s*(?:and|then|and then|so)\s+$/i;
    // A capture and its recapture are successive by definition.
    // A conjunction alone does not date an independent departure.
    const follows = capture ? sequence.test(gap) : /^\s*,?\s*(?:and )?then\s+$/i.test(gap);
    if (reversed || follows) {
      turn = resolve(before, reversed && /^after$/i.test(reversed[1]) ? 'before' : 'then');
      bound = true;
    }
  }
  if (!capture && !departure) return turn;

  // Only an adjacent temporal clause can date the event. Every
  // connected citation ("with Y after X, then you played Z") must agree.
  let cursor = end;
  for (const ref of refs) {
    if (!ref.cited || ref.start < cursor) continue;
    const between = text.slice(cursor, ref.start);
    let relation;
    const attached = ref.sourceStart >= cursor && /^,?\s+(?:immediately )?$/.test(text.slice(cursor, ref.sourceStart));
    if (attached) {
      relation = ref.relation;
      // A trailing historical aside does not redetermine "just left".
      if (departure && relation === 'after' && /^,/.test(between) && ref.move?.color === owner) break;
    } else {
      const next = /^,? (?:(?:and )?then |and )?(?:I|you|white|black) (?:then |immediately )?played $/i.test(between);
      if (!next) break;
      if (/\bbefore $/i.test(lead)) relation = 'then';
      else if (/\bafter $/i.test(lead) || /\bthen\b/i.test(between)) relation = 'before';
      else break;
    }
    const cited = resolve(ref, relation);
    if (bound && cited !== turn) return;
    turn = cited;
    bound = true;
    if (!attached) break; // A subsequent played move starts its own clause.
    cursor = ref.end + (suffixDate.exec(ref.tail)?.[0].length ?? 0);
  }
  if (departure && !bound && current?.color !== owner) return history[history.indexOf(current) - 1];
  return turn;
}

// A promotion can complete a story about the pawn's earlier departure.
// It cannot change the date of "just left" or a separate clause.
export function movementChecks(text, history, turn, voss, refs, add, links) {
  if (!history.length || !turn) return;
  for (const m of text.matchAll(/\b(my|your|our)\s+(pawn|knight|bishop|rook|queen|king)\s+(?:has\s+)?(just\s+)?(?:left|(?:stepped|moved|came|went)\s+(?:off|from)|vacated)\s+([a-h][1-8])\b(?: (?:for|to) ([a-h][1-8])\b)?/gi)) {
    if (!voss) continue;
    const piece = types[m[2].toLowerCase()];
    const tail = text.slice(m.index + m[0].length);
    if (piece === 'p' && !m[3] && /^,? (?:and |then )?(?:was a queen|queened|promoted to a queen) on [a-h][18]\b/i.test(tail)) continue;
    const color = /^your$/i.test(m[1]) ? other(voss) : voss;
    const date = eventDate(text, m.index, m.index + m[0].length, history, color, turn);
    const event = { index: m.index, 0: text.slice(m.index, date.end) };
    const citation = refs.find(r => r.t.numbered && r.start >= date.end &&
      /^ (?:on|with) $/i.test(text.slice(date.end, r.start)));
    const h = citation ? (!citation.invalid && (!m[3] || citation.move === turn) && citation.move)
      : eventTurn(text, event, history, date.turn, refs, 'departure', color);
    const path = motion(h, piece);
    const linked = !citation || !links?.length || links.some(l => l.ply === h?.ply &&
      (!l.label || l.label === h.label) && (!l.fenBefore || l.fenBefore === h.fenBefore));
    const ok = linked && h?.color === color && date.matches(h) && path?.from === m[4].toLowerCase() && (!m[5] || path.to === m[5].toLowerCase());
    add(event[0], h, { ok, span: [m.index, date.end],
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
