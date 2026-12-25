// Current-game claims whose evidence spans multiple moves, or whose named
// pieces must be located on the resulting board of the cited move.
import { Chess } from 'chess.js';
import { nullMoveFen, other, parseFen, pinsAgainst } from './chess/board.js';
import { numOf, NW, OW } from './numwords.js';

const types = { knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k', pawn: 'p' };
const type = name => types[name.toLowerCase()];
const side = (name, voss) => !/^(my|your)$/i.test(name) || !voss ? null : /^your$/i.test(name) ? other(voss) : voss;
const norm = san => san?.replace(/[+#!?]/g, '');
const from = m => m?.uci?.slice(0, 2);
const to = m => m?.uci?.slice(2, 4);
const evidence = (ok, detail) => ok ? { ok: true, via: detail } : { ok: false, via: null, why: detail };
const moved = m => m?.fenBefore && from(m) && new Chess(m.fenBefore).get(from(m))?.type;
const hypothetical = lead => /\b(?:if|could|would|might|never|not|don't|didn't)\b[^,;.!?]{0,35}$/i.test(lead);

// Keep the same introductory date (including its modifiers) when splitting
// boards and when attaching a governing denial to the following predicate.
export const positionDate = /\b(?:(?:right|immediately|even|just|directly)\s+)*(?:after (\d+\.(?:\.\.)?(?:O-O(?:-O)?|[KQRBN]?[a-h1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?)|(?:at|on) (ply|move) (\d+))(?=[\s,])/gi;
export const dateQualifier = /(?:,?\s+in (?:our game|this (?:position|game)|the game))?(?:,\s*however)?/;
const denialPrefix = new RegExp(
  String.raw`\bit( is|['’]s| isn['’]t) (?:(?:certainly|definitely|simply|clearly) )?(not )?(false|untrue|incorrect|wrong|true|correct) that,?\s+` +
  String.raw`(?:${positionDate.source}${dateQualifier.source},?\s+)?(?:the )?$`, 'i');

// Include the outer denial in the receipt, even across an introductory
// date. Callers must establish evidence before testing either polarity.
export function proposition(text, match, negative = false) {
  const prefix = denialPrefix.exec(text.slice(0, match.index));
  if (!prefix) return { claim: match, denied: negative };
  const negated = /isn['’]t/i.test(prefix[1]) !== !!prefix[2];
  const inverted = /^(false|untrue|incorrect|wrong)$/i.test(prefix[3]) !== negated;
  return { claim: { index: prefix.index, 0: prefix[0] + match[0] }, denied: inverted !== negative };
}

// An order or an attack can be proved in either direction. Walk out
// through the words introducing it, preserving the original offsets.
// Other checks may only have evidence for the affirmative.
const frame = /\b(?:that said|in fact|having said that|(?:without a |no )doubt|in (?:this|our|the) (?:actual )?(?:game|position)|on this board|here|(?:right |even )?now|in reality),?\s+$/i;
const affirmative = /\b(?:remember|note|recall|notice|observe|keep in mind|do(?: not|n['’]t) forget|(?:I (?:can )?)?(?:see|confirm|know)|the (?:point|fact) is|it is clear|I have no doubt) that,?\s+$/i;
const qualifier = new RegExp(positionDate.source + String.raw`,?\s+$`, 'i');
const deny = /\b(?:I deny|it(?: is not|['’]s not| isn['’]t) the case) that,?\s+$/i;
export function assertionScope(text, match, turn, negative = false) {
  let index = match.index, denied = negative, conflict = false;
  const end = index + match[0].length;
  let lead = text.slice(0, index);
  while (lead) {
    const denial = deny.exec(lead);
    const date = qualifier.exec(lead);
    const boundary = match.boundary;
    const intro = date || denial || frame.exec(lead) || affirmative.exec(lead) ||
      (boundary && boundary.index + boundary[0].length === index && boundary);
    if (date) {
      // A qualifier locates the subject event, not the second event
      // or a later position where the predicate happens to hold.
      const [, san, unit, n] = date;
      conflict ||= san ? turn?.label !== san && norm(turn?.label) !== san
        : (/ply/i.test(unit) ? turn?.ply : turn?.num) !== Number(n);
    }
    if (intro) {
      if (denial) denied = !denied;
      index = intro.index;
    } else {
      const outer = proposition(text, { index, 0: text.slice(index, end) }, denied);
      if (outer.claim.index === index) break;
      index = outer.claim.index;
      denied = outer.denied;
    }
    lead = text.slice(0, index);
  }
  // An unresolved governing clause or qualification is not evidence
  // of either polarity. A separate earlier objection has its own scope.
  const prefix = lead.split(/;|,?\s+but\s+/i).at(-1);
  const uncertain = conflict || /\b(?:if|unless|suppose|imagine|hypothetical|would|might|could|maybe|perhaps|possibly|probably|doubt|uncertain|unsure|suspect|supposing|allegedly)\b/i.test(prefix) ||
    /\bthat(?=,|\s*$|\s+(?:before|after|in|on|at)\b)|\b(?:not|never|false|untrue|incorrect|deny|\w+n['’]t)\b/i.test(prefix);
  // Withhold the qualifier along with its predicate rather than
  // leaving an unfinished sentence when the claim is narrowed.
  if (uncertain) index = lead.length - prefix.trimStart().length;
  return { claim: { index, 0: text.slice(index, end) }, denied, uncertain };
}

export function actorColor(actor, voss) {
  if (!actor) return null;
  if (/^white/i.test(actor)) return 'w';
  if (/^black/i.test(actor)) return 'b';
  if (!voss) return null;
  return /^you/i.test(actor) ? other(voss) : voss;
}

// Parse through the verb and its annotations before deciding whether
// the loss is a subsequent action or a state of the cited board.
function lossPredicate(text, nounEnd, refs, leading) {
  const result = /^(?:'s worth of [\w -]+)? (?:is |was |has |had |already |just |now |been )*(?:gone|lost|taken|captured|fell|fallen|falls|down)\b/i.exec(text.slice(nounEnd));
  let end = nounEnd + (result?.[0].length ?? 0);
  const trailing = [];
  let time, headEnd;
  while (end < text.length) {
    const tail = text.slice(end);
    const date = /^,?\s+(?:at|on) (?:ply|move) \d+\b/i.exec(tail);
    if (date) { end += date[0].length; continue; }
    // In a completed state already dated by a leading clause, "gone
    // after X" can identify the move that caused the loss. Otherwise
    // after introduces a separate time reference, never a second SAN.
    const cause = leading && !trailing.length && /\bgone$/i.test(result?.[0]);
    const prep = /^,?\s+(?:to|with|by)\s+/i.exec(tail) || (cause && /^\s+after\s+/i.exec(tail));
    const ref = prep && refs.find(r => r.cited && r.start === end + prep[0].length);
    if (ref) {
      trailing.push(ref);
      end = ref.end;
      continue;
    }
    // The time clause can interrupt the predicate ("took A after X
    // with Y"). Resume at its end so Y still names the capture.
    if (time) break;
    time = lossTime(text, end, text.length, refs);
    if (!time) break;
    headEnd = end;
    end = time.stop;
  }
  const completed = result && /\b(?:gone|down|already|had|has)\b/i.test(result[0]);
  return { result, completed, end, headEnd: headEnd ?? end, trailing, time };
}

// Resolve citations within one event. Dates qualify that event even
// when its SAN is already unambiguous.
function citedEvent(text, start, end, citations, history, time) {
  const local = citations.filter(r => r.start >= start && r.end <= end);
  const dates = [...text.slice(start, end).matchAll(/\b(ply|move) (\d+)\b/gi)]
    .filter(d => !time || start + d.index < time.begin || start + d.index >= time.stop);
  const dated = x => dates.every(d => (/^ply$/i.test(d[1]) ? x.ply : x.num) === +d[2]);
  const matches = !local.length ? history : history.filter(x => local.every(({ t, move }) =>
    (t.numbered ? move === x : norm(t.token) === x.san) &&
    (!/[+#]$/.test(t.token) || x.label.endsWith(t.token.at(-1)))));
  const candidates = !dates.length || (local.length && matches.length === 1) ? matches : matches.filter(dated);
  const event = candidates.length === 1 ? candidates[0] : undefined;
  const begin = Math.min(end, ...local.map(r => r.start), ...dates.map(d => start + d.index));
  return { local, dates, event, dated, begin };
}

// Split the time reference before resolving the loss. A destination
// after a named piece describes its move, while bare "after g2" is SAN.
function lossTime(text, clause, limit, refs) {
  const marker = /^,?\s*(after|before)\s+/i.exec(text.slice(clause, limit));
  if (!marker) return;
  const begin = clause + marker[0].length;
  const before = /^before$/i.test(marker[1]);
  const lead = text.slice(begin, limit);
  const prose = /^(my|your|the|white's|black's) (king|queen|rook|bishop|knight|pawn) (?:went|moved|came|walked|stepped|ran|returned|landed|arrived) (?:back )?(?:to|on|at) ([a-h][1-8])\b/i.exec(lead);
  const date = /^(?:ply|move) \d+\b/i.exec(lead);
  const ref = refs.find(r => r.cited && r.start >= begin && r.end <= limit &&
    !/[,;—]|\b(?:and|but|then)\b/i.test(text.slice(begin, r.start)));
  const phrase = prose || date;
  let stop = phrase ? begin + phrase[0].length : ref?.end;
  if (!stop) return;
  stop += /^(?: (?:at|on) (?:ply|move) \d+)*/i.exec(text.slice(stop, limit))[0].length;
  const separator = /^,?\s*/.exec(text.slice(stop, limit))[0];
  return { begin, stop, start: stop + separator.length, before, prose, ref, comma: separator.startsWith(',') };
}

function timeEvent(text, time, history, voss, action) {
  const { begin, stop, prose, ref, before } = time;
  const prior = citedEvent(text, begin, stop, !prose && ref ? [ref] : [], history);
  if (prose) {
    const owner = /^the$/i.test(prose[1]) ? null : actorColor(prose[1], voss);
    // A piece can revisit the same square. Bind the nearest qualifying
    // visit on the requested side of the action in either word order.
    const matches = x => (!action || (before ? action.ply < x.ply : x.ply < action.ply)) && prior.dated(x) &&
      (!owner || x.color === owner) && to(x) === prose[3] && moved(x) === type(prose[2]);
    const event = before ? history.find(matches) : history.findLast(matches);
    return { ...prior, begin, event };
  }
  if (!prior.local.length && prior.dates.length) prior.event = before ? history.find(prior.dated) : history.findLast(prior.dated);
  return prior;
}

function ordinalCaptures(text, history, h, voss, add, refs) {
  const checked = new Set();
  let end = 0, previous;
  const ordinals = new RegExp("\\b(my|your) (" + OW + ") (rook|bishop|knight|pawn|queen)(?: on ([a-h][1-8]))?\\b", 'gi');
  for (const m of text.matchAll(ordinals)) {
    const gap = text.slice(end, m.index);
    // In "I then took", then modifies the verb, not the clause boundary.
    const join = [...gap.matchAll(/[;—]|\b(?:and|but|while|whereas|(?<!\b(?:I|you|white|black) )then)\b/gi)].at(-1);
    const clause = end + (join ? join.index + join[0].length : 0);
    if (threatObject.test(gap)) continue;
    const temporal = lossTime(text, clause, m.index, refs);
    const predicate = lossPredicate(text, m.index + m[0].length, refs, temporal);
    const citations = refs.filter(r => r.cited && r.start >= clause && r.end <= m.index &&
      (r.t.numbered || !r.t.bareSquare || /^\s+(?:had |already |took |captured )/i.test(text.slice(r.end, m.index))));
    citations.push(...predicate.trailing);
    const completed = predicate.completed || /\b(?:had (?:already )?|already )(?:lost|taken|took|captured) $/i.test(text.slice(clause, m.index));
    const victim = side(m[1], voss), piece = type(m[3]), square = m[4];
    const ordinal = numOf(m[2]);
    const taken = history.filter(x => x.color === other(victim) && x.captured === piece);
    const expected = taken[ordinal - 1];
    // A move can label its own loss ("after X you lost A") or a
    // parallel list of losses. A different move is always a time
    // reference, even if it also happened to capture a rook.
    const parallel = (previous?.direct && /^and$/i.test(join?.[0])) ||
      /^\s*,?\s*and\s+after\b/i.test(text.slice(predicate.end));
    const direct = temporal && !temporal.before && !temporal.comma && !temporal.prose &&
      expected && temporal.ref?.move === expected && !predicate.result && !completed &&
      !citations.some(r => r.start >= temporal.start) &&
      (parallel || /\blost $/i.test(text.slice(temporal.start, m.index)));
    const leading = direct ? null : temporal;
    const times = [leading, predicate.time].filter(Boolean);
    const start = leading?.start ?? clause;
    const lead = text.slice(start, m.index);
    if (hypothetical(lead)) continue;
    const verb = /\b(?:(I|you|white|black) )?(?:just |then |also |had (?:already )?|already )?(took|taken|ate|bagged|won|grabbed|captured|lost|removed|takes?|loses?|snapped up|picked off|picked up) (?:even |just )?$/i.exec(lead);
    const continued = previous && /^(and|then)$/i.test(join?.[0]) &&
      /^\s*,?\s*(?:and\s+)?$/i.test(gap.slice(0, join.index)) &&
      !/^ (?:is|was|has|can|still)\b/i.test(text.slice(m.index + m[0].length));
    if (!verb && !predicate.result && !(continued && (!lead.trim() || /^\s*(?:after|at|on|with) /i.test(lead)))) continue;

    end = predicate.end;
    const capture = citedEvent(text, start, end, citations, history, predicate.time);
    for (const ref of predicate.trailing) checked.add(ref);
    // Share the intersection of completed-state bounds, including
    // strict "before". An explicit time starts a new scope.
    const coordinated = /^and$/i.test(join?.[0]) && /^\s*,?\s*$/.test(gap.slice(0, join.index));
    const share = coordinated && !times.length && (completed || (continued && !verb && !predicate.result));
    const bounds = share && previous ? previous.bounds : [];
    const state = bounds.length > 0 || (completed && times.length > 0);
    const explicit = capture.local.length > 0 || capture.dates.some(d => /^ply$/i.test(d[1]));
    // An explicit citation is binding, even when the ordinal alone
    // would identify a real capture. Never substitute that capture for
    // a quiet move, a different victim or an unresolved citation.
    let event = explicit ? capture.event : expected;
    if (!explicit && !times.length && !state) {
      const onSquare = square && history.filter(x => to(x) === square && x.captured === piece && capture.dated(x));
      event = onSquare?.length === 1 ? onSquare[0] : h ?? taken.at(-1);
    }
    for (const time of times) {
      const prior = timeEvent(text, time, history, voss, state ? null : event);
      const move = prior.event;
      // A bare loss can describe the very move just cited. Capturing
      // actions and independently cited losses must be strictly ordered.
      const sameLoss = time === leading && !time.before && !explicit && /^los/i.test(verb?.[2]) && move === event;
      const ordered = !event || (time.before ? event.ply < move?.ply : move?.ply < event.ply);
      const valid = move && prior.dated(move) && (state || sameLoss || ordered);
      add(text.slice(prior.begin, time.stop), move, { ...evidence(valid, valid ? 'recorded ' + move.label
        : 'the specified move or date does not match the sequence'), span: [prior.begin, time.stop] });
      if (state) bounds.push({ move, through: valid ? move.ply - Number(time.before) : 0 });
    }
    const missed = bounds.find(b => !event || event.ply > b.through);

    // In "you lost X and Y" the inherited subject is still the victim.
    // A new verb or named actor can change that role.
    const loss = verb ? /^los/i.test(verb[2]) : continued && previous.loss;
    const inherit = continued && (!verb || !capture.local.some(r => r.end <= m.index));
    const actor = verb?.[1] ? actorColor(verb[1], voss) : inherit ? previous.actor : null;
    previous = { actor, loss, bounds, direct };
    const ok = event && event === expected && !missed &&
      (!square || to(event) === square) &&
      (!actor || actor === (loss ? victim : event.color)) &&
      capture.dated(event);
    const begin = Math.min(capture.begin, verb ? start + verb.index : m.index);
    const verdict = evidence(ok, ok ? event.label + ' is capture ' + ordinal + ' of that type'
      : 'capture order, date, square or players do not match the recorded move');
    const target = !explicit && missed ? missed.move : event;
    // The time reference separates two ranges of one claim. Its
    // annotation is evidence for the capture, never a second verdict.
    const suffix = predicate.time?.start;
    if (suffix < end) verdict.annotation = { token: text.slice(suffix, end), span: [suffix, end] };
    add(m[0], target, { ...verdict, span: [begin, predicate.headEnd] });
  }
  return checked;
}

function captures(text, history, h, voss, add) {
  // "Your queen came to e4 where my d5-pawn took it". Bind both
  // halves to adjacent plies. An unrelated queen loss cannot qualify.
  for (const m of text.matchAll(/\b(my|your|the) (queen|rook|bishop|knight|pawn) (?:walked|came|went|landed|moved|stepped|arrived|sat|was|stood|put|ran)?\s*(?:to|on|at) ([a-h][1-8])(?: (?:on|at) ((?:ply|move) \d+))?,? (?:where|and|then|so) (my|your|the) (?:([a-h][1-8])[- ])?(pawn|knight|bishop|rook|queen|king)(?: (?:on|from) ([a-h][1-8]))? (?:just |then |simply )?(?:ate|took|captured|snapped up|swallowed|gobbled up|grabbed) it\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const lead = text.slice(0, m.index);
    const date = /\b(move|ply) (\d+),? (?:when |after )?$/i.exec(lead);
    const [, owner, victimName, square, trailing, player, origin, piece, squareFrom] = m;
    const actor = side(player, voss), victim = side(owner, voss) || (actor && other(actor));
    const dates = [];
    if (date) dates.push({ unit: date[1], value: +date[2], start: date.index });
    if (trailing) {
      const [unit, value] = trailing.split(' ');
      dates.push({ unit, value: +value, start: m.index + m[0].indexOf(trailing) });
    }
    const dated = (x, d) => (/^ply$/i.test(d.unit) ? x.ply : x.num) === d.value;
    const candidates = history.filter(x => dates.every(d => dated(x, d)) &&
      (!victim || x.color === victim) && to(x) === square && moved(x) === type(victimName));
    const arrival = candidates.includes(h) ? h : candidates.length === 1 ? candidates[0] : null;
    // Keep the arrival's date apart from the immediate reply. A Black
    // arrival and the White reply have different full-move numbers.
    for (const d of dates) {
      const token = text.slice(d.start).match(/^(?:move|ply) \d+/i)[0];
      add(token, arrival, { ...evidence(arrival, arrival?.label || 'no such arrival at the stated date'),
        span: [d.start, d.start + token.length] });
    }
    if (dates.length && !arrival) continue;
    const reply = arrival && history[history.indexOf(arrival) + 1];
    const source = origin || squareFrom;
    const end = m.index + m[0].length;
    const replyDate = /^ (?:on|at) (ply|move) (\d+)\b/i.exec(text.slice(end));
    if (replyDate) {
      const matches = reply && dated(reply, { unit: replyDate[1], value: +replyDate[2] });
      add(replyDate[0].trim(), reply, { ...evidence(matches, matches ? reply.label : 'the immediate reply has a different date'),
        span: [end + 1, end + replyDate[0].length] });
    }
    const ok = reply && reply.ply === arrival.ply + 1 && reply.color !== arrival.color &&
      (!actor || reply.color === actor) && (!source || from(reply) === source) &&
      to(reply) === square && moved(reply) === type(piece) && reply.captured === type(victimName);
    const pronoun = m.index + m[0].lastIndexOf(piece);
    add(m[0], reply, { ...evidence(ok, ok ? reply.label : 'no matching capture on the next turn'),
      captureSpan: [pronoun, m.index + m[0].length] });
  }
}

// Count actual first departures of minor pieces, even if subsequently
// captured. A knight returning home and going out again isn't new.
function develops(move) {
  const rank = move.color === 'w' ? '1' : '8';
  return from(move)?.[1] === rank && (/[bg]/.test(move.uci[0]) && move.san.startsWith('N') ||
    /[cf]/.test(move.uci[0]) && move.san.startsWith('B'));
}

// Identify the capturing piece by following its recorded moves. Different
// pieces can take on the same square, even in a single exchange sequence.
function describedCapture(account, history, color, voss, count) {
  const victims = [...account.matchAll(/\b(knight|bishop|rook|queen|pawn) on ([a-h][1-8])\b/gi)];
  const wins = history.filter(x => x.color === color && x.captured);
  if (!victims.length) return wins.filter(x => x.captured !== 'p')[count - 1];
  const lead = account.slice(0, victims[0].index);
  const subject = /\b(?:(my|your|the) (?:([a-h][1-8]?)[- ])?(pawn|bishop|rook|queen|knight|king)|(I|you|white|black)) (?:just |simply )?(?:ate|took|captured|grabbed|won|picked up) (?:an? |the |your |my )?$/i.exec(lead);
  const actor = subject && (side(subject[1], voss) || actorColor(subject[4], voss));
  if (actor && actor !== color) return null;
  const source = subject?.[2], piece = subject?.[3];
  const origin = move => {
    let square = from(move);
    for (let i = history.indexOf(move) - 1; i >= 0; i--) {
      const x = history[i];
      if (x.color === color && to(x) === square) square = from(x);
    }
    return square;
  };
  let matches = [];
  for (const [i, [, name, square]] of victims.entries()) {
    matches = wins.filter(x => x.captured === type(name) && to(x) === square &&
      (!piece || moved(x) === type(piece)) &&
      (i ? matches.some(prior => prior.ply < x.ply && (!piece || origin(prior) === origin(x)))
        : !source || (source.length === 1 ? origin(x)?.[0] : from(x)) === source));
  }
  return matches.length === 1 ? matches[0] : null;
}

function development(text, previous, history, h, voss, add) {
  const first = /\b(?:(?:finally|at last),? (?:a |some )?(?:developing move|development)|(?:(my|your) )?first developing move|(?:you|I) finally develop(?:ed)?)\b/i.exec(text);
  if (first && h && !hypothetical(text.slice(0, first.index))) {
    const color = side(first[1], voss) || (/^you /i.test(first[0]) ? other(voss) : /^I /i.test(first[0]) ? voss : h.color);
    const earliest = history.find(x => x.color === color && develops(x));
    add(first[0], h, evidence(earliest === h, earliest ? 'first development at ' + earliest.label : 'no development recorded'));
  }
  const none = /\b(I|you) (?:didn't (?:even )?(?:have to )?develop|hadn't (?:even )?developed|never developed|had yet to develop)\b/i.exec(text);
  if (!none || /^ (?:my|your|the|a|either|both)\b/i.test(text.slice(none.index + none[0].length))) return;
  const color = /^I$/i.test(none[1]) ? voss : other(voss);
  let end = h || history.at(-1);
  if (/\bto do (?:it|that)\b/i.test(text)) {
    const lead = text.slice(0, none.index);
    const account = /\b(?:ate|took|captured|grabbed|won|picked up)\b/i.test(lead) ? lead : previous || '';
    const count = /\b(one|two|three|four|\d+) pieces?\b/i.exec(lead);
    end = describedCapture(account, history, color, voss, count ? numOf(count[1]) : 1);
    if (!end) {
      if (/\bon [a-h][1-8]\b/i.test(account)) add(none[0], null, evidence(false, 'no matching capture sequence by that player'));
      return;
    }
  }
  if (!end) return;
  const early = history.find(x => x.color === color && x.ply <= end.ply && develops(x));
  add(none[0], end, evidence(!early, early ? 'already developed at ' + early.label : 'no prior minor piece development'));
}

function turningPoint(text, history, engine, voss, add) {
  const event = '(?:(my|your|the) (knight|bishop|rook|pawn|queen|king) (?:came|went|landed|arrived|moved|stepped|jumped|hopped|got|went back) (?:to|on|at) ([a-h][1-8])|(?:(\\d+)\\.(\\.\\.)?)?([KQRBN]?[a-h]?x?[a-h][1-8][+#]?))';
  const verdict = '(?:(?:the )?(?:party|game|fight|contest) (?:was|is) (?:all |already |effectively )?(?:over|decided|lost|finished)|it was (?:all )?over|you were (?:lost|done|finished))';
  const m = new RegExp('(?:once|when|after|as soon as) ' + event + ',? ' + verdict, 'i').exec(text)
    || new RegExp(verdict + ' (?:once|when|after|as soon as) ' + event, 'i').exec(text);
  if (!m || hypothetical(text.slice(0, m.index))) return;
  const who = side(m[1], voss);
  const matches = history.filter(x => m[6]
    ? x.san === norm(m[6]) && (!m[4] || x.num === +m[4] && x.color === (m[5] ? 'b' : 'w'))
    : (!who || x.color === who) && to(x) === m[3] && moved(x) === type(m[2]));
  const move = matches.length === 1 ? matches[0] : null;
  if (!move) {
    if (!matches.length) add(m[0], null, evidence(false, 'no matching move in the game'));
    return;
  }
  // Human grades and the per-ply graph have opposite perspectives.
  const score = x => engine?.evals?.find(e => e.ply === x?.ply)?.cpVoss;
  const i = history.indexOf(move);
  const before = move.bestCpHuman != null ? -move.bestCpHuman : score(history[i - 1]);
  const after = move.playedCpHuman != null ? -move.playedCpHuman : score(move) ?? -history[i + 1]?.bestCpHuman;
  if (!Number.isFinite(after)) return;
  const final = engine?.evals?.at(-1)?.cpVoss;
  const winner = /you were|game was lost/i.test(m[0]) ? 1 : Math.sign(final ?? after);
  if (after * winner < 300 || before != null) {
    add(m[0], move, evidence(after * winner >= 300 && before * winner < 300, 'evaluation across ' + move.label + ': ' + before + ' to ' + after));
  }
}

// A range can precede or follow its predicate. Keep a coordinated
// quantifier together, and inherit the prior subject only for a bare verb.
function pickClaim(text, first, last) {
  const boundary = /[;—]|\b(?:(?<!\beach\s)and|but|while|whereas|yet)\b/gi;
  const before = text.slice(0, first.start);
  const join = [...before.matchAll(boundary)].at(-1);
  const start = join ? join.index + join[0].length : 0;
  const clause = text.slice(start, last.end) + text.slice(last.end).split(boundary)[0];
  const best = /\b(?:top|best|first|number one) (?:engine )?(?:choice|pick|move|reply)\b/i.exec(clause);
  const all = /\b(?:(?:each and )?every (?:single )?(?:time|move|turn)|each (?:time|move|turn)|every one|without exception|all (?:the way|of them)|always)\b/i.test(clause);
  if (!best || !all || hypothetical(clause.slice(0, best.index))) return;
  const lead = clause.slice(0, best.index);
  const predicates = /\b(?:(I|you|white|black) )?(?:(?:always|consistently|then|also) )?(?:found|played|picked|chose|made|hit|selected|went for)\b/gi;
  const verbs = [...lead.matchAll(predicates)];
  const verb = verbs.at(-1);
  const named = verb || /\b(my|your|white's|black's) (?:early )?(?:defen[cs]e|moves?|play|choices?|picks?)\b/i.exec(lead);
  let actor = named?.[1];
  if (verb && !actor) {
    // "You, from X through Y, found ..." still names the subject.
    const intervening = last.end <= start + verb.index;
    const prior = intervening
      ? lead.slice(0, first.start - start).replace(/\bfrom\s*$/i, '') + lead.slice(last.end - start, verb.index)
      : lead.slice(0, verb.index);
    actor = /\b(I|you|white|black)\b[,\s]*$/i.exec(prior)?.[1];
    if (!actor && /^then /i.test(verb[0])) {
      actor = verbs.findLast(m => m[1])?.[1];
    }
    if (!actor && /^(?:and|but|yet)$/i.test(join?.[0])) {
      const previous = text.slice(0, join.index).split(/[;—]|\b(?:while|whereas)\b/i).at(-1);
      actor = [...previous.matchAll(predicates)].findLast(m => m[1])?.[1];
    }
  }
  return { start, best, actor, named };
}

// A previous defense closes its own subject list. Inside the remaining
// clause, identify independent assertions by the prose between a citation
// and a clause separator. Do not treat list punctuation or an adverb
// introducing the next member as a completed predicate.
const parry = /\b(?:(each|both|all|never|neither|ever)(?:,? in fact,?)?\s+)?(?:correctly |successfully |actually |really )*(?:answered|parried|neutralized|stopped|dealt with|defused) (?:a |real |genuine |specific |my |the |direct |immediate )*threats?\b/gi;
const denial = /\b(?:it (?:is|was)|it's|that's) (?:false|untrue|not true|incorrect) that\s+$/i;
const ownership = /\b(?:my|your|white['’]s|black['’]s)\s+$/i;
const threatObject = /\b(?:stopped|parried|answered|prevented|neutralized|defused)\s+(?:(?:my|your) )?$/i;

function boardQuantity(prefix) {
  // A coordinate or distance can complete the play before the comma.
  // Its number doesn't share the unit of the following time estimate.
  return /\b(?:rank|file|row|column|square|move|ply|step|level|number|(?:advance[ds]|move[ds]|push(?:es|ed)|step(?:s|ped)|travel(?:s|led|ed))(?:\s+(?:to|by|ahead|forward|back))?)$/i.test(prefix.trimEnd());
}

// Read a trailing measure from its unit back to its own quantifier.
// "two steps some time" has two quantities. Only the second belongs to
// the time adjunct. In "a number of quiet moves" the whole phrase does.
function durationStart(phrase) {
  const tokens = [...phrase.matchAll(/\S+/g)];
  const words = tokens.map(t => t[0].toLowerCase());
  const unit = words.pop();
  if (!/^(?:time|while|bit|little|moments?|seconds?|minutes?|hours?|days?|years?|turns?|moves?|ply|plies|rounds?)$/.test(unit)) return phrase.length;
  const number = /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fifteen|eighteen|(?:four|six|seven|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)$/;
  const quantity = word => /^(?:a|an|some|few|several|many|half|dozen|couple)$/.test(word) ||
    word.split('-').every(part => number.test(part));
  // An article can start a measure but cannot stand alone as a bound.
  const amount = word => word !== 'a' && word !== 'an' && quantity(word);
  let start = words.length;
  for (let i = start - 1; i >= 0; i--) {
    if (quantity(words[i])) {
      start = i;
      break;
    }
    // Until a quantity is found, a connector starts the time clause.
    // In "moved a pawn and moves later" the article belongs to the pawn.
    // A trailing bound ("eight or even more") modifies the quantity
    // immediately before "or". Never search through an unrelated object.
    if (/^(?:more|fewer|less|so)$/.test(words[i])) {
      let connector = i - 1;
      while (connector >= 0 && /^(?:even|possibly|perhaps|maybe|slightly|considerably|far|rather|a|few|couple)$/.test(words[connector])) connector--;
      if (connector > 0 && words[connector] === 'or' && amount(words[connector - 1])) {
        start = connector - 1;
        break;
      }
    }
    if (/[,;—–]|^(?:and|or|but|while|whereas|then|to)$/.test(words[i]) || words[i].endsWith('s')) break;
  }
  // A bare unit supplies no right-hand quantity for a range or fraction.
  const measured = start < words.length;
  // Consume the entire estimate, including multiword bounds. Leaving
  // "about" or "at least" behind would turn "made" into a predicate.
  const modifier = /^(?:about|around|roughly|approximately|nearly|almost|only|just|quite|barely|over|under|full|mere|exactly|precisely)$/;
  while (start) {
    const prev = words[start - 1];
    if (quantity(prev) || modifier.test(prev) || /^(?:somewhere|well|between)$/.test(prev)) start--;
    // A conjunction needs a left quantity inside the measure. In
    // "moved the king and half a dozen moves later" it starts a clause.
    else if (measured && /^(?:and|or|to)$/.test(prev) && start >= 2 && amount(words[start - 2]) &&
             !boardQuantity(phrase.slice(0, tokens[start - 2].index))) start--;
    // Join "eight, maybe nine" only if the left quantity is still
    // available. Keep the separator in "rank four, maybe nine moves".
    else if (measured && /^(?:maybe|perhaps|possibly|even)$/.test(prev)) {
      let left = start - 1;
      while (left >= 0 && /^(?:maybe|perhaps|possibly|even)$/.test(words[left])) left--;
      if (left < 0 || !words[left].endsWith(',') || !amount(words[left].slice(0, -1)) ||
          boardQuantity(phrase.slice(0, tokens[left].index))) break;
      start = left;
    }
    else if (start >= 2 && /^(?:at (?:least|most)|(?:more|less|fewer) than|a (?:little|bit|good)|close to|up to)$/.test(words.slice(start - 2, start).join(' '))) start -= 2;
    else break;
  }
  return tokens[start].index;
}

const timeMarker = /\b(?:earlier|later|ago|back|before|after|previously|then|here|there|above|below)\b/i;

// Mask measures once, keeping offsets into the original text for the
// written cut. Neither a time adjunct nor its connectors supply a predicate.
function maskDurations(gap) {
  const times = new RegExp(timeMarker, 'gi');
  let from = 0;
  for (const time of gap.matchAll(times)) {
    const start = from + durationStart(gap.slice(from, time.index));
    gap = gap.slice(0, start) + ' '.repeat(time.index - start) + gap.slice(time.index);
    from = time.index + time[0].length;
  }
  return gap;
}

// Only a complete assertion can supply a recoverable prefix. In particular
// a reduced relative ("played earlier", "followed by ...") describes the
// move. It does not say that the move itself performed an action.
function completedPlay(ref, prose, separator) {
  if (/^[,;—–]$/.test(separator) && /\b(?:I|you|white|black) (?:played|chose|made|found|tried)\s*$/i.test(ref.lead)) return true;
  const action = prose.replace(/^(?:(?:actually|also|then|already|originally|really|earlier|previously)\s+)+/i, '');
  // A participle with a time or prepositional adjunct describes the
  // citation. An article can also introduce a duration ("a few moves
  // earlier"), so look through the whole phrase before accepting an object.
  const [verb, ...rest] = action.toLowerCase().split(/\s+/);
  // Keep an object or distance before a time adjunct, but don't count
  // the duration in "made several moves earlier" as a direct object.
  const tail = rest.join(' ');
  if (/^(?:is|was|has|had|did)$/.test(verb)) return !!tail;
  if (/^(?:came|went|began|won|lost)$/.test(verb)) return true;
  const timed = timeMarker.exec(tail);
  let complement = tail;
  if (timed) {
    complement = tail.slice(0, timed.index).trimEnd();
    if (!complement || complement.split(' ').every(word => /^(?:just|much|very|quite|long|well|aside|\w+ly)$/.test(word))) return false;
  }
  if (!complement) return /^(?:open|start|help|work|fail|succeed|matter|follow)(?:s|ed)$/.test(verb);
  // A motion verb takes paths, origins and distances as complements.
  // A preposition on a citation ("highlighted by ...") is different.
  if (/^(?:advance[ds]|move[ds]|push(?:es|ed)|start(?:s|ed)|step(?:s|ped)|travel(?:s|led|ed))$/.test(verb) &&
      /^(?:(?:from|on|to) [a-h][1-8]\b|by (?:\d+|one|two|three|four|five|six|seven) squares?\b)/.test(complement)) return true;
  if (/^(?:open|start)(?:s|ed)$/.test(verb) && /^with\b/.test(complement)) return true;
  if (verb === 'left' && /^(?:on|in|at|by)\b/.test(complement)) return false;
  if (/^(?:led|gave|left|kept|took|put|set|broke|looks?|happened)$/.test(verb)) return true;
  // Reduced descriptions may have an entire adjunct after the time
  // reference or a subject complement ("considered a mistake"). Neither
  // supplies a finite verb for the written prefix, even with an article.
  if (/^(?:played|dated|listed|mentioned|recorded|shown|chosen|seen|suggested|included|added)$/.test(verb)) return false;
  if (/^(?:on|at|in|from|by|with|before|after|during|as|for|to|between|against)\b/.test(complement)) return false;
  if (/^(?:considered|judged|marked|rated|deemed|called|described|regarded|labelled|labeled|classified|evaluated|assessed|highlighted)$/.test(verb)) return false;
  if (verb === 'followed' && /\bby\b/.test(complement)) return false;
  if (/^(?:first|last)$/.test(complement)) return false;
  if (verb === 'made') return true;
  // Productive present and past forms can take any ordinary object or
  // distance. Exclude plural time nouns and list connectors, which can
  // share their suffix with a third-person singular verb.
  return /^[a-z]{2,}(?:ed|s)$/.test(verb) &&
    !/^(?:perhaps|plus|as|moments|seconds|minutes|hours|turns|plies|days|years)$/.test(verb);
}

// Keep source offsets even when the measure contains non-breaking spaces.
// A bound and its quantity are one constraint, never just the trailing count.
const endpointActor = /\b(?:(my|your|white['’]s|black['’]s)|(white|black|I|you)\s+played)\s+$/i;
const bound = /\b(?:exactly|precisely|at\s+(?:least|most)|(?:no\s+)?(?:more|less|fewer)\s+than|up\s+to|over|under|only|just|a\s+mere|between)\b/i;
const measure = new RegExp(String.raw`^(?:(${bound.source})\s+)?(${NW}|zero)(?:\s+and\s+(${NW}))?\s+(?:(full|whole)\s+)?(moves?|turns?|ply|plies)$`, 'i');

const trailingCount = new RegExp(String.raw`\b(?:${NW}|zero|\d+\.\d+)\s+(?:[a-z]+\s+)?(?:moves?|turns?|ply|plies)$`, 'i');
const boundedCount = new RegExp(String.raw`(?:${bound.source})\s+(?:(?:${NW})\s+and\s+)?${trailingCount.source}`, 'i');

function defenseInterval(prior, phrase, end) {
  const start = durationStart(phrase);
  const count = trailingCount.exec(phrase);
  // A bound must govern the trailing time unit. The opening can have
  // its own modifier or destination ("advanced only two squares",
  // "moved up to rank four"), even without a separating comma.
  const explicit = boundedCount.exec(phrase);
  const at = explicit?.index ?? (boardQuantity(phrase.slice(0, start)) && count
    ? count.index : Math.min(start, count?.index ?? phrase.length));
  const prefix = phrase.slice(0, at);
  const raw = phrase.slice(at).replace(/\s+/g, ' ').toLowerCase();
  const m = measure.exec(raw);
  const approximate = /\b(?:maybe|perhaps|possibly|even)\s*$/i.test(prefix) ||
    /^(?:about|around|roughly|approximately|nearly|almost|somewhere|close to)\b/.test(raw);
  // An estimate or bare “before” still asserts order. Cite only the
  // relation, without certifying an unmeasured distance.
  if (approximate || (!bound.test(raw) && !m && !count)) {
    return { prior, span: [end - 'before'.length, end], orderOnly: true };
  }
  const negative = /\bnot(?:\s+\w+)?\s*$/i.exec(prefix);
  const interval = { prior, span: [prior.end + (negative?.index ?? at), end], negated: !!negative };
  // Leave an unsupported explicit measure unresolved, including a fraction
  // misread as its last digit or a full-move adjective on a ply count.
  if (!m || /\d\.$/.test(prefix) || !!m[3] !== (m[1] === 'between') || (m[4] && /^pl/.test(m[5]))) return interval;
  const unit = /^pl/.test(m[5]) ? 1 : 2;
  const n = numOf(m[2]) * unit;
  switch (m[1]) {
    case 'between': interval.range = [n, numOf(m[3]) * unit]; break;
    case 'under': case 'less than': case 'fewer than': interval.range = [0, n - 1]; break;
    case 'over': case 'more than': interval.range = [n + 1, Infinity]; break;
    case 'up to': case 'at most': case 'no more than': interval.range = [0, n]; break;
    case 'at least': case 'no less than': case 'no fewer than': interval.range = [n, Infinity]; break;
    default: interval.range = [n, n];
  }
  return interval;
}

function matchesActor(ref, move, voss) {
  const actor = endpointActor.exec(ref.lead);
  return !actor || (!!move && actorColor(actor[1] || actor[2], voss) === move.color);
}

// A second time phrase can share the event of the first. In “X was
// played after A but before B and C”, A is a constraint on X, not the
// event to compare with B and C. Keep the two proofs separate.
function defenseOrder(text, refs, i, temporal) {
  const previous = refs[i - 1], subject = refs[i - 2];
  const end = temporal.index + temporal[0].trimEnd().length;
  const gap = text.slice(previous.end, temporal.index);
  const modifier = subject && /\b(after|before|unlike)\s+$/i.exec(previous.lead.replace(endpointActor, ''));
  const interval = defenseInterval(previous, gap.trimEnd(), end);
  // Distance qualifiers, including “not very long”, still assert
  // positive order. Keep them out of both the connector and the event.
  const distance = /\bnot\s+(?:(?:too|very|so|all|that|quite|much|particularly|terribly)\s+)*(?:long|far|much)(?:\s+at all)?\s*$/i.exec(gap);
  const event = gap.slice(0, distance?.index ?? durationStart(gap));
  const connector = event.slice(0, interval.span[0] - previous.end);
  const shared = modifier && /^\s*,?\s*(?:(?:but|and)\s+)?(?:(?:well|shortly|long|right|immediately|just|directly|only)\s+)*$/i.test(connector);
  const prior = shared ? subject : previous;
  if (shared) {
    interval.prior = prior;
    interval.anchor = { ref: previous, relation: modifier[1].toLowerCase(), span: [modifier.index, previous.end] };
  }
  if (interval.orderOnly) {
    const outer = /\bit (?:is (?:false|not true)|isn['’]t true) that\s+$/i.exec(prior.lead);
    const negative = /\b(?:(?:was|had|did) (?:not|never)|(?:was|had|did)n['’]t|never|not)\b/i.exec(event);
    if (distance) interval.proximity = true;
    if (outer || negative) {
      interval.negated = !!outer !== !!negative;
      interval.span[0] = outer ? outer.index : previous.end + negative.index;
    }
  }
  return interval;
}

function defenseClause(text, refs, offset, end, voss) {
  let start = 0, clause = 0, cut = offset || null, pairStart, interval;
  const introductions = [], candidates = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const intro = ref.lead.replace(endpointActor, '').replace(/\bboth\s+$/i, '');
    const temporal = /\b(?:after|before|following|since)\s+$/i.exec(intro);
    // In "moves before X and Y both parried", X and Y are the subjects
    // of the following predicate, not introductory time references.
    const beforePair = temporal && i > 0 && i + 2 === refs.length &&
      /\bbefore\s+$/i.test(intro) &&
      /^\s*,?\s+and(?:,?\s+(?:then|later),?)?\s+$/i.test(text.slice(ref.end, refs[i + 1].start).replace(endpointActor, '')) &&
      !text.slice(refs[i + 1].end, end).trim();
    if (beforePair) {
      interval = defenseOrder(text, refs, i, temporal);
      if (interval.anchor && candidates.at(-1) === interval.anchor.ref) candidates.pop();
      pairStart = candidates.length;
    }
    if (!temporal || beforePair) {
      candidates.push(ref);
      continue;
    }
    // A coordinated time phrase ("after A and B, ...") ends before
    // the subjects. Stop at the first independent citation or predicate.
    let last = ref;
    if (i + 2 < refs.length && /^\s+and\s+$/i.test(text.slice(last.end, refs[i + 1].start)) &&
           /^\s*(?:(?:were|had (?:both )?been) (?:both )?played\s*)?,/i.test(refs[i + 1].tail)) last = refs[++i];
    const between = text.slice(last.end, refs[i + 1]?.start ?? end);
    // With no comma the subject can begin with a quantifier or a new
    // denial. Never mask that scope marker as part of the date.
    const boundary = /,\s*|(?=[;—–]|\b(?:neither|it|that's|if|unless|suppose|imagine)\b)/i.exec(between);
    const extent = boundary ? boundary.index + boundary[0].length : between.length;
    introductions.push([temporal.index, last.end + extent]);
  }
  // Look for an independent prefix only up to the first subject. The
  // conjunction inside the pair can never be a written recovery point.
  for (let i = 1; i < candidates.length && (pairStart == null || i <= pairStart); i++) {
    const ref = candidates[i - 1], gap = text.slice(ref.end, candidates[i].start);
    // Never cut between constraints or detach a denial from its event.
    if (ref === interval?.prior && (interval.anchor || (interval.orderOnly && interval.negated))) continue;
    if (threatObject.test(gap)) continue;
    const masked = maskDurations(gap);
    const separator = /[,;—–]|\b(?:and|but|(?<!\ba )while(?!\s+(?:earlier|later|ago|before|after)\b)|whereas|then)\b/i.exec(masked);
    if (!separator) continue;
    // A square or reply inside the predicate ("attacks d5", "stopped
    // Qh1#") is an object. Read from the clause head through that object.
    const head = candidates[clause], boundary = ref.end + separator.index;
    const prose = (text.slice(head.end, ref.end) + masked.slice(0, separator.index)).replace(/\(pl(?:y|ies) [\d, and]+\)/gi, '').trim();
    if (completedPlay(head, prose, separator[0])) {
      start = i;
      cut = boundary;
    }
    clause = i;
  }
  // Attribution belongs to each recorded move, including introductions
  // and estimates. Never keep a misattributed opening as a written cut.
  const owners = [];
  for (const ref of refs) {
    const actor = endpointActor.exec(ref.lead);
    if (!actor) continue;
    owners.push({ ref, span: [actor.index, ref.end] });
    if (cut != null && ref.end <= cut && !matchesActor(ref, ref.move, voss)) cut = offset || null;
  }
  const group = candidates.slice(pairStart ?? start), from = cut ?? offset;
  let lead = text.slice(from, group[0]?.start ?? end);
  // Hide only the introductory time adjunct for scope recognition. Leave
  // its history check intact and keep every receipt in source coordinates.
  for (const [a, b] of introductions) if (a >= from && b <= from + lead.length) {
    lead = lead.slice(0, a - from) + ' '.repeat(b - a) + lead.slice(b - from);
  }
  return { group, lead, cut, interval, owners };
}

export function parrySubjects(text, refs, voss) {
  const groups = [];
  let offset = 0;
  for (const predicate of text.matchAll(parry)) {
    if (!predicate[1] && !/\bbefore\b/i.test(text)) continue;
    const candidates = refs.filter(r => r.start >= offset && r.end <= predicate.index);
    const { group, lead, cut, interval, owners } = defenseClause(text, candidates, offset, predicate.index, voss);
    if (!predicate[1] && !interval) continue;
    let quantifier = predicate[1]?.toLowerCase() ?? 'both';
    const subjectLead = lead.replace(ownership, '');
    const neither = quantifier === 'ever' && /\bneither\s+$/i.exec(subjectLead);
    if (quantifier === 'ever') {
      if (!neither || !/\bnor\b/i.test(text.slice(group[0]?.end ?? predicate.index, predicate.index))) continue;
      quantifier = 'neither';
    }
    const denied = denial.exec(neither ? subjectLead.slice(0, neither.index).replace(ownership, '') : subjectLead);
    const premise = interval?.orderOnly && (interval.negated != null || interval.proximity)
      ? lead.replace(/\b(?:not|never|didn't)\b/gi, '')
      : interval?.negated ? lead.replace(/\bnot\b/i, '') : lead;
    if (denied || !hypothetical(premise)) {
      const scope = denied || neither;
      const index = scope ? (cut ?? offset) + scope.index : predicate.index;
      const end = predicate.index + predicate[0].length;
      const prior = groups.at(-1);
      // "It is false that X and Y" denies the conjunction. A second
      // explicit denial, a contrast or a new clause has its own scope.
      if (prior?.denied && prior.span[1] === offset && cut === offset &&
          /^\s*,?\s*and\s*$/i.test(lead)) {
        prior.parts.push({ quantifier, group, interval, owners });
        prior.span[1] = end;
      } else {
        groups.push({ parts: [{ quantifier, group, interval, owners }], cut, denied: !!denied, span: [index, end] });
      }
    }
    offset = predicate.index + predicate[0].length;
  }
  return groups;
}

function defenseChecks(text, groups, { history, refs, links, h, stopped, add, recorded, voss }) {
  if (!groups.length) {
    const single = /\b(?:precise|exact|correct|perfect|right) (?:defen[cs]e|answer|response|antidote)\b/i.exec(text);
    if (!single || !/\bthreats?\b/i.test(text) || hypothetical(text.slice(0, single.index))) return;
    groups = [{ parts: [{ group: refs.filter(r => r.cited && r.t.numbered), single: true }],
      span: [single.index, single.index + single[0].length] }];
  }
  function resolve(r) {
    if (!r.invalid) return r.move ?? recorded(r.t);
    // A wrong speaker can invalidate “Black played 22.Bd2” even when
    // the numbered SAN is real. Keep that move for its separate parry.
    if (r.t.numbered && r.ply == null && r.position && !matchesActor(r, r.position, voss) &&
        !/[+#]$/.test(r.t.token)) return recorded(r.t);
    return null;
  }
  function evaluate({ quantifier, group, single, interval, owners = [] }) {
    for (const { ref, span } of owners) {
      const move = resolve(ref);
      const ok = matchesActor(ref, move, voss);
      add(text.slice(...span), move, { ...evidence(ok, ok ? 'recorded ' + move.label
        : 'the stated player does not match the recorded move'), span });
    }
    const moves = single && !group.length
      ? links?.length ? links.map(l => history.find(x => x.ply === l.ply)) : [h]
      : group.map(resolve);
    if (interval) {
      const { prior, range, span, negated, orderOnly } = interval;
      const opening = resolve(prior), first = moves[0];
      const plies = first?.ply - opening?.ply;
      const attributed = matchesActor(prior, opening, voss) && group.every((r, i) => matchesActor(r, moves[i], voss));
      // The measure ends at the first named move. Chronology applies to
      // every subject, including an earlier defense listed second.
      if (interval.anchor) {
        const { ref, relation, span: anchorSpan } = interval.anchor;
        const anchor = resolve(ref);
        const valid = !!opening && !!anchor && (relation === 'unlike'
          ? moves.every(move => move?.ply < anchor.ply)
          : relation === 'after' ? opening.ply > anchor.ply : opening.ply < anchor.ply);
        add(text.slice(...anchorSpan), anchor, { ...evidence(valid, valid
          ? opening.label + ' ' + relation + ' ' + anchor.label
          : 'the recorded turns do not establish this comparison'), span: anchorSpan });
      }
      const reversed = orderOnly && negated;
      const ordered = !!opening && moves.every(move => reversed ? move?.ply < opening.ply : move?.ply > opening.ply);
      const ok = ordered && (orderOnly || (!!range && range[0] <= range[1] && attributed &&
        ((plies >= range[0] && plies <= range[1]) !== negated)));
      let reason = 'the recorded turns do not establish this interval';
      if (ok) reason = orderOnly
        ? opening.label + (reversed ? ' follows ' : ' precedes ') + moves.map(move => move.label).join(' and ')
        : opening.label + ' to ' + first.label + ' is ' + plies + ' plies';
      add(text.slice(...span), first, { ...evidence(ok, reason), span });
    }
    const distinct = [...new Set(moves.filter(Boolean))];
    const none = quantifier === 'never' || quantifier === 'neither';
    if (!single && (moves.some((m, i) => !m || (group[i].ply != null && group[i].ply !== m.ply)) ||
        distinct.length < (quantifier === 'never' ? 1 : 2) ||
        (['both', 'neither'].includes(quantifier) && distinct.length !== 2))) return null;

    const verdicts = distinct.map(move => move.realThreat === false
      ? evidence(false, 'the recorded idea was not a real threat')
      // A precise answer to one named checking idea can avert the
      // check. An aggregate still has to stop the underlying threat.
      : stopped(move, move.threat, other(move.color), null, single));
    // A missing proof is not a counterexample. For "never", a single
    // verified parry refutes the claim, even if another grade is absent.
    const parries = distinct.filter((m, i) => verdicts[i].ok);
    const failures = distinct.filter((m, i) => m.realThreat === false || verdicts[i].counterexample);
    return { distinct, verdicts, none, parries, failures };
  }
  for (const { parts, span, denied } of groups) {
    const report = (move, verdict) => add(text.slice(...span), move, { ...verdict, span });
    const results = parts.map(evaluate);
    if (results.includes(null)) {
      report(null, evidence(false, 'no distinct set of recorded defenses'));
      continue;
    }
    if (denied) {
      const refuted = results.find(r => (r.none ? r.parries : r.failures).length);
      const witness = refuted?.none ? refuted.parries[0] : refuted?.failures[0];
      report(witness, witness ? evidence(true, witness.label + (refuted.none ? ' parried the threat' : ' did not parry the threat'))
        : evidence(false, 'no counterexample to the denied defense claim'));
      continue;
    }
    const { distinct, verdicts, none, failures } = results[0];
    if (none) {
      report(failures[0], failures.length === distinct.length
        ? evidence(true, 'not parries: ' + failures.map(m => m.label).join(', '))
        : evidence(false, 'not every defense was disproved'));
    } else distinct.forEach((move, i) => report(move, verdicts[i]));
  }
}

export function historyChecks(text, ctx) {
  const { history, h, voss, engine, previous, refs, add } = ctx;
  const groups = parrySubjects(text, refs, voss);
  if (!history.length || !voss) {
    for (const { span } of groups) add(text.slice(...span), null, { ...evidence(false, 'missing defense history'), span });
    return;
  }
  // Attack durations count completed plies, not the number of boards
  // on which the relation was visible. Stop at a move of either piece.
  for (const m of text.matchAll(/\b(?:(my|your) ([a-h][1-8]) (pawn|rook|queen|bishop|knight) has been (?:poking|attacking|eyeing) (my|your) (bishop|rook|knight|pawn|queen) on ([a-h][1-8])|that (pawn|bishop|knight|rook|queen)'s been on (my|your) menu) for (a full|one|two|three|four|\d+) moves?\b/gi)) {
    if (!h?.uci) continue;
    const side = actorColor(m[1] || m[8], voss);
    const from = m[2] || h.uci.slice(0, 2), to = m[6] || h.uci.slice(2, 4);
    const through = h.ply - Number(!!m[7]);
    let start = through + 1;
    for (let i = history.length - 1; i >= 0; i--) {
      const move = history[i];
      if (move.ply > through) continue;
      if (move.ply !== start - 1 || !move.fenAfter) break;
      const b = new Chess(move.fenAfter);
      if (b.get(from)?.color !== side || m[3] && b.get(from).type !== type(m[3]) ||
          b.get(to)?.type !== type(m[5] || m[7]) || b.get(to).color !== other(side) ||
          !b.attackers(to, side).includes(from)) break;
      start = move.ply;
      if ([from, to].includes(move.uci?.slice(2, 4))) break;
    }
    const plies = h.ply - start;
    add(m[0], h, evidence((!m[4] || actorColor(m[4], voss) === other(side)) &&
      (m[9] === 'a full' ? plies >= 2 : plies === 2 * numOf(m[9])), 'continuous attack for ' + plies + ' plies'));
  }
  for (const m of text.matchAll(/\b(?:it was |there was )?(?:just|only) (my|your) (rook|queen|knight|bishop) and (?:a |my |your )?(rook|queen|knight|bishop) against (one|two|three|\d+) (?:\w+ )?pawns?\b/gi)) {
    if (!h?.fenAfter) continue;
    const pieces = new Chess(h.fenAfter).board().flat().filter(p => p && p.type !== 'k');
    const side = actorColor(m[1], voss);
    const army = color => pieces.filter(p => p.color === color).map(p => p.type).sort().join('');
    add(m[0], h, evidence(army(side) === [type(m[2]), type(m[3])].sort().join('') &&
      army(other(side)) === 'p'.repeat(Math.min(9, numOf(m[4]))), 'remaining material after ' + h.label));
  }
  const checkedCaptures = ordinalCaptures(text, history, h, voss, add, refs);
  captures(text, history, h, voss, add);
  development(text, previous, history, h, voss, add);
  turningPoint(text, history, engine, voss, add);
  const numbered = refs.filter(r => r.cited && r.t.numbered);
  for (const ref of numbered) {
    // A named victim already has a stronger check than "some capture".
    if (checkedCaptures.has(ref)) continue;
    const { t, lead, move } = ref;
    const mate = /\b(?:checkmate|mated|mate)(?: (?:at|on|with|by))? $/i.test(lead);
    const capture = /\b(?:took|captured|recaptured|ate|took back)(?: it| back)? (?:with|on|by) $/i.test(lead);
    if ((!mate && !capture) || hypothetical(lead)) continue;
    const valid = move && (mate ? move.label.endsWith('#') : /x/.test(move.san)) &&
      (!/[+#]$/.test(t.token) || move.label.endsWith(t.token.at(-1)));
    add(t.raw, move, evidence(valid, valid ? 'recorded ' + move.label : 'no such recorded finish or capture'));
  }

  // A neighboring "I played ..." isn't the actor of "you found the
  // top pick". Limit the subject, quantifier and verdict to this clause.
  for (let i = 1; i < numbered.length; i++) {
    const first = numbered[i - 1], last = numbered[i];
    if (!/^\s*(?:to|through|until|[-–])\s*$/i.test(text.slice(first.end, last.start))) continue;
    const claim = pickClaim(text, first, last);
    if (!claim) continue;
    const { start, best, named } = claim;
    const a = first.move, b = last.move;
    const actor = actorColor(claim.actor, voss);
    if (actor && a && actor !== a.color) {
      add(named[0], a, { ...evidence(false, 'the cited moves belong to the other player'),
        span: [start + named.index, start + named.index + named[0].length] });
      continue;
    }
    const moves = a && b && a.color === b.color && a.ply <= b.ply
      ? history.filter(x => x.color === a.color && x.ply >= a.ply && x.ply <= b.ply) : [];
    const span = [start + best.index, start + best.index + best[0].length];
    if (!moves.length || moves.length !== b.num - a.num + 1) {
      add(best[0], a, { ...evidence(false, 'incomplete move range'), span });
      continue;
    }
    for (const move of moves) {
      // Later entries in top include near ties. Only the first is the engine pick.
      const pick = engine?.positions?.find(p => p.fen === move.fenBefore)?.top?.[0];
      add(best[0], move, { ...evidence(pick && norm(pick) === move.san,
        move.label + ' vs recorded choice ' + (pick || 'unknown')), span });
    }
  }

  defenseChecks(text, groups, ctx);
}

export function boardClaims(text, h, voss, add, boardAt, counts) {
  if (!voss || !/\b(?:pawn|knight|bishop|rook|queen|king)\b/i.test(text)) return;
  if (!/\b(?:stuck|stranded|trapped|rooted|boxed|marooned|penned|off|eyeing|eyes|watching|watches|attacks?|attacking|staring|targeting|aimed|pinned|bodyguards?|defenders?|protectors?|attackers?|times)\b/i.test(text)) return;
  const board = boardAt(h.fenAfter);
  const is = (sq, name, owner) => {
    const p = board.get(sq);
    return p?.type === type(name) && (!owner || p.color === owner);
  };
  for (const m of text.matchAll(/\b(?:(my|your|the) )?king(?:'s| is| was| remains)? (?:stuck|stranded|trapped|boxed in|marooned|penned in|rooted) (?:on|at|in) ([a-h][1-8])\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const sq = m[2], color = board.get(sq)?.color;
    const fen = board.turn() === color ? h.fenAfter : nullMoveFen(h.fenAfter);
    if (!fen) continue;
    const position = boardAt(fen);
    const exits = position.moves({ square: sq });
    add(m[0], h, evidence(is(sq, 'king', side(m[1], voss)) && !exits.length,
      exits.length ? 'legal exits include ' + exits.join(', ') : 'king mobility at ' + sq));
  }
  for (const m of text.matchAll(/\b(?:(my|your|the) )?(queen|rook|bishop|knight|pawn|king) (?:is |was |now |just |moved |stepped |got |came )*off ([a-h][1-8])\b(?!'s)/gi)) {
    if (!h.fenBefore || hypothetical(text.slice(0, m.index))) continue;
    if (/\b(?:drag|pull|lure|keep|kept|keeping|keeps|hold|held|holding|holds|(?:I|you) chased) $/i.test(text.slice(0, m.index))) continue;
    const owner = side(m[1], voss);
    const ok = (!owner || owner === h.color) && from(h) === m[3] && moved(h) === type(m[2]);
    add(m[0], h, evidence(ok, 'departure recorded as ' + h.label));
  }
  for (const m of text.matchAll(/\b(my|your|that|the) (?:([a-h][1-8]) (pawn|queen|rook|bishop|knight|king)|(pawn|queen|rook|bishop|knight|king) on ([a-h][1-8])) (?:is |keeps |still |now |was )*(?:eyeing|eyes|watching|watches|attacks?|attacking|staring (?:straight )?at|targeting|aimed at) (?:(my|your) (?:([a-h][1-8]) )?(queen|rook|knight|bishop|pawn|king)(?: on ([a-h][1-8]))?|([a-h][1-8]))\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const source = m[2] || m[5], target = m[7] || m[9] || m[10], color = board.get(source)?.color;
    const targets = target ? [target] : board.findPiece({ type: type(m[8]), color: side(m[6], voss) });
    const ok = is(source, m[3] || m[4], side(m[1], voss)) && targets.some(sq =>
      (!m[8] || is(sq, m[8], side(m[6], voss))) && board.attackers(sq, color).includes(source));
    add(m[0], h, evidence(ok, ok ? 'direct attack on the board' : 'no direct attack by that piece'));
  }
  for (const m of text.matchAll(/\b(?:(my|your) )?pinned (bishop|rook|knight|queen|pawn) on ([a-h][1-8])\b/gi)) {
    if (hypothetical(text.slice(0, m.index))) continue;
    const ok = is(m[3], m[2], side(m[1], voss)) &&
      pinsAgainst(parseFen(h.fenAfter).board, board.get(m[3]).color).some(p => p.pinned === m[3]);
    add(m[0], h, evidence(ok, ok ? 'pin on the board' : 'no such pinned piece'));
  }
  const count = new RegExp("\\b(?:(my|your|that|the) )?(?:([a-h][1-8]) (pawn|queen|rook|bishop|knight)|(pawn|queen|rook|bishop|knight) on ([a-h][1-8]))(?:,? which)? (?:has|is|gets) (?:(hit|attacked|defended|guarded) )?(" + NW + ") (bodyguards?|defenders?|protectors?|attackers?|times)\\b", 'gi');
  for (const m of text.matchAll(count)) {
    if (counts?.has(m.index + m[0].length)) continue;
    if (hypothetical(text.slice(0, m.index))) continue;
    const sq = m[2] || m[5], color = board.get(sq)?.color;
    const attacking = /hit|attack/i.test(m[6] || m[8]);
    const sources = color && board.attackers(sq, attacking ? other(color) : color);
    const ok = is(sq, m[3] || m[4], side(m[1], voss)) && sources.length === numOf(m[7]);
    add(m[0], h, evidence(ok, 'supporting squares: ' + (sources?.join(', ') || 'none')));
  }
}
