// Check the subject of a spatial claim, independently of the move
// introducing it. A line of sight is different from a legal recapture.
import { Chess } from 'chess.js';
import { other, NAMES, nullMoveFen } from './chess/board.js';
import { actorColor, assertionScope } from './verify-history.js';
import { moverType, motion, piecePath } from './verify-motion.js';
import { OW, NW, numOf } from './numwords.js';

const unit = name => Object.keys(NAMES).find(k => NAMES[k] === name.toLowerCase());
const near = (a, b) => a && b && a !== b && Math.abs(a[1] - b[1]) <= 1 &&
  Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) <= 1;
const count = new RegExp(String.raw`\b([a-h][1-8]) has (no|a|${NW}) (?:body)?guards?\b`, 'ig');
const owner = "(my|your|white['’]s|black['’]s)";
const pieceName = '(pawn|knight|bishop|rook|queen|king)';
const cell = '([a-h][1-8])';
const hit = '(?:swings at|attacks|hits)';
const attack = new RegExp(String.raw`\b(?:${owner} )?([KQRBN][a-h][1-8]) ` +
  String.raw`((?:guards|covers|defends) [a-h][1-8] and )?(?:also )?${hit} (?:(either|both) )?(?=${owner} )`, 'gi');
const victim = new RegExp(String.raw`^(?:${owner} |the )?(?:(undefended|unprotected|unguarded) )?(?:${cell} ${pieceName}s?|${pieceName}(s?) (?:on|at) ${cell})\b`, 'i');
// Keep repeated predicates with their subject. A new subject can
// start its own check, but a connector alone cannot end a target list.
const join = new RegExp(String.raw`^(?:,? (and|or|as well as|but(?= not )) |, )(not )?(?:it (?=(?:also )?${hit} ))?(?:(?:also|even|indeed) )?(?:${hit} )?`, 'i');
const subject = String.raw`(only )?${owner} ${pieceName}(?: on ${cell})? (alone )?(?:also )?`;
const relation = new RegExp(String.raw`^${subject}(${hit}|guards|defends|protects|covers|is (?:guarding|defending|protecting|attacking)) `, 'i');
const newSubject = new RegExp(String.raw`^(?:${subject}|[a-h][1-8] (?:still |now )?)(?:can(?:not)?|could|should|will|would|must|might|may|is|was|has|does|needs|gets|wants|\w+n['’]t)\b`, 'i');

const sharedForm = new RegExp(String.raw`^(so does )?${owner} (?:([KQRBN])${cell}|${pieceName} on ${cell})( does too)?\b`, 'i');
function sharedAttack(text) {
  const m = sharedForm.exec(text);
  if (m && !!m[1] !== !!m[7]) return m;
}
export const pressure = new RegExp(String.raw`\b([a-h][1-8]) (?:still )?has (no|${NW}) attackers?(?=,? (?:and|but|with) (only )?$)`, 'i');
export const guard = /\b(my|your|the) (?:([a-h][1-8]) )?(rook|bishop|knight|queen|king|pawn)(?: and (?:([a-h][1-8]) )?(rook|bishop|knight|queen|king|pawn))? (?:still )?(?:(?:standing|stands?|on) guard(?: behind it)?|as its bodyguard|guarding (?:it|the pawn|[a-h][1-8]))\b/gi;
const attackCount = new RegExp(String.raw`^(?:now )?(?:${owner} |the )?(?:${cell}(?: ${pieceName})?|${pieceName} on ${cell}) (?:still )?(?:has (no|${NW}) attackers?|is attacked (once|twice))\b`, 'i');

// Consume the object list before applying polarity. Every object must
// resolve even if a single witness would decide a logical disjunction.
function attackTargets(text, start, quantifier) {
  const targets = [];
  let end = start, connective, side, shared, pending = false, negated = false;
  while (end < text.length) {
    const tail = text.slice(end);
    const m = victim.exec(tail);
    const short = !m && shared && /^[a-h][1-8]\b/.exec(tail);
    if (!m && !short) return;
    if (m) {
      side = m[1] || (/^the /i.test(tail) ? 'the' : side);
      shared = m[6] ? m[5] : null;
    }
    targets.push({ side, negated, square: m ? m[3] || m[7] : short[0], kind: m ? m[4] || m[5] : shared, loose: m?.[2] });
    end += (m || short)[0].length;
    const rest = text.slice(end), separator = join.exec(rest);
    if (/^,? (?:and|or|as well as)(?: also)?\s*[.!?]?$/i.test(rest)) return;
    if (!separator) break;
    const next = rest.slice(separator[0].length);
    if (separator[1]?.toLowerCase() === 'and' && !separator[2] &&
        (relation.test(next) || newSubject.test(next) || sharedAttack(next) || attackCount.test(next) || /^(?:(?:my|your) )?[KQRBN][a-h][1-8] /i.test(next))) break;
    if (!victim.test(next) && !(shared && /^[a-h][1-8]\b/.test(next))) {
      // A separate clause has its own verifier. An unfinished list or
      // competing subject under "or" cannot be proved by the first hit.
      if (separator[1] && /^(?:\w+ ){1,3}(?:my|your|the|white['’]s|black['’]s) (?:[a-h][1-8] |\w+ (?:on|at) [a-h][1-8])/i.test(next)) return;
      if (separator[2] || /^(?:or|as well as)$/i.test(separator[1]) || /\b(?:also|hits|attacks|swings at)\b/i.test(separator[0]) ||
          /^(?:[a-h][1-8]\b|(?:it )?\w+s (?:my|your) )/i.test(next) || /^(?:my|your|white['’]s|black['’]s) (?![KQRBN][a-h][1-8]\b)/i.test(next)) return;
      if (separator[1] && /^(?:pawn|bishop|rook|knight|queen|king)\b/i.test(next)) return;
      break;
    }
    negated = !!separator[2];
    const op = separator[1] && (/^or$/i.test(separator[1]) ? 'or' : 'and');
    if (connective && connective !== op) return;
    connective = op;
    pending = !op;
    end += separator[0].length;
  }
  if (pending || (quantifier && connective !== (/either/i.test(quantifier) ? 'or' : 'and'))) return;
  return { targets, connective, end };
}

const rank = new RegExp(String.raw`\balong the (${OW}) rank\b`, 'ig');

function victimMatches(board, { side, square, kind, loose }, color, voss) {
  const target = board.get(square);
  return target?.type === unit(kind) && target.color === color && (side === 'the' || color === actorColor(side, voss)) &&
    (!loose || !board.isAttacked(square, color));
}

// In an undated review the attacker's arrival need not be the
// position being described. A unique recorded capture from that
// square to the named target identifies the pre-capture board.
// Explicit dates and linked fields supply their own board instead.
export function attackPosition(text, history) {
  if (!/\b(?:hits|attacks|swings at)\b/i.test(text)) return;
  const first = text.matchAll(attack).next().value;
  if (!first || first.index || !first[1]) return;
  const list = attackTargets(text, first[0].length, first[4]);
  if (list?.targets.length !== 1 || !/^,? and /i.test(text.slice(list.end))) return;
  const path = first[2].slice(1) + list.targets[0].square;
  const hits = history.filter(h => h.uci === path && h.san?.startsWith(first[2][0]) && h.san.includes('x'));
  if (hits.length !== 1) return;
  const prior = history[hits[0].ply - 2];
  if (prior?.fenAfter && prior.fenAfter === hits[0].fenBefore && prior.ply === hits[0].ply - 1) return prior;
}

// Resolve "it" only against a unique object, and a new named victim
// against the new subject. Neither inherits the first predicate's proof.
function followingRelation(text, list, board, voss, check, origin, positions) {
  const sep = /^,? and (?:also )?/i.exec(text.slice(list.end));
  if (!sep) return;
  const index = list.end + sep[0].length;
  const tail = text.slice(index);
  const shared = sharedAttack(tail);
  if (shared) {
    const [,, who, kind, cell, name, at] = shared;
    const from = cell || at, source = board.get(from);
    const ok = from !== origin && source?.color === actorColor(who, voss) &&
      source.type === (kind?.toLowerCase() || unit(name)) && list.targets.every(t =>
        !t.negated && board.get(t.square).color !== source.color && board.attackers(t.square, source.color).includes(from));
    check({ index, 0: shared[0], separate: true }, ok, 'attack from ' + from);
    return;
  }
  const total = attackCount.exec(tail);
  if (total) {
    // The coordinated pressure check already verifies a bare square
    // count together with its guard. Give it a single receipt.
    const defense = tail.matchAll(guard).next().value;
    if (defense && /guarding it$/i.test(defense[0]) &&
        pressure.exec(tail.slice(0, defense.index))?.index === 0) return;
    const [, who, cell, kind, name, at, amount, frequency] = total;
    const sq = cell || at, target = board.get(sq);
    const expected = frequency ? (/twice/i.test(frequency) ? 2 : 1) : /^no$/i.test(amount) ? 0 : numOf(amount);
    const sources = target && board.attackers(sq, other(target.color));
    const ok = !!target &&
      (!who || actorColor(who, voss) === target.color) && (!(kind || name) || target.type === unit(kind || name)) &&
      sources.length === expected;
    check({ index, 0: total[0], separate: true }, ok, 'attackers from ' + sources?.join(', '));
    return;
  }
  const m = relation.exec(text.slice(index));
  if (!m) return;
  const [, only, who, piece, at, alone, verb] = m;
  const color = actorColor(who, voss);
  const defending = /guard|defend|protect|cover/i.test(verb);
  const start = index + m[0].length;
  const pronoun = /^it(?: from ([a-h][1-8]))?\b/i.exec(text.slice(start));
  const square = /^([a-h][1-8])\b(?! (?:pawn|bishop|rook|knight|king|queen))/i.exec(text.slice(start));
  const targets = pronoun || square ? null : attackTargets(text, start);
  const targetEnd = pronoun || square ? start + (pronoun || square)[0].length : targets?.end ?? text.length;
  const location = /^ from ([a-h][1-8])\b/i.exec(text.slice(targetEnd));
  const end = targetEnd + (location?.[0].length || 0);
  const from = at || pronoun?.[1] || location?.[1];
  const reply = /^,? (?:and|but) (can(not| not|['’]t)? (?:legally )?(?:recapture|take back)(?: there| on ([a-h][1-8])| (my|your|the) (bishop|knight|pawn|queen|rook|king))?)\b/i.exec(text.slice(end));
  const origins = board.findPiece({ type: unit(piece), color }).filter(s => !from || from === s);
  const objects = square ? [{ square: square[1] }] : pronoun && list.targets.length === 1 ? list.targets : targets?.targets;
  const open = !reply && (pronoun || square) && /^,? (?:and|or|as well as)\b/i.test(text.slice(end));
  const resolved = !open && objects && origins.length && (!location || location[1] === from) && (!pronoun?.[1] || pronoun[1] === from) &&
    (square || objects.every(t => victimMatches(board, t, defending ? color : other(color), voss)));
  const holds = t => {
    const sources = board.attackers(t.square, color);
    return (!(only || alone) || sources.length === 1) && sources.some(s => origins.includes(s)) !== !!t.negated;
  };
  const ok = resolved && (targets?.connective === 'or' ? objects.some(holds) : objects.every(holds));
  check({ index, 0: text.slice(index, end), separate: true }, ok, (defending ? 'defence' : 'attack') + ' by ' + piece);
  if (!ok || !reply) return;
  // A guard is geometric. Replay the attack before testing the named
  // defender's legal replies, even for a denial of recapture.
  const [, action, negative, dest, whose, kind] = reply;
  const squareHit = objects[0].square;
  const defenders = board.attackers(squareHit, color).filter(s => origins.includes(s));
  const capture = defending && objects.length === 1 && defenders.length === 1 && board.get(squareHit)?.color === color &&
    (!dest || dest === squareHit) && (!whose || whose === 'the' || actorColor(whose, voss) === other(color)) &&
    (!kind || unit(kind) === board.get(origin).type) &&
    positions.legal(board.fen()).find(m => m.from === origin && m.to === squareHit && m.captured);
  const take = capture && positions.legal(capture.after).find(m => m.from === defenders[0] && m.to === squareHit && m.captured);
  check({ index: end + reply[0].length - action.length, 0: action, separate: true },
    !!capture && !!take !== !!negative && /^[.!?]?$/.test(text.slice(end + reply[0].length)),
    capture ? capture.san + ' → ' + (take?.san || 'no legal recapture from ' + defenders[0]) : 'unresolved capture');
}

function defenders(board, square, color, positions) {
  // For an occupied square try the actual captures. Each recapture
  // must be legal even if a geometrically defending unit is pinned.
  const target = board.get(square);
  if (target?.type === 'k') return;
  if (target?.color === color && board.turn() !== color) {
    const hits = positions.legal(board.fen()).filter(m => m.to === square && m.captured);
    if (hits.length) return hits.map(hit => new Set(positions.legal(hit.after)
      .filter(m => m.to === square && m.captured).map(m => m.from)).size);
  }
  // On empty squares measure control without granting a pinned piece
  // a move off the pin line. Don't mutate a shared evidence board.
  const from = board.attackers(square, color);
  return [from.filter(s => {
    const test = new Chess(board.fen());
    const piece = test.remove(s);
    test.remove(square);
    test.put(piece, square);
    return !test.isAttacked(test.findPiece({ type: 'k', color })[0], other(color));
  }).length];
}

export function geometry(text, { turn, history, positions, voss }, check) {
  if (!turn?.fenAfter || !turn.uci || !voss || /\b(?:last game|previous game)\b/i.test(text)) return;
  // A proposal needs its own position. Don't project that clause onto
  // the current board or suppress checks on preceding present facts.
  text = text.split(/\b(?:if|would|could)\b/i, 1)[0];
  const color = turn.color, sq = turn.uci.slice(2, 4), piece = moverType(turn);
  const board = () => positions.board(turn.fenAfter);
  const king = side => board().findPiece({ color: side, type: 'k' })[0];
  const hits = target => board().attackers(target, color).includes(sq);
  for (const m of text.matchAll(count)) {
    const n = numOf(m[2]) ?? 0;
    const side = board().get(m[1])?.color ?? color;
    const guards = defenders(board(), m[1], side, positions);
    check(m, guards?.every(k => /^a$/i.test(m[2]) ? k >= 1 : k === n), 'legal defenders of ' + m[1]);
  }
  for (const m of text.matchAll(/\b(?:nobody|no one)(?:'s| is) (?:guarding|defending|covering) ([a-h][1-8])/ig)) {
    check(m, defenders(board(), m[1], color, positions)?.every(k => !k), 'no legal defender');
  }
  // Bare notation in a static relation can identify the occupant,
  // including a discovered attack by a piece that didn't move.
  const attacks = (token, target, side) => {
    const origin = token.slice(1), source = board().get(origin);
    return source?.type === token[0].toLowerCase() && source.color === side &&
      board().attackers(target, side).includes(origin);
  };
  for (const m of text.matchAll(/\b([KQRBN][a-h][1-8]) (?:guards|defends|covers) ([a-h][1-8])/g)) {
    check(m, attacks(m[1], m[2], color), 'control from ' + m[1].slice(1),
      m[1] === turn.san && /^ and \w+s /.test(text.slice(m.index + m[0].length)) ? m[1] : null);
  }
  // A coordinated second attack must hold even when the first
  // assertion was removed. Use the named attacker for both predicates.
  for (const m of text.matchAll(attack)) {
    const [, who, attacker, guard, quantifier] = m;
    const list = attackTargets(text, m.index + m[0].length, quantifier);
    const end = list?.end ?? text.length;
    const { claim, denied, uncertain } = assertionScope(text, { index: m.index, 0: text.slice(m.index, end) }, turn);
    const origin = attacker.slice(1), source = board().get(origin);
    const resolved = list && source?.type === attacker[0].toLowerCase() &&
      (!who || actorColor(who, voss) === source.color) && list.targets.every(t => victimMatches(board(), t, other(source.color), voss));
    const hitsTarget = ({ square, negated }) => board().attackers(square, source.color).includes(origin) !== negated;
    const occurred = resolved && (list.connective === 'or' ? list.targets.some(hitsTarget) : list.targets.every(hitsTarget));
    // A denial spanning two subjects cannot be established from
    // either predicate by itself. Keep independent contrasts separate.
    const compound = guard || /^,? and /i.test(text.slice(end));
    const ok = resolved && !uncertain && !(compound && denied) && occurred !== denied;
    check(claim, ok, (denied ? 'denied attack from ' : 'attack from ') + origin);
    if (ok && !denied) followingRelation(text, list, board(), voss, check, origin, positions);
  }
  for (const m of text.matchAll(/\b(?:covering|guarding|point(?:ed|ing) at|aiming at) (?:(my|your) )?([a-h][1-8])(?: (pawn|knight|bishop|rook|queen|king))?/ig)) {
    if (!/^(?:pawn|knight|bishop|rook|queen|king) /i.test(text) || !new RegExp('^' + NAMES[piece] + ' (?:back )?(?:on|to) ' + sq + '\\b', 'i').test(text)) continue;
    const target = board().get(m[2]);
    check(m, hits(m[2]) && (!m[1] || target?.color === actorColor(m[1], voss)) &&
      (!m[3] || target?.type === unit(m[3])), 'line from ' + sq);
  }
  for (const m of text.matchAll(/\b([a-h][1-8])(?:'s| is) (?:stuck |busy )?(?:guarding|defending)(?=[.!?]|$)/ig)) {
    const side = board().get(m[1])?.color;
    check(m, side && board().board().flat().some(p => p?.color === side &&
      board().attackers(p.square, side).includes(m[1])), 'defends a friendly piece');
  }
  for (const m of text.matchAll(/\bout of (?:reach|range)[^,.;!?]{0,32}\b(my|your) (knight|bishop|rook|queen|pawn)(?: and (knight|bishop|rook|queen|pawn))?/ig)) {
    const side = actorColor(m[1], voss);
    const types = [unit(m[2]), ...(m[3] ? [unit(m[3])] : [])];
    check(m, side === board().turn() && types.every(type => board().findPiece({ color: side, type }).length &&
      !positions.legal(turn.fenAfter, type).some(move => move.to === sq ||
        positions.board(move.after).attackers(sq, side).includes(move.to))), 'no direct capture or one-move attack');
  }
  for (const m of text.matchAll(/\b([a-h])-file (?:now )?(?:runs|leads|points) (?:straight |directly )?(?:to|at) (my|your) king/ig)) {
    const target = king(actorColor(m[2], voss));
    check(m, sq[0] === m[1] && target?.[0] === m[1] && /[rq]/.test(piece) && hits(target), 'clear file to king');
  }
  for (const m of text.matchAll(rank)) {
    if (piece === 'r' && /\brook\b/i.test(text)) check(m, +sq[1] === numOf(m[1]), 'rook rank');
  }
  for (const m of text.matchAll(/\b(rook|knight|bishop|queen|king) (?:comes? |goes? )?home\b/ig)) {
    if (unit(m[1]) !== piece) continue;
    const path = piecePath(history.slice(0, history.indexOf(turn) + 1), sq, color);
    check(m, path.some(p => motion(p.h, piece)?.from === sq), 'return to a previous square', m[1] + (/^ to /.test(text.slice(m.index + m[0].length)) ? '' : ' to ' + sq));
  }
  for (const m of text.matchAll(/\brook lift\b/ig)) {
    if (piece === 'r') check(m, sq[1] !== turn.uci[1], 'rook changes rank', 'rook move');
  }
  for (const m of text.matchAll(/\b(?:right )?next (?:to (my|your) king(?: and (my|your) ([a-h][1-8]) rook)?|door)\b/ig)) {
    const lead = text.slice(0, m.index);
    // A king beside a file need not be adjacent to a rook on that
    // file. Resolve the reference to the file before testing pieces.
    const byFile = /\b(?:only |the )open file\b[^;]*?\b(my|your) king\b[^;]*$/i.exec(lead);
    if (byFile && /^ to it\b/i.test(text.slice(m.index + m[0].length))) {
      const files = new Set(board().board().flat().filter(p => p?.type === 'p').map(p => p.square[0]));
      const open = [...'abcdefgh'].filter(f => !files.has(f));
      const target = king(actorColor(byFile[1], voss));
      check(m, open.length === 1 && Math.abs(open[0].charCodeAt(0) - target.charCodeAt(0)) === 1,
        'king on the neighboring file');
      continue;
    }
    // Explicit landings belong to positionFacts, which can follow
    // the move after the mistake linked by a review.
    if (/\b(?:landed|put) (?:my|your) (?:queen|rook) (?:right )?$/i.test(lead)) continue;
    const q = /\b(my|your) queen\b[^,;]*?(?:on ([a-h][1-8]))?\s*,?\s*$/i.exec(lead);
    const mine = /\bmine (?:is |was )?\w+ on ([a-h][1-8]),? $/i.exec(lead);
    if (!q && !mine && !(piece === 'r' && /\brook/i.test(lead))) continue;
    const queens = board().findPiece({ color: q ? actorColor(q[1], voss) : voss, type: 'q' });
    const from = q || mine ? (mine?.[1] || q?.[2] || (queens.length === 1 && queens[0])) : sq;
    const adjacent = (!q && !mine || queens.includes(from)) && near(from, king(actorColor(m[1] || 'your', voss)));
    const rook = m[3] && board().get(m[3]);
    check(m, adjacent && (!m[3] || (rook?.type === 'r' && rook.color === actorColor(m[2], voss) &&
      near(from, m[3]))), 'adjacent squares', adjacent && m[3] ? 'next to ' + m[1] + ' king' : null);
  }
  for (const m of text.matchAll(/\b(?:all|both) (?:aimed|pointed|trained) at (?:\w+ ){0,3}king on ([a-h][1-8])/ig)) {
    const names = [...text.slice(0, m.index).matchAll(/\b(?:(two|three|four) )?(queen|rook|bishop|knight|pawn)s?\b/ig)];
    const kingSquare = m[1];
    const attackers = board().attackers(kingSquare, color);
    const ok = names.length && king(other(color)) === kingSquare && names.every(n =>
      attackers.filter(s => board().get(s).type === unit(n[2])).length >= (numOf(n[1]) || 1));
    check(m, ok, 'attacks on the king');
  }
  for (const m of text.matchAll(/\b([a-h][1-8])[- ]pawn (?:standing |sitting )?(?:right |directly )behind it\b/ig)) {
    const pawn = board().get(m[1]);
    if (!new RegExp('\\b' + NAMES[piece] + ' on ' + sq + '\\b', 'i').test(text.slice(0, m.index))) continue;
    const owns = pawn?.type === 'p' && pawn.color === color;
    check(m, owns && sq[0] === m[1][0] && +sq[1] - m[1][1] === (color === 'w' ? 1 : -1),
      'same file support', owns && board().attackers(sq, color).includes(m[1]) ? m[1] + '-pawn backing it up' : null);
  }
  for (const m of text.matchAll(/\b(?:right |directly )?behind (my|your) bishop's line/ig)) {
    const target = /\b([a-h][1-8]),? $/i.exec(text.slice(0, m.index))?.[1];
    if (!target) continue;
    const color = actorColor(m[1], voss);
    check(m, board().attackers(target, color).some(s => board().get(s).type === 'b'), 'on bishop diagonal');
  }
  for (const m of text.matchAll(/\b(?:my |your |a )?king (?:with|has) no (?:pawn )?(?:cover|shelter)\b/ig)) {
    const side = /^my /i.test(m[0]) ? voss : other(voss);
    check(m, !board().findPiece({ color: side, type: 'p' }).some(s => near(s, king(side))), 'no adjacent pawn');
  }
  for (const m of text.matchAll(/\b(my|your) pieces (?:were|are|remain) (?:still )?undeveloped\b/ig)) {
    const side = actorColor(m[1], voss);
    const start = side === 'w' ? '1' : '8';
    check(m, ['b','n'].every(type => board().findPiece({ color: side, type }).every(s => s[1] === start)), 'minor pieces on home rank');
  }
}

// Apply the same predicates to the raw draft and to retained words.
// A failed dependent clause can leave an independent sentence.
export function narrowGeometry(text, ctx, linked = false) {
  let result;
  geometry(text, ctx, (m, ok, via, substitute) => {
    if (ok || result != null) return;
    const lead = text.slice(0, m.index);
    if (linked && !m.separate && !/\bjust (?:moved|played)\b/i.test(lead)) return;
    if (m.separate && /,? (?:and|but) (?:also )?$/i.test(lead)) {
      result = lead.replace(/,? (?:and|but) (?:also )?$/i, '.');
      return;
    }
    if (substitute) {
      const tail = text.slice(m.index + m[0].length);
      result = lead + substitute + (substitute === m[1] ? tail.replace(/^ and /, ' ') : tail);
      return;
    }
    // Keep a separately legal pawn plan after a failed coverage
    // claim. This is availability, not proof that the plan was played.
    const plan = /^, and ([a-h][1-8]) (?:is (?:coming|loading)|comes next)[.!]?$/i.exec(text.slice(m.index + m[0].length));
    if (plan && /^(?:covering|guarding)/i.test(m[0]) && /, $/.test(lead) && ctx.voss === ctx.turn.color) {
      const next = nullMoveFen(ctx.turn.fenAfter);
      if (next && ctx.positions.legal(next, 'p').some(r => r.san === plan[1])) {
        result = lead.slice(0, -2) + text.slice(m.index + m[0].length);
        return;
      }
    }
    const join = /^(?:all|both) /i.test(m[0]) ? /, (?:and|but) /i.exec(lead) :
      [...lead.matchAll(/, (?:and |but |so )?| or /ig)].at(-1);
    const prefix = join ? lead.slice(0, join.index) : lead.trim();
    if (/^king (with|has) no /i.test(m[0].replace(/^a /i, '')) && / and $/.test(lead)) {
      result = lead.trimEnd().slice(0, -4) + '.';
      return;
    }
    if (!join && !/ on [a-h][1-8] $/i.test(lead)) return;
    if ((prefix.length < 5 && !/^[KQRBN]x?[a-h][1-8][+#]?$/.test(prefix)) || /\b(?:if|unless|because|although|since)\b|\b(?:is|are|sitting|standing|parked|has|and|but|so|or|the|my|your)$/i.test(prefix)) return;
    result = prefix + '.';
  });
  return result ?? text;
}
