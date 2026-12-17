import { actorColor } from './verify-history.js';
// Claims about a span of play need the intervening positions and the
// identities of the pieces, not just matching occupants at both ends.
import { other } from './chess/board.js';
import { NW, numOf } from './numwords.js';

// Bind an adjacent temporal phrase on either side of its predicate.
// Keep the entire original range, even when the date comes first.
function dated(predicate, date) {
  const leading = new RegExp('\\b' + date + ',? ' + predicate + '\\b', 'gi');
  const trailing = new RegExp('\\b' + predicate + ' ' + date + '\\b', 'gi');
  return function* (text) {
    for (const m of text.matchAll(leading)) yield { m, date: m[1], args: m.slice(2) };
    for (const m of text.matchAll(trailing)) yield { m, date: m.at(-1), args: m.slice(1, -1) };
  };
}
const guarded = dated(/(my|your) ([a-h])[- ]pawn (?:has been|was) guarded/.source, /since (\d+\.(?:\.\.)?\s*\w+)/.source);
const duration = new RegExp('\\b(my|your) ([a-h])[- ]pawn spent (' + NW + ') moves (?:being )?guarded', 'gi');
const pressure = dated(/(I|you)(?:'ve| have)? had a rook (?:pointed at|attacking|aimed at) (that|my|your|the) pawn(?: on ([a-h][1-8]))?/.source,
  /since (\d+\.(?:\.\.)?\s*R\w+)/.source);
const planned = dated(/(I|you)(?:'ve| have)? (?:wanted|planned) to (?:push|shove|advance) this pawn to ([a-h][1-8])/.source, 'since move (' + NW + ')');
const gift = dated(/(I|you) gave (me|you) (my|your) queen/.source, /with (\d+\.(?:\.\.)?\s*Q\w+[+#]?)/.source);
const push = new RegExp("\\bthe pawn (?:(I|you) pushed|that took on ([a-h][1-8])) on move (" + NW + ") (?:just )?(?:went|moved|advanced) to ([a-h][1-8])", 'gi');
const connection = new RegExp("\\b(my|your|that|the) rook waited (" + NW + ") moves? for (?:daylight|a connection)(?:,? and (my|your) (bishop|rook|queen|knight|pawn|king) (?:ate|captured|took) it)?", 'gi');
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
  function checkGuard(m, actor, file, start) {
    const color = side(actor), step = last();
    const taking = /^(?: like [^,;]+)?,? (?:and |but )?(?:now )?(?:it )?(?:now )?(?:walks out and )?(?:takes|took) on ([a-h][1-8])\b/i
      .exec(text.slice(m.index + m[0].length));
    const departed = step?.type === 'p' && step.piece.color === color && step.from[0] === file && step.to[0] !== file;
    // A file-changing capture closes the old file's interval immediately
    // before the capture. A quiet last move still has to preserve the guard.
    const through = departed ? end - 1 : end;
    const candidates = [...(record(turn)?.live ?? [])].filter(([sq, p]) =>
      p.type === 'p' && p.color === color && (departed ? p === step.piece : sq[0] === file));
    const pawn = candidates.length === 1 && candidates[0][1];
    const ok = pawn && (!taking || departed && step.victim && step.to === taking[1]) &&
      throughout(start, through, (b, ply) => {
        const sq = squareAt(pawn, ply);
        return sq[0] === file && b.get(sq)?.color === color && b.get(sq).type === 'p' && b.attackers(sq, color).length;
      });
    check(m, ok, 'pawn defended on every board from ply ' + start + ' through ' + through);
  }
  for (const m of text.matchAll(duration)) checkGuard(m, m[1], m[2], end - 2 * numOf(m[3]));
  for (const { m, date, args } of guarded(text)) checkGuard(m, args[0], args[1], named(date)?.ply);
  for (const { m, date, args: [actor, owner, target] } of pressure(text)) {
    const start = named(date), log = record(turn), color = side(actor);
    const rook = log?.events.find(s => s.h === start && s.type === 'r')?.piece;
    const targets = rook && [...log.live].filter(([sq, p]) => p.color !== color && p.type === 'p' &&
      (!target || target === sq) && throughout(start.ply, end, (b, ply) =>
        b.attackers(squareAt(p, ply), color).includes(squareAt(rook, ply))));
    const enemy = !/^(my|your)$/i.test(owner) || side(owner) !== color;
    check(m, enemy && rook?.color === color && targets?.length === 1, 'continuous rook attack from ' + date);
  }
  for (const m of text.matchAll(/\b(?:(my|your) )?(?:pawns side by side on ([a-h][1-8]) and ([a-h][1-8])|([a-h][1-8]) and ([a-h][1-8]) pawns (?:are |sit )?(?:on the same rank|side by side))/gi)) {
    const a = m[2] ?? m[4], b = m[3] ?? m[5], board = turn.fenAfter && boardAt(turn.fenAfter);
    const x = board?.get(a), y = board?.get(b);
    check(m, x?.type === 'p' && y?.type === 'p' && x.color === y.color && (!m[1] || x.color === side(m[1])) &&
      a !== b && a[1] === b[1] && (!/side by side/i.test(m[0]) || Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) === 1), 'pawns on rank ' + a[1]);
  }
  function samePawn(m, actor, num, destination, action) {
    const s = last();
    const earlier = s?.piece.steps.find(e => e.h.num === num && e.h.ply < end);
    check(m, s?.type === 'p' && s.to === destination && (!actor || turn.color === side(actor)) &&
      earlier && intact(earlier.h.ply, end) && action(earlier),
    'same pawn at ' + earlier?.h.label + ' and ' + turn.label);
  }
  for (const m of text.matchAll(push)) {
    samePawn(m, m[1], numOf(m[3]), m[4], e => m[2] ? e.to === m[2] && e.victim : !e.victim);
  }
  for (const { m, date, args } of planned(text)) samePawn(m, args[0], numOf(date), args[1], () => true);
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
  for (const { m, date, args: [giver, recipient, owner] } of gift(text)) {
    const h = named(date), back = h && at(h.ply + 1);
    const s = back && back.ply <= end && intact(h.ply, back.ply) && record(back)?.events.at(-1);
    const taker = /^,? (my|your) ([a-h])[- ]pawn (?:said thank you|took it)/i.exec(text.slice(m.index + m[0].length));
    if (taker) m[0] += taker[0];
    check(m, s?.victim?.type === 'q' && s.victim.steps.at(-1)?.h === h && back.color === side(recipient) &&
      h.color === side(giver) && h.color === side(owner) && (!taker || back.color === side(taker[1]) && s.type === 'p' && s.from[0] === taker[2]),
    'queen captured by ' + back?.label, back, true);
  }
  for (const m of text.matchAll(connection)) {
    const s = last(), victim = s?.victim?.type === 'r' && s.victim;
    const owner = /^(my|your)$/i.test(m[1]) ? side(m[1]) : null;
    const taker = m[3] && side(m[3]);

    // The captured rook no longer appears in live. Restore it for the
    // interval ending on the last board before its capture.
    const rooks = [...(record(turn)?.live.values() ?? [])].filter(p => p.type === 'r');
    if (victim) rooks.push(victim);
    let first;
    const found = rooks.some(rook => {
      if ((owner && rook.color !== owner) || (taker && rook !== victim)) return false;
      return rooks.some(partner => {
        if (partner === rook || partner.color !== rook.color) return false;
        const through = rook === victim || partner === victim ? end - 1 : end;
        let connected;
        const continuous = throughout(1, through, (b, ply) => {
          const a = squareAt(rook, ply), z = squareAt(partner, ply);
          const linked = b.get(a)?.type === 'r' && b.get(z)?.type === 'r' && b.attackers(a, rook.color).includes(z);
          if (linked) connected ??= ply;
          return linked || !connected;
        });
        if (!continuous || !connected || Math.floor((connected - 1) / 2) !== numOf(m[2])) return false;
        first = connected;
        return true;
      });
    });
    const ok = history[0].ply === 1 && found &&
      (!taker || turn.color === taker && s.type === types[m[4].toLowerCase()]);
    check(m, ok, 'first rook connection at ply ' + first + (taker ? ', captured by ' + turn.label : ''), turn, !!taker);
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
