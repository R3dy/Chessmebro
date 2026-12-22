import { numOf } from './numwords.js';
// Local relations on a single position. Bare square names describe
// destinations here, not extra moves that can open a blocked line.
import { other } from './chess/board.js';

const types = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q', pawn: 'p', king: 'k' };

const location = /\b(my|your) (king|queen|rook|bishop|knight|pawn)(?: on ([a-h][1-8]))? (?:(?:is(?:n't)?|remains) (?:(?:not|(?:right )?now|still|here) )*(?:on|at)|occupies|sits on|stands on) ([a-h][1-8])\b/gi;

export function hasPresentLocation(text) {
  for (const m of text.matchAll(location)) {
    if (/\b(?:now|still|here|remains)\b/i.test(m[0]) || /^ (?:right )?(?:now|here)\b/i.test(text.slice(m.index + m[0].length)) ||
        /\b(?:now|here) $/i.test(text.slice(0, m.index))) return true;
  }
  return false;
}

const adjacency = /\b(my|your) king (?:is |was )?(?:standing )?(?:right )?next to (it|(my|your) (?:([a-h][1-8]) (pawn|rook|knight|bishop|queen)|(pawn|rook|knight|bishop|queen) on ([a-h][1-8])))\b/gi;
const guardClaim = /\bnothing of (mine|yours) guards it\b/gi;
// A discourse marker does not supply a new piece. Do not carry a
// previous target through another move, square or piece description.
const detachedGuard = lead => /^(?:[a-z]+[ ,;—–]+)*$/i.test(lead) &&
  !/\b(?:pawn|passer|knight|bishop|rook|queen|king|piece|file|rank)\b/i.test(lead);

export function needsAdjacencyBoard(text) {
  if (text.match(adjacency)) return true;
  const guard = text.matchAll(guardClaim).next().value;
  return guard && detachedGuard(text.slice(0, guard.index));
}

// Preserve an explicit subject, never infer it from whichever nearby
// piece would make the follow-up true. The replacement is verified anew.
export function nameAfterCut(text, cut) {
  if (!cut || !/\bking (?:is |was )?(?:standing )?(?:right )?next to it\b/i.test(text)) return text;
  const names = [...cut.matchAll(/\b(?:my|your) (?:[a-h][1-8] (?:pawn|rook|knight|bishop|queen)|(?:pawn|rook|knight|bishop|queen) on [a-h][1-8])\b/gi)];
  if (names.length !== 1) return text;
  // A non-possessive redirect ("the pawn on d7"), another piece or
  // even a bare square can change the referent. SAN such as Ka7 is
  // a move, not a second square description.
  const rest = cut.replace(names[0][0], '');
  if (/\b(?:[a-h][1-8]|pawn|passer|[a-h][ -]file|knight|bishop|rook|queen|king|other one|instead)\b/i.test(rest)) return text;
  return text.replace(/(\bking (?:is |was )?(?:standing )?(?:right )?next to )it\b/i, '$1' + names[0][0].toLowerCase());
}

export function positionFacts(text, h, voss, positions, add, refs = [], previous, checks = []) {
  if (!h?.fenAfter || !voss) return;
  const color = w => /^you/i.test(w) ? other(voss) : voss;
  const board = () => positions.board(h.fenAfter);
  const is = (p, name, side) => p?.type === types[name.toLowerCase()] && p.color === side;
  const has = (sq, name, side) => is(board().get(sq), name, side);
  const attacks = (name, side, sq, from) => board().attackers(sq, side).some(a =>
    (!from || a === from) && has(a, name, side));
  function check(m, ok, evidence, coordinated = false, turn = h) {
    add(m[0], turn, { ok: !!ok, span: [m.index, m.index + m[0].length],
      ...(coordinated && { coordinated }), ...(ok ? { via: evidence } : { why: 'not supported at ' + turn.label }) });
  }

  const distance = (a, b) => Math.max(Math.abs(a.charCodeAt(0) - b.charCodeAt(0)), Math.abs(a[1] - b[1]));
  const targets = [...text.matchAll(adjacency)];
  for (const m of targets) {
    const square = m[4] || m[7], name = m[5] || m[6];
    const king = board().findPiece({ color: color(m[1]), type: 'k' })[0];
    check(m, square && has(square, name, color(m[3])) && king && distance(king, square) === 1,
      'king on ' + king + ' next to ' + square);
  }
  // Check the defense separately, even across punctuation. Only the
  // immediately preceding verified adjacency can supply a detached "it".
  for (const guard of text.matchAll(guardClaim)) {
    const lead = text.slice(0, guard.index);
    const detached = detachedGuard(lead);
    if (!targets.length && !detached) continue;
    const source = detached ? previous ?? '' : lead;
    const matches = [...source.matchAll(adjacency)];
    const m = matches.length === 1 && matches[0];
    const square = m && (m[4] || m[7]);
    const side = color(guard[1]);
    const unambiguous = m && !/\b(?:[a-h][1-8]|pawn|knight|bishop|rook|queen|king)\b/i.test(source.slice(m.index + m[0].length));
    check(guard, unambiguous && square && side === color(m[3]) && has(square, m[5] || m[6], side) &&
      !board().isAttacked(square, side), 'no defender of ' + square);
  }
  // A piece standing on a square and a piece controlling it have
  // different witnesses. Keep any named source and side in both cases.
  for (const m of text.matchAll(location)) {
    if (/\b(?:if|when|unless|once)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    if (checks.some(c => c.capturePosition && c.span[0] === m.index && c.span[1] >= m.index + m[0].length)) continue;
    const denied = /\bnot\b|n't\b/i.test(m[0]);
    check(m, (!m[3] || m[3] === m[4]) && has(m[4], m[2], color(m[1])) !== denied, 'occupant of ' + m[4]);
  }
  for (const m of text.matchAll(/\b(my|your) (queen|rook|knight|pawn|bishop|king) on ([a-h][1-8]) (?:guards|eyes|covers|attacks|defends) ([a-h][1-8])\b/gi)) {
    check(m, attacks(m[2], color(m[1]), m[4], m[3]), 'line from ' + m[3] + ' to ' + m[4]);
  }
  for (const m of text.matchAll(/\b(my|your) (queen|rook|knight|pawn|bishop|king)(?:'s| is)? (?:poking at|pokes at) ([a-h][1-8])\b/gi)) {
    check(m, attacks(m[2], color(m[1]), m[3]), 'attack on ' + m[3]);
  }
  for (const m of text.matchAll(/\b(my|your) king has (one|two|three|four|five|six|seven|eight|\d+) legal (moves?|steps?)\b|\b(?:pick|choose) a corner,? either one\b/gi)) {
    const moves = positions.legal(h.fenAfter, 'k').filter(x => /^move/i.test(m[3]) || (!x.isKingsideCastle() && !x.isQueensideCastle()));
    const ok = m[1] ? board().turn() === color(m[1]) && moves.length === numOf(m[2])
      : new Set(moves.filter(x => /^[ah][18]$/.test(x.to)).map(x => x.to)).size >= 2;
    check(m, ok, 'legal king destinations ' + moves.map(x => x.to).join(', '));
  }
  for (const m of text.matchAll(/\b(?:landed |put )?(my|your) (queen|rook|knight|pawn|bishop) (?:is |was )?(?:right )?next to (my|your) king\b/gi)) {
    // A cited landing can follow the mistake linked by the review.
    const landing = /^(?:landed|put)/i.test(m[0]);
    const turn = landing && refs.find(r => r.move?.fenAfter && r.end === m.index - 1)?.move || h;
    const after = positions.board(turn.fenAfter);
    const king = after.findPiece({ color: color(m[3]), type: 'k' })[0];
    const square = landing && turn.uci?.slice(2, 4);
    check(m, king && after.findPiece({ color: color(m[1]), type: types[m[2].toLowerCase()] })
      .some(s => (!landing || s === square) && distance(s, king) === 1), 'adjacent to king on ' + king, false, turn);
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

  for (const m of text.matchAll(/\bthe (rook|knight|bishop|queen|pawn) on ([a-h][1-8]) guards (my|your) (queen|rook|knight|bishop|pawn)\b/gi)) {
    const side = color(m[3]);
    check(m, board().findPiece({ color: side, type: types[m[4].toLowerCase()] })
      .some(s => attacks(m[1], side, s, m[2])), 'support from ' + m[2], true);
  }
  for (const m of text.matchAll(/\b(I|you) just played ([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?)(?!\w)/gi)) {
    check(m, h.color === color(m[1]) && h.san === m[2].replace(/[+#]$/, '') &&
      (!/[+#]$/.test(m[2]) || h.label?.endsWith(m[2].at(-1))), 'last recorded move ' + h.label);
  }
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) (pawn|rook|bishop|knight|queen)(?:'s| is) (?:dangling|hanging|loose) now\b/gi)) {
    const side = color(m[1]);
    check(m, has(m[2], m[3], side) && board().isAttacked(m[2], other(side)) &&
      !board().isAttacked(m[2], side), 'attacked and undefended on ' + m[2]);
  }
  if (!h.fenBefore || !h.uci) return;
  const from = h.uci.slice(0, 2), to = h.uci.slice(2, 4);
  const before = () => positions.board(h.fenBefore);
  for (const m of text.matchAll(/\b(my|your) (?:([a-h][1-8]) (pawn|rook|queen|bishop|knight)|(pawn|rook|queen|bishop|knight) on ([a-h][1-8])) (?:just |has just )?lost (?:its (?:last|only)|every|all(?: its)?) (?:friends?|babysitters?|defenders?|guards?|protection|support)\b/gi)) {
    const side = color(m[1]), square = m[2] || m[5], name = m[3] || m[4];
    const start = square === to && side === h.color ? from : square;
    const prior = before().attackers(start, side), now = board().attackers(square, side);
    check(m, is(before().get(start), name, side) && has(square, name, side) &&
      prior.length > 0 && !now.length, 'defenders ' + prior.join(', ') + ' before, none after ' + h.label);
  }
  for (const m of text.matchAll(/\b(?:last (?:real )?pawn (?:out of |in )|last (?:real )?neighbou?r of )(my|your) king|\b(?:my|your) king's last (?:real )?neighbou?r\b/gi)) {
    const side = color(m[1] || m[0]), king = before().findPiece({ color: side, type: 'k' })[0];
    const neighbours = before().findPiece({ color: side, type: 'p' }).filter(s => king && distance(king, s) === 1);
    check(m, h.color !== side && neighbours.length === 1 && neighbours[0] === to, 'last adjacent pawn taken on ' + to);
  }
  for (const m of text.matchAll(/\b(my|your) king (?:walks|moves|steps) (?:straight |closer )?toward(?:s)? (my|your) ([a-h])-pawn\b/gi)) {
    const targets = board().findPiece({ color: color(m[2]), type: 'p' }).filter(s => s[0] === m[3]);
    check(m, has(to, 'king', color(m[1])) && targets.length === 1 &&
      distance(to, targets[0]) < distance(from, targets[0]), 'king distance to ' + targets[0]);
  }
  for (const m of text.matchAll(/\b(?:the |my |your )?(bishop|rook|knight|queen) gets nothing (?:for|from) (?:staring down|eyeing|attacking) (?:that|the|my|your) (bishop|rook|knight|queen)\b/gi)) {
    const captures = positions.legal(h.fenAfter, types[m[1].toLowerCase()]).filter(x => x.captured === types[m[2].toLowerCase()]);
    // Even a forced immediate recapture cannot erase an exchange win.
    const value = { n: 3, b: 3, r: 5, q: 9 };
    check(m, captures.length && captures.every(x => value[x.captured] <= value[x.piece] &&
      positions.legal(x.after).some(reply => reply.captured && reply.to === x.to)), 'immediate exchange on the target square');
  }
  for (const m of text.matchAll(/\b(?:she|he|it|the \w+) [^.;!?]{0,70}?\bkeeps? an eye on (?:that |the |my |your )?([a-h][1-8]) (pawn|rook|knight|queen|bishop)\b/gi)) {
    check(m, board().get(m[1])?.type === types[m[2].toLowerCase()] && board().attackers(m[1], h.color).includes(to), 'attack from ' + to);
  }
  for (const m of text.matchAll(/\b(?:parked|put|placed) (?:a|my|your) (knight|queen|bishop|rook|pawn) (?:right )?where (my|your) ([a-h][1-8]) pawn (?:lives|sits|stands)\b/gi)) {
    check(m, has(to, m[1], h.color) && to === m[3] && is(before().get(to), 'pawn', color(m[2])), 'occupied destination ' + to);
  }
  for (const m of text.matchAll(/\b(?:I|you) (?:just )?(?:took|captured) (my|your) (queen|rook|knight|pawn|bishop) on ([a-h][1-8])\b/gi)) {
    // A dated reply already tested this exact noun, square and polarity.
    if (checks.some(c => c.captureSpan?.[0] === m.index && c.captureSpan[1] >= m.index + m[0].length)) continue;
    if (to !== m[3] && !/\bjust\b/i.test(m[0])) continue;
    check(m, to === m[3] && h.color === color(m[0]) && color(m[1]) !== h.color &&
      is(before().get(to), m[2], color(m[1])), 'victim before ' + h.label);
  }
}
