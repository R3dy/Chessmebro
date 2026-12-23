import { piecePath } from './verify-motion.js';
import { Chess } from 'chess.js';
import { other, VALUES } from './chess/board.js';
import { actorColor, dateQualifier, positionDate } from './verify-history.js';
import { NW, OW, numOf } from './numwords.js';

const norm = san => san?.replace(/[+#!?]/g, '');
const pieces = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

// Walk back from the recapturer through adjacent time and truth modifiers.
// Each truth statement scopes over the rest of this clause. The negative
// in "can't take back without" belongs to the consequence itself.
const exposureModifier = new RegExp(
  String.raw`(?:\bit(?:\s+is|['’]s|\s+isn['’]t)\s+(?:not\s+)?(?<truth>true|false|untrue|incorrect|the case)\s+that` +
  String.raw`|(?:\b(?:(?:(?:right|just|as of|(?:right )?here and)\s+)?now|currently|as things stand|(?:right )?at (?:(?:the|this) moment|present))` +
  String.raw`|${positionDate.source}|\b(?:at|on)\s+(?:(?<side>my|your|white's|black's)\s+)?` +
  String.raw`(?:(?<unit>move|ply)\s+(?:(?<count>${NW})|(?<unknown>[\w-]+(?:\s*(?:[-–—/]|to|through|or|and)\s*${NW})?))|(?<ordinal>${OW})\s+move))` +
  String.raw`(?: (?:by|as) (?<by>white|black|me|you))?${dateQualifier.source}),?\s+(?:and\s+)?$`, 'i');

const coordinatedTime = new RegExp(String.raw`^\s+(?:at|on|after|now|currently|right|here|just now|as of now|as things stand|${NW})\b`, 'i');

// "Here" can finish the preceding action. Keep "here and now" together
// only when it introduces a clause or continues a time or truth modifier.
function modifiersOnly(text) {
  let match;
  while ((match = exposureModifier.exec(text))) text = text.slice(0, match.index);
  return !text.trim();
}

export function captureLead(prefix) {
  const clause = prefix.split(/[;!?]|\b(?:whereas|while|but)\b/i).at(-1);
  let start = 0;
  for (const join of clause.matchAll(/\band\b|(?:,|—|\bso\b)(?:\s+so)?(?=\s+(?:(?:just |right |as of )?now|currently)\b)/gi)) {
    const left = clause.slice(start, join.index);
    const right = clause.slice(join.index + join[0].length);
    // An action can itself end with several coordinated dates. The
    // next present-tense predicate still starts after the last join.
    const completed = /\b(?:I|you) (?:just |then )?(?:took|captured)\b/i.test(clause.slice(0, join.index));
    if (join[0] === ',' && !completed) continue;
    if (!completed && coordinatedTime.test(right) && modifiersOnly(left + ' ')) continue;
    const here = /\b(?:right )?here\s+$/i.exec(left);
    if (here && /^\s+now\b/i.test(right)) {
      const before = left.slice(0, here.index);
      if (modifiersOnly(before) || /,\s*$/.test(before)) continue;
    }
    start = join.index + join[0].length;
  }
  return clause.slice(start);
}

export function exposureScope(lead, index) {
  const dates = [];
  let denied = false, modifier;
  while ((modifier = exposureModifier.exec(lead.slice(0, index)))) {
    index = modifier.index;
    const [, , label, numericUnit, digits] = modifier;
    const { truth, side, by, unit, count, ordinal, unknown } = modifier.groups;
    if (label || numericUnit || unit || ordinal) {
      // Only feed a complete number to numOf. A range or malformed
      // token is an unresolved constraint, never its leading digits.
      dates.push({ label, side, by, unit: numericUnit || unit || (ordinal && 'move'),
        number: unknown ? null : numOf(digits || count || ordinal) });
    }
    if (!truth) continue;
    const negative = /\bnot\b/i.test(modifier[0]) !== /isn['’]t/i.test(modifier[0]);
    const falsehood = /^(?:false|untrue|incorrect)$/i.test(truth);
    if (negative !== falsehood) denied = !denied;
  }
  // A date cue left outside the parsed modifiers (for example a missing
  // endpoint) must not silently turn into an undated live claim.
  const incomplete = /\b(?:at|on)\s+(?:(?:my|your|white's|black's)\s+)?(?:move|ply)\b/i.exec(lead.slice(0, index));
  if (incomplete) {
    index = incomplete.index;
    while ((modifier = exposureModifier.exec(lead.slice(0, index)))) index = modifier.index;
    return { index, denied, dates: null };
  }
  return { index, denied, dates };
}

export function matchesTrigger(last, dates, ctx) {
  if (!last || !dates) return false;
  for (const { label, side, by, unit, number } of dates) {
    if ([side, by].some(w => w && actorColor(w, ctx.voss) !== last.color)) return false;
    if (label && norm(last.label) !== norm(label)) return false;
    if (unit && (/^ply$/i.test(unit) ? last.ply : last.num) !== number) return false;
  }
  return true;
}

// Validate the event independently of the proposition. A disagreeing
// record is unknown, never a counterexample to a positive claim.
function played(turn) {
  if (!turn?.fenBefore || !turn.fenAfter) return;
  try {
    const board = new Chess(turn.fenBefore);
    const num = board.moveNumber();
    const move = board.move(turn.san);
    if (turn.num === num && turn.ply === 2 * num - (move.color === 'w' ? 1 : 0) &&
        norm(turn.label) === num + (move.color === 'w' ? '.' : '...') + norm(move.san) &&
        move.color === turn.color && move.after === turn.fenAfter && move.lan === turn.uci &&
        norm(move.san) === turn.san && (!turn.recordedSan || move.san === turn.recordedSan) &&
        (turn.captured === undefined || turn.captured === (move.captured ?? null))) return move;
  } catch { /* illegal or incomplete record */ }
}

function unique(history, ply) {
  const turns = history.filter(h => h.ply === ply);
  return turns.length === 1 ? turns[0] : undefined;
}

function reply({ history, voss, links, fens }, dates, trigger, actor) {
  if (!dates || trigger && links?.length > 1) return;
  let ply = trigger ? (links?.length ? links[0].ply : history.at(-1)?.ply) : undefined;
  for (const { label } of dates) {
    if (!label) continue;
    const matches = history.filter(h => norm(h.label) === norm(label));
    if (matches.length !== 1) return;
    const next = matches[0].ply + 1;
    if (ply != null && ply !== next) return;
    ply = next;
  }
  const constraints = dates.filter(d => !d.label);
  if (ply == null) {
    const matches = history.filter(h => h.color === actor && matchesTrigger(h, constraints, { voss }));
    if (matches.length !== 1) return;
    ply = matches[0].ply;
  }
  const turn = unique(history, ply);
  if (!matchesTrigger(turn, constraints, { voss })) return;
  if (turn === history.at(-1) && fens.length && (turn.fenAfter !== fens.at(-1) ||
      (fens.length > 1 && turn.fenBefore !== fens.at(-2)))) return;
  const prior = unique(history, ply - 1);
  if (ply > 1 && (!played(prior) || prior.fenAfter !== turn.fenBefore)) return;
  const move = played(turn);
  if (move) return { turn, move };
}

const capture = /\b(I|you) (?:just |then )?(?:took|captured) (my|your) (?:(last|other) )?(?:([a-h][1-8])[- ])?(knight|bishop|rook|queen|pawn|piece)\b/gi;
const instrumentNoun = String.raw`(?:(my|your|the|an?|white['’]s|black['’]s)\s+)?(?:([a-h][1-8]?)(?:-file)?[- ])?(king|knight|bishop|rook|queen|pawn)\b`;
const captureDetail = new RegExp(
  String.raw`\s+(?:(?:(rather than|instead of|not)\s+(?:(?:with|using)\s+)?|(?:with|using)\s+|but\s+(?:(?:with|using)\s+)?)` +
  instrumentNoun + String.raw`|(?:(?:right\s+)?there\s+|right\s+)?(on|from|at)\s+([a-h][1-8])\b|for\s+(free|nothing)\b)`, 'gi');
const contrastedInstrument = new RegExp(
  String.raw`^\s+(?:(?:with|using)\s+)?${instrumentNoun}(?=\s*(?:$|[,;.!?—]|(?:on|at|from|after|for|and|but)\b))`, 'i');

// Only a contrasting instrument continues the same action across "but".
// Preserve the connector and its original offsets in the capture receipt.
function captureClause(tail) {
  for (const join of tail.matchAll(/[, ]*(?:[;!?—]|\b(?:while|whereas|but|so)\b|\band\b(?!\s+(?:on|at|after|with|using|from|for (?:free|nothing))\b)|,\s*(?:(?:right|just|as of) )?now\b)/gi)) {
    const left = tail.slice(0, join.index);
    if (/\bbut$/i.test(join[0]) && /\bnot\b/i.test(left) &&
        contrastedInstrument.test(tail.slice(join.index + join[0].length))) continue;
    return left;
  }
  return tail;
}

function actionDates(text) {
  const tail = text.replace(/^,/, ' ').replace(/(?:\s+(?:(?:right )?here|just now))?[, .]*$/i, '') + ' ';
  return { tail, ...exposureScope(tail, tail.length) };
}

// A date between details constrains the same event. Only trailing
// dates get a separate receipt. An immediate location on an instrument
// describes its source ("with the pawn on h6"). Once the source is
// given, a following location describes the victim ("from h6 on g5").
function captureDetails(rest, first, voss) {
  const details = { end: 0, dates: [], excluded: [], consistent: true };
  function bind(subject, key, value) {
    if (key in subject && subject[key] !== value) details.consistent = false;
    subject[key] = value;
  }
  if (first) bind(details, 'square', first);
  let instrument;
  for (const detail of rest.matchAll(captureDetail)) {
    const gap = rest.slice(details.end, detail.index).replace(/,?\s+and$/i, '');
    if (gap.trim()) {
      const between = actionDates(gap);
      if (!between.dates || between.tail.slice(0, between.index).trim()) details.consistent = false;
      else details.dates.push(...between.dates);
      instrument = null;
    }
    const [, excluded, owner, origin, piece, prep, square, price] = detail;
    if (piece) {
      // Contrasts constrain the same mover without asserting a second
      // instrument. Keep any source or owner with the correct alternative.
      instrument = excluded ? {} : details;
      if (excluded) details.excluded.push(instrument);
      if (owner && !/^(?:the|an?)$/i.test(owner)) bind(instrument, 'owner', actorColor(owner, voss));
      bind(instrument, 'piece', pieces[piece.toLowerCase()]);
      if (origin) bind(instrument, origin.length === 1 ? 'file' : 'source', origin);
      if (origin?.length === 2) instrument = null;
    } else {
      if (price) details.free = true;
      else if (instrument || /^from$/i.test(prep)) bind(instrument || details, 'source', square);
      else bind(details, 'square', square);
      instrument = null;
    }
    details.end = detail.index + detail[0].length;
  }
  for (const tool of [details, ...details.excluded]) {
    if (tool.source && tool.file && tool.source[0] !== tool.file) details.consistent = false;
  }
  // Never certify a prefix if a following instrument could not be parsed.
  const remaining = rest.slice(details.end);
  details.suffix = actionDates(remaining);
  if (/\b(?:with|using)\b[^.;!?]*\b(?:pawn|king|queen|bishop|rook|knight)\b/i.test(remaining)) details.consistent = false;
  return details;
}

// Price the immediate exchange on one square. Either player can stop
// trading. A line still contested at the search limit has no price.
function exchange(move, remaining, budget) {
  if (--budget.nodes < 0) return;
  const gain = VALUES[move.captured] + (move.promotion ? VALUES[move.promotion] - VALUES.p : 0);
  const board = new Chess(move.after);
  const legal = board.moves({ verbose: true });
  const replies = legal.filter(reply => reply.captured && reply.to === move.to);
  const forced = replies.length && replies.length === legal.length;
  let best = { gain: forced ? -Infinity : 0, line: [] };
  for (const reply of replies) {
    if (!remaining) return;
    const response = exchange(reply, remaining - 1, budget);
    if (!response) return;
    if (response.gain > best.gain) best = response;
  }
  return { gain: gain - best.gain, line: [move.san, ...best.line] };
}

// "For free" requires keeping the full gain. Charge direct recaptures
// and newly opened captures, not an unrelated threat that already existed.
export function captureCost(move, chargeAll = false) {
  // Evaluate the same opponent's options without carrying an en passant
  // right from the mover or attempting a null move while in check.
  const fen = move.before.split(' ');
  fen[1] = move.color === 'w' ? 'b' : 'w';
  fen[3] = '-';
  const budget = { nodes: 32 };
  let prior;
  let cost = { gain: 0, line: [] };
  const answers = new Chess(move.after).moves({ verbose: true }).filter(m => m.captured);
  // Losing the capturing piece itself already fails the direct
  // take-back criterion, even if a later move wins another piece.
  const direct = answers.find(answer => answer.to === move.to);
  if (direct) return { gain: VALUES[direct.captured], line: [direct.san] };
  for (const answer of answers) {
    prior ??= new Set(new Chess(fen.join(' ')).moves({ verbose: true }).filter(m => m.captured).map(m => m.lan));
    if (!chargeAll && prior.has(answer.lan)) continue;
    const result = exchange(answer, 3, budget);
    if (!result) return;
    if (result.gain > cost.gain) cost = result;
  }
  return cost;
}

function describesCapture(record, m, details, voss) {
  const { turn, move } = record;
  const [, who, whose, qualifier, , name] = m;
  if (!details.consistent) return;
  if (!move.captured || actorColor(who, voss) !== move.color || actorColor(whose, voss) === move.color) return false;
  const victim = name.toLowerCase();
  if (victim === 'piece' ? move.captured === 'p' : move.captured !== pieces[victim]) return false;
  if (qualifier) {
    if (/other/i.test(qualifier) || victim === 'piece') return;
    if (new Chess(turn.fenBefore).findPiece({ type: move.captured, color: actorColor(whose, voss) }).length !== 1) return false;
  }
  const square = move.isEnPassant() ? move.to[0] + move.from[1] : move.to;
  if (details.square && details.square !== square) return false;
  if (details.free) {
    const cost = captureCost(move);
    if (!cost) return;
    if (cost.gain) return false;
  }
  const matches = ({ owner, source, file, piece }) => (!owner || owner === move.color) && (!piece || move.piece === piece) &&
    (!file || move.from[0] === file) && (!source || move.from === source);
  return matches(details) && !details.excluded.some(matches);
}

// A fronted square is a capture detail only until another subject
// takes it. In "and on d8 sits my queen" it belongs to the queen.
// Resolve that placement on the board produced by the recorded reply.
const occupant = String.raw`\b(my|your|white['’]s|black['’]s)\s+(king|queen|rook|bishop|knight|pawn)\b`;
const placementLead = new RegExp(
  String.raw`^(?:(?:${positionDate.source}(?: (?:by|as) (?:white|black|me|you))?${dateQualifier.source}|(?:right )?now|currently),?\s+)+`, 'i');
const alternativeOccupant = new RegExp(String.raw`^\s+(?:instead of|rather than)\s+${occupant}`, 'i');
const posture = String.raw`(?:(?:is|isn['’]t|does|doesn['’]t)\s+)?(?:(?:not|still|now|no longer)\s+)*(?:(?:sits?|stands?|remains?)\s+)?`;
const safety = String.raw`(?:is|isn['’]t)\s+(?:(?:still|now)\s+)?(?:(?:not|no longer)\s+)?safe\b`;
const locatedSafety = new RegExp(
  String.raw`^${occupant}\s+(?:${safety}\s+(?:on|at)\s+([a-h][1-8])\b|(?:on|at)\s+([a-h][1-8])\s+${safety})`, 'i');
const placement = new RegExp(String.raw`^${occupant}\s+${posture}(?:on|at)\s+([a-h][1-8])\b`, 'i');
const inverted = new RegExp(
  String.raw`^(?:on|at)\s+([a-h][1-8])\s+(?:${posture}${occupant})` +
  String.raw`(?:\s+${safety}|\s+(?:(?:is|isn['’]t|does|doesn['’]t)\s+)?(?:(?:not|still|now|no longer)\s+)?(?:there|missing|sits?|stands?|remains?)\b)?`, 'i');

const followup = new RegExp(
  String.raw`^${instrumentNoun}(?:\s+on\s+([a-h][1-8]))?\s+` +
  String.raw`(?:(?:now|currently)\s+)?(?:can(?:not|['’]t| not)?\s+(?:now\s+)?(?:take back|recapture)|(?:has(?: not|n['’]t)? (?:now )?)?moved)\b(?! without leaving)`, 'i');

// Read the qualifiers together. A single legal move must satisfy all
// of them, even when a date separates the source from the destination.
const replyDetail = /^(?:(from|to|on|at)\s+([a-h][1-8])|(with|without)\s+check|for\s+(free|nothing))\b/i;

function followupDetails(tail, action) {
  const details = { length: 0, dates: '', unresolved: false };
  while (true) {
    const rest = tail.slice(details.length).replace(/[.!?]+$/, '') + ' ';
    const join = /^(?:,?\s+(?:and\s+)?)/i.exec(rest);
    if (!join) break;
    const body = rest.slice(join[0].length);
    // A possible reply is played one ply after the board on which
    // the opportunity exists. Leave completed events and "at" alone.
    const replyDate = action && !/moved$/i.test(action[0]) &&
      /^(after|on) ply (\d+)(?: (by|as) (white|black|me|you))?(?=[,\s])/i.exec(body);
    if (replyDate) {
      const [, when, ply, role, actor] = replyDate;
      const offset = /^on$/i.test(when) ? 1 : 0;
      // "By" identifies the mover on the cited ply. "As" always
      // identifies the player proposing the recapture.
      const acting = offset === 1 || /^as$/i.test(role);
      (details.replyDates ??= []).push({ boardPly: Number(ply) - offset, actor, acting });
      details.length += join[0].length + replyDate[0].length;
      continue;
    }
    const date = placementLead.exec(body)?.[0];
    const detail = action && replyDetail.exec(body);
    if (date) {
      details.dates += date;
      details.length += join[0].length + date.trimEnd().length;
    } else if (detail?.[4] && !/moved$/i.test(action[0])) {
      details.free = true;
      details.length += join[0].length + detail[0].length;
    } else if (detail && !detail[4]) {
      const key = detail[3] ? 'check' : /^from$/i.test(detail[1]) ? 'from' : 'to';
      const value = detail[3] ? /^with$/i.test(detail[3]) : detail[2];
      if (key in details && details[key] !== value) details.unresolved = true;
      details[key] = value;
      details.length += join[0].length + detail[0].length;
    } else {
      if (/^(?:after|at ply|on move|is|does|not|no longer|isn't|doesn't)\b/i.test(body) ||
          action && /^(?:from|to|on|at|by|as)\b/i.test(body)) details.unresolved = true;
      break;
    }
  }
  return details;
}

function followingClaim(tail) {
  for (const join of tail.matchAll(/(?:,?\s+(?:and|but|while|whereas)\s+|,\s*)/gi)) {
    const rest = tail.slice(join.index + join[0].length);
    const lead = placementLead.exec(rest)?.[0] ?? '';
    const body = rest.slice(lead.length);
    const intro = /^(leaving|with)\s+/i.exec(body)?.[0] ?? '';
    // A subject with its own predicate ends the instrument contrast.
    // Parse the action before treating a source square as a placement.
    const action = followup.exec(body);
    const boundary = join.index;
    const front = inverted.exec(body);
    const subject = body.slice(intro.length);
    const match = action ?? front ?? locatedSafety.exec(subject) ?? placement.exec(subject);
    if (!match) continue;
    // "with my pawn on h6" alone describes the instrument.
    if (/^with/i.test(intro) && !/\b(?:still|now|is)\b/i.test(match[0])) continue;
    const index = tail.length - body.length + intro.length;
    const [side, name, square] = front ? [front[2], front[3], front[1]] : [match[1], match[2], match[3] ?? match[4]];
    const alternative = !action && alternativeOccupant.exec(tail.slice(index + match[0].length));
    const token = match[0] + (alternative?.[0] ?? '');
    // An unresolved date before a comma must not become an immediate placement.
    const prior = tail.slice(0, join.index).split(/\b(?:and|but|while|whereas)\b/i).at(-1);
    const details = followupDetails(tail.slice(index + token.length), action);
    const unresolved = details.unresolved || (!lead && /^\s*(?:after|at ply|on move)\b/i.test(prior));
    const time = lead + (/\b(?:now|currently)\b/i.test(token) ? 'now ' : '') + details.dates;
    const end = index + token.length + details.length;
    return { boundary, index, token: tail.slice(index, end), action, side, name, square,
      lead: time, alternative, unresolved, details };
  }
}

// A date on the new predicate names the position itself, not the
// move preceding the capture. "Now" uses the displayed or live turn.
function followingTurn({ lead, unresolved }, record, { history, links, voss, fens }) {
  if (!record || unresolved) return;
  if (!lead) return record.turn;
  const { dates, index } = exposureScope(lead, lead.length);
  if (index || !dates) return;
  const current = /\b(?:now|currently)\b/i.test(lead);
  if (current && links?.length > 1) return;
  const displayed = links?.[0]?.ply ?? history.at(-1)?.ply;
  const candidates = history.filter(h => (!current || h.ply === displayed) && matchesTrigger(h, dates, { voss }));
  if (candidates.length !== 1) return;
  const turn = unique(history, candidates[0].ply);
  if (!played(turn)) return;
  if (turn === history.at(-1) && fens.length && turn.fenAfter !== fens.at(-1)) return;
  const prior = unique(history, turn.ply - 1);
  if (turn.ply > 1 && (!played(prior) || prior.fenAfter !== turn.fenBefore)) return;
  return turn;
}

function checkFollowup(claim, start, record, ctx, add) {
  const { index, token, action, details } = claim;
  const [, side, origin, name, square] = action;
  const turn = followingTurn(claim, record, ctx);
  const dated = turn && !details.replyDates?.some(({ boardPly, actor, acting }) =>
    boardPly !== turn.ply || actor && actorColor(actor, ctx.voss) !== (acting ? other(turn.color) : turn.color));
  const board = dated ? new Chess(turn.fenAfter) : null;
  const color = /^(?:my|your|white|black)/i.test(side) ? actorColor(side, ctx.voss) : board?.turn();
  const candidates = board?.findPiece({ color, type: pieces[name.toLowerCase()] })
    .filter(sq => (!origin || sq.startsWith(origin)) && (!square || sq === square));
  const matches = move => (!details.from || details.from === move.from) &&
    (!details.to || details.to === move.to) &&
    (details.check === undefined || details.check === /[+#]$/.test(move.san));
  const denied = /\b(?:cannot|not)\b|n['’]t\b/i.test(token);
  let ok = false, via;
  if (candidates?.length && /moved$/i.test(action[0])) {
    // A later move in the review cannot change the piece's history here.
    const past = ctx.history.slice(0, turn.ply);
    if (past.length === turn.ply && past.every((h, i) => h.ply === i + 1 && played(h) &&
        (!i || h.fenBefore === past[i - 1].fenAfter))) {
      ok = candidates.every(sq => piecePath(past, sq, color).some(({ h }) => matches(played(h))) !== denied);
      via = 'game record';
    }
  } else if (candidates?.length && turn === record.turn && record.move.captured && board.turn() === color) {
    const replies = board.moves({ verbose: true }).filter(m => candidates.includes(m.from) &&
      m.to === record.move.to && m.captured && matches(m));
    const costs = details.free ? replies.map(r => captureCost(r)) : [];
    const reply = replies.find((_, i) => !details.free || costs[i]?.gain === 0);
    if (reply || costs.every(Boolean)) {
      ok = !!reply !== denied;
      if (reply) via = reply.san;
      else if (costs.length) {
        const best = costs.reduce((i, c, j) => c.gain < costs[i].gain ? j : i, 0);
        via = replies[best].san + ' allows ' + costs[best].line.join(' ');
      } else via = 'no matching legal recapture';
    }
  }
  add(token, turn, { ok, span: [start + index, start + index + token.length], captureFollowup: true, pricedCapture: details.free,
    ...(ok ? { via } : { why: via || 'unsupported action after capture' }) });
}

function checkPlacement(claim, start, record, ctx, add) {
  const { index, token, side, name, square, alternative } = claim;
  const turn = followingTurn(claim, record, ctx);
  const board = turn && new Chess(turn.fenAfter);
  const piece = board?.get(square);
  const matches = (piece, side, name) => piece?.type === pieces[name.toLowerCase()] && piece.color === actorColor(side, ctx.voss);
  const absent = /\b(?:no longer|missing)\b/i.test(token);
  const denied = /\bnot\b|n['’]t\b/i.test(token);
  // "Not safe" denies safety, never the identity of the occupant.
  const safetyClaim = /\bsafe\b/i.test(token);
  const negative = absent !== denied;
  const expected = safetyClaim || !negative;
  const ok = !!board && !!ctx.voss && matches(piece, side, name) === expected &&
    (!alternative || !matches(piece, alternative[1], alternative[2])) &&
    (!safetyClaim || board.isAttacked(square, piece.color === 'w' ? 'b' : 'w') === negative);
  const via = safetyClaim ? (negative ? 'attacked' : 'unattacked') + ' occupant of ' + square : 'occupant of ' + square;
  add(token, turn, { ok, span: [start + index, start + index + token.length], capturePosition: true,
    ...(ok ? { via } : { why: 'unsupported placement after capture' }) });
}

// A delayed take-back after an explicit reply has a different board
// from the immediate opportunity. Follow the victim through that reply.
function immediateReply(text, ctx, displayed, add) {
  const m = /^(?:if (I|you) play ([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?), (?:then )?)?(my|your) (pawn|bishop|knight|rook|queen|king) can(not|['’]t| not| no longer)? (?:now |immediately )?(?:recapture|take back) on ([a-h][1-8])(?: (?:right )?now| immediately)?[.!]?$/i.exec(text);
  if (!m) return;
  const last = played(displayed);
  const color = actorColor(m[3], ctx.voss), piece = pieces[m[4].toLowerCase()];
  const available = fen => new Chess(fen).moves({ verbose: true }).find(r =>
    r.to === m[6] && r.captured && r.color === color && r.piece === piece);
  const victim = move => move?.captured && move.to === m[6] && move.color !== color;
  const prior = last && played(unique(ctx.history, displayed.ply - 1));
  const delayed = m[1] || /longer/i.test(m[5]);
  const capture = delayed ? prior : last;
  const joined = last && (!delayed || prior && prior.after === last.before && last.from !== m[6] && last.to !== m[6]);
  const branch = m[1] && last && new Chess(last.after).moves({ verbose: true }).find(r =>
    r.color === actorColor(m[1], ctx.voss) && (r.san === m[2] || norm(r.san) === m[2]));
  const known = color && joined && victim(capture) && (!m[1] || branch) && (!delayed || available(prior.after));
  const reply = known && (!branch || branch.from !== m[6]) && available(branch?.after ?? last.after);
  const ok = !!known && !!reply !== !!m[5];
  const via = ok ? [displayed.label, branch?.san, reply?.san || 'no legal recapture'].filter(Boolean).join(' ') : null;
  add(text, displayed, { ok, captureFollowup: true, span: [0, text.length], via });
}

export function recordedCaptures(text, ctx, add) {
  const { voss } = ctx;
  const displayed = ctx.links?.length === 1 ? unique(ctx.history, ctx.links[0].ply) : !ctx.links?.length && ctx.history.at(-1);
  // The grammatical subject can be the capturing piece. Its location
  // belongs to the before board, the victim's location to the capture.
  for (const m of text.matchAll(/\b(my|your) (pawn|bishop|knight|rook|queen|king) (?:on|from) ([a-h][1-8]) (?:took|captured) (my|your) (pawn|knight|bishop|queen|rook) on ([a-h][1-8])\b/gi)) {
    const { dates, denied } = exposureScope(text.slice(0, m.index), m.index);
    const record = reply(ctx, dates, !dates?.length, actorColor(m[1], voss));
    const move = record?.move;
    const ok = !!move && !denied && move.from === m[3] && move.piece === pieces[m[2].toLowerCase()] &&
      move.color === actorColor(m[1], voss) && actorColor(m[4], voss) !== move.color &&
      move.captured === pieces[m[5].toLowerCase()] && move.to === m[6];
    add(m[0], record?.turn, { ok, span: [m.index, m.index + m[0].length], via: ok ? record.turn.label : null });
  }
  immediateReply(text, ctx, displayed, add);
  for (const m of text.matchAll(capture)) {
    const start = m.index;
    const nounEnd = start + m[0].length;
    const lead = text.slice(0, start).split(/[;!?]|\b(?:while|whereas|but)\b/i).at(-1);
    const scope = exposureScope(lead, lead.length);
    // Both claims must use the same boundary. In "at ply N and at
    // move M, your pawn can't take back", M introduces the warning.
    const rest = text.slice(nounEnd);
    const warning = /\b(?:cannot|can not|can['’]t) take back without leaving\b/i.exec(rest);
    const recapture = warning && !/[;!?]/.test(rest.slice(0, warning.index));
    const prefixEnd = recapture ? nounEnd + warning.index : text.length;
    const boundary = recapture ? prefixEnd - captureLead(text.slice(0, prefixEnd)).length : text.length;
    // Keep coordinated details in this action up to the next predicate.
    const tail = text.slice(nounEnd, boundary);
    let following = followingClaim(tail.split(/[;!?—]/, 1)[0]);
    const clause = captureClause(tail.slice(0, following?.boundary));
    const details = captureDetails(clause, m[4], voss);
    const { suffix } = details;
    const end = nounEnd + details.end;
    const dates = scope.dates && suffix.dates && scope.dates.concat(details.dates, suffix.dates);
    // In an undated capture/reply pair both verbs belong to the
    // displayed turn. Do not search backwards for a convenient capture.
    const immediate = !dates?.length && following?.action && !/moved$/i.test(following.action[0]);
    if (!recapture && !immediate && dates?.length === 0) continue;
    const record = reply(ctx, dates, recapture || immediate, actorColor(m[1], voss));
    const match = record && voss && describesCapture(record, m, details, voss);
    const ok = typeof match === 'boolean' && match !== scope.denied;
    const from = scope.denied || scope.dates?.some(d => !d.label) ? start - lead.length + scope.index : start;
    const dateEnd = suffix.dates?.length === 0 ? end : end + suffix.tail.trimEnd().length;
    const span = [from, scope.denied ? dateEnd : end];
    add(text.slice(...span), record?.turn, { ok, span, captureSpan: [start, end], pricedCapture: details.free,
      ...(ok ? { via: 'game record' } : { why: record ? 'capture does not match reply' : 'unverified reply' }) });
    if (!scope.denied && dateEnd > end) {
      const span = [end + suffix.index, dateEnd];
      add(text.slice(...span), record?.turn, { kind: 'capture date', span, ok: !!record, via: record?.turn.label ?? null });
    }
    let offset = 0;
    while (following) {
      const check = following.action ? checkFollowup : checkPlacement;
      check(following, nounEnd + offset, record, ctx, add);
      offset += following.index + following.token.length;
      following = followingClaim(tail.slice(offset).split(/[;!?—]/, 1)[0]);
    }
  }
}
