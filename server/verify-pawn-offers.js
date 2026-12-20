import { Chess } from 'chess.js';
import { PAWN_DROP_LOSS, TAG_INFO } from './chess/analysis.js';
import { idx, parseFen, see } from './chess/board.js';
import { COUNT_CAP, NW, OW, numOf } from './numwords.js';

// The event and its window belong to this ordinal, not to every habit
// mentioned in the sentence. Leave unrelated piece ordinals alone.
export const pawnOrdinal = new RegExp(String.raw`\b((?:(?:the|my|your) )?(${OW}) pawn) (?:that )?(you|I)(?:'ve| have| had)? (handed|given|gifted|offered|took|taken|captured|won)(?: (me|you))? (?:across|over|in) (?:(?:our |the |these )?(?:last )?(${NW}) games?|this game)\b`, 'i');

function offered(m, target, reply) {
  const board = new Chess(m.after);
  const take = board.moves({ verbose: true }).find(x => x.san === reply && x.to === target && x.captured === 'p');
  // Verify the actual proposed reply. A different attacker may win on
  // the same square while the named one loses to a recapture.
  return take && see(parseFen(take.after).board, idx(target), m.color, { pins: true }) <= 0;
}

// Resolve the assertion before consulting the board. A rejected alternative
// can neither supply a missing argument nor override a complete assertion.
const attackers = { king: 'k', rook: 'r', bishop: 'b', queen: 'q', knight: 'n', pawn: 'p' };
const capture = /\b(?:take|takes|taken|capture|captures|captured|next to|beside|adjacent to)\b/;
// Keep locative modifiers inside the source phrase. Stop at its preposition
// so an intervening capture verb cannot turn the target into an origin.
const locationModifiers = /(?: (?:still|now|already|just|right|over|[a-z]+ly))*/.source;
// Keep the entire complement, including references we cannot resolve.
// The same grammar applies to a source on a piece or after a capture.
const unresolved = Symbol('unresolved capture reference');
const location = /(?:the )?(?:(?:square )?[a-h][1-8](?: square)?|[a-h][- ]file|file [a-h]|rank (?:[1-8]|one|two|three|four|five|six|seven|eight)|(?:[a-z0-9]+[- ]){0,2}(?:square|file|rank)|there)\b/.source;
const sourcePrep = /(?:at|on|from)/.source;
const subjectLocation = new RegExp('\\b(' + sourcePrep + ') (' + location + ')', 'g');
const captureLocation = new RegExp('\\bfrom (' + location + ')', 'g');
function origin(description) {
  if (!description) return undefined;
  const name = description.replace(/^the /, '');
  const square = /^(?:square )?([a-h][1-8])(?: square)?$/.exec(name);
  if (square) return square[1];
  if (/^[a-h][- ]file$/.test(name)) return name[0];
  if (/^file [a-h]$/.test(name)) return name.at(-1);
  if (!/^(?:rank [a-z1-8]+|[a-z0-9]+[- ]rank)$/.test(name)) return unresolved;
  const rank = numOf(name.replace(/^rank |[- ]rank$/g, ''));
  return rank >= 1 && rank <= 8 ? String(rank) : unresolved;
}

// "The g-file rook on g3" describes one source. Intersect the
// constraints before looking for a move or passing the subject on.
function combineOrigins(a, b) {
  if (a === unresolved || b === unresolved) return unresolved;
  if (!a || !b || a === b) return a || b;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  if (/^[a-h]$/.test(a) && /^[1-8]$/.test(b)) return a + b;
  if (/^[1-8]$/.test(a) && /^[a-h]$/.test(b)) return b + a;
  return unresolved;
}

// A file or rank constrains the same move as the named capturer and pawn.
function matchesOrigin(square, from) {
  return !from || square.includes(from);
}

const pieceName = new RegExp(
  /\b(?:my|the) (?:([a-h][- ]file|[a-z0-9]+[- ]rank|[a-h][1-8]) )?(king|rook|bishop|queen|knight|pawn)\b/.source +
  '(?:' + locationModifiers + '(?: (?:sitting|standing|waiting)' + locationModifiers + ')?' +
  '(?: there)? ' + sourcePrep + ' (' + location + '))?', 'g');
// Parse the same object whether it is asserted, excluded or supplied
// after "but". An unlabelled square needs a governing capture verb.
const pawnObject = /(?:(?:(?:your |the |that |this )?pawn|(?:(?:the|that|this) )?one) on |(?:your |the |on )?)([a-h][1-8])(?:[- ]pawn)?\b/;
const captureVerb = /\b(?:take|takes|capture|captures) $/;
const pawnName = new RegExp('\\b' + pawnObject.source, 'g');
const alternativeObject = new RegExp('^' + pawnObject.source);
function pawnTargets(clause) {
  return [...clause.matchAll(pawnName)]
    .filter(m => /\b(?:pawn|one)\b/.test(m[0]) || captureVerb.test(clause.slice(0, m.index)))
    .map(m => m[1]);
}

// An exception narrows its own offer. Keep the argument even when it
// is parenthetical or follows a comma. Negated verbs stay in the clause.
const excludedArgument = new RegExp(
  String.raw`\b(?:(?:instead of|rather than) (?:(?:take|capture|taking|capturing) )?|not )` +
  '(?:' + pawnObject.source + '|(?:by |with )?' + pieceName.source + ')', 'g');
// A separate action with no capture argument cannot change the witness.
// Keep deictic alternatives ("that one") unresolved on their own offer.
const otherAction = /\b(?:instead of|rather than) (?!king\b|tak(?:e|ing)\b|captur(?:e|ing)\b)(?:[a-z]+ing|retreat|wait|castle|move|resign)(?: [a-z]+ly)*$/;
const parenthetical = new RegExp(', (' + excludedArgument.source + '),', 'g');
const sharedVerb = /^(?:it )?(?:(?:can|could|may|will|would|still|also|even|now|only|[a-z]+ly|cannot|can't|not) )*$/;
const dismissed = /\b(?:not|never|cannot|forget|ignore|disregard|instead of|rather than|\w+n't)\b/;
const contrast = /^(?:but|yet|whereas|however|instead|i )/;
const boundary = /([,;:—]|\b(?:but|yet|and|whereas|while|however|instead(?! of))\b|\bi (?:said|meant|mean|say)\b)/;

// A contrast can specify an earlier generic object ("a pawn, not X
// but Y"). A pawn starting a new clause ("but Y is safe") is its
// subject, not a replacement. Never resolve a choice by board legality.
function replacementTarget(clause) {
  clause = clause.replace(/^(?:(?:only|just|[a-z]+ly) )+/, '');
  const object = alternativeObject.exec(clause);
  const reference = object ||
    /^(?:it|(?:(?:that|this|the) )?one|(?:the other|(?:a|an) (?:[a-z]+ly )?different) (?:one|pawn)|(?:another|that|this|the|a|your|my) pawn|either)\b/.exec(clause);
  if (!reference) return /\b[a-h][1-8]\b/.test(clause) ? unresolved : undefined;
  const rest = clause.slice(reference[0].length).trim();
  // Decide clause structure independently of what the board can prove.
  // "Left hanging" modifies the pawn. "Is left hanging" and even the
  // idiom "hangs on" have a finite verb with that pawn as its subject.
  const predicate = rest.replace(/^(?:(?:still|also|even|now|already|just|[a-z]+ly) )+/, '');
  if (/^(?:hangs|falls|sits|stands|lies|goes|survives|escapes|attacks|guards|defends)\b/.test(predicate)
    || /^(?:is|was|has|had|can|could|will|would|isn't|wasn't|can't|won't|remains|looks|seems|stays|keeps|needs|lacks) \S/.test(predicate)) return undefined;
  return !object || /\b(?:or|[a-h][1-8])\b/.test(rest) ? unresolved : object[1];
}

function offerReference(prefix) {
  let offer, subject, mentioned = false, reset = false;
  let pending = [];
  const parts = prefix.toLowerCase().replace(parenthetical, ' $1').split(boundary);
  for (let i = 0; i < parts.length; i += 2) {
    const separator = parts[i - 1];
    if (!/^(?:and|but|yet|,)$/.test(separator)) subject = undefined;
    const raw = parts[i].trim();
    if (!raw) continue;
    // An explanation after a capture cannot negate it or name a new
    // attacker. A fronted explanation ends at the clause boundary.
    let main = raw.split(/\b(?:because|since|given that)\b/)[0];
    // A reason or condition following a replacement may name another
    // piece or square. Keep those arguments out of the capture itself.
    if (separator === 'but' && offer?.excluded.length) {
      main = main.split(/ (?:unless|thanks to|regardless of|provided that)\b/)[0];
    }
    const exclusions = [];
    let excludedObject = false;
    const clause = main.trim().replace(otherAction, '').replace(excludedArgument, (_, square, before, name, from, index, source) => {
      if (square && captureVerb.test(source.slice(0, index))) excludedObject = true;
      const excludedFrom = combineOrigins(origin(before), origin(from));
      exclusions.push(excludedFrom === unresolved ? unresolved : square || { piece: attackers[name], from: excludedFrom });
      return '';
    }).trim().replace(/ +/g, ' ');
    if (/\b(?:instead of|rather than|not (?:it|that one|that pawn|this one|the one))\b/.test(clause)) {
      exclusions.push(unresolved);
    }
    const action = capture.exec(clause);
    const pieces = [...clause.matchAll(pieceName)].filter(m => !/^the pawn\b/.test(m[0]));
    // A focus adverb left after an exception is not a new predicate.
    if (!clause || (exclusions.length && !action && !pieces.length)) {
      // “Instead of e6, ...” qualifies the coming predicate, while
      // “..., but not e6” limits the one just asserted.
      if (offer) offer.excluded.push(...exclusions);
      else pending.push(...exclusions);
      continue;
    }
    if (contrast.test(separator)) reset = true;
    if (separator === 'but' && offer?.excluded.length && !action) {
      const target = replacementTarget(clause);
      // A qualification leaves a complete offer alone, but cannot
      // supply the missing object in "take not X but ...".
      if (target === undefined) {
        if (offer.needsTarget) return null;
        continue;
      }
      if (target === unresolved || pieces.length || (offer.target && offer.target !== target)) return null;
      offer.target = target;
      offer.needsTarget = false;
      offer.excluded.push(...exclusions);
      continue;
    }
    const targets = pawnTargets(clause);
    if (!targets.length && /\b(?:take|takes|capture|captures) (?:that|this|the) one\b/.test(clause)) return null;
    const predicate = action && clause.slice(0, action.index);
    const shared = action && !pieces.length && sharedVerb.test(predicate);
    // Even a denied predicate has a subject. Keep just that subject for
    // "but [it] can take ..." and never carry along its object or sign.
    const actor = pieces[0];
    let from = shared ? subject?.from : combineOrigins(origin(actor?.[1]), origin(actor?.[3]));
    // A partial subject match must not discard an unresolved or second
    // source. Even a denied capture can supply a shared subject.
    if (actor && action && actor.index < action.index) {
      if (/\bor\b/.test(predicate)) return null;
      const rest = predicate.slice(actor.index + actor[0].length);
      // A second location can refine the first ("on the g-file at g3").
      // A direction of attack describes the target, not a rook location.
      for (const match of rest.matchAll(subjectLocation)) {
        const before = rest.slice(0, match.index);
        if (match[1] === 'on' && /\b(?:sights|bearing down|closing in|zeroing in|pressure) $/.test(before)) continue;
        if (match[1] === 'at' && /\b(?:aimed|aiming|looking|pointing) $/.test(before)) continue;
        from = combineOrigins(from, origin(match[2]));
      }
      if (!from && /\b[a-h][1-8]\b/.test(rest)) return null;
    }
    if (action && (!actor || actor.index < action.index)) {
      // "Take the pawn on g2" names the target. "From g3" names the source.
      for (const match of clause.slice(action.index).matchAll(captureLocation)) {
        if (/\bor\b/.test(clause)) return null;
        from = combineOrigins(from, origin(match[1]));
      }
    }
    if (from === unresolved) return null;
    if (!shared) {
      subject = action && pieces.length === 1 && actor.index < action.index
        && !dismissed.test(clause.slice(0, actor.index)) ? { piece: attackers[actor[2]], from } : undefined;
    }
    if (!targets.length && !pieces.length && !action) continue;
    const excluded = pending.concat(exclusions);
    pending = [];
    const previous = mentioned;
    mentioned = true;
    if (dismissed.test(action ? predicate : clause)) {
      // A new denied capture isn't a witness. A trailing exclusion
      // (“not your g2 pawn”) leaves the asserted capture intact.
      if (action && reset) offer = null;
      continue;
    }
    // A standalone topic before a new assertion isn't its object. Keep
    // a bare square only if the speaker actually points to that pawn.
    if (!action && !/^(?:your |the )?(?:[a-h][1-8][- ]pawn|pawn on [a-h][1-8])$/.test(clause)) {
      if (pieces.length && parts[i + 1] === 'and' && clause === pieces[0][0]) return null;
      continue;
    }
    if (pieces.length > 1 || new Set(targets).size > 1 || /\bor\b/.test(clause)) return null;
    if (/\bmy (?:[a-h][1-8][- ]pawn|pawn on [a-h][1-8])\b/.test(clause)) return null;
    if (shared && !subject) return null;
    // A named object alone cannot repair an unresolved active subject.
    if (action && !actor && !shared && !/^(?:taken|captured)$/.test(action[0])
      && !/^i\b/.test(predicate)) return null;
    if (actor && (!action || (actor.index > action.index && !/\bby $/.test(clause.slice(0, actor.index))))) return null;
    const piece = shared ? subject.piece : actor && attackers[actor[2]], target = targets[0];
    // A pronoun with competing antecedents is not a fresh target.
    // Two coordinated offers cannot be resolved by trying both captures.
    if (previous && !target && !(excluded.length && /\b(?:another|the other) pawn\b/.test(clause))) return null;
    if (offer && !reset && (offer.piece !== piece || offer.from !== from || offer.target !== target)) return null;
    if (offer && !reset) offer.excluded.push(...excluded);
    else offer = { piece, from, target, excluded, needsTarget: excludedObject && !target };
    reset = false;
  }
  return offer || (mentioned || pending.length ? null : {});
}

function liveTargets(m, prefix, grade) {
  const offer = offerReference(prefix);
  if (!offer || offer.needsTarget || offer.excluded?.includes(unresolved)) return new Set();
  const { piece, from, target, excluded = [] } = offer;
  const board = new Chess(m.after);
  const targets = new Set();
  for (const x of board.moves({ verbose: true })) {
    if (x.captured !== 'p' || (piece && piece !== x.piece) || !matchesOrigin(x.from, from) || (target && x.to !== target)) continue;
    // Filter moves before collecting squares. Two attackers can take
    // the same pawn and only one of them may have been ruled out.
    if (excluded.some(e => e === x.to || (e.piece === x.piece && matchesOrigin(x.from, e.from)))) continue;
    // Without a named witness, don't promote a standing opportunity
    // on an unrelated turn to a fresh gift. Use the drop threshold
    // from analysis, or the pawn actually moved on this turn.
    if (!target && !piece && x.to !== m.to && !(grade.bestCpHuman - grade.playedCpHuman >= PAWN_DROP_LOSS)
      && !grade.tags?.some(t => t?.tag === 'dropped_pawn'
        && t.detail === grade.label + ' dropped the pawn on ' + x.to + ' to ' + x.san)) continue;
    board.move(x.san);
    if (!board.moves({ verbose: true }).some(y => y.to === x.to && y.captured)) targets.add(x.to);
    board.undo();
  }
  // An unnamed reaction counts once. A named attacker pointing to
  // multiple different pawns does not identify the pawn being counted.
  return (piece || excluded.length) && targets.size > 1 ? new Set() : targets;
}

// A past grade identifies a candidate event, never proof by itself.
// At the reaction ply the grade may still change. Use the board at that
// boundary, not the eventual reply or any later analysis.
function gifts(moves, grades, human, prefix, legacy) {
  if (!moves?.length || !Array.isArray(grades) || !['w', 'b'].includes(human)) return null;
  const byPly = new Map(grades.map(h => [h.ply, h]));
  if (byPly.size !== grades.length) return null;
  const seen = new Set();
  const origins = new Map();
  for (const [i, m] of moves.entries()) {
    const from = origins.get(m.from) || m.from;
    origins.delete(m.isEnPassant() ? m.to[0] + m.from[1] : m.to);
    origins.delete(m.from);
    if (m.piece === 'p' && !m.promotion) origins.set(m.to, from);
    if (m.color !== human) continue;
    if (prefix != null && i === moves.length - 1) {
      const targets = liveTargets(m, prefix, grades[i]);
      if (!targets.size || [...targets].some(s => seen.has(origins.get(s) || s))) return null;
      // One reaction, even when more than one free capture is legal.
      return seen.size + 1;
    }
    const h = byPly.get(i + 1);
    if (!h || h.tagsUnknown) return null;
    // Legacy omissions are safe only when the grading rule itself
    // excludes a dropped pawn, irrespective of the played reply.
    if (legacy && h.tags === undefined && Number.isFinite(h.cpLoss)
      && h.cpLoss >= 0 && h.cpLoss < PAWN_DROP_LOSS) continue;
    if (!Array.isArray(h.tags) || h.tags.some(t => !Object.hasOwn(TAG_INFO, t?.tag))) return null;
    for (const t of h.tags) {
      if (t?.tag !== 'dropped_pawn') continue;
      const hit = /^(\S+) dropped the pawn on ([a-h][1-8]) to (\S+)$/.exec(t.detail);
      if (!hit || hit[1] !== h.label || !offered(m, hit[2], hit[3])) return null;
      seen.add(origins.get(hit[2]) || hit[2]);
    }
  }
  return prefix == null ? seen.size : null;
}

export function pawnOrdinalMatches(m, facts, history, replay) {
  const [, token, ordinal, actor, verb, recipient, window] = m;
  const n = numOf(ordinal), games = numOf(window) ?? 1;
  const current = facts?.current;
  if (!current || !facts.games || !['w', 'b'].includes(current.humanColor)
    || n > COUNT_CAP || games < 1 || games > n || current.num < games
    || (games > 1 && (current.ambiguousPrior || (current.recordedNum != null && current.num !== current.recordedNum)))) return false;
  const capture = /^(?:took|taken|captured|won)$/i.test(verb);
  if (!capture && (!/^you$/i.test(actor) || !/^me$/i.test(recipient))) return false;
  if (capture && (!/^I$/i.test(actor) || recipient)) return false;
  if (/^my /i.test(token)) return false;
  // Collision repair can move a cloned game into the window. Never
  // treat a renumbered claimant as evidence for an adjacent game.
  const priors = facts.games.slice(0, games - 1);
  if (priors.length !== games - 1 || new Set([current.id, ...priors.map(g => g.id)]).size !== games
    || priors.some((g, i) => g.num !== current.num - i - 1 || (g.rec.num != null && g.num !== g.rec.num))) return false;
  const prefix = m.input.slice(0, m.index);
  const denied = /\b(?:not|isn't|wasn't|(?:cannot|can't|couldn't|can not|could not) be)(?: (?:really|actually|even|quite|exactly))*\s+$/i.test(prefix);
  let total = 0;
  for (const g of [...priors, current]) {
    const live = g === current, moves = live ? replay.current : replay.game(g);
    if (!moves?.length) return false;
    const count = capture
      ? moves.filter(x => x.color !== g.humanColor && x.captured === 'p').length
      : gifts(moves, live ? history : g.rec.humanMoves, g.humanColor, live ? prefix : null, g.rec?.compact && !g.rec.explicitTags);
    if (!count) return false;
    total += count;
  }
  // Negation changes only an established verdict. Invalid actors,
  // windows and missing event evidence above never prove a denial.
  return denied ? total !== n : total === n;
}
