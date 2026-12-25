import { REF_RE } from './verify-game-refs.js';
import { SAN_RE } from './chess/motifs.js';
import { pawnOrdinal, pawnOrdinalMatches } from './verify-pawn-offers.js';
import { COUNT_CAP, NW, OW, numOf } from './numwords.js';
import { completeHistory, evidence } from './verify-comparisons.js';
import { boardEvidence, joinedOccupancy, threatOutcome } from './verify-consequences.js';

export const castleRun = new RegExp(String.raw`\b(${OW}) (?:game (?:running|straight|in a row)|(?:straight|consecutive) game)[, :—]+(?:(my|your|the) )?(?:king )?(?:(?:is|was) )?(?:still )?(?:uncastled|without castling|not (?:yet )?castled)\b`, 'i');
const deadline = String.raw`(?:(?:you|I)(?:'ve| have)? |(?:your|my) king )?(?:hit|reached) move (?:ten|10) (?:with (?:your|my) king )?(?:still )?(?:uncastled|without castling)`;
const fraction = new RegExp(String.raw`\b(${NW}) of (?:our |the )?(${NW}) games,? ${deadline}\b`, 'i');
const together = new RegExp(String.raw`\b(${NW}) games(?: together)?,? (?:and )?in all (${NW}) ${deadline}\b`, 'i');
const explicitOwner = String.raw`(?:(?:for|by) (?:me|you)|on (?:my|your) side)`;
const tailOwner = String.raw`(?:,? (?<owner>${explicitOwner}))?`;
const modifiers = String.raw`(?:['’]ve| have| had)?(?:,? (?:now|already|somehow|myself|yourself|too|also|just|still|even|very|really|once|again|[a-z]+ly))*`;
const castles = new RegExp(String.raw`\b(${NW}) games,? (no|zero|${NW}) castles? by move (?:ten|10)${tailOwner}\b`, 'i');
const defense = /managed to parry|thwarted|fended off|handled|parried|stopped|defused|dealt with|answered|neutralized|defended against/;
const amount = String.raw`(?:(?:at least|at most|more than|fewer than) )?(most|(?:a|the) majority|the bulk|(?:more than|over) half|all|every|both|zero|no|${NW})(?:(?: (?:out )?of |\/)(${NW}))? (?:of )?(?:(?:the|my|your opponent's|your|those|our|serious|direct|real|immediate) )*(?:threats?|ones?)`;
const active = new RegExp(String.raw`\b(?:${defense.source}) ${amount}\b`, 'i');
const continuedDefense = new RegExp(String.raw`\b(?:${defense.source}) (one)(?= on move\b)`, 'i');
const passive = new RegExp(String.raw`\b${amount} (?:(?:were|was|(?<subject>you|I))${modifiers} )?(?:${defense.source})\b`, 'i');
const frequency = /\b(I|you) (usually|routinely|always|never) (?:parry|parried|stop|stopped|handle|handled|spot|defuse|defused|find (?:a sound|the) answer)(?: (it|(?:my |your )?(?:(?:serious|direct) )?threats?))?\b/i;
const negativeRate = /\b(I|you) (?:did not|didn't) (?:parry|stop|handle|defuse) (any|all)(?: of)? (?:the |my |your )?(?:(?:direct|serious) )?threats?\b/gi;
function* defenseRates(text) {
  yield* text.matchAll(negativeRate);
  for (const m of text.matchAll(new RegExp(String.raw`\bmore often than not,? (you|I) (?:${defense.source}) (?:my |your )?(?:serious |direct )?threats\b`, 'gi'))) {
    m[2] = 'usually';
    yield m;
  }
  if (!/\bthreats?\b/i.test(text)) return;
  for (const m of text.matchAll(/\b(you|I)(?:'ve| have) (?:parried|stopped|handled) (?:serious )?threats over and over in earlier games\b/gi)) {
    m[2] = /\bexception\b/i.test(text) ? 'usually' : 'repeated';
    yield m;
  }
  for (const m of text.matchAll(new RegExp(frequency, 'gi'))) {
    if (m[3] || /answer$/i.test(m[0])) yield m;
  }
}
export function defenseRate(text) {
  return defenseRates(text).next().value;
}
export function mentionsTally(text) {
  return !!defenseRate(text) || [castleRun, fraction, together, castles, active, passive, pawnOrdinal].some(re => re.test(text));
}

const subjectOwner = new RegExp(String.raw`\b(I|you|my|your|${explicitOwner})${modifiers}(?: last)?,? $`, 'i');
function castleOwner(text, m) {
  const prefix = subjectOwner.exec(text.slice(0, m.index))?.[1];
  const seats = [prefix, m.groups?.owner].filter(Boolean)
    .map(word => /you/i.test(word) ? 'humanColor' : 'aiColor');
  return seats.every(s => s === seats[0]) ? seats[0] || 'humanColor' : null;
}

// Start at the response verb. Its own subject takes priority over an
// observer, even without “that”. Only a bare coordinated verb inherits
// a subject from a preceding predicate.
const directSubject = new RegExp(String.raw`\b(I|you|we|they|he|she)${modifiers}$`, 'i');
const modifiersOnly = new RegExp(String.raw`^${modifiers}$`, 'i');
const joint = /(?:\b(?:I|me|we|they|he|she|Voss|(?:someone|somebody)(?: else)?|opponent|player)|(?:^|,) *\w+) (?:and|or) $/i;
// An inverted auxiliary belongs to the following subject. A negative
// observer ("I never said that ...") ends before the embedded subject.
const invertedDenial = /\b(?:(?:never|not(?! only)|no)(?: +(?!that\b|but\b|and\b)\w+)*,? +(?:have|had|did|do|has|can|could|would)|\w+n['’]t) $/i;
function assertsHuman(lead, subject) {
  return /^you$/i.test(subject) && !joint.test(lead) && !invertedDenial.test(lead)
    && !/\b(?:not|by|for|to|with|from|against) $/i.test(lead);
}

// For coordination, find a finite predicate after the pronoun. An object
// with an adjunct ("you closely") or participle ("you coming") cannot
// supply a new subject. Keep the polarity of the shared verb phrase.
const adverbs = /^(?:(?:both|now|already|just|still|also|even|really|first|once|then|\w+ly) +)*/i;
const irregularPast = new Set([
  'saw', 'knew', 'thought', 'made', 'put', 'took', 'gave', 'got', 'felt', 'found', 'said', 'kept', 'caught',
  'held', 'left', 'won', 'lost', 'met', 'sought', 'read', 'understood', 'stood', 'broke', 'cut', 'set', 'hit',
  'told', 'chose', 'drew', 'brought', 'wrote', 'taught', 'ran', 'went', 'came', 'led', 'spent', 'heard', 'dealt', 'built', 'struck', 'fought', 'withdrew', 'fell',
]);
const perception = /^(?:saw|see|know|knew|noticed|realized|heard|felt|remember|remembered|recall|recalled|noted)$/i;
const communication = /^(?:tell|told|say|said|think|thought|believe|agreed|admitted|claimed|confirmed|explained|reported|informed|assured|reminded|warned|convinced|showed|advised|promised|asked|suggested|mentioned|texted|messaged|wrote|emailed|notified|taught|confessed|announced|replied|whispered)$/i;
const recipient = /^(?:me|him|her|us|them|you)$/i;
const quantity = /^(?:a|one|two|three|four|five|six|seven|eight|several|many|multiple|\d+)$/;
const determiner = /^(?:a|an|the|my|your|our|his|her|their|its|this|these|those)$/i;

// A report can introduce a subject directly or after a recipient
// (“told him”, “explained to us”). Use the same boundary whether
// the embedded subject is known or missing.
function reportComplement(verb, words) {
  if (perception.test(verb)) return words;
  if (!communication.test(verb)) return null;
  const start = words[0] === 'to' ? 1 : 0;
  return recipient.test(words[start]) ? words.slice(start + 1) : words;
}

function introducesSubject(lead) {
  const words = lead.trim().split(/ +/);
  if (/^that$/i.test(words.at(-1))) return true;
  const i = words.findLastIndex(word => perception.test(word) || communication.test(word));
  if (i < 0) return false;
  const rest = reportComplement(words[i], words.slice(i + 1));
  if (!rest.length) return true;
  // A named recipient may sit immediately before an explicit subject.
  return communication.test(words[i]) && ((rest.length === 1 && /^[A-Z]/.test(rest[0]))
    || (rest.length === 2 && determiner.test(rest[0]) && /^(?:coach|player|opponent|team|class|audience)$/i.test(rest[1])));
}

// A chess object can end before a distance or other verb modifier.
// Report topics still have to consume the complete complement.
function nounEnd(words, i = 0) {
  if (/^[a-h][1-8]$/.test(words[i])) return i + 1;
  if (!determiner.test(words[i]) && !quantity.test(words[i])) return -1;
  i++;
  while (i < words.length && modifier.test(words[i])) i++;
  return chessNoun.test(words[i]) ? i + 1 : -1;
}

// Inherit a reporter only when the whole complement is an object or
// topic. A determiner alone cannot distinguish a noun phrase from the
// subject of a new clause. Consume a chess noun and its modifiers, then
// require each preposition to introduce another complete object.
const chessNoun = /^(?:pawns?|knights?|bishops?|rooks?|queens?|kings?|pieces?|squares?|files?|ranks?|diagonals?|boards?|centers?|centres?|pins?|forks?|skewers?|threats?|attacks?|checks?|mates?|plans?|ideas?|moves?|openings?|positions?|lines?|tactics?|combinations?|traps?|dangers?|weakness(?:es)?|mistakes?|blunders?|sacrifices?|captures?|defen[cs]es?|pressure|material)$/;
const modifier = /^(?:\w+ed|\w+ly|hanging|mating|attacking|defending|winning|developing|looming|obvious|clear|dangerous|hidden|subtle|loose|long|short|open|weak|strong|other|first|last|next|only|own|white|black|dark|light|back|double|serious|direct|real|immediate|possible|main|natural|quiet|central|[a-h]-file)$/;
function topic(words, perceptionObject) {
  let i = /^(?:about|of|regarding)$/.test(words[0]) ? 1 : 0;
  while (i < words.length) {
    i = nounEnd(words, i);
    if (i < 0) return false;
    if (i === words.length) return true;
    if (words[i] === 'to' && recipient.test(words[i + 1])) return i + 2 === words.length;
    // Seeing a piece move is different from reporting another actor.
    if (perceptionObject && i + 1 === words.length && /^(?:move|escape|fall|advance|retreat)$/.test(words[i])) return true;
    if (!/^(?:on|in|at|along|of|with|from|to|against|behind|near|by|for)$/.test(words[i++])) return false;
  }
  return false;
}

// Adjuncts modify a complete perception. Strip them only at the right
// edge, then still require an object or a non-finite action throughout.
const adjunct = / (?:\w+ly|(?:too |very )?(?:early|late)|right away|in time|from (?:a |\d+ )?(?:miles?|moves?) away)$/;
function perceptionObject(words) {
  let text = words.join(' ');
  while (adjunct.test(text)) text = text.replace(adjunct, '');
  const [object, action, ...rest] = text.split(' ');
  if (!recipient.test(object) && object !== 'it') return topic(text.split(' '), true);
  if (!action) return true;
  if (!rest.length) return /^(?:\w+ing|happen|trapped|pinned|blocked|cornered|surrounded)$/.test(action);
  return /^(?:take|capture|move|play|attack)$/.test(action) && topic(rest, false);
}

function finiteVerb(word) {
  return irregularPast.has(word) || /^(?:\w+ed|did|have|had|was|were)$/.test(word);
}

function predicateWords(phrase) {
  return phrase.trim().replace(/^['’]ve +/i, '').replace(adverbs, '').toLowerCase().split(/ +/);
}

// A perception can take either a person in a state or an embedded
// action. Use the same distinction when selecting the subject and
// when verifying the preceding predicate of a shared response.
const causative = /^(?:kept|left|held|caught|had|got|made|rendered)$/;
const observation = /^(?:found|saw|noticed|felt|watched|discovered|spotted|observed|detected|glimpsed|recognized)$/;
const preposition = /^(?:by|on|at|in|of|against|behind|near|beside|with|under|between|along|across|around|inside|outside|within|beyond|over|below|above|beneath|among|from|to|next|alongside|off|up|down|through|past|toward|towards|into|onto|out|for)$/;
const particle = /^(?:in|out|off|up|down|back|away)$/;
const trailingAdverb = /^(?:here|there|again|still|early|late|\w+ly)$/;

function locationPhrase(tail) {
  // A preposition introduces its whole complement (“in place”,
  // “on the far wing”). A second clause cannot be a location.
  if (!preposition.test(tail[0]) || tail.length < 2) return false;
  const location = tail.slice(1);
  if (determiner.test(location.at(-1)) || preposition.test(location.at(-1))) return false;
  for (const [i, word] of location.entries()) {
    if (/^(?:i|we|they|he|she|who|when|while|if|could|would|might|can|will|should)$/.test(word)) return false;
    // In a location “the left” is a direction, not a second verb.
    if (word === 'left' && determiner.test(location[i - 1])) continue;
    if (finiteVerb(word) && !(modifier.test(word) && i < location.length - 1)) return false;
  }
  return true;
}

// Only a predicate that can stand without an object supplies an
// embedded action in “played well” or “advanced in the center”.
// A location alone is also compatible with a state (“pinned there”).
const intransitive = /^(?:played|advanced|retreated|responded|replied|reacted|counterattacked|defended|castled|resigned|escaped|fought|waited|developed|recovered|stepped|marched)$/;
const adverb = /^(?:well|hard|fast|once|twice|thrice|often|forward|forwards|backward|backwards|ahead|back|away|straight|further|farther|very|quite|too|so)$/;
function measure(words, i) {
  return quantity.test(words[i]) && /^(?:squares?|steps?|ranks?|files?|moves?|times?)$/.test(words[i + 1]);
}

function actionModifiers(words, i) {
  while (i < words.length) {
    if (adverb.test(words[i]) || trailingAdverb.test(words[i])) i++;
    else if (measure(words, i)) i += 2;
    else return locationPhrase(words.slice(i));
  }
  return true;
}

const motionVerb = /^(?:moved|traveled|travelled|shifted)$/;
// Resolve the first noun phrase against its verb before attaching
// adjuncts. A square can be a target or a distance, a move can be a
// choice or a time interval. A unit alone establishes neither action.
// Some actions on a square can also describe the observed player
// (“you attacked one square away”). Others require a board target.
const playerOrBoard = /^(?:guarded|protected|covered|attacked|targeted|defended)$/;
const boardAction = /^(?:occupied|vacated|controlled|secured|claimed|opened|closed|cleared|ruled|abandoned|contested|dominated|surrendered)$/;
const moveAction = /^(?:considered|selected|planned|calculated|examined|analyzed|analysed|studied|evaluated|weighed|identified|picked|prepared|discovered|played|rejected|proposed|anticipated|suggested)$/;
function directObjectEnd(verb, tail) {
  if (recipient.test(tail[0])) return 1;
  const end = nounEnd(tail);
  if (end < 0 || !measure(tail, 0)) return end;

  const noun = tail[end - 1];
  if (/^moves?$/.test(noun)) return moveAction.test(verb) ? end : -1;
  if (!/^(?:squares?|files?|ranks?)$/.test(noun)) return -1;
  // “Blocked a file” has an object, but “blocked a file away”
  // can describe the observed person.
  if (verb === 'blocked' && tail.length === end) return end;
  return boardAction.test(verb) || playerOrBoard.test(verb) ? end : -1;
}

// Read through the noun head before deciding whether “by” introduces
// an agent. A partitive can contain its own determiner and quantity
// (“one of my two remaining rooks”). A bare manner or gerund cannot.
const actorNoun = /^(?:pawns?|knights?|bishops?|rooks?|queens?|kings?|pieces?|players?|opponents?)$/;
function agentIndex(words) {
  return words.findIndex((word, i) => {
    if (word !== 'by') return false;
    let j = i + 1;
    if (recipient.test(words[j])) return true;
    if ((quantity.test(words[j]) || /^(?:each|both|either|all|any)$/.test(words[j]))
      && words[j + 1] === 'of') j += 2;
    if (/^(?:both|all)$/.test(words[j])) j++;
    if (determiner.test(words[j])) j++;
    if (quantity.test(words[j]) || /^(?:either|each)$/.test(words[j])) j++;
    // Within a marked noun phrase allow descriptive words up to the
    // first noun. Never scan through another phrase to find an actor.
    const marked = j > i + 1;
    for (; j < words.length; j++) {
      const token = words[j];
      if (actorNoun.test(token)) return true;
      if (chessNoun.test(token) || preposition.test(token) || determiner.test(token)
        || recipient.test(token) || /^(?:and|or|but|that|who|i|we|they|he|she)$/.test(token)) return false;
      if (!modifier.test(token) && (!marked || !/^[a-z-]+$/.test(token))) return false;
    }
    return false;
  });
}

// Decide attachment from the phrase *before* “by”. The candidate
// agent's determiner, quantity and modifiers cannot change that parse.
function measuredState(verb, prefix, objectCase) {
  if (!playerOrBoard.test(verb) || !measure(prefix, 0)) return false;
  const offset = prefix.slice(2);
  if (particle.test(offset[0]) && !determiner.test(offset[1])) return true;
  if (!locationPhrase(offset)) return false;
  if (objectCase) return true; // “me” cannot be the embedded subject

  // A target can carry its own location or instrument (“a square
  // near the pawn”, “two squares with the bishop”). Only a distance
  // relation on the player can displace this complete object.
  if (offset[0] === 'with') return false;
  // A direction relative to a player locates the observed person.
  // A longer noun such as “your right bishop” can locate a target.
  if (/^to (?:my|your|the) (?:left|right)$/.test(offset.join(' '))) return true;
  const anchor = offset.findIndex((word, i) => determiner.test(word) && nounEnd(offset, i) > 0);
  const relation = offset.slice(0, anchor < 0 ? offset.length : anchor);
  // Bare locatives can be ambiguous. Keep “a square behind the
  // pawn” as a target, but read a plural gap (“three squares behind”)
  // as a distance for a player who can be under attack.
  return relation.includes('of') || relation.includes('from')
    || relation[0] === 'beyond'
    || (relation[0] === 'behind' && prefix[1].endsWith('s'));
}

function complementRole(governor, pronoun, phrase) {
  if (!causative.test(governor) && !observation.test(governor)) return;
  const [verb, ...tail] = predicateWords(phrase);
  // Only a preverbal “both” coordinates actions. In “by both rooks”
  // it quantifies the passive agent.
  if (/\bboth\b/i.test(phrase.trim().match(adverbs)[0])) return;
  // Some irregular verbs have identical past and participial forms.
  // A following location can describe the observed person, whereas
  // “held the file” or a bare “held out” remains a finite predicate.
  const located = /^(?:held|kept|left|put|sent|shut)$/.test(verb)
    && tail.length > 1 && (preposition.test(tail[0]) || particle.test(tail[0]));
  if (!located && !/^(?:\w+ed|stuck|cut|caught|beaten|frozen|bound|busy|helpless|alone)$/.test(verb)) return;

  // Of the possible recipient pronouns only “you” also has subject
  // case. An apparent finite predicate after “me” cannot establish
  // either a new subject or a complete object of the observer.
  const action = /^you$/i.test(pronoun) && observation.test(governor) ? 'action' : 'unknown';
  // Once a direct object is established, “by” may locate it or an
  // instrument inside its modifier (“with the pawn by mine”). Validate
  // the entire remainder before accepting the embedded action.
  const agent = agentIndex(tail);
  const objectEnd = directObjectEnd(verb, tail);
  if (objectEnd > 0) {
    const objectCase = !/^you$/i.test(pronoun);
    const prefix = agent < 0 ? tail : tail.slice(0, agent);
    const state = (agent >= 0 || (objectCase && !tail.includes('by')))
      && measuredState(verb, prefix, objectCase);
    if (!state) return actionModifiers(tail, objectEnd) ? action : 'unknown';
  }

  if (particle.test(tail[0])) {
    const end = nounEnd(tail, 1);
    if (end > 0 && /^(?:pawn|knight|bishop|rook|queen|king|piece)s?$/.test(tail[end - 1])) {
      return actionModifiers(tail, end) ? action : 'unknown';
    }
  }
  // Distance describes motion in “moved one square”, but can also
  // qualify a location (“trapped one square from safety”). The unit
  // alone cannot establish an embedded subject.
  // Without a direct object a passive agent can precede or follow
  // the offset (“moved one square to the left by the rook”).
  const measured = measure(tail, 0);
  const motion = measured && motionVerb.test(verb);
  if (observation.test(governor) && agent < 0
    && (intransitive.test(verb) || motion) && actionModifiers(tail, 0)) return action;

  while (trailingAdverb.test(tail.at(-1))) tail.pop();
  if (!tail.length) return 'state';
  if (measured) {
    tail.splice(0, 2);
    if (!tail.length) return 'unknown';
  }
  // A degree adverb can qualify the following prepositional phrase.
  if (preposition.test(tail[1]) && /^(?:deep|far|right|just|still|well|way|\w+ly)$/.test(tail[0])) tail.shift();
  if (particle.test(tail[0])) {
    if (tail.length === 1) return 'state';
    if (preposition.test(tail[1])) tail.shift();
  }
  return locationPhrase(tail) ? 'state' : 'unknown';
}

function coordinatedVerb(phrase) {
  let [verb, ...rest] = predicateWords(phrase);
  // A perfect auxiliary and its participle form one predicate.
  if (verb === 'have' || verb === 'had') {
    const action = predicateWords(rest.join(' '));
    if (finiteVerb(action[0])) [verb, ...rest] = action;
  }
  if (!finiteVerb(verb)) return false;
  if (recipient.test(rest[0])) {
    const role = complementRole(verb, rest[0], rest.slice(1).join(' '));
    if (role) return role === 'state';
  }
  // An embedded pronoun would already have won subject selection.
  // Never let an unresolved report inherit the speaker. In particular,
  // the “me” in “told me someone spotted” is not the whole object.
  const complement = reportComplement(verb, rest);
  if (complement?.length) {
    if (complement[0] === 'that') return false;
    return perception.test(verb) ? perceptionObject(complement) : topic(complement, false);
  }
  // Even an unfamiliar reporting verb can introduce a named or
  // unresolved actor. Do not inherit through a second predicate.
  if (rest.length > 1 && !topic(rest, false)) {
    if (rest.slice(1).some(word => finiteVerb(word) || /^(?:can|could|might|would|should|will)$/.test(word))) return false;
  }
  return true;
}

// A subject-form pronoun cannot be an object. For “you”, inspect the
// predicate on its right before deciding whether the earlier verb owns
// it. The response verb itself supplies that evidence for direct counts.
function subjectBoundary(lead, relative, subject, phrase) {
  if (!/^you$/i.test(subject) || /\bthat $/i.test(lead)) return true;
  const words = lead.trim().toLowerCase().split(/ +/);
  const governed = relative || words.some(finiteVerb);
  if (!governed) return true;
  const governor = words.at(-1);
  // An unparsed complement of a causative is not evidence that its
  // object acted. The outer predicate still has to verify the phrase.
  if (causative.test(governor)) return false;
  const role = complementRole(governor, subject, phrase);
  if (role) return role === 'action';
  const [verb] = predicateWords(phrase);
  return finiteVerb(verb) || introducesSubject(lead);
}

const denied = /\b(?:not|never)\b|n['’]t\b/i;
function humanSubject(before) {
  const clause = before.split(/[.!?;:]/).at(-1).trimEnd();
  // Keep the entire focus (including denial or a joint actor) outside
  // the relative predicate. Its objects cannot become new subjects.
  const focus = /\bit (?:was|is) ([^,]+?)(?:, not [^,]+,)? (?:who|that)\b/gi;
  const cleft = [...clause.matchAll(focus)].at(-1);
  const body = cleft ? clause.slice(cleft.index + cleft[0].length) : clause;
  const boundary = /,|\b(?:and|but|then|while)\b/i;
  const direct = directSubject.exec(body);
  if (direct) return assertsHuman(body.slice(0, direct.index), direct[1]);
  const humanFocus = !!cleft && /^you$/i.test(cleft[1]);
  if (cleft && modifiersOnly.test(body)) return humanFocus;

  const parts = body.split(boundary);
  const tail = parts.pop().trim();
  if (!parts.length || (tail && !modifiersOnly.test(' ' + tail))) return false;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    // Resolve the innermost clause first. Its subject is a boundary,
    // even if we cannot parse its predicate. Never try the observer
    // as a substitute for an unknown or denied embedded response.
    const subjects = [...part.matchAll(/\b(I|you|we|they|he|she)\b/gi)];
    for (const subject of subjects.reverse()) {
      const lead = part.slice(0, subject.index);
      const phrase = part.slice(subject.index + subject[0].length);
      if (!subjectBoundary(lead, cleft && i === 0, subject[1], phrase)) continue;
      const start = body.lastIndexOf(part) + subject.index;
      if (!assertsHuman(body.slice(0, start), subject[1]) || denied.test(phrase)) return false;
      return coordinatedVerb(phrase);
    }
    // Skip intervening modifiers and bare coordinated verbs only.
    if (denied.test(part) ||
      (part.trim() && !modifiersOnly.test(' ' + part.trim()) && !coordinatedVerb(part))) return false;
  }
  return humanFocus;
}

const otherReflexive = String.raw`(?:myself|ourselves|himself|herself|itself|themselves|yourselves)`;
const reflexiveBefore = new RegExp(String.raw`\b${otherReflexive}${modifiers},? *$`, 'i');
const reflexiveAfter = new RegExp(String.raw`^${modifiers},? *(?:by +)?${otherReflexive}\b`, 'i');

// “On my own” can describe the defender, but “on my own file”
// modifies a noun. Only read an adjacent, complete adverbial phrase.
const solo = String.raw`(?:all +)?on +(my|your|our|his|her|its|their) +own`;
const soloBefore = new RegExp(String.raw`\b${solo}${modifiers},? *$`, 'i');
const soloIntro = new RegExp(String.raw`(?:^|[.!?;:] |\b(?:and|but) )${solo},? +you${modifiers} +$`, 'i');
const possessionAfter = new RegExp(String.raw`^${modifiers},? *(?:by (?:you|yourself),? +)?(?:${solo}|on (?:my|your))\b`, 'i');

// Use the head noun to recognize compounds with unfamiliar modifiers.
// A count can quantify board features (“two central files”). With turns
// it needs an ordering (“first two moves”), otherwise it may be elapsed
// time. Never cross a clause, preposition or time unit to find a head.
const boardHead = /^(?:squares?|files?|ranks?|diagonals?|board|cent(?:er|re)|kingside|queenside|flank|wing|side|half|territory|camp|outpost|[a-h]-file|[a-h][1-8])$/;
const phraseBoundary = /^(?:and|but|or|then|yet|while|when|if|because|although|as|that|who|which|i|you|we|they|he|she|it|me|us|them|my|your|our|his|her|their|the|a|an|\w+sel(?:f|ves)|all|without|during|since|until)$/;
const timeBoundary = /^(?:before|after|ago|earlier|later|today|yesterday|tomorrow|plies|ply|seconds?|minutes?|hours?|days?)$/;

// A bare measure followed by a direction (“two files over”) locates
// the action. In “two central files” the quantity instead modifies an
// owned group. Look only at the continuation of this unit, so a later
// offset cannot take over a complete location such as “home rank”.
const distanceUnit = /^(?:squares?|files?|ranks?|diagonals?)$/;
const distanceModifier = /^(?: +(?:further|farther|more|directly|straight|diagonally|vertically|horizontally)\b){1,3}/i;
const distanceRelation = /^ +(?:away|apart|over|back(?:wards?)?|forwards?|ahead|behind|above|below|higher|lower|closer|beyond|up|down|to +(?:(?:the|my|your) +)?(?:left|right|north|south|east|west)|in +front +of)\b/i;

const sideOffset = new RegExp(String.raw`^ +(?:left|right)(?:$|[,.!?;:]| +of\b|(?: +(?:only|exactly))? +${NW} +(?:moves?|turns?|plies)\b)`, 'i');

// “Right” can intensify a time clause, “left” can describe the
// files, and “from” can introduce a time or a spatial reference.
// Require a directional use before discarding an owned group.
function measuredReference(text) {
  const tail = text.replace(distanceModifier, '');
  if (distanceRelation.test(tail) || sideOffset.test(tail) ||
    /^ +from +(?:me|you|here|there)\b/i.test(tail)) return { spatial: true };
  const from = /^ +from\b/i.exec(tail);
  if (!from) return { spatial: false, end: 0 };

  // A piece can modify a phase (“rook ending”) or a location
  // (“rook file”). Use the head of the immediate complement and
  // keep its endpoint so a later defender cue is still examined.
  const word = / +([\w-]+)/iy;
  word.lastIndex = text.length - tail.length + from[0].length;
  let inComplement = false, spatial = false, end = 0, previous;
  for (let i = 0; i < 11; i++) {
    const match = word.exec(text);
    if (!match) break;
    const token = match[1].toLowerCase();
    const next = /^ +([\w-]+)/i.exec(text.slice(word.lastIndex))?.[1].toLowerCase();
    if (token === 'near' && /^(?:end|edge|corner|side)$/.test(next)) continue;
    if (/^(?:end|start|beginning)$/.test(token) && next === 'of') {
      word.exec(text); // Skip the connecting “of”.
      inComplement = true;
      continue;
    }
    if (determiner.test(token)) continue;
    if (inComplement && token === 'and' && actorNoun.test(previous) && actorNoun.test(next)) continue;
    if (spatial && (/^(?:only|just|exactly)$/.test(token) || /^(?:moves?|turns?|plies|seconds?|minutes?)$/.test(next))) break;
    if (preposition.test(token) || phraseBoundary.test(token) || timeBoundary.test(token)) break;
    end = word.lastIndex;
    previous = token;
    // A complete board or phase noun fixes the reference. A later
    // adjunct (“a moment ago”) cannot change what the measure names.
    if (boardHead.test(token) || /^(?:edge|corner|rim|border)$/.test(token)) return { spatial: true, end };
    if (/^(?:moves?|turns?|games?|matches?|rounds?|start|beginning|opening|end|ending|endgame|middlegame|storm|trade|race)$/.test(token)) return { spatial: false, end };
    spatial = actorNoun.test(token) || token === 'promotion';
    if (spatial && !inComplement) break;
  }
  return { spatial, end };
}

function ownedLocationEnd(text) {
  const word = new RegExp(String.raw` +(?:(${OW})|(${NW})|[a-z][\w-]*)\b`, 'iy');
  let ordered = false, counted = false, afterQuantity = false;
  // Allow stacked modifiers and compound nouns, but keep the parse local.
  for (let i = 0; i < 8; i++) {
    const match = word.exec(text);
    if (!match) break;
    const token = match[0].trim().toLowerCase();
    if (boardHead.test(token)) {
      // “First two ranks” is already an ordered group, even if a
      // directional word follows it.
      const ref = measuredReference(text.slice(word.lastIndex));
      if (!ordered && afterQuantity && distanceUnit.test(token) && ref.spatial) return 0;
      return word.lastIndex + (ref.end ?? 0);
    }
    // “Near e4” is a prepositional phrase, unlike “near flank”.
    if (token === 'near' && /^ +[a-h][1-8]\b/i.test(text.slice(word.lastIndex))) break;
    afterQuantity = !!match[2] || /^(?:few|several|many|multiple)$/.test(token);
    if (/^(?:moves?|turns?)$/.test(token)) {
      if ((counted || token.endsWith('s')) && !ordered) break;
      return word.lastIndex;
    }
    if (match[1] || /^(?:last|next|previous)$/.test(token)) {
      if (counted) break;
      ordered = true;
    } else if (match[2]) {
      counted = true;
    } else if (phraseBoundary.test(token) || timeBoundary.test(token) ||
      (preposition.test(token) && token !== 'near')) break;
  }
  return 0;
}

function trailingCue(after) {
  let owner;
  for (;;) {
    if (reflexiveAfter.test(after)) return 'conflict';
    const cue = possessionAfter.exec(after);
    if (!cue) return owner;
    after = after.slice(cue[0].length);
    const end = ownedLocationEnd(after);
    if (end) {
      after = after.slice(end);
      continue; // A location may itself be followed by a defender cue.
    }
    // Plain possession can precede a separate solo cue, but never
    // identifies a defender by itself.
    if (!cue[1]) return owner;
    if (cue[1].toLowerCase() !== 'your') return 'conflict';
    owner = 'human';
  }
}

function humanDefense(text, m, re) {
  const before = text.slice(0, m.index);
  const after = exampleEnd(text.slice(m.index + m[0].length).split(/[.!?;:]|\b(?:and|but|while) (?:I|you) \w/i)[0]);
  // The count alone gets a receipt. A method, beneficiary or agent
  // outside its span may constrain the verdict without being verified.
  const activeVoice = re === active || !!m.groups?.subject;
  const priorCue = re === active && soloBefore.exec(before);
  const intro = re === active && soloIntro.exec(before);
  const nextCue = trailingCue(after);
  if (nextCue === 'conflict' || [intro, priorCue].some(cue => cue && cue[1].toLowerCase() !== 'your')) return false;
  const subject = priorCue ? before.slice(0, priorCue.index).replace(/, *$/, ' ') : before;
  if (re === active && !humanSubject(subject)) return false;
  if (m.groups?.subject && !/^you$/i.test(m.groups.subject)) return false;
  // Only human grades support this tally. A reflexive can contradict
  // that subject, but cannot supply a missing one. Scope it to the
  // defense predicate, not a preceding observer or a later clause.
  const lead = re === active ? subject : m[0].slice(0, m[0].toLowerCase().search(defense));
  if (reflexiveBefore.test(lead)) return false;
  if (priorCue && reflexiveBefore.test(priorCue[0])) return false;
  let agent = false;
  for (const by of after.matchAll(/\bby +(\w+)/gi)) {
    const word = by[1];
    if (/\bnot $/i.test(after.slice(0, by.index))) {
      if (/^you$/i.test(word)) return false;
      continue;
    }
    if (/^move$/i.test(word)) continue;
    // A cited reply is checked against its stop below, not a new agent.
    if (activeVoice && explanation.test(after) && /\bwas (?:stopped|parried|defused) $/i.test(after.slice(0, by.index))
      && exampleMove.test(text.slice(m.index + m[0].length + by.index + 3).replace(/^your /i, ''))) continue;
    if (/ing$/i.test(word) || (activeVoice && /^yourself$/i.test(word))) continue;
    if (agent || !/^you$/i.test(word)) return false;
    if (/^,? (?:and|or) (?!not\b)/i.test(after.slice(by.index + by[0].length))) return false;
    agent = true;
  }
  if (activeVoice || agent) return true;
  if (nextCue) return false; // Agreement cannot supply a missing subject.
  // Bare passive counts describe human grades. An explicit beneficiary
  // alone is insufficient to establish a defender.
  return !/\b(?:for (?:me|you)|on (?:my|your) side|by)\b/i.test(after) && !subjectOwner.test(before);
}

function receipt(m, ok) {
  return { token: m[0], span: [m.index, m.index + m[0].length], kind: 'count', ok: !!ok,
    via: ok ? 'game records and replayed positions' : null,
    ...(!ok && { why: 'the recorded positions do not support this tally' }) };
}

function uncastled(moves, color, turn = 10) {
  const own = moves.filter(m => m.color === color).slice(0, turn);
  return own.length === turn && !own.some(m => /^O-O/.test(m.san));
}

export function castleDate(text, m) {
  const before = text.slice(0, m.index);
  const after = text.slice(m.index + m[0].length);
  // A date must modify this run. A move mentioned in another clause
  // (for example, a queen move followed by “and now”) is not its date.
  const leading = /(?:^|[;.!?:—,]) *(?:(?:at|by|on) )?move (\w+)[,:— ]+(?:and )?(?:for the )?$/i.exec(before);
  if (/\bnow[, :—]*(?:for the )?$/i.test(before) || /^,? (?:even )?now\b/i.test(after)) return null;
  // A trailing adjunct must end here. If another predicate follows the
  // turn, its date cannot displace the position at emission.
  const trailing = /^ (?:at|by|on) move (\w+)(?=$|[,.!?;]| (?:and|but)\b)/i.exec(after)
    || /^, (?:at|by|on) move (\w+)(?=$|[.!?;])/i.exec(after);
  const date = leading || trailing;
  return date ? numOf(date[1]) : null;
}

// Count backwards to the first break, including the human's tenth move
// at emission. A later castle doesn't change the earlier observation.
function runMatches(text, m, facts, replay) {
  const n = numOf(m[1]);
  if (!completeHistory(facts) || !facts.current.startFen || !n || n > COUNT_CAP) return false;
  const seat = g => /^my$/i.test(m[2]) ? g.aiColor : g.humanColor;
  const moves = replay.current;
  // Without a stated date "still" refers to the position at emission.
  // Do not let an unrelated earlier turn erase a later castle.
  const date = castleDate(text, m);
  const turn = date ?? moves.filter(x => x.color === seat(facts.current)).length;
  if (turn < 10 || !uncastled(moves, seat(facts.current), turn)) return false;
  let run = 1;
  for (const g of facts.games) {
    const played = replay.game(g);
    if (!played) return false;
    if (!uncastled(played, seat(g.rec), turn)) break;
    if (++run > n) return false;
  }
  return run === n;
}

function deadlineMatches(text, re, m, facts, history, replay) {
  if (!completeHistory(facts) || !facts.current.startFen) return false;
  const actor = re === castles ? castleOwner(text, m) : /\b(?:I|my)\b/i.test(m[0]) ? 'aiColor' : 'humanColor';
  if (!actor) return false;
  const total = numOf(re === fraction ? m[2] : m[1]);
  const n = numOf(re === fraction ? m[1] : m[2]) ?? 0;
  // The opening move of the next game cannot add a move-ten observation.
  const current = replay.current;
  const include = current.filter(move => move.color === facts.current[actor]).length >= 10;
  if (current.length !== history.length || total > COUNT_CAP || total !== facts.games.length + Number(include)
    || (re === together && n !== total)) return false;
  const group = facts.games.map(g => [replay.game(g), g.rec[actor]]);
  if (include) group.push([current, facts.current[actor]]);
  if (group.some(([moves, color]) => !moves || moves.filter(x => x.color === color).length < 10)) return false;
  return group.filter(([moves, color]) => uncastled(moves, color) === (re !== castles)).length === n;
}

// Compact records retain the threat SAN in the grade detail. A tag
// identifies a candidate only. Rebuild both boards from the legal score.
function threatGrade(tags) {
  return tags?.find(t => t.tag === 'parried_threat' || t.tag === 'missed_threat');
}

function defenses(moves, grades, human, positions) {
  if (!moves?.length || !grades || !['w', 'b'].includes(human)) return null;
  const byPly = new Map(grades.map(h => [h.ply, h]));
  if (byPly.size !== grades.length) return null;
  const events = [];
  for (const [i, move] of moves.entries()) {
    if (move.color !== human) continue;
    const h = byPly.get(i + 1);
    // Repairing a hung-piece tag cannot establish that there were
    // no threats to count on this turn. Only a known [] can do so.
    if (h?.tagsUnknown || !Array.isArray(h?.tags) || h.tags.some(t => typeof t?.tag !== 'string' || !t.tag)
      || h.tags.filter(t => t.tag === 'parried_threat' || t.tag === 'missed_threat').length > 1) return null;
    const grade = threatGrade(h.tags);
    if (!grade) continue;
    const event = { ply: i + 1, turn: Number(move.before.split(' ')[5]), defender: move.color, action: move.san };
    events.push(event);
    const detail = /(?:threat of|was threatening) ([^ ;]+)/.exec(grade.detail || '')?.[1];
    const san = h.aiThreatBefore?.san || h.threat || detail;
    if (!san || (detail && detail !== san)) continue;
    const turn = { fenBefore: move.before, fenAfter: move.after, uci: move.lan };
    const next = moves[i + 1];
    const reply = next && { uci: next.lan, fenBefore: next.before, fenAfter: next.after };
    const verdict = threatOutcome(positions, turn, san, human === 'w' ? 'b' : 'w', null, [], reply);
    if (verdict.why !== 'no such threat before the move') {
      event.san = san;
      event.stopped = verdict.ok;
      event.missed = verdict.counterexample;
    }
  }
  return events;
}

function defenseTotals(facts, history, replay, window, seats) {
  if (!completeHistory(facts) || !facts.current.startFen) return null;
  const positions = boardEvidence(), rows = [];
  if (window === null) return null;
  for (const g of facts.games) {
    if ((window && window !== g) || seats.some(s => s !== g.humanColor)) continue;
    const row = replay.defense(g, () => defenses(replay.game(g), g.rec.humanMoves, g.humanColor, positions));
    if (!row) return null;
    rows.push(row);
  }
  if (history.length && (!window || window === facts.current) && seats.every(s => s === facts.current.humanColor)) {
    rows.push(replay.defense(facts.current, () => defenses(replay.current, history, facts.current.humanColor, positions)));
  }
  return rows;
}

export function repeatedDefense(facts, replay = evidence(facts, [])) {
  if (!completeHistory(facts)) return false;
  const positions = boardEvidence();
  let witnessed = 0;
  for (const g of facts.games) {
    const row = replay.defense(g, () => defenses(replay.game(g), g.rec.humanMoves, g.humanColor, positions));
    if (row?.some(e => e.stopped) && ++witnessed === 2) return true;
  }
  return false;
}

const turnNumber = String.raw`(?:\d+|${NW})\b`;
const turnList = String.raw`(?:(?:, *(?:and )?| and )(?:on )?(?:(?:move|turn) )?${turnNumber})+`;
const rangeEnd = String.raw`(?: (?:through|to) | *[-–] *)(?:(?:move|turn) )?(${turnNumber})`;
const turnLimit = new RegExp(String.raw`\b(between|in|during|on|at) (?:moves?|turns?) (${turnNumber})(?:${rangeEnd}|(${turnList}))?`, 'gi');
const boundLimit = new RegExp(String.raw`\b(before|after|by|through|from|until|to) (?:moves?|turns?) (${turnNumber})(?:${rangeEnd})?`, 'gi');
const ordinalLimit = new RegExp(String.raw`\b(before|after|by|through|on|at|until|in|during) (?:your|the) (${OW}) (?:move|turn)\b`, 'gi');

function selectTurns(events, [, prep, first, end, list]) {
  const a = numOf(first), op = prep.toLowerCase();
  if (!a) return [];
  if (list) {
    const turns = [...list.matchAll(new RegExp(turnNumber, 'gi'))].map(m => numOf(m[0]));
    if (turns.some(t => !t)) return [];
    // "Between 1 and 3" includes 2. "On 1 and 3" does not.
    if (op !== 'between') {
      const selected = new Set([a, ...turns]);
      return events.filter(e => selected.has(e.turn));
    }
    if (turns.length !== 1) return [];
    end = turns[0];
  }
  const b = numOf(end);
  if (end && (!b || b < a)) return [];
  switch (op) {
    case 'between': return events.filter(e => e.turn >= a && e.turn <= b);
    case 'from': return events.filter(e => e.turn >= a && (!b || e.turn <= b));
    case 'after': return events.filter(e => e.turn > a);
    case 'before': case 'until': return events.filter(e => e.turn < a);
    case 'during': case 'in': case 'on': case 'at': return events.filter(e => e.turn >= a && e.turn <= (b || a));
    default: return events.filter(e => e.turn <= a);
  }
}

const exampleMarker = /\b(?:including|such as)\s+/i;
const exampleJoin = /^(?:,? (?:and|or|plus|as well as),? |, )/i;
const exampleMove = new RegExp('^' + SAN_RE.source);
const defenseSeat = /\b(?:as|playing) (white|black)\b/gi;
// The boundary and item parser must consume the same complete reference.
// Otherwise "the second one" can restart at "one" and lose its index.
const indexed = String.raw`(?:the )?(${OW}|other|last|next|former|latter)(?: (?:one|threat))?`;
const linkedReply = String.raw`(?:another(?: (?:one|threat))?|${indexed})`;
const reference = String.raw`(?:one|${linkedReply}) `;
const exampleRef = new RegExp('^' + reference, 'i');
const explanation = new RegExp(',? (?:and )?(?=' + reference + '(?:with|by playing|on move|was|came|occurred|happened)\\b)', 'i');
const exampleTurn = new RegExp(String.raw`^on move (${turnNumber})`, 'i');

function describesMove(event, move, defense) {
  if (move[1] !== (defense ? event.action : event.san)) return false;
  const number = /^(\d+)(\.{1,3})/.exec(move[0]);
  if (!number) return true;
  const mover = number[2] === '.' ? 'w' : 'b';
  if (event.turn !== Number(number[1])) return false;
  return defense ? mover === event.defender : mover !== event.defender;
}

// Keep the reference until the cited threats have been assigned to stops.
// A reply may give a date, a move, or both on the same event.
function exampleList(text, defense, offset) {
  let rest = text.trim().replace(/[, .!?]+$/, '');
  const inOrder = /,? in that order$/i.test(rest);
  if (inOrder) rest = rest.replace(/,? in that order$/i, '');
  const end = offset == null ? null : offset + rest.length;
  const both = /^both /i.test(rest);
  if (both) rest = rest.slice(5);
  const items = [];
  for (;;) {
    const adverb = /^(also|then|later),? /i.exec(rest);
    if (adverb) rest = rest.slice(adverb[0].length);
    const ordered = inOrder || /^(then|later)$/i.test(adverb?.[1]);
    const ref = defense && exampleRef.exec(rest);
    if (ref) {
      rest = rest.slice(ref[0].length);
      // A finite predicate still describes this item. Do not interpret
      // an unspecified "was X" as a defense or discard a denial.
      rest = rest.replace(/^was (?:stopped|parried|defused) by /i, 'with ')
        .replace(/^was (?=with |by playing |on move )/i, '')
        .replace(/^(?:came|occurred|happened) (?=on move )/i, '');
    }
    if (!defense) rest = rest.replace(/^(?:(?:my |the )?threats? of (?:my )?|my |the )/i, '');
    let turn = defense && exampleTurn.exec(rest);
    if (turn) rest = rest.slice(turn[0].length);
    const withMove = defense && /^ ?(?:with|by playing) (?:your )?/i.exec(rest);
    if (withMove) rest = rest.slice(withMove[0].length);
    const move = exampleMove.exec(rest);
    if (!move && (!turn || withMove)) return null;
    const start = move && end != null ? end - rest.length : null;
    if (move) rest = rest.slice(move[0].length);
    if (defense && !turn && rest.startsWith(' ')) {
      turn = exampleTurn.exec(rest.slice(1));
      if (turn) rest = rest.slice(1 + turn[0].length);
    }
    const ordinal = ref?.[1]?.toLowerCase();
    const span = start == null ? null : [start, start + move[0].length];
    items.push({ ordered, ordinal, span, matches: e =>
      (!turn || e.turn === numOf(turn[1])) && (!move || describesMove(e, move, defense)) });
    if (!rest) return both && items.length !== 2 ? null : items;
    const join = exampleJoin.exec(rest);
    if (!join) return null;
    rest = rest.slice(join[0].length).replace(/^(?:including|such as) /i, '');
  }
}

// An ordinal refers to the named list in its stated order. Without a
// list it refers to the stopped events in chronological order. Try a
// different witness if a repeated SAN cannot support the later details.
function stoppedExamples(events, threats, replies) {
  if (!threats || !replies) return false;
  const stops = events.filter(e => e.stopped);
  // Reject impossible tails before enumerating assignments for repeated
  // notation. Each item needs a witness and each stop can be used once.
  function assign(items, pool, accept, chosen = []) {
    if (!chosen.length && (items.length > pool.length || items.some(item => !pool.some(item.matches)))) return false;
    if (chosen.length === items.length) return accept(chosen);
    const { ordered, ordinal, matches } = items[chosen.length];
    const position = ordinal && ordinal !== 'other' ? numOf(ordinal) : undefined;
    if (position !== undefined && !position) return false;
    if (ordinal === 'other' && (pool.length !== 2 || chosen.length !== 1)) return false;
    for (const event of pool) {
      if (position && event !== pool[position - 1]) continue;
      if (ordered && chosen.length && stops.indexOf(event) <= stops.indexOf(chosen.at(-1))) continue;
      if (chosen.includes(event) || !matches(event)) continue;
      const assignment = assign(items, pool, accept, [...chosen, event]);
      if (assignment) return assignment;
    }
    return false;
  }
  return assign(threats, stops, named => assign(replies, named.length ? named : stops, chosen => chosen));
}

// Peel complete outer qualifiers from the right. In "one on move N"
// the date belongs to the item and must not filter the denominator.
const gameQualifier = new RegExp('(?:in )?(?:' + REF_RE.source + ')', 'gi');
const outerQualifier = new RegExp('(?:' + [defenseSeat, boundLimit, ordinalLimit, turnLimit, gameQualifier]
  .map(re => re.source).join('|') + ')$', 'i');

function splitExplanation(after) {
  const detail = explanation.exec(after);
  if (!detail) return { outer: after, replies: [] };
  const start = detail.index + detail[0].length;
  const { suffix, replies } = replyList(after.slice(start));
  return { outer: after.slice(0, detail.index) + suffix, replies };
}

function replyList(text, offset) {
  let rest = text.replace(/[, .!?]+$/, '');
  for (;;) {
    const suffix = outerQualifier.exec(rest);
    if (!suffix) break;
    const lead = rest.slice(0, suffix.index).trimEnd();
    if (/^on move /i.test(suffix[0]) && !lead.endsWith(',')) break;
    rest = lead.replace(/,$/, '');
  }
  return { suffix: text.slice(rest.length), replies: exampleList(rest, true, offset) };
}

// Stop consuming examples only when a new subject has its own predicate.
// A conjunction alone can still introduce a further required witness.
const boardSubject = String.raw`(?:${SAN_RE.source}|(?:my|your) (?:king|queen|rook|bishop|knight|pawn))`;
const exampleSubject = new RegExp(String.raw`,? (?:and |but |while |then )?(?:(?:right )?now |here )?(which|that|it|this|we|they|the [a-z]+|${boardSubject}(?= (?:is(?:n't)?|remains)\b)) `, 'gi');
function exampleEnd(after) {
  const proposal = joinedOccupancy.exec(after);
  if (proposal) after = after.slice(0, proposal.index);
  for (const m of after.matchAll(exampleSubject)) {
    if (!m[0].includes(',') && !/ (?:and|but|while|then) /i.test(m[0])) continue;
    // "The second was ..." points into the list even though it has a
    // finite verb. Only a separate subject can end the example sequence.
    if (exampleRef.test(m[1] + ' ')) continue;
    const predicate = after.slice(m.index + m[0].length);
    if (/^(?:was|came|occurred|happened) (?:with|by|on move|stopped|parried|defused)\b/i.test(predicate)) continue;
    const [verb] = predicateWords(predicate);
    if (finiteVerb(verb) || /^(?:is(?:n't)?|remains|are|can|could|will|would)$/.test(verb)) return after.slice(0, m.index);
  }
  return after;
}

// A repeated subject can introduce another tally, or point back to
// this one. An additional stop also needs its own witness.
const defenseBoundary = new RegExp(String.raw`[;:]|\b(?:and(?: then| later| also)?|but|while|though|then) (?=(?:I|you)\b|${indexed} (?:was|came|occurred|happened|with|by playing|on move)\b)`, 'gi');
const resumed = new RegExp(String.raw`^(you|I)\b(.*?) (?:${defense.source}) (?=${linkedReply}\b|one (?:with|by playing) )`, 'i');

// Parse coordinated objects in their original slices. A conversational
// aside can interrupt a list, but a new tally starts a different list.
function defenseTail(text, start, dates) {
  const tail = text.slice(start);
  const joins = [...tail.matchAll(defenseBoundary)];
  const detail = splitExplanation(exampleEnd(tail.slice(0, joins[0]?.index)));
  if (!detail.replies) return null;
  for (const [i, join] of joins.entries()) {
    if (join[0] === ';' || join[0] === ':') break;
    const subject = join.index + join[0].length;
    const clause = tail.slice(subject, joins[i + 1]?.index);
    const verb = resumed.exec(clause);
    if (!verb && !exampleRef.test(clause)) {
      if (active.test(clause) || passive.test(clause) || continuedDefense.test(clause) || defenseRate(clause)) {
        detail.next = start + subject;
        break;
      }
      continue;
    }
    // Find the object before deciding whether its subject and modifiers
    // are supported. An unfamiliar modifier must not hide a further stop.
    if (verb && (verb[1].toLowerCase() !== 'you' ||
        !modifiersOnly.test(verb[2].replace(/ (?:then|later)\b/gi, '')))) detail.invalid = true;
    const prefix = verb?.[0] || '';
    const offset = start + subject + prefix.length;
    const item = exampleEnd(clause.slice(prefix.length));
    if (verb) {
      const ref = exampleRef.exec(item);
      if (!ref || !/^(?:with|by playing|on move) /i.test(item.slice(ref[0].length))) return null;
      if (exampleTurn.test(item.slice(ref[0].length))) dates.push(offset + ref[0].length);
    }
    const { replies, suffix } = replyList(item, offset);
    if (!replies) return null;
    if (/\b(?:then|later) /i.test(join[0] + prefix)) replies[0].ordered = true;
    detail.replies.push(...replies);
    detail.outer += suffix;
  }
  return detail;
}

// Filter the verified turns, never the stored grades or a previously
// computed ratio. A second clause can use a different game or interval.
function scopedDefenses(text, m, facts, history, replay, windowFor, dates, moves, windows) {
  const join = [...text.slice(0, m.index).matchAll(defenseBoundary)].at(-1);
  const start = join ? join.index + join[0].length : 0;
  const before = text.slice(start, m.index);
  const detail = defenseTail(text, m.index + m[0].length, dates);
  if (!detail) return null;
  const { outer, replies } = detail;
  // Reserve the exact occurrence even when a grade is missing. The
  // general history check must not fall back to an unrelated play.
  for (const { span } of replies) if (span) moves.set(span[0], { end: span[1] });
  if (detail.invalid) return null;
  const clause = before + m[0] + outer;
  if (/\b(?:your(?! opponent's)|our)\b/i.test(m[0])) return null;
  const seats = [...clause.matchAll(defenseSeat)].map(x => x[1][0].toLowerCase());
  let window = windowFor?.(clause, facts);
  // A coordinated second tally can retain the first tally's game,
  // but never its narrower turn filter or examples.
  if (window === undefined) window = windows.get(start);
  if (detail.next != null) windows.set(detail.next, window);
  const rows = defenseTotals(facts, /\bearlier games\b/i.test(clause) ? [] : history, replay, window, seats);
  if (!rows || rows.some(r => !r)) return null;
  // History is newest first, but each score runs forward.
  let events = rows.reverse().flat();
  let scoped = clause;
  for (const re of [turnLimit, boundLimit, ordinalLimit]) {
    for (const limit of scoped.matchAll(re)) events = selectTurns(events, limit);
    scoped = scoped.replace(re, '');
  }
  // A claim about the other side cannot inherit the human's grades.
  const tail = text.slice(m.index + m[0].length);
  if (/^,? (?:and|but) I (?:parried|stopped|defused) (?:all|both)\b/i.test(tail)) return null;
  if (/^,? (?:and|but) never missed (?:one|any)\b/i.test(tail) && !events.every(e => e.stopped)) return null;
  const marker = exampleMarker.exec(scoped);
  if (!replies.length && !marker) return events;
  const threats = marker ? exampleList(scoped.slice(marker.index + marker[0].length)
    .replace(gameQualifier, '').replace(defenseSeat, '').replace(/\s+/g, ' '), false) : [];
  const matched = stoppedExamples(events, threats, replies);
  if (!matched) return null;
  if (window && window !== facts.current) {
    for (const [i, { span }] of replies.entries()) {
      if (span) moves.set(span[0], { end: span[1], game: window, ply: matched[i].ply });
    }
  }
  return events;
}

function supported(m, events) {
  if (!events?.length) return false;
  const total = events.length, stopped = events.filter(e => e.stopped).length, denominator = numOf(m[2]);
  if (m[1] === 'not all') return events.some(e => e.missed);
  if (denominator != null && denominator !== total) return false;
  if (/^(?:most|(?:a|the) majority|the bulk|(?:more than|over) half)$/i.test(m[1])) return stopped * 2 > total;
  if (/^(all|every|both)$/i.test(m[1])) return stopped === total && (!/^both$/i.test(m[1]) || total === 2);
  const n = numOf(m[1]) ?? 0;
  const upper = stopped + events.filter(e => e.stopped == null).length;
  if (/\bat least /i.test(m[0])) return stopped >= n;
  if (/\bmore than /i.test(m[0])) return stopped > n;
  if (/\bat most /i.test(m[0])) return upper <= n;
  if (/\bfewer than /i.test(m[0])) return upper < n;
  return stopped === upper && n === stopped;
}

const endingRun = new RegExp(String.raw`\b(you|I) reached move (10|ten) uncastled for the (${OW}) game (?:running|straight|in a row)\b`, 'i');

export function tallyChecks(text, facts, history, replay = evidence(facts, history), windowFor, dated = new Map(), moves = new Map()) {
  const out = defenseHistory(text, facts, history, replay);
  const ending = endingRun.exec(text);
  if (ending && !facts?.current) return [...out, receipt(ending, false)];
  if (ending) {
    const earlierOnly = /\b(?:previous|prior|earlier|past) games\b|\bbefore (?:this|today|now)\b/i.test(text);
    const invalid = /\b(?:not|never|neither)\b|n't\b/i.test(text);
    // Split at the requested deadline, independent of later castling.
    const turn = numOf(ending[2]), n = numOf(ending[3]), witnesses = [];
    let known = !invalid && completeHistory(facts);
    for (const g of earlierOnly ? facts.games : [facts.current, ...facts.games]) {
      const moves = g === facts.current ? replay.current : replay.game(g);
      if (!moves) { known = false; break; }
      const side = /^you$/i.test(ending[1]) ? g.humanColor : (g.humanColor === 'w' ? 'b' : 'w');
      if (!uncastled(moves, side, turn)) break;
      witnesses.push({ game: g.num, ply: turn * 2 - Number(side === 'w'), side });
    }
    const c = receipt(ending, known && n <= COUNT_CAP && witnesses.length === n);
    if (c.ok) c.witnesses = witnesses;
    out.push(c);
  }
  for (const m of text.matchAll(new RegExp(pawnOrdinal, 'gi'))) {
    if (numOf(m[2]) > COUNT_CAP) continue; // overFiveChecks supplies the policy receipt
    out.push(receipt({ 0: m[1], index: m.index }, pawnOrdinalMatches(m, facts, history, replay)));
  }
  for (const m of text.matchAll(new RegExp(castleRun, 'gi'))) out.push(receipt(m, runMatches(text, m, facts, replay)));
  for (const re of [fraction, together, castles]) for (const m of text.matchAll(new RegExp(re, 'gi'))) {
    out.push(receipt(m, deadlineMatches(text, re, m, facts, history, replay)));
  }
  // All counts on this pass share the same replay, but each chooses
  // its own game window before summing the verified defenses.
  const dates = [], windows = new Map();
  const totals = m => scopedDefenses(text, m, facts, history, replay, windowFor, dates, moves, windows);
  function record(m, ok) {
    out.push(receipt(m, ok));
    // A date without its own SAN must come from the same assignment.
    for (const offset of dates) dated.set(offset, !!ok);
    dates.length = 0;
  }
  // Resolve in speech order even when a shortened count precedes a full one.
  const counts = [...defenseRates(text)].map(m => ({ m }));
  for (const pattern of [active, passive, continuedDefense]) {
    for (const m of text.matchAll(new RegExp(pattern, 'gi'))) counts.push({ m, pattern });
  }
  for (const { m, pattern } of counts.sort((a, b) => a.m.index - b.m.index)) {
    if (!pattern) {
      const quantity = /always/i.test(m[2]) ? 'all' : /never|any/i.test(m[2]) ? 'zero'
        : /^all$/i.test(m[2]) ? 'not all' : 'most';
      const events = totals(m);
      record(m, /^you$/i.test(m[1]) && (m[2] === 'repeated'
        ? events?.filter(e => e.stopped).length >= 2 : supported([m[0], quantity], events)));
      continue;
    }
    // "You parried one threat ... and you parried one on move N."
    const re = pattern === continuedDefense ? active : pattern;
    if (pattern === continuedDefense && !active.test(text.slice(0, m.index))) continue;
    // Only human turns carry defense grades.
    const ok = humanDefense(text, m, re) && ![m[1], m[2]].some(word => numOf(word) > COUNT_CAP)
      && supported(m, totals(m));
    record(m, ok);
  }
  return out;
}

// A repeat needs distinct games. A universal needs a witness in every
// game, including the one being reviewed. A missed threat can be shown
// directly by the attacking move that followed the human turn.
function defenseHistory(text, facts, history, replay) {
  const misses = /\bmissing (?:my threats|what I'm threatening) [^.;]*?\bevery (?:one of our games|game)\b/i.exec(text);
  const parries = /\b(?:parrying (?:my )?threats|you(?:'ve| have) (?:parried|stopped) (?:my )?threats)(?: like this)?(?: (?:is|has become) a (?:genuine |real )?(?:pattern|strength)(?: for you)?)? across our games\b/i.exec(text);
  const realization = /\b(?:spotting|recognizing) threats [^.;]*?\bevery game\b/i.exec(text);
  const rate = /\b(?:you|I)(?:'ve| have) parried threats more often than (?:you|I)(?:'ve| have) missed them\b/i.exec(text);
  if (realization || rate) return [receipt(realization || rate, false)];
  const match = misses || parries;
  if (!match) return [];
  if (!facts?.games || /\b(?:never|not|neither|no|earlier games only)\b|n't\b/i.test(text)) return [receipt(match, false)];
  const rows = defenseTotals(facts, history, replay, undefined, []);
  const games = [...facts.games, facts.current];
  const witnesses = [];
  for (const [i, row] of (rows || []).entries()) {
    const game = games[i];
    const event = row.find(e => misses ? e.missed : e.stopped);
    if (event) witnesses.push({ game: game.num, ...event });
  }
  const c = receipt(match, games.length > 1 && (misses ? witnesses.length === games.length : witnesses.length >= 2));
  if (c.ok) c.witnesses = witnesses;
  return [c];
}
