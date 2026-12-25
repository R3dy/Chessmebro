import { attackPosition } from './verify-geometry.js';
import { recentMoves, sequenceChecks } from './verify-sequence.js';
import { effectChecks } from './verify-effects.js';
import { recordedCaptures } from './verify-reply.js';
import { evaluationEvents, positionEvents, tradeEvents, datedEvents } from './verify-events.js';
import { hasPresentLocation, positionFacts, needsAdjacencyBoard } from './verify-position.js';
// Immediate consequences of a played move. A SAN receipt anywhere in the
// game is not evidence that a reply works (or has stopped working) here.
import { actorColor, historyChecks, boardClaims, positionDate, proposition } from './verify-history.js';
import { squarePredicate } from './verify-past-moves.js';
import { movementChecks } from './verify-motion.js';
import { identityChecks } from './verify-identities.js';
import { afterRankClause, choiceChecks } from './verify-choices.js';
import { pathChecks } from './verify-paths.js';
import { Chess } from 'chess.js';
import { analyzeMove, extractSanTokens, SAN_RE } from './chess/motifs.js';
import { idx, nullMoveFen, other, parseFen, see, VALUES } from './chess/board.js';

const norm = s => s?.replace(/[+#!?]/g, '');
const types = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k', pawn: 'p' };
const owner = (word, voss) => !word || !voss || /^the$/i.test(word) ? null : /^your$/i.test(word) ? other(voss) : voss;
const result = (ok, detail) => ok ? { ok, via: detail } : { ok, via: null, why: detail };
const proposalLead = String.raw`\b[Aa]fter\s+${SAN_RE.source},?\s+`;
const afterMove = new RegExp(proposalLead + '$');
// A time or choice modifier inside the condition belongs to the play
// verb. Only a complete move can establish the consequent's position.
const playModifier = String.raw`(?:instead|(?:right\s+)?(?:now|here)|currently|at (?:present|the moment)|(?:on|in) (?:this|the current) (?:board|position))`;
const playLead = String.raw`\b(?:if|when)\s+(?:${playModifier}\s+)*(I|you|White|Black)\s+(?:${playModifier}\s+)*plays?\s+(?:${playModifier}\s+)*`;
const playMove = playLead + SAN_RE.source + String.raw`(?:\s+${playModifier})*`;
const conditionalMove = new RegExp(playMove + '(?=[,;:\\s])', 'gi');
const unresolvedPlay = new RegExp(playLead + String.raw`[^,;:]*(?:[,;:]\s*(?:then\s+)?)?$`, 'i');
// A comma can put the cue outside the square's own receipt. Read
// board changes in order between predicates, including the cue on
// the new predicate itself. A connector alone never changes boards.
const presentCue = /\b(?:now|here|currently|at (?:present|the moment)|before that|this game|(?:this|the (?:current|actual|present)) (?:board|position))\b/i;
const boardCue = new RegExp(presentCue.source + String.raw`|\b(?:after|following|before|if|when|unless|once|reply|replies|respond|responds)\b`, 'gi');
// Share a board only across linking language. A new action needs its
// own replay even when its verb isn't part of the supported grammar.
// Explanations can introduce a subordinate fact and emphasis can
// appear on either side of the connective. Consume only those roles:
// a free-form adverb could instead change time ("previously").
const connective = /and|but|while|whereas|yet|or|so|then|also|meanwhile|simultaneously|still|immediately|however|therefore|thus|hence|consequently|accordingly|as a result|in that case|in that position|at the same time|after that move/;
const emphasis = /clearly|obviously|plainly|surely|certainly|naturally|evidently|necessarily|indeed|of course|in fact|in particular|as (?:you|we) can see/;
const explanation = /(?:which|that|this|it) (?:means|implies|shows|proves|confirms|follows)(?: that)?/;
const samePosition = new RegExp(String.raw`^(?:[\s,;:—–-]|\b(?:${connective.source}|${emphasis.source}|${explanation.source})\b)*$`, 'i');
const replyMove = new RegExp(String.raw`^[\s,;:—–]*(?:(?:but|and|then|if)\s+)*(I|you|White|Black)\s+(?:can\s+)?(?:then\s+)?(play|push(?: the pawn to)?|go|(?:reply|respond|answer|counter|follow) with|(?:reply|respond) by playing)\s+${SAN_RE.source}(?=[\s,;:])`, 'i');
const placementTime = /(?:right )?(?:now|here)|currently|at (?:present|the moment)|(?:on|in) (?:this|the (?:current|actual|present)) (?:board|position)/;
const occupancy = new RegExp(String.raw`\b(?:(?:right )?now |here )?([a-h][1-8]) (?:is(?:n't)?|remains) (?:(?:not|still|(?:right )?now|here|completely) )*(empty|occupied)(?: by (my|your|the) (king|queen|rook|bishop|knight|pawn))?` +
  String.raw`(?: (?:${placementTime.source})|, (?:${placementTime.source})(?=[.!?]|$| (?:and|but|while)\b))?\b`, 'gi');

// Only cues in the consequent can reset its board. Ignore modifiers on
// the conditional move itself and don't skip an intervening action.
const presentLink = new RegExp(String.raw`\b(?:${placementTime.source}|before that)\b`, 'gi');
function replyPlacement(tail, predicate) {
  // A cue before the join ("play d4 now and ...") still modifies
  // the action. Only remove cues introducing the square description.
  const cue = tail.search(presentLink);
  if (cue >= 0 && /\b(?:and|or|but|yet|while|whereas|then)\b/i.test(tail.slice(cue))) return;
  const bridge = tail.replace(presentLink, '');
  if (!samePosition.test(bridge)) return;
  return bridge !== tail || presentCue.test(predicate) ? 'present' : 'reply';
}

// The proposal introduces a square claim, not another example of
// an earlier defense. Consume it with its own predicate in both paths.
export const joinedOccupancy = new RegExp(String.raw`,? (?:and|but|while|then) ${proposalLead}(?=${occupancy.source})`, 'i');
const negated = lead => /(?:\bnot|\bnever|n't|\bwould|\bcould|\bmight)\s+(?:\w+\s+)?$/i.test(lead);

function moveAt(fen, san) {
  if (!fen) return null;
  try {
    const move = new Chess(fen).move(norm(san));
    return norm(move.san) === norm(san) ? move : null;
  } catch { return null; }
}

export const INVALID_PROPOSAL = 'illegal proposal for the stated side or turn';
export const REPLY_LIMIT = 'continuation beyond the verified reply';

function occupancyBoard(lead, history, present, add, actor, previous, replies) {
  const token = extractSanTokens(lead[0])[0];
  if (!token) return { detail: 'unresolved move for square occupancy' };
  const date = token.numbered && /^(\d+)\.(\.\.)?/.exec(token.raw);
  const ply = date && 2 * +date[1] - (date[2] ? 0 : 1);
  // A date already reached on this score cannot be tried again from
  // the field's board, even when the recorded turn is missing or wrong.
  if (actor === undefined && date && ply <= history.at(-1)?.ply) {
    const { move } = resolveMove(token, history, { dates: [ply] });
    return { turn: move, fen: move?.fenAfter, detail: 'square occupancy after recorded move' };
  }
  const origin = previous ? previous.fen : present?.fenAfter;
  const beyondReply = previous && previous.moves.length !== 1;
  const move = !beyondReply && moveAt(origin, token.token);
  const legal = move &&
    (!previous || !/^push/i.test(lead[2]) || move.piece === 'p' && !move.captured) &&
    (actor === undefined || actor === move.color) && (!/[+#]$/.test(token.token) || move.san === token.token) &&
    (!date || (ply === present?.ply + (previous ? 2 : 1) && +date[1] === +origin.split(' ')[5] &&
      move.color === (date[2] ? 'b' : 'w')));
  if (date || actor !== undefined) {
    // Check this exact next turn directly. An unrelated analysis line
    // containing the same SAN cannot establish the date or side.
    const end = lead.index + token.index + token.token.length;
    if (previous) replies.add(end - token.raw.length);
    add(token.raw, null, { ...result(!!legal, legal ? 'legal' : beyondReply ? REPLY_LIMIT : INVALID_PROPOSAL), ...(legal && { origin }),
      span: [end - token.raw.length, end] });
  }
  // An invalid proposal still scopes its predicates. Neither sign may
  // fall back to the unchanged position.
  const variation = legal && { origin: previous?.origin ?? origin, moves: [...(previous?.moves ?? []), move.san], fen: move.after };
  return { variation, fen: variation?.fen, detail: 'square occupancy after proposed move' };
}

// Resolve instructions in reading order. A return to the board can
// follow a sequencing adverb, just as "but then" can continue a line.
// Time words inside the play verb modify the action, not its origin.
const continuation = /\b(?:then|next|later|after(?:wards)?|subsequently|following|at that point|in (?:that|this) (?:line|variation)|in that position|from there|in (?:reply|response))\b/i;
const choice = /\b(?:but|or|whereas|(?:by|in) contrast|on the other hand|alternatively|otherwise|instead|as (?:an?|another) (?:alternative|(?:separate |different )?option)|in (?:a (?:different|separate|new)|another) (?:line|variation))\b/i;
const returnToOrigin = /\bback (?:in|on|to) (?:the |our )?(?:starting|original) (?:board|position)\b/;
const instruction = new RegExp([continuation, choice, returnToOrigin, presentCue].map(re => re.source).join('|'), 'gi');

function conditionOrigin(link, condition, variation, actor) {
  if (!variation) return;
  const last = [...link.matchAll(instruction)].at(-1);
  if (last) return continuation.test(last[0]) ? variation : undefined;
  if (/\binstead\b/i.test(condition[0])) return;
  // Two conditions naming the field's next turn are sibling choices.
  // The same SAN may be legal for the opponent too, from another square.
  if (variation.moves.length === 1) {
    const [, side, , , , number] = variation.origin.split(' ');
    const token = extractSanTokens(condition[0])[0];
    const turn = number + (side === 'w' ? '.' : '...');
    if (actor === side && token?.numbered && token.raw.replace(/\s/g, '') === turn + token.token) return;
  }
  // Once the reply has been played the initial actor is on turn again.
  // "And if" alone cannot establish a fresh option.
  return variation;
}

function squareEvidence(squareText, { text, history, present, priorBoards, voss, positions, tally }) {
  const squares = [], replies = new Set();
  const add = (token, h, evidence) => squares.push({ token, kind: 'consequence', ...(h?.ply != null ? { ply: h.ply } : {}), ...evidence });
  const mover = who => /^(?:white|black)$/i.test(who) ? who[0].toLowerCase() : owner(/^i$/i.test(who) ? 'my' : 'your', voss);
  // A square may also name an earlier pawn push. Check the entire
  // predicate on this board before applying its local negation.
  const current = { turn: present, fen: present?.fenAfter, detail: 'current square occupancy' };
  let scope, previousEnd = 0;
  for (const m of squareText.matchAll(occupancy)) {
    const lead = squareText.slice(0, m.index);
    const proposal = afterMove.exec(lead);
    // A route predicate describes a sibling option independently checked
    // by the move verifier. Its source is not an intervening pawn move.
    const between = lead.slice(previousEnd);
    const gap = scope?.variation ? between.replace(/\bis (?:not )?(?:un)?available to (?:the |my |your )?(?:pawn|knight|bishop|rook|queen|king) (?:at|on|from) [a-h][1-8]\b/gi,
      match => ' '.repeat(match.length)) : between;
    const conditions = [...gap.matchAll(conditionalMove)];
    // Walk the same actions even when the first square appears only
    // after a later condition. Never select that condition in isolation
    // or reuse the opening board to validate an unsupported third move.
    const condition = conditions.at(-1);
    let cursor = 0, previous;
    for (const action of conditions) {
      if (scope?.variation) {
        const reply = replyMove.exec(gap.slice(cursor, action.index));
        if (reply) {
          reply.index += cursor + previousEnd;
          scope = occupancyBoard(reply, history, present, add, mover(reply[1]), scope.variation, replies);
          cursor = reply.index + reply[0].length - previousEnd;
        }
      }
      const actor = mover(action[1]);
      previous = conditionOrigin(gap.slice(cursor, action.index), action, scope?.variation, actor);
      if (action === condition) break;
      cursor = action.index + action[0].length;
      action.index += previousEnd;
      scope = occupancyBoard(action, history, present, add, actor, previous, replies);
    }
    const rest = condition && condition.index + condition[0].length;
    const alternative = condition && samePosition.test(gap.slice(rest)) ? condition : null;
    // The first predicate can already describe the reply. Its lead
    // starts at offset zero even if a historical count precedes it.
    const first = alternative ? null : condition;
    const offset = first ? rest : 0;
    const response = !alternative && (first || scope?.variation) && replyMove.exec(gap.slice(offset));
    const placement = response && replyPlacement(gap.slice(offset + response[0].length), m[0]);
    // Before the first square, a cue can belong to an earlier verb
    // ("if I play now, you can reply ... and ..."). Only read the
    // clause introducing this predicate, keeping its punctuation.
    const clause = previousEnd === 0 ? gap.split(/\b(?:and|but|while|whereas|yet|or)\b/i).at(-1) : gap;
    const cue = [...clause.matchAll(boardCue)].at(-1);
    const now = presentCue.test(m[0]) || (cue && presentCue.test(cue[0]));
    if (proposal) {
      // Prior-game clauses are blanked from the live checks, with
      // offsets preserved. Only a unique replay can supply their board.
      const start = proposal.index + /^after\s+/i.exec(proposal[0])[0].length;
      const prior = priorBoards?.get(start);
      scope = prior || !text.startsWith(proposal[0], proposal.index)
        ? { ...prior, detail: 'square occupancy after earlier game move' }
        : occupancyBoard(proposal, history, present, add);
    } else if (placement) {
      if (first) {
        first.index += previousEnd;
        scope = occupancyBoard(first, history, present, add, mover(first[1]), previous, replies);
      }
      response.index += previousEnd + offset;
      if (scope.variation) {
        scope = occupancyBoard(response, history, present, add, mover(response[1]), scope.variation, replies);
        // Validate both actions even when the speaker immediately
        // returns to the field's played position.
        if (scope.variation && placement === 'present') scope = current;
      }
    } else if (alternative) {
      alternative.index += previousEnd;
      scope = occupancyBoard(alternative, history, present, add, mover(alternative[1]), previous, replies);
    } else if (unresolvedPlay.test(gap) || ((first || (scope && extractSanTokens(gap).length)) &&
        !(now && condition && /^\s*,?\s*(?:but|and|yet)\b/i.test(gap.slice(rest))))) {
      scope = { detail: 'unresolved conditional move for square occupancy' };
    } else if (now) {
      scope = current;
    } else if (scope && !samePosition.test(gap)) {
      scope = { detail: 'unresolved position for square occupancy' };
    }
    previousEnd = m.index + m[0].length;
    if (!scope && !tally && !now) continue;
    // An antecedent ("if e7 is empty") isn't an assertion. A
    // conditional move followed by a predicate is its own assertion.
    if (!alternative && /\b(?:if|when|unless|once)\s*$/i.test(gap)) continue;
    const [, square, state, by, piece] = m;
    const fen = scope ? scope.fen : present?.fenAfter;
    const occupied = !!fen && positions.board(fen).get(square.toLowerCase());
    const speaker = scope?.voss ?? voss;
    const side = owner(by, speaker);
    const negative = /\bnot\b|n't\b/i.test(m[0]);
    const matches = /^empty$/i.test(state) ? !occupied : !!occupied &&
      (!piece || types[piece.toLowerCase()] === occupied.type) && (!by || /^the$/i.test(by) || occupied.color === side);
    const complete = !/^ by\b/i.test(squareText.slice(m.index + m[0].length)) && (!by || !/^empty$/i.test(state));
    const ok = !!fen && complete && (!by || !!speaker) && matches !== negative;
    const start = scope?.record ? m.index : proposal?.index ?? m.index, end = m.index + m[0].length;
    add(squareText.slice(start, end), scope ? scope.turn : present, {
      ...result(ok, scope?.detail ?? 'current square occupancy'),
      ...(scope?.record && { record: scope.record }),
      ...(scope?.variation && { variation: scope.variation }), span: [start, end],
    });
  }
  return { squares, replies };
}

// Only credit a material refutation if a legal capture actually exists.
// A safe move or a zero engine loss for the defender proves no such thing.
function losesMaterial(move) {
  const c = new Chess(move.after);
  if (!c.isAttacked(move.to, c.turn())) return false;
  if (!c.moves({ verbose: true }).some(m => m.to === move.to && m.captured)) return false;
  const gain = (VALUES[move.captured] || 0) + (move.promotion ? VALUES[move.promotion] - 1 : 0);
  return see(parseFen(move.after).board, idx(move.to), c.turn(), { pins: true }) > gain;
}

// A quiet threat may still be played even though the defender has just
// prepared a forcing fork. Require a legal checking capture by that piece.
function allowsFork(h, reply) {
  if (!h.uci || reply.captured || reply.promotion || /[+#]/.test(reply.san)) return false;
  return new Chess(reply.after).moves({ square: h.uci.slice(2, 4), verbose: true })
    .some(m => m.captured && /[+#]/.test(m.san) && analyzeMove(reply.after, m.san)?.tags.includes('fork'));
}

// Confine the cache to one sentence or one written review. Shared boards
// are read-only. Any simulation that calls move() still owns its board.
export function boardEvidence() {
  const boards = new Map(), replies = new Map();
  function board(fen) {
    if (!boards.has(fen)) boards.set(fen, new Chess(fen));
    return boards.get(fen);
  }
  function legal(fen, piece) {
    const key = fen + ':' + piece;
    if (!replies.has(key)) replies.set(key, board(fen).moves({ verbose: true, piece }));
    return replies.get(key);
  }
  return { board, legal };
}

// A legal exchange is no defense if the opponent can decline it
// and mate immediately. Check every point where we give up the turn.
function allowsMate(move) {
  return new Chess(move.after).moves().some(san => san.endsWith('#'));
}

// Test the stated idea on the actual board. Credit a newly prepared
// countercapture only when it wins material, forks major targets, or
// forces an exchange that leaves a second capture on a newly opened ray.
function preparedCapture(h, before, reply, answers) {
  const from = h.uci.slice(0, 2), to = h.uci.slice(2, 4);
  const old = new Chess(before.after);
  for (const hit of answers) {
    if (hit.from !== to || !hit.captured || old.attackers(hit.to, h.color).includes(from)) continue;
    const after = new Chess(hit.after);
    const responses = after.moves({ verbose: true });
    if (responses.some(m => m.san.endsWith('#'))) continue;
    const backs = responses.filter(m => m.to === hit.to && m.captured);
    const line = reply.san + ' ' + hit.san;
    if (reply.captured) {
      // Recapture the threatening piece and check both targets of the fork.
      if (hit.to !== reply.to || VALUES[hit.captured] < VALUES[reply.captured] || hit.piece !== 'p') continue;
      const targets = after.board().flat().filter(p => p?.color === reply.color &&
        VALUES[p.type] >= 3 && after.attackers(p.square, h.color).includes(hit.to));
      if (targets.length > 1 && targets.some(p => p.type === 'q') &&
          backs.every(m => losesMaterial(m))) return line + ' forks ' + targets.map(p => p.square).join(' and ');
      continue;
    }
    if (VALUES[hit.captured] > VALUES[hit.piece] && new Chess(reply.after).attackers(to, reply.color).includes(reply.to) &&
        !responses.some(r => r.to !== hit.to && VALUES[r.captured] >= VALUES[hit.captured] && !losesMaterial(r))) {
      return line + ' wins material even on recapture';
    }
    if (VALUES[hit.captured] !== VALUES[hit.piece] || !backs.length ||
        !after.findPiece({ type: 'q', color: reply.color }).some(sq => after.attackers(sq, h.color).includes(hit.to))) continue;
    // The alternative capture must come from a slider previously blocked
    // by this defender, and survive every immediate recapture branch.
    const follow = backs.map(back => new Chess(back.after).moves({ verbose: true }).find(m =>
      m.captured && !old.attackers(m.to, h.color).includes(m.from) &&
      old.attackers(from, h.color).includes(m.from) && ['b', 'r', 'q'].includes(m.piece) &&
      !losesMaterial(m) && !allowsMate(m)));
    if (follow.every(Boolean)) return line + ' threatens the queen, ' + backs[0].san + ' allows ' + follow[0].san;
  }
}

// The recorded continuation is a candidate, not a proof. Replay on
// the actual branch and require a new resource against this very piece.
function counterplay(h, before, reply, lines) {
  if (norm(h.threat) !== norm(before.san) || !h.uci) return;
  const moved = h.uci.slice(2, 4);
  const board = new Chess(reply.after);
  const answers = board.moves({ verbose: true });
  // A pawn push can still be legal but concede a newly attacked piece.
  if (reply.piece === 'p' && !reply.captured && board.isAttacked(moved, reply.color) &&
      board.attackers(moved, reply.color).includes(reply.to)) {
    const gain = answers.find(m => m.from === moved && VALUES[m.captured] >= 3 && !losesMaterial(m) && !allowsMate(m));
    if (gain) return reply.san + ' allows ' + gain.san;
  }
  const ep = answers.find(m => m.isEnPassant() && m.from === moved && !losesMaterial(m));
  if (ep && !allowsMate(ep)) return ep.san + ' removes the advancing pawn en passant';

  // A rook stepping behind a pawn can answer the advance even when
  // the push is still legal. Test every promotion, including checks.
  if (reply.piece === 'p' && !reply.captured && /[27]$/.test(reply.to) &&
      board.get(moved)?.type === 'r' && board.attackers(reply.from, h.color).includes(moved)) {
    const block = answers.find(m => m.from === moved && m.to === reply.from);
    if (block && !allowsMate(block) && !losesMaterial(block)) {
      const promotions = new Chess(block.after).moves({ square: reply.to, verbose: true }).filter(m => m.promotion);
      if (promotions.length === 4 && promotions.every(m =>
        new Chess(m.after).moves({ square: block.to, verbose: true }).some(x => x.to === m.to && !allowsMate(x))))
        return reply.san + ' met by ' + block.san + ', covering every promotion';
    }
  }
  // A recorded knight fork needs two major targets. A new equal
  // exchange on the fork square or evacuation of one target defeats it.
  if (reply.piece === 'n' && !reply.captured && !/[+#]/.test(reply.san)) {
    const targets = (b, sq) => b.board().flat().filter(p => p?.color === h.color &&
      /[qr]/.test(p.type) && b.attackers(p.square, reply.color).includes(sq));
    const prior = targets(new Chess(before.after), before.to);
    if (prior.length >= 2) {
      const hit = answers.find(m => m.from === moved && m.to === reply.to && m.captured &&
        VALUES[m.piece] <= VALUES[reply.piece] && !allowsMate(m));
      if (hit && !new Chess(before.after).attackers(before.to, h.color).includes(h.uci.slice(0, 2))) return reply.san + ' met by ' + hit.san;
      if (targets(board, reply.to).length < 2 && prior.some(p => p.square === h.uci.slice(0, 2)) &&
          !board.isAttacked(moved, reply.color)) return 'the major-piece fork no longer exists';
    }
  }
  const capture = preparedCapture(h, before, reply, answers);
  if (capture) return capture;
  for (const line of lines) {
    if (line.length < 3 || !line[1].includes('x') || !line[2].includes('x')) continue;
    const block = answers.find(m => m.from === moved && m.san === line[0]);
    if (!block || !board.attackers(block.to, reply.color).includes(reply.to) || allowsMate(block)) continue;
    // The interposition must remove an actual checking capture by
    // the threatening piece. A voluntary sacrifice elsewhere is noise.
    const pass = nullMoveFen(reply.after);
    if (!pass || new Chess(before.after).moves({ square: h.uci.slice(0, 2), verbose: true }).some(m => m.to === block.to)) continue;
    const checks = new Chess(pass).moves({ square: reply.to, verbose: true }).filter(m => m.captured && /[+#]/.test(m.san));
    if (!checks.some(m => !new Chess(block.after).attackers(m.to, reply.color).includes(reply.to))) continue;
    const take = moveAt(block.after, line[1]);
    if (take?.from !== reply.to || take.to !== block.to || !losesMaterial(take)) continue;
    const back = moveAt(take.after, line[2]);
    if (back?.to === block.to && back.captured === reply.piece && !losesMaterial(back) && !allowsMate(back)) {
      return 'recorded counterplay ' + [block, take, back].map(m => m.san).join(' ') + ' wins material';
    }
  }
  // A new double attack on a minor piece can open a line to a
  // major piece after the recapture. Require an actual exchange on
  // the contested square and a safe follow-up by the new attacker.
  if (reply.piece !== 'p' || reply.captured || !['b', 'r', 'q'].includes(board.get(moved)?.type)) return;
  for (const hit of answers) {
    if (!hit.captured || hit.from === moved || VALUES[hit.captured] < VALUES[hit.piece] ||
        !board.attackers(hit.to, h.color).includes(moved) || !board.attackers(hit.from, reply.color).includes(reply.to)) continue;
    const replies = new Chess(hit.after).moves({ verbose: true });
    if (replies.some(m => m.san.endsWith('#'))) continue;
    const backs = replies.filter(m => m.to === hit.to && m.captured);
    if (backs.length !== 1) continue;
    const back = backs[0];
    const win = new Chess(back.after).moves({ square: moved, verbose: true }).find(m => m.to === hit.to && !losesMaterial(m));
    if (!win || allowsMate(win)) continue;
    const open = nullMoveFen(win.after);
    const target = open && new Chess(open).moves({ square: win.to, verbose: true })
      .find(m => VALUES[m.captured] >= 5 && !losesMaterial(m));
    if (target) return 'counterattack ' + [hit, back, win].map(m => m.san).join(' ') + ' threatens ' + target.san;
  }
}

function threatOutcome(positions, h, san, who, effect, lines, playedReply, named = false) {
  if (!h?.fenBefore || !h.fenAfter || !san) return result(false, 'missing move or threat evidence');
  const fen = nullMoveFen(h.fenBefore);
  const piece = /^O-O/.test(san) ? 'k' : /^[KQRBN]/.test(san) ? san[0].toLowerCase() : 'p';
  const before = fen && positions.legal(fen, piece).find(m => norm(m.san) === norm(san));
  const mate = /#/.test(san) || effect === 'mate';
  const check = mate || /\+/.test(san) || effect === 'check';
  if (before && /\+$/.test(san) && /#$/.test(before.san)) return result(false, 'the threat was mate, not a non-mating check');
  const works = m => mate ? /#/.test(m.san) : !check || /[+#]/.test(m.san);
  if (!before || (who && who !== before.color) || !works(before)) return result(false, 'no such threat before the move');
  // Disambiguation and the check suffix can both change. Follow the
  // original piece even when SAN now needs a file or rank qualifier.
  const reply = positions.legal(h.fenAfter, piece).find(m =>
    !!m.captured === !!before.captured && m.to === before.to && m.piece === before.piece && m.promotion === before.promotion &&
    (m.from === before.from || norm(m.san) === norm(san)));
  if (!reply) return result(effect !== 'available', 'reply no longer legal');
  if (effect === 'available') return result(works(reply), reply.san + ' after the cited move');
  if (effect === 'illegal') return result(false, reply.san + ' remains legal');
  // Mate is a distinct terminal threat even when the same capture
  // follows with check. For a checking capture, losing only the check
  // does not refute the material threat against the same victim.
  const sameVictim = before.captured && reply.captured === before.captured && h.uci?.slice(0, 2) !== before.to;
  if (!works(reply) && (effect || mate || named || !sameVictim))
    return result(true, mate ? 'reply no longer mates' : 'reply no longer checks');
  if (!effect && (norm(h.bestReply) === norm(reply.san) || playedReply?.uci === reply.lan &&
      playedReply.fenBefore === h.fenAfter && playedReply.fenAfter === reply.after))
    return { ...result(false, reply.san + ' remains the recorded continuation'), counterexample: true };
  if (!effect && !mate && losesMaterial(reply) && !losesMaterial(before)) return result(true, 'legal reply now loses material on its destination');
  if (!effect && h.realThreat !== false && allowsFork(h, reply)) return result(true, 'legal reply allows a checking fork by the defender');
  const resource = !effect && !check && counterplay(h, before, reply, lines);
  if (resource) return result(true, resource);
  return result(false, reply.san + ' remains available without a verified refutation');
}

function forcedReply(h, san) {
  if (!h?.fenBefore) return result(false, 'missing position before the cited move');
  const moves = new Chess(h.fenBefore).moves();
  const only = moves.length === 1 && norm(moves[0]) === norm(san);
  return result(only, only ? 'only legal reply' : moves.length + ' legal replies before the cited move');
}

const STOP = /\b(?:snuff(?:s|ed|ing)? out|stamp(?:s|ed|ing)? out|sidestep(?:s|ped|ping)?|dodg(?:e|es|ed|ing)|avoid(?:s|ed|ing)?|stop(?:s|ped|ping)?|prevent(?:s|ed|ing)?|kill(?:s|ed|ing)?|block(?:s|ed|ing)?|parr(?:y|ies|ied|ying)|handl(?:e|es|ed)|deal(?:s|ing)? with|dealt with|answer(?:s|ed)?|defus(?:e|es|ed)|neutrali[sz](?:e|es|ed)|shut(?:s|ting)? down|rul(?:e|ed|es) out|took away|cut off|(?:take|takes|took|taking) the sting out of|warded off|headed off)\s+(?:(my|your|our|the|that|his)\s+)?(?:(?:direct )?(?:threat|idea)(?: of)?\s+)?$/i;
const MADE_ILLEGAL = /\b(?:made|makes|making|rendered|renders) $/i;
const DEAD = /^\s*(?:(push|advance|check|threat|idea)\s+)?(?:(?:is|was|has been|just|now|quietly)\s+)*(dies|died|dead|gone|off the table|no longer (?:possible|legal|available|works)|doesn't work anymore)\b/i;
const FORCED = /^\s+(?:is|was|looks|became)\s+(?:(?:the|your|my|our|absolutely|completely)\s+)*(?:forced|only (?:legal )?(?:move|reply|response|option|choice))\b(?! (?:that|which|to)\b)/i;
const PROPOSAL = /\b(?:(my|your|the) (?:answer|reply|response) is|(I|you) (?:can |will )?(?:answer|reply|respond)(?: with)?)\s+$/i;
const PRESENT_REPLY = /\b(?:my (?:answer|reply|response) is|I (?:answer|reply|respond)(?: with)?)\s+$/i;
const MUST = /\b(?:forced to (?:play|go)|had to play|no choice (?:but|except)(?: to play)?|only legal (?:move|reply|response) (?:was|is))\s+$/i;

// Only the move directly governed by the threat wording can use a
// hypothetical turn. In particular "my answer is ..." proposes a reply.
export function threatToken(text, t) {
  const lead = text.slice(0, t.index + t.token.length - t.raw.length);
  const tail = text.slice(t.index + t.token.length);
  if (PROPOSAL.test(lead) || /\bnext stop $/i.test(lead)) return false;
  return (MADE_ILLEGAL.test(lead) && /^ (?:illegal|impossible)\b/i.test(tail)) || STOP.test(lead) || DEAD.test(tail) ||
    /\b(?:dodg\w*|avoid\w*|sidestep\w*|swerv\w*|threat(?:en\w*|s)?(?: of)?)\s+(?:(?:my|your|our|the)\s+)?$/i.test(lead);
}

// In a move bubble the speaker can narrate the move just made. A future
// reply (or a reaction to the other side's move) still needs the next turn.
function replyEvidence(h, t, proposal, voss, anchored = false, detail) {
  const actor = !proposal ? null : proposal[1] || (/^I$/i.test(proposal[2]) ? 'my' : 'your');
  const color = owner(actor, voss);
  const actual = !!proposal && !anchored && h.color === voss && PRESENT_REPLY.test(proposal[0]);
  const move = moveAt(actual ? h.fenBefore : h.fenAfter, t.token);
  if (!move || (color && color !== move.color)) return result(false, 'unavailable to the stated side');
  if (detail) {
    const [, side, possessive, piece] = detail;
    const victim = owner(possessive, voss);
    if (side ? move.color !== side[0].toLowerCase()
      : move.captured !== types[piece.toLowerCase()] || (possessive !== 'the' && victim !== other(move.color))) {
      return result(false, 'wrong reply side or victim');
    }
  }
  if (t.numbered) {
    const date = /^(\d+)\.(\.\.)?/.exec(t.raw);
    if (!date || Number(date[1]) !== Number(move.before.split(' ')[5]) || (date[2] ? 'b' : 'w') !== move.color) {
      return result(false, 'the reply date does not match the proposed turn');
    }
  }
  if (/[+#]$/.test(t.token) && !move.san.endsWith(t.token.at(-1))) {
    return result(false, 'the move does not give the stated check or mate');
  }
  if (actual && (norm(h.san) !== norm(move.san) || (h.uci && move.lan !== h.uci) ||
    (t.numbered && norm(t.raw.replace(/\s/g, '')) !== norm(h.label)))) {
    return result(false, 'different move played on this turn');
  }
  return result(true, actual ? 'played by the speaker from the recorded position' : 'legal reply on this turn');
}

// Resolve the predicate between SAN tokens. A bare continuation inherits
// the prior modal ("could have played A and then B"). An indicative verb
// can inherit the actor without inheriting the modal ("considered A, then
// chose B"). An explicit modal always governs its own verb.
const MODAL = /\b(?:if|suppose|imagine|considered|considering|could|would|might|should|ought to|never|not|(?:can|will) (?:play|try|choose|reply|answer|respond))\b/i;
const PLAYED = /\b(?:played|chose)\s*(?:,?\s*(?:at|on) ply \d+\s*,?\s*)?$/i;
// Keep the relation and actor on the citation, so a proposal and a
// completed recapture interpret "after your X" identically.
const SOURCE = /\b(after|before|with) (?:(my|your|white's|black's|the) |(I|you|white|black) played )?(?:(?:earlier|last|previous|recent) )?$/i;
const PLY = /\bply\s+(\d+)\b/gi;

function resolveMove(t, history, claim) {
  const numbered = t.numbered && /^(\d+)\.(\.\.)?/.exec(t.raw);
  const atNumber = numbered && history.find(h => h.num === +numbered[1] && h.color === (numbered[2] ? 'b' : 'w'));
  const san = norm(t.token);
  const candidates = numbered ? (atNumber ? [atNumber] : []) : history;
  const matches = candidates.filter(h => {
    if (h.san !== san) return false;
    if (!claim) return true;
    if (claim.color && claim.color !== h.color) return false;
    if (claim.dates.some(ply => ply !== h.ply)) return false;
    return !/[+#]$/.test(t.token) || h.label.endsWith(t.token.at(-1));
  });
  if (matches.length === 1) return { move: matches[0] };
  if (matches.length || !claim) return {}; // Ambiguous references get no turn credit.
  const position = atNumber || history.find(h => h.ply === claim.dates[0]);
  return { invalid: true, position };
}

// The same resolved citations drive the opening board, proposals inside
// the sentence and the turn inherited by the next retained sentence.
export function moveReferences(text, history, voss) {
  let cursor = 0, alternative = false, variation = false, actor;
  const refs = [];
  for (const t of extractSanTokens(text)) {
    const start = t.index + t.token.length - t.raw.length;
    const lead = text.slice(0, start);
    const gap = text.slice(cursor, start);
    const clause = afterRankClause(gap, lead).split(/[;—]|\bbut\b/i).at(-1);
    const end = t.index + t.token.length;
    const tail = text.slice(end);
    // A date immediately after SAN belongs to this move, even in a
    // hypothetical list. Start the next gap after it, but keep the
    // receipt span on the SAN alone.
    const suffix = /^\s+(?:(?:was )?played\s+)?(?:(?:at|on)\s+|\(\s*)ply\s+(\d+)\b\)?/i.exec(tail);
    cursor = end + (suffix?.[0].length ?? 0);
    const proposal = PROPOSAL.exec(lead);
    // "If I had played A and you played B" describes one variation.
    // The second predicate still belongs to that conditional line.
    const contrast = gap !== clause || /\b(?:instead of|rather than|yet|actually|instead)\b/i.test(gap);
    if (contrast) variation = false;
    if (/\b(?:if|suppose|imagine)\b/i.test(clause)) variation = true;
    const hypothetical = variation || /\b(?:would|could|should|after)\b/i.test(clause);
    // "After X my reply is Y on ply N" dates the reply. N must
    // agree with the next ply, never replace X as the starting board.
    const prior = refs.at(-1);
    const anchored = proposal && prior?.relation === 'after' && /^[\s,]*$/.test(gap.slice(0, -proposal[0].length));
    const actual = proposal && !anchored && voss && PRESENT_REPLY.test(lead) && !hypothetical;
    const predicate = PLAYED.test(clause);
    const modal = MODAL.test(clause);
    const newActor = [...clause.matchAll(/\b(you|I|white|black)\b/gi)].at(-1)?.[1];
    if (newActor) actor = newActor;
    if (variation || modal) alternative = true;
    else if (contrast || proposal || (predicate && !/\bor\b/i.test(clause))) alternative = false;

    const played = predicate && !alternative;
    // A preceding event may carry its own date ("I recaptured on
    // ply 27, then you played ..."). Do not transfer it to the SAN.
    const following = predicate && /\b(?:recaptured|left|vacated)\b/i.test(gap) &&
      /\b(?:I|you|white|black) (?:then )?played\b/i.exec(gap);
    const local = predicate ? gap.split(/;|\b(?:and|but|then|whereas|while|although|though|yet)\b/i).at(-1) : gap;
    const dateStart = Math.max(gap.length - local.length, following?.index ?? 0);
    const dates = [...gap.matchAll(PLY)].filter(d => d.index >= dateStart);
    const date = dates.at(-1);
    let ply;
    if (date && !MODAL.test(gap.slice(0, date.index)) && (!alternative || proposal)) ply = +date[1];
    // A dated "I answer with" names the speaker's actual move. Check
    // both dates against that occurrence, even if the SAN repeats.
    // "I can answer with" only proposes a continuation.
    if (suffix && !alternative && (!proposal || actual)) ply ??= +suffix[1];
    const cited = !alternative && (!proposal || actual) && !threatToken(text, t);
    const ref = { t, start, lead, tail, end, proposal, actual, hypothetical, cited, ply };
    const source = cited && SOURCE.exec(lead);
    if (source) {
      ref.sourceStart = source.index;
      ref.relation = source[1].toLowerCase();
      const name = source[2] || source[3];
      if (name && !/^the$/i.test(name)) ref.sourceColor = actorColor(name, voss);
    }
    if (anchored) {
      ref.anchored = true;
      if (suffix) ref.replyPly = +suffix[1];
      const claim = prior.sourceColor && { color: prior.sourceColor, dates: prior.ply == null ? [] : [prior.ply] };
      if (!prior.invalid && (!prior.move || claim)) Object.assign(prior, resolveMove(prior.t, history, claim));
      if (prior.invalid) ref.invalid = true;
    }
    const datedReply = actual && ply != null;
    // A passive history assertion can precede a separate recommendation
    // or ranking. It needs its own turn, irrespective of the field links.
    const passive = !hypothetical && /^\s+(?:was played|(?:came|happened) (?:earlier|first|before)|was (?:my|your) move)\b/i.test(tail);
    if (cited && (t.numbered || played || datedReply || passive)) {
      if (suffix) dates.push(suffix);
      const mover = passive ? /^\s+was (my|your) move/i.exec(tail)?.[1] ?? /\b(my|your|white's|black's)\s+$/i.exec(lead)?.[1] : actor;
      const claim = (played || datedReply || passive) && {
        color: datedReply ? voss : actorColor(mover, voss), dates: dates.map(d => +d[1]),
      };
      Object.assign(ref, resolveMove(t, history, claim));
    }
    refs.push(ref);
  }
  const rest = text.slice(cursor);
  // A trailing date can qualify a proposed move too. It must not make
  // that proposal the position for a subsequent sentence.
  const trailing = [...rest.matchAll(PLY)].filter(m => {
    const before = rest.slice(0, m.index);
    return !MODAL.test(before) && (!alternative || /[;—]|\bbut\b/i.test(before));
  });
  return { refs, trailing };
}

export function reviewSubject(text, history, fallback, voss, resolved = moveReferences(text, history, voss)) {
  const linked = fallback ?? (history.length === 1 ? history[0] : undefined);
  for (const { t, lead, tail, proposal, actual, cited, ply, move } of resolved.refs) {
    if (ply != null) return history.find(m => m.ply === ply);
    if (proposal && !actual) return linked;
    if (!cited) continue;
    if (t.bareSquare && !t.numbered && /^ (?:bishop|knight|pawn|queen|rook|king)\b/i.test(tail)) continue;
    if (t.numbered || move) return move;
    if (actual && linked) return linked;
    if (!actual && !FORCED.test(tail) && !MUST.test(lead) &&
      !/^(?:(?:you|I) played |after |with |my |your )?$/i.test(lead)) continue;
    if (fallback?.san === norm(t.token)) return fallback;
    const matches = history.filter(m => m.san === norm(t.token) && (!actual || m.color === voss));
    return matches.length === 1 ? matches[0] : undefined;
  }
  const first = resolved.trailing[0];
  return first ? history.find(m => m.ply === +first[1]) : linked;
}

export function retainedTurn(text, history, fallback, voss, resolved = moveReferences(text, history, voss)) {
  let turn = reviewSubject(text, history, fallback, voss, resolved);
  for (const { ply, move } of resolved.refs) {
    if (ply != null) turn = history.find(m => m.ply === ply) ?? turn;
    if (move) turn = move;
  }
  for (const date of resolved.trailing) turn = history.find(m => m.ply === +date[1]) ?? turn;
  return turn;
}

// Numbered moves are local anchors, including separate anchors within a
// single list. A field's sole linked ply supplies the subject of "It ...".
export function consequenceChecks(text, { history = [], lines = [], fens = [], voss, subject, linked, engine, previous, links, written = false,
  positions = boardEvidence(), resolved, nominations, tally, squareText = text, priorBoards, present: proposals }) {
  // Some older records supply the final board separately. Complete the
  // turn before resolving references so paths still find it in history.
  if (!written && history.length && !history.at(-1).fenAfter && fens.length >= 2) {
    history = history.with(-1, { ...history.at(-1), fenBefore: fens[0], fenAfter: fens.at(-1) });
  }
  resolved ??= moveReferences(text, history, voss);
  const checks = [];
  const add = (token, h, evidence) => checks.push({ token, kind: 'consequence', ...(h?.ply != null ? { ply: h.ply } : {}), ...evidence });
  const present = linked ?? history.at(-1);
  const { squares, replies } = squareEvidence(squareText, { text, history, present, priorBoards, voss, positions, tally });
  sequenceChecks(text, history, voss, add, links, present);
  recentMoves(text, history, present, voss, add, links);
  recordedCaptures(text, { history, voss, links, fens }, add);
  const at = ply => history.find(h => h.ply === ply);
  const stopped = (move, san, who, effect, named) => threatOutcome(positions, move, san, who, effect,
    move === history.at(-1) ? lines : [], move && at(move.ply + 1), named);
  const firstPly = resolved.refs.length ? resolved.refs[0].ply : resolved.trailing[0]?.[1];
  let h = written ? reviewSubject(text, history, subject, voss, resolved)
    : firstPly != null ? at(+firstPly) : history.at(-1);
  if (written && firstPly == null && (!links?.length || linked)) {
    const board = attackPosition(text, history);
    if (board) h = linked ?? board;
  }
  if (!written && firstPly == null && fens.length >= 2 && !h) {
    h = { fenBefore: fens[0], fenAfter: fens.at(-1) };
  }
  const counts = new Set(), relations = [];
  effectChecks(text, { relations, counts, turn: linked ?? h ?? history.at(-1), history, positions, voss, refs: resolved.refs, links }, add);
  // No review has been generated at game over. A concrete promise about
  // its contents cannot be substantiated, even if the named move happened.
  for (const m of text.matchAll(/\b(?:the |our |my )?review (?:will|is going to) (?:cover|mention|discuss|focus on|have [^.;!?]{1,32} to say about) [^.;!?]{0,30}\b(?:[KQRBN]?x?[a-h][1-8]|queen|bishop|rook|knight|pawn)\b/gi)) {
    add(m[0], h, { ok: false, why: 'future review topic is not guaranteed' });
  }
  // Keeping a piece off a square describes prevention, not departure.
  // Compare the named side's legal routes before and after the defense.
  for (const m of text.matchAll(/\b(?:to keep|kept|keeps|keeping|to hold|held|holds|holding) (my|your) (knight|bishop|rook|queen|king|pawn) off ([a-h][1-8])\b/gi)) {
    const turn = resolved.refs.findLast(r => r.end <= m.index && r.move)?.move ?? h;
    if (!turn?.fenBefore || !turn.fenAfter || !voss) continue;
    const fen = nullMoveFen(turn.fenBefore), color = owner(m[1], voss);
    const routes = fen && positions.legal(fen, types[m[2].toLowerCase()]).filter(r => r.to === m[3] && r.color === color);
    const ok = !!routes?.length && routes.every(r => stopped(turn, norm(r.san), color).ok);
    add(m[0], turn, { ...result(ok, ok ? 'entry prevented' : 'no verified prevention on ' + m[3]),
      span: [m.index, m.index + m[0].length] });
  }
  if (/\b(?:only|queen|she|uncovered|engine|computer|stockfish|choices|first|second|top choice|top move|best move|ranked last|worst move|unlike|in contrast to)\b/i.test(text)) {
    choiceChecks(text, { history, nominations, refs: resolved.refs, subject: written ? linked ?? h : history.at(-1), linked, links, engine, written, voss, positions, add });
  }
  for (const m of text.matchAll(/\b(?:shut|shuts|shutting) (my|your) (knight|bishop|rook|king|queen|pawn) out of ([a-h][1-8])\b/gi)) {
    const before = h?.fenBefore && nullMoveFen(h.fenBefore);
    const routes = before && positions.legal(before, types[m[2].toLowerCase()]).filter(r => r.to === m[3] && r.color === owner(m[1], voss));
    const ok = routes?.length && routes.every(r => stopped(h, r.san, r.color).ok);
    add(m[0], h, { ...result(!!ok, ok ? 'entry prevented' : 'no verified restriction'), span: [m.index, m.index + m[0].length] });
  }
  // An explicit two-ply line needs its own board for the recapture.
  for (let i = 1; i < resolved.refs.length; i++) {
    const a = resolved.refs[i - 1], b = resolved.refs[i];
    const victim = /^ (?:takes|captures|wins) (my|your) (rook|bishop|knight|queen|pawn)\b/i.exec(b.tail);
    if (!victim || !/\ballows? $/i.test(a.lead) || !/^,? (?:but|then|and) $/i.test(text.slice(a.end, b.start))) continue;
    const anchor = resolved.refs[i - 2];
    const turn = anchor?.move ?? h;
    const take = moveAt(turn?.fenAfter, a.t.token);
    const back = moveAt(take?.after, b.t.token);
    const exact = (m, t) => m && (!/[+#]$/.test(t.token) || t.token === m.san) &&
      (!t.numbered || t.raw.replace(/\s/g, '').startsWith(m.before.split(' ')[5] + (m.color === 'w' ? '.' : '...')));
    const ok = (!anchor || norm(anchor.t.token) === turn?.san) && exact(take, a.t) && exact(back, b.t) &&
      back.to === take.to && back.captured === types[victim[2].toLowerCase()] && take.color === owner(victim[1], voss);
    add(b.t.raw, turn, { ...result(!!ok, ok ? take.san + ' ' + back.san : 'no such recapture'), span: [b.start, b.end] });
  }
  const cited = [];
  const pronoun = /\b(?:it|that|this|the move) (?:was|is) (?:forced|(?:the|your|my) only legal (?:move|reply|option))\b/i.exec(text);
  if (pronoun) {
    const move = resolved.refs.findLast(ref => ref.end <= pronoun.index && ref.move)?.move ?? h;
    if (move) add(pronoun[0], move, forcedReply(move, move.san));
  }
  for (const { t, start, lead, tail, end, proposal, hypothetical, ply, anchored, replyPly, move, invalid, position } of resolved.refs) {
    // An explicit response to a proposal has its own legal origin.
    if (replies.has(start)) continue;
    if (ply != null) h = at(ply);
    if (invalid) {
      add(t.raw, position, { ...result(false, 'the stated player, move and date do not match the game record'), span: [start, end] });
      continue;
    }
    // A dated result may follow an earlier review link or a different move.
    const mate = /^\s+(?:(was|is) )?(not |never )?(?:checkmate|mate)\b/i.exec(tail);
    if (history.length && mate && (mate[1] || (!start && /^(?:[,.!?…]|$)/.test(tail.slice(mate[0].length)))) && !hypothetical) {
      const turn = t.numbered ? move : move ?? linked ?? h;
      const ok = turn?.fenAfter && turn.san === norm(t.token) &&
        positions.board(turn.fenAfter).isCheckmate() !== !!mate[2];
      const stop = end + mate[0].length;
      add(text.slice(start, stop), turn, { ...result(!!ok, ok ? 'result after ' + turn.label : 'no matching result'), span: [start, stop] });
    }
    if (proposal && !hypothetical) {
      let evidence;
      if (replyPly != null && (h?.ply == null || h.ply + 1 !== replyPly)) {
        evidence = result(false, 'reply ply does not follow the cited move');
      } else if (h?.fenAfter) evidence = replyEvidence(h, t, proposal, voss, anchored);
      else if (written && voss && PRESENT_REPLY.test(proposal[0]) &&
        history.some(m => m.color === voss) && !history.some(m => m.color === voss && m.san === norm(t.token))) {
        evidence = result(false, 'no such reply played by the speaker');
      } else if (written && !h && /[+#]$/.test(t.token) && history.length && history.every(m => m.fenAfter)) {
        // Without a turn, only reject an effect impossible at every
        // candidate position. Do not award evidence for a guessed turn.
        if (!history.some(m => replyEvidence(m, t, proposal, voss).ok)) {
          evidence = result(false, 'no recorded turn permits that reply with the stated effect');
        }
      }
      if (evidence) add(t.raw, h, { ...evidence, span: [start, end] });
    }
    const worry = /\bI (?:was |had been )?(?:guarding against|braced for|worried about|feared)\s+$/i.exec(lead);
    if (worry && h?.worries && h.fenBefore) {
      const ok = h.worries.includes(norm(t.token)) && !!moveAt(h.fenBefore, t.token);
      add(text.slice(worry.index, end), h, { ...result(ok, ok ? 'legal recorded worry' : 'no such legal recorded worry'),
        prediction: t.raw, span: [worry.index, end] });
    }
    if (/^ (?:is|was|would have been) (?:much|far|clearly|significantly) (?:better|stronger)\b/i.test(tail) &&
        !(t.bareSquare && !t.numbered && squarePredicate(tail)?.comparative)) {
      const number = /^(\d+)\.(\.\.)?/.exec(t.raw);
      const turn = number ? history.find(s => s.num === +number[1] && s.color === (number[2] ? 'b' : 'w')) : h;
      const pick = engine?.positions?.find(p => p.fen === turn?.fenBefore)?.top?.[0];
      // Saturated winning scores and mate estimates cannot rank two
      // winning moves objectively. A reported pick is a separate claim.
      const ok = norm(pick) === norm(t.token) && turn?.san !== norm(t.token) && turn?.playedCpHuman != null && turn.bestCpHuman != null &&
        turn.bestCpHuman - turn.playedCpHuman >= 100 && !(turn.playedCpHuman >= 300 || turn.bestCpHuman <= -300);
      add(t.raw, turn, result(ok, ok ? 'clear recorded improvement' : 'no reliable strength separation'));
    }
    // A negative worked example is an assertion too. Require a
    // surviving reply at its own numbered turn, never just a failed
    // positive check (which could mean missing evidence).
    const allowed = /\b(?:never stopped|did not stop|didn't stop|failed to stop|allowed) $/i.exec(lead);
    if (allowed && !proposal) {
      const anchor = resolved.refs.findLast(r => r.t.numbered && r.end <= allowed.index &&
        !lead.slice(r.end, allowed.index).trim());
      if (anchor) {
        // "Allowed" can introduce a new reply. Only a denial of a
        // stop requires the same threat to have existed beforehand.
        const introduced = /^allowed/i.test(allowed[0]);
        const detail = introduced && /^,? (?:by (White|Black)|taking (my|your|the) (pawn|knight|bishop|rook|queen))\b/i.exec(tail);
        const proof = introduced && anchor.move
          ? replyEvidence(anchor.move, t, null, voss, false, detail)
          : stopped(anchor.move, t.token, null, 'available');
        const finish = end + (detail ? detail[0].length : 0);
        add(text.slice(allowed.index, finish), anchor.move, { ...proof, span: [allowed.index, finish] });
        continue;
      }
    }
    const illegal = /^ (?:illegal|impossible)\b/i.test(tail) && MADE_ILLEGAL.exec(lead);
    const stop = proposal ? null : illegal || STOP.exec(lead);
    const dead = DEAD.exec(tail);
    if (stop && /next $/i.test(lead.slice(0, stop.index))) continue;
    if (dead && t.bareSquare && !dead[1] && !/[+#]/.test(t.token)) continue;
    if (stop && t.bareSquare && /^ (?:knight|bishop|rook|queen|pawn)\b/i.test(tail)) {
      const name = tail.trim().split(/\W/)[0].toLowerCase(), side = owner(stop[1], voss);
      const from = h?.uci?.slice(0, 2), to = h?.uci?.slice(2, 4);
      const old = h?.fenBefore && positions.board(h.fenBefore);
      const ok = old && from && h.fenAfter && side !== h.color && old.get(t.token)?.type === types[name] &&
        old.attackers(from, other(h.color)).includes(t.token) &&
        !positions.board(h.fenAfter).attackers(to, other(h.color)).includes(t.token);
      add(stop[0] + t.raw + ' ' + name, h, result(!!ok, 'attack by the piece on ' + t.token));
      continue;
    }
    const saved = /\bsaved (my|your) (knight|rook|bishop|queen|pawn) from $/i.exec(lead);
    if (saved && h?.fenBefore && h.uci) {
      const target = positions.board(h.fenBefore).get(h.uci.slice(0, 2));
      const hit = moveAt(nullMoveFen(h.fenBefore), t.token);
      const ok = target?.type === types[saved[2].toLowerCase()] && target.color === owner(saved[1], voss) && hit?.captured &&
        hit.to === h.uci.slice(0, 2) && !positions.board(h.fenAfter).isAttacked(h.uci.slice(2, 4), hit.color);
      add(t.raw, h, { ...result(!!ok, ok ? 'capture avoided' : 'no such escape'), span: [start, end] });
      continue;
    }
    if (stop || dead) {
      // A summary can name the defending move directly without a link.
      // Do not pick one occurrence of repeated SAN by its outcome.
      if (written && !h && stop) {
        const defense = resolved.refs.findLast(r => r.end <= stop.index && !lead.slice(r.end, stop.index).trim());
        if (defense && !defense.t.numbered && !defense.invalid) {
          const matches = history.filter(turn => turn.san === norm(defense.t.token));
          if (matches.length === 1) h = matches[0];
        }
      }
      if (written && !h) continue;
      const prefix = stop || /\b(my|your|our)\s+$/i.exec(lead);
      if (negated(lead.slice(0, prefix?.index ?? lead.length))) continue;
      const suffix = dead || /^\s+(?:from (?:giving|delivering) )?(check|mate|push|advance)\b/i.exec(tail);
      const effect = illegal || (stop && /push|advance/i.test(suffix?.[1] || '')) || /possible|legal|available/i.test(dead?.[2] || '') ? 'illegal'
        : /check|mate/i.test(suffix?.[1] || '') ? suffix[1].toLowerCase() : null;
      const who = /^(my|your|our)$/i.test(prefix?.[1]) ? owner(prefix[1], voss) : null;
      // A capture-promotion without a named piece denotes all legal promotions.
      if (/^[a-h]x[a-h][18]$/.test(t.token) && /^\s*(?:,\s*)?(?:and )?(?:promot(?:e|es|ing|ion)|queening)\b/i.test(tail)) {
        const choices = /^(?:\s*,?\s*(?:and )?queening)/i.test(tail) ? 'Q' : 'QRBN';
        const outcomes = [...choices].map(piece => stopped(h, t.token + '=' + piece, who, 'illegal'));
        add(t.raw, h, { ...(outcomes.find(r => !r.ok) || outcomes[0]), span: [start, end] });
      } else {
        // Phrase receipts deliberately overlap the SAN. The renderer
        // reserves standalone reply spans for the proposed move itself.
        add((prefix?.[0] || '') + t.raw + (suffix?.[0] || ''), h, stopped(h, t.token, who, effect, true));
      }
      continue;
    }
    if (move) {
      h = move;
      if (t.numbered) cited.push(h);
    }
    const forced = FORCED.exec(tail), must = MUST.exec(lead);
    if ((forced || must) && (!written || h) && !negated(lead.slice(0, must?.index ?? lead.length))) {
      add((must?.[0] || '') + t.raw + (forced?.[0] || ''), h, forcedReply(h, t.token));
    }
  }
  // Same lost threshold as verify-engine. Compare the best available
  // defence with the played move, never the final score of the game.
  const loss = /\b(?:(each|both)(?: one| of them)? )?cost(?:s)? you the game(?: outright)?\b/i.exec(text);
  if (loss && !negated(text.slice(0, loss.index))) {
    for (const move of loss[1] && cited.length ? cited : [h]) {
      if (move?.bestCpHuman == null || move.playedCpHuman == null) continue;
      const turned = move.bestCpHuman > -300 && move.playedCpHuman <= -300;
      add(loss[0], move, result(turned, turned ? 'lost only after the move' : 'no transition to a lost position'));
    }
  }
  for (const m of text.matchAll(/\b(?:defended|answered|parried|stopped|neutralized)\b[^.;!?]{0,50}\bthreats?\b[^.;!?]{0,25}\bpl(?:y|ies)\s+((?:\d+(?:,\s*| and )?)+)/gi)) {
    for (const p of m[1].match(/\d+/g)) {
      const move = at(+p);
      add('threat at ply ' + p, move, stopped(move, move?.threat, voss));
    }
  }
  // An earlier citation can explain how we got here. An explicit return
  // to the present belongs to the current turn, not that earlier move.
  if (!written && /\b(?:so|but|and) now\b/i.test(text) && history.length) h = history.at(-1);
  evaluationEvents(text, { engine, history, refs: resolved.refs, voss, add });
  historyChecks(text, { history, h, voss, engine, previous, links, refs: resolved.refs, stopped, add,
    recorded: token => resolveMove(token, history)?.move });
  // Coordinated relations already have a subject, object and position.
  // Re-reading the same words on the recorded board can contradict
  // (or duplicate) the proof from a proposed capture.
  let staticText = text;
  for (const [a, b] of relations) {
    staticText = staticText.slice(0, a) + ' '.repeat(b - a) + staticText.slice(b);
  }
  if (h?.fenAfter) boardClaims(staticText, h, voss, add, positions.board, counts);
  // The linked field remains the reference for "now" and "just".
  const current = written && subject && !/\b(?:now|just)\b/i.test(text) ? subject : present;
  let anchor = written ? linked ?? h : current;
  if (written && (/\bjust played\b/i.test(text) || hasPresentLocation(text))) anchor = present;
  checks.push(...squares);
  if (!anchor && written) {
    // A source square can identify an arrival even without a review link.
    const source = /\b(my|your) (queen|rook|bishop|knight|pawn|king) on ([a-h][1-8]) (?:guards|eyes|covers|attacks|defends)\b/i.exec(text);
    if (source) {
      const arrivals = history.filter(turn => turn.color === owner(source[1], voss) &&
        turn.uci?.slice(2, 4) === source[3] && turn.fenAfter && positions.board(turn.fenAfter).get(source[3])?.type === types[source[2].toLowerCase()]);
      if (arrivals.length === 1) anchor = arrivals[0];
    }
  }
  datedEvents(text, history, resolved.refs, voss, positions, add, anchor ?? subject);
  tradeEvents(text, anchor ?? subject, history, resolved.refs, voss, positions, add);
  // A field link is a default. An explicit board within that field has
  // its own scope, including in speech and when multiple dates are cited.
  // Past-tense hanging claims have a separate history check. Only date
  // the present-tense square predicate handled by positionEvents here.
  const dated = /\b(?:pinned|is(?:n['’]t)? (?:(?:now|also|still|not) )*hanging|attacks [a-h][1-8] from|can play \S+ (?:right )?now)\b/i.test(text);
  const dates = dated ? [...text.matchAll(positionDate)] : [];
  const fallback = written && /\bcan play \S+ (?:right )?now\b/i.test(text) ? present : anchor ?? subject;
  if (!dates.length) {
    if (!fallback && /\b(?:still|stays|remains|no longer) (?:not )?(?:(?:absolutely|relatively) )?pinned\b/i.test(text)) {
      add(text, null, { ok: false, why: 'no transition for persistent pin' });
    }
    positionEvents(text, fallback, voss, positions, add, proposals, history);
  } else {
    // A denial immediately introducing the date belongs to that clause.
    // Preserve its source offset without importing a previous predicate.
    const starts = dates.map(date => proposition(text, date).claim.index);
    const prefix = text.slice(0, starts[0]);
    if (prefix.trim()) positionEvents(prefix, fallback, voss, positions, add, proposals, history);
    for (const [i, date] of dates.entries()) {
      const [, san, unit, number] = date;
      const candidates = history.filter(t => san ? (t.label === san || norm(t.label) === san)
        : /^ply$/i.test(unit) ? t.ply === +number : t.num === +number);
      const turn = candidates.length === 1 ? candidates[0] : candidates.find(t => t === fallback);
      const clause = ' '.repeat(starts[i]) + text.slice(starts[i], starts[i + 1]);
      if (turn?.fenAfter) {
        positionEvents(clause, turn, voss, positions, add, undefined, history, true);
        continue;
      }
      // An unqualified move number covers both halves. Unless a link
      // disambiguates, only certify predicates supported on both boards.
      if (candidates.length === 2 && candidates.every(h => h.fenAfter) && /^move$/i.test(unit)) {
        const views = candidates.map(t => {
          const results = [];
          positionEvents(clause, t, voss, positions, (token, _, proof) => results.push({ token, proof }), undefined, history, true);
          return results;
        });
        if (views[0].length && views.every(view => view.every(c => c.proof.ok))) {
          for (const { token, proof } of views[0]) add(token, null, { ...proof, via: 'both positions on move ' + number });
          continue;
        }
      }
      add(date[0], null, { ok: false, span: [date.index, date.index + date[0].length], why: 'missing or ambiguous board' });
    }
  }
  if (anchor) positionFacts(staticText, anchor, voss, positions, add, resolved.refs, previous, checks);
  // A linked or dated board is needed for these present-tense facts.
  // A different position somewhere in the game cannot prove "just".
  const lost = /\bjust lost its (?:last|only) (?:friend|defender|guard|protector)\b/i.exec(text);
  if (lost && /\bpawn\b/i.test(text) && !checks.some(c => c.span && c.span[0] <= lost.index && c.span[1] > lost.index)) {
    add(lost[0], anchor, { ok: false, why: 'missing pawn or turn for lost protection' });
  }
  if (!anchor && needsAdjacencyBoard(text)) {
    add(text, null, { ok: false, why: 'no board for the referenced piece' });
  } else if (!dates.length && !fallback && written && history.length && /\b(?:pinned|hanging|occupies|stands on|sits on|now sits on|is (?:on|at)|only escapes|defended by|attacks [a-h][1-8] from|cannot take|can play \S+ (?:right )?now|ahead by \d+ points|doubled|right next to|last pawn beside|up for a pawn|lost (?:its (?:last|only)|every|all)|(?:block|meet) (?:the|my|your) check with)\b/i.test(text)) {
    // Undated summaries have no unique board. Reject a relation that
    // never existed, but don't present an arbitrary turn as evidence.
    let failed;
    for (const turn of history) {
      if (!turn.fenAfter) continue;
      const failures = [];
      for (const inspect of [positionEvents, positionFacts]) inspect(text, turn, voss, positions, (token, _, check) => {
        if (!check.ok) failures.push({ token, check });
      });
      failed = failures;
      if (!failed.length) break;
    }
    // Possibility is not proof. No success receipt without a known board.
    for (const { token, check } of failed || []) add(token, null, { ...check, why: 'no common matching position in the game' });
  }
  movementChecks(text, history, current, voss, resolved.refs, add, links);
  identityChecks(text, history, h, voss, add, positions.board, resolved.refs, written && !linked && /\bretire[sd] with\b/i.test(text) ? undefined : linked ?? current, previous);
  pathChecks(text, history, h, voss, add, written ? subject?.ply : undefined);
  if (h?.fenAfter) {
    positionChecks(text, h, voss, add, history, positions.board, h === history.at(-1) ? lines : []);
    balanceChecks(text, h, voss, add);
  }
  return checks;
}

// For a stated present balance, the board before a capture cannot
// substitute for the resulting board. Keep loose, unquantified claims
// with the general material verifier.
function balanceChecks(text, h, voss, add) {
  if (!voss) return;
  for (const m of text.matchAll(/\b(I'm|I am|you're|you are) (?:now |still )?(?:a|one) (?:whole|full) (?:minor )?piece (up|ahead|down|behind)(?: for (?:a|one) pawn)?\b/gi)) {
    if (/\b(?:if|when|once|unless)\b[^,;]*$/i.test(text.slice(0, m.index))) continue;
    const color = /^you/i.test(m[1]) ? other(voss) : voss;
    const ahead = /up|ahead/i.test(m[2]) ? color : other(color);
    const board = parseFen(h.fenAfter).board;
    const balance = pieces => board.reduce((n, p) => n + (p && pieces.includes(p.t) ? (p.c === ahead ? 1 : -1) : 0), 0);
    const pawns = balance('p');
    const ok = balance('nb') === 1 && !balance('r') && !balance('q') &&
      (/ for /i.test(m[0]) ? pawns === -1 : pawns >= 0);
    add(m[0], h, result(ok, ok ? 'piece and pawn counts after the move' : 'different material balance after the move'));
  }
}

// A king can be boxed in even with one legal step if the recorded
// continuation forces that step and immediately mates. Never search for it.
function forcedMate(fen, lines) {
  return lines.some(line => {
    if (!line?.[2]?.endsWith('#')) return false;
    try {
      const board = new Chess(fen);
      board.move(line[0]);
      if (!board.inCheck() || board.moves().length !== 1) return false;
      board.move(line[1]);
      board.move(line[2]);
      return board.isCheckmate();
    } catch { return false; }
  });
}

function positionChecks(text, h, voss, add, history, boardAt, lines) {
  const to = h.uci?.slice(2, 4);
  for (const m of text.matchAll(/\b(you|I) had a free (?:bite|shot|capture) (?:at|on) (my|your|the) cent(?:er|re)\b/gi)) {
    if (!h.fenBefore) continue;
    const free = actorColor(m[1], voss) === h.color && (!owner(m[2], voss) || owner(m[2], voss) !== h.color) &&
      boardAt(h.fenBefore).moves({ verbose: true }).find(r => r.captured && /^[de][45]$/.test(r.to) &&
        !boardAt(r.after).moves({ verbose: true }).some(back => back.captured && back.to === r.to));
    add(m[0], h, { kind: 'free capture', ...result(!!free, free ? free.san + ' without recapture' : 'no free central capture') });
  }
  if (!to || !/\b(?:knight|bishop|rook|queen|king|pawn|defender|guard|protector|doubly|triply|swap|trade|exchange)\b/i.test(text)) return;
  const board = boardAt(h.fenAfter);
  const from = h.uci.slice(0, 2);
  for (const m of text.matchAll(/\b(my|your) (queen|king|knight|rook|bishop|pawn) on ([a-h][1-8]) (?:finally|now) (?:has|gets|gained) (a|another|its first) (?:defender|guard|bodyguard|protector)\b/gi)) {
    if (!voss || !h.fenBefore) continue;
    const color = owner(m[1], voss), sq = m[3];
    const before = boardAt(h.fenBefore).attackers(sq, color).length;
    const after = board.attackers(sq, color).length;
    const first = !/another/i.test(m[4]) && /finally|first/i.test(m[0]);
    const ok = board.get(sq)?.type === types[m[2].toLowerCase()] && board.get(sq)?.color === color &&
      (first ? !before && after > 0 : /another/i.test(m[4]) ? before > 0 && after > before : after > 0);
    add(m[0], h, result(ok, before + ' defenders before, ' + after + ' after'));
  }
  // Only an explicit landing names the last mover. A static relation
  // can involve two other pieces, even two pieces of the same side.
  for (const m of text.matchAll(/\b(my|your) (queen|king|knight|rook|bishop|pawn)(?: on ([a-h][1-8]))? (is|was|sits|sat|(?:takes [^,;.!?]{1,32} and )?(?:parks?|parked|lands?|landed|moves?|moved|steps?|stepped)) (?:right )?(?:next to|beside|adjacent to) (yours|mine|my|your)(?: (queen|king|rook|bishop|knight|pawn))?(?: on ([a-h][1-8]))?\b/gi)) {
    if (!voss) continue;
    const landing = !/^(is|was|sits|sat)$/i.test(m[4]);
    const squares = (side, name, sq) => board.findPiece({ color: /^your/i.test(side) ? other(voss) : voss, type: types[name.toLowerCase()] })
      .filter(s => !sq || s === sq);
    const subjects = squares(m[1], m[2], m[3]).filter(s => !landing || s === to);
    const neighbors = squares(m[5], m[6] || m[2], m[7]);
    const adjacent = subjects.some(a => neighbors.some(b =>
      Math.max(Math.abs(a.charCodeAt(0) - b.charCodeAt(0)), Math.abs(a[1] - b[1])) === 1));
    add(m[0], h, { ...result(adjacent, adjacent ? 'adjacent on the cited board' : 'no such adjacent pieces'),
      span: [m.index, m.index + m[0].length] });
  }
  for (const m of text.matchAll(/\b(my|your) (knight|bishop|rook|queen|pawn)'s (?:glare|attack|pressure) (?:at|on) ([a-h][1-8]) (?:just |now )?(?:lost its bite|was neutralized)\b/gi)) {
    if (!voss || !h.fenBefore) continue;
    const color = owner(m[1], voss), fen = nullMoveFen(h.fenBefore);
    const captures = f => f && boardAt(f).moves({ piece: types[m[2].toLowerCase()], verbose: true })
      .filter(r => r.color === color && r.to === m[3] && r.captured && !losesMaterial(r));
    const ok = !!captures(fen)?.length && !captures(h.fenAfter).length;
    add(m[0], h, result(ok, ok ? 'capture no longer sound' : 'no change from a sound capture'));
  }
  for (const m of text.matchAll(/\b(?:last|only) (?:guard|defender|protector) (?:of|on|for) ([a-h][1-8]) (?:is |was |now )*(?:gone|lost|removed)\b/gi)) {
    const color = board.get(m[1])?.color || board.turn();
    const before = boardAt(h.fenBefore).attackers(m[1], color);
    const after = board.attackers(m[1], color);
    add(m[0], h, result(before.length === 1 && !after.length, after.length ? 'still defended by ' + after.join(', ') : before.length === 1 ? 'last defender removed' : 'no sole defender before the move'));
  }
  for (const m of text.matchAll(/\b([a-h][1-8]) (?:is |now )*(doubly|triply) (?:covered|protected|defended|guarded)\b/gi)) {
    const n = board.attackers(m[1], board.get(m[1])?.color || h.color).length;
    add(m[0], h, result(n === (/doubly/i.test(m[2]) ? 2 : 3), n + ' defenders on the board'));
  }
  for (const m of text.matchAll(/\b(?:the|my|your) (queen|bishop|knight|rook|king|pawn) finally (?:props up|defends|covers|guards|protects) ([a-h][1-8])\b/gi)) {
    const added = board.get(to)?.type === types[m[1].toLowerCase()] && board.attackers(m[2], h.color).includes(to)
      && !boardAt(h.fenBefore).attackers(m[2], h.color).includes(from);
    add(m[0], h, result(added, added ? 'new defence by the moved piece' : 'no new defence by the moved piece'));
  }
  const piece = (sq, name, who) => {
    const p = board.get(sq);
    return p?.type === types[name.toLowerCase()] && (!who || p.color === who);
  };
  for (const m of text.matchAll(/\b(?:(my|your) )?(knight|bishop|queen|rook|king|pawn) on ([a-h][1-8]) (?:(?:is|was|looks) (?:stuck|trapped|stranded|boxed in)|(?:has |just |now )*(?:lost|ran out of|is out of) (?:all |its |his |her |the |safe )*(?:exits?|escapes?|retreats?|squares?|ways? out))\b/gi)) {
    const sq = m[3], p = board.get(sq);
    const fen = p && board.turn() !== p.color ? nullMoveFen(h.fenAfter) : h.fenAfter;
    if (!fen) continue;
    if (p?.type === 'k' && p.color !== board.turn() && /boxed in/i.test(m[0]) &&
        piece(sq, m[2], owner(m[1], voss)) && forcedMate(h.fenAfter, lines)) {
      add(m[0], h, { ok: true, via: 'forced mate on the recorded line', forcedMate: true, span: [m.index, m.index + m[0].length] });
      continue;
    }
    const escape = boardAt(fen).moves({ square: sq, verbose: true }).find(m => !losesMaterial(m));
    add(m[0], h, result(piece(sq, m[2], owner(m[1], voss)) && !escape, escape ? escape.san + ' is available' : 'no safe legal exit'));
  }
  // A single safe non-capturing retreat disproves a forced exchange.
  // Its absence does not prove the loss (there may be other defences).
  for (const m of text.matchAll(/\b(?:take|capture|swap) (?:it|that) or (?:you )?lose (?:the|your) (knight|bishop|queen|rook)\b/gi)) {
    const targets = board.findPiece({ type: types[m[1].toLowerCase()], color: board.turn() })
      .filter(sq => board.attackers(sq, h.color).includes(to));
    if (targets.length !== 1) continue;
    const escape = board.moves({ square: targets[0], verbose: true }).find(r => !r.captured && !losesMaterial(r));
    if (escape) add(m[0], h, result(false, escape.san + ' escapes without taking'));
  }
  // A clear ray today does not establish continuous pressure. Walk back
  // only as far as the last arrival of this piece on the named square.
  for (const m of text.matchAll(/\b(my|your) ([a-h][1-8]) (bishop|rook|queen|knight) (?:has been |was )?(?:staring (?:down the (?:long )?diagonal )?at|watching|attacking|covering) ([a-h][1-8]) (?:all along|the whole time|throughout)\b/gi)) {
    const sq = m[2], color = owner(m[1], voss);
    let holds = piece(sq, m[3], color) && history.includes(h);
    for (let i = history.indexOf(h); holds && i >= 0; i--) {
      const step = history[i];
      holds = step.fenAfter && boardAt(step.fenAfter).attackers(m[4], board.get(sq).color).includes(sq);
      if (step.uci?.slice(2, 4) === sq) break;
      if (i === 0 && holds) holds = step.fenBefore && boardAt(step.fenBefore).attackers(m[4], board.get(sq).color).includes(sq);
    }
    add(m[0], h, result(!!holds, holds ? 'continuous attack since arrival' : 'attack not continuous'));
  }
  for (const m of text.matchAll(/\b(corner|square|[a-h][1-8]) (?:that )?(my|your) ([a-h][1-8]) (bishop|rook|knight|pawn|queen|king) (?:already |still |now )*(?:watches|covers|attacks|controls|guards|eyes)\b/gi)) {
    const target = /corner|square/i.test(m[1]) ? to : m[1];
    const corner = !/corner/i.test(m[1]) || /^[ah][18]$/.test(to);
    const from = m[3];
    const hits = corner && piece(from, m[4], owner(m[2], voss)) && board.attackers(target, board.get(from).color).includes(from);
    add(m[0], h, result(hits, hits ? 'attack on the destination' : 'piece does not attack ' + target));
  }
  for (const m of text.matchAll(/\b(rook|bishop|knight|queen) (?:to|on) (?:the )?([a-h]-file|[a-h][1-8]),? (?:now )?(?:staring (?:down|at)|eyeing|watching|attacking|targeting) (my|your) (rook|bishop|knight|queen|king|pawn) on ([a-h][1-8])\b/gi)) {
    const location = m[2].endsWith('-file') ? to[0] === m[2][0] : to === m[2];
    const hits = location && piece(to, m[1], h.color) && piece(m[5], m[4], owner(m[3], voss)) && board.attackers(m[5], h.color).includes(to);
    add(m[0], h, result(hits, hits ? 'open attack from the moved piece' : 'no attack from ' + to));
  }
  for (const m of text.matchAll(/\b(?:offer(?:s|ed|ing)? (?:to |a )?(?:trade|swap|exchange) (?:with|for) (my|your|the) (bishop|knight|rook|queen|pawn) on ([a-h][1-8]))|^(?:you (?:can|may|could) (?:now )?)?(?:swap|trade|exchange) (?:it|them|off)\b/gi)) {
    if (negated(text.slice(0, m.index))) continue;
    const exchange = board.moves({ verbose: true }).some(r => r.to === to && r.captured &&
      (m[3] ? r.from === m[3] && piece(r.from, m[2], m[1] === 'the' ? null : owner(m[1], voss)) : r.piece === r.captured) &&
      boardAt(r.after).moves({ verbose: true }).some(back => back.to === to && back.captured));
    add(m[0], h, result(exchange, exchange ? 'legal capture and recapture on ' + to : 'no legal exchange on ' + to));
  }
}

// Historical tallies use the same local test as a single cited defense.
export { threatOutcome };
