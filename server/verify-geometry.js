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
const denial = '(?:(?:surely|certainly|definitely|clearly|absolutely|really|still|also|indeed) )?not ';
const join = new RegExp(String.raw`^(?:,? (and|or|as well as|but(?= ${denial})) |, )(${denial})?(?:it (?=(?:also )?${hit} ))?(?:(?:also|even|indeed) )?(?:${hit} )?`, 'i');
// Aspect and emphasis qualify the same relation. Parse them on both
// sides of the auxiliary without absorbing negation or speculation.
const emphasis = '(?:(?:also|still|now|currently|already|directly|likewise|even|really|indeed|actually|clearly|again) )*';
const predicate = String.raw`${emphasis}(${hit}|guards|defends|protects|covers|(?:is ${emphasis})?(?:guarding|defending|protecting|attacking|covering)) `;
const subject = String.raw`(only )?${owner} ${pieceName}(?: on ${cell})? (alone )?`;
const relation = new RegExp(String.raw`^${subject}${predicate}`, 'i');
const located = new RegExp(String.raw`^(only )?${owner} ${cell} ${pieceName} (alone )?${predicate}`, 'i');
// SAN followed by a pronoun names the occupant and reuses the prior
// target. An explicit SAN attack with its own object has a separate scan.
const proposedRelation = new RegExp(String.raw`^(?:${owner} )?([KQRBN])${cell} ${predicate}`, 'i');
const refersBack = new RegExp(String.raw`^${owner} ([KQRBN])${cell} ${predicate}(?=it\b)`, 'i');
function nextRelation(text, board) {
  const m = (board ? proposedRelation : refersBack).exec(text);
  if (!m) {
    const named = located.exec(text);
    if (!named) return relation.exec(text);
    const [words, only, who, square, piece, alone, verb] = named;
    return [words, only, who, piece, square, alone, verb];
  }
  const [words, who, piece, square, verb] = m;
  const side = board?.get(square)?.color;
  const actor = who || (side && (side === 'w' ? "white's" : "black's"));
  return [words, null, actor, NAMES[piece.toLowerCase()], square, null, verb];
}

const newSubject = new RegExp(String.raw`^(?:${subject}|[a-h][1-8] (?:still |now )?)(?:can(?:not)?|could|should|will|would|must|might|may|is|was|has|does|needs|gets|wants|\w+n['’]t)\b`, 'i');

const sharedForm = new RegExp(String.raw`^(so does )?${owner} (?:([KQRBN])${cell}|${pieceName} on ${cell})( does too)?\b`, 'i');
function sharedAttack(text, continued = false) {
  const m = sharedForm.exec(text);
  if (!m) return;
  if (!!m[1] !== !!m[7]) return m;
  if (continued && !m[1] && /^(?:[.!?]?$|,? (?:and|but) )/.test(text.slice(m[0].length))) return m;
}
export const pressure = new RegExp(String.raw`\b([a-h][1-8]) (?:still )?has (no|${NW}) attackers?(?=,? (?:and|but|with) (only )?$)`, 'i');
export const guard = /\b(my|your|the) (?:([a-h][1-8]) )?(rook|bishop|knight|queen|king|pawn)(?: and (?:([a-h][1-8]) )?(rook|bishop|knight|queen|king|pawn))? (?:still )?(?:(?:standing|stands?|on) guard(?: behind it)?|as its bodyguard|guarding (?:it|the pawn|[a-h][1-8]))\b/gi;

// Match distinct witnesses on the caller's selected position.
export function guardSources(board, target, color, group, sources = []) {
  const found = new Set(sources);
  const guards = board.attackers(target, color);
  for (const [sq, name] of [[group[2], group[3]], [group[4], group[5]]]) {
    if (!name) continue;
    const from = guards.find(s => !found.has(s) && (!sq || sq === s) && board.get(s).type === unit(name));
    if (from) found.add(from);
  }
  return { guards, found };
}

const attackCount = new RegExp(String.raw`^(?:now )?(?:it|(?:${owner} |the )?(?:${cell}(?: ${pieceName})?|${pieceName} on ${cell})) (?:still )?(?:has (no|${NW}) (attackers?|defenders?)|is attacked (once|twice))\b`, 'i');

// A shortened object still needs an identifiable occupant. Resolve a
// bare name only when the expected side has exactly one such piece.
const abbreviated = new RegExp(String.raw`^(?:${owner} |the )?(?:([KQRBN])${cell}|${pieceName})\b`, 'i');
const targetEnd = /^(?:[.!?]?$|[,;]? (?:and|or|but|with|while|whereas|yet|though|although|as well as|because) |, )/i;
function abbreviatedTarget(text, { board, color }) {
  const m = abbreviated.exec(text);
  if (!m) return;
  const [words, side, letter, at, name] = m;
  const kind = name || NAMES[letter.toLowerCase()];
  const squares = at ? [at] : board.findPiece({ type: unit(kind), color });
  return { words, side: side || 'the', kind, square: squares.length === 1 ? squares[0] : undefined };
}

// Consume the object list before applying polarity. Every object must
// resolve even if a single witness would decide a logical disjunction.
function attackTargets(text, start, quantifier, relationContext) {
  const targets = [];
  let end = start, connective, side, shared, pending = false, negated = false;
  while (end < text.length) {
    const tail = text.slice(end);
    const m = victim.exec(tail);
    const short = !m && (shared || relationContext) && /^[a-h][1-8]\b/.exec(tail);
    const pronoun = !m && relationContext && /^it\b/i.exec(tail);
    const named = !m && relationContext && (targets.length || quantifier) ? abbreviatedTarget(tail, relationContext) : null;
    if (!m && !short && !pronoun && !named) return;
    if (m) {
      side = m[1] || (/^the /i.test(tail) ? 'the' : side);
      shared = m[6] ? m[5] : null;
    }
    const words = named ? named.words : (m || short || pronoun)[0];
    targets.push({ side, negated, words, end: end + words.length, pronoun: !!pronoun,
      inherited: !m ? !!shared : !m[1] && side && side !== 'the',
      square: m ? m[3] || m[7] : short ? short[0] : relationContext.previous,
      kind: m ? m[4] || m[5] : shared, loose: m?.[2], ...named });
    end += words.length;
    const rest = text.slice(end), separator = join.exec(rest);
    if (/^,? (?:and|or|as well as)(?: also)?\s*[.!?]?$/i.test(rest)) return;
    if (!separator) break;
    const next = rest.slice(separator[0].length);
    if (separator[1]?.toLowerCase() === 'and' && !separator[2] &&
        (relation.test(next) || located.test(next) || newSubject.test(next) || sharedAttack(next) || attackCount.test(next) || /^(?:(?:my|your) )?[KQRBN][a-h][1-8] /i.test(next))) break;
    if (relationContext && targets.length >= 2 && /^(?:or )?both\b/i.test(next)) break;
    // A contrast after an alternative cannot become another disjunct.
    if (relationContext && connective === 'or' && separator[2]) break;
    // A bare object after a denial has ambiguous polarity. A repeated
    // verb or an explicit denial supplies the missing information.
    if (relationContext && negated && !separator[2] && !spatial.test(separator[0]) &&
        /^and$/i.test(separator[1])) break;
    if (relationContext && (nextRelation(next) || newSubject.test(next) || attackCount.test(next) ||
        /^(?:while|yet|although|though|whereas) /i.test(next))) break;
    // A trailing qualification changes the assertion. Leave the entire
    // continuation outside the proved prefix until it can be checked.
    const object = victim.exec(next) || (relationContext && (abbreviated.exec(next) || /^(?:[a-h][1-8]|it)\b/i.exec(next)));
    if (relationContext && !/^or$/i.test(separator[1])) {
      const modifier = object && next.slice(object[0].length);
      if (modifier && !targetEnd.test(modifier.replace(/^ from [a-h][1-8]\b/i, ''))) break;
      if (separator[2] && connective === 'and' && /^ or /i.test(modifier)) break;
      if (!object && (separator[2] || /\b(?:never|not)\b/i.test(next.split(transition, 1)[0]))) break;
    }
    if (!object && !(shared && /^[a-h][1-8]\b/.test(next))) {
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
  if (list?.targets.length !== 1 || !/^,? (?:and|but) /i.test(text.slice(list.end))) return;
  // A co-attacker can supply the actual capture that dates the
  // position. Do not use a hypothetical 'after' move for that purpose.
  const square = list.targets[0].square;
  const candidates = [first[2]];
  const suffix = text.slice(list.end).replace(/^,? (?:and|but) /i, '');
  const next = nextRelation(suffix);
  const shared = sharedAttack(suffix);
  if (next && /attack|hit|swings/i.test(next[6]) && next[4] &&
      (/^it\b/i.test(suffix.slice(next[0].length)) || attackTargets(suffix, next[0].length)?.targets[0]?.square === square)) {
    candidates.push(unit(next[3]).toUpperCase() + next[4]);
  } else if (shared) {
    candidates.push((shared[3] || unit(shared[5]).toUpperCase()) + (shared[4] || shared[6]));
  } else {
    const explicit = suffix.matchAll(attack).next().value;
    if (explicit?.index === 0 && attackTargets(suffix, explicit[0].length)?.targets[0]?.square === square)
      candidates.push(explicit[2]);
  }
  const hits = history.filter(h => h.san?.includes('x') && candidates.some(piece =>
    h.uci === piece.slice(1) + square && h.san.startsWith(piece[0])));
  if (hits.length !== 1) return;
  const prior = history[hits[0].ply - 2];
  if (prior?.fenAfter && prior.fenAfter === hits[0].fenBefore && prior.ply === hits[0].ply - 1) return prior;
}

// An occupied square names a target. It does not by itself establish
// which capture happened, whether it can be answered or why.
const captureLabel = String.raw`((?:\d+\.{1,3} *)?[KQRBN][a-h1-8]?x[a-h][1-8][+#]?)`;
const recapture = new RegExp(String.raw`^(?:${owner} ${pieceName}(?: on ${cell})? )?can(not| not|['’]t)? (?:still )?(?:legally )?` +
  String.raw`(?:recapture|take (?:it )?back|take(?= there\b| on [a-h][1-8]\b| (?:my|your|the) (?=pawn|knight|bishop|rook|queen|king)|,? (?:and|but|because) |[.!?]?$))` +
  String.raw`(?: there| on ${cell}| (my|your|the) ${pieceName})?\b(?: after ${captureLabel})?`, 'i');
const cause = String.raw`(?:(?:of )?(?:${owner} )?([KQRBN])${cell}|(of )?${owner} ${pieceName}(?: on ${cell})?(?: (?:covers|guards|attacks|controls|protects) ${cell})?)\b`;
const reason = new RegExp('^because ' + cause + '(?=[,.!?]|$| (?:and|but) )', 'i');
const anotherReason = new RegExp('^' + cause + '(?=[,.!?]|$| (?:and|but) )', 'i');
const afterCapture = new RegExp('^after ' + captureLabel + ',? ', 'i');

function replyClause(text) {
  const lead = afterCapture.exec(text);
  const action = recapture.exec(lead ? text.slice(lead[0].length) : text);
  if (!action) return;
  const words = (lead?.[0] || '') + action[0];
  const san = lead?.[1] || action[8];
  const conflict = (lead && action[8] && lead[1] !== action[8]) ||
    /^ (?:after|on|from)\b/i.test(text.slice(words.length));
  const victim = action[7];
  return { words, action, san, conflict, named: !!(san || victim) };
}

const subjectCount = new RegExp(String.raw`^(?:now )?(?:only )?(no|${NW}) pieces? (attack|hit|defend|guard)s? (?:it|${cell})\b`, 'i');
const defendersCount = new RegExp(String.raw`^(?:only )?(no|${NW}) defenders?\b`, 'i');

function replyEvidence({ action, san, conflict }, { board, positions, voss, origin, target, defender }) {
  if (conflict) return;
  const [, who, piece, from, negative, dest, whose, kind] = action;
  const side = who ? actorColor(who, voss) : defender?.color;
  const type = piece ? unit(piece) : defender?.type;
  const at = who ? from : defender?.from;
  if (!side || !type || board.get(target)?.color !== side || (dest && dest !== target) ||
      (whose && !/^the$/i.test(whose) && actorColor(whose, voss) !== other(side))) return;
  const sources = board.attackers(target, side).filter(s => board.get(s).type === type && (!at || at === s));
  if (sources.length !== 1) return;
  // A named victim identifies the capturing piece, even if another
  // attacker was mentioned first. Intersect all constraints on one move.
  const label = /^(\d+)(\.+) */.exec(san);
  if (label) {
    if (+label[1] !== board.moveNumber() || label[2] !== (board.turn() === 'w' ? '.' : '...')) return;
    san = san.slice(label[0].length);
  }
  const candidates = positions.legal(board.fen()).filter(a => a.to === target && a.captured &&
    (!kind || unit(kind) === a.piece) && (!san || a.san === san || a.san.replace(/[+#]$/, '') === san) &&
    (kind || san || a.from === origin));
  if (candidates.length !== 1) return;
  const [capture] = candidates;
  const take = positions.legal(capture.after).find(a => a.from === sources[0] && a.to === target && a.captured);
  if (!!take === !!negative) return;
  return { via: capture.san + ' → ' + (take?.san || 'no legal recapture from ' + sources[0]),
    san: capture.san, causes: new Set(), kingDenied: !!negative && type === 'k', after: capture.after, target, side };
}

// For a king, a piece covering the destination after the proposed
// capture directly rules out recapture. The original attacker has
// moved, so use the new position rather than the earlier attack list.
function replyReason(m, reply, positions, voss) {
  if (!reply?.kingDenied) return;
  const [, who, letter, cell, of, owner, name, from, square] = m;
  const side = other(reply.side), at = from || cell;
  if ((!letter && !of && !square && !reply.causes.size) ||
      (square && square !== reply.target) || ((who || owner) && actorColor(who || owner, voss) !== side)) return;
  const board = positions.board(reply.after);
  const witnesses = board.attackers(reply.target, side).filter(s =>
    (!at || s === at) && board.get(s).type === (letter?.toLowerCase() || unit(name)));
  if (witnesses.length !== 1 || reply.causes.has(witnesses[0])) return;
  reply.causes.add(witnesses[0]);
  return witnesses[0] + ' covers ' + reply.target + ' after ' + reply.san;
}

// Resolve ordered references before discarding any candidate source.
// A qualification restricts the witnesses of the entire preceding list.
// Unsupported time scopes and absolutes cannot follow from one board.
const qualifier = /^(?:,? (and|but|yet|though|although|or) |, )/i;
const qualifierLead = /^(?:(?:surely|certainly|definitely|clearly|really|absolutely|indeed|still) )*(?:(not|only) )?/i;
const reference = /^(both|(?:the )?(?:former|latter|first|second)|(?:just |exactly )?one)(?: of (?:them|the two))?(?: (?:is|are) attacked)?(?: at (?:once|the same time)| simultaneously)?\b/i;

function qualifyPair(tail, objects, end, candidates, { board, color, defending, resolved }) {
  if (objects.length !== 2 || objects.some(t => t.negated)) return { end, candidates };
  while (candidates.length) {
    const prefix = qualifier.exec(tail.slice(end));
    if (!prefix) break;
    const lead = qualifierLead.exec(tail.slice(end + prefix[0].length));
    const mode = lead[1];
    const start = end + prefix[0].length + lead[0].length;
    const rest = tail.slice(start);
    const ref = reference.exec(rest);
    const inclusive = /^or$/i.test(prefix[1]);
    let words, matches;
    if (ref) {
      const both = /^both$/i.test(ref[1]);
      if (inclusive && (!both || mode)) break;
      if (defending && /attacked/i.test(ref[0])) break;
      words = ref[0];
      const index = /former|first/i.test(ref[1]) ? 0 : /latter|second/i.test(ref[1]) ? 1 : -1;
      matches = ({ supported }) => inclusive || (index < 0 ? supported.length === (both ? 2 : 1) :
        supported.includes(objects[index]) && (!/^only$/i.test(mode) || supported.length === 1));
    } else {
      if (!mode || inclusive) break;
      const item = victim.exec(rest);
      const square = /^[a-h][1-8]\b/.exec(rest);
      const target = item ? { side: item[1] || 'the', loose: item[2], square: item[3] || item[7],
        kind: item[4] || item[5], words: item[0] } : square ? { square: square[0], words: square[0] } :
        abbreviatedTarget(rest, { board, color: defending ? color : other(color) });
      if (!target || !resolved(target)) break;
      words = target.words;
      const hits = board.attackers(target.square, color);
      matches = ({ origin, supported }) => hits.includes(origin) &&
        (!/^only$/i.test(mode) || supported.every(t => t.square === target.square));
    }
    const nextEnd = start + words.length;
    if (!targetEnd.test(tail.slice(nextEnd))) break;
    const next = candidates.filter(c => matches(c) !== /^not$/i.test(mode));
    if (!next.length) break;
    candidates = next;
    end = nextEnd;
  }
  return { end, candidates };
}

function namedRelation(tail, m, board, voss, previous) {
  const [, only, who, piece, at, alone, verb] = m;
  const color = actorColor(who, voss);
  const defending = /guard|defend|protect|cover/i.test(verb);
  const start = m[0].length;
  const pair = /^(both|either) /i.exec(tail.slice(start));
  const list = attackTargets(tail, start + (pair?.[0].length || 0), pair?.[1], { previous, board, color: defending ? color : other(color) });
  const objects = list?.targets || [];
  const end = list?.end ?? tail.length;
  const location = /^ from ([a-h][1-8])\b/i.exec(tail.slice(end));
  const from = at || location?.[1];
  const origins = board.findPiece({ type: unit(piece), color }).filter(s => !from || from === s);
  const resolved = t => {
    if (!t.square || !origins.length || (location && location[1] !== from)) return false;
    if (t.kind) return victimMatches(board, t, defending ? color : other(color), voss);
    const occupant = board.get(t.square);
    if (t.pronoun) return occupant?.color === (defending ? color : other(color));
    return !occupant || !/guard|defend|protect/i.test(verb) || occupant.color === color;
  };
  // Bind the singular subject outside the object quantifier. A second
  // piece cannot complete the conjunction or contradict a negative.
  const sources = objects.map(t => resolved(t) ? board.attackers(t.square, color) : null);
  const alternatives = list?.connective === 'or';
  const candidates = origins.map(origin => {
    const supported = objects.filter((t, i) => sources[i] &&
      (!(only || alone) || sources[i].length === 1) && sources[i].includes(origin) !== t.negated);
    return { origin, supported };
  });
  const witnesses = candidates.filter(({ supported }) => supported.length &&
    (alternatives ? sources.every(Boolean) : supported.length === objects.length));

  const qualified = qualifyPair(tail, objects, end + (location?.[0].length || 0), witnesses, { board, color, defending, resolved });
  const witness = qualified.candidates[0];

  // Preserve the first provable object and any further conjuncts that
  // share its source. Never detach shorthand or promote a negation.
  let replacement;
  if (!witness && list?.connective === 'and' && !location && !objects.some(t => t.inherited)) {
    const first = objects.find(t => !t.negated && candidates.some(c => c.supported.includes(t)));
    const choices = candidates.filter(c => c.supported.includes(first));
    const best = choices.sort((a, b) => b.supported.length - a.supported.length)[0];
    if (best) {
      const keep = best.supported.slice(best.supported.indexOf(first));
      replacement = keep.length > 1 && keep.every((t, i) => t === objects[i])
        ? tail.slice(0, keep.at(-1).end)
        : m[0] + keep.map((t, i) =>
          (t.negated ? ' but not ' : i ? ' and ' : '') + t.words).join('');
    }
  }
  return { replacement, words: tail.slice(0, qualified.end),
    via: witness && (defending ? 'defence' : 'attack') + ' by ' + piece + ' from ' + witness.origin,
    target: objects.length === 1 ? objects[0].square : undefined,
    defender: defending ? { color, type: unit(piece), from } : undefined };
}

// An imperative can mention a piece without making it an object of
// the preceding predicate. Keep advice separate from board assertions.
const advice = /^(?:(?:never|don['’]t|do not|always|please) )?(?:forget|remember|watch|consider|check|think|take care|keep an eye on|keep (?=(?:(?:my|your|the) )?(?:pawn|knight|bishop|rook|queen|king) safe\b))\b/i;
const boardObject = /\b(?:(?:[KQRBN](?:[a-h1-8]?x)?)?[a-h][1-8]|pawn|knight|bishop|rook|queen|king)s?\b/i;
function independentAdvice(clause) {
  return advice.test(clause) && !spatial.test(clause) &&
    !/\b(?:is|was|has|had|can|could|will|would|never|not|miss(?:es)?|threatens?|forks?|pins?|that)\b/i.test(clause.replace(advice, ''));
}
// A failed reference is still part of the claim, even without a
// piece name. In particular, an unparsed time or scope after a denial
// cannot silently turn the denial into an independent aside.
function ellipticalClaim(clause) {
  if (independentAdvice(clause)) return false;
  return spatial.test(clause) || boardObject.test(clause) ||
    /\b(?:never|not|both|neither|former|latter)\b/i.test(clause) ||
    reference.test(clause.replace(qualifierLead, ''));
}

// Every continuation consumes its own words. Carry the current object
// and only the immediately preceding subject or reply, never its verdict.
const transition = /(?:,|;)? (?:and|but|with|while|whereas|yet|though|although|as well as) (?:also )?|,? (?=because )/i;
const spatial = /\b(?:attacks?|attacking|hits?|guard(?:s|ing)|defend(?:s|ing)|protect(?:s|ing)|cover(?:s|ing)|eyeing|eyes|watching|watches|targeting|aimed at|staring at)\b/i;

function followingRelation(text, list, board, voss, check, origin, positions, handled) {
  const original = board;
  let proposal;
  const seen = new Set([origin]);
  let target = list.targets.length === 1 ? list.targets[0].square : undefined;
  let defender, reply, continued = false, end = list.end;
  // A neutral interruption advances the parser but not the point at
  // which an unsupported continuation can safely be removed.
  let cursor = end;
  while (cursor < text.length) {
    const sep = transition.exec(text.slice(cursor));
    if (!sep || sep.index) {
      if (!proposal) return;
      const gap = text.slice(cursor, sep ? cursor + sep.index : text.length);
      if (ellipticalClaim(gap)) {
        check({ index: cursor, 0: text.slice(cursor), separate: true, relation: true, cut: end }, false);
        return;
      }
      if (!sep) return;
    }
    let index = cursor + sep.index + sep[0].length;
    // Ending a reason changes the predicate, not the board. Only a
    // return to the actual position restores the original occupants.
    const reset = /^(?:back (?:in|to) |in )the (?:original|actual|current) position,? /i.exec(text.slice(index));
    if (reset && proposal) {
      index += reset[0].length;
      board = original;
      proposal = reply = defender = undefined;
      continued = false;
    }
    // A discourse marker introduces a predicate on the same board.
    if (/^now /i.test(text.slice(index)) && !attackCount.test(text.slice(index))) index += 4;
    const tail = text.slice(index);
    const shared = sharedAttack(tail, continued), total = attackCount.exec(tail);
    const m = nextRelation(tail, proposal && board);
    const group = !m && tail.matchAll(guard).next().value;
    const coordinated = group && /^(?:only )?$/i.test(tail.slice(0, group.index));
    // A finite predicate can name a different destination. Only an
    // elliptical witness inherits the object of the preceding reason.
    const action = replyClause(tail), why = reason.exec(tail) ||
      (!m && reply?.causes.size && anotherReason.exec(tail));
    const counted = subjectCount.exec(tail);
    const defenders = defendersCount.exec(tail);
    let words, via, nextDefender, nextReply, replacement, unresolved;
    if (shared && reply?.causes.size) {
      // Ellipsis following a reason refers to coverage after the
      // hypothetical capture, not to control of the original pawn.
      const [,, who, kind, cell, name, at] = shared;
      words = shared[0];
      via = replyReason([words, who, kind, cell, null, null, name, at], reply, positions, voss);
      nextReply = reply;
    } else if (shared) {
      const [,, who, kind, cell, name, at] = shared;
      const from = cell || at, source = board.get(from);
      words = shared[0];
      if (!seen.has(from) && source?.color === actorColor(who, voss) &&
          source.type === (kind?.toLowerCase() || unit(name)) && target &&
          board.get(target)?.color === (defender ? source.color : other(source.color)) &&
          board.attackers(target, source.color).includes(from)) via = (defender ? 'defence from ' : 'attack from ') + from;
      if (defender && source) nextDefender = { color: source.color, type: source.type, from };
      seen.add(from);
    } else if (total || counted) {
      const [, who, cell, kind, name, at, quantity, noun, frequency] = total || [];
      const amount = counted ? counted[1] : quantity;
      const role = counted ? counted[2] : noun;
      target = counted?.[3] || cell || at || target;
      const occupant = target && board.get(target);
      const expected = frequency ? (/twice/i.test(frequency) ? 2 : 1) : /^no$/i.test(amount) ? 0 : numOf(amount);
      const defending = /^(?:defend|guard)/i.test(role);
      const sources = occupant && board.attackers(target, defending ? occupant.color : other(occupant.color));
      words = (total || counted)[0];
      if (occupant && (!who || actorColor(who, voss) === occupant.color) &&
          (!(kind || name) || occupant.type === unit(kind || name)) && sources.length === expected)
        via = (defending ? 'defenders from ' : 'attackers from ') + (sources.join(', ') || 'none');
    } else if (action) {
      words = action.words;
      if (target) nextReply = replyEvidence(action, { board, positions, voss, origin, target, defender });
      via = nextReply?.via;
    } else if (why) {
      words = why[0];
      via = replyReason(why, reply, positions, voss);
      nextReply = reply;
    } else if (m) {
      if (proposal) {
        handled.add(index);
        const token = /\b[KQRBN][a-h][1-8]\b/.exec(m[0]);
        if (token) handled.add(index + token.index);
      }
      ({ words, via, target, replacement, defender: nextDefender } = namedRelation(tail, m, board, voss, target));
    } else if (coordinated) {
      words = tail.slice(0, group.index + group[0].length);
      target = /[a-h][1-8]$/.exec(words)?.[0] || target;
      const occupant = target && board.get(target);
      const color = /^the$/i.test(group[1]) ? occupant?.color : actorColor(group[1], voss);
      if (occupant && color === occupant.color && (!/the pawn$/i.test(words) || occupant.type === 'p')) {
        const { guards, found } = guardSources(board, target, color, group);
        if (found.size === (group[5] ? 2 : 1) && (!group.index || found.size === guards.length)) {
          via = [...found].join(' and ') + ' defend ' + target;
          if (!group[5]) nextDefender = { color, type: unit(group[3]), from: [...found][0] };
        }
      }
    } else if (defenders) {
      words = defenders[0];
      const occupant = target && board.get(target);
      const guards = occupant && board.attackers(target, occupant.color);
      if (guards?.length === (/^no$/i.test(defenders[1]) ? 0 : numOf(defenders[1])))
        via = 'defenders of ' + target + ': ' + (guards.join(', ') || 'none');
    } else {
      // A complete second SAN attack is checked in the outer scan.
      // Non-board advice doesn't share this predicate.
      // Never send an unparsed spatial predicate in a variation to
      // the history scan. Its board is no longer the recorded turn.
      const clause = tail.split(transition, 1)[0];
      unresolved = ellipticalClaim(clause) && (proposal || /\b(?:never|not)\b/i.test(clause));
      if (proposal && independentAdvice(clause)) {
        cursor = end = index + clause.length;
        continue;
      }
      if (!unresolved && proposal && clause.length && clause.length < tail.length &&
          !/\b(?:[a-h][1-8]|attacker|defender|recapture|pawn|knight|bishop|rook|queen|king)\b/i.test(clause)) {
        // Skip a non-board aside without moving the last safe cut.
        cursor = index + clause.length;
        continue;
      }
      if (proposal && !unresolved && spatial.test(tail)) unresolved = true;
      if (!unresolved) {
        if (tail.matchAll(attack).next().value?.index === 0 ||
            (newSubject.test(tail) && !/\b(?:recapture|take (?:it )?back|attackers?|defenders?)\b/i.test(tail))) return;
        if (!/^(?:(?:now )?it (?:has|is)|[KQRBN][a-h][1-8]|after [KQRBN]\w*|[a-h][1-8]|because|so does|can\w*|(?:only )?(?:my|your|the) (?:pawn|bishop|rook|queen|knight|king|[a-h][1-8]))\b/i.test(tail)) return;
      }
      words = unresolved ? clause : tail;
    }
    const rest = tail.slice(words.length);
    if (via && /^ (?:from|on|at) [a-h][1-8]\b/i.test(rest)) via = undefined;
    if (via && proposal && !nextReply) via += ' after ' + proposal;
    const occupant = proposal && m && /\b[KQRBN][a-h][1-8]\b/.exec(m[0])?.[0];
    check({ index, 0: words, separate: true, count: !!(total || counted), capture: action?.san,
      relation: !!m || !!coordinated || !!unresolved, proposedPiece: occupant,
      // On failure no subsequent text can be re-checked on the
      // recorded board until narrowing has re-established its scope.
      unresolvedTail: !via && (proposal || action?.named),
      namedCapture: action?.named, replacement, cut: end }, !!via, via);
    if (!via) return;
    // A named capture sets the position for subsequent statements,
    // independently of how long the causal explanation continues.
    if (action?.named) {
      proposal = nextReply.san;
      board = positions.board(nextReply.after);
      seen.clear();
    }
    continued = !!shared;
    defender = nextDefender;
    reply = nextReply;
    cursor = end = index + words.length;
  }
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
  // A coordinated second attack must hold even when the first
  // assertion was removed. Use the named attacker for both predicates.
  const handled = new Set();
  for (const m of text.matchAll(attack)) {
    if (handled.has(m.index)) continue;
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
    if (ok && !denied) followingRelation(text, list, board(), voss, check, origin, positions, handled);
  }
  for (const m of text.matchAll(/\b([KQRBN][a-h][1-8]) (?:guards|defends|covers) ([a-h][1-8])/g)) {
    if (handled.has(m.index)) continue;
    check(m, attacks(m[1], m[2], color), 'control from ' + m[1].slice(1),
      m[1] === turn.san && /^ and \w+s /.test(text.slice(m.index + m[0].length)) ? m[1] : null);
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
    if (m.cut != null) {
      const prefix = m.replacement ? text.slice(0, m.index) + m.replacement : text.slice(0, m.cut);
      result = prefix + '.';
      // Removing a bad middle clause must neither certify the rest
      // nor discard a separately provable subject. Check the splice
      // again with its new offsets and antecedent.
      const suffix = text.slice(m.index + m[0].length);
      const join = /^,? (?:and|but|while|yet|whereas) /i.exec(suffix);
      // Removing a proposal would silently relocate its dependent facts.
      if (join && !m.namedCapture) {
        const tail = suffix.slice(join[0].length);
        if (independentAdvice(tail) && !transition.test(tail)) result = prefix + suffix;
        // A participle qualifies the removed count and cannot be
        // spliced into the sentence as an independent assertion.
        const relation = nextRelation(tail);
        const dependent = relation && /ing$/i.test(relation[6]) && !/^is /i.test(relation[6]);
        if (!dependent && (sharedAttack(tail) || attackCount.test(tail) || replyClause(tail)?.action[1] || relation)) {
          const candidate = prefix + suffix;
          let proven = false, failed = false;
          geometry(candidate, ctx, (claim, valid) => {
            if (!valid) failed = true;
            if (claim.index === prefix.length + join[0].length) proven = true;
          });
          if (proven && !failed) result = candidate;
        }
      }
      return;
    }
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
