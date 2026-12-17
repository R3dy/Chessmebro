// Local relations on a single position. Bare square names describe
// destinations here, not extra moves that can open a blocked line.
import { other } from './chess/board.js';

const types = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q', pawn: 'p', king: 'k' };

export function positionFacts(text, h, voss, positions, add) {
  if (!h?.fenAfter || !voss) return;
  const color = w => /^you/i.test(w) ? other(voss) : voss;
  const board = () => positions.board(h.fenAfter);
  const is = (p, name, side) => p?.type === types[name.toLowerCase()] && p.color === side;
  const has = (sq, name, side) => is(board().get(sq), name, side);
  const attacks = (name, side, sq, from) => board().attackers(sq, side).some(a =>
    (!from || a === from) && has(a, name, side));
  function check(m, ok, evidence, coordinated = false) {
    add(m[0], h, { ok: !!ok, span: [m.index, m.index + m[0].length],
      ...(coordinated && { coordinated }), ...(ok ? { via: evidence } : { why: 'not supported at ' + h.label }) });
  }

  for (const m of text.matchAll(/\b(my|your) ([a-h])-pawn (?:is )?(?:breathing on|attacks?|hits?|eyes) (my|your) ([a-h][1-8]) (knight|bishop|rook|queen|pawn)\b/gi)) {
    const side = color(m[1]);
    check(m, has(m[4], m[5], color(m[3])) && board().attackers(m[4], side).some(s =>
      s[0] === m[2] && has(s, 'pawn', side)), 'current pawn diagonal');
  }
  for (const m of text.matchAll(/\b(my|your) (knight|bishop|queen|rook|pawn|king) on ([a-h][1-8]) (can|cannot|can't) (?:move|go|jump) to ([a-h][1-8])\b/gi)) {
    const side = color(m[1]);
    const can = positions.legal(h.fenAfter, types[m[2].toLowerCase()]).some(x => x.from === m[3] && x.to === m[5]);
    check(m, board().turn() === side && has(m[3], m[2], side) && can === /^can$/i.test(m[4]), 'legal destinations from ' + m[3]);
  }
  for (const m of text.matchAll(/\b(?:only king moves are legal|(?:my|your|the) king (?:must move|has to move|moves now))\b/gi)) {
    const moves = board().moves({ verbose: true });
    check(m, (!/^(my|your)/i.test(m[0]) || color(m[0]) === board().turn()) &&
      moves.length && moves.every(x => x.piece === 'k'), 'all legal replies move the king');
  }
  for (const m of text.matchAll(/\b(I|you) can (block|meet) (my|your|the) check with ((?:[KQBNR][a-h1-8]?|[a-h])?x?[a-h][1-8](?:=[QRBN])?[+#]?)(?!\w)/gi)) {
    const side = color(m[1]), block = /^block$/i.test(m[2]);
    const ok = board().turn() === side && (/^the$/i.test(m[3]) || color(m[3]) !== side) &&
      board().isCheck() && board().moves({ verbose: true }).some(x =>
        (!block || x.piece !== 'k' && !x.captured) && (x.san === m[4] || x.san.replace(/[+#]$/, '') === m[4]));
    check(m, ok, block ? 'legal interposition' : 'legal reply to check');
  }
  for (const m of text.matchAll(/\b([a-h])-file(?: is|'s) (open|closed|half-open|semi-open)\b/gi)) {
    const pawns = board().board().flat().filter(p => p?.type === 'p' && p.square[0] === m[1].toLowerCase());
    const sides = new Set(pawns.map(p => p.color)).size;
    check(m, sides === ({ open: 0, closed: 2 }[m[2].toLowerCase()] ?? 1), sides + ' sides with pawns on the file');
  }
  for (const m of text.matchAll(/\b(my|your) (knight|bishop|rook|queen|pawn)(?: on ([a-h][1-8]))? (?:is )?(?:breathing on|attacks?|eyes|guards?) (my|your) ([a-h][1-8]) (knight|bishop|rook|queen|pawn)\b/gi)) {
    check(m, has(m[5], m[6], color(m[4])) && attacks(m[2], color(m[1]), m[5], m[3]), 'attack from the current position');
  }
  for (const m of text.matchAll(/\b(my|your|that|the) (queen|rook|bishop|knight)(?: on ([a-h][1-8]))? (?:backs up|guards|attacks|eyes) ([a-h][1-8]) and (?:eyes|attacks|guards|backs up) ([a-h][1-8])\b/gi)) {
    const named = /^(my|your)$/i.test(m[1]);
    const from = m[3] || (!named && h.uci?.slice(2, 4)), side = named ? color(m[1]) : h.color;
    const backed = !/backs up/i.test(m[0].split(' and ')[0]) || board().get(m[4])?.color === side;
    check(m, backed && board().attackers(m[4], side).some(s => (!from || s === from) && has(s, m[2], side) &&
      board().attackers(m[5], side).includes(s)), 'both lines from the same piece');
  }
  for (const m of text.matchAll(/\b(my|your) (?:([a-h][1-8]) )?(queen|rook|bishop|knight|pawn) and (?:(my|your) )?(?:([a-h][1-8]) )?(queen|rook|bishop|knight|pawn) both (attack|hit|guard|defend) (?:([a-h][1-8])|(your|my|that|the) (?:([a-h][1-8]) )?(bishop|knight|pawn|rook|queen))\b/gi)) {
    const [, who, from, first, partner, otherFrom, second, verb, sq, whose, named, target] = m;
    const square = (sq || named || h.uci?.slice(2, 4))?.toLowerCase();
    const occupant = square && board().get(square);
    const defense = /^(guard|defend)$/i.test(verb);
    const targetSide = /^(your|my)$/i.test(whose) ? color(whose) : occupant?.color;
    // A pair needs two different witnesses even if the nouns coincide.
    function sources(actor, name, origin) {
      const side = color(actor);
      if (!square || occupant && (occupant.color === side) !== defense) return [];
      return board().attackers(square, side).filter(s =>
        (!origin || s === origin.toLowerCase()) && has(s, name, side));
    }
    const a = sources(who, first, from), b = sources(partner || who, second, otherFrom);
    const ok = (!target || is(occupant, target, targetSide)) && a.some(x => b.some(y => x !== y));
    check(m, ok, (defense ? 'both defenders of ' : 'both attackers of ') + square, true);
  }
  for (const m of text.matchAll(/\b(I|you)(?:'ve| have)? got (both|one|two) (bishops?|knights?|rooks?|queens?) and (I|you)(?:'ve| have)? got (one|two|both)\b/gi)) {
    const count = actor => board().board().flat().filter(p => is(p, m[3].replace(/s$/i, ''), color(actor))).length;
    check(m, count(m[1]) === (/one/i.test(m[2]) ? 1 : 2) && count(m[4]) === (/one/i.test(m[5]) ? 1 : 2), 'piece counts for both sides');
  }
  // In "the rook dodged my knight and still guards your bishop"
  // the defender is the mover, not the object of the first verb.
  for (const m of text.matchAll(/\b(the|my|your) (rook|bishop|knight|queen) (?:dodged|avoided) (my|your) [a-h][1-8] (?:knight|bishop|rook|queen|pawn) and still (?:guards|defends|protects) (my|your) (bishop|knight|rook|queen|pawn)\b/gi)) {
    const before = h.fenBefore && positions.board(h.fenBefore);
    const from = h.uci?.slice(0, 2), to = h.uci?.slice(2, 4);
    const ok = before && from && (/^the$/i.test(m[1]) || color(m[1]) === h.color) &&
      color(m[3]) !== h.color && color(m[4]) === h.color && has(to, m[2], h.color) &&
      board().findPiece({ type: types[m[5].toLowerCase()], color: h.color }).some(target =>
        before.attackers(target, h.color).includes(from) && board().attackers(target, h.color).includes(to));
    check(m, ok, 'same defender and target before and after ' + h.label, true);
  }
  for (const m of text.matchAll(/\b(?:bold )?(rook|bishop|knight|queen) dodge to ([a-h][1-8])\b/gi)) {
    const from = h.uci?.slice(0, 2);
    check(m, from && h.fenBefore && h.uci.slice(2, 4) === m[2] && has(m[2], m[1], h.color) &&
      positions.board(h.fenBefore).isAttacked(from, other(h.color)) &&
      !board().moves({ verbose: true }).some(x => x.to === m[2] && x.captured), 'moved out of attack');
  }
}
