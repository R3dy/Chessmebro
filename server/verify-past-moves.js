// A named game owns occurrences, not SAN strings. Resolve the reference
// before looking at legal moves, engine lines or the current score.
import { extractSanTokens } from './chess/motifs.js';
import { REF_RE, resolveRef } from './verify-callbacks.js';
import { verifiedGame, verifiedMove } from './verify-record.js';

const clean = s => String(s || '').replace(/[+#]/g, '');
const current = /\b(?:now|currently|today|tonight|this (?:time|game|round)|on this board|in this position)\b/i;
const boundary = /[,;—–]|\b(?:and|but|while|whereas|yet|unlike)\b/i;
const choiceJoin = /^\s*(?:,|,?\s*(?:or|and))\s*$/i;
const conditionalVerb = /\bif\s+(I|you|White|Black)\s+plays?\s*$/i;
const proposalVerb = /\b(I|you|White|Black)\s+(?:can(?:not|['’]t)?|could(?:n['’]t)?)\s+(?:\w+\s+){0,3}(play|reply with)\s*$/i;
const proposalJoin = /^\s*(?:now|here)?\s*,?\s*(?:(?:and|but|yet|or)\s+)?(?:(?:now|here|independently|also)\s+)*(then\s+)?$/i;
// A player or turn can precede a sibling ("for Black Qd2 is legal")
// or follow it. Stop at the adjacent assertion in either direction.
const liveFact = /\b(?:(?:for|by|as)\s+(White|Black|me|you)(?:\s+personally)?|(?:at|on|in)\s+(move|ply)\s+(\d+))\b/gi;
const fronted = new RegExp('(?:^|[,;]|\\b(?:and|but|yet|or)\\b)\\s*((?:' + liveFact.source + ',?\\s+)+)$', 'i');
const trailing = new RegExp('^(?:,?\\s+' + liveFact.source + ')+', 'i');
const legalityVerb = /^\s*(?:is|isn['’]t|remains)\s+(?:(?:not|also|still|\w+ly)\s+)*(?:an?\s+)?(?:legal|illegal|playable)\b/i;

// Reserve the whole prefix before reading the preceding nomination.
// A run of facts without a following proposal still belongs to the rank.
function proposalPrefixes(text, tokens) {
  const prefixes = new Map();
  let previous = 0;
  for (const t of tokens) {
    const end = t.index + t.token.length, start = end - t.raw.length;
    const gap = text.slice(previous, start);
    previous = end;
    // Reserve the date/player before a new subject and past-tense
    // verb. Without that subject, "and at ply 4" qualifies the rank.
    const played = t.numbered && /\b(you|I|White|Black)\s+(?:also\s+)?(?:played|chose|tried)\s+$/i.exec(gap);
    if (played) {
      const front = recordedPrefix(gap.slice(0, played.index)) || '';
      const back = trailing.exec(text.slice(end))?.[0] || '';
      if ((front + back).match(liveFact)) {
        const from = start - played[0].length - front.length;
        prefixes.set(t, { start: from, played: {
          actor: played[1], facts: front + back, span: [from, end + back.length],
        } });
      }
      continue;
    }
    if (t.numbered && recordedRank.test(text.slice(end))) {
      const leading = recordedPrefix(gap);
      if (leading && /(?:^|[,;]|\b(?:and|but|yet|whereas))\s*$/i.test(gap.slice(0, -leading.length))) {
        prefixes.set(t, { start: start - leading.length });
      }
      continue;
    }
    const proposal = proposalVerb.exec(gap);
    if (!proposal && !legalityVerb.test(text.slice(end))) continue;
    const prefix = fronted.exec(proposal ? gap.slice(0, proposal.index) : gap)?.[1];
    if (prefix) prefixes.set(t, { prefix, start: start - prefix.length - (proposal?.[0].length || 0) });
  }
  return prefixes;
}

function qualifyProposal(before, proposal, t, tail, claim) {
  const length = claim?.length || 0;
  const after = trailing.exec(tail.slice(length))?.[0] || '';
  if (!before && !after) return claim;
  const result = { ...claim, length: length + after.length };
  if (before) result.offset = -before.length - (proposal?.[0].length || 0) - t.raw.length;
  for (const [, actor, unit, number] of (before + after).matchAll(liveFact)) {
    if (actor) (result.actors ??= []).push(actor);
    else if (/ply/i.test(unit)) (result.plies ??= []).push(Number(number));
    else (result.turns ??= []).push(Number(number));
  }
  return result;
}

// A live option can name an objective rank. An unnumbered
// preference needs an explicit engine attribution. "My first choice"
// is personal even if the option has a move number.
const rankPredicate = /\s+(?:(?:not|never|also|still|\w+ly)\s+)*(?:the\s+)?((?:(?:engine|computer|stockfish)['’]s\s+)?(?:top (?:choice|move)|best move|first choice))\b/.source;
const optionRank = new RegExp(/^\s*(?:is|isn['’]t|remains)/.source + rankPredicate, 'i');
// A recorded nomination can carry its own date and player on either
// side of the verb. Read only contiguous qualifiers, never an explanation
// or another assertion. The SAN itself is a separate occurrence proof.
const rankFact = `(?:${liveFact.source}|(?:(?:in|during|from)\\s+)?(?:${REF_RE.source}|that game\\b)(?!\\s+(?:White|Black|you|I)\\b))`;
// A coordinated date may open a new assertion ("and last game White
// won ..."). Only join a player or turn directly across a conjunction.
const rankFacts = `(?:,?\\s+(?:${rankFact}|and\\s+${liveFact.source}))*`;
const recordedRank = new RegExp(`^${rankFacts},?\\s+was(?:n['’]t|\\s+(?:not|never))?${rankFacts},?${rankPredicate}${rankFacts}`, 'i');
const rankPrefix = new RegExp(`\\b${rankFact}${rankFacts},?\\s+$`, 'i');

function recordedPrefix(gap) {
  const clause = /\bwas(?:n['’]t)?\b/i.test(gap) ? gap.split(/\b(?:but|and|yet|whereas)\b/i).at(-1) : gap;
  return rankPrefix.exec(clause)?.[0];
}

function playerAgrees(actor, color, human) {
  if (/^(me|I|you)$/i.test(actor)) return human === /^you$/i.test(actor);
  return color === actor[0].toLowerCase();
}

function turnAgrees(facts, ply, color, human) {
  for (const [, actor, unit, number] of facts.matchAll(liveFact)) {
    if (!actor) {
      if (Number(number) !== (/ply/i.test(unit) ? ply : Math.ceil(ply / 2))) return false;
    } else if (!playerAgrees(actor, color, human)) return false;
  }
  return true;
}

const qualifier = new RegExp(/,?\s+(?:and\s+)?/.source + '(?:' + [
  /(?<date>(?:at|on|in)\s+(?:ply|move)\s+\d+)/,
  /(?<opinion>for\s+(?:me|you)\s+personally|in\s+my\s+(?:opinion|view)|according\s+to\s+me|personally)/,
  /(?<actor>(?:for|by|as)\s+(?:White|Black|me|you))/,
  /(?<engine>according\s+to\s+(?:the\s+)?(?:engine|computer|stockfish)|in\s+(?:the\s+)?(?:engine|computer|stockfish)['’]s\s+(?:opinion|view))/,
  /(?:right\s+)?(?:here|now)|in\s+this\s+position/,
].map(re => re.source).join('|') + ')\\b', 'iy');

// Bind a present-tense nomination to its own SAN, including when it
// leads the list. Only adjacent modifiers belong to it. In particular
// a date or opinion in the next assertion cannot qualify this one.
function nomination(tail, end, numbered) {
  const match = optionRank.exec(tail);
  if (!match) return null;
  let engine = /^(?:engine|computer|stockfish)/i.test(match[1]);
  let personal = false, length = match[0].length;
  let constraints = [];
  // Scan complete complements. A coordinated prepositional phrase can
  // extend the nomination, but a new assertion starts its own scope.
  qualifier.lastIndex = length;
  for (let m; (m = qualifier.exec(tail));) {
    // "and on move 20 I played ..." introduces another subject.
    if (/^,|\band\b/i.test(m[0]) && /^\s*,?\s*(?:I|you|White|Black|(?:\d+\.\s*)?[KQRBN]?[a-h][1-8])\b/i.test(tail.slice(qualifier.lastIndex))) break;
    const { date, actor, opinion, engine: attributed } = m.groups;
    // "For you personally" may introduce a subjective preference or
    // name the player in an engine claim. Attribution can come last.
    const player = opinion && /^for\s+(me|you)\b/i.exec(opinion);
    if (player) {
      const stop = end + qualifier.lastIndex;
      constraints.push({ token: opinion, span: [stop - opinion.length, stop],
        kind: 'mover', value: player[1], personal: true });
    }
    const token = date || actor;
    if (token) {
      const stop = end + qualifier.lastIndex;
      const [name, value] = token.split(/\s+/).slice(-2);
      constraints.push({ token, span: [stop - token.length, stop],
        kind: actor ? 'mover' : name.toLowerCase(), value: actor ? value : Number(value) });
    } else if (attributed) engine = true;
    else if (opinion) personal = true;
    else continue;
    length = qualifier.lastIndex;
  }
  if (!numbered && !engine) return null;
  const start = match[0].length - match[1].length;
  const preference = { preference: true, length };
  if (!engine) constraints = constraints.filter(c => !c.personal);
  if (personal && !engine && !constraints.length) return { ...preference, recommendation: true };
  return { ...preference, rank: { token: tail.slice(start, length), span: [end + start, end + length],
    denied: /(?:n['’]t|not|never)\b/i.test(match[0]), personal: personal && !engine, constraints } };
}

const passive = /^\s*(?:was|had been)\s+(?:(?:also|just|\w+ly)\s+){0,2}played(?: by (me|you))?\b/i;
const owner = /\b(my|your|I|you)\s+(?:(?:also|then|just|finally|actually|\w+ly)\s+){0,3}(?:(?:played|chose|tried|moved|went(?: for)?|answered with|replied with|took with|captured with)\s+)?$/i;
const piece = { k: 'king', p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };

// Read the words adjacent to this occurrence only. A following date can
// belong to the move ("Ba6 was played last game") or introduce the next
// clause ("Ba6 works here, last game you played ...").
function reference(text, refs, move, prev, next) {
  const { start, end } = move;
  const played = passive.exec(text.slice(end, next));
  move.who = played?.[1] || owner.exec(text.slice(0, start))?.[1];
  const before = refs.findLast(r => r.end <= start);
  const after = refs.find(r => r.start >= end && r.end <= next &&
    (!text.slice(end, r.start).includes(',') || /^\s*[,;.!?—–]/.test(text.slice(r.end))) &&
    !/['’]s$/i.test(text.slice(r.start, r.end)) && !/^['’]s\b/.test(text.slice(r.end)) &&
    /^\s*(?:(?:collected|took|captured) it|cost (?:you|me) (?:a|the) \w+)?\s*,?\s*(?:(?:back )?(?:from|in|during) )?$/i.test(
      text.slice(end, r.start).replace(passive, '')));
  const gap = text.slice(Math.max(prev, before?.end || 0), start);
  const left = gap.split(boundary).at(-1);
  const right = text.slice(end, next).split(boundary)[0];
  const contrast = /\b(?:but|whereas|yet|unlike)\b/i.test(gap);
  // Read the entire recorded nomination before defaulting a contrast to
  // this game. A date on another assertion must not travel across "but".
  const ranked = move.t.numbered && recordedRank.exec(text.slice(end, next));
  if (ranked) {
    const front = recordedPrefix(text.slice(prev, start));
    const from = front ? start - front.length : start;
    const stop = end + ranked[0].length;
    const dates = refs.filter(r => r.start >= from && r.end <= stop);
    if (before && before.end > prev && !contrast && !dates.includes(before) &&
        !/\b(?:and|was)\b/i.test(gap)) dates.unshift(before);
    const that = /\bthat game\b/i.exec(ranked[0]);
    if (that) dates.push({ start: end + that.index, end: end + that.index + that[0].length, where: before?.where });
    const date = dates.find(r => !r.where?.current);
    const at = ranked[0].search(/\w/) + end;
    move.rank = { token: text.slice(at, stop), span: [at, stop], facts: text.slice(from, stop) };
    if (front && front.match(liveFact)) {
      const token = front.replace(/,?\s+$/, '');
      move.rank.annotation = { token, span: [from, from + token.length] };
    }
    if (date) {
      move.conflict = dates.some(r => !sameGame(date, r));
      return date;
    }
    if (dates.length || (contrast && !left.trim())) {
      move.current = true;
      return null;
    }
  }
  if (after && !after.where?.current) {
    if (before && before.end > prev && !boundary.test(text.slice(before.end, start)) && !sameGame(before, after)) move.conflict = true;
    return after;
  }

  const here = /\bhere\b/i;
  const live = current.test(text.slice(before?.end || prev, start)) || current.test(right) || here.test(left) ||
    (here.test(right) && !/\b(?:was|were|left|played|collected|took)\b/i.test(right));
  const conditional = conditionalVerb.exec(left);
  const proposal = move.play;
  // A current legality claim needs a legal move on this turn. An earlier
  // score, a standing piece and a hypothetical line cannot stand in for it.
  const legal = (move.predicate?.length && (live || contrast || !before)) ||
    /^\s*(?:is|looks|remains|would be)\b.*\b(?:legal|playable|possible|available)\b/i.test(right);
  const action = /^\s*(?:(?:also|still|even|might|could|would|\w+ly)\s+)*(?:works?|wins?|plays?)\b/i.test(right);
  if (conditional || move.response || legal || (proposal && (live || contrast || /\bcan/i.test(proposal[0]))) ||
      (action && (live || contrast || here.test(gap))) || (live && /^\s*(?:now|here|today|this time)\b/i.test(right))) {
    move.legalHere = true;
    move.conditional = !!conditional;
    move.actor = conditional?.[1] || proposal?.[1] || /\b(my|your)\s+$/i.exec(left)?.[1];
    return null;
  }
  if (live || after?.where?.current || (contrast && !/\b(?:played|took|collected|replied|answered|was|were)\b/i.test(left + ' ' + right) &&
      !move.defense)) {
    move.current = !!before && !before.where?.current;
    return null;
  }
  if (!before || /\b(?:same|as)\s+$/i.test(text.slice(0, before.start))) return null;
  return before;
}

function sameGame(a, b) {
  if (a === b || (a.where?.current && b.where?.current)) return true;
  const games = a.where?.games;
  return games?.length === 1 && b.where?.games?.length === 1 && games[0] === b.where.games[0];
}

// A choice shares the preceding move's parent. Only an answer uses
// the preceding move itself as parent, even when both say "can play".
function variations(text, moves) {
  for (const [i, m] of moves.entries()) {
    const prev = moves[i - 1], next = moves[i + 1];
    const left = text.slice(prev?.end ?? 0, m.start);
    const right = text.slice(m.end, next?.start);
    const tail = next && text.slice(next.end, moves[i + 2]?.start);
    const replaced = next?.t.numbered && /^\s*(?:for a free \w+\s+)?(?:instead of|rather than)\s*$/i.test(right);
    const prefix = left.split(/\b(?:and|but|while|whereas|yet|unlike)\b|[;—–]/i).at(-1);
    const clause = prefix + ' ' + (replaced ? tail : right).split(boundary)[0];
    const dates = [...clause.matchAll(REF_RE)];
    const datedHere = dates.length && dates.every(r => /^this game$/i.test(r[0]));
    // A historical date governs the proposal too. The score
    // can establish what was played there, not a hypothetical move.
    if (replaced && dates.length && !datedHere && next.ref && !next.ref.where?.current) {
      m.ref = next.ref;
      m.hypothetical = true;
      continue;
    }
    // A contrast with an explicit replacement also identifies the turn.
    // A bare "could have played" without a date is still ambiguous.
    const pair = replaced && !dates.length && (!m.ref || /\bbut\b/i.test(left));
    if (m.t.numbered && !m.conflict && (pair || datedHere &&
        (replaced || /\b(?:could have played|should have played|missed|was available)\b/i.test(clause)))) {
      m.alternative = true;
      m.actor = /\b(I|you)\s+(?:could|should|missed|would)\b/i.exec(prefix)?.[1];
      m.ref = null;
      if (replaced) {
        m.replaces = next.t.raw;
        next.replacement = true;
        next.proposal = m.start;
        next.ref = null;
      }
      continue;
    }
    if (next && /^\s*(?:and|or)\s*$/i.test(right) && /^\s+are (?:both )?legal (?:here|now)\b/i.test(tail)) {
      m.legalHere = true;
      m.ref = null;
    }
    if (!next || next.ref?.start >= next.end) continue;
    const list = next.listed || choiceJoin.test(right) ||
      (m.play && !next.t.numbered && /^\s*(?:instead of|rather than)\s*$/i.test(right));
    // Start after all predicates on the previous subject. Neither a
    // named route nor a change of speaker advances the board by itself.
    const link = next.link;
    // A conditional comma introduces the responder even without an
    // intervening "you can reply with" or a named sibling.
    const response = m.conditional && next.response;
    const named = /^\s+is (?:also )?legal (?:now|here) and\s*$/i.test(right) &&
      /^\s+is (my|your) reply\b/i.exec(tail);
    const after = /\bafter\s*$/i.test(left);
    if (!(m.legalHere || after && link) || !(list || link || named || response)) continue;

    m.legalHere = next.legalHere = true;
    m.ref = next.ref = null;
    next.actor = response ? response[1] : named?.[1] || next.actor || next.play?.[1] || (next.predicate?.rank ? undefined : m.actor);
    const answer = response || named || link && (after || m.conditional || link[1] || /reply/i.test(next.play[2]));
    next.replyTo = answer ? m.start : m.replyTo;
    if (answer) m.hasReply = true;
  }
}

function occurrence(game, { t, who, defense }, prior, within = 2) {
  if (!game || game.rec?.status !== 'over') return null;
  const matches = [...game.moves.values()].filter(m =>
    (!defense || (defense.game === game && defense.ply === m.ply && m.human)) &&
    clean(t.numbered ? m.label : m.san) === clean(t.raw.replace(/\s/g, '')) &&
    (!who || m.human === /^you/i.test(who)) &&
    (!prior || (m.ply > prior.ply && m.ply <= prior.ply + within)));
  if (matches.length !== 1) return null;
  const [m] = matches;
  const played = verifiedMove(game, m, m.human);
  if (!played || (/[+#]$/.test(t.token) && played.san !== t.token)) return null;
  return { ...m, played };
}

function citation(game, move, readScore) {
  const { played, ply } = move;
  // Only a continuous replay establishes a pawn's starting file.
  const score = played.piece === 'p' && played.captured && readScore(game);
  const origin = score && score.slice(0, ply - 1).reduceRight((sq, m) =>
    m.color === played.color && m.to === sq ? m.from : sq, played.from);
  return { game: game.num, ago: game.ago, ply, label: move.label, from: played.from, to: played.to,
    ...(origin && origin !== played.from && { origin }), ...(played.captured && { captured: piece[played.captured] }) };
}

// A comparative can modify a noun ("has better support"), a state
// ("best left open") or the proposed move itself ("best played now").
// Compare heads within the complement, before any reason or time clause.
function describesSquare(verb, phrase, following, comparison, move) {
  if (/\b(?:has|had|holds|contains)\s+$/i.test(verb)) return true;
  // Permission adjectives can modify either noun ("available square"
  // or "available move"). Only the action or noun fixes the subject.
  const play = /\b(?:play(?:ed|ing)?|made|moves?|push(?:ed)?|break|advance|capture|option|choice|alternative|reply|replies|response|continuation|idea|try)\b/i.exec(phrase);
  const state = /\b(?:left|kept|held|remains?|stays?)\b/i.exec(phrase);
  const location = /\b(?:square|place|spot|target|outpost|weakness|empty|vacant|open|(?:un)?occupied|occupancy)\b/i.exec(phrase);
  const coverage = /\b(?:protection|coverage|(?:un)?(?:defended|protected|guarded|covered|controlled|supported|secured|reinforced)|control|guard|support)\b/i.exec(phrase);
  if ([state, location, coverage].some(head => head && (!play || head.index < play.index))) return true;
  // "Under the strongest pressure" compares the condition itself.
  // A second article ("under pressure the best defense") starts a
  // separate predicate. Keep modifiers on either side of "better".
  const before = phrase.slice(0, comparison.index);
  const under = /\bunder\s+(?:the\s+)?(.*)$/i.exec(before);
  if (under && !/\b(?:a|an|the)\s+$/i.test(under[1])) {
    const object = /\b(?:cover|watch|defen[cs]e|pressure|attack|surveillance)\b/i.exec(phrase.slice(comparison.index));
    if (object) {
      const start = comparison.index + object.index;
      // "Possible" and "available" can qualify the cover itself.
      // An action in a later explanation cannot change its subject.
      if ((!play || play.index > start) &&
          (!move || move.index > start || /^(?:possible|available)$/i.test(move[0]))) return true;
    }
  }
  if (play || move) return false;

  // The first preposition can supply the agent of a passive or name
  // the piece that belongs on the square. Don't scan its explanation.
  const piece = /^(?:by|for)\s+(?:(?:a|an|the|my|your|our|his|her|their|white|black|\d+)\s+)*(?:pawn|knight|bishop|rook|queen|king|piece)s?\b/i;
  if (!piece.test(following)) return false;
  return /^by\b/i.test(following)
    ? /\b\w+(?:ed|en)\s*$/i.test(phrase)
    : /\b(?:a|an|the)\s+.*\b(?:better|best|strongest)\s+\w+\s*$/i.test(phrase);
}

// A bare square can inherit a play verb, start a separate description,
// or assert permission in its own right. Read the governing predicate
// before a time phrase or a dependent clause can introduce another move.
// A description can share its subject with another predicate. Require
// the next conjunct itself to start with a predicate. A new subject
// ("the alternative is legal") must supply its own evidence.
const sharedAdjective = /^(?:(?:also|still|not|\w+ly)\s+)*(?:legal|illegal|playable|possible|impossible|permitted|allowed|forbidden|available|unavailable)\b/i;
const conjunct = /^[^,;—–.!?]*?(?:,\s*)?\b(?:and|but|yet|or)\s+/i;
export function squarePredicate(tail) {
  const first = predicateClause(tail);
  if (!first?.description) return first;
  const join = conjunct.exec(tail);
  if (!join) return first;
  const start = join[0].length;
  const rest = tail.slice(start);
  // A coordinated adjective can share the copula as well.
  const copula = sharedAdjective.test(rest) ? 'is ' : '';
  const next = predicateClause(copula + rest);
  if (!next?.length || next.preference && !next.recommendation) return first;
  return { ...positionClaim(next, start, -copula.length), comparative: first.comparative };
}

// Restore offsets relative to the shared square after supplying omitted
// words. A via move is consumed at its own position, never by SAN alone.
function positionClaim(claim, offset, adjustment) {
  const shift = offset + adjustment;
  return { ...claim, offset, length: shift + claim.length,
    ...(claim.viaEnd != null && { viaEnd: shift + claim.viaEnd }) };
}

// The destination may be stated once for several independent predicates.
// A new subject instead goes through the ordinary move scanner, inheriting
// the same choice position. Offsets stay relative to the original square.
function coordinated(tail, first) {
  const claims = [first];
  while (claims.at(-1).destinationPiece || claims.at(-1).relation) {
    const previous = claims.at(-1);
    const end = previous.length;
    const join = /^\s*(?:(?:right )?now|here|on this turn)?\s*,?\s*(and|but|yet|or)\s+/i.exec(tail.slice(end));
    if (!join) break;
    const offset = end + join[0].length;
    const rest = tail.slice(offset);
    // Borrow the relation, never the preceding piece or its qualifiers.
    // A repeated verb/adjective starts a new predicate and resets polarity.
    const lead = /^(?:(?:also|still|even|not|never|likewise|equally)\s+)*/i.exec(rest)[0];
    const object = rest.slice(lead.length);
    const prep = /^(?:for|to)\s+/i.exec(object);
    // Without a preposition require a complete named source, not the
    // start of a new assertion such as "the bishop on g5 is pinned".
    const fragment = prep || /^(?:the |my |your )?(?:bishop|knight|rook|queen|king|pawn) (?:on|at|from) [a-h][1-8]\s*(?:$|[,;.!?]|and\b|but\b|yet\b)/i.test(object);
    if (fragment && !previous.relation) break;
    // "and via" shares the predicate. "but unavailable via" states
    // its own polarity. Neither carries over the first piece or source.
    const route = previous.viaSan && /^via\s+/i.test(object);
    const alternative = /^or$/i.test(join[1]);
    const bareRoute = alternative && previous.viaSan && /^[KQRBN][a-h][1-8]\b/.test(object);
    if (alternative && !route && !bareRoute) break;
    const implied = bareRoute ? 'is available via ' : route ? 'is available ' : fragment ? previous.relation : sharedAdjective.test(rest) ? 'is ' : '';
    const skip = route || bareRoute ? lead.length : fragment ? lead.length + (prep?.[0].length || 0) : 0;
    const next = predicateClause(implied + rest.slice(skip));
    if (!next?.length || next.preference || fragment && !next.relation) break;
    if (route || bareRoute) {
      if (!next.viaSan) break;
      next.denied = /\b(?:not|never)\b/i.test(lead) || previous.denied;
    } else if (fragment) {
      // Explicit "not" negates the adjective ("not illegal"), whereas
      // an unmarked object shares the whole preceding assertion.
      next.denied = /\b(?:not|never)\b/i.test(lead) ? !next.negativeAdjective : previous.denied;
    }
    claims.push(positionClaim(next, offset, skip - implied.length));
  }
  return claims;
}

function predicateClause(tail) {
  const unit = tail.split(boundary, 1)[0].split(/[!?]|\.(?!\.|\s*[KQRBN][a-h]?[1-8]?x?[a-h][1-8])/, 1)[0];
  const clause = unit.split(/\bor\b/i, 1)[0];
  // Modal passives have the same complement as "is playable". Keep
  // their actor, polarity and date through any intervening adverbs.
  const modal = /^\s*(?:(?:also|still|now|\w+ly)\s+)*(?:can(?:not|['’]t)?|could(?:n['’]t)?|might|would|will)\s+(?:(?:not|never|also|still|\w+ly)\s+)*be\s+/i.exec(clause);
  const verb = modal || /^\s*(?:(?:now|still|already|also|\w+ly)\s+)*(?:is|was|isn['’]t|wasn['’]t|has|had|holds|contains|remains|looks|seems|stays|becomes)\s+/i.exec(clause);
  if (!verb) return null;
  // Keep partitives ("one of the legal replies") and adverbial
  // interjections inside the complement. Other prepositions end it.
  const complement = clause.slice(verb[0].length);
  const phrase = complement
    // A leading degree phrase ("by far the better move") comes before
    // the predicate. Keep its offsets while splitting off later agents.
    .replace(/^by(?=\s+(?:\w+\s+){1,3}(?:better|best|strongest)\b)/i, '  ')
    .replace(/\b(?:one|any|either|none)\s+of\b/gi, m => m.replace(/of$/i, '  '))
    .split(/\b(?:after|before|during|throughout|since|until|when|once|if|as soon as|because|despite|via|on|in(?!\s+fact\b)|for|with|without|by|from|to|of|that|which|where)\b/i, 1)[0];
  const comparison = /\b(?:better|best|strongest)\b/i.exec(phrase);
  const move = /\b(?:legal|illegal|playable|possible|impossible|available|unavailable|allowed|permitted|forbidden|valid|played|moves?|push|break|advance|capture|option|choice|alternative|reply|replies|response|continuation|idea)\b/i.exec(phrase);
  const claim = move || comparison;
  if (!claim) return { description: true };
  if (comparison && describesSquare(verb[0], phrase, complement.slice(phrase.length), comparison, move)) {
    return { description: true, comparative: true };
  }
  // Permission can qualify a square property, a particular piece's
  // destination or a SAN move. Resolve the noun before testing SAN.
  if (/\b(?:target|outpost|weakness)\b/i.test(phrase)) return { description: true };
  const destination = /\b(?:destination|landing (?:spot|square)|square)\b/i.test(phrase);
  const qualified = clause.split(/\b(?:because|though|when|if|which|where|so that|(?<!available |the player )to (?!play\b))\b/i, 1)[0];
  const mover = /\b(?:for|by|with|to)\s+(?:either of\s+)?(?:(?:the|a|an|either|any)\s+)?(?:(my|your|White|Black)(?:['’]s)?\s+)?(bishop|knight|rook|queen|king|pawn)s?\b/i.exec(qualified)
    ?? /\b(?:(my|your|White|Black)(?:['’]s)?\s+)?(bishop|knight|rook|queen|king|pawn)\s+(?:destination|move|square)\b/i.exec(phrase);
  // "Available to White" qualifies the move, while "available to
  // White's bishop" asks about a route. Keep the player's qualifier
  // and explicit pawn wording in the same receipt as the move.
  const availability = /\b(?:un)?available\b/i.test(phrase);
  const permission = availability || /\b(?:legal|illegal|playable|played|possible|impossible|permitted|allowed|forbidden)\b/i.test(phrase);
  const player = permission && /\b(?:to|for)\s+(?:(White|Black|you|me)\b(?!['’]s)|the player to move\b)/i.exec(qualified);
  // Read the head of the "as" complement before interpreting a bare
  // square as pawn SAN. A landing square can have a named route, but
  // availability alone says nothing about which piece gets there.
  const role = permission && /\bas\s+((?:(?!(?:for|by|with|from|at|on|in|via|to|after|before)\b)[\w-]+\s+)*?(target|outpost|weakness|point|square|destination|spot|move|push|advance)\b)/i.exec(qualified);
  if (role && /^(?:target|outpost|weakness|point)$/i.test(role[2])) return { description: true };
  const squareRole = role && /^(?:square|destination|spot)$/i.test(role[2]);
  const asMove = !squareRole && role;
  const pieceDestination = destination || squareRole || (!player && /\b(?:un)?available to\b/i.test(qualified));
  const pieceMove = pieceDestination || permission;
  const asPiece = asMove && /\b(bishop|knight|rook|queen|king|pawn)\s+(?:move|push|advance)\s*$/i.exec(role[1]);
  // An explicit route identifies the landing role even when the
  // noun phrase is elided. Use the scanner's numbering and check suffix.
  const marker = !asMove && pieceMove && /\bvia\s+/i.exec(qualified);
  const via = marker && extractSanTokens(qualified.slice(marker.index + marker[0].length))[0];
  const route = via && via.index + via.token.length === via.raw.length && /^[KQRBN]/.test(via.token) ? via : null;
  const viaEnd = route && marker.index + marker[0].length + route.raw.length;
  const pieceName = route ? piece[route.token[0].toLowerCase()] : undefined;
  const namedPiece = (mover?.[2] || asPiece?.[1] || pieceName)?.toLowerCase();
  // Unsourced pawn pushes still require pawn SAN. An explicit source
  // must also match the piece on the very same board.
  const pawnRoute = !!asMove && !mover && (!namedPiece || namedPiece === 'pawn');
  const sourced = /\b(?:from\b|(?:on|at)\s+(?!move\b|this\b))/i.test(qualified);
  const destinationPiece = pawnRoute ? (sourced ? 'pawn' : undefined) : pieceMove ? namedPiece : undefined;
  if (pieceDestination && !destinationPiece) return { description: true };
  const negative = /(?:n['’]t|not|never)\b/i.test(verb[0]) || /\b(?:not(?!\s+only\b)|never|no|none)\b/i.test(phrase.slice(0, claim.index));
  // Negation applies to the predicate, which might be rank or
  // exclusivity rather than membership in the set of legal moves.
  const preference = !!comparison || /\b(?:preferred|favou?rite|first|top|engine['’]s|(?:only|sole)\s+(?:move|reply|choice))\b/i.test(phrase) ||
    negative && !modal && /\b(?:idea|played|(?:my|your) choice)\b/i.test(phrase);
  // A positive comparison proposes the move as well as evaluating it.
  // Personal taste, a reported ranking or a negated comparison need
  // not recommend playing that move at all.
  const possessive = /\b(my|your)\b/i.exec(phrase);
  const recommendation = !!comparison && !negative &&
    (!possessive || /\blegal\b/i.test(phrase)) &&
    !/\b(?:our|preferred|favou?rite|engine|computer|stockfish)\b/i.test(phrase);
  const exclusive = /\b(?:only|sole)\s+(?:legal|permitted|possible|available|playable)\b/i.test(phrase);
  // The number of moves on the board cannot establish that a piece
  // has only one destination. Leave that stronger claim ungraded.
  if (exclusive && destinationPiece) return { description: true };
  const negativeAdjective = /^(?:illegal|impossible|unavailable|forbidden)$/i.test(claim[0]);
  const denied = negative !== negativeAdjective;
  // Only fully named alternatives form one disjunction. A bare second
  // square might be another destination, so don't grade just the first.
  const options = unit.split(/\s+or\s+/i);
  const alternatives = destinationPiece && !route && options.length > 1;
  const explicit = alternatives && options.slice(1).every(part => {
    const m = /^(?:(?:for|to) )?(?:(?:the|a|another) )?(bishop|knight|rook|queen|king|pawn) (?:on|from|at) [a-h][1-8]\b/i.exec(part);
    return m && m[1].toLowerCase() === destinationPiece;
  });
  const scope = explicit ? unit : qualified;
  const qualifiers = [...scope.matchAll(/\b(?:for|by)\s+(you|me|White|Black)(?:\s+personally)?\b/gi)];
  const turns = [...scope.matchAll(/\b(?:on|at|in) move (\d+)\b/gi)];
  const plies = [...scope.matchAll(/\b(?:on|at|in) ply (\d+)\b/gi)];
  const sources = destinationPiece ? [...scope.matchAll(/\b(?:on|from|at)\s+(?:the\s+)?([a-h][1-8])\b(?:\s+square\b)?/gi)] : [];
  const origins = sources.map(m => m[1].toLowerCase());
  const unresolved = destinationPiece && (
    /\b[a-h][1-8]\b/i.test(scope) && !origins.length ||
    /\b(?:on|from|at)\s+(?!(?:the\s+)?[a-h][1-8]\b|move \d+\b|this (?:board|turn)\b|(?:the )?(?:bishop|rook|queen|knight|king|pawn) (?:on|at) [a-h][1-8]\b)/i.test(scope) ||
    (alternatives ? !explicit || options.some(part =>
      (part.match(/\b(?:on|from|at)\s+[a-h][1-8]\b/gi) || []).length !== 1)
      : new Set(origins).size > 1));
  const dates = [...scope.matchAll(REF_RE)];
  const dated = dates.some(m => !/^this game$/i.test(m[0]));
  // Preserve the words that were actually checked, without claiming a
  // trailing explanation ("... to gain space") or another assertion.
  const length = scope.slice(0, Math.max(verb[0].length + phrase.length, viaEnd || 0,
    ...[...qualifiers, ...turns, ...plies, ...sources, ...dates, player, asMove, destinationPiece && mover].filter(Boolean).map(m => m.index + m[0].length)))
    .replace(/\s+(?:here|(?:right )?now)\s*$/i, '').trimEnd().length;
  const actors = qualifiers.map(m => m[1]);
  if (player?.[1] && /^to\b/i.test(player[0])) actors.push(player[1]);
  if (destinationPiece && mover?.[1]) actors.push(mover[1]);
  else if (!actors.length && recommendation && possessive) actors.push(possessive[1]);
  const object = mover ?? player;
  const preposition = object && /^(?:for|to)\s+/i.exec(object[0]);
  const relation = preposition ? qualified.slice(0, object.index + preposition[0].length) : undefined;
  const viaTurn = route?.numbered ? route.raw.slice(0, -route.token.length).trim() : undefined;
  return { length, permission, preference, recommendation, exclusive, denied, actors, destinationPiece, pawnRoute,
    viaSan: route?.token, viaEnd, viaTurn, availability, relation, negativeAdjective, origins, unresolved,
    turns: turns.map(m => Number(m[1])), plies: plies.map(m => Number(m[1])), dated };
}

export function pastMoves(text, tokens, facts, history, defenses, readScore = verifiedGame) {
  const scoped = new Map(), priorBoards = new Map(), present = new Map(), priorRanks = [], scopedPlays = [];
  if (!tokens.length) return { scoped, present };
  const refs = [...text.matchAll(REF_RE)].map(m => ({
    start: m.index, end: m.index + m[0].length, where: resolveRef(m[0], facts || { games: [] }, text),
  }));
  const historical = refs.some(r => !r.where?.current);
  if (!historical && !tokens.some(t => t.bareSquare) &&
      !/\b(?:if (?:I|you|White|Black) plays?|(?:White|Black) can|cannot play)\b/i.test(text)) return { scoped, present };
  // "e3" is a square in ordinary prose, but a pawn push in an
  // explicit list of moves. Keep it even when the push is illegal.
  const prefixes = proposalPrefixes(text, tokens);
  const moves = [];
  let choosing = false, cursor = 0, described = false;
  for (const [i, t] of tokens.entries()) {
    const end = t.index + t.token.length, start = end - t.raw.length;
    // A route named inside a destination claim ("landing square via
    // Bd3") belongs to that predicate, never to a separate game.
    const previous = moves.at(-1);
    if (start < cursor && previous?.predicates?.some(p => previous.end + p.viaEnd === end)) {
      present.set(start, { qualifier: true });
      continue;
    }
    if (t.bareSquare && start < cursor) continue; // an origin inside the previous predicate
    const gap = text.slice(cursor, start);
    const condition = conditionalVerb.test(gap);
    const proposal = proposalVerb.exec(gap);
    const introduced = !!proposal || condition;
    const tail = text.slice(end, prefixes.get(tokens[i + 1])?.start);
    // A separate SAN can assert its own legality, including "illegal".
    // A past-tense account or evaluation does not start a new option.
    const skipped = described && conjunct.exec(gap)?.[0];
    const linkStart = skipped ? cursor + skipped.length : previous?.claimEnd ?? cursor;
    const connector = text.slice(linkStart, start);
    const link = proposal && proposalJoin.exec(connector.slice(0, -proposal[0].length));
    const joined = choosing && /^\s*(?:,|,?\s*(?:and|but|or|yet))\s*$/i.test(connector);
    const nominationHere = historical && (t.numbered || joined) && nomination(tail, end, t.numbered);
    const legality = historical && legalityVerb.test(tail);
    const predicate = nominationHere || (t.bareSquare || previous?.condition ? squarePredicate(tail)
      : (joined || legality) && /^\s*(?:is|isn['’]t|remains|looks|can be)\b/i.test(tail) && predicateClause(tail));
    const assertion = joined && nominationHere || (joined || legality) && predicate?.permission;
    const option = !t.bareSquare || t.numbered || !predicate?.description;
    // A new square can follow either an unchecked description or a
    // checked route. Only the latter has advanced past its qualifier.
    const namedMove = choosing && predicate?.availability && /^\s*(?:,|,?\s*(?:or|and|but|yet))\s+(?:the )?(?:pawn )?(?:move|push)\s+$/i.test(gap);
    const listed = !!predicate?.length && (assertion || namedMove || skipped === gap ||
      previous?.predicates && /^\s*,?\s*(?:and|but|yet)\s+$/i.test(gap));
    described = choosing && choiceJoin.test(gap) && !option;
    choosing = !!nominationHere || introduced || listed || choosing && choiceJoin.test(gap) && option;
    // A numbered score entry can have a predicate of its own ("was
    // the engine's top choice") without proposing a move on this turn.
    const response = predicate?.length && previous?.condition &&
      /^\s*(?:now|here)?\s*,\s*(?:then\s+)?(?:(my|your)\s+)?$/i.exec(gap);
    const direct = predicate?.length && (nominationHere || response || predicate.availability ||
      /\b(?:here|now|in this position)\b/i.test(tail.split(boundary)[0]));
    cursor = end;
    // A verified reply identifies a pawn push even when the SAN is just a square.
    const reply = defenses?.get(start);
    if (t.numbered || !t.bareSquare || choosing || direct || (reply?.game && reply.end === end)) {
      let claim = (choosing || direct) && predicate;
      if (proposal && !claim?.length) {
        const denied = /(?:not|never|n['’]t)\b/i.test(proposal[0]);
        if (denied) claim = { denied, length: 0, offset: -proposal[0].length - t.raw.length };
      }
      if ((proposal || legality) && !claim?.rank && !claim?.destinationPiece) {
        claim = qualifyProposal(prefixes.get(t)?.prefix || '', proposal, t, tail, claim);
      }
      const predicates = (claim?.destinationPiece || claim?.relation) && coordinated(tail, claim);
      if (predicates) cursor += predicates.at(-1).length;
      const claimEnd = predicates ? cursor : end + (claim?.length || 0);
      moves.push({ t, start, end, link, claimEnd, condition, play: proposal, response, listed, predicate: claim, predicates });
    }
  }
  if (!historical && !moves.some(m => m.predicate?.length || m.predicate?.denied ||
      m.condition || m.play && /^(White|Black)$/i.test(m.play[1]))) return { scoped, present };
  // A date after a list applies to the joined moves as well. Stop at
  // an explicit date or a clause boundary, even for identical SAN.
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], next = moves[i + 1];
    const limit = prefixes.get(next?.t)?.start ?? next?.start ?? text.length;
    const defense = defenses?.get(m.start);
    if (defense?.end === m.end) m.defense = defense;
    m.ref = reference(text, refs, m, moves[i - 1]?.end || 0, limit);
    if (m.legalHere) continue;
    if (next?.ref && next.t.numbered && /^\s+after\s+$/i.test(text.slice(m.end, next.start))) {
      if (m.ref && !sameGame(m.ref, next.ref)) m.conflict = true;
      else {
        m.ref = next.ref;
        m.after = next;
      }
    }
    if (!m.ref && next?.ref && /^\s*(?:,|and|then|,\s*and)?\s*$/i.test(text.slice(m.end, next.start)) &&
        !current.test(text.slice(0, m.start).split(/[,;—–]/).at(-1))) m.ref = next.ref;
  }
  variations(text, moves);
  let anchor;
  for (const [i, item] of moves.entries()) {
    const { t, start, end, ref } = item;
    const next = moves[i + 1]?.start ?? text.length;
    const played = prefixes.get(t)?.played;
    if (!ref || ref.where?.current) {
      // Check an explicit turn once. A current ranking which matches
      // its qualifiers still goes to the normal engine checker.
      if ((played && facts?.current) || (item.current && item.rank)) {
        const [, num, black] = /^(\d+)\.(\.\.)?/.exec(t.raw);
        const color = black ? 'b' : 'w', seat = facts?.current?.humanColor;
        const human = seat && color === seat;
        const ply = 2 * num - (black ? 0 : 1);
        if (played) {
          item.current = true;
          if (!playerAgrees(played.actor, color, human) || !turnAgrees(played.facts, ply, color, human)) {
            item.invalidPlay = { token: text.slice(...played.span), span: played.span };
            scopedPlays.push([start, end]);
          }
        } else if (!turnAgrees(item.rank.facts, ply, color, human)) {
          priorRanks.push({ ...item.rank, grades: [] });
        }
      }
      if (item.current || item.legalHere || item.alternative || item.replacement) present.set(start, item);
      anchor = null;
      continue;
    }
    if (item.hypothetical) {
      scoped.set(start, { token: t.raw, span: [start, end] });
      continue;
    }
    const games = ref.where?.games || [];
    const named = games.length === 1 && games[0];
    // A missing game must not promote an older score to "last game".
    // At the intro the new game's number is still provisional.
    const dated = named && (!history.length || !facts.current?.num || named.num + named.ago === facts.current.num);
    const game = !item.conflict && (dated || ref.where?.num) ? named : null;
    // A bare follow-up is evidence of the sequence only if its
    // numbered anchor was established in this very game.
    if (item.after) anchor = { ref, move: occurrence(game, item.after) };
    const follows = anchor?.ref === ref && (!t.numbered || anchor.expectsReply);
    const prior = follows && anchor.move;
    const within = anchor?.expectsReply ? 1 : 2;
    let move = follows && !prior ? null : occurrence(game, item, prior, within);
    // Black's compact score starts just after White's first move. Only
    // a unique transition into the first preboard and an intact replay
    // can identify that missing row. Never infer a human opening here.
    if (!move && !follows && !item.defense && !/^you/i.test(item.who) &&
        game?.rec?.compact && game.rec.humanMoves?.[0]?.fenBefore &&
        game.humanColor === 'b' && game.moves.values().next().value?.ply === 2 &&
        /^1\.[^.]/.test(t.raw)) {
      const played = readScore(game)?.[0];
      if (played?.color === 'w' && clean(t.raw.replace(/\s/g, '')) === '1.' + clean(played.san) &&
          (!/[+#]$/.test(t.token) || played.san === t.token)) {
        move = { ply: 1, label: '1.' + played.san, human: false, played, inferred: true };
      }
    }
    // An explicit reply must also follow a bare move. An unrelated
    // observation ("I played ... earlier") can refer to any turn.
    const expectsReply = /\b(?:answered|replied) with\s*$/i.test(text.slice(end, next));
    if (t.numbered || expectsReply || follows) anchor = { ref, move, expectsReply };
    const result = { token: t.raw, span: [start, end] };
    scoped.set(start, result);
    if (played) scopedPlays.push([start, end]);
    if (item.rank) {
      result.annotation = { token: text.slice(ref.start, ref.end), span: [ref.start, ref.end] };
      const grades = move?.human && turnAgrees(item.rank.facts, move.ply, move.played.color, move.human)
        ? game.rec.humanMoves.filter(h => h.ply === move.ply) : [];
      priorRanks.push({ ...item.rank, grades, game: game?.num });
    }
    if (!move) {
      // A different move recorded at an exact turn contradicts the
      // claim. A gap or an ambiguous bare SAN supplies no such proof.
      if (prior) {
        const replies = readScore(game)?.slice(prior.ply, prior.ply + within);
        result.contradiction = replies?.length === within && replies.every(m => clean(m.san) !== clean(t.token));
      }
      if (game?.rec?.status === 'over' && t.numbered) {
        const turn = t.raw.match(/^\d+\.+/)[0];
        result.contradiction ||= [...game.moves.values()].some(m =>
          m.label.match(/^\d+\.+/)?.[0] === turn && clean(m.san) !== clean(t.token) && verifiedMove(game, m, m.human));
      }
      // A uniquely replayed move by the opposite player contradicts
      // the actor even if another move in this sentence was verified.
      if (item.who && (!follows || prior)) {
        const other = occurrence(game, { t }, prior, within);
        if (other && other.human !== /^you/i.test(item.who)) result.contradiction = true;
      }
      continue;
    }
    if (played && (!playerAgrees(played.actor, move.played.color, move.human) ||
        !turnAgrees(played.facts, move.ply, move.played.color, move.human))) {
      result.contradiction = true;
      result.annotation = { token: text.slice(...played.span), span: played.span };
      continue;
    }
    result.record = citation(game, move, readScore);
    if (move.inferred) result.record.inferred = true;
    // Keep the verified board private to this pass. The public move
    // receipt alone cannot establish an assertion about another square.
    priorBoards.set(start, { fen: move.played.after, voss: game.humanColor === 'w' ? 'b' : 'w', record: result.record });
    result.annotation = { token: text.slice(ref.start, ref.end), span: [ref.start, ref.end] };
    // Show the immediate capture as evidence only when it actually
    // took the named mover. This says nothing about the analogy or cause.
    const tail = text.slice(end, next).replace(text.slice(ref.start, ref.end), '');
    const cost = /^\s*cost (you|me) (?:a|the|your|my) (bishop|rook|knight|queen|pawn)\b/i.exec(tail);
    if (cost && move.human === /^you$/i.test(cost[1])) {
      const reply = [...game.moves.values()].find(m => m.ply === move.ply + 1);
      const capture = verifiedMove(game, reply, !move.human);
      if (capture && capture.to === move.played.to && piece[capture.captured] === cost[2].toLowerCase()) {
        result.record.reply = citation(game, { ...reply, played: capture }, readScore);
      }
    }
  }
  return { scoped, priorBoards, present, priorRanks, scopedPlays };
}
