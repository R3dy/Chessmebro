import { actorColor } from './verify-history.js';
// Claims about a span of play need the intervening positions and the
// identities of the pieces, not just matching occupants at both ends.
import { other } from './chess/board.js';
import { NW, numOf } from './numwords.js';

const guard = new RegExp("\\b(my|your) ([a-h])[- ]pawn (?:spent (" + NW + ") moves (?:being )?guarded|(?:has been|was) guarded since (\\d+\\.(?:\\.\\.)?\\s*\\w+))", 'gi');
const push = new RegExp("\\bthe pawn (?:(I|you) pushed|that took on ([a-h][1-8])) on move (" + NW + ") (?:just )?(?:went|moved|advanced) to ([a-h][1-8])", 'gi');
const plan = new RegExp("\\bsince move (" + NW + ") (I|you)(?:'ve| have)? (?:wanted|planned) to (?:push|shove|advance) this pawn to ([a-h][1-8])", 'gi');
const connection = new RegExp("\\b(my|your|that|the) rook waited (" + NW + ") moves for (?:daylight|a connection)(?:,? and (my|your) (bishop|rook|queen|knight|pawn|king) (?:ate|captured|took) it)?", 'gi');
const types = { bishop: 'b', knight: 'n', king: 'k', queen: 'q', pawn: 'p', rook: 'r' };
const clean = s => s?.replace(/[+#\s]/g, '');
const squareAt = (piece, ply) => piece.steps.findLast(s => s.h.ply <= ply)?.to ?? piece.origin;

export function continuityChecks(text, history, turn, voss, boardAt, record, add) {
  const side = word => /^you/i.test(word) ? other(voss) : voss;
  const end = turn.ply;
  const at = ply => history.find(h => h.ply === ply);
  const named = label => history.find(h => clean(h.label) === clean(label) && h.ply <= end);
  const last = () => record(turn)?.events.findLast(s => s.h.ply === end);
  const intact = (start, through) => throughout(start, through, () => true);
  function check(m, ok, via, h = turn, capture = false) {
    const span = [m.index, m.index + m[0].length];
    add(m[0], h, { ok: !!ok, span, ...(capture ? { captureSpan: span } : {}),
      ...(ok ? { via } : { why: 'no matching continuous history or action' }) });
  }
  function throughout(start, through, test) {
    if (!start || start > through) return false;
    for (let ply = start; ply <= through; ply++) {
      const h = at(ply);
      if (!h?.fenAfter || (ply > start && h.fenBefore !== at(ply - 1).fenAfter) || !test(boardAt(h.fenAfter), ply)) return false;
    }
    return true;
  }
  for (const m of text.matchAll(guard)) {
    const s = last(), start = m[4] ? named(m[4])?.ply : end - 2 * numOf(m[3]);
    const dest = /\btakes? on ([a-h][1-8])\b/i.exec(text)?.[1];
    const ok = s?.type === 'p' && s.from[0] === m[2] && turn.color === side(m[1]) &&
      (!dest || s.victim && dest === s.to) && throughout(start, end - 1, (b, p) => {
        const sq = squareAt(s.piece, p);
        return b.get(sq)?.type === 'p' && b.attackers(sq, turn.color).length;
      });
    check(m, ok, 'pawn defended on every board from ply ' + start + ' before ' + turn.label);
  }
  for (const m of text.matchAll(/\b(I|you)(?:'ve| have)? had a rook (?:pointed at|attacking|aimed at) (?:that|my|your|the) pawn(?: on ([a-h][1-8]))? since (\d+\.(?:\.\.)?\s*R\w+)/gi)) {
    const start = named(m[3]), log = record(turn), color = side(m[1]);
    const rook = log?.events.find(s => s.h === start && s.type === 'r')?.piece;
    const targets = rook && [...log.live].filter(([sq, p]) => p.color !== color && p.type === 'p' &&
      (!m[2] || m[2] === sq) && throughout(start.ply, end, (b, ply) =>
        b.attackers(squareAt(p, ply), color).includes(squareAt(rook, ply))));
    check(m, rook?.color === color && targets?.length === 1, 'continuous rook attack from ' + m[3]);
  }
  for (const m of text.matchAll(/\b(?:(my|your) )?(?:pawns side by side on ([a-h][1-8]) and ([a-h][1-8])|([a-h][1-8]) and ([a-h][1-8]) pawns (?:are |sit )?(?:on the same rank|side by side))/gi)) {
    const a = m[2] ?? m[4], b = m[3] ?? m[5], board = turn.fenAfter && boardAt(turn.fenAfter);
    const x = board?.get(a), y = board?.get(b);
    check(m, x?.type === 'p' && y?.type === 'p' && x.color === y.color && (!m[1] || x.color === side(m[1])) &&
      a !== b && a[1] === b[1] && (!/side by side/i.test(m[0]) || Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) === 1), 'pawns on rank ' + a[1]);
  }
  for (const re of [push, plan]) for (const m of text.matchAll(re)) {
    const s = last(), color = re === plan ? side(m[2]) : m[1] ? side(m[1]) : turn.color;
    const num = numOf(re === plan ? m[1] : m[3]);
    const earlier = s?.piece.steps.find(e => e.h.num === num && e.h.ply < end);
    check(m, s?.type === 'p' && s.to === (re === plan ? m[3] : m[4]) && turn.color === color &&
      earlier && intact(earlier.h.ply, end) && (re === plan || (m[2] ? earlier.to === m[2] && earlier.victim : !earlier.victim)),
    'same pawn at ' + earlier?.h.label + ' and ' + turn.label);
  }
  for (const m of text.matchAll(/\bthe pawn that started on ([a-h][1-8]) (?:just )?(?:promoted|queened) on ([a-h][18])/gi)) {
    const s = last();
    check(m, history[0].ply === 1 && intact(1, end) && s?.type === 'p' && s.piece.origin === m[1] && s.to === m[2] &&
      turn.uci[4] && (!/queened/i.test(m[0]) || turn.uci[4] === 'q'), 'promotion from ' + m[1] + ' via ' + turn.label);
  }
  for (const m of text.matchAll(/\b(my|your) (bishop|rook|queen|knight|pawn) (?:just )?checked (me|you) from ([a-h][1-8])/gi)) {
    const b = turn.fenAfter && boardAt(turn.fenAfter);
    check(m, b && turn.color === side(m[1]) && b.turn() === side(m[3]) && b.get(m[4])?.type === types[m[2].toLowerCase()] &&
      b.attackers(b.findPiece({ color: b.turn(), type: 'k' })[0], turn.color).includes(m[4]), 'check by ' + m[4]);
  }
  for (const m of text.matchAll(/\b(I|you) gave (me|you) (my|your) queen with (\d+\.(?:\.\.)?\s*Q\w+)(?:[+#]?,? (my|your) ([a-h])[- ]pawn (?:said thank you|took it))?/gi)) {
    const h = named(m[4]), back = h && at(h.ply + 1);
    const s = back && back.ply <= end && intact(h.ply, back.ply) && record(back)?.events.at(-1);
    check(m, s?.victim?.type === 'q' && s.victim.steps.at(-1)?.h === h && back.color === side(m[2]) &&
      h.color === side(m[1]) && h.color === side(m[3]) && (!m[5] || back.color === side(m[5]) && s.type === 'p' && s.from[0] === m[6]),
    'queen captured by ' + back?.label, back, true);
  }
  for (const m of text.matchAll(connection)) {
    const s = last(), rook = s?.victim, n = numOf(m[2]);
    let first;
    const ok = rook?.type === 'r' && history[0].ply === 1 && (!/my|your/i.test(m[1]) || rook.color === side(m[1])) &&
      (!m[3] || turn.color === side(m[3]) && s.type === types[m[4].toLowerCase()]) &&
      throughout(1, end - 1, (b, ply) => {
        if (!first && b.attackers(squareAt(rook, ply), rook.color).some(sq => b.get(sq)?.type === 'r')) first = ply;
        return true;
      }) && first && Math.floor((first - 1) / 2) === n;
    check(m, ok, 'first rook connection at ply ' + first + ', captured by ' + turn.label, turn, true);
  }
  for (const m of text.matchAll(/\b(I|you) chased (my|your) (queen|rook|bishop|knight) off ([a-h][1-8])/gi)) {
    const color = side(m[2], voss);
    const chase = history.findLast((move, i) => {
      const escape = history[i + 1];
      if (!move.fenBefore || !move.fenAfter || !escape || escape.ply !== move.ply + 1 || escape.ply > turn.ply ||
          move.color !== actorColor(m[1], voss) || escape.color !== color || escape.uci?.slice(0, 2) !== m[4] || boardAt(move.fenAfter).get(m[4])?.type !== types[m[3].toLowerCase()]) return false;
      return !boardAt(move.fenBefore).isAttacked(m[4], move.color) && boardAt(move.fenAfter).isAttacked(m[4], move.color);
    });
    check(m, chase, 'attack at ' + chase?.label + ' followed by departure', chase);
    const plan = /\b(knight|queen|bishop|rook) to ([a-h][1-8])(,? check)?[^.!?]*?since before $/i.exec(text.slice(0, m.index));
    if (plan) {
      const earlier = chase && history.find(e => e.ply < chase.ply && e.color === chase.color && clean(e.threat) === clean(turn.san));
      check(plan, earlier && turn.fenAfter && turn.color === color && turn.uci?.slice(2, 4) === plan[2] && boardAt(turn.fenAfter).get(plan[2])?.type === types[plan[1].toLowerCase()] &&
        (!plan[3] || /[+#]$/.test(turn.label)), 'recorded idea before ' + earlier?.label + ', played ' + turn.label);
    }
  }
}
