import { narrowEffect, recordedObservation } from './verify-effects.js';
// Comparisons need a single witness for the move, the occupant and its fate.
// Follow both armies, retaining the starting square even across captures.
import { boardEvidence, moveReferences } from './verify-consequences.js';
import { identityChecks } from './verify-identities.js';
import { raceChecks, positionEvents, tradeEvents } from './verify-events.js';
import { narrowRankedGain } from './verify-families.js';
import { narrowChoice, gradedChoice } from './verify-choices.js';
import { other, VALUES } from './chess/board.js';
import { Chess } from 'chess.js';
import { verifiedGame, verifiedMove } from './verify-record.js';
import { NW, OW, numOf, COUNT_CAP } from './numwords.js';
import { REF_RE, resolveRef } from './verify-game-refs.js';
import { pieceOfSan } from './habit-kinds.js';

const norm = s => s.replace(/[+#!?]/g, '');
const type = p => p && pieceOfSan(p.toUpperCase());
function track(moves) {
  const at = new Map(), events = [];
  for (const m of moves) {
    const from = at.get(m.from) || m.from;
    const sq = m.isEnPassant() ? m.to[0] + m.from[1] : m.to;
    events.push({ m, from, victim: m.captured && (at.get(sq) || sq), sq });
    at.delete(sq);
    at.delete(m.from);
    at.set(m.to, from);
    if (m.isKingsideCastle() || m.isQueensideCastle()) {
      const rook = (m.isKingsideCastle() ? 'h' : 'a') + m.from[1];
      const to = (m.isKingsideCastle() ? 'f' : 'd') + m.from[1];
      events.at(-1).castle = { from: at.get(rook) || rook, to };
      at.set(to, events.at(-1).castle.from);
      at.delete(rook);
    }
  }
  return { at, events };
}

// Count only the journeys of the cited individual, including its first.
export function tripNumber(moves, ply) {
  if (!moves?.[ply - 1]) return null;
  const { events } = track(moves.slice(0, ply));
  return events.filter(e => e.from === events.at(-1).from).length;
}

export function currentMoves(history, startFen) {
  const moves = [];
  try {
    const board = new Chess(startFen);
    for (const h of history) {
      const m = board.move(h.san);
      if (h.ply !== moves.length + 1 || h.color !== m.color || (h.uci && h.uci !== m.lan)) return [];
      moves.push(m);
    }
    return moves;
  } catch { return []; }
}

function receipt(m, ok, kind = 'earlier position') {
  return { token: m[0], span: [m.index, m.index + m[0].length], kind, ok: !!ok,
    via: ok ? 'earlier game record' : null, ...(!ok && { why: 'the recorded games do not support this comparison' }) };
}

function pawnIdentity(text, games, history, current) {
  const humanColor = current?.humanColor;
  const pawn = /\b(my|your|the|that) (?:exact )?(?:([a-h][1-8])[- ])?pawn (?:that )?(?:took|ate|captured) (your|my|the) (knight|bishop|rook|queen|pawn) on ([a-h][1-8])/i.exec(text);
  const exact = /\bthat exact (knight|bishop|rook|queen|pawn) on ([a-h][1-8]).*?\b(?:taken|eaten|captured) by that exact pawn/i.exec(text);
  if ((!exact && !pawn) || !games.length) return [];
  // An explicit subject owns its origin. In "the pawn that took your
  // bishop ... came from" the subject of the main clause is the pawn.
  const origins = [...text.matchAll(/\b(?:(my|your|the|that) (?:exact )?(?:[a-h][1-8][- ])?(pawn|knight|bishop|rook|queen) (?:on [a-h][1-8] )?(?:had )?)?(?:start(?:ed|ing)|began|beginning|originated|came) (?:on|from|at) ([a-h][1-8])/gi)];
  const human = pawn ? /^your$/i.test(pawn[1]) || /^my$/i.test(pawn[3]) : /\byour [a-h][1-8][- ]pawn/i.test(text);
  const square = exact?.[2] || pawn[5], victim = (exact?.[1] || pawn[4]).toLowerCase();
  const livePawn = /\b(my|your) ([a-h][1-8])[- ]pawn/i.exec(text)?.[2];
  const live = exact && track(currentMoves(history, current?.startFen));
  const livePiece = sq => live.events.findLast(e => e.m.to === sq)?.m;
  const ok = games.length && games.every(g => {
    const moves = verifiedGame(g);
    if (!moves) return false;
    return track(moves).events.some(({ m, from, victim: id, sq }) => {
      if (m.piece !== 'p' || (m.color === g.humanColor) !== human || sq !== square || type(m.captured) !== victim) return false;
      for (const origin of origins) {
        const start = origin[3];
        const relative = /\bpawn that (?:took|ate|captured) $/i.test(text.slice(0, origin.index));
        const owner = relative ? null : origin[1], piece = relative ? null : origin[2];
        const owned = /^(my|your)$/i.test(owner);
        const target = piece && piece.toLowerCase() === victim && (victim !== 'pawn' || owned && /^your$/i.test(owner) !== human);
        if (piece && !target && piece.toLowerCase() !== 'pawn') return false;
        if (owned && /^your$/i.test(owner) !== (target ? !human : human)) return false;
        if (start !== (target ? id : from)) return false;
      }
      if (exact) return live.at.get(square) === id && live.at.get(livePawn) === from
        && livePiece(livePawn)?.piece === 'p' && (livePiece(livePawn).color === humanColor) === human
        && type(livePiece(square)?.piece) === victim && (livePiece(square).color === humanColor) !== human;
      if (/^(my|your)$/i.test(pawn[1]) && /^your$/i.test(pawn[1]) !== human) return false;
      if (/^(my|your)$/i.test(pawn[3]) && /^your$/i.test(pawn[3]) === human) return false;
      return !pawn[2] || pawn[2] === from || pawn[2] === m.from;
    });
  });
  return [receipt({ index: 0, 0: text }, ok)];
}

const exposure = /\b(?:undefended|no defender|hung|hanging|en prise|exposed|unprotected)\b/i;
const capture = /\b(?:took|won|captured|ate|taken|eaten|lost|fell|disappeared)\b/i;
const denial = /\b(?:(?:did not|didn't|never) (?:take|capture|eat|get|win|took|captured|ate|got|won)|(?:was not|wasn't|never|not) (?:taken|captured|eaten|lost))\b/i;
const immediate = /\b(?:immediately|straight away|right away|in reply|next move)\b/i;
const escape = /\b(?:escaped|got away|survived)\b/i;

function comparison(text, previous, toks, games, liveTurn, replay, current) {
  const follow = /^(?:this|that|it|the same thing)\b.*\b(?:earlier games|last game|previous game|games ago|game \d+)/i.test(text);
  // A list after a colon supplies examples, not a new subject. An
  // explicit comparison to exposure alone doesn't imply a later loss.
  const subject = follow ? previous.split(':')[0] : text;
  const available = /\bcould (?:just )?be taken\b/i.test(subject);
  const exposureOnly = available || /^(?:this|that) (?:exposure|hang|offer)\b/i.test(text);
  const named = /\b(?:your|my|the|a) (queen|knight|bishop|rook|pawn) (?:went|landed|was|hung|fell|escaped)\b/i.exec(subject);
  const turns = text.matchAll(new RegExp('\\b(?:a |the )?(queen|rook|knight|bishop|pawn) move on move (' + NW + ')', 'gi'));
  const move = Array.from(turns).find(m => !liveTurn(m));
  const outcomes = subject.replace(/’/g, "'").split(/\s*(?:[,;]|\b(?:but|and|then|yet)\b)\s*/i);
  const denied = outcomes.some(clause => denial.test(clause));
  const inherited = follow && toks.length && (denied || exposureOnly || exposure.test(subject) || capture.test(subject) || escape.test(subject));
  if (follow && toks.length && !previous && /^(?:this|that|it) (?:has |had )?(?:come up|happened)\b/i.test(text)) {
    return [receipt({ index: 0, 0: text }, false)];
  }
  if (!games.length || !(move || inherited)) return [];
  const taker = /\b(my|your) (knight|bishop|rook|queen|pawn) (?:just )?(?:took|captured|ate) it\b/i.exec(subject);
  // A named capturer belongs to the lead, not to the prior victim.
  // Bind the analogy to the piece that actually moved in that lead.
  const lead = follow && /^(\d+)\.(\.\.)?([KQRBN]\w+[+#]?)/.exec(subject);
  const anchor = lead && replay.current[2 * Number(lead[1]) - (lead[2] ? 1 : 2)];
  const reply = anchor && replay.current[replay.current.indexOf(anchor) + 1];
  if (lead && (!anchor || norm(anchor.san) !== norm(lead[3]) || anchor.color !== current?.humanColor ||
      (taker && (reply?.to !== anchor.to || reply.captured !== anchor.piece || type(reply.piece) !== taker[2] ||
        !/^my$/i.test(taker[1]))) ||
      (/\ben prise\b/i.test(subject) && !offeredAt(anchor, anchor.to, type(anchor.piece))))) {
    return [receipt({ index: 0, 0: text }, false)];
  }
  const ok = games.length && games.every(g => {
    const moves = replay.game(g);
    if (!moves) return false;
    const { events } = track(moves);
    const owner = taker ? (/my/i.test(taker[1]) ? 'your' : 'my')
      : /\b(my|your) (?:piece|knight|bishop|rook|queen|pawn)\b/i.exec(subject)?.[1];
    const takers = [...subject.matchAll(/\b(I|you) (?:(?:did not|didn['’]t|never|eventually|immediately|later) )*(?:take|capture|eat|get|win|took|captured|ate|got|won) it\b/gi)];
    const actor = owner ? /^your$/i.test(owner) : !/^you$/i.test(takers[0]?.[1]);
    if (!exposureOnly && takers.some(m => /^you$/i.test(m[1]) === actor)) return false;
    const side = actor ? g.humanColor : g.rec.aiColor;
    const anchors = move ? [2 * numOf(move[2]) - 1 - Number(side === 'w')]
      : toks.filter(t => !t.where || t.where.games.includes(g)).map(t => g.moves.get(t.key)?.ply - 1);
    return anchors.length && anchors.every(i => {
      const start = events[i];
      const piece = move?.[1] || named?.[1] || (anchor && type(anchor.piece));
      if (!start || start.m.color !== side || (piece && type(start.m.piece) !== piece.toLowerCase())) return false;
      const square = start.m.to;
      const board = new Chess(start.m.after);
      if (/\ben prise\b/i.test(subject) && !/undefended|unprotected|no defender/i.test(subject)) {
        if (!offeredAt(start.m, square, type(start.m.piece))) return false;
      } else if ((exposureOnly || exposure.test(subject)) && (!board.isAttacked(square, board.turn()) || (!available && board.isAttacked(square, start.m.color)) || !board.moves({ verbose: true }).some(m => m.to === square && m.captured))) return false;
      if (exposureOnly) return true;
      const rest = events.slice(i + 1);
      const next = rest.find(e => e.from === start.from || e.victim === start.from);
      // A denied reply and a later capture are independent predicates
      // about the same piece. Neither can establish the other.
      for (const clause of outcomes) {
        if (denial.test(clause)) {
          if (immediate.test(clause) ? !rest.length || rest[0].victim === start.from : next?.from !== start.from) return false;
        } else if (capture.test(clause)) {
          const delayed = /\b(?:later|eventually|finally)\b/i.test(clause);
          if (next?.victim !== start.from || (immediate.test(clause) && next !== rest[0]) || (delayed && next === rest[0])) return false;
        }
      }
      if (escape.test(subject) && (/entire game/i.test(subject) ? rest.some(e => e.victim === start.from) : next?.from !== start.from)) return false;
      return true;
    });
  });
  return [receipt({ index: 0, 0: text }, ok)];
}

// A browser can retain game numbers after older records have fallen out
// of storage. Never turn the remaining subset into a lifetime total.
export function completeHistory(facts) {
  return !facts?.current?.ambiguousPrior && facts?.current?.num === facts?.games?.length + 1 && facts.games.every((g, i) =>
    g.num === facts.current.num - i - 1 && g.rec.status === 'over' && ['w', 'b'].includes(g.humanColor)
    && g.rec.humanColor === g.humanColor && (!g.rec.aiColor || g.rec.aiColor === (g.humanColor === 'w' ? 'b' : 'w')));
}

const responseCue = /\b(?:before|after|response|reply|replied|respond|responded|answer|answered|defend(?:ed)? against)\b/i;

const leadingQuestion = /^(?:[^.!?]|(?<=\d)\.{1,3}(?=\s*[KQRBNa-h]))+\?\s*/;
const moveInquiry = /\b(?:what|which) (?:was|is|did|(?:opening |first |last )?move)\b/i;
const contrast = /\b(?:instead of|rather than)\s+/i;

// The alternative is not an assertion that the move occurred. Keep its
// offsets so neither the premise nor the generic SAN check consumes it.
export function questionAlternative(text) {
  if (!contrast.test(text)) return;
  const question = leadingQuestion.exec(text)?.[0];
  if (!question || !moveInquiry.test(question)) return;
  if (!responseCue.test(question) && !/\b(?:move|play(?:ed)?|chose|choose|make|made|pick(?:ed)?|select(?:ed)?)\b/i.test(question)) return;
  const cue = contrast.exec(question);
  if (!cue) return;
  const start = cue.index + cue[0].length;
  const tail = question.slice(start);
  const token = /^(?:(\d+)(\.{3}|\.)\s*)?([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?)/i.exec(tail);
  if (!token || contrast.test(tail) || /\b(?:and|or)\b/i.test(question)) return null;
  const rest = tail.slice(token[0].length).trimStart();
  if (!/^(?:[?,]|after\b|in\b|on\b|as\b|with\b|what\b|which\b)/i.test(rest) && replyLimit.exec(rest)?.index !== 0) return null;
  const [, number, dots, san] = token;
  return { index: cue.index, start, end: start + token[0].length, number, dots, san };
}

// An explicit object supplies the other player's move. Remove it from
// the actor clause so "White's e4" cannot make White the responder.
function replyObject(clause) {
  const [relation, extra] = clause.matchAll(/\b(?:(?:(?:immediately|directly|right) )?(?:before|after)|in (?:reply|response) to|(?:response|answer) to|(?:repl(?:y|ied)|respond(?:ed)?)(?: with)? to|answer(?:ed)?|defend(?:ed)? against)\b/gi);
  if (!relation) return { clause };
  if (extra) return null;
  const tail = clause.slice(relation.index + relation[0].length).trimStart();
  // A stranded preposition asks for the object itself.
  const ordered = /(?:before|after)$/i.test(relation[0]);
  if (!ordered && /^(?:[?,]|on move\b|as (?:White|Black)\b|with\b)/i.test(tail)) return { clause };
  const object = /^(?:the move )?(?:(White's|Black's|my|your|(?:White|Black|I|you) played)\s+)?(?:(\d+)(\.{3}|\.)\s*)?([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?)(?: was played)?(?=\s*(?:[?,]|on move\b|with\b|in (?:reply|response|return)\b|as (?:White|Black)\b|(?:what|which)\b))/i.exec(tail);
  if (!object || /\b(?:or|and)\b/i.test(clause)) return null;
  const [, owner, number, dots, san] = object;
  const before = clause.slice(0, relation.index);
  const noun = /(?:'s|\bmy|\byour|\btheir)\s+$/i.test(before);
  // Keep the grammatical subject available to the ordinary owner checks.
  const suffix = tail.slice(object[0].length);
  const replacement = ordered || /^in /i.test(relation[0]) ? '' : noun ? 'move' : 'replied with';
  return {
    clause: before + replacement + ' ' + (replacement === 'replied with'
      ? suffix.replace(/^\s+with\b/i, '') : suffix),
    premise: { following: /before$/i.test(relation[0]), ordered: /^(?:before|after)$/i.test(relation[0]),
      owner: owner?.replace(/(?:'s| played)$/i, ''), number, dots, san },
  };
}

// A move question can ask for the subject's action or its object. In
// "chose to answer", the infinitive determines the role.
function questionAction(clause, timed, premise) {
  // A date can locate a reply even when its object isn't supplied.
  // Keep the relation so selectTurn must still prove both adjacent plies.
  const response = /\b(?:in (?:reply|response|return)|(?:answer(?:ed)?|repl(?:y|ied)|respond(?:ed)?|defend(?:ed)?) with)\b/i.test(clause);
  const strict = timed || premise || response;
  // Dates and seats are checked separately against the original clause below.
  if (strict) clause = clause.replace(askedMove, ' ').replace(/\bas (White|Black)\b/gi, ' ')
    .replace(/[,?\s]+/g, ' ').trim();
  if (/\b(?:not|never|\w+n't)\b/i.test(clause)) return null;
  const direct = /\b(?:what|which)(?: (?:opening |first |last )?move)? did (the other side|(?:my|your|[\w-]+'s)\s+\w+|\w+)\b/i.exec(clause);
  const relative = /\bmove\s+(?:(?:that|which)\s+)?(?!was\b|is\b)(the other side|\w+)\s+(?=(?:\w+ly\s+)*(?:chose|picked|selected|made|played|decided|answered|replied|responded|defended)\b)/i.exec(clause);
  if (direct && relative) return null;
  const subject = direct || relative;
  if (!subject) {
    if (timed || response) return null;
    if (/\b(?:answer|reply|response) to\b/i.test(clause)) return null;
    // An unresolved relative subject cannot be replaced with the game opener.
    if (/\bmove (?:that|which)\b/i.test(clause) && !/\b(?:White|Black|I|you) played\b/i.test(clause)) return null;
    return {};
  }
  let words = clause.slice(subject.index + subject[0].length).trim();
  if (strict && subject.index) {
    const prefix = clause.slice(0, subject.index).trim();
    if (direct) {
      if (!/^in (?:reply|response|return)$/i.test(prefix)) return null;
      words = prefix + ' ' + words;
    } else if (!/^(?:what|which)(?: was the)?(?: opening| first| last)?$/i.test(prefix)) return null;
  }
  // A response modifier before the question or the verb must pass
  // the same action, adjacency and duplicate checks as one after it.
  if (response) words = words.replace(/^(in (?:reply|response|return)) (.+)$/i, '$2 $1');
  // A reply already requires an adjacent move. Accept "next"
  // as an adverb of the action, never as an arbitrary time qualifier.
  // Both currentMoves and verifiedGame replay the actual legal move.
  // Timing alone cannot establish any additional manner or intent.
  const prefix = /^(?:(?:just|first|originally|actually|really|legally|next)\s+)*/i.exec(words)[0];
  const next = prefix.match(/\bnext\b/gi);
  if (next && (!(premise || response) || next.length !== 1)) return null;
  const predicate = words.slice(prefix.length);
  const action = predicate.replace(/^(?:choose|chose|decide[ds]?|pick(?:ed)?|select(?:ed)?)\s+to\s+/i, '');
  // Consume the response preposition before assigning a side. A bare
  // "reply" or multiple competing actions do not identify the requested SAN.
  if (/\b(?:or|and)\b/i.test(action.split(',')[0])) return null;
  const actor = subject[1];
  const matches = pattern => {
    const verb = pattern.exec(action);
    if (!verb) return false;
    const rest = action.slice(verb[0].length).replace(/[?,]+$/, '');
    // "After X, ... play in reply" uses the same object as "play in
    // reply to X". Consume only the relation, leaving every other
    // modifier to be checked against the same recorded pair.
    let adjacent = !!next, related = false;
    const modifiers = rest.trim().split(' ');
    for (let i = 0; i < modifiers.length; i++) {
      const word = modifiers[i];
      if (/^in$/i.test(word) && /^(?:reply|response|return)$/i.test(modifiers[i + 1])) {
        if (related || !/^play(?:ed)?$/i.test(verb[0])) return false;
        related = true;
        i++;
        continue;
      }
      if (!word || /^(?:actually|really|legally)$/i.test(word)) continue;
      if (!strict) return !/ly\b/i.test(word);
      if (!(premise || response) || adjacent || !/^next$/i.test(word)) return false;
      adjacent = true;
    }
    return true;
  };
  if (matches(/^(?:answer(?:ed)?|repl(?:y|ied)|respond(?:ed)?|defend(?:ed)?) with\b/i)) {
    return { actor, role: 'reply' };
  }
  if (matches(/^(?:answer(?:ed)?|(?:repl(?:y|ied)|respond(?:ed)?) to|defend(?:ed)? against|play(?:ed)? in (?:reply|response) to)\b/i)) {
    return { actor, role: 'preceding' };
  }
  if (action !== predicate && !/^(?:play|make)\b/i.test(action)) return null;
  if (!matches(/^(?:play(?:ed)?|make|made|open|choose|chose|pick(?:ed)?|select(?:ed)?|decide[ds]? on|move)\b/i)) return null;
  return response ? { actor, role: 'reply' } : { actor };
}

// Only the immediately retained question can date an otherwise bare answer.
// Its actor belongs to the selected game, even when the seats have changed.
const askedMove = new RegExp('\\bon move (' + NW + ')', 'gi');

// Parse a single bound before removing turn or game qualifiers. A bare
// duration doesn't say whether it is a limit, a delay or time on a clock.
const timeOperators = {
  'no less than': '>=', 'not less than': '>=', 'not under': '>=', 'at least': '>=',
  'no more than': '<=', 'not more than': '<=', 'not over': '<=', 'at most': '<=', within: '<=',
  'less than': '<', under: '<', 'more than': '>', over: '>',
};
const replyLimit = new RegExp(
  '\\b(?:in )?(' + Object.keys(timeOperators).join('|') + ')\\s+(\\d+|' + NW + ')\\s*(ms|msecs?|milliseconds?|s|secs?|seconds?)\\b' +
  '(?=\\s*(?:[,?]|after\\b|in\\b|on\\b|as\\b|what\\b|which\\b|from\\b|measured\\b|timed\\b))', 'i');
const timingLeft = /\b(?:within|under|less than|thinking|deliberat\w*|clock)\b|(?:\b|\d)(?:milliseconds?|msecs?|seconds?(?! move)|secs?|minutes?|mins?|hours?|hrs?)\b|\d\s*(?:ms|s)\b/i;

function replyTiming(body) {
  // Only detached conversational clauses are incidental. Match them
  // before extracting the bound so its removal cannot create an aside.
  const normalized = body.replace(/\s+/g, ' ').trim();
  const text = normalized.replace(/(^|, ?)(?:(?:if|as) (?:I|you) (?:(?:may|can) )?(?:recall|remember|know)(?: correctly)?|if I may ask)(?=,|\?)/gi, '$1');
  const match = replyLimit.exec(text);
  const clause = match ? text.replace(match[0], '') : text;
  if (timingLeft.test(clause)) return null;
  if (!match) return { clause: text };
  if (/^in within\b/i.test(match[0])) return null;
  // Consume only an origin we can establish on the adjacent events.
  // Other origins or extra conditions must fail the full predicate check.
  const firstMove = /\b(?:(?:measured|timed) )?from the (?:first|1st|opening) move\b/i.exec(clause);
  const [, phrase, amount, unit] = match;
  const limitMs = numOf(amount) * (/^m/i.test(unit) ? 1 : 1000);
  if (!Number.isSafeInteger(limitMs)) return null;
  return {
    clause: firstMove ? clause.replace(firstMove[0], ' ') : clause,
    limit: { limitMs, operator: timeOperators[phrase.toLowerCase()], fromFirst: !!firstMove },
  };
}

// A detached clause with its own subject need not describe a board
// event. Restrict this to the edges of a question. Leave dates, move
// tokens, actions and game references for the ordinary premise checks.
// Only detached discourse predicates can be omitted. Other clauses
// need an event in the same score, or remain for the parser to reject.
const conversation = /(?:^|, )before (?:I|we|you) (?:forget|continue|go on|move on|leave)(?:,\s*(?=(?:in (?:reply|response|return), )?(?:what|which)\b)|(?=\?$))/gi;
const laterAction = /(?:^|,? )before (I|you|White|Black) (gave check|castled|(?:took|captured) (my|your|the) (pawn|knight|bishop|rook|queen))(?: on move (\w+))?(?=\?$|, (?:what|which)\b)/i;

function matchesAction(m, action, game) {
  const [, actor, verb, owner, piece, date] = action;
  if (m.color !== namedSide(actor, game.humanColor) || date && numOf(date) !== Number(m.before.split(' ')[5])) return false;
  if (piece) return type(m.captured) === piece.toLowerCase() &&
    (/^the$/i.test(owner) || namedSide(owner, game.humanColor) === other(m.color));
  return /^castled$/i.test(verb) ? /^O-O/.test(m.san) : /[+#]$/.test(m.san);
}

function moveQuestion(previous, facts) {
  if (!previous?.endsWith('?') || !moveInquiry.test(previous)) return;
  const excluded = questionAlternative(previous);
  if (excluded === null) return null;
  const body = excluded ? previous.slice(0, excluded.index) + previous.slice(excluded.end) : previous;
  // The next turn describes the adjacency of two plies. It supplies
  // neither a SAN object nor a duration.
  const nextTurn = /\bon (?:the )?(?:very )?next (?:turn|move)\b/i;
  const timing = replyTiming(body);
  if (!timing) return null;
  const { clause: untimed, limit } = timing;
  const adjacent = nextTurn.test(untimed);
  const later = laterAction.exec(untimed);
  const question = untimed.replace(laterAction, '').replace(nextTurn, '')
    .replace(conversation, '')
    .replace(/\bafter all(?=\s*[,?])/gi, '')
    .replace(/’/g, "'").replace(/\s+/g, ' ').replace(/ ([?,])/g, '$1');
  const [number, extraDate] = question.matchAll(askedMove);
  if (extraDate) return null;
  const first = /\b(?:(?:first|1st|opening) move|open with)\b/i.test(question);
  const latest = /\b(?:just (?:play(?:ed)?|answer(?:ed)?|repl(?:y|ied)|respond(?:ed)?)|last move)\b/i.test(question);
  const dated = first || latest || number || excluded?.number;
  if (!dated && !responseCue.test(question)) {
    if (excluded || adjacent || limit) return null;
    if (/\b(?:never|not|\w+n't) (?:to )?play\b/i.test(question)) return null;
    return;
  }
  // A relative window doesn't establish a numbered opening turn.
  if (first && /\bmove (?:after|following|since|before)\b/i.test(question)) return null;
  const refs = [...question.matchAll(REF_RE)];
  const ref = refs.length === 1 && facts && resolveRef(refs[0][0], facts, question);
  const game = !refs.length || ref?.current ? facts?.current :
    ref?.games?.length === 1 ? ref.games[0] : null;
  if (!game || game.disputed || /\b(?:another|other|different) game\b/i.test(question)) return null;
  // Only bind possessives in the move noun phrase. Prepositions and
  // determiners start a new phrase (for example, "my notes on your move").
  // A report with an embedded question ("what did my notes say was …")
  // dates the move in the embedded clause.
  // Resolve the whole reciprocal phrase before matching a possessive or
  // an agent. The opponent of the speaker is the human in the cited game.
  // Consume the preposition with its resolved game even in the middle
  // of the question. Leave the actual premise and turn for their checks.
  const [reference] = refs;
  let local = question;
  if (reference) {
    const before = question.slice(0, reference.index);
    // Only consume "of" when it attaches the game to the numbered turn.
    const turnEnd = number && number.index + number[0].length;
    const prefix = turnEnd && /^ of $/i.test(before.slice(turnEnd))
      ? before.slice(0, turnEnd) : before.replace(/\bin\s+$/i, '');
    local = prefix + ' ' + question.slice(reference.index + reference[0].length);
  }
  const normalized = local.replace(/\s+/g, ' ').replace(/\bgame's\b/gi, ' ')
    .replace(/\b(my|your) opponent('s)?\b/gi, (_, owner, possessive) =>
      owner.toLowerCase() === 'my' ? (possessive ? 'your' : 'you') : (possessive ? 'my' : 'I'))
    .replace(/\b(?:what|which) did (?:my|your|his|her|their|[\w-]+'s)\s+[^,?]+?\s+(?:was|is)\s+/gi, ' ');
  const parsed = replyObject(normalized);
  if (!parsed) return null;
  const { clause, premise } = parsed;
  const action = questionAction(clause, !!limit, premise);
  if (premise?.following && (limit || adjacent || action?.role)) return null;
  if (!action || (premise && action.role === 'preceding')) return null;
  if (!dated && !premise) return null;
  if ((adjacent || limit) && !premise && !action.role) return null;
  // Normalize a color description before checking for unresolved agents,
  // so the article in "by the player with Black" isn't a second owner.
  const agents = clause.replace(/\b(by|for)\s+(?:the\s+)?(?:player\s+(?:with|playing)\s+)?(White|Black)\b/gi, '$1 $2');
  // A decision about a move has a player, unlike a record or recollection
  // of it. Keep the complement too, so conflicting owners still disagree.
  const movePhrase = clause.replace(
    /\b(?:choice|selection|pick|decision)(?=\s+(?:of|for|as|on)\s+(?:[\w'-]+\s+)*move\b)/gi, 'move');
  const possessives = movePhrase.matchAll(/\b(the other side's|my|your|his|her|their|White|Black|[\w-]+'s)(?=(?:\s+(?!(?:a|an|the|as|of|for|to|on|in|about|by|with|from|was|is|my|your|their|his|her)\b)[\w-]+)*\s+move\b)/gi);
  const owners = [
    ...clause.matchAll(/\b(I|you|White|Black)\s+(?:just |first |originally )?(?:play(?:ed)?|open(?:ed)?|made|moved)\b/gi),
    ...agents.matchAll(/\b(?:by|for)\s+(I|me|you|White|Black)\b(?!'s\b)/gi),
    ...agents.matchAll(/\b(?:move\s+(?:(?:made|played|chosen|selected|picked|decided on)\s+)?|(?:choice|selection|pick|decision)\s+(?=by\b))(?:by|for)\s+(?!example\b|(?:the )?way\b|(?:(?:our|the|this) )?game\b)(\w+)\b/gi),
    // Only a color gives a seat here. "As you ..." introduces a clause.
    ...clause.matchAll(/\bas\s+(White|Black)\b/gi),
  ].map(m => m[1].replace(/'s$/i, ''));
  if (action.actor) owners.push(action.actor);
  const targets = Array.from(possessives, m => m[1].replace(/'s$/i, ''));
  if (action.role !== 'preceding') owners.push(...targets);
  const side = namedSide(owners[0], game.humanColor);
  if (owners.length && (!side || !game.humanColor || owners.some(o => namedSide(o, game.humanColor) !== side))) return null;
  if (action.role === 'preceding' && targets.some(o => namedSide(o, game.humanColor) !== other(side))) return null;
  if ((number && !numOf(number[1])) ||
      (latest && (first || number || game !== facts.current)) ||
      (first && number && numOf(number[1]) !== 1)) return null;
  if ((premise || excluded) && !side) return null;
  if (premise?.owner) {
    premise.side = namedSide(premise.owner, game.humanColor);
    if (!premise.side) return null;
  }
  let turn = number ? numOf(number[1]) : first ? 1 : undefined;
  if (!turn && !latest && !premise && excluded?.number) turn = Number(excluded.number);
  // A dated action has its own anchor. Plain before/after constrains
  // order only. A response, next move or timed reply needs adjacency.
  const precedence = turn && premise?.ordered && !action.role && !adjacent && !limit && !/\bnext\b/i.test(clause);
  return { game, side, premise, excluded, limit, precedence, later, current: game === facts.current, role: premise ? 'reply' : action.role, number: turn, latest };
}

function matchesTurn(move, { number, dots }) {
  return !number || (Number(number) === Number(move.before.split(' ')[5]) &&
    (dots === '.' ? 'w' : 'b') === move.color);
}

function matchesPremise(move, premise) {
  return (!premise.side || premise.side === move.color) && move.san === premise.san && matchesTurn(move, premise);
}

// A different legal option at the requested turn establishes a contrast,
// not a claim about which options the player considered.
function validContrast(move, excluded) {
  if (!excluded) return true;
  return matchesTurn(move, excluded) && excluded.san !== move.san &&
    new Chess(move.before).moves().includes(excluded.san);
}

function selectTurn(asked, moves, date, side, link) {
  // A linked field can only cite events already visible on its board.
  // A stale reference cannot locate a relative turn. An independently
  // dated move still has its own date when no board can be resolved.
  if (link === null && asked?.current && (asked.later || asked.premise?.following)) return;
  if (link && (asked === undefined || asked?.current)) {
    const board = moves?.[link.ply - 1];
    if (!board || board.before !== link.fenBefore || board.after !== link.fenAfter) return;
    moves = moves.slice(0, link.ply);
  }
  const pair = requestedTurn(asked, moves, date, side, link);
  if (!pair || !asked?.later) return pair;
  const later = moves.slice(moves.indexOf(pair.move) + 1).find(m => matchesAction(m, asked.later, asked.game));
  if (later) return { ...pair, later };
}

function requestedTurn(asked, moves, date, side, link) {
  let move;
  if (date) move = moves?.find(m => m.color === side && Number(m.before.split(' ')[5]) === date);
  else if (asked?.premise && !asked.latest) {
    // Without a date, only a unique recorded occurrence can anchor a reply.
    const priors = moves?.filter(m => matchesPremise(m, asked.premise) && m.color !== side);
    if (priors?.length === 1) move = moves[moves.indexOf(priors[0]) + (asked.premise.following ? -1 : 1)];
  } else if (link === undefined) move = moves?.at(-1);
  else if (link) move = moves?.[link.ply - 1];
  // Validate the responder at the requested turn before selecting the
  // preceding move. A first turn or an incomplete score proves no reply.
  if (asked === null || !move || (asked?.side && move.color !== asked.side) ||
      ((!asked || asked.latest) && !date && link && (move.after !== link.fenAfter || move.before !== link.fenBefore))) {
    return;
  }
  if (asked?.precedence) {
    const index = moves.indexOf(move);
    const events = moves.filter((m, i) => (asked.premise.following ? i > index : i < index) &&
      matchesPremise(m, asked.premise));
    if (events.length === 1) return { move, event: events[0] };
    return;
  }
  if (asked?.premise?.following) {
    const next = moves[moves.indexOf(move) + 1];
    if (next && next.before === move.after && next.color !== move.color && matchesPremise(next, asked.premise)) return { move, event: next };
    return;
  }
  if (asked?.role) {
    const prior = moves[moves.indexOf(move) - 1];
    if (!prior || prior.after !== move.before || prior.color === move.color) return;
    if (asked.premise && !matchesPremise(prior, asked.premise)) return;
    return { move: asked.role === 'preceding' ? prior : move, prior, reply: move, event: prior };
  }
  return { move };
}

// Only the played score timestamps are move events. Analysis and grade
// timestamps (including compact history) are not substitutes.
function replyInterval(events, pair, { limitMs, operator, fromFirst }) {
  if (!pair?.reply || (fromFirst && (pair.prior.color !== 'w' || pair.prior.before.split(' ')[5] !== '1'))) return;
  function timestamp(move) {
    const ply = 2 * Number(move.before.split(' ')[5]) - Number(move.color === 'w');
    const row = events?.[ply - 1];
    if (row?.ply !== ply || row.color !== move.color || (row.recordedSan ?? row.san) !== move.san ||
        row.fenBefore !== move.before || row.fenAfter !== move.after || typeof row.at !== 'string') return;
    const time = Date.parse(row.at);
    if (Number.isFinite(time) && new Date(time).toISOString() === row.at) return time;
  }
  const start = timestamp(pair.prior), end = timestamp(pair.reply);
  if (start === undefined || end === undefined) return;
  const elapsedMs = end - start;
  const satisfied = {
    '<': elapsedMs < limitMs, '<=': elapsedMs <= limitMs,
    '>': elapsedMs > limitMs, '>=': elapsedMs >= limitMs,
  };
  if (elapsedMs < 0 || !satisfied[operator]) return;
  return { start, end, elapsedMs, limitMs, operator, ...(operator.length === 1 && { strict: true }) };
}

const moveAdvice = /^((?:(\d+)(\.{3}|\.)\s*)?((?:[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|O-O(?:-O)?)[+#]?))(?=$|[.!?,;:—–…(\s])/i;
// A dependent predicate cannot stand after cutting its SAN. Detach
// only a complete instruction, with or without a conversational aside.
const instruction = /(?:protect|guard) your king|keep your king safe|watch your kingside|(?:watch|check|mind) (?:the|this|that) (?:center|file|diagonal|rank|square)|develop your (?:knights|bishops|pieces)|get (?:those|your|the) (?:knights|bishops|pieces|rooks) out|remember to castle/;
const command = '(?:(?:this time|now) )?(?:' + instruction.source + ')[.!]?';
const independentAdvice = new RegExp('^' + command + '$', 'i');
const seriesAdvice = new RegExp(', (?:so |and |but )?(' + command + ')$', 'i');
function answerAdvice(text, match) {
  const rest = text.slice(match[0].length)
    .replace(/^[\s,;:—–.!?…]+/, '')
    .replace(/^(?:\([^)]*\)|of course|naturally|obviously|as expected|indeed)(?:[\s,;:—–.!?…]+|$)/i, '')
    .replace(/^(?:and|but|so) /i, '');
  return independentAdvice.test(rest) ? rest.replace(/^./, c => c.toUpperCase()) : '';
}

function advisedTurn(text, replay, link, previous, facts) {
  const match = moveAdvice.exec(text);
  if (!match) return;
  const [, token, number, dots, san] = match;
  const advice = answerAdvice(text, match);
  const asked = moveQuestion(previous, facts);
  // Older saves may already have lost the question. For a standalone
  // answer, withhold a recorded move that occurs only beyond this board.
  // A repeated SAN with a visible occurrence is not uniquely in the future.
  if (link && asked === undefined && /^(?:$|\s*[,;:—–.!?…(]| (?:was (?:my move|your move|the answer|forced)|is what|or)\b)/i.test(text.slice(token.length))) {
    const index = replay.current.findIndex(m => m.san === san &&
      (!number || (m.color === (dots === '.' ? 'w' : 'b') && Number(m.before.split(' ')[5]) === Number(number))));
    if (index >= link.ply) return { token, advice, ok: false };
  }
  // Recognize the opening contrast independently of whether the
  // instruction is safe to detach when the opening fails.
  const contrast = /^, (?:and |but )?this time /i.test(text.slice(token.length)) && /^[a-h][3-6]$/i.test(san);
  if (!contrast && !advice && (!link || !previous?.endsWith('?'))) return;
  // Captures and piece moves have their own ordinary SAN checks. Only
  // take over that occurrence when a retained question scopes the answer.
  if (asked === undefined && !contrast) return;
  const game = asked?.game ?? facts?.current;
  const moves = game === facts?.current ? replay.current : replay.game(game);
  const color = number && (dots === '.' ? 'w' : 'b');
  // A numbered answer must agree with the question, including a request
  // for the current turn. It cannot override that turn with a real earlier SAN.
  const date = asked === undefined && number ? Number(number) : asked?.number;
  const side = asked?.side || (asked?.number ? 'w' : color);
  const pair = selectTurn(asked, moves, date, side, link);
  const move = pair?.move;
  const limit = asked?.limit;
  const interval = limit && replyInterval(game === facts.current ? replay.history : game.rec?.moves, pair, limit);
  const ok = (!limit || !!interval) && !!move && move.san === san && validContrast(move, asked?.excluded) &&
    (!number || (color === move.color && Number(number) === Number(move.before.split(' ')[5])));
  return { token, game, move, advice, ok, interval, later: pair?.later };
}

export function moveQuestionField(text) {
  return text.endsWith('?') && moveInquiry.test(text);
}

function openingChecks(text, facts, replay, link, previous) {
  // Raw field checks may contain the question and answer in one string.
  const lead = leadingQuestion.exec(text)?.[0] || '';
  const question = lead.trim() || (text.endsWith('?') ? text : '');
  const checks = [];
  // A numbered premise can itself be checked as SAN. Bind it to the
  // same pair, rather than letting an unrelated score supply the token.
  if (question && (responseCue.test(question) || link)) {
    const excluded = questionAlternative(question);
    const tokens = [...question.matchAll(/\b\d+\.{1,3}\s*[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?/g)].filter(t => t.index !== excluded?.start);
    const condition = laterAction.exec(question);
    if (tokens.length || condition || link) {
      const asked = moveQuestion(question, facts);
      if (asked?.premise || condition || asked === null || asked?.current && link) {
        const game = asked?.game;
        const moves = game === facts.current ? replay.current : game && replay.game(game);
        const pair = asked && selectTurn(asked, moves, asked.number, asked.side || (asked.number ? 'w' : undefined), link);
        const event = pair?.event;
        // On a linked board, even an unnumbered premise must not fall
        // through to a generic SAN check against the terminal score.
        if (link && asked?.premise && !asked.premise.number) {
          const san = asked.premise.san;
          const index = question.indexOf(san);
          if (index >= 0) tokens.push({ 0: san, index });
        }
        if (!tokens.length && !condition && !pair && asked?.current) {
          checks.push({ token: question, span: [0, question.length], kind: 'move', ok: false, via: null });
        }
        if (condition) {
          const start = condition.index + condition[0].search(/before/i);
          const end = condition.index + condition[0].length;
          checks.push({ token: question.slice(start, end), span: [start, end], kind: 'board event',
            ok: !!pair?.later, via: pair?.later ? game === facts.current ? 'game record' : 'earlier game record' : null,
            ...(pair?.later && { witnesses: [witness(game, pair.later)] }) });
        }
        for (const { 0: token, index } of tokens) {
          const ok = tokens.length === 1 && !!event && (!!asked.premise.number || token === event.san);
          checks.push({ token, span: [index, index + token.length], kind: 'move', ok,
            via: ok ? game === facts.current ? 'game record' : 'earlier game record' : null,
            ...(ok && { witnesses: [witness(game, event)] }) });
        }
      }
    }
  }
  const advised = advisedTurn(text.slice(lead.length), replay, link, lead.trim() || previous, facts);
  if (advised) {
    const { token, game, move, ok, interval, later } = advised;
    const kind = move?.before.split(' ')[5] === '1' ? 'opening' : 'move';
    checks.push({ token, span: [lead.length, lead.length + token.length], kind, ok,
      via: ok ? game === facts.current ? 'game record' : 'earlier game record' : null,
      ...(ok && interval && { interval }), ...(ok && { witnesses: [move, later].filter(Boolean).map(m => witness(game, m)) }) });
  }
  if (checks.length) return checks;
  // A repeated opening habit belongs to the human in each game. A piece
  // that went out and came back no longer counts as undeveloped.
  const trips = /\bmoving the same piece (twice|\w+ times) while others (?:sit|stay) at home\b/i.exec(text);
  const deadline = /\b(?:by|at|reached)(?: as (?:White|Black))? move (\w+)\b/i.exec(text);
  const dormant = deadline && /\b(?:familiar habit|old story|again)\b/i.test(text) && /\b(?:minors still asleep|still haven't moved|stayed home)\b/i.exec(text);
  const castle = deadline && /\b(uncastled|castled) yet again\b/i.exec(text);
  if (!trips && !dormant && !castle) return [];
  const limit = deadline ? numOf(deadline[1]) : 10;
  const named = [...text.matchAll(/\b(knight|bishop) on ([a-h][1-8])\b/gi)];
  const number = /\b(\w+) minors still asleep\b/i.exec(text);
  function openingPattern(moves, side, current) {
    if (!moves?.length || !limit) return false;
    const end = 2 * limit - Number(side === 'w');
    const opening = moves.slice(0, end);
    const home = new Set(['b', 'c', 'f', 'g'].map(f => f + (side === 'w' ? 1 : 8)));
    const moved = new Map();
    for (const e of track(opening).events) {
      home.delete(e.m.to);
      home.delete(e.m.from);
      if (e.m.color !== side || e.m.piece === 'p') continue;
      const count = (moved.get(e.from) || 0) + 1;
      if (trips && count === (trips[1] === 'twice' ? 2 : numOf(trips[1].split(' ')[0])) && home.size) return true;
      moved.set(e.from, count);
    }
    if (trips || moves.length < end) return false;
    if (castle && opening.some(m => m.color === side && /^O-O/.test(m.san)) !== /^castled$/i.test(castle[1])) return false;
    if (current && dormant && /knight and bishop/i.test(text) &&
        (!/\byour knight and bishop\b/i.test(text) || ![...home].some(s => /^[bg]/.test(s)) ||
          ![...home].some(s => /^[cf]/.test(s)))) return false;
    if (!dormant) return true;
    // The deadline cannot precede a cited example.
    if (current && [...text.matchAll(/\b(\d+)\.{1,3}[a-h][1-8]\b/g)].some(m => Number(m[1]) > limit)) return false;
    const board = new Chess(opening.at(-1).after);
    const asleep = [...home].filter(s => board.get(s)?.color === side && /[bn]/.test(board.get(s).type));
    // A comparison to the habit does not say that the same squares
    // or the same number of pieces were involved in the earlier game.
    if (!current) return asleep.length > 0;
    return asleep.length > 0 && (!number || numOf(number[1]) === asleep.length) &&
      named.every(([, piece, sq]) => asleep.includes(sq) && type(board.get(sq).type) === piece.toLowerCase());
  }
  const seat = /\breached as (White|Black)\b/i.exec(text);
  const ok = (!seat || namedSide(seat[1]) === facts.current?.humanColor) &&
    !(deadline && /\b(?:I|we|they|he|she|never|not) (?:also )?reached move\b/i.test(text)) &&
    !/\b(?:never|not|rarely|my habit of|I (?:keep|kept)) moving\b|\bmy (?:knight|bishop)\b/i.test(text) &&
    openingPattern(replay.current, facts.current?.humanColor, true) &&
    facts.games.some(g => openingPattern(replay.game(g), g.humanColor, false));
  return [receipt(trips || castle || dormant, ok, 'development')];
}

function namedSide(owner, human) {
  switch (owner?.toLowerCase()) {
    case 'white': return 'w';
    case 'black': return 'b';
    case 'you': case 'your': case 'yours': return human;
    case 'i': case 'me': case 'my': case 'mine':
    case 'your opponent': case 'the other side': return other(human);
    default: return null;
  }
}

// A named pawn's original file, the file where it now stands and its
// immediate source square can all differ. Check them on the same reply.
function captureAgent(description, reply, human) {
  if (!reply) return false;
  const m = /^(?:(my|your|white|black|the) (?:own )?)?(?:([a-h])(-file)?[- ])?(pawn|rook|knight|bishop|queen|king)(?: (?:from|on|at) ([a-h][1-8]))?$/i.exec(description);
  if (!m) return false;
  const side = namedSide(m[1], human);
  return (!side || side === reply.m.color) && type(reply.m.piece) === m[4].toLowerCase() &&
    (!m[2] || m[2] === (m[3] ? reply.m.from : reply.from)[0]) && (!m[5] || m[5] === reply.m.from);
}

// Apply each effect to the move being compared. A check is not
// necessarily mate, and declining one effect need not deny the other.
function effectsMatch(clause, move) {
  for (const part of clause.split(/,|\b(?:and|but)\b/i)) {
    // Read polarity left to right. "Without check or mate" shares
    // one sign, but "with check without mate" has two.
    let denied = false, start = 0;
    for (const effect of part.matchAll(/\b(?:check(?:s|ing)?|(?:check)?mat(?:es?|ing))\b/gi)) {
      if (/\b(?:double|discovered|me)\b/i.test(part)) return false;
      const lead = part.slice(start, effect.index);
      if (/\b(?:without|not|no|neither|never|doesn't|misses)\b/i.test(lead)) denied = true;
      else if (/\bwith\b/i.test(lead)) denied = false;
      start = effect.index + effect[0].length;
      const present = /mat/i.test(effect[0]) ? /#/.test(move.san) : /[+#]/.test(move.san);
      if (denied === present) return false;
    }
  }
  return true;
}

function hopClaim(claim, event, reply, human) {
  const actor = /\b(your opponent|the other side|white|black|you|I) (?:[a-z']+ )*?(played|made|repeated|play|make)\b/i.exec(claim);
  if (actor) {
    const denied = /\b(?:never|not|didn't|failed)\b/i.test(actor[0]);
    if (denied === (namedSide(actor[1], human) === event.m.color)) return false;
  }
  const as = /\bas (white|black)\b/i.exec(claim);
  if (as && namedSide(as[1], human) !== event.m.color) return false;
  const dates = /\bon (?:(?:(my|your|the) )?(\w+(?:-\w+)?) move|move (\w+))\b/gi;
  for (const [, owner, ordinal, cardinal] of claim.matchAll(dates)) {
    if (numOf(ordinal || cardinal) !== Number(event.m.before.split(' ')[5])) return false;
    if (owner && !/^the$/i.test(owner) && namedSide(owner, human) !== event.m.color) return false;
  }
  if (/\b(?:neither|won|lost|we|they|he|she)\b/i.test(claim)) return false;
  const loss = /\bcost (you|me) (a|the|your|my) (\w+)/i.exec(claim);
  if (/\bcost\b/i.test(claim)) {
    if (!loss || !reply || !/^(?:piece|knight)$/i.test(loss[3])) return false;
    const owner = namedSide(loss[1], human);
    const possessor = namedSide(loss[2], human);
    const denied = /\b(?:never|didn't|not) cost\b/i.test(claim);
    if ((possessor && owner !== possessor) || denied === (owner === event.m.color)) return false;
    if (!effectsMatch(claim, reply.m)) return false;
  }
  const source = /\b(?:it was|with|to|by) ((?:(?:the|my|your) )?(?:own )?(?:(?:black|white) )?(?:[a-h](?:-file)?[- ])?(?:pawn|rook|bishop|knight|queen|king)(?: (?:from|at|on) [a-h][1-8])?)/i.exec(claim);
  if (source && !captureAgent(source[1].replace(/^the (white|black) /i, '$1 '), reply, human)) return false;
  if (!source && /\bpawn\b/i.test(claim)) return false;
  const excluded = /\b(?:rather than|not) ((?:my |your |a )?(?:[a-h]-)?(?:pawn|rook|knight|bishop|queen|king)|I|you|\w+)\b/i.exec(claim);
  if (excluded) {
    const alt = excluded[1];
    if (source && captureAgent(alt, reply, human)) return false;
    if (loss && /^a (?:piece|knight)$/i.test(alt)) return false;
    if (actor && namedSide(alt, human) === human) return false;
    if (numOf(alt) != null && numOf(alt) === numOf(/(\w+) minor pieces/i.exec(claim)?.[1])) return false;
  }
  return true;
}

// A repeated capture can have the same geometry but a different pawn.
// A hop can repeat without the same reply. Keep those tests independent.
const pawnDeparture = new RegExp('\\bthat pawn left ([a-h][1-8]) on move (' + NW + ')\\b', 'i');
function motifChecks(text, previous, toks, games, facts, replay) {
  const out = [];
  const current = facts.current;
  // Keep the local assertion together. A denial of an introductory
  // prediction is independent of a comparison introduced by "but".
  const compare = (match, predicate, localPolarity = false) => {
    if (!match) return;
    const game = games.length === 1 && games[0];
    const moves = game && replay.game(game);
    const lead = text.slice(0, match.index);
    const local = lead.split(/;\s*|\bbut\s+(?!without|gives|does|not|no |it (?:is|does) )/i).at(-1);
    const index = match.index - local.length;
    const scope = text.slice(index).split(/, so\b|;/i)[0].replace(/[.!?]$/, '');
    out.push(receipt({ index, 0: scope }, moves && current?.humanColor === game.humanColor &&
      (localPolarity || !/\b(?:never|not|didn't|wasn't|haven't|saved|escaped)\b/i.test(scope)) &&
      predicate(track(moves).events, track(replay.current).events, game.humanColor, scope)));
  };
  // The colour of a numbered move belongs to that score. Compare
  // player seats, not just SAN, even when both sides made a king move.
  const color = /\b(?:same move number,? )?(?:(same|opposite|different) colou?r|both (?:as|playing) (White|Black))\b/i.exec(text);
  if (color && games.length) {
    const game = games.length === 1 && games[0];
    const reference = toks.length === 1 && toks[0];
    const live = replay.current.findLast(m => m.color === current?.humanColor);
    const old = game && reference && replay.game(game)?.[reference.num * 2 - (reference.color === 'w' ? 2 : 1)];
    const gaveUp = move => move.piece === 'k' && !move.san.startsWith('O') &&
      (move.color === 'w' ? /[KQ]/ : /[kq]/).test(move.before.split(' ')[2]);
    out.push(receipt(color, old && live && old.color === game.humanColor && norm(old.san) === reference.san &&
      (color[2] ? live.color === old.color && live.color === color[2][0].toLowerCase()
        : (live.color === old.color) === /^same$/i.test(color[1])) &&
      (!/move number/i.test(color[0]) || old.before.split(' ')[5] === live.before.split(' ')[5]) &&
      (!/\bcastling\b/i.test(text) || gaveUp(old) && gaveUp(live))));
  }
  const departure = pawnDeparture.exec(text);
  if (departure) {
    const events = track(replay.current).events;
    const last = events.at(-1);
    const victim = /\b(?:ate|captured|took) (?:a |the |your )?(horse|knight|rook|queen|pawn|bishop) on ([a-h][1-8])/i.exec(text);
    const first = events.find(e => e.from === last.from);
    out.push(receipt(departure, last?.m.piece === 'p' && last.from === departure[1] &&
      Number(first.m.before.split(' ')[5]) === numOf(departure[2]) && (!victim ||
        last.sq === victim[2] && type(last.m.captured) === victim[1].replace('horse', 'knight')), 'position'));
  }
  const loss = /\byour (queen|bishop|knight|rook) on ([a-h][1-8]) (?:dropped|dropping|fell) to (?:a|my) (pawn|knight|rook|bishop|queen)\b/i.exec(text);
  if (loss && games.length) out.push(receipt(loss, games.every(g => replay.game(g)?.some(m =>
    m.color !== g.humanColor && type(m.piece) === loss[3] && type(m.captured) === loss[1] && m.to === loss[2]))));
  const cost = /\bsame move, same square\b.*?\bcost you (?:the|your) (knight|bishop|rook|queen) on ([a-h][1-8])/i.exec(text);
  compare(cost, (past, now, human) => {
    const last = now.at(-1)?.m;
    return last?.color === human && past.some((e, i) => e.m.lan === last.lan && e.m.color === human &&
      past[i + 1]?.sq === cost[2] && type(past[i + 1]?.m.captured) === cost[1]);
  });
  const pattern = /\bsame ([a-h]x[a-h][1-8])(?: capture)?\b/i.exec(text)
    || /^([a-h]x[a-h][1-8])\b.*?\bsame pawn capture\b/i.exec(text);
  const identity = /\bsame pawn on ([a-h][1-8]) (?:ate|captured|took) (?:a|your|the) (knight|bishop|rook|queen|pawn)\b/i.exec(text);
  if (games.length) compare(identity || pattern, (past, now, human, claim) => {
    if (/\b(?:not (?:the )?same|saved|escaped|won|lost (?:me|you|my)|cost me|didn't lose|never lost)\b/i.test(claim)) return false;
    const captures = e => e.m.color !== human && e.m.piece === 'p' && e.m.captured &&
      (identity ? e.sq === identity[1] && type(e.m.captured) === identity[2] : norm(e.m.san) === pattern[1]);
    const namedVictim = /\b(?:ate|took|captured|lost) (?:a|the|your) (queen|bishop|rook|knight|pawn)\b/i.exec(text);
    const anchor = toks.find(t => /^ lost\b/i.test(text.slice(t.end)));
    const projected = /\b(my|your|the) ([a-h][1-8]) pawn takes it\b/i.exec(text);
    if (projected && /^your$/i.test(projected[1])) return false;
    const live = projected && now.length
      ? new Chess(now.at(-1).m.after).moves({ verbose: true }).filter(m =>
        m.from === projected[2] && effectsMatch(claim, m)).map(m => ({ m, sq: m.to }))
      : now;
    return past.some((e, i) => captures(e) && (!namedVictim || type(e.m.captured) === namedVictim[1]) && (!anchor || (i === 2 * anchor.num - Number(anchor.color === 'w') &&
      norm(past[i - 1].m.san) === anchor.san && past[i - 1].m.to === e.sq)) &&
      live.some(l => captures(l) && l.m.lan === e.m.lan && l.m.captured === e.m.captured && (!identity || l.from === e.from) && (!anchor || effectsMatch(claim, e.m))));
  }, true);
  const taker = /\b(?:my|your) ([a-h])-pawn\b.*?\b(?:ate|took|captured) it with ([a-h]x[a-h][1-8])/i.exec(text);
  if (games.length && taker) {
    const at = /\byour (knight|bishop|rook|queen|pawn) (?:landed )?on ([a-h][1-8])/i.exec(text);
    out.push(receipt(taker, /^my /i.test(taker[0]) && games.length === 1 && track(replay.game(games[0]) || []).events.some(e =>
      e.m.color !== games[0].humanColor && e.m.piece === 'p' && e.from[0] === taker[1] &&
      norm(e.m.san) === taker[2] && (!at || (type(e.m.captured) === at[1] && e.sq === at[2])))));
  }
  const hop = /\b(?:same|this exact) knight hop\b(?: to ([a-h][1-8]))?(?: with (\w+) minor pieces still (?:asleep )?at home)?/i.exec(text);
  const died = /\b(?:(?:a|the) knight of (yours|mine)|(my|your|a white|a black) knight) (?:also )?(?:never )?(?:died|fell) on ([a-h][1-8])/i.exec(text);
  if (games.length) compare(hop || died, (past, now, human, claim) => {
    if (died && (namedSide((died[1] || died[2]).replace(/^a /i, ''), human) !== human ||
        /\bnever (?:died|fell)/i.test(claim))) return false;
    if (/\bminor pieces\b/i.test(claim) && !hop?.[2]) return false;
    const sq = died?.[3] || hop[1] || now.at(-1)?.m.to;
    const spoken = /\bN([a-h][1-8])\b/.exec(text);
    if (spoken && spoken[1] !== sq) return false;
    if (hop?.[2] && now.at(-1)?.m.piece === 'n' && now.at(-1).m.to !== sq) return false;
    const legs = events => events.filter((e, i) => {
      if (e.m.piece !== 'n' || e.m.color !== human || e.m.to !== sq) return false;
      if (hop?.[2]) {
        const moved = new Set(events.slice(0, i + 1).map(t => t.from));
        const home = ['b', 'c', 'f', 'g'].map(f => f + (human === 'w' ? 1 : 8));
        const board = new Chess(e.m.after);
        if (home.filter(s => !moved.has(s) && board.get(s)?.color === human &&
          ['n', 'b'].includes(board.get(s).type)).length !== numOf(hop[2])) return false;
      }
      const reply = events[i + 1];
      if ((died || /\bcost\b/i.test(claim)) && reply?.victim !== e.from) return false;
      return events !== past || hopClaim(claim, e, reply, human);
    });
    return legs(past).some(e => legs(now).some(l => l.from === e.from && l.m.lan === e.m.lan));
  }, true);
  const walk = /\byour king walk(?:ing)? into tactics\b.*?\bearlier games\b/i.exec(text);
  if (walk) {
    const walked = (moves, side) => moves?.some((m, i) => m.color === side && m.piece === 'k' &&
      !m.isKingsideCastle() && !m.isQueensideCastle() && moves[i + 1]?.san.endsWith('#'));
    out.push(receipt(walk, walked(replay.current, current?.humanColor) &&
      facts.games.filter(g => walked(replay.game(g), g.humanColor)).length >= 2));
  }
  // A linked 'both times' needs the two referenced moves and the
  // actual captures, each available before the corresponding king move.
  const ignored = /\bboth times a king move (ignored|stopped) what (I|you) (?:was|were) (?:already )?threatening\b/i.exec(text);
  if (ignored) {
    const anchors = [...previous.matchAll(/\b(\d+)(\.{1,3})(K[a-h][1-8])[+#]? let (?:me play |\d+\.{1,3})(\w+x[a-h][1-8])/g)];
    const matches = (moves, side, anchor) => {
      if (!anchor) return false;
      const i = +anchor[1] * 2 - (anchor[2] === '.' ? 2 : 1);
      const move = moves?.[i], reply = moves?.[i + 1];
      return move?.color === side && norm(move.san) === anchor[3] && reply?.captured &&
        norm(reply.san) === anchor[4] && new Chess(move.before).attackers(reply.to, reply.color).includes(reply.from);
    };
    const prior = facts.games[0];
    out.push(receipt(ignored, ignored[1] === 'ignored' && ignored[2] === 'I' && prior && prior.num === current?.num - 1 && anchors.length === 2 &&
      /\blast game $/i.test(previous.slice(0, anchors[1].index)) &&
      matches(replay.current, current.humanColor, anchors[0]) &&
      matches(replay.game(prior), prior.humanColor, anchors[1])));
  }
  const leak = /\bsame (?:leak|mistake) that cost you (?:the|your) (queen|rook|bishop|knight) on ([a-h][1-8])/i.exec(text);
  if (leak && (!previous || /\b(?:ignored|already (?:attacked|under attack))\b/i.test(previous))) {
    const g = games.length === 1 && games[0];
    const moves = g && replay.game(g);
    out.push(receipt(leak, previous && moves && moves.some((m, i) => {
      if (!i || m.color === g.humanColor || m.to !== leak[2] || type(m.captured) !== leak[1]) return false;
      const before = new Chess(moves[i - 1].before);
      return before.get(m.to)?.color === g.humanColor && moves[i - 1].to !== m.to && before.isAttacked(m.to, m.color);
    })));
  }
  const different = /\bdifferent pawn this time, same (?:free )?knight(?: target)?\b/i.exec(text);
  if (different) {
    const target = /\bmy ([a-h][1-8]) pawn\b/i.exec(text);
    const prior = /\b(\d+)(\.{1,3})([a-h]x[a-h][1-8])/i.exec(previous);
    const last = replay.current.at(-1);
    const g = games.length === 1 && games[0];
    const index = prior && Number(prior[1]) * 2 - (prior[2] === '.' ? 2 : 1);
    const moves = g && replay.game(g);
    const old = moves && prior && track(moves).events[index];
    const hop = moves?.[index - 1];
    const ok = target && !/\b(?:never|not|isn't)\b/i.test(text) && last?.piece === 'n' && last.color === current?.humanColor &&
      last.color === g?.humanColor && hop?.lan === last.lan && hop.piece === 'n' &&
      old?.m.captured === 'n' && old.sq === last.to && norm(old.m.san) === prior[3] &&
      new Chess(last.after).moves({ verbose: true }).some(m => m.from === target[1] &&
        m.piece === 'p' && m.to === last.to && (track(replay.current).at.get(m.from) || m.from) !== old.from);
    out.push(receipt(different, ok));
  }
  const dates = /^game \w+(?: and game \w+)+ called\b/i.exec(text);
  if (dates) {
    const last = /^(\d+)(\.{1,3})([a-h][1-8])\b/.exec(previous);
    const index = last && +last[1] * 2 - (last[2] === '.' ? 2 : 1);
    const matches = (moves, side) => last && moves?.[index]?.color === side && norm(moves[index].san) === last[3];
    out.push(receipt(dates, new Set(games).size === dates[0].match(/game /gi).length && games.length > 1 && matches(replay.current, current?.humanColor)
      && games.every(g => matches(replay.game(g), g.humanColor))));
  }
  return out;
}

// An offer is a turn, a victim is an individual, and a collection is
// an actual capture. Repeated offers of one piece are one souvenir.
const victimNumber = new RegExp('\\b(knight|bishop|rook|queen) number (' + NW + ') (?:handed|given) over in (' + NW + ') games', 'i');
const victimTypes = new RegExp('\\b(a|an|' + NW + ') (knight|rook|bishop|queen)s?\\b', 'gi');
// Consume the entire quantity. A number after "all" names the size
// of the group, while an exception reduces the number actually taken.
function captureQuantity(phrase, size, rows) {
  // A distribution adds a per-game constraint to the same collection.
  // Neither a trailing aside nor an exception supplies a second victim.
  const suffix = /(?:,? (?:too|myself|in total|as promised|fair and square|(\w+) per game|in (?:those|our) (\w+) games))$/i.exec(phrase);
  if (suffix) {
    if (suffix[1] && rows.some(r => r.filter(v => v.taken).length !== numOf(suffix[1]))) return null;
    if (suffix[2] && numOf(suffix[2]) !== rows.length) return null;
    phrase = phrase.slice(0, suffix.index);
  }
  const exception = /,? (?:except(?: for)?|but) (\w+)$/i.exec(phrase);
  if (exception) phrase = phrase.slice(0, exception.index);
  const count = /^(?:only |exactly |just )?(all|every (?:single )?one|both|none|the lot|\w+)(?: (?:out )?of (?:the )?(\w+)| (\w+)|\/(\d+))?(?: of them)?$/i;
  const m = count.exec(phrase.toLowerCase());
  if (!m) return null;
  const whole = /^(all|every |the lot)/.test(m[1]);
  const denominator = m[2] || m[3] || m[4];
  if (m[3] && m[1] !== 'all') return null;
  if (denominator && denominator !== 'them' && numOf(denominator) !== size) return null;
  const n = whole || (m[1] === 'both' && size === 2) ? size : m[1] === 'none' ? 0 : numOf(m[1]);
  if (!exception) return n;
  const except = numOf(exception[1]);
  return whole && except != null && except <= size ? size - except : null;
}

// Exposure is distinct from the subsequent capture. Preserve the
// turn, location and first action involving that victim together.
function exampleMatches(text, victim, game, rows) {
  if (!victim || !rows || /\bfor free\b/i.test(text)) return false;
  const turn = /\bon move (\w+)/i.exec(text);
  const agents = [...text.matchAll(/\b(?:(?:taken|captured) by|(?:took|take|captured|capture) with) ((?:(?:my|your|the) )?(?:[a-h]-)?\w+(?: from [a-h][1-8])?)/gi)];
  const subject = /\b((?:my|your|the) (?:[a-h]-)?\w+) (?:took|captured)\b/i.exec(text);
  const passiveDenial = /\b(?:never|not) (?:captured|taken)\b/i.test(text);
  const action = /\b(I|you) (never |didn't |did not )?(took|take|captured|capture|saved)\b/i.exec(text);
  return rows.some(row => row.piece === victim[1] && row.offers.some(({ sq, number, capture }) => {
    if (sq !== victim[2] || (turn && numOf(turn[1]) !== number)) return false;
    if (subject && !captureAgent(subject[1], capture, game.humanColor)) return false;
    if (passiveDenial && !agents.length && capture) return false;
    for (const agent of agents) {
      if (captureAgent(agent[1], capture, game.humanColor) === passiveDenial) return false;
    }
    if (action) {
      if (action[3] === 'saved') return false;
      const taken = capture?.m.color === namedSide(action[1], game.humanColor);
      if (taken === !!action[2]) return false;
    }
    return true;
  }));
}

const series = /\b(?:hung|hanging) pieces (?:have )?(?:shown up|appeared) (?:in|across) (every|each|many|all|no) (?:of our )?games?\b/i;
const transfers = new RegExp(`\\b(${NW}) (knight|bishop|queen|rook)s? (?:now )?(gifted|offered|lost|taken) (?:across|in|over) (${NW}) games?\\b`, 'i');
const breakdown = new RegExp(`\\bin every one of our (${NW}) games (?:you've|you have) left a piece (?:sitting )?en prise, (${NW}) of them (knight|bishop|rook|queen)s?\\b`, 'i');

// Keep game, birth square, offer and fate together. Tags nominate turns,
// but neither capture nor availability follows from the tag itself.
function seriesChecks(text, match, group, records, valid, games) {
  const total = transfers.exec(text), parts = breakdown.exec(text);
  const every = parts || /^(every|all|each)$/i.test(match[1]);
  const rows = group.flatMap(g => records.get(g) || []);
  const covered = group.filter(g => records.get(g)?.length).length;
  const piece = total?.[2] || parts?.[3];
  const offered = total && /^offered$/i.test(total[3]);
  const selected = rows.filter(r => (!piece || r.piece === piece.toLowerCase()) && (!total || offered || r.taken));
  const expected = numOf(total?.[1] || parts?.[2]);
  const size = numOf(total?.[4] || parts?.[1]);
  const absent = /\b(?:never|no|didn't|not)\b/i.test(text);
  let ok = valid && !absent && (total || (every ? covered === group.length : covered >= 3));
  if (total || parts) ok &&= expected <= COUNT_CAP && size <= COUNT_CAP && size === group.length &&
    selected.length === expected && group.every(g => !g.rec || g.rec.humanMoves?.every(h => Array.isArray(h.tags) && !h.tagsUnknown));
  const check = receipt(match, ok, 'count');
  if (check.ok) check.witnesses = rows.map(r => r.offers[0].witness);
  const out = [check];
  const examples = [...text.matchAll(/\b(?:(the|your|my) (knight|bishop|rook|queen) on )?([a-h][1-8]) (?:in )?(?:\w+ games? ago|last game|game \w+)\b/gi)];
  for (const [i, x] of examples.entries()) {
    const g = games[i];
    const kind = x[2] || piece;
    const event = records.get(g)?.filter(r => r.piece === kind?.toLowerCase() && (!total || offered || r.taken))
      .flatMap(r => r.offers).find(o => o.sq === x[3]);
    const c = receipt(x, valid && event && !/^my$/i.test(x[1]) && games.length === examples.length);
    if (c.ok) c.witnesses = [event.witness];
    out.push(c);
  }
  if (series.test(text) && /\bfrom (?:the|my|your)\b/i.test(text)) {
    const range = text.slice(match.index + match[0].length).replace(/^[^,]*, from /i, '').replace(/[.!]$/, '');
    // Only an exhaustive parse of the two endpoints owns this clause.
    check.datedRange = match.index === 0 && examples.length === 2 && range === examples.map(x => x[0]).join(' to ');
    if (!check.datedRange) out.push(receipt({ index: 0, 0: text }, false));
  }
  const example = /\blike (\d+\.+\S+) [^,]*?into (my|your) (knight|bishop|rook|queen|pawn)\b/i.exec(text);
  if (parts && example) {
    const event = games.length === 1 && records.get(games[0])?.flatMap(r => r.offers).find(o =>
      o.witness.ply === games[0].moves.get(norm(example[1]))?.ply && o.capture &&
      type(o.capture.m.piece) === example[3].toLowerCase() && o.capture.sq === o.sq);
    out.push(receipt(example, valid && event && /^my$/i.test(example[2])));
  }
  return out;
}

function collectionChecks(text, facts, replay, games) {
  const seriesClaim = series.exec(text) || transfers.exec(text) || breakdown.exec(text);
  const all = /\b(?:leaving pieces en prise|hanging a piece)\b[^.;]*?\b(every|no) game\b/i.exec(text);
  const club = /\b(knight|bishop|rook|queen)s,? (?:a|the) (knight|bishop|rook|queen),? and now (?:the|your) (knight|bishop|rook|queen) joins the club\b/i.exec(text);
  const most = /\byour (bishop|knight|queen|rook)s (?:have been|are) the most (?:charitable |generous )?donors\b/i.exec(text);
  if (!club && !most && !seriesClaim && !all && !/\b(?:souvenirs|left a piece hanging|number|game after game)\b/i.test(text)) return [];
  const list = [...text.split(/, (?:so|but) /i)[0].matchAll(victimTypes)];
  const split = /\b(?:souvenirs|left a piece hanging)\b/i.test(text) && list.length > 0;
  const numbered = victimNumber.exec(text);
  const repeated = /\b(?:leaving pieces en prise|hanging a piece) [^.;]*game after game\b/i.exec(text);
  if (!club && !most && !seriesClaim && !all && !split && !numbered && !repeated) return [];
  const prior = facts.games;
  const group = [...prior].reverse();
  if (!split && replay.current.length) group.push(facts.current);
  const habit = facts.habits?.find(h => h.tag === 'hung_piece');
  const instances = [...(habit?.instances || []), ...(habit?.liveOne ? [habit.liveOne] : [])];
  const records = new Map();
  let valid = completeHistory(facts) && !!prior.length &&
    !/\b(?:never|not|didn't|haven't|did not|have not) (?:left|leave|hung|hang|taken|take|shown|every|handed)\b/i.test(text);
  for (const g of group) {
    const live = g === facts.current;
    const moves = live ? replay.current : replay.game(g);
    if (!moves?.length) { valid = false; continue; }
    const { events } = track(moves);
    const offers = new Map();
    for (const x of instances.filter(x => x.gameId === g.id)) {
      const turn = moves[x.ply - 1];
      if (turn?.color !== g.humanColor || norm(turn.san) !== norm(x.san)) { valid = false; continue; }
      const board = new Chess(turn.after);
      for (const [i, sq] of x.squares.entries()) {
        const victim = board.get(sq);
        const captures = capturesAt(board, sq);
        if (victim?.color !== g.humanColor || type(victim.type) !== x.pieces[i] ||
            !captures.some(m => m.to === sq)) { valid = false; continue; }
        // Castling places a second piece without a separate SAN.
        const arrival = events.slice(0, x.ply).findLast(e => e.m.to === sq || e.castle?.to === sq);
        const id = arrival?.castle?.to === sq ? arrival.castle.from : arrival?.from || sq;
        const next = events.slice(x.ply).find(e => e.from === id || e.victim === id);
        const capture = next?.victim === id ? next : null;
        const row = offers.get(id) || { piece: type(victim.type), offers: [] };
        if (seriesClaim && !offeredAt(turn, sq, row.piece, null, board, captures)) continue;
        row.offers.push({ sq, number: Math.ceil(x.ply / 2), capture,
          witness: { ...witness(g, turn), square: sq, piece: row.piece, origin: id, capture: capture?.m.san } });
        row.taken ||= !!capture;
        offers.set(id, row);
      }
    }
    records.set(g, [...offers.values()]);
  }
  if (seriesClaim) return seriesChecks(text, seriesClaim, group, records, valid, games);
  const rows = [...records.values()];
  const out = [];
  if (club || most) {
    // Count different pieces, even when the same opportunity recurs.
    const offers = rows.flat();
    const total = name => offers.filter(r => r.piece === name.toLowerCase()).length;
    const latest = o => o.witness.game === facts.current.num && o.witness.ply === replay.current.length;
    const support = club ? total(club[1]) >= 2 && total(club[2]) > 0 &&
      new Set(club.slice(1).map(s => s.toLowerCase())).size === 3 &&
      offers.some(r => r.piece === club[3].toLowerCase() && r.offers.some(latest))
      : total(most[1]) > 0 && offers.every(r => r.piece === most[1].toLowerCase() || total(r.piece) < total(most[1]));
    const c = receipt(club || most, valid && support && (!most || prior.every(g =>
      g.rec.humanMoves.every(h => Array.isArray(h.tags) && !h.tagsUnknown))), 'count');
    if (c.ok) c.witnesses = offers.map(r => (r.offers.find(latest) || r.offers[0]).witness);
    out.push(c);
  }
  if (all || repeated) {
    const example = /\bincluding\b([^.;]*)/i.exec(text);
    const victim = example && /\b(?:the|your) (rook|queen|bishop|knight) on ([a-h][1-8])\b/i.exec(example[1]);
    const ok = valid && (all ? /^every$/i.test(all[1]) && rows.every(r => r.length) : rows.filter(r => r.length).length >= 2);
    out.push(receipt(all || repeated, ok, 'count'));
    if (example) {
      const contrast = /(?:, not|rather than) (?:\w+ games? ago|last game|game \w+)/i.test(example[0]);
      const matches = g => exampleMatches(example[0], victim, g, records.get(g));
      const proven = valid && games.length === (contrast ? 2 : 1) && matches(games[0]) &&
        (!contrast || (records.has(games[1]) && !matches(games[1])));
      out.push(receipt(example, proven));
    }
  }
  if (split) {
    const expected = list.flatMap(m => Array(Math.min(COUNT_CAP + 1, numOf(m[1]) ?? 1)).fill(m[2].toLowerCase()));
    const victims = rows.flat();
    const total = new RegExp('\\b(?:first |our )(' + NW + ') (souvenirs|games)', 'i').exec(text);
    const souvenirs = /\bsouvenirs from you\b/i.test(text);
    const ok = valid && expected.length <= COUNT_CAP && total &&
      numOf(total[1]) === (total[2] === 'games' ? group.length : expected.length) &&
      rows.every(r => r.length) && victims.length === expected.length &&
      !/\b(?:I(?:'ve)? left|you (?:took|captured)|never|not|didn't)\b/i.test(text) &&
      (!souvenirs || victims.every(v => v.taken)) &&
      victims.map(v => v.piece).sort().join() === expected.sort().join();
    const start = list[0].index;
    out.push(receipt({ index: start, 0: text.slice(start, list.at(-1).index + list.at(-1)[0].length) }, ok, 'count'));
    const actions = /\b(I|you) (?:(?:only|just) )?(took|captured|lost|managed to (?:take|capture)) ([^.;!?]+?)(?=,? (?:and|but) (?:I|you) |[.;!?]|$)/gi;
    for (const collected of text.matchAll(actions)) {
      const lost = /^lost$/i.test(collected[2]);
      const n = captureQuantity(collected[3], victims.length, rows);
      out.push(receipt(collected, ok && lost === /^you$/i.test(collected[1]) &&
        n === victims.filter(v => v.taken).length, 'count'));
    }
  }
  if (numbered) {
    const places = /\bafter ([a-h][1-8]) last game and ([a-h][1-8]) the one before/i.exec(text);
    const has = (g, sq) => records.get(g)?.some(v => v.piece === numbered[1] && v.offers.some(o => o.sq === sq));
    out.push(receipt(numbered, valid && numOf(numbered[3]) === group.length &&
      numOf(numbered[2]) === rows.flat().filter(r => r.piece === numbered[1]).length &&
      (!places || has(prior[0], places[1]) && has(prior[1], places[2])), 'count'));
  }
  return out;
}

// Generate verbose legal replies only for origins attacking the target.
// Geometric reach alone cannot rule out a pin or an unresolved check.
function capturesAt(board, square) {
  return board.attackers(square, board.turn()).flatMap(from =>
    board.moves({ square: from, verbose: true }).filter(m => m.captured && m.to === square));
}

// An attack, a profitable capture and a played capture are different facts.
// Use the legal reply set for availability, even when a pawn recapture
// would recover part of the price of a minor piece.
export function offeredAt(move, square, piece, attacker, position, captures) {
  if (!move) return null;
  const board = position || new Chess(move.after);
  const victim = board.get(square);
  if (victim?.color !== move.color || type(victim.type) !== piece) return null;
  return (captures || capturesAt(board, square)).find(take => {
    if (take.to !== square || !take.captured || (attacker && take.from !== attacker)) return false;
    return VALUES[take.piece] < VALUES[victim.type] ||
      !capturesAt(new Chess(take.after), square).length;
  });
}

export function witness(game, m) {
  return { game: game.num, ply: 2 * Number(m.before.split(' ')[5]) - Number(m.color === 'w'),
    human: game.humanColor, san: m.san, from: m.from, to: m.to };
}

const guard = /\b(?:with (?:nothing|no support) behind (?:it|him)|undefended|unprotected|into danger|defended by (?:the |your |my )?([a-h][1-8]) pawn)\b/i;
const fileComparison = /\bonto (my|your) rook's file,? castling (?:gone|lost),? the same (trick|loss of castling rights) as\b/i;

function gaveUpCastling(m) {
  return m?.piece === 'k' && !m.san.startsWith('O') &&
    (m.color === 'w' ? /[KQ]/ : /[kq]/).test(m.before.split(' ')[2]);
}

function rookFile(m) {
  const position = new Chess(m.after);
  return position.findPiece({ type: 'r', color: other(m.color) }).some(sq => sq[0] === m.to[0]);
}

// A speaker may name a defender, an intervening check and the later
// capture. The check must not move or dispose of the named victim.
function sequenceChecks(text, toks, games, replay, current) {
  const file = fileComparison.exec(text);
  const protection = guard.exec(text);
  if (!file && !(protection && /\bwhere (?:that|the|your|my) (?:knight|bishop|rook|queen)\b/i.test(text))) return [];
  if (games.length !== 1 || !toks.length) return [receipt(file || protection, false)];
  const [game] = games;
  const moves = replay.game(game);
  const steps = toks.map(t => moves?.[game.moves.get(t.key)?.ply - 1]);
  const first = steps[0];
  const ok = first && first.color === game.humanColor && steps.every((m, i) =>
    m && norm(m.san) === toks[i].san && m.color === toks[i].color &&
    (!/[+#]$/.test(toks[i].raw) || toks[i].raw.endsWith(m.san)));
  function check(match, passed, extra = []) {
    const c = receipt(match, ok && passed);
    if (c.ok) c.witnesses = [...steps.map(m => witness(game, m)), ...extra];
    return c;
  }
  if (file) {
    const here = replay.current.at(-1);
    const valid = ok && here?.color === current?.humanColor && gaveUpCastling(here) && gaveUpCastling(first) &&
      /^my$/i.test(file[1]) && rookFile(here) && (!/^trick$/i.test(file[2]) || rookFile(first));
    return [check(file, valid, here ? [witness(current, here)] : [])];
  }
  if (!ok) return [check(protection, false)];
  const defenders = new Chess(first.after).attackers(first.to, first.color);
  const defended = protection[1] ? defenders.includes(protection[1]) &&
    new Chess(first.after).get(protection[1])?.type === 'p' && !/by my/i.test(protection[0])
    : /danger/i.test(protection[0]) ? offeredAt(first, first.to, type(first.piece)) : !defenders.length;
  const noun = /\bwhere (that|the|your|my) (knight|bishop|rook|queen)\b/i.exec(text);
  const out = [check(protection, defended && !/^my$/i.test(noun[1]) && type(first.piece) === noun[2].toLowerCase())];
  const sequence = /\b(I|you) (?:checked|gave check).*?\b(?:collected|took|captured) it with \d+\.+\S+/i.exec(text);
  if (sequence) {
    const [, checkMove, capture] = steps;
    const { events } = track(moves);
    const start = moves.indexOf(first);
    const end = events.slice(start + 1).find(e => e.from === events[start].from || e.victim === events[start].from);
    out.push(check(sequence, /^I$/i.test(sequence[1]) && moves[start + 1] === checkMove && checkMove?.san.endsWith('+') &&
      capture && capture.color !== first.color && end?.m === capture && end.victim === events[start].from));
  }
  return out;
}

// A named turn limits the board search, even if the same piece was exposed
// elsewhere in the game. A seat describes the human, not necessarily the owner.
const moveDate = new RegExp('\\b(?:on )?move (' + NW + ')\\b', 'gi');
function placementScope(prefix, toks, prior) {
  if (!prior) return null;
  const dates = [], moves = [];
  let valid = true;
  for (const t of toks.filter(t => t.end <= prefix.length).reverse()) {
    const lead = prefix.slice(0, t.start);
    if (!/\bafter\s+$/i.test(lead)) return null;
    prefix = lead.replace(/\bafter\s+$/i, '') + prefix.slice(t.end);
    moves.push(t);
  }
  if ([...prefix.matchAll(REF_RE)].length !== 1) return null;
  const rest = prefix.replace(REF_RE, ' ')
    .replace(moveDate, (_, n) => { dates.push(numOf(n)); return ' '; })
    .replace(/\bas (white|black)\b/gi, (_, color) => {
      if (color[0].toLowerCase() !== prior.humanColor) valid = false;
      return ' ';
    });
  if (!valid || !/^(?:[ ,:—-]|\b(?:back )?in\b)*(?:it was )?$/i.test(rest)) return null;
  return m => {
    const turn = Number(m.before.split(' ')[5]);
    return dates.every(n => n === turn) && moves.every(t => t.num === turn && t.color === m.color &&
      t.san === norm(m.san) && (!/[+#]$/.test(t.raw) || t.raw.endsWith(m.san)));
  };
}

// Advice has no board receipt. Only detach complete imperatives with no
// additional assertion, leaving an unknown continuation inside the check.
const adviceTail = new RegExp('[,;:]\\s*(?:so )?(?:' + [
  /(?:watch|check|mind) (?:that|the|this) (?:diagonal|file|rank|square)(?: before you move)?/,
  /(?:count|check|compare) (?:all )?(?:the|your|my) (?:attackers|defenders|pieces|pawns|captures|checks|threats)/,
  /watch out/,
  /(?:watch|check|consider) (?:what attacks|who covers) (?:a|the|that) square(?: before you (?:land|move) (?:on it|there))?/,
  /before (?:any |a |the )?(?:\w+ ){0,2}(?:push|move|capture), (?:ask|check) what (?:my|the) (?:last )?move threatens/,
].map(r => r.source).join('|') + ')[.!]?$', 'i');

const minorTrips = new RegExp(String.raw`\bone piece out (twice|thrice) while (${NW}) (?:sit|stay) at home\b`, 'i');

function datedComparisons(text, toks, games, facts, replay, link) {
  const out = [], current = facts.current;
  const prior = games.length === 1 && !games[0].disputed ? games[0] : null;
  const whole = { index: 0, 0: text };
  const past = () => prior && replay.game(prior);
  const live = () => replay.current.at(-1);
  const add = (m, old, ok, kind, detail) => {
    const c = receipt(m, old && ok, kind);
    if (c.ok) c.witnesses = [witness(prior, old), ...(detail || [])];
    out.push(c);
  };
  const exposure = /\b(your|my) (knight|bishop|rook|queen) (?:(?:(?:(?:sat|was|stood) (?:not )?|wasn't |(?:was )?never )(?:left |still )?(?:hanging|en prise)|never hung) on ([a-h][1-8])|on ([a-h][1-8]) (?:was |wasn't )?(?:never |not )?left (?:hanging|en prise))\b/i.exec(text);
  // A plain location may also appear in a list or a figurative aside.
  // Require the earlier reference first and a concrete second endpoint.
  // “Hung on” can introduce a subsequent capture or escape. Leave those
  // to the history check unless there is a second placement to compare.
  const placement = exposure || /\b(your|my|the) (knight|bishop|rook|queen) (?:hung )?on ([a-h][1-8])\b/i.exec(text);
  const assertion = placement && text.replace(adviceTail, '');
  const tail = placement && assertion.slice(placement.index + placement[0].length);
  const transition = tail && /^[,;: —-]*(?:and |but )?(?:tonight|this time|now)[, ]+/i.exec(tail);
  // Recognize the transition independently of the object grammar. A concrete
  // but unparsed ending must not fall through to a location-only check.
  if (placement && games.length && (exposure || (transition &&
      /\b(?:bishop|knight|rook|queen|pawn|[a-h][1-8])\b/i.test(tail) &&
      [...text.slice(0, placement.index).matchAll(REF_RE)].length))) {
    const sq = placement[3] || placement[4], piece = placement[2].toLowerCase();
    const human = !/^my$/i.test(placement[1]);
    const side = prior && (human ? prior.humanColor : other(prior.humanColor));
    // An introductory aside ends at the colon. Never trim a qualifier or
    // include commentary in the span of a board receipt.
    const prefix = text.slice(0, placement.index);
    const aside = /^[^:;.!?0-9]+:\s+/.exec(prefix);
    const start = aside && !/\b(?:move|game|white|black|after|before|not|never|no|as|turn|earlier|first|last)\b|n't\b/i.test(aside[0])
      ? aside[0].length : 0;
    const inScope = placementScope(prefix.slice(start), toks.map(t => ({
      ...t, start: t.start - start, end: t.end - start,
    })), prior);
    const negative = /\bnot\b|n't\b/i.test(placement[0]);
    // An individual board cannot prove a universal denial.
    const universal = /\b(?:never|still)\b/i.test(placement[0]);
    let capture;
    const matches = m => {
      if (!m || m.color !== side || !inScope(m)) return false;
      if (!negative) {
        capture = offeredAt(m, sq, piece);
        return !!capture;
      }
      const board = new Chess(m.after), victim = board.get(sq);
      return victim?.color === side && type(victim.type) === piece &&
        !offeredAt(m, sq, piece, null, board);
    };
    const score = inScope && !universal ? past() : null;
    let old = score?.find(matches);
    // Older compact scores may retain only individual move windows.
    if (inScope && !universal && !score && prior.rec?.status === 'over' && prior.rec.compact && prior.rec.scorePlies == null) {
      for (const row of prior.moves.values()) {
        if (row.human !== human) continue;
        const m = verifiedMove(prior, row, row.human);
        if (matches(m)) {
          old = m;
          break;
        }
      }
    }
    if (/^[,;: —-]*(?:too|again)?[.!?]*$/i.test(tail)) {
      add(placement, old, true, 'earlier position');
    } else {
      const endpoint = transition && /^(?:(?:it's|it is) )?(?:(?:(your|my|the) )?(?:(white|black) )?(bishop|knight|rook|queen|pawn)(?: (hanging|en prise))?(?: on ([a-h][1-8]))?|(?:on )?([a-h][1-8]))(?: joins the club|, gift-wrapped)?[.!?]*$/i.exec(tail.slice(transition[0].length));
      const here = link === undefined ? live() : link && replay.current[link.ply - 1];
      const [, possessive, color, named, explicitExposure, square, inherited] = endpoint || [];
      const owner = /^(your|my)$/i.test(possessive) ? /^your$/i.test(possessive) : human;
      // Only an explicitly named piece can imply the latest landing.
      const target = square || inherited || (named && here?.to);
      const targetPiece = (named || piece).toLowerCase();
      const take = target && (!negative || explicitExposure) && here && (!link || here.after === link.fenAfter) &&
        (!color || color[0].toLowerCase() === here.color) &&
        here.color === (owner ? current.humanColor : other(current.humanColor)) &&
        offeredAt(here, target, targetPiece);
      add({ index: start, 0: assertion.slice(start) }, old, take, 'earlier position',
        take && [{ ...witness(current, here), square: target, reply: take.san }]);
      if (endpoint && inScope) out.at(-1).pairedPlacement = true;
    }
    // The exposed piece can be stationary on another piece's turn.
    const earlier = out.at(-1).witnesses?.[0];
    if (earlier && capture) Object.assign(earlier, { square: sq, reply: capture.san });
  }
  const again = new RegExp('^([KQRBN]?[a-h][1-8]), the (?:exact )?same (' + OW + ') move (you|I) (?:tried|played)\\b', 'i').exec(text);
  if (again) {
    const here = live(), human = /^you$/i.test(again[3]);
    const old = past()?.find(m => (m.color === prior.humanColor) === human &&
      Number(m.before.split(' ')[5]) === numOf(again[2]));
    add(whole, old, here && (here.color === current.humanColor) === human &&
      here.before.split(' ')[5] === old?.before.split(' ')[5] && norm(here.san) === again[1] &&
      norm(old?.san || '') === again[1] && old.from === here.from, 'repeat', here && [witness(current, here)]);
  }
  const parked = /^([KQRBN][a-h][1-8]) straight into (my|your) ([a-h][1-8]) (pawn|knight|bishop|rook|queen), the (?:exact |same )?square (you|I) parked that (knight|bishop|rook|queen) on\b/i.exec(text);
  if (parked) {
    const here = live(), piece = parked[6].toLowerCase();
    const old = past()?.find(m => m.color === prior.humanColor && m.to === here?.to && type(m.piece) === piece);
    const take = here && offeredAt(here, here.to, piece, parked[3]);
    add(whole, old, take && type(take.piece) === parked[4].toLowerCase() &&
      /^my$/i.test(parked[2]) && /^you$/i.test(parked[5]) && here.color === current.humanColor &&
      norm(here.san) === parked[1], 'repeat', here && [witness(current, here)]);
  }
  const outing = minorTrips.exec(text);
  if (outing && games.length) {
    const named = toks.filter(t => t.num && t.start < outing.index);
    const t = named.length === 1 && named[0];
    const number = t && t.num * 2 - Number(t.color === 'w');
    const priorMoves = past();
    const earlier = priorMoves?.[number - 1];
    const here = live();
    const agrees = (moves, human) => {
      const move = moves.at(-1);
      if (!move || !['n', 'b'].includes(move.piece) || move.color !== human ||
          tripNumber(moves, moves.length) !== (/twice/i.test(outing[1]) ? 2 : 3)) return false;
      const board = new Chess(move.after);
      const rank = human === 'w' ? '1' : '8';
      const home = [...'bcfg'].filter(f => {
        const sq = f + rank, piece = board.get(sq);
        return piece?.color === human && piece.type === ('bg'.includes(f) ? 'n' : 'b') && !moves.some(m => m.from === sq);
      });
      return home.length === numOf(outing[2]);
    };
    add(outing, earlier, earlier && norm(earlier.san) === t.san && earlier.piece === here?.piece &&
      agrees(priorMoves.slice(0, number), prior.humanColor) && agrees(replay.current, current.humanColor),
      'count', here && [witness(current, here)]);
  }
  // The analogy dates the second victim, not the first handover.
  const gift = /\b(\d+)(\.{3}|\.)(\S+) (?:handed|gave) me (?:the|a|your) (knight|bishop|rook|queen)( with check)?, (?:and )?(?:that's|that is) the same (?:shape|pattern) as (?:the|your) (knight|bishop|rook|queen) on ([a-h][1-8]) last game\b/i.exec(text);
  if (gift) {
    const ply = 2 * Number(gift[1]) - Number(gift[2] === '.');
    const m = replay.current[ply - 1], take = replay.current[ply];
    const old = past()?.find(x => x.color !== prior.humanColor && x.to === gift[7] && type(x.captured) === gift[6]);
    add(gift, old, m && m.color === current.humanColor && norm(m.san) === gift[3] &&
      take?.to === m.to && type(take.captured) === gift[4] && gift[4] === gift[6] &&
      (!gift[5] || /[+#]$/.test(take.san)), 'earlier position', take && [witness(current, m), witness(current, take)]);
  }
  const trips = /\b(knight|bishop|queen|rook) (?:hopping|moving|jumping) (twice|thrice) while (.+?) (?:sit|stay) at home\b/i.exec(text);
  if (trips && toks.length && games.length) {
    const t = toks[0], index = t.num * 2 - (t.color === 'w' ? 2 : 1);
    const homes = trips[3].toLowerCase().split(/,? and |, /);
    function agrees(moves, g) {
      const m = moves?.[index];
      if (!m || m.color !== g.humanColor || m.color !== t.color || t.san !== norm(m.san) ||
          type(m.piece) !== trips[1].toLowerCase() || tripNumber(moves, index + 1) !== (/twice/i.test(trips[2]) ? 2 : 3)) return false;
      const board = new Chess(m.after);
      return homes.every(sq => /^[a-h][18]$/.test(sq) && board.get(sq)?.color === m.color &&
        !moves.slice(0, index + 1).some(x => x.from === sq || x.to === sq));
    }
    add(trips, past()?.[index], agrees(past(), prior) && agrees(replay.current, current) &&
      !/\bI played\b/i.test(text), 'count', replay.current[index] && [witness(current, replay.current[index])]);
  }
  return out;
}

function patternChecks(text, facts, replay, games) {
  const out = [];
  const moves = g => g === facts.current ? replay.current : replay.game(g);
  const occurrence = new RegExp(`\\b(${OW}) game with (\\d+)\\.(\\.\\.)?([KQRBN]?[a-h][1-8])\\b`, 'i').exec(text);
  if (occurrence) {
    const group = [...facts.games, facts.current];
    const n = numOf(occurrence[1]);
    const ply = 2 * Number(occurrence[2]) - Number(!occurrence[3]);
    const hits = [];
    const known = completeHistory(facts) && group.every(g => {
      const score = moves(g);
      if (!score?.length) return false;
      const m = score[ply - 1];
      if (m && m.color === g.humanColor && norm(m.san) === occurrence[4]) hits.push(witness(g, m));
      return true;
    });
    const c = receipt(occurrence, known && n <= COUNT_CAP && hits.length === n &&
      hits.at(-1)?.game === facts.current.num, 'count');
    if (c.ok) c.witnesses = hits;
    out.push(c);
  }
  const shared = /\b(\d+)\.(\.\.)?([KQRBN]?[a-h][1-8]) (?:in|from) game \w+ and game \w+\b/i.exec(text);
  if (shared) {
    const ply = 2 * Number(shared[1]) - Number(!shared[2]);
    const ok = games.length === 2 && games[0] !== games[1] && games.every(g => {
      const m = moves(g)?.[ply - 1];
      return m && m.color === g.humanColor && norm(m.san) === shared[3];
    });
    out.push(receipt(shared, ok));
  }
  const development = /\bdevelopment (?:issues|problems) have (?:appeared|shown up) in (every|no) one of our earlier games\b/i.exec(text);
  if (development) {
    const hits = [];
    const known = completeHistory(facts) && facts.games.length && facts.games.every(g => {
      const score = moves(g);
      return score?.length && g.rec.humanMoves?.every(h => {
        const turn = score[h.ply - 1];
        if (!turn || turn.color !== g.humanColor || !Array.isArray(h.tags) || h.tagsUnknown) return false;
        if (h.tags.some(t => t.tag === 'development_issue') && h.ply <= 20 &&
            !hits.some(w => w.game === g.num)) {
          const home = g.humanColor === 'w' ? '1' : '8';
          if (['b','c','f','g'].some(file => !score.slice(0, h.ply).some(m => m.from === file + home || m.to === file + home))) {
            hits.push(witness(g, turn));
          }
        }
        return true;
      });
    });
    const c = receipt(development, known && hits.length === (/no/i.test(development[1]) ? 0 : facts.games.length), 'count');
    if (c.ok) c.witnesses = hits;
    out.push(c);
  }
  const losses = /\bcost (you|me) the (knight|bishop|queen|rook) on ([a-h][1-8]) and the (knight|bishop|queen|rook) on ([a-h][1-8])\b/i.exec(text);
  if (losses && games.length) {
    const g = games.length === 1 && games[0];
    const score = g && moves(g);
    const events = score && track(score).events;
    const victims = [2, 4].map(i => events && events.find(e => e.victim && e.sq === losses[i + 1] &&
      type(e.m.captured) === losses[i] && (e.m.color !== g.humanColor) === /^you$/i.test(losses[1])));
    const c = receipt(losses, victims.every(Boolean) && victims[0].victim !== victims[1].victim);
    if (c.ok) c.witnesses = victims.map(e => witness(g, e.m));
    out.push(c);
  }
  return out;
}

// A result and the way it was obtained are different predicates. Resolve
// the subset against the same completed games as the enclosing score.
const subsetAmount = String.raw`(?:(?<negative>not|no) )?(?:(?<comparison>at least|at most|more than|less than|fewer than|over|under|exactly|only|just|merely|all) )?(?<amount>both|neither|none|all|${NW})`;
const subsetSubject = String.raw`\b${subsetAmount}(?: of (?:those(?: games?| wins?)?|them)| games?| wins?)? `;
const subsetPredicate = /(?:(?<actor>I|you) (?<verb>finished|ended|won|lost) (?:with|by) |(?:(?:was|were) (?:won )?|ended )?(?:in |by |with |a )?)(?<method>(?:check)?mates?|resignations?)(?!-)(?: for (?<winner>you|me))?\b/;
// Also detect an unsupported result continuation. It must not inherit
// the receipt for a preceding, independently verifiable predicate.
const otherResult = /\b(?:(?:I|you) won )?the other(?: one)? (?:(?:was|ended) )?(?:also )?(?:a |by |in )?(?:checkmate|mate|resignation)\b|\bso was the other(?: one)?\b/;
const resultSubset = new RegExp(otherResult.source + '|' + subsetSubject + '(?:' + subsetPredicate.source +
  String.raw`|(?:was|were|came|finished|ended|won|lost|you|I|went|resulted) [^,;.!?—–]*?\b(?:wins?|victor(?:y|ies)|loss(?:es)?|won|lost|resigned|resignations?|(?:check)?mates?|draws?|stalemates?)\b)`, 'i');

function subsetCount(match, claim, complete, facts) {
  const { negative, comparison, amount, actor, verb, winner, method } = match.groups;
  if (!method) return receipt(match, false, 'count');
  const owners = [];
  if (actor) owners.push(/^you$/i.test(actor) !== /^lost$/i.test(verb));
  if (winner) owners.push(/^you$/i.test(winner));
  const games = claim.games.filter(r => methodOf(r) === (/mate/i.test(method) ? 'mate' : 'resignation'));
  const total = claim.games.length, actual = games.length;
  const pair = /^(?:both|neither)$/i.test(amount);
  const n = /^all$/i.test(amount) ? total : /^both$/i.test(amount) ? 2 :
    /^(?:neither|none)$/i.test(amount) ? 0 : numOf(amount);
  const op = comparison?.toLowerCase();
  const holds = op === 'at least' ? actual >= n : op === 'at most' ? actual <= n :
    op === 'more than' || op === 'over' ? actual > n :
    op === 'less than' || op === 'under' || op === 'fewer than' ? actual < n :
    negative && !op && n === 1 ? actual > 0 : actual === n;
  const denominator = (!pair || total === 2) && (op !== 'all' || total === n);
  const c = receipt(match, complete && claim.ok && denominator && total > 0 &&
    owners.every(x => x === claim.winner) && n <= COUNT_CAP && (negative ? !holds : holds), 'count');
  if (c.ok) c.witnesses = games.map(r => ({ game: facts.current.num - r.ago, mate: r.mate, humanWon: r.human }));
  return c;
}

// Keep the selected games through consecutive clauses. Only a new score
// changes the antecedent. Never fall back to the entire result ledger.
function* resultClauses(text, claims, facts) {
  // A dated window has its own independent result check. Do not
  // reinterpret its cardinal as a subset of the preceding score.
  const windows = [...occurrences(text, mates)];
  let end = 0, claim, single, index = 0;
  for (const match of occurrences(text, resultSubset)) {
    if (windows.some(w => w.index < match.index && w.index + w[0].length >= match.index + match[0].length)) continue;
    while (index < claims.length && claims[index].match.index < match.index) {
      claim = claims[index++];
      single = undefined;
      end = claim.match.index + claim.match[0].length;
    }
    if (!claim && !/\bof (?:them|those)\b/i.test(match[0])) continue;
    if (match.index < end) continue; // direct method already in the score
    const gap = text.slice(end, match.index);
    const tail = text.slice(match.index + match[0].length);
    const complete = /^\s*(?:[,;:—–]\s*)?(?:(?:and|but|yet|though|although) )?$/i.test(gap) &&
      /^(?:\s*[.!?,;:—–]|$| (?:and|but|yet) )/i.test(tail);
    let check;
    if (claim && !match.groups.amount) {
      // "The other" is determinate only after identifying one game
      // of a pair. A repeated method must hold on the remaining date.
      const remaining = single && claim.games.length === 2 && claim.games.find(r => r !== single);
      const method = /^so /i.test(match[0]) ? single && methodOf(single) : /mate$/i.test(match[0]) ? 'mate' : 'resignation';
      const actor = /^(I|you) won /i.exec(match[0]);
      check = receipt(match, complete && remaining && methodOf(remaining) === method &&
        (!actor || /^you$/i.test(actor[1]) === claim.winner), 'count');
      if (check.ok) check.witnesses = [{ game: facts.current.num - remaining.ago, mate: remaining.mate, humanWon: remaining.human }];
    } else {
      check = claim ? subsetCount(match, claim, complete, facts) : receipt(match, false, 'count');
    }
    single = check.ok && check.witnesses.length === 1 && numOf(match.groups.amount) === 1 &&
      !match.groups.negative && (!match.groups.comparison || /^(?:only|just|exactly)$/i.test(match.groups.comparison)) &&
      claim.games.find(r => facts.current.num - r.ago === check.witnesses[0].game);
    yield { check, cut: end };
    end = match.index + match[0].length;
  }
}

const ordered = /\b(you|I) played (\d+)(\.{3}|\.)([KQRBNa-h][a-h1-8x=QRBN+#]*),? (before|after) (you played|I played|my|your) (\d+)(\.{3}|\.)([KQRBNa-h][a-h1-8x=QRBN+#]*)/i;
const runningMove = new RegExp(String.raw`\b(?:(?:your|that|the) )(knight|bishop|rook|queen) (?:moves|jumps|goes|lands) (?:to|on) ([a-h][1-8]) for the (${OW}) game (?:running|in a row|straight)\b`, 'i');
const repeatedTurn = new RegExp(String.raw`\b(?:exact )?same (${OW}) move as last game\b`, 'i');
const swapped = /\b(you|I) (?:played|pushed|shoved) ([a-h][1-8]) as (White|Black) last game,? now ([a-h][1-8]) as (White|Black)\b/i;
const exposed = /\b(your|my) (knight|bishop|rook|queen) (?:walked|moved|went|jumped|returned)(?: back)? (?:to|on) ([a-h][1-8]), (?:right )?where (my|your) ([a-h][1-8]) pawn (?:is waiting to (?:eat|take) it|can (?:take|capture) it), (?:the )?same way (your|my) (knight|bishop|rook|queen) (?:strolled|moved|went|walked) (?:to|on|onto) ([a-h][1-8]) last game\b/i;

// Scope a series to the player's seat only when all of the cited dates
// match in that order. Never infer that a move was made in skipped games.
const walks = new RegExp(String.raw`\b(${NW}) games(?: as (White|Black))?, (${NW}) king walks: ((?:\d+\.{1,3}K[a-h][1-8][+#]?, (?:then )?)+)and now (K[a-h][1-8])\b`, 'i');
const seatPhrase = String.raw`(?:as|with|playing(?: as| with)?) (?:the )?`;
const recurring = /\b(\d+)(\.{3}|\.)([a-h][1-8]) (?:shows up|appears) every game(?:,? (?:(?:but )?only )?(?:that |where |when |whenever |every time |in which )?(?:([a-z]+) (?:have )?play(?:ed|s)? )?(?:(?:as|with) )?(?:the )?(White|Black)(?: pieces)?)?\b/i;
const rights = new RegExp(String.raw`\b(?:(?:always |when |while |in games )?${seatPhrase}(?<before>White|Black)(?: (?:pieces|player))?,? )?(?:(?<owner>you|I)(?:['’]ve| have)? (?:now |also |already |just )?)?given up castling(?: ${seatPhrase}(?<middle>White|Black)(?: pieces)?)? (?:for the (?<ordinal>${OW}) time in|in each of the last) (?<size>${NW}) games(?:,? (?:all |always |each time |every time )?${seatPhrase}(?<after>White|Black)(?: (?:pieces|player))?)?\b`, 'i');
const landing = /\b(knight|bishop|rook|queen)s landing where a pawn can take them (have cost you|have shown up|have been a risk) in every game\b/i;
const analogy = /\b(\d+)(\.{3}|\.)(K[a-h][1-8]) fork (is a carbon copy of|echoes) (\d+)(\.{3}|\.)(K[a-h][1-8]) in game (\w+)/i;
const rescue = /\b(?:to|in order to) rescue (?:the|your) (knight|bishop|rook|queen)\b/i;

// A turn identifies the mover. A board half also constrains the
// destination, which can differ from the mover's own half.
const location = /(?:always )?on (my|your) (turns?|side(?: of the board)?|half of the board)/;
const inclusion = 'including game (' + NW + ')';
const leadInclusion = new RegExp('\\b' + inclusion + ', $', 'i');
const tailEmphasis = new RegExp('^, (?:without exception|' + inclusion + ')', 'i');
const leadLocation = new RegExp('\\b' + location.source + ',? $', 'i');
const tailLocation = new RegExp('^,? ' + location.source + '\\b', 'i');
const observer = /^(?:I (?:notice|think|(?:can )?see)(?: that)?|as you can see,|you know,) $/i;

function seriesScope(text, match, actor) {
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  const lead = leadLocation.exec(before);
  const tail = tailLocation.exec(after);
  const included = leadInclusion.exec(before);
  const trailing = tailEmphasis.exec(after);
  const start = lead?.index ?? included?.index ?? match.index;
  const end = match.index + match[0].length + ((tail || trailing)?.[0].length || 0);
  const prefix = text.slice(0, start).split(/[.!?;]/).at(-1).trimStart();
  const suffix = text.slice(end).replace(seriesAdvice, '');
  if (prefix && !observer.test(prefix) && !/^(?:remember,|didn['’]t (?:see|expect) (?:it|that)(?: coming)?, but) $/i.test(prefix)) return;
  // A separately dated square comparison gets its own move and
  // square checks. It does not extend the rolling window.
  const square = /^, (?:the )?same square as \d+\.{1,3}K[a-h][1-8][+#]? last game(?:, and (?:this|that|the) (?:king|square)\b[^.!?;]*)?[.!?]?$/i;
  if (!/^(?: now)?(?:, huh)?[.!?]?$/i.test(suffix) && !square.test(suffix)) return;
  const place = lead || tail;
  const owner = place && (/^your$/i.test(place[1]) ? 'you' : 'I');
  if (lead && tail || owner && actor && owner.toLowerCase() !== actor.toLowerCase()) return;
  if (included && trailing) return;
  return { index: start, 0: text.slice(start, end), actor: actor || owner, half: place && !/^turn/i.test(place[2]),
    included: numOf(included?.[1] || trailing?.[1]) };
}

function seriesEvidence(text, facts, replay) {
  const walk = walks.exec(text), repeat = recurring.exec(text), lost = rights.exec(text), risk = landing.exec(text);
  const match = walk || repeat || lost || risk;
  if (!match) return;
  const lead = text.slice(0, match.index).split(/[,;:]/).at(-1);
  if (/\b(?:not|never)\b|n't\b/i.test(lead) || /\b(?:earlier|prior|previous) games only\b/i.test(text)) {
    return receipt(match, false, 'count');
  }
  const all = [facts.current, ...facts.games];
  const play = g => g === facts.current ? replay.current : replay.game(g);
  // An unparsed second subject (including a contradictory older rewrite)
  // cannot be covered by the first owner's receipt.
  const scope = lost || repeat ? seriesScope(text, match, lost?.groups.owner || repeat?.[4]) : match;
  if (!scope) return receipt(match, false, 'count');
  const actor = scope.actor || (lost ? undefined : 'you');
  const seat = walk?.[2] || repeat?.[5];
  const side = g => /^you$/i.test(actor) ? g.humanColor : other(g.humanColor);
  const selected = seat ? all.filter(g => side(g) === seat[0].toLowerCase()) : all;
  const group = lost ? all.slice(0, numOf(lost.groups.size)) : selected;
  // Only a rolling window can be settled with older scores missing.
  const rolling = lost && !lost.groups.ordinal;
  const valid = rolling ? !facts.current.ambiguousPrior && group.slice(1).every((g, i) =>
    g.num === facts.current.num - i - 1 && g.rec.status === 'over' &&
    g.rec.humanColor === g.humanColor && (!g.rec.aiColor || g.rec.aiColor === other(g.humanColor))) : completeHistory(facts);
  const labels = walk && [walk[5], ...walk[4].match(/\d+\.{1,3}K[a-h][1-8][+#]?/g).reverse()];
  const witnesses = [];
  const ok = valid && /^(?:you|I)$/i.test(actor) && group.length > 0 &&
    (scope.included == null || group.some(g => g.num === scope.included)) &&
    (repeat || group[0] === facts.current) &&
    (!walk || group.length === numOf(walk[1]) && group.length === numOf(walk[3]) && group.length === labels.length) &&
    (!lost || group.length === numOf(lost.groups.size) && (!lost.groups.ordinal || group.length === all.length && numOf(lost.groups.ordinal) === group.length)) &&
    group.every((g, i) => {
      const moves = play(g);
      if (!moves?.length) return false;
      if (g.disputed || !['w', 'b'].includes(g.humanColor)) return false;
      if (lost && [lost.groups.before, lost.groups.middle, lost.groups.after]
        .some(color => color && side(g) !== color[0].toLowerCase())) return false;
      const own = m => m.color === side(g);
      let move;
      if (risk) {
        for (const [j, m] of moves.entries()) {
          if (!own(m) || type(m.piece) !== risk[1].toLowerCase()) continue;
          const capture = new Chess(m.after).moves({ verbose: true }).find(t => t.piece === 'p' && t.to === m.to && t.captured);
          if (!capture) continue;
          const next = moves[j + 1];
          if (/cost/i.test(risk[2]) && !(next?.piece === 'p' && next.to === m.to && next.captured === m.piece)) continue;
          witnesses.push({ ...witness(g, m), pawn: capture.from, taken: next?.to === m.to && next?.piece === 'p' });
          return true;
        }
        return false;
      }
      if (repeat) {
        move = moves[2 * Number(repeat[1]) - (repeat[2] === '.' ? 2 : 1)];
        if (move?.san !== repeat[3] || !own(move)) return false;
      } else {
        move = moves.find(m => own(m) && gaveUpCastling(m));
        if (!move) return false;
        const label = move.before.split(' ')[5] + (move.color === 'w' ? '.' : '...') + move.san;
        if (walk && (i ? label : move.san) !== labels[i]) return false;
      }
      if (scope.half && (Number(move.to[1]) <= 4) !== (move.color === 'w')) return false;
      if (g === facts.current && /\b(?:now|just)\b/i.test(text.replace(seriesAdvice, '')) && move !== moves.at(-1)) return false;
      witnesses.push(witness(g, move));
      return true;
    });
  return { ...receipt(scope, ok, 'count'), ...(ok && { witnesses }) };
}

function forkEvidence(match, facts, replay) {
  const game = facts.games.find(g => g.num === numOf(match[8]) && !g.disputed);
  function fork(g, moves, i) {
    const ply = 2 * Number(match[i]) - Number(match[i + 1] === '.');
    const m = moves?.[ply - 1], next = moves?.[ply];
    if (!next || m.san !== match[i + 2] || m.color !== g.humanColor || next.piece !== 'n') return;
    const board = new Chess(next.after);
    const targets = ['k', 'q'].map(type => board.findPiece({ color: m.color, type }).find(sq =>
      board.attackers(sq, next.color).includes(next.to)));
    if (targets.every(Boolean)) return { ...witness(g, next), targets };
  }
  const a = game && fork(game, replay.game(game), 5), b = fork(facts.current, replay.current, 1);
  const ok = a && b && (/echoes/i.test(match[4]) || (a.to === b.to && a.targets.join() === b.targets.join()));
  return { ...receipt(match, ok), ...(ok && { witnesses: [a, b] }) };
}

function narrowHistory(text, facts, replay) {
  // End-of-game contexts load prior scores lazily. A result about
  // this game alone must not read any earlier records.
  if (!(walks.test(text) || recurring.test(text) || landing.test(text) || rights.test(text) ||
      analogy.test(text) || rescue.test(text) || /\b(?:across our games|every game|games ago)\b/i.test(text))) return text;
  if (!facts?.games) return text;
  if (/, and (?:spotting|recognizing) threats [^.;]*?\bevery game\b/i.test(text)) {
    return text.split(/, and (?:spotting|recognizing) threats /i)[0] + '.';
  }
  const rate = /^Across our games you(?:'ve|’ve| have) parried threats more often than you(?:'ve|’ve| have) missed them\b/i;
  if (rate.test(text)) return "You've parried threats across our games.";
  // Separate a concrete capture from advice about what to do in future.
  const lesson = /^Same lesson (I (?:took|captured) (?:the|your) \w+ on [a-h][1-8]) for (\w+ games ago): (after you [^:]+)$/i.exec(text);
  if (lesson) return lesson[1] + ' ' + lesson[2] + '; ' + lesson[3];
  if (rescue.test(text) && text.match(REF_RE) && /\b(?:your|my) king\b/i.test(text)) {
    return text.replace(rescue, '').replace(/ ,/, ',');
  }
  const fork = analogy.exec(text);
  if (fork && !forkEvidence(fork, facts, replay).ok) return text.replace(fork[4], 'echoes');
  // Older saved text could prepend a seat to an existing relative
  // clause. Collapse only a verbatim repeat, then prove the remainder.
  if (recurring.test(text)) {
    text = text.replace(/(\bevery game) (you|I) play as (White|Black)(,? (?:(?:but )?only )?(?:whenever|when|every time) \2 play (?:as )?\3)\b/i, '$1$4');
    text = text.replace(/(\bevery game )((?:you|I) play as (?:White|Black)) ((?:that|where|when|in which) \2)\b/i, '$1$3');
  }
  if (recurring.test(text) || rights.test(text)) {
    // An embedded assertion is not an imperative or evidence for
    // the series. Recheck the independent prefix on its own.
    text = text.replace(/, (?:and )?remember that .+$/i, '.');
  }
  const scope = seriesEvidence(text, facts, replay);
  if (!scope || scope.ok) return text;
  const color = facts.current.humanColor === 'w' ? 'White' : 'Black';
  let candidate = text;
  if (walks.test(text)) candidate = text.replace(/ games, /i, ' games as ' + color + ', ');
  const repeat = recurring.exec(text);
  if (repeat && !repeat[5]) {
    const qualifier = seriesScope(text, repeat);
    if (qualifier) {
      const subject = qualifier.actor || 'you';
      const seat = subject === 'you' ? color : color === 'Black' ? 'White' : 'Black';
      candidate = text.replace(repeat[0], repeat[0] + ' ' + subject + ' play as ' + seat);
    }
  }
  if (landing.test(text)) candidate = text.replace(/have cost you/i, 'have been a risk');
  const window = rights.exec(text);
  if (window?.groups.ordinal && numOf(window.groups.ordinal) === numOf(window.groups.size)) {
    candidate = text.replace(window[0], window[0].replace(/for the \w+ time in/i, 'in each of the last'));
  }
  if (seriesEvidence(candidate, facts, replay)?.ok) return candidate;
  const advice = (repeat || window) && seriesAdvice.exec(text);
  return advice ? advice[1].replace(/^./, c => c.toUpperCase()) : text;
}

// A position frequency is a count of games, not of pieces or plies.
const homeRate = new RegExp(String.raw`\ball (${NW}) of our games (you|I)(?:'ve| have) (?:hit|reached) move (${NW}) with (your|my) king (?:still )?(?:sitting )?in the (?:middle|center)(?: of the board)?, and (your|my) bishops (?:still )?at home (more|less) often than not\b`, 'i');
function homeFrequency(match, facts, replay) {
  const witnesses = [];
  const n = numOf(match[1]), turn = numOf(match[3]), human = /^you/i.test(match[2]);
  const known = n <= COUNT_CAP && completeHistory(facts) && facts.games.length === n &&
    [match[4], match[5]].every(owner => /^your/i.test(owner) === human) && facts.games.every(g => {
      const moves = replay.game(g);
      const side = human ? g.humanColor : other(g.humanColor);
      const ply = 2 * turn - Number(side === 'w');
      const m = moves?.[ply - 1];
      if (!m || m.color !== side) return false;
      const board = new Chess(m.after);
      const [king] = board.findPiece({ type: 'k', color: side });
      if (!/^[de]/.test(king)) return false;
      const home = ['c', 'f'].every(file => {
        const square = file + (side === 'w' ? '1' : '8');
        const piece = board.get(square);
        return piece?.type === 'b' && piece.color === side && !moves.slice(0, ply).some(x => x.from === square);
      });
      witnesses.push({ ...witness(g, m), king, home });
      return true;
    });
  const both = witnesses.filter(w => w.home).length;
  const ok = known && (/more/i.test(match[6]) ? 2 * both > n : 2 * both < n);
  return { ...receipt(match, ok, 'count'), ...(ok && { witnesses }) };
}

function scopedComparisons(text, games, facts, replay) {
  const out = [], current = facts.current;
  const home = homeRate.exec(text);
  if (home) out.push(homeFrequency(home, facts, replay));
  const series = seriesEvidence(text, facts, replay);
  if (series) out.push(series);
  const fork = analogy.exec(text);
  if (fork) out.push(forkEvidence(fork, facts, replay));
  const intent = rescue.exec(text);
  if (intent && games.length) out.push(receipt(intent, false));
  const prior = games.length === 1 ? games[0] : undefined;
  const side = (g, who) => /^you/i.test(who) ? g.humanColor : other(g.humanColor);
  function pair(match, a, b, ok, second = current) {
    const denied = /\b(?:not|never)\b|n't\b/i.test(text.slice(0, match.index).split(/[,;:]/).at(-1));
    const c = receipt(match, !denied && ok && a && b && prior && !prior.disputed);
    if (c.ok) c.witnesses = [witness(prior, a), witness(second, b)];
    out.push(c);
  }
  const order = ordered.exec(text);
  if (order && games.length) {
    const moves = prior && replay.game(prior);
    const at = i => {
      const m = moves?.[2 * Number(order[i + 1]) - (order[i + 2] === '.' ? 2 : 1)];
      return m && m.san === order[i + 3] && m.color === side(prior, order[i]) && m;
    };
    const a = at(1), b = at(6);
    pair(order, a, b, a && b && (/before/i.test(order[5]) ? moves.indexOf(a) < moves.indexOf(b) : moves.indexOf(a) > moves.indexOf(b)), prior);
  }
  const march = /\b(your|my) king (?:marches|moves|walks) to ([a-h][1-8])[^.;]*?\b(?:like|as) (\d+)(\.{3}|\.)(K[a-h][1-8])\b/i.exec(text);
  if (march && games.length) {
    const here = replay.current.at(-1);
    const then = prior && replay.game(prior)?.[2 * Number(march[3]) - (march[4] === '.' ? 2 : 1)];
    pair(march, then, here, then && then.san === march[5] && then.color === side(prior, march[1]) &&
      here?.piece === 'k' && here.to === march[2] && here.color === side(current, march[1]));
  }
  const streak = runningMove.exec(text);
  if (streak) {
    const n = numOf(streak[3]), witnesses = [];
    const qualifies = (m, g) => m.color === g.humanColor && type(m.piece) === streak[1].toLowerCase() && m.to === streak[2];
    let known = completeHistory(facts);
    for (const g of [current, ...facts.games]) {
      const turns = g === current ? replay.current.slice(-1) : replay.game(g);
      if (!turns?.length) { known = false; break; }
      const m = turns.find(m => qualifies(m, g));
      if (!m) break;
      witnesses.push(witness(g, m));
    }
    const c = receipt(streak, known && n <= COUNT_CAP && n === witnesses.length, 'count');
    if (c.ok) c.witnesses = witnesses;
    out.push(c);
  }
  const repeat = repeatedTurn.exec(text);
  const swap = swapped.exec(text);
  const offer = exposed.exec(text);
  if (!repeat && !swap && !offer) return out;
  const moves = prior && replay.game(prior);
  const here = replay.current.at(-1);
  if (repeat) {
    const ply = 2 * numOf(repeat[1]) - Number(current.humanColor === 'w');
    const earlier = moves?.[ply - 1];
    const targets = /\b([KQRBN][a-h][1-8]) (?:poking at|attacking) ([a-h][1-8]) and ([a-h][1-8]), (both|neither) defended\b/i.exec(text);
    if (targets) {
      const board = here && new Chess(here.after);
      out.push(receipt(targets, here && here.san === targets[1] && targets.slice(2, 4).every(sq =>
        board.attackers(sq, here.color).includes(here.to) &&
        board.isAttacked(sq, other(here.color)) === /^both$/i.test(targets[4])), 'position'));
    }
    const home = /\b(your|my) ([a-h][1-8]) knight and both bishops still (?:asleep|at home)\b/i.exec(text);
    if (home) {
      const color = side(current, home[1]), rank = color === 'w' ? '1' : '8';
      const board = here && new Chess(here.after);
      out.push(receipt(home, board && [home[2], 'c' + rank, 'f' + rank].every((sq, i) =>
        board.get(sq)?.type === (i ? 'b' : 'n') && board.get(sq).color === color &&
        !replay.current.some(m => m.from === sq)), 'position'));
    }
    pair(repeat, earlier, here, replay.current.length === ply && here?.color === current.humanColor &&
      earlier && earlier.color === prior.humanColor && earlier.lan === here.lan && earlier.san === here.san);
  }
  if (swap) {
    const then = moves?.find(m => m.san === swap[2] && m.color === side(prior, swap[1]));
    pair(swap, then, here, then && then.color === swap[3][0].toLowerCase() && here?.san === swap[4] &&
      here.color === side(current, swap[1]) && here.color !== then.color && here.color === swap[5][0].toLowerCase() &&
      then.from[0] === here.from[0] && then.piece === 'p' && here.piece === 'p');
  }
  if (offer) {
    // A legal capture on arrival proves exposure, not a later loss.
    const takes = m => new Chess(m.after).moves({ verbose: true }).filter(t => t.to === m.to && t.captured);
    const then = moves?.find(m => m.color === side(prior, offer[6]) && type(m.piece) === offer[7].toLowerCase() &&
      m.to === offer[8] && takes(m).length);
    const { events } = track(replay.current);
    const returned = !/\b(?:back|returned)\b/i.test(offer[0]) || events.slice(0, -1).some(e =>
      e.from === events.at(-1).from && e.m.to === here.to);
    pair(offer, then, here, returned && here && here.color === side(current, offer[1]) && type(here.piece) === offer[2].toLowerCase() &&
      here.to === offer[3] && takes(here).some(t => t.from === offer[5] && t.piece === 'p' && t.color === side(current, offer[4])));
  }
  return out;
}

export function comparisonChecks(text, previous, toks, games, facts, history, liveTurn, replay = evidence(facts, history), link) {
  const out = [...scopedComparisons(text, games, facts, replay), ...patternChecks(text, facts, replay, games), ...sequenceChecks(text, toks, games, replay, facts.current), ...datedComparisons(text, toks, games, facts, replay, link), ...openingChecks(text, facts, replay, link, previous), ...collectionChecks(text, facts, replay, games), ...motifChecks(text, previous, toks, games, facts, replay), ...pawnIdentity(text, games, history, facts.current), ...comparison(text, previous, toks, games, liveTurn, replay, facts.current)];
  const ordinal = new RegExp('\\b(your|my) (' + OW + ') game (?:opening with|playing) it(?: on move (' + NW + '))?', 'i').exec(text);
  const trip = new RegExp("([KQRBN][a-h][1-8]), (?:the )?(knight|bishop|rook|queen)'s (" + OW + ") trip", 'i').exec(text);
  const copied = /\bstraight out of games?\b.*/i.exec(text);
  if (toks.length && (ordinal || copied)) {
    const tk = toks[0], human = !ordinal || /^your$/i.test(ordinal[1]);
    const has = (moves, color) => moves?.some((m, i) => i + 1 === tk.num * 2 - (tk.color === 'w' ? 1 : 0)
      && (m.color === color) === human && norm(m.san) === tk.san);
    const current = has(replay.current, facts.current?.humanColor);
    if (ordinal) {
      const n = numOf(ordinal[2]), prior = facts.games.map(g => has(replay.game(g), g.humanColor));
      out.push(receipt(ordinal, completeHistory(facts) && current && prior.every(x => x != null) && n <= COUNT_CAP && n === 1 + prior.filter(Boolean).length
        && (!ordinal[3] || numOf(ordinal[3]) === tk.num), 'count'));
    } else out.push(receipt(copied, current && games.length && games.every(g => has(replay.game(g), g.humanColor))));
  }
  if (trip && games.length) {
    const matches = (moves, color) => {
      if (!moves) return false;
      return moves.some((m, i) => m.color === color && norm(m.san) === trip[1] && type(m.piece) === trip[2]
        && tripNumber(moves, i + 1) === numOf(trip[3]));
    };
    out.push(receipt(trip, matches(replay.current, facts.current?.humanColor) && games.every(g => matches(replay.game(g), g.humanColor))));
  }
  return out;
}

const deadline = new RegExp('\\b(?:by |at |on |reached )move (' + NW + ')', 'i');
const total = new RegExp('\\ball (?:of )?(?:our )?(' + NW + ') (?:of our )?(previous |earlier |prior )?games\\b', 'i');
// Split coordinated claims at a new subject, keeping a leading date
// ("By move ten, ...") and its predicate together. Resolve each local
// game name before falling back to a shared one.
export function positionChecks(text, games, facts, history, resolve) {
  if (!deadline.test(text)) return [];
  const boundary = /;\s*|(?:,\s*|\s+)(?:and|but|while|whereas)\s+(?=(?:I|you|last game|game \w+|my|your|(?:not )?(?:by|at|on) move|(?:had )?castled)\b)/gi;
  const out = [];
  let start = 0, shared;
  for (const cut of [...text.matchAll(boundary), { index: text.length, 0: '' }]) {
    const body = text.slice(start, cut.index);
    const when = deadline.exec(body);
    // Keep a shared trailing deadline with both the home pieces and king.
    if (!when && /^(my|your) king\b/i.test(text.slice(cut.index + cut[0].length))) continue;
    const group = resolve(facts, body, text) || shared?.group || games;
    // Supply only what an elliptical clause left implicit. Its receipt
    // still belongs to the actual words in that clause.
    const short = shared && /^(?:(I|you) (did not|didn't|did too)|((?:not )?(?:by|at|on) move \w+))(?=[,.!?;]|$)/i.exec(body);
    if (short) {
      const actor = short[1] || shared.actor;
      const negative = /\bnot\b|didn't/i.test(short[0]);
      const claim = actor + (negative ? ' had not castled ' : ' castled ') + (when || shared.when)[0];
      const resolved = positionClause(claim, group, facts, history);
      out.push(receipt({ index: start, 0: short[0] }, resolved?.check.ok));
      shared = { group, actor, when: when || shared.when };
    } else if (when) {
      const resolved = positionClause(body, group, facts, history, shared?.actor);
      if (resolved) {
        const { check, castleActor } = resolved;
        out.push({ ...check, span: check.span.map(at => start + at) });
        // The receipt can start with the date. Carry the subject that
        // was actually checked, regardless of where its words appeared.
        if (castleActor) shared = { group, when, actor: castleActor };
      }
    }
    start = cut.index + cut[0].length;
  }
  return out;
}

function positionClause(text, games, facts, history, inherited) {
  const when = deadline.exec(text);
  const predicate = /\b(?:uncastled|(?:(?:had |have |did )?not |hadn't |haven't |didn't |wasn't |isn't |never |without (?:having )?)?castl(?:e|ed|ing))\b/i.exec(text);
  const home = [...text.matchAll(/\b([a-h][1-8]) (knight|bishop)\b/gi)].filter(m => /\bhome\b/i.test(text.slice(m.index)));
  const all = total.exec(text);
  const every = /\bevery game\b/i.test(text);
  if ((!predicate && !home.length) || (!games.length && !all && !every && !/earlier games/i.test(text))) return null;
  const n = numOf(when[1]);
  const negative = predicate && /uncastled|without|n't |not |never/i.test(predicate[0]);
  const actor = /\b(I|you|my|your)(?:'ve|'d)?(?: (?:now|king's|king|was|is|been|had|have|still|already|finally))*\s*$/i
    .exec(text.slice(0, predicate?.index ?? when.index))
    || /\b(I|you)(?:'ve| had)?\s*$/i.exec(text.slice(0, when.index));
  const human = !/^(I|my)$/i.test(actor?.[1] || inherited);
  function matches(moves, color) {
    const side = human ? color : color === 'w' ? 'b' : 'w';
    const ply = 2 * n - (side === 'w' ? 1 : 0);
    if (!moves?.length || !moves[ply - 1]) return false;
    const before = moves.slice(0, ply).filter(m => m.color === side);
    const castle = before.find(m => /^O-O/.test(m.san));
    const onTurn = /^on /i.test(when[0]) && !/had|have|uncastled/i.test(predicate?.[0]);
    if (predicate && (onTurn ? castle === before.at(-1) : !!castle) === negative) return false;
    const board = new Chess(before.at(-1).after);
    return home.every(([, sq, piece]) => board.get(sq)?.color === side && type(board.get(sq).type) === piece.toLowerCase());
  }
  const group = all || every || !games.length ? facts.games : games;
  const prior = group.map(g => {
    // Legacy compaction omitted unrelated replies. A personal castling
    // deadline needs all of that player's turns through the deadline.
    const side = human ? g.humanColor : g.rec.aiColor;
    if (!human) return matches(verifiedGame(g), g.humanColor);
    const byPly = new Map([...g.moves.values()].map(m => [m.ply, m]));
    const turns = [];
    for (let i = 1; i <= n; i++) {
      const ply = i * 2 - Number(side === 'w');
      const m = verifiedMove(g, byPly.get(ply), human);
      if (!m) return false;
      turns[ply - 1] = m;
    }
    return matches(turns, g.humanColor);
  });
  const include = history.length > 0 && (all ? !all[2] : /every game|same story|picture we've seen/i.test(text));
  const ok = group.length && (!(all || every) || completeHistory(facts))
    && (all || games.length || every ? prior.every(Boolean) : prior.some(Boolean))
    && (!include || matches(currentMoves(history, facts.current?.startFen), facts.current?.humanColor))
    && (!all || numOf(all[1]) <= COUNT_CAP && numOf(all[1]) === group.length + Number(include));
  // Only mark the words that supplied the deadline and position. A
  // separate assertion after it still needs independent evidence.
  const parts = [when, predicate, actor, all, ...home].filter(Boolean);
  const index = Math.min(...parts.map(m => m.index));
  const end = Math.max(...parts.map(m => m.index + m[0].length));
  const check = receipt({ index, 0: text.slice(index, end) }, ok, all ? 'count' : 'earlier position');
  return { check, castleActor: predicate ? (human ? 'you' : 'I') : null };
}

const offerCount = new RegExp('\\b(knight|bishop|rook|queen)s? on ([a-h][1-8]) (once|twice|thrice|' + NW + ' times)\\b', 'i');
// A count in this game can describe the same stationary piece twice.
// Restrict cross-game deduplication to a historical offer or repeated habit.
export function repeatedOffer(text) {
  return /\b(?:keep (?:leaving|offering)|across (?:our )?games|in earlier games|in our games)\b/i.test(text)
    && offerCount.test(text);
}

export function exposureChecks(text, facts, games, history) {
  const out = [];
  const all = /\b(?:hung (?:a |your )?(piece|bishop|knight|rook|queen)s?|left (piece|bishop|knight|rook|queen)s? hanging) in every game\b/i.exec(text);
  const offer = (games.length || repeatedOffer(text)) && offerCount.exec(text);
  const echo = /\b(knight|bishop|rook|queen) hung on ([a-h][1-8]).*?the one on ([a-h][1-8])/i.exec(text);
  if (!all && !offer && !echo) return out;
  const h = facts.habits.find(x => x.tag === 'hung_piece');
  const instances = [...(h?.instances || []), ...(h?.liveOne ? [h.liveOne] : [])];
  let live;
  function offered(g, piece, square) {
    return instances.filter(x => x.gameId === g.id && x.squares.some((sq, i) => {
      if (square && sq !== square || piece !== 'piece' && x.pieces[i] !== piece) return false;
      const move = g === facts.current ? (live ??= currentMoves(history, facts.current?.startFen))[x.ply - 1] : verifiedMove(g, x, true);
      if (!move || move.color !== g.humanColor || norm(move.san) !== norm(x.san)) return false;
      const board = new Chess(move.after);
      return board.get(sq)?.color === g.humanColor && type(board.get(sq).type) === x.pieces[i] && board.isAttacked(sq, board.turn());
    }));
  }
  const group = [...facts.games, ...(history.length && facts.current ? [facts.current] : [])];
  if (all) out.push(receipt(all, !/\bI(?:'ve)? (?:hung|left)/i.test(text) && facts.games.length
    && group.every(g => offered(g, all[1] || all[2]).length), 'count'));
  if (echo) out.push(receipt(echo, facts.current && offered(facts.current, echo[1], echo[2]).length
    && games.length && games.every(g => offered(g, echo[1], echo[3]).length)));
  if (offer && /\b(?:leaving|left|offered|hung|hanging|free pieces)\b/i.test(text)) {
    const n = numOf(offer[3].split(' ')[0]);
    const keys = new Set();
    for (const g of games.length ? games : group) for (const x of offered(g, offer[1], offer[2])) {
      keys.add(g.id + ':' + (x.keys?.[x.squares.indexOf(offer[2])] ?? x.ply));
    }
    out.push(receipt(offer, n <= COUNT_CAP && keys.size === n && !/\b(?:I|I've) (?:left|offered|hung)/i.test(text), 'count'));
  }
  return out;
}

// Game totals and winning streaks are different claims. Resolve each
// speaker locally, including in a second count after "and" or "but".
const unit = /wins?|loss(?:es)?|draws?/;
// Exclude objects and compounds that name something other than a game
// result. The explanation following a result is not part of this decision.
const materialNoun = /pieces?|pawns?|knights?|bishops?|rooks?|queens?|material|exchange|tempo|tempi|points?/;
// Resolve the object of a loss before looking for a game reference.
// "In material" names what was lost, while "in our last game" dates it.
const lossNoun = new RegExp(String.raw`loss(?:es)?\b(?! of\b| in (?:[a-z-]+ )?(?:${materialNoun.source}|time|position|mobility|space|development)\b)`, 'i');
const drawNoun = /draws?\b(?![ -](?:offers?|proposals?|requests?|claims?|agreements?|chances?|odds|rules?)\b)/;
const resultNoun = new RegExp(String.raw`(?:${drawNoun.source}|${lossNoun.source}|wins?\b(?![ -](?:rates?|percentages?|chances?|probability)\b))`, 'i');
const namedOutcome = new RegExp(String.raw`\b${resultNoun.source}`, 'i');
// "Out of five" can omit "games". "In five moves" is not a denominator.
const scoreDenominator = new RegExp(String.raw`(?: (?:in|across) (?<games>${NW}) games?| out of (?<outOf>${NW})(?: games?)?)`, 'i');
const score = new RegExp(String.raw`\b(?:(${NW}) games?(?:,? and|,)? )?(no|zero|${NW}) (?:(?:straight|consecutive|more) )?(${resultNoun.source})(?: in a row)?(?: for (me|you))?(?:${scoreDenominator.source}(?: for (?<owner>me|you))?)?\b`, 'i');
const perfect = new RegExp('\\b(' + NW + ') for (' + NW + ')(?: for (me|you))?\\b', 'i');
// A bare run following mate omits the word "wins". Only an actual
// terminal result can supply its owner. A future mate is never a win.
const recordRun = /\b(my|your|that|this|the) perfect record\b/i;
const streakSeat = /\b(I|you)(?:'ve| have) got (White|Black)( again)?\b/i;
const streakGoal = /\bI(?:'ve| have) got (White|Black) and a (?:winning )?streak I (?:\w+ )?intend to (?:stretch|extend) to (\w+)\b/i;
const bareRun = new RegExp("^(?:that['’]s (?:check)?mate,? and )?(?:that['’]s )?(" + NW + ") (?:straight|in a row)(?=[,.!]|$)", 'i');
const mateRun = new RegExp("\\b(" + NW + ") (?:straight|consecutive) games ending (?:with|in) (?:a )?(?:check)?mate you let in\\b", 'i');
const mates = new RegExp('\\blast (time|' + NW + ') (?:games? )?(?:I finished you off|ended) (?:in|with) (checkmate|your king in a net)', 'i');
const streak = /\b(?:my winning streak|your winning streak|the streak is still mine|the streak is mine to lose|I like this streak|if the streak breaks|a streak I'm|putting the streak on the line|keeping that streak alive)\b/i;
const resultDate = /this game|(?:the )?game before last|(?:(?:our|the) )?(?:last|previous) (?:game|time)/;
// "Drew in a piece" takes an object even when the particle comes first.
const drawnObject = /(?:me|you|them|(?:my |your |our |the |an? |both )?(?:[a-z-]+ )?(?:pieces?|pawns?|knights?|bishops?|rooks?|queens?|kings?|opponents?|defenders?|attackers?))\b/;
const resultVerb = new RegExp(String.raw`won|lost|drew(?! in ${drawnObject.source})`, 'i');
// After "beat you to", require an action and its complement before
// checking a win. A modified race target ("short castling") also has
// two words, and a following game reference is not an object.
const rewardVerb = /claim|collect|get|take|win|earn|secure/;
// A split infinitive still expresses the same purpose. Require the
// action after any adverbs, so "finally" alone cannot establish a win.
// "Move into first place" has a direction, unlike the target "move ten".
const purposeModifiers = /(?:(?:[a-z]+ly|just|now|also|even|still|then|again|at last|once more|once again) )*/;
const purposeVerb = String.raw`(?:${rewardVerb.source}|extend|keep|gain|score|reach|maintain|clinch|seal|tie|break|end|prove|make|stay|advance|move (?:into|up to|on to|ahead of))`;
const purpose = String.raw`${purposeModifiers.source}${purposeVerb} (?!(?:${resultDate.source}|and|but|or)\b)\w`;
const beatOpponent = new RegExp(String.raw`beat (?:me|you)(?! to (?!${purpose}))`, 'i');
// In "the pieces you lost this game", the object of "lost" is the
// material. The date alone does not turn that into a result.
const materialObject = new RegExp(String.raw`(?:${materialNoun.source})(?: (?:on|at|from) [a-h][1-8])?(?:,? (?:that|which))?`, 'i');
const resultMethod = /(?:by|because of|due to) (?:checkmate|mate|resignation|(?:threefold )?repetition|stalemate|insufficient material|the 50-move rule)/;
// "Beat me/you" already has its object. With won/lost/drew and a
// leading date, the clause must close or move on to modifiers. A direct
// object would instead describe material, attention, control, etc.
const clauseEnd = /(?=$|[,.!?;:…)—]| (?:and|but|or|yet|while|whereas|so(?= (?:I|you|we)\b))\b)/;
const adjunct = /(?:because|since|although|though|even though|despite|after|before|when|once|as (?:I|you|we)|by|due to|thanks to|against|with|without|on|via|at|to|from|under|through|in)\b/;
const manner = /(?:[a-z]+ly|again|too|instead|anyway|outright|hands down|fair and square)/;
const predicateEnd = String.raw`(?=(?: ${manner.source})*(?:${clauseEnd.source}| ${adjunct.source}))`;
// A possessive outcome introduces its own result, even inside an
// explanation of another game. Its date and method belong to that owner.
const ownedOutcome = String.raw`(?:my|your) (?:victory|(?=\b${resultNoun.source})(?:win|loss|draw))\b`;
const dateFirst = String.raw`(?<leadingDate>${resultDate.source}),? (?:(?<subject>I|you) ${purposeModifiers.source}(?<predicate>${beatOpponent.source}|(?:${resultVerb.source})${predicateEnd})|(?<leadingOutcome>${ownedOutcome})${predicateEnd})`;
// The date can also follow a modifier. Use it to select the game without
// stretching the receipt across words we did not verify.
const modifier = String.raw`(?:${manner.source}|${adjunct.source}(?: (?!and\b|but\b|I\b|you\b|${ownedOutcome}|(?:${resultDate.source})\b)[\w'-]+)*?)`;
const trailingDate = String.raw`(?:,? (?<date>${resultDate.source})|(?=,? ${modifier}(?:,? ${resultMethod.source})?,? (?<lateDate>${resultDate.source})\b))`;
const subjectFirst = String.raw`(?:(?<!\b${materialObject.source} )(?<actor>I|you) ${purposeModifiers.source}(?<verb>${resultVerb.source}|${beatOpponent.source})|(?<outcome>${ownedOutcome}))(?:,? (?<earlyMethod>${resultMethod.source}))?${trailingDate}`;
const separatedMethod = new RegExp(String.raw`^,? ${modifier}(?:,? ${resultDate.source})?,? (${resultMethod.source})\b`, 'i');
const drawnGame = String.raw`(?<drawDate>${resultDate.source}) was a ${drawNoun.source}`;
export const gameCount = new RegExp(String.raw`\b(I|you|we)(?:['’]ve| have| had)? ${purposeModifiers.source}(won|lost|drew) (no|zero|both|all(?: ${NW})?|${NW}) (?:(straight|consecutive) )?games?\b`, 'i');
const methodPart = new RegExp(String.raw`^(?:,? (?:and )?|[—:] *)(?:(both|all|one|${NW}) )?(${resultMethod.source})\b`, 'i');
const gameResult = new RegExp(String.raw`\b(?:${subjectFirst}|${dateFirst}|${drawnGame})(?:,? (?<method>${resultMethod.source}))?\b`, 'i');

// Present-tense conditions need a destination or reward. Match the
// complement locally so a later goal cannot license a preceding tally.
const destination = new RegExp(String.raw`^(?: (?:make it|reach|hit|get to|get up to)|(?:['’]m|['’]re| am| are) at) ${NW}(?! wins?\b)`, 'i');
const reward = new RegExp(String.raw`^(?:['’]m|['’]re| am| are) (?:even\b|the \w+)|^ (?:${rewardVerb.source}) (?:(?:the|a|an|my|your|our) \w+|bragging rights)`, 'i');
const modifiers = /(?:(?:still|already|just|now|also|a total of|[a-z]+ly) )*/;
const scoreActor = new RegExp(String.raw`\b(I|you|my|your)(?:['’]m|['’]re|['’]ve)? ${modifiers.source}(?:(?:am|are|have|had|got) ${modifiers.source})?(?:(?:racked up|picked up|suffered|banked|earned|recorded|scored|collected) ${modifiers.source})?$`, 'i');
// A coordinated object can have the same modifiers as an object with
// its own subject. An explicit subject or "for ..." always takes priority.
const joinedScore = new RegExp(String.raw`^,? (?:and |but |plus )?${modifiers.source}$`, 'i');
const parallelScore = new RegExp(String.raw`\b(I|you|we) ${modifiers.source}(?:(?:have|had) ${modifiers.source}(none|zero|${NW})(?=[,.!?;]|$| (?:and|but|so far)\b)|won nothing|never (?:won|beat (?:me|you)) once|lost (?:them all|every (?:single )?game))\b`, 'i');

// Only the local goal or conditional is prospective. A second, historical
// count in the same sentence must still pass the usual evidence and cap.
function prospective(text, match) {
  const before = text.slice(0, match.index), after = text.slice(match.index + match[0].length);
  if (/\b(?:need|needs|want|wants|aim for|aiming for|hoping for|would like|going for|if (?:I|you) get) (?:just )?$/i.test(before)) return true;
  if (/^ (?:would|will|could|might|should|away|to go)\b/i.test(after)) return true;
  if (match[1] || !/\bmore wins?\b/i.test(match[0]) || /in a row/i.test(match[0])
    || !/(?:^|[,;]\s*|\b(?:and|but)\s+)(?:just\s+)?$/i.test(before)) return false;
  if (!match[4] && numOf(match[2]) === 1 && /^(?:[.!?…]*$|,? but\b)/i.test(after)) return true;
  const consequence = /^,?\s+and\s+(?:I|you|we)\b(.+)/i.exec(after)?.[1];
  if (!consequence) return false;
  if (/^(?:['’]ll|['’]d| (?:will|would|could|might|can))\b/i.test(consequence)) return true;
  return destination.test(consequence) || reward.test(consequence) || /^ celebrate\b/i.test(consequence);
}

const scoreboard = new RegExp(`\\bscoreboard reads (zero|${NW}) for (me|you),? (zero|${NW}) for (me|you)\\b`, 'i');
const recentMates = new RegExp(`\\blast (${NW}) (?:games? )?(?:ending in (?:check)?mate|didn't end with a resignation, they ended with your king flat on its back)\\b`, 'i');
const finishedMate = /\blast (?:time|game) I (?:didn't even need your resignation, I )?got to finish (?:you off|it) with checkmate\b/i;
const resigned = /\b(?:(?:last|previous) game,? (I|you) resigned|(I|you) resigned (?:last|previous) game)\b/i;

export function mentionsResults(text) {
  // Without a score, only an explicit back-reference introduces a
  // subset. A puzzle count or "this one with mate" has no such ledger.
  if (/\bof (?:them|those)\b/i.test(text) && resultSubset.test(text)) return true;
  if (recordRun.test(text) || resigned.test(text) || recentMates.test(text) || scoreboard.test(text) || finishedMate.test(text)) return true;
  return streakGoal.test(text) || bareRun.test(text) || mateRun.test(text) || perfect.test(text) || mates.test(text) || streak.test(text) || gameResult.test(text) || gameCount.test(text)
    || (parallelScore.test(text) && namedOutcome.test(text))
    || [...occurrences(text, score)].some(m => !prospective(text, m));
}

// A FEN by itself cannot prove a repetition. Use the positions already
// visited by the legal replay, ignoring only the two move counters.
function drawReason(board, moves) {
  if (board.isStalemate()) return 'stalemate';
  const position = fen => fen.split(' ', 4).join(' ');
  const final = position(board.fen());
  if (moves.filter(m => position(m.before) === final).length >= 2) return 'threefold repetition';
  if (board.isInsufficientMaterial()) return 'insufficient material';
  if (board.isDrawByFiftyMoves()) return '50-move rule';
  return null;
}

function recordedResult(moves, humanColor, ago, record, startFen) {
  const last = moves.at(-1), board = new Chess(last?.after ?? startFen);
  const mate = board.isCheckmate();
  const draw = !mate && drawReason(board, moves);
  // A move may itself end the game. A resignation is known only once
  // the result has been recorded, even when it shares the same ply.
  if (!record) return mate || draw ? { human: mate ? last.color === humanColor : null, mate, draw, ago } : null;
  const { result, termination } = record;
  const winner = result === '1-0' ? 'w' : result === '0-1' ? 'b' : null;
  if (mate) {
    // Some imports use the generic resignation label. A checkmating
    // score and matching winner establish the result independently.
    if (!['checkmate', 'resignation'].includes(termination) || winner !== last?.color) return null;
  } else if (draw) {
    if (result !== '1/2-1/2' || termination !== draw) return null;
  } else if (!winner || termination !== (winner === humanColor ? 'resignation (AI)' : 'resignation')) {
    return null;
  }
  return { human: winner ? winner === humanColor : null, mate, draw, ago };
}

// A standalone result for this game depends on its score alone. Prior
// games are needed only for a running total, streak or dated comparison.
export function results(facts, history, review, replay = evidence(facts, history)) {
  const unknown = { current: null, list: [] };
  if (!facts?.current) return unknown;
  const { humanColor, aiColor, startFen, finished } = facts.current;
  if (!['w', 'b'].includes(humanColor) || aiColor && aiColor !== (humanColor === 'w' ? 'b' : 'w')) return unknown;
  const atEnd = review || finished?.atEnd;
  let current = null;
  if (history.length || (atEnd && finished?.ply === 0)) {
    const moves = replay.current;
    if (moves.length !== history.length) return unknown;
    const record = finished?.ply === history.length && (atEnd || moves.at(-1)?.san.endsWith('#')) ? finished : null;
    if (record && !aiColor) return unknown;
    current = recordedResult(moves, humanColor, 0, record, startFen);
    if (record && !current) return unknown;
  }
  // A rewritten aggregate and a last-game clause can refer to the same
  // record. Share its verdict, including unknown, only within this pass.
  const prior = new Map();
  function readPrior(g) {
    if (!prior.has(g)) prior.set(g, priorResult(g, replay));
    return prior.get(g);
  }
  let list;
  return {
    current,
    get last() { return lastResult(facts, readPrior); },
    get list() { return list ??= Object.freeze(allResults(facts, current, readPrior)); },
  };
}

function priorResult(g, replay) {
  if (!g.rec.aiColor || g.humanColor !== g.rec.humanColor) return null;
  const moves = replay.game(g);
  return moves?.length ? recordedResult(moves, g.humanColor, g.ago, g.rec) : null;
}

// The most recent surviving game need not be the immediate predecessor.
// Require its own number, including the original number before collision
// repair. Only a contiguous history can establish adjacency without it.
function lastResult(facts, readPrior) {
  const [g] = facts.games;
  const target = facts.current.num - 1;
  if (!g || facts.current.ambiguousPrior || g.ago !== 1 || g.num !== target || target < 1) return null;
  if (g.rec.num == null ? !completeHistory(facts) : g.rec.num !== target) return null;
  if (facts.games.some(other => other !== g && (other.id === g.id || other.num === target || other.rec.num === target))) return null;
  return readPrior(g);
}

function allResults(facts, current, readPrior) {
  if (!completeHistory(facts)) return [];
  const list = current ? [current] : [];
  for (const g of facts.games) {
    const result = readPrior(g);
    if (!result) return [];
    list.push(result);
  }
  return list;
}

// Exact tallies and results share only complete, verified scores. Keep
// negative results too. A new pass starts with empty maps even if its
// inputs are the same objects as a previous request.
export function evidence(facts, history) {
  const games = new Map(), defenses = new Map();
  let current;
  return Object.freeze({
    history,
    get current() { return current ??= Object.freeze(currentMoves(history, facts?.current?.startFen)); },
    game(g) {
      if (!games.has(g)) games.set(g, Object.freeze(verifiedGame(g)));
      return games.get(g);
    },
    defense(g, read) {
      if (!defenses.has(g)) defenses.set(g, Object.freeze(read()));
      return defenses.get(g);
    },
  });
}

// Each pass owns a lazy result list. No state is written to the source
// context or retained across lines, edits, or a forced re-verification.
export function withResults(ctx) {
  if (ctx.readResults) return ctx;
  const { past, history = [], review } = ctx;
  const replay = evidence(past?.callbacks, history);
  let snapshot;
  return Object.freeze({ ...ctx, replay, readResults: () => snapshot ??= Object.freeze(results(past?.callbacks, history, review, replay)) });
}

const occurrences = (text, re) => text.matchAll(new RegExp(re.source, 'gi'));
// A count without a noun inherits the local topic. A new topic can
// change the outcome being counted or leave game results altogether.
const topic = new RegExp(String.raw`\b(?:as for|regarding|when it comes to|(?<!out )of|about|with) (?:(?:the|my|your|our) )?(?:${NW} )?(\w+)|\b(${unit.source}|winning streak)\b`, 'i');
function comparisonUnit(before) {
  const last = [...occurrences(before, topic)].at(-1);
  const noun = last?.[1] || last?.[2];
  if (!noun) return perfect.test(before) || streak.test(before) ? 'wins' : null;
  const phrase = noun + before.slice(last.index + last[0].length).trimEnd();
  return namedOutcome.exec(phrase)?.index === 0 || /^winning streak$/i.test(noun) ? noun : null;
}

function outcome(noun, human) {
  if (/^draw/i.test(noun)) return null;
  return /^loss/i.test(noun) ? !human : human;
}

function methodOf(game) {
  return game.draw ? game.draw.replace('threefold ', '') : game.mate ? 'mate' : 'resignation';
}

function methodName(phrase) {
  return phrase.toLowerCase().replace(/^(?:by|because of|due to) (?:the |threefold )?/, '').replace(/^checkmate$/, 'mate');
}

// An unqualified method narrows the set being counted. After a comma,
// "both" and the individual parts describe the already counted games.
function countedResult(text, match, list, winner, straight) {
  const start = match.index + match[0].length;
  let tail = text.slice(start);
  const stop = list.findIndex(g => g.human !== winner);
  const games = straight ? list.slice(0, stop < 0 ? list.length : stop) : list.filter(g => g.human === winner);
  let selected = games, ok = true;
  const seen = new Set();
  for (let part; (part = methodPart.exec(tail));) {
    const name = methodName(part[2]);
    const matches = selected.filter(g => methodOf(g) === name);
    if (!part[1] && /^ [a-z]/i.test(part[0]) && !seen.size && !straight) selected = matches;
    else {
      const expected = /^both$/i.test(part[1]) ? 2 : numOf(part[1]) ?? selected.length;
      if (expected !== matches.length || (numOf(part[1]) > COUNT_CAP) || (/^both$/i.test(part[1]) && selected.length !== 2)) ok = false;
    }
    if (seen.has(name)) ok = false;
    seen.add(name);
    tail = tail.slice(part[0].length);
  }
  const end = text.length - tail.length;
  return { games: selected, winner, count: selected.length, ok, match: end === start ? match : { 0: text.slice(match.index, end), index: match.index } };
}

function resultClaims(text, snapshot) {
  const claims = [];
  for (const re of [score, perfect]) for (const m of occurrences(text, re)) {
    if (re === score && prospective(text, m)) continue;
    const n = numOf(re === perfect ? m[1] : m[2]) ?? 0;
    const stated = numOf(re === perfect ? m[2] : m[1]);
    const denominator = numOf(m.groups?.games ?? m.groups?.outOf);
    const total = denominator ?? stated;
    const noun = re === perfect ? 'wins' : m[3];
    const owner = re === perfect ? m[3] : m[4] || m.groups.owner;
    const prefix = scoreActor.exec(text.slice(0, m.index));
    // In "you have two wins and three losses" only the unit changes.
    const previous = claims.at(-1);
    const joined = previous && re === score && joinedScore.test(
      text.slice(previous.match.index + previous.match[0].length, m.index));
    const actor = owner || prefix?.[1];
    const human = actor ? /^you/i.test(actor) : joined ? previous.human : false;
    const winner = outcome(noun, human);
    const { list } = snapshot;
    const straight = /straight|consecutive|in a row/i.test(m[0]);
    const checked = countedResult(text, m, list, winner, straight);
    const ok = list.length > 0 && checked.ok && checked.count === n
      && (total == null || total === list.length) && (stated == null || stated === total)
      && (!m.groups?.owner || /^you$/i.test(m.groups.owner) === human)
      && (!prefix || /^you/i.test(prefix[1]) === human);
    claims.push({ ...checked, n, total, human, noun, straight, ok: !!ok });
  }
  for (const m of occurrences(text, gameCount)) {
    const { list } = snapshot;
    const human = /^you$/i.test(m[1]);
    const winner = /^drew$/i.test(m[2]) ? null : /^won$/i.test(m[2]) ? human : !human;
    const both = /^both$/i.test(m[3]), all = /^all$/i.test(m[3]);
    const n = both ? 2 : all ? list.length : numOf(m[3].replace(/^all /i, '')) ?? 0;
    const checked = countedResult(text, m, list, winner, !!m[4]);
    const ok = list.length && checked.ok && n === checked.count
      && (!(both || /^all /i.test(m[3])) || list.length === n) && (all || n <= COUNT_CAP) && (winner === null || !/^we$/i.test(m[1]));
    claims.push({ ...checked, n, all, ok: !!ok });
  }
  return claims.sort((a, b) => a.match.index - b.match.index);
}

export function resultChecks(text, facts, history, review, readResults) {
  if (!mentionsResults(text)) return [];
  const snapshot = readResults ? readResults() : results(facts, history, review), out = [];
  const claims = resultClaims(text, snapshot);
  if (resultSubset.test(text)) for (const { check } of resultClauses(text, claims, facts)) out.push(check);
  const record = recordRun.exec(text);
  if (record) {
    const { list } = snapshot;
    const human = /^your$/i.test(record[1]);
    const c = receipt(record, list.length > 0 && list.every(r => r.human === human), 'count');
    if (c.ok) c.witnesses = list.map(r => ({ game: facts.current.num - r.ago, humanWon: human }));
    out.push(c);
  }
  const seat = streak.test(text) && streakSeat.exec(text);
  if (seat) {
    const human = /^you$/i.test(seat[1]), side = seat[2].toLowerCase()[0];
    const matches = g => g?.humanColor === (human ? side : other(side));
    out.push(receipt(seat, matches(facts?.current) && (!seat[3] ||
      snapshot.list.some(r => r.ago && matches(facts.games[r.ago - 1]))), 'seat'));
  }
  const board = scoreboard.exec(text);
  if (board) {
    const { list } = snapshot;
    out.push(receipt(board, list.length && board[2] !== board[4] && [1, 3].every(i =>
      numOf(board[i]) <= COUNT_CAP && numOf(board[i]) === list.filter(g => g.human === /^you$/i.test(board[i + 1])).length), 'count'));
  }
  const ended = recentMates.exec(text);
  if (ended) {
    const n = numOf(ended[1]), recent = snapshot.list.slice(0, n);
    out.push(receipt(ended, n > 0 && n <= COUNT_CAP && recent.length === n && recent.every(g => g.mate &&
      (!/your king/i.test(ended[0]) || !g.human)), 'count'));
  }
  const finish = finishedMate.exec(text);
  if (finish) out.push(receipt(finish, snapshot.last?.mate && !snapshot.last.human));
  const concession = resigned.exec(text);
  if (concession) {
    const loser = /^you$/i.test(concession[1] || concession[2]);
    const last = snapshot.last;
    out.push(receipt(concession, last && methodOf(last) === 'resignation' && last.human === !loser));
  }
  const goal = streakGoal.exec(text);
  if (goal) {
    // The goal is prospective. Only the seat and the existing run
    // need proof, and a goal must be beyond that run.
    const ended = snapshot.list.findIndex(r => r.human !== false);
    const wins = ended < 0 ? snapshot.list.length : ended;
    const side = goal[1].toLowerCase()[0];
    out.push(receipt(goal, side === facts?.current?.aiColor && wins >= 2 && numOf(goal[2]) > wins, 'streak'));
  }
  for (const { match, ok, n, total, all } of claims) {
    out.push(receipt(match, ok && (all || n <= COUNT_CAP) && (total == null || total <= COUNT_CAP), 'count'));
  }
  // Losing every game also rules out draws. Having no wins does not.
  if (namedOutcome.test(text) || perfect.test(text) || streak.test(text)) {
    for (const m of occurrences(text, parallelScore)) {
      const human = /^you$/i.test(m[1]), n = numOf(m[2]) ?? 0;
      const noun = m[2] ? comparisonUnit(text.slice(0, m.index)) : 'wins';
      if (!noun || (/^we$/i.test(m[1]) && !/^draw/i.test(noun))) continue;
      const winner = outcome(noun, human);
      const { list } = snapshot;
      const ok = /\blost\b/i.test(m[0]) ? list.every(x => x.human === !human)
        : list.filter(x => x.human === winner).length === n;
      out.push(receipt(m, list.length > 0 && n <= COUNT_CAP && ok, 'count'));
    }
  }
  for (const m of occurrences(text, streak)) {
    const { list } = snapshot;
    out.push(receipt(m, list.length >= 2 && list.slice(0, 2).every(x => x.human === /^your/i.test(m[0])), 'count'));
  }
  for (const re of [bareRun, mateRun]) {
    const m = re.exec(text);
    if (!m) continue;
    const n = numOf(m[1]);
    out.push(receipt(m, n > 0 && n <= COUNT_CAP && snapshot.current?.mate &&
      snapshot.list.length >= n && snapshot.list.slice(0, n).every(x => x.human === false && (re === bareRun || x.mate)), 'count'));
  }
  for (const m of occurrences(text, mates)) {
    const { list } = snapshot;
    const n = /^time$/i.test(m[1]) ? 1 : numOf(m[1]);
    out.push(receipt(m, n > 0 && n <= COUNT_CAP && list.length >= n
      && list.slice(0, n).every(x => x.mate && x.human === false), 'count'));
  }
  // Board-only contexts have no historical referent. They cannot
  // generate a replacement and still check the current clause separately.
  if (!facts || !('games' in facts)) return out;
  for (const m of occurrences(text, gameResult)) {
    const claim = m.groups;
    const date = claim.date || claim.lateDate || claim.leadingDate || claim.drawDate;
    const ago = /^this/i.test(date) ? 0 : /before last/i.test(date) ? 2 : 1;
    const owned = claim.outcome || claim.leadingOutcome;
    const human = owned ? /^your /i.test(owned) : /^you$/i.test(claim.actor || claim.subject);
    const result = (owned || claim.verb || claim.predicate || 'drew').toLowerCase();
    const winner = /(?:draw|drew)$/.test(result) ? null : /(?:loss|lost)$/.test(result) ? !human : human;
    const valid = !result.startsWith('beat ') || result === (human ? 'beat me' : 'beat you');
    const game = ago === 0 ? snapshot.current : ago === 1 ? snapshot.last : snapshot.list.find(x => x.ago === ago);
    // A modifier may separate the predicate from a stated method.
    // Check that method without giving the intervening words credit.
    const after = text.slice(m.index + m[0].length);
    const laterMethod = claim.method || separatedMethod.exec(after)?.[1];
    const matchesMethod = [claim.earlyMethod, laterMethod].every(method => !method || (winner === null
      ? !!game?.draw && method.toLowerCase().endsWith(game.draw.replace('threefold ', ''))
      : /\b(?:checkmate|mate|resignation)$/i.test(method) && game?.mate === /mate$/i.test(method)));
    const check = receipt(m, valid && matchesMethod && game?.human === winner, 'which game');
    if (!ago && check.ok) check.via = 'result of this game';
    out.push(check);
  }
  return out;
}

// Only rephrase a supported lead. Every remaining claim, including any
// second count, still passes through the ordinary verifier with fresh spans.
// Preserve independently supported observations when the explanation
// overstates them. The reduced statement still goes through verification.
function narrowObservation(text, history, voss, engine) {
  const move = history.at(-1);
  if (!move?.fenAfter || !voss) return text;
  // Keep an independently dated observation only when its own event
  // survives replay. The normal verifier will check the reduced text again.
  if (/\b(?:ate|took|captured) [a-h][1-8],/i.test(text)) {
    const rest = /, and ((?:honestly, )?(\d+\.(?:\.\.)?[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?) was .+)$/i.exec(text);
    if (rest && history.some(h => h.label === rest[2])) {
      let failed = false;
      identityChecks(text.slice(0, rest.index), history, move, voss, (_, __, c) => { if (!c.ok) failed = true; },
        fen => new Chess(fen), [], move);
      if (failed) return rest[1][0].toUpperCase() + rest[1].slice(1);
    }
  }
  if (/\bdropped (?:my|your) (?:queen|rook|bishop|knight)\b/i.test(text)) {
    const finish = /, and (?:from there )?(it was a [^.;!?]+ that ended with (\d+\.(?:\.\.)?\S+#))[.!]?$/i.exec(text);
    if (finish && norm(finish[2]) === norm(move.label) && new Chess(move.fenAfter).isCheckmate()) {
      const refs = moveReferences(text, history, voss).refs;
      let failed = false;
      tradeEvents(text, move, history, refs, voss, boardEvidence(), (_, __, c) => { if (!c.ok) failed = true; });
      if (failed) return 'I' + finish[1].slice(1) + '.';
    }
  }
  if (/\bcreated an isolated pawn\b/i.test(text)) {
    const preference = /; (the engine preferred \d+\.(?:\.\.)?\S+)$/i.exec(text);
    const cited = history.find(h => text.startsWith(h.label + ' '));
    if (preference && cited?.fenAfter) {
      let failed = false;
      positionEvents(text.slice(0, preference.index), cited, voss, boardEvidence(), (_, __, c) => { if (!c.ok) failed = true; });
      if (failed) return 'T' + preference[1].slice(1);
    }
  }
  // A plan can stand alone when a concrete claim about the race
  // cannot. Reverify the retained words as usual, with fresh offsets.
  if (/there first|(?:danger|threat).*?-pawn/i.test(text) && raceChecks(text, new Chess(move.fenAfter), voss)) {
    const intent = /^(.+?\b(?:wants|heads for) [^,;]+), (?:and|because) /i.exec(text);
    if (intent) return intent[1] + '.';
  }
  // A played continuation or a recorded first reply refutes prevention.
  const stopped = /\b([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?) (?:snuffed out|stopped|killed|shut down) (my|your) ([KQRBN][a-h1-8]?x?[a-h][1-8][+#]?) (?:idea|plan) and now (my|your) (\w+)'s poking at ([a-h][1-8])/i.exec(text);
  if (stopped && norm(stopped[1]) === move.san && move.bestReply && norm(move.bestReply) === norm(stopped[3])) {
    const board = new Chess(move.fenAfter);
    if (board.moves().includes(stopped[3]) && board.turn() === (/^my$/i.test(stopped[2]) ? voss : other(voss)))
      text = text.replace(stopped[0], stopped[1] + ', and now ' + stopped[4] + " " + stopped[5] + "'s poking at " + stopped[6]);
  }
  // A support line is independent of an attribution about how the
  // supporting piece got there. Only keep it on the actual mate board.
  const support = /\bthe (rook|bishop|knight|queen|pawn) on ([a-h][1-8]) guarding (my|your) (queen|rook|bishop|knight|pawn) (?:is|was) the piece (?:you|I) (?:fed|gave|handed) (?:me|you)\b[^.!?]*[.!]?$/i.exec(text);
  if (support) {
    const b = new Chess(move.fenAfter), side = /^my$/i.test(support[3]) ? voss : other(voss);
    const p = b.get(support[2]), target = move.uci?.slice(2, 4);
    if (target && b.isCheckmate() && p?.color === side && type(p.type) === support[1].toLowerCase() &&
        type(b.get(target)?.type) === support[4].toLowerCase() && b.attackers(target, side).includes(support[2]))
      text = text.replace(support[0], 'the ' + support[1] + ' on ' + support[2] + ' guards ' + support[3] + ' ' + support[4] + '.');
  }
  // A proven first choice need not have been the only good move.
  if (/\bonly move that\b/i.test(text) && move.fenBefore && engine?.positions?.some(p => p?.fen === move.fenBefore && norm(p.top?.[0] || '') === move.san))
    text = text.replace(/\bthe only move that keeps (?:my|your) grip\b/i, "the engine's top choice");
  const gain = /\b(?:I'm|I am) up a queen and change\b/i.exec(text);
  if (gain) {
    const values = { k: 0, p: 1, n: 3, b: 3, r: 5, q: 9 };
    const lead = new Chess(move.fenAfter).board().flat().reduce((sum, p) =>
      p ? sum + (p.color === voss ? 1 : -1) * values[p.type] : sum, 0);
    if (lead > 12) text = text.replace(gain[0], "I'm up " + lead + ' points');
  }
  // "Beat me ... and gave it back" means a temporary winning lead.
  // Count separate evaluations above three pawns reset by loss of the lead.
  const swings = /\byou (?:beat|had) me(?: in this game)?,? (twice|once),? (?:and |but )(?:then )?gave it back\b/i.exec(text);
  if (swings) {
    let ahead = false, reversals = 0;
    for (const e of engine?.evals || []) {
      if (!Number.isFinite(e.cpVoss)) continue;
      if (e.cpVoss <= -300) ahead = true;
      if (ahead && e.cpVoss >= 0) { reversals++; ahead = false; }
    }
    if (reversals === (/twice/i.test(swings[1]) ? 2 : 1) && !ahead)
      text = text.replace(swings[0], 'You had a winning advantage ' + swings[1] + ', and then gave it back');
  }
  return text;
}

// Keep the comparison of targets without implying a cost-free gain.
// The callback gate still requires both the old capture and a legal one now.
export function narrowTarget(text, previous) {
  if (!previous || !/\b\d+\.{1,3}[a-h]x[a-h][1-8]\b/.test(previous)) return text;
  return text.replace(/^(different pawn this time, same )free knight(?=,)/i, '$1knight target');
}

export function phraseStreak(text, { past, history = [], review, readResults, voss, engine, replay, reviewLinks, verifiedQuestion }, link, previous, cut) {
  text = narrowHistory(text, past?.callbacks, replay || evidence(past?.callbacks, history));
  // Older saves can end at the modifier where a subset was withheld.
  text = text.replace(/(\bwins?(?: for (?:me|you))?),? (?:and|but|yet) (?:only|just|merely)[.!]?$/i, '$1.');
  if (resultSubset.test(text) && mentionsResults(text)) {
    const claims = resultClaims(text, readResults ? readResults() : results(past?.callbacks, history, review));
    for (const { check, cut } of resultClauses(text, claims, past?.callbacks)) {
      if (!check.ok) {
        if (cut) {
          const advice = seriesAdvice.exec(text);
          text = text.slice(0, cut) + (advice?.[0] || '.');
        }
        break;
      }
    }
  }
  text = recordedObservation(text, history, voss, review, reviewLinks);
  if (!review) text = narrowEffect(text, history, voss, boardEvidence());
  text = narrowObservation(text, history, voss, engine);
  // An impossible numbered premise can remove the question itself.
  // Do not reinterpret its answer as an independent live announcement.
  // Earlier saves may have dropped only the SAN. A dependent fragment
  // has no subject. A complete check claim still needs a checking turn.
  if (link && /^(?:was (?:my move|the answer)|which gave check|with check|is what I played)[.!]?$/i.test(text)) return '';
  if (link && /^I gave check[.!]?$/i.test(text)) {
    const move = (replay || evidence(past?.callbacks, history)).current[link.ply - 1];
    if (move?.color !== voss || !/[+#]$/.test(move.san)) return '';
  }
  const answer = moveAdvice.exec(text);
  if (answer && cut?.endsWith('?') && (link || answerAdvice(text, answer)) && moveQuestion(cut, past?.callbacks) !== undefined) {
    // A saved rejection can predate this verifier. Keep the answer
    // only if replay now proves it against that question and board.
    const proof = cut === verifiedQuestion &&
      advisedTurn(text, replay || evidence(past?.callbacks, history), link, cut, past?.callbacks);
    if (!proof?.ok) return answerAdvice(text, answer);
  }
  if (answer) {
    const advised = advisedTurn(text, replay || evidence(past?.callbacks, history), link, previous, past?.callbacks);
    if (advised && !advised.ok) text = advised.advice;
    else if (/, (?:and I gave check|which gave check|with check)[.!]?$/i.test(text)) {
      // An accurate SAN can still be followed by a false check or
      // speaker attribution. Resolve the same turn as the answer.
      const move = advised?.move ?? (replay || evidence(past?.callbacks, history)).current.at(link ? link.ply - 1 : -1);
      const human = advised?.game?.humanColor ?? past?.callbacks?.current?.humanColor;
      if (move?.san !== answer[4] || !/[+#]$/.test(move.san) ||
          (/and I gave check/i.test(text) && move.color === human)) text = answer[1] + '.';
    }
  }
  // An extra minor for a pawn need not be an extra knight specifically.
  // Preserve the plan only if that army really has a surplus minor.
  const minor = /\bthe extra (knight|bishop)\b/i.exec(text);
  const fen = history.at(-1)?.fenAfter;
  if (minor && fen && voss && !review && /\b(?:puts me )?ahead on material\b/i.test(text)) {
    const board = new Chess(fen);
    const count = (color, type) => board.findPiece({ color, type }).length;
    const diff = t => count(voss, t) - count(voss === 'w' ? 'b' : 'w', t);
    const named = /^k/i.test(minor[1]) ? 'n' : 'b';
    if (diff(named) === 0 && count(voss, named) && diff('n') + diff('b') === 1 &&
        !diff('r') && !diff('q') && diff('p') >= -1) text = text.replace(minor[0], 'the extra piece');
  }
  text = narrowChoice(text);
  const facts = past?.callbacks;
  // End-of-game history is lazy. Look for a candidate before reading it.
  if ((transfers.test(text) || fileComparison.test(text) || /with (?:nothing|no support) behind it/i.test(text)) && facts?.games) {
    const refs = [...text.matchAll(REF_RE)].map(m => resolveRef(m[0], facts, text)).filter(r => r && !r.current);
    const games = refs.flatMap(r => r.games);
    const source = replay || evidence(facts, history);
    // Preserve a true transfer count. A weaker offer count still has to
    // pass the same quantity, game window and example checks on delivery.
    if (transfers.test(text) && !collectionChecks(text, facts, source, games)[0]?.ok) {
      text = text.replace(/\bgifted\b/i, 'offered');
    }
    const label = /\b\d+\.+[KQRBN]\w+/.exec(text);
    const game = games.length === 1 && games[0];
    const move = game && label && source.game(game)?.[game.moves.get(label[0])?.ply - 1];
    if (move && fileComparison.test(text) && !rookFile(move)) {
      text = text.replace(/same trick as/i, 'same loss of castling rights as');
    }
    if (move && /\bwhere (?:that|the|your) (?:knight|bishop|rook|queen)\b/i.test(text) &&
        /\bcollected it with\b/i.test(text) && new Chess(move.after).isAttacked(move.to, move.color)) {
      text = text.replace(/with (?:nothing|no support) behind it/i, 'into danger');
    }
  }
  text = gradedChoice(text, history, engine, voss, review, reviewLinks);
  text = narrowRankedGain(text, { history, voss, review, links: reviewLinks });
  const bare = bareRun.exec(text.replace(/’/g, "'"));
  const run = mateRun.exec(text);
  if (bare || run) {
    const n = numOf((bare || run)[1]);
    const snapshot = readResults ? readResults() : results(past?.callbacks, history, review);
    if (bare && n > COUNT_CAP && snapshot.current?.mate && snapshot.list.length === n &&
        snapshot.list.every(x => x.human === false)) {
      return text.replace(bare[0], /mate/i.test(bare[0]) ? "That's mate, and my winning streak continues" : 'My winning streak continues');
    }
    // Reactions can precede the actual reply. Only describe the
    // completed games when a legal mate in one would extend the run.
    if (run && n > 1 && n <= COUNT_CAP && !snapshot.current && fen &&
        /^that['’]s $/i.test(text.slice(0, run.index)) && /^[.!]?$/.test(text.slice(run.index + run[0].length)) &&
        snapshot.list.length >= n - 1 && snapshot.list.slice(0, n - 1).every(x => x.mate && !x.human)) {
      const board = new Chess(fen);
      if (board.turn() === voss && board.moves().some(s => s.endsWith('#'))) {
        return n === 2 ? 'Last time I finished you off with checkmate.' : 'The last ' + ['two', 'three', 'four'][n - 3] + ' games ended in checkmate.';
      }
    }
  }
  const lead = perfect.exec(text) || score.exec(text);
  if (!lead || numOf(lead[1] || lead[2]) <= COUNT_CAP) return text;
  const [claim] = resultClaims(text, readResults ? readResults() : results(past?.callbacks, history, review));
  if (!claim?.ok || !/^win/i.test(claim.noun) || claim.n <= COUNT_CAP || !(claim.total === claim.n || claim.straight && claim.total == null)) return text;
  const prefix = text.slice(0, claim.match.index);
  if (!/^(?:that makes |that['’]s |I['’]m |you['’]re |I am |you are )?$/i.test(prefix)) return text;
  if (claim.human && /the streak is still mine/i.test(text)) return text;
  const suffix = text.slice(claim.match.index + claim.match[0].length).replace(/^,? and the streak is still mine\b/i, '');
  return (claim.human ? 'Your' : 'My') + ' winning streak continues' + suffix;
}
