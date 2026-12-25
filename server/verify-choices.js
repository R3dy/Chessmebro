import { datedTurn as namedTurn } from './verify-sequence.js';
// Engine rank belongs to one position. A score gap between sampled moves
// is never a certificate about all legal alternatives.
import { winChances } from './engine.js';
import { NW, OW, numOf } from './numwords.js';
import { nullMoveFen, other, VALUES } from './chess/board.js';
import { Chess } from 'chess.js';

const exclusive = /\bonly (?:(?:good|decent|reasonable|viable|winning|saving|sensible|strong|playable|safe|real|legal|possible) )?(?:move|reply|response|option|choice|try|defen[cs]e|answer|way to (?:hold|save|keep|win))\b/gi;
export function namesEngineRank(phrase) {
  return /\b(?:engine|computer|stockfish)\b/i.test(phrase) && new RegExp(rank.source, 'i').test(phrase);
}
const rank = /\b(?:(?:first|top|last) choices|top (?:move|choice)|ranked last|best move|worst move|first choice|(?:engine|computer|stockfish)(?:['’]s (?:first|top|last) (?:choices?|move|pick)| (?:wanted|preferred|recommended)))\b/gi;
const norm = s => s?.replace(/[+#!?]/g, '');
const side = (word, voss) => /^you/i.test(word) ? other(voss) : voss;

// Keep a standalone supported clause. The resulting sentence still goes
// through verification, including the exact engine position and fresh spans.
export function narrowChoice(text) {
  if (!/\bonly move that\b/i.test(text)) return text;
  return text
    .replace(/(engine['’]s (?:first|top) choice) and the only move that kept (?:my|your|the) (?:edge|advantage)(?=[.!]?$)/i, '$1')
    .replace(/\bit was the only move that kept (?:you|me) in (?:this|it), and it (?=uncovered )/i, (_, i) => i ? 'it ' : 'It ')
    .replace(/\b([KQRBN][a-h]?x?[a-h][1-8][+#]?) was the only move that held, (?=(?:your|my) )/i, '$1, ');
}

// Resolve the comparison within its clause. A comma may introduce a SAN,
// an apposition, or the excluded option, so it is not a general boundary.
const boundary = /;|\b(?:but|then|and|while|whereas|although|(?:even )?though|when|yet)\b/i;
const negative = /\b(?:not|never|\w+n['’]t)\b/i;
const action = /\b(I|you|white|black) ((?:[\w']+ ){0,4}?)(played|play|found|find|missed|miss|chose|choose)\b/i;
const exclusion = /^[\s,:()—–]*(?:instead of|rather than|not)[\s,:()—–]+(?:(?:your|my|white's|black's)\s+)?$/i;
const rankDate = new RegExp(String.raw`\b(?:(?:at|on)\s+)?(ply|move)\s+(${NW})\b`, 'gi');
const relativeAction = new RegExp(String.raw`,?\s*\b(?:which|that) ${action.source}`, 'gi');

// Recover a dependent "when you played X" on either side of the rank.
// Only its own clause can date this action. A later independent statement
// might be about a different move altogether.
function whenPlayed(text, refs, start, stop, rankStart) {
  const prefix = /\bwhen$/i.test(text.slice(0, start)) ? text.slice(start, rankStart).indexOf(',') : -1;
  const front = prefix > 0;
  if (!front && !/^when\b/i.test(text.slice(stop))) return;
  const from = front ? start : stop + 'when'.length;
  const clause = text.slice(from).split(boundary)[0].split(/,\s*(?=later\b|(?:I|you|white|black) )/i)[0];
  const to = front ? start + prefix : from + clause.length;
  const target = refs.find(r => r.start >= from && r.end <= to);
  const match = target && action.exec(text.slice(from, target.start));
  if (match) return { action: bindAction(match, target), to, front };
}

function bindAction([, actor, modifiers, verb], target) {
  return { actor, modifiers, verb, target };
}

// Only an undated contrast shares the rank's turn. A dated play in a
// neighboring clause has its own actor and turn, even for the same SAN.
function adjacentActions(source, refs, start, stop) {
  const before = /(?:;|\b(?:and|but|then|whereas|while|although|(?:even )?though|yet))$/i.exec(source.slice(0, start));
  const after = /^(?:;|(?:and|but|then|whereas|while|although|(?:even )?though|yet)\b)/i.exec(source.slice(stop));
  const clauses = [];
  if (before) {
    const prior = source.slice(0, before.index).split(boundary).at(-1);
    clauses.push([before.index - prior.length, before.index, before[0]]);
  }
  if (after) {
    const from = stop + after[0].length;
    clauses.push([from, from + source.slice(from).split(boundary)[0].length, after[0]]);
  }
  const actions = [], plays = [];
  for (const [from, to, connector] of clauses) {
    const target = refs.find(r => r.start >= from && r.end <= to);
    if (!target) continue;
    const dates = [...source.slice(from, to).matchAll(rankDate)];
    const words = part => part.replace(rankDate, ' ').replace(/[\s,():.!?]+/g, ' ').trim();
    if (words(source.slice(target.end, to))) continue;
    const lead = words(source.slice(from, target.start));
    const match = action.exec(lead);
    if (!match || match[0] !== lead) continue;
    const event = bindAction(match, target);
    if (dates.length || target.t.numbered) plays.push({ ...event, dates });
    else if (!/^(?:;|and|but|then)$/i.test(connector)) actions.push(event);
  }
  return { actions, plays };
}

function datedTurn(h, dates, t) {
  const date = t?.numbered && /^(\d+)\.(\.\.)?/.exec(t.raw);
  return (!date || h.num === +date[1] && h.color === (date[2] ? 'b' : 'w')) &&
    dates.every(d => (/ply/i.test(d[1]) ? h.ply : h.num) === numOf(d[2]));
}

// Check and mate may be omitted, but an explicit suffix must agree
// with the legal move on the position being described.
function hasLegalSan(moves, san) {
  return moves.some(move => norm(move) === norm(san) && (!/[+#]$/.test(san) || move.endsWith(san.at(-1))));
}

function checkPlay({ actor, modifiers, verb, target, dates }, { history, positions, add }, color) {
  if (target.invalid) return; // Already rejected by the move reference check.
  const { t, start, end } = target;
  const turn = history.find(h => h.color === color(actor) && datedTurn(h, dates, t));
  const played = turn && turn.san === norm(t.token);
  const missed = /^miss/i.test(verb);
  const modal = /\b(?:could|should|would|might|can)\b/i.test(modifiers);
  const possible = (missed || modal) && turn?.fenBefore &&
    hasLegalSan(positions.board(turn.fenBefore).moves(), t.token);
  const ok = !!turn?.san && (!played || !/[+#]$/.test(t.token) || turn.label.endsWith(t.token)) && (modal ? possible && !negative.test(modifiers) :
    (!missed || possible) && played === (missed === negative.test(modifiers)));
  const via = played ? 'history' : modal ? 'legal alternative at ' + turn?.label : 'recorded ' + turn?.label;
  add(t.raw, turn, { ok: !!ok, span: [start, end], ...(ok ? { via } : { why: 'action does not match the stated turn' }) });
}

function rankParts(m, source, refs) {
  const end = m.index + m[0].length;
  // Parse syntax on an equal-width copy. Dates constrain the position,
  // and relative verbs have their own polarity. Neither changes the
  // comparison connector or the original character offsets.
  const relatives = [];
  const text = source.replace(relativeAction, (phrase, actor, modifiers, verb, index) => {
    relatives.push({ index, actor, modifiers, verb });
    return ' '.repeat(phrase.length);
  });
  const clauseStart = m.index - afterPremise(text.slice(0, m.index)).split(boundary).at(-1).length;
  // Dates and locations in a trailing gain qualify the capture,
  // not the engine verdict or a forward nomination.
  // A destination inside the independent board predicate is not
  // another nomination for first place.
  const follow = continuation.exec(source.slice(end));
  const right = follow && rankPredicate.test(follow[2]) ? '' : text.slice(end).split(boundary)[0]
    .split(/,\s*(?:which\s+)?(?:\w+ly\s+)*(?:(?:would|could|might) (?:have )?)?(?:won|wins?|winning|gains?|gaining|gained)\b/i)[0];
  const stop = end + right.length;
  const when = whenPlayed(text, refs, clauseStart, stop, m.index);
  const start = when?.front ? when.to + 1 : clauseStart;
  const left = text.slice(start, m.index);
  // In "A, unlike B, was first" B has a separate, opposite
  // predicate. Keep it out of the nomination and its action bindings.
  const unlike = /\b(?:unlike|in contrast to)\b/i.test(text.slice(start, stop))
    ? rankScope(refs, stop).excluded.filter(x => x.start >= start) : [];
  // A fronted comparison ("Rather than A, B was first") also
  // leaves B as the subject. An explicit replacement verb, however,
  // still belongs to the actual/suggested move parser below.
  const front = /\brather than\b/i.test(text.slice(start, stop)) && refs.find(r => r.start >= start && r.end <= stop);
  const prefix = front && /\brather than\s+$/i.exec(text.slice(start, front.start));
  if (prefix && /^\s*,/.test(front.tail) && !action.test(text.slice(start, stop))) {
    unlike.push({ ref: front, start: start + prefix.index });
  }
  // In "A, after B, was first" B dates the context, not the nomination.
  const nominates = r => !unlike.some(x => x.ref === r) &&
    !(/,\s*(?:after|following|before)\s+$/i.test(r.lead) && /^\s*,/.test(r.tail));
  const prior = refs.filter(r => r.start >= start && r.end <= m.index && nominates(r));
  // "A was first, the follow-up to B" dates the earlier action B
  // independently. It cannot nominate B as the first choice for A.
  const aside = /,?\s+(?:the |a )?follow[- ]up to\b/i.exec(right);
  const following = refs.filter(r => nominates(r) && r.start >= end && r.end <= (aside ? end + aside.index : stop));
  const before = prior.at(-1), after = following[0];
  const syntax = (from, to) => text.slice(from, to).replace(rankDate, ' ');
  const between = (a, b) => syntax(a.end, b.start);
  const gap = after && syntax(end, after.start);

  // "A was first instead of B" and "first was A instead of B" rank A.
  // "Played A instead of B, the first choice" ranks B and asserts A.
  let ref, contrast, replacement;
  if (before && after && exclusion.test(gap)) {
    ref = before;
    contrast = after;
  } else if (after && !/\b(?:which|who|played|playing|with|missed|after|before|because|if|parrying|stopping|answering)\b/i.test(gap)) {
    ref = after;
    if (following[1] && exclusion.test(between(after, following[1]))) contrast = following[1];
    const relation = before && syntax(before.end, m.index).replace(/the $/i, '');
    if (before && (exclusion.test(relation) || /^,\s*missing $/i.test(relation))) replacement = before;
  } else if (before) {
    ref = before;
    const previous = prior.at(-2);
    if (previous && exclusion.test(between(previous, before))) {
      if (action.test(text.slice(start, previous.start)) && /^\s*,\s*(?:which |the )/i.test(text.slice(before.end, m.index))) {
        replacement = previous;
      } else {
        ref = previous;
        contrast = before;
      }
    }
  }

  // "Missed the top choice by playing B" names what happened, not
  // the top option. The same role can follow an explicit nomination.
  const recorded = following.find(r => /\b(?:by playing|with)\s+$/i.test(r.lead));
  // "Missed first by playing A instead of B" names B as the missed option.
  if (recorded && !ref && following[1] && exclusion.test(between(recorded, following[1]))) {
    ref = following[1];
    contrast = recorded;
  }
  const actual = when?.action.target;
  const forward = ref && ref.start >= end;
  const lead = text.slice(start, ref && !forward ? ref.start : m.index);
  const independent = !replacement && prior.some(r => r.end <= start + lead.length) && /,\s*(?:the )?$/i.test(lead);
  const leading = independent ? null : action.exec(lead);
  const predicate = forward ? gap : ref ? text.slice(contrast && contrast.end < m.index ? contrast.end : ref.end, m.index) : left;
  const { actions, plays } = adjacentActions(source, refs, clauseStart, stop);
  if (leading) actions.push(bindAction(leading, replacement ?? ref));
  if (when) actions.push(when.action);
  let ambiguous = false;
  const scopeEnd = when && !when.front ? when.to : stop;
  for (const { index, ...relative } of relatives) {
    if (index < clauseStart || index >= scopeEnd) continue;
    const excluded = unlike.find(({ ref: r }) => r.end <= index && /^\s*$/.test(syntax(r.end, index)));
    if (excluded?.ref.t.numbered) {
      plays.push({ ...relative, target: excluded.ref, dates: [] });
      continue;
    }
    const target = [ref, contrast, replacement, recorded, actual].find(r => r && r.end <= index &&
      /^\s*$/.test(syntax(r.end, index)));
    if (target) actions.push({ ...relative, target });
    else if (index >= end && /^\s*$/.test(syntax(end, index))) actions.push({ ...relative, target: ref });
    else ambiguous = true;
  }
  const pronoun = /^\s*,?\s*(?:and|but) ((?:I|you|white|black) [^,;.!?]*?\bit\b)/i.exec(text.slice(stop));
  const followup = pronoun && action.exec(pronoun[1]);
  if (followup) {
    if (contrast || replacement) ambiguous = true;
    else actions.push(bindAction(followup, ref));
  }
  const wording = source.slice(clauseStart, scopeEnd);
  const current = /\b(?:here|now|in this position)\b/i.test(wording) &&
    !/\b(?:was|wasn't|played|missed|would have been)\b/i.test(wording);
  const comparison = !ref && leading ? predicate.slice(leading.index + leading[0].length) : predicate;
  const denied = negative.test(comparison);
  // A beneficiary can qualify either the predicate or the option
  // ("best move for Black was X", "X was best for Black").
  const owners = [];
  const possessive = /\b(white|black)'s\s+$/i.exec(left);
  if (possessive) owners.push(possessive[1]);
  const intro = /(?:^|,)\s*for (white|black|me|you)\s*,/i.exec(left);
  if (intro) owners.push(intro[1]);
  for (const at of [end, ref?.end]) {
    if (at == null) continue;
    const owner = /^\s*,?\s*for (white|black|me|you)\b/i.exec(text.slice(at, stop));
    if (owner) owners.push(owner[1]);
  }
  return { ref, contrast, replacement, recorded, actual, actions, plays, current, wording, denied, ambiguous, unlike, owners };
}

// In a list of recommendations each "A instead of B" has its own
// recorded move B and pre-move ranking. No single subject covers the list.
function rankedReplacements(m, text, { refs, engine, positions, links, voss }, put) {
  if (!/ (?:wanted|preferred|recommended)$/i.test(m[0])) return false;
  const list = refs.filter(r => r.start >= m.index + m[0].length);
  if (list.length < 4 || !/^(?:instead of|rather than)$/i.test(text.slice(list[0].end, list[1].start).trim())) return false;
  const actor = /\b(you|I) (?:chose|played)\b/i.exec(text.slice(m.index, list[0].start))?.[1];
  for (let i = 0; i < list.length; i += 2) {
    const pick = list[i], actual = list[i + 1], turn = actual?.move;
    const first = turn?.fenBefore && engine?.positions?.find(p => p.fen === turn.fenBefore)?.top?.[0];
    const ok = first && !pick.invalid && !actual.invalid && pick.t.numbered && actual.t.numbered &&
      /^(?:instead of|rather than)$/i.test(text.slice(pick.end, actual.start).trim()) &&
      datedTurn(turn, [], pick.t) && norm(pick.t.token) === norm(first) && norm(first) !== turn.san &&
      (!actor || voss && side(actor, voss) === turn.color) &&
      (!links?.length || links.some(l => l.ply === turn.ply)) &&
      hasLegalSan(positions.board(turn.fenBefore).moves(), pick.t.token);
    const phrase = text.slice(pick.start, actual?.end ?? pick.end);
    put({ 0: phrase, index: pick.start }, turn, ok, ok ? turn.label + ', recorded first choice ' + first :
      'missing or conflicting recommendation at this turn');
  }
  return true;
}

function checkExcludedOption({ ref: other, start }, turn, { best, denied, color }, text, context, put) {
  const { history, engine, positions, add } = context;
  // A numbered exclusion may be a legal alternative, or a move on
  // another turn. Neither needs to have been played to be ranked.
  const { t } = other;
  const h = t.numbered && !datedTurn(turn, [], t) ? history.find(x => datedTurn(x, [], t)) : turn;
  const picks = h?.fenBefore && engine?.positions?.find(p => p.fen === h.fenBefore)?.top;
  const board = h?.fenBefore && positions.board(h.fenBefore);
  const moves = board?.moves();
  const owner = /\b(my|your|white's|black's) $/i.exec(other.lead)?.[1];
  const legalOption = moves && board.turn() === h.color && board.moveNumber() === h.num &&
    !other.invalid && hasLegalSan(moves, t.token);
  if (legalOption && norm(t.token) !== h.san) {
    add(t.raw, h, { ok: true, via: 'legal', origin: h.fenBefore, span: [other.start, other.end] });
  }
  const ranked = picks?.[0] && (best ? picks.some(s => norm(s) === norm(t.token)) : norm(picks[0]) === norm(t.token));
  const ok = legalOption && (!owner || color(owner) === h.color) && picks?.[0] &&
    hasLegalSan(moves, picks[0]) && ranked === denied;
  put({ index: start, 0: text.slice(start, other.end) }, h, ok, ok ?
    t.raw + ', recorded first choice ' + picks[0] : 'missing or conflicting rank for the excluded move');
}

function rankClaim(m, text, context, put) {
  const { refs, history, subject, linked, links, engine, voss, positions, add } = context;
  const { ref, contrast, replacement, recorded, actual, actions, plays, current, wording, denied, ambiguous, unlike, owners } = rankParts(m, text, refs);
  const options = [...new Set([ref, contrast, replacement, recorded, actual, ...actions.map(a => a.target)].filter(Boolean))];
  const dates = [...wording.matchAll(rankDate)];
  // Generic praise can be personal, or have no identifiable board. Only
  // resolve a named, dated nomination here. Leave shorthand to the
  // reaction verifier, which also knows the owner of the last move.
  if (/^(?:top|best|first) /i.test(m[0]) && (!ref || !ref.t.numbered && !dates.length ||
      /\b(?:my|your|our|their|his|her) $/i.test(text.slice(0, m.index)))) return;
  const color = word => /^white/i.test(word) ? 'w' : /^black/i.test(word) ? 'b' : voss && side(word, voss);
  for (const play of plays) checkPlay(play, context, color);
  const matches = h => datedTurn(h, dates) &&
    (!recorded || norm(recorded.t.token) === norm(h.san)) &&
    actions.every(a => h.color === color(a.actor)) && options.every(r => {
      const owner = /\b(my|your|white's|black's) $/i.exec(r.lead)?.[1];
      return datedTurn(h, [], r.t) && (!owner || h.color === color(owner));
    });
  const allowed = h => (!links?.length || links.some(l => l.ply === h.ply)) && (!linked || linked.ply === h.ply);
  let turn = linked ?? subject ?? (history.length === 1 ? history[0] : null);
  if (current) {
    // A current proposal is on the resulting board. Its link points to
    // the event that produced that board, not a later recorded move.
    const parent = linked ?? (links?.length === 1 ? history.find(h => h.ply === links[0].ply) : history.at(-1));
    if (!parent?.fenAfter || !allowed(parent)) return put(m, null, false, 'no current position at this link');
    const board = positions.board(parent.fenAfter);
    turn = { ply: parent.ply + 1, color: board.turn(), num: board.moveNumber(),
      fenBefore: parent.fenAfter, label: 'after ' + parent.label };
  } else if (options.some(r => r.t.numbered) || dates.length) {
    const turns = history.filter(h => allowed(h) && matches(h));
    const exact = turns.length === 1 ? turns[0] : turns.find(h => h.ply === turn?.ply);
    // A full move has two plies. Without a specific subject, let the
    // legal options resolve the side only if they fit exactly one board.
    // Do not select a position by looking for a favorable engine grade.
    if (!exact && turns.length === 2 && options.length && turns.every(h => h.fenBefore)) {
      const possible = turns.filter(h => {
        const legal = positions.board(h.fenBefore).moves().map(norm);
        return options.every(r => legal.includes(norm(r.t.token)));
      });
      turn = possible.length === 1 ? possible[0] : null;
    } else turn = exact;
  }
  if (!turn?.fenBefore || !matches(turn) || (!current && !allowed(turn)) || options.some(r => r.invalid)) {
    return put(m, null, false, 'rank has no matching mover, date and position');
  }
  // The gain predicate shares this exact option, including the board
  // before the move. A separate receipt checks whether it was played.
  if (ref && context.nominations) {
    const end = Math.max(m.index + m[0].length, ref.end, contrast?.end ?? 0,
      ...unlike.map(x => x.ref.end));
    context.nominations.push({ end, turn, token: ref.t.token });
  }
  const board = positions.board(turn.fenBefore);
  const candidates = engine?.positions?.find(p => p?.fen === turn.fenBefore)?.top;
  const top = candidates?.[0];
  const named = ref?.t.token ?? (actions.length ? top : turn.san);
  const legal = board.moves();
  const available = san => hasLegalSan(legal, san);
  // Legality belongs to this position even when its grade is missing.
  // Don't let a matching SAN in a prior game become the option receipt.
  const played = norm(named) === norm(turn.san);
  if (ref && available(named) && (!played || contrast || replacement || plays.length || unlike.length)) {
    add(ref.t.raw, turn, { ok: true, origin: turn.fenBefore, via: 'legal', span: [ref.start, ref.end] });
  }
  if (contrast?.t.numbered && norm(contrast.t.token) !== turn.san && available(contrast.t.token)) {
    add(contrast.t.raw, turn, { ok: true, origin: turn.fenBefore, via: 'legal', span: [contrast.start, contrast.end] });
  }
  const best = /^best move$/i.test(m[0]);
  for (const exclusion of unlike) {
    checkExcludedOption(exclusion, turn, { best, denied, color }, text, context, put);
  }
  if (!owners.every(owner => color(owner) === turn.color)) {
    return put(m, turn, false, 'the stated player does not move on this turn');
  }
  if (!top || !named || board.turn() !== turn.color || board.moveNumber() !== turn.num || !available(top) ||
      !available(named) || options.some(r => !available(r.t.token))) {
    return put(m, turn, false, 'no legal option and recorded first choice at this turn');
  }
  const first = norm(named) === norm(top);
  const actionOK = !ambiguous && actions.every(({ modifiers, verb, target }) => {
    if (/\b(?:could|should|would|might|can)\b/i.test(modifiers)) return !negative.test(modifiers);
    const happened = target ? norm(target.t.token) === norm(turn.san) : played;
    const missed = /^miss/i.test(verb);
    return !current && happened === (missed === negative.test(modifiers));
  });
  const near = /\b(?:within a whisker of|close to|nearly|almost|just (?:behind|off)) (?:the )?$/i.test(text.slice(0, m.index));
  const last = /\b(?:last|worst)\b/i.test(m[0]);
  // The engine records a first choice, not a complete ordering. A
  // different known first choice alone cannot establish last place.
  const gap = turn.bestCpHuman - turn.playedCpHuman;
  const measured = played && Number.isFinite(turn.bestCpHuman) && Number.isFinite(turn.playedCpHuman) &&
    Math.max(Math.abs(turn.bestCpHuman), Math.abs(turn.playedCpHuman)) < 9000;
  // Only 'best' admits the recorded tie band. First place is ordered.
  const verdict = near ? measured && gap >= 0 && gap <= 10 :
    best ? candidates.some(s => norm(s) === norm(named)) : first;
  const earlier = refs.find(r => r.start > m.index && /\bfollow[- ]up to\s*$/i.test(r.lead));
  const follows = !earlier || (!earlier.invalid && earlier.move?.ply < turn.ply &&
    earlier.move.color === turn.color && earlier.move.san === norm(earlier.t.token));
  const rankOK = last ? denied && first && board.moves().length > 1 :
    (!near || measured) && verdict !== denied;
  const ok = follows && rankOK && actionOK &&
    (!contrast || (norm(contrast.t.token) === norm(top)) === denied) &&
    (!replacement || norm(replacement.t.token) !== norm(named));
  for (const r of [recorded, actual]) {
    if (r && !r.t.numbered && norm(r.t.token) === norm(turn.san)) {
      add(r.t.raw, turn, { ok: true, via: 'history', span: [r.start, r.end] });
    }
  }
  const detail = best && !first && verdict ? ', among recorded best moves' : ', recorded first choice ' + top;
  put(m, turn, ok, last && !ok ? 'last place is not established by the recorded candidates' :
    (ref?.t.numbered ? ref.t.raw : turn.label) + detail + (near && measured ? ', difference ' + gap + ' cp' : ''));
}

const joinsMoves = /^\s*,?\s*(?:and(?: then| also)?|or|then|as well as|(?:along|together) with|plus)\s+(?:(?:my|your|white's|black's)\s+)?$/i;
const comma = /^\s*,\s*(?:(?:my|your|white's|black's)\s+)?$/i;

// In "Unlike A, B and C, D and E ..." the first comma is inside
// the exclusions. Require the list's conjunction and a later boundary.
function continuesPreface(refs, i, end) {
  for (let j = i + 1; j < refs.length && refs[j].end <= end; j++) {
    const gap = refs[j].lead.slice(refs[j - 1].end);
    if (comma.test(gap)) continue;
    return joinsMoves.test(gap) && refs[j + 1]?.end <= end &&
      comma.test(refs[j + 1].lead.slice(refs[j].end));
  }
  return false;
}

// Scope to the subject of the predicate, not to a fixed vocabulary of
// list separators. A completed clause can introduce another subject.
// A recap ("A escaped and B defended; both were ...") keeps both.
function rankScope(refs, end = Infinity) {
  const named = [], excluded = [];
  let previous, preface;
  for (const [i, r] of refs.entries()) {
    if (r.end > end) break;
    const gap = r.lead.slice(previous?.end ?? 0);
    // Look past any intervening object ("answered a threat of X").
    // A completed predicate followed by a new list belongs to the
    // earlier clause. Two predicates recapped by "both" stay together.
    const predicate = named.length && r.lead.slice(named.at(-1).end);
    const nextList = predicate && /\b(?:and|then)\s+(?:(?:my|your)\s+)?$/i.test(gap) &&
      /\b(?:was|were|has|had|did|\w+ed|took|won|met|gave|came|got|dealt)\b/i.test(predicate) &&
      /^\s*(?:,|and\b|as well as\b|(?:along|together) with\b)/i.test(r.tail);
    const separate = nextList || afterPremise(r.lead).length < gap.length || /\b(?:but(?! also)|whereas|although|yet|however)\b/i.test(gap) ||
      /\b(?:was played|(?:came|happened) (?:first|earlier|before))\b/i.test(gap) ||
      declaration.test(gap) ||
      /[a-z].*;/i.test(gap);
    if (separate) named.length = 0;
    const contrast = /\b(?:unlike|in contrast to)\s+(?:(?:my|your|white's|black's)\s+)?$/i.exec(gap);
    const temporal = /\b(?:after|before|since|following|compared (?:with|to))\s+(?:(?:my|your)\s+)?$/i.test(gap) ||
      /\bfrom\s+$/i.test(gap) && /^\s+onward/i.test(r.tail);
    if (contrast) preface = 'contrast';
    else if (temporal && !separate) preface = 'time';
    else if (preface && !joinsMoves.test(gap) && !(comma.test(gap) && continuesPreface(refs, i, end))) preface = null;
    if (preface === 'contrast') {
      const offset = contrast?.index ?? gap.search(/\S/);
      excluded.push({ ref: r, start: (previous?.end ?? 0) + offset });
    }
    // A destination or threat inside a predicate isn't a list member.
    const object = !r.t.numbered && /\b(?:on|(?:idea|threat) of|from|prepared|threatened|against)\s+$/i.test(gap);
    const compared = /\b(?:first|top) choice (?:instead of|rather than)\s+$/i.test(gap);
    if (!preface && !object && !compared) named.push(r);
    previous = r;
  }
  return { named, excluded };
}

export function rankSubjects(refs, end) {
  return rankScope(refs, end).named;
}

// Grades cannot resolve an ambiguous occurrence. Resolve the history
// first, narrowing by explicit links when the field supplies them.
function rankMove(r, { history, links, voss }) {
  if (r.t.numbered) return r.move;
  const candidates = history.filter(h => matchesRankSubject(r, h, voss) &&
    (r.ply == null || r.ply === h.ply) && (!links?.length || links.some(l => l.ply === h.ply)));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function matchesRankSubject(r, h, voss) {
  const actor = /\b(my|your|white's|black's)\s+$/i.exec(r.lead)?.[1];
  const color = /^white/i.test(actor) ? 'w' : /^black/i.test(actor) ? 'b' : voss && side(actor, voss);
  return h && !r.invalid && (!actor || color === h.color) &&
    (!r.t.numbered || r.move?.ply === h.ply) && norm(r.t.token) === h.san &&
    (!/[+#]$/.test(r.t.token) || h.label.endsWith(r.t.token));
}

// A completed rank predicate has its own evidence. Review links often
// identify only the later pair. For an ambiguous bare SAN they can still
// select a unique occurrence, but a grade can never select the turn.
const declaration = /^\s+(?:was|were)(n['’]t| not)?\s+(?:both |all )?(?:also |ranked |rated )*(?:a |the )?(?:(?:engine|computer|stockfish)['’]s )?(first|second|top)(?: choices?)?(?=\s*(?:[,;.!?]|$|\b(?:either|and|but|whereas|while|yet|although|then|here|there|instead of|rather than)\b))/i;

// A conditional ends before an independent conclusion.
// Keep an apposition, a list continuation or a parenthetical date with
// its subject. Slice only the syntax window, never the receipt text.
function afterPremise(lead) {
  const marker = /\b(?:if|whether|suppose|supposing|imagine)\b/i.exec(lead);
  if (!marker) return lead;
  // A comma directly after the marker opens an aside. It cannot end
  // a condition that has no subject yet. Mask the aside at equal width
  // so the end of the actual premise still maps to the original text.
  const start = marker.index + marker[0].length;
  const body = lead.slice(start).replace(/^\s*,[^,;]*,/, s => ' '.repeat(s.length))
    .replace(/,\s*[^,;]+,(?=\s*(?:was|were|is|are|ranked|rated|the (?:engine|top|first))\b)/gi, s => ' '.repeat(s.length));
  if (/^\s*,/.test(body)) return lead;
  lead = lead.slice(0, start) + body;
  const comma = lead.indexOf(',', start);
  if (comma < 0) return lead;
  const conclusion = lead.slice(comma + 1);
  // "If A, B and C were all ..." still has a single subject list.
  if (!/^\s*then\b/i.test(conclusion) &&
      /^(?:if|whether|suppose|supposing|imagine)\s+(?:(?:my|your) )?(?:\d+\.(?:\.\.)?\s*)?(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O(?:-O)?)[+#]?$/i.test(lead.slice(marker.index, comma))) return lead;
  return /^\s*(?:which|who|and|or|on move|at ply|for example|say)\b/i.test(conclusion) ? lead : conclusion;
}

// A negated rank is not a hypothetical introduction to the next list.
export function afterRankClause(gap, lead) {
  // The condition can start before a previous SAN. Reset the variation
  // exactly once, on the first reference in the conclusion.
  const conclusion = afterPremise(lead);
  const local = conclusion.length < gap.length ? conclusion : gap;
  return /\bnot\b/i.test(local) ? local.replace(declaration, '') : local;
}

// Apply modality to the local assertion. A question at the end need
// not put an earlier statement in doubt ("A was first, but was B?").
export function assertedRank(text, index) {
  // A coordinated premise may itself contain a contrast before the
  // question starts ("If A was first, but B was second, would ...?").
  if (/^\s*if\b[^;]*,\s*(?:but|and)\b/i.test(text.slice(0, index)) &&
      /,\s*(?:would|could|should)\b.*\?$/i.test(text.slice(index))) return false;
  const lead = afterPremise(text.slice(0, index)).split(/;|,\s*(?=(?:but|and|yet|then|was|were|did|do|is|what|why|how)\b)|\b(?:but|whereas|although|yet)\b/i).at(-1);
  if (/\b(?:if|whether|suppose|supposing|imagine|never said|didn['’]t say)\b/i.test(lead)) return false;
  if (!/\?\s*$/.test(text)) return true;
  if (/^\s*(?:do|did|is|are|was|were|can|could|would|what|why|how|which|who)\b/i.test(lead)) return false;
  return /(?:;|,|\b(?:but|and|yet)\b)\s*(?:(?:but|and|yet)\s+)?(?:was|were|did|do|is|are|can|could|would|what|why|how|which|who)\b/i.test(text.slice(index));
}

// Only an ordinal used to order events describes history. Explicit
// "ranked first" and "first choice" still require the position grade.
const bareSecond = /^\s+was second(?=\s*(?:[,;.!?]|$|(?:and|but|then|whereas)\b))/i;
function sequential(ref, next) {
  return /^\s+was first\s*[,;]?\s*(?:followed by|(?:and )?then)\b/i.test(ref.tail) ||
    next && /^\s+was first,? and\s+$/i.test(next.lead.slice(ref.end)) && bareSecond.test(next.tail);
}

function checkContrasts(text, context, put) {
  const { refs, positions, engine, voss } = context;
  const covered = new Set();
  function check(r, phrase, denied, second = false) {
    const move = rankMove(r, { ...context, links: null }) ?? rankMove(r, context);
    const top = move?.fenBefore && engine?.positions?.find(p => p.fen === move.fenBefore)?.top;
    // The runner-up in top[] can simply be a near tie. Only first
    // place has an explicit ordering in these records.
    const pick = second ? undefined : top?.[0];
    const ok = pick && matchesRankSubject(r, move, voss) && (norm(pick) === move.san) !== denied &&
      hasLegalSan(positions.board(move.fenBefore).moves(), pick);
    put(phrase, move, ok, ok ? move.label + ', recorded first choice ' + pick :
      'missing or conflicting rank at this turn');
  }

  const groups = [...text.matchAll(/\bwere (?:both |all )?(?:the )?(?:(?:engine|computer|stockfish)['’]s )?(?:first|top) choices?\b/gi)].filter(m => assertedRank(text, m.index));
  const predicates = [];
  let ordinal;
  for (const [i, ref] of refs.entries()) {
    const match = declaration.exec(ref.tail);
    if (ref === ordinal) continue;
    if (!assertedRank(text, ref.end)) {
      // An unplayed option in a question may still be legal here.
      // Identify its board without making any claim about the grade.
      const option = match || /^\s+(?:was|is) (?:the )?(?:top|best) move\b/i.test(ref.tail) || /^\s*,[^;]*?,\s*(?:was|were|is|are)\b/i.test(ref.tail) ||
        /\b(?:choice|move) (?:was|is) $/i.test(ref.lead);
      if (option && ref.t.numbered && !ref.move && !ref.invalid) {
        const turn = context.history.find(h => datedTurn(h, [], ref.t));
        if (turn?.fenBefore && hasLegalSan(positions.board(turn.fenBefore).moves(), ref.t.token)) {
          context.add(ref.t.raw, turn, { ok: true, origin: turn.fenBefore, via: 'legal', span: [ref.start, ref.end] });
        }
      }
      continue;
    }
    const next = refs[i + 1];
    if (match && sequential(ref, next)) {
      const move = rankMove(ref, context);
      const later = next && rankMove(next, context);
      if (next && bareSecond.test(next.tail)) ordinal = next;
      const ok = matchesRankSubject(ref, move, voss) && (!next || matchesRankSubject(next, later, voss) && move.ply < later.ply);
      put({ index: ref.start, 0: ref.t.raw }, move, ok, ok ? 'history' : 'moves are not in this order');
      continue;
    }
    const prior = predicates.at(-1);
    if (!match && prior?.match && prior.ref === refs[i - 1] && /\b(?:while|whereas|but)\s+$/i.test(ref.lead)) {
      const omitted = /^\s+was(?:n['’]t| not)(?=[.!?]|$)/i.exec(ref.tail);
      if (omitted) check(ref, { index: ref.start, 0: ref.t.raw + omitted[0] }, true);
    }
    if (match) predicates.push({ ref, match, index: ref.end });
    else if (/^\s+were played\b/i.test(ref.tail)) predicates.push({ index: ref.end });
  }
  // Links can also identify the pair introduced by 'A and B were
  // played. Both ...'. They must not redate an independent ranking.
  const linkedPair = predicates.some(p => !p.match && rankSubjects(refs, p.index).length >= 2);
  if (/\b(?:unlike|in contrast to)\b/i.test(text)) {
    for (const { ref, start } of rankScope(refs).excluded) {
      const phrase = { index: start, 0: text.slice(start, ref.end) };
      const predicate = predicates.find(p => p.index >= ref.end) ?? predicates.at(-1);
      if (!predicate) {
        // A shared rank can follow a descriptive clause without being
        // adjacent to its last SAN ("... escaped; both were ...").
        if (groups.length) check(ref, phrase, true);
        continue;
      }
      // The singular nomination checks its own exclusions on the
      // appropriate option boards, even when they were never played.
      if (predicate.match && /^\s+was/i.test(predicate.match[0]) &&
          (predicate.ref.t.numbered || /\b(?:engine|computer|stockfish)\b/i.test(predicate.match[0]))) continue;
      if (predicate.match) check(ref, phrase, !predicate.match[1]);
      else {
        const move = rankMove(ref, { ...context, links: null });
        if (move) put(phrase, move, false, move.label + ' was also played');
      }
    }
  }
  for (const { ref: r, match: predicate } of predicates) {
    // The main group receives one receipt with all of its subjects.
    if (!predicate || groups.some(g => g.index + g[0].length === r.end + predicate[0].length)) continue;
    // A singular nomination describes an option, even alongside a
    // group of historical moves. Reuse rankClaim's legal board, actor,
    // action and date checks. Narrow group links may omit this turn.
    if (/^\s+was/i.test(predicate[0]) && !/^second$/i.test(predicate[2])) {
      const explicit = /\b(?:engine|computer|stockfish)['’]s/i.test(predicate[0]);
      if (explicit && !groups.length && !linkedPair) continue;
      if (r.t.numbered || explicit) {
        const end = r.end + predicate[0].length;
        const index = r.end + predicate[0].search(/\b(?:engine|computer|stockfish|first|top)\b/i);
        const local = (groups.length || linkedPair) && r.t.numbered ? { ...context, links: null, linked: null } : context;
        rankClaim({ index, 0: text.slice(index, end) }, text, local, put);
        covered.add(end);
        continue;
      }
    }
    const members = /^\s+were/i.test(predicate[0]) ? rankSubjects(refs, r.end) : [r];
    for (const member of members) {
      const end = member === r ? r.end + predicate[0].length : member.end;
      // End the span on the exact rank wording so the broader engine
      // matcher won't independently accept a near tie on another board.
      const start = member === r && / choices?$/i.test(predicate[0])
        ? r.end + predicate[0].toLowerCase().lastIndexOf(predicate[2].toLowerCase()) : member.start;
      check(member, { index: start, 0: text.slice(start, end) }, !!predicate[1], /^second$/i.test(predicate[2]));
      if (member === r) covered.add(end);
    }
  }
  return covered;
}

export function choiceChecks(text, context) {
  const { refs, subject, linked, links, voss, positions, add } = context;
  const put = (m, turn, ok, detail) => add(m[0], turn, { ok: !!ok, ...(ok ? { via: detail } : { why: detail }),
    span: [m.index, m.index + m[0].length] });
  const assessment = rankAssessment(text, context.history, voss, context.written, links);
  if (assessment) {
    const { claim, turn, ok, evidence } = assessment;
    const index = text.lastIndexOf(claim);
    add(claim, turn, { ok, span: [index, index + claim.length],
      ...(evidence ? { via: evidence } : ok ? { datedEvaluation: true, via: turn.label + ', recorded evaluation ' + turn.playedCpHuman + ' cp for you' }
        : { why: 'no matching recorded evaluation' }) });
  }
  const covered = /\b(?:unlike|in contrast to|first|second|top|best move)\b/i.test(text) && checkContrasts(text, context, put);
  for (const re of [exclusive, rank]) {
    for (const m of text.matchAll(re)) {
      const lead = text.slice(0, m.index);
      // A grade total or an entire range has no single subject. Ranges
      // are checked separately by historyChecks.
      if (re === rank && /(?:\bmoves graded: \d+|\bmove\(s\) matched|\bfrom \d+\.[^,;]+ (?:through|to) \d+\.[^,;]+) (?:the )?$/i.test(lead)) continue;
      if (/\b(?:look for|whether|what is|don't assume that's|(?:try to |need to |should )find) (?:the |your |my )?$/i.test(lead) ||
          /^find (?:the |your )?$/i.test(lead) || (re === rank ? !assertedRank(text, m.index) : /\?$/.test(text))) continue;
      if (re === rank) {
        if (covered && covered.has(m.index + m[0].length)) continue;
        if (rankedReplacements(m, text, context, put)) continue;
        const group = /\b(?:were (?:both |all )?|each was )(?:the )?$/i.test(lead);
        if (!group && /choices$/i.test(m[0])) continue;
        if (group) {
          const named = rankSubjects(refs, m.index).map(r => ({ ...r, move: rankMove(r, context) }));
          const distinct = new Set(named.map(r => r.move?.ply));
          const pair = /\b(?:were both|both were) (?:the )?$/i.test(lead);
          if (distinct.has(undefined) || named.length < 2 || pair && named.length !== 2 ||
              distinct.size !== named.length || /\blast\b/i.test(m[0])) {
            put(m, null, false, 'no distinct dated subjects for this comparison');
            continue;
          }
          const ok = named.every(r => {
            const h = r.move;
            const top = h && context.engine?.positions?.find(p => p.fen === h.fenBefore)?.top?.[0];
            return top && matchesRankSubject(r, h, voss) && norm(top) === h.san &&
              hasLegalSan(positions.board(h.fenBefore).moves(), r.t.token) &&
              (!links?.length || links.some(l => l.ply === h.ply));
          });
          // Keep the bare SAN on its historical board even when it is
          // also legal in the final position.
          for (const r of named) {
            if (!r.t.numbered) {
              add(r.t.raw, r.move, { ok: true, via: 'history', span: [r.start, r.end] });
            }
          }
          // One phrase, one receipt. Do not imply that all the choices
          // were evaluated at the position of any single move.
          put(m, null, ok, ok ? 'recorded first choices ' + named.map(r => r.move.label).join(', ') :
            'missing or conflicting individual ranks');
          continue;
        }
        rankClaim(m, text, context, put);
        continue;
      }
      if (/\b(?:not|never|isn't|wasn't) (?:the |your |my )?$/i.test(lead)) continue;
      const before = refs.findLast(r => r.end <= m.index && !/[,;]|\b(?:but|then)\b/i.test(lead.slice(r.end)));
      const after = refs.find(r => r.start >= m.index && /^\s*(?:(?:is|was|with|at)\s+|[:—-]\s*)?$/i.test(text.slice(m.index + m[0].length, r.start)));
      const ref = after ?? before;
      const turn = ref?.move ?? subject;
      const clause = lead.split(/[,;]|\b(?:but|then)\b/i).at(-1) + text.slice(m.index).split(/[,;]|\b(?:but|then)\b/i)[0];
      const dates = [...clause.matchAll(/\b(ply|move) (\d+)\b/gi)];
      const actor = /\b(my|your) $/i.exec(lead)?.[1] ?? (ref && /\b(my|your|I played|you played) $/i.exec(ref.lead)?.[1]) ?? /^ (you|I) (?:had|found|played)\b/i.exec(text.slice(m.index + m[0].length))?.[1];
      const date = ref?.t.numbered && /^(\d+)\.(\.\.)?/.exec(ref.t.raw);
      const matches = turn?.fenBefore && (!date || turn.num === +date[1] && turn.color === (date[2] ? 'b' : 'w')) &&
        !ref?.invalid && (!ref || norm(ref.t.token) === norm(turn.san)) &&
        (!links?.length || links.some(l => l.ply === turn.ply)) && dates.every(d => (/ply/i.test(d[1]) ? turn.ply : turn.num) === +d[2]) && (!linked || turn.ply === linked.ply) && (!actor || voss && side(actor, voss) === turn.color);
      const moves = matches && positions.board(turn.fenBefore).moves();
      const sole = moves?.length === 1 && norm(moves[0]) === norm(turn.san);
      const evaluation = /\b(?:good|winning|safe|saving|viable|decent|reasonable|playable|strong|sensible|way to)\b/i.test(m[0]) ||
        /^ (?:that|which|to) (?:kept|keeps?|held|holds?|save[ds]?|wins?|won)\b/i.test(text.slice(m.index + m[0].length));
      // A unique graded defence and a sole legal reply are different claims.
      // Use the same separation as the grade, tied to the played first choice.
      const grade = matches && context.engine?.positions?.find(p => p.fen === turn.fenBefore);
      const holds = ref?.t.numbered && grade?.only && grade.top?.length === 1 && norm(grade.top[0]) === turn.san &&
        norm(grade.played) === turn.san && moves.some(s => norm(s) === turn.san) &&
        turn.onlyMoveGap >= 0.15 && turn.bestCpHuman === turn.playedCpHuman &&
        // A relative lead among sampled replies does not certify that
        // any of them holds. Require a recorded non-losing score.
        Number.isFinite(turn.playedCpHuman) && turn.playedCpHuman >= 0 &&
        // The runner-up must actually lose the balance. Account for
        // rounding in the saved three-decimal win-chance gap.
        winChances(turn.bestCpHuman) - turn.onlyMoveGap + 0.0005 <= winChances(-150) &&
        !/legal|possible|winning/i.test(m[0]) &&
        !/^ (?:that|which|to) (?:kept|keeps?|wins?|won|save[ds]?|held (?:my|your|the) (?:advantage|edge))/i.test(text.slice(m.index + m[0].length));
      const ok = holds || sole && (!evaluation || /#$/.test(moves[0]));
      put(m, turn, ok, holds ? 'only good move in the recorded grade' : ok ? 'sole legal move' : 'alternatives or outcome not ruled out at this turn');
    }
  }

  for (const m of text.matchAll(/\buncovered (my|your) ([a-h][1-8]) rook on (my|your) ([a-h][1-8]) (knight|bishop|pawn|queen|rook)\b/gi)) {
    const h = subject, color = side(m[1], voss);
    const b = h?.fenAfter && positions.board(h.fenAfter), prior = h?.fenBefore && positions.board(h.fenBefore);
    const target = { knight: 'n', bishop: 'b', pawn: 'p', queen: 'q', rook: 'r' }[m[5].toLowerCase()];
    const ok = prior && b && h.color === color && color !== side(m[3], voss) &&
      [prior, b].every(board => board.get(m[2])?.type === 'r' && board.get(m[4])?.type === target && board.get(m[4]).color !== color) &&
      b.attackers(m[4], color).includes(m[2]) && !prior.attackers(m[4], color).includes(m[2]);
    put(m, h, ok, ok ? 'rook attack opened by ' + h.label : 'no such discovered attack');
  }
  for (const m of text.matchAll(/\b(?:(my|your|the) queen|she(?:'s the one who)?) (?:has to|must|is forced to) move\b/gi)) {
    const h = subject;
    if (!h?.fenAfter) { put(m, h, false, 'no position'); continue; }
    const board = positions.board(h.fenAfter), color = board.turn();
    const queens = board.findPiece({ type: 'q', color });
    const replies = positions.legal(h.fenAfter);
    const dates = [...text.matchAll(/\b(move|ply) (\d+)\b/gi)];
    const ok = dates.every(d => +d[2] === (/ply/i.test(d[1]) ? h.ply + 1 : board.moveNumber())) &&
      queens.length === 1 && (!m[1] || /^the$/i.test(m[1]) || side(m[1], voss) === color) &&
      replies.length && replies.every(r => r.from === queens[0]);
    put(m, h, ok, ok ? 'all legal replies move the queen' : 'no proof the queen must move');
  }
}

export const rankPredicate = /^(my|your) (pawn|bishop|knight|rook|queen|king) (?:(?:took|captured) (my|your) (pawn|bishop|knight|rook|queen)(?: on (?<target>[a-h][1-8]))?|(can|cannot|can’t|can't) move to ([a-h][1-8])(?: now)?|(?:now )?(?:guards|defends) ([a-h][1-8]))$/i;

// Parse a continuation from the end of the rank itself. Introductory
// praise, the subject and any dates remain intact for the rank verifier.
const choiceLead = /^(?:(?:good|fine|well played|nice)[,:!–—]?\s+)?(?:that|this|it|[KQRBN0-9][^ ]*) was $/i;
const continuation = /^(?:\s*[,;:–—-]\s*|\s+)(?:(and|but|yet|so|though|however|although)\b,?\s+)?(.+?)[.!]?$/i;
export function choiceTail(text) {
  // Equivalent single-move ranks can introduce the same parry claim
  // without a sentence break. Leave unrelated rewrites unchanged.
  const phrase = /\bengine['’]s top choice\b/i.exec(text) ??
    (/parrying threats/i.test(text) && text.matchAll(rank).next().value);
  if (!phrase) return;
  const end = phrase.index + phrase[0].length;
  const tail = continuation.exec(text.slice(end));
  if (tail) return { end, claim: tail[2] };
}

// Simple postpositive rankings can be narrowed before general
// verification. Do not guess the turn of an unlinked review fragment.
export function rankedSubject(text, tail, history, review, links) {
  const lead = text.slice(0, tail.end);
  const ref = /(?:^|\s)((?:\d+\.(?:\.\.)?)?[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?|that|this|it) was (?:the )?(?:(?:engine|computer|stockfish)['’]s )?(?:(?:first|top) choice|(?:best|top) move)$/i.exec(lead)?.[1];
  if (!ref) return;
  const date = /^(\d+)\.(\.\.)?/.exec(ref);
  const turn = date ? history.find(h => h.num === +date[1] && h.color === (date[2] ? 'b' : 'w')) :
    links?.length === 1 ? history.find(h => h.ply === links[0].ply) : !review && history.at(-1);
  if (!turn || links?.length && !links.some(l => l.ply === turn.ply)) return;
  const token = /^(?:that|this|it)$/i.test(ref) ? turn.recordedSan ?? turn.san : ref.slice(date?.[0].length ?? 0);
  return { turn, token, end: tail.end };
}

// A continuation about the position needs the grade of the played
// move. Never borrow the review's final evaluation or the score of
// the best alternative. Grades in history are in the human's frame.
// The activity verifier covers the effort only. Separate any modifier
// before deciding whether it describes this position or a different fact.
const activity = /^(you|I|we|white|black) (?:kept|keep) (?:fighting|defending|parrying threats)\b(?: well\b)?(?: under pressure\b)?/i;
// Hypothetical reactions by other players are commentary, not a
// statement about the game's evaluation or result. Require a complete idiom.
const subjective = /^in a position (?:most|many|some) (?:people|players) (?:would|might)(?:['’]ve| have) (?:resigned|given up|abandoned|thrown (?:away|out the window))$/i;

// A checking capture may lose its check but still win the victim.
// Require a newly available reply that recovers the material without
// hanging the recapturing piece. Stay within the immediate exchange.
function answeredCapture(move) {
  if (VALUES[move.piece] < VALUES[move.captured] || move.promotion) return false;
  return new Chess(move.after).moves({ verbose: true }).some(reply =>
    reply.to === move.to && reply.captured &&
    !new Chess(reply.after).moves({ verbose: true }).some(counter => counter.to === move.to));
}

// A parry tag nominates an idea. Even when the grade prefers a
// different reply, the original capture or check may still work.
function preventedThreat(h, board) {
  if (!h.threat || !h.uci || !h.tags?.some(t => t.tag === 'parried_threat')) return false;
  try {
    const fen = nullMoveFen(h.fenBefore);
    if (!fen) return false;
    const idea = new Chess(fen).move(h.threat);
    if (idea.san !== h.threat) return false;
    // Track the attack through changed SAN disambiguation. In particular,
    // the same destination can stay legal without the threatened capture.
    const replies = board.moves({ verbose: true, piece: idea.piece })
      .filter(m => m.to === idea.to && (m.from === idea.from || norm(m.san) === norm(idea.san)));
    // Removing one effect cannot vouch for the others. In particular,
    // a mate can become an answerable check, but a check becoming
    // mate, or a mating capture becoming a quiet mate, still fails.
    const mate = idea.san.endsWith('#');
    const check = idea.san.endsWith('+');
    if (!mate && !check && !idea.captured) return false;
    return replies.every(reply => {
      if (reply.san.endsWith('#') || (check && reply.san.endsWith('+'))) return false;
      if (idea.captured && reply.captured) {
        return (mate || check) && answeredCapture(reply) && !answeredCapture(idea);
      }
      return true;
    });
  } catch { /* incomplete or inconsistent history */ }
  return false;
}

// Local plies start at one even when the opening FEN starts on
// Black's turn or at a later move number. Replay through the linked
// turn, using the board counters only for the displayed dates.
function defensesThrough(history, turn, actor) {
  if (!history[0]?.fenBefore || history[turn.ply - 1] !== turn) return [];
  const defenses = [];
  try {
    const board = new Chess(history[0].fenBefore);
    for (let i = 0; i < turn.ply; i++) {
      const h = history[i];
      const number = board.moveNumber();
      if (h.ply !== i + 1 || h.color !== board.turn() || (i > 0 && h.fenBefore !== board.fen())) return [];
      const played = board.move(h.recordedSan ?? h.san);
      const label = number + (played.color === 'w' ? '.' : '...') + played.san;
      if (played.lan !== h.uci || h.label !== label || played.after !== h.fenAfter) return [];
      if (h.color === actor && preventedThreat(h, board)) defenses.push(h);
    }
  } catch { return []; }
  return defenses;
}

const parry = /^(you|I|we|white|black) (?:kept|keep) parrying threats\b/i;

// A player's nth move counts that seat's actual turns from the game
// start. A numbered move uses the FEN counter and a ply is local.
const defenseDate = new RegExp(String.raw`\b(?:(your|my|white['’]s|black['’]s)\s+)?(?:(${OW})\s+(move|ply)|(move|ply)\s+(${NW}))\b(?:\s+by\s+(you|me|white|black)\b)?`, 'gi');

// Excluding or imagining a board is not an instruction to adopt it.
// Match the whole request, not just the noun nearest the boundary.
const excludedBoard = /\b(?:not|never|ignore|forget|disregard|avoid|instead of|rather than|without|if|unless|would|might|suppos(?:e|ing)|imagine|\w+n['’]t)\b/i;
const boardRequest = /^(?:as before,\s*)?(?:now[, ]+)?(?:please )?(?:(look at|focus on|consider|review|show me|go back to) )?(?:the )?(?:board|position)(?: (?:immediately|just|right))?$/i;
const singlePly = /(?:^| )(?:one|1|a) (?:ply|half[- ]move)$/i;
const actionBreak = /\s*([,;:–—]|\s-\s|\b(?:and|but|then)\b)\s*/i;

// Join a prohibition to its outer action before splitting clauses. A
// paired interruption is whitespace here, not an action boundary. This
// keeps both a modified verb and its objects under the prohibition.
const prohibition = /(?:^not|\bnever|\b(?:do|must|should|can|could|would|will) not|\b\w+n['’]t)\b/i;
const interruption = new RegExp('(' + prohibition.source + ')' +
  String.raw`(?:\s*(?:\([^()]*\)|—[^—]*—|–[^–]*–| - [^-]*? - |,[^,;:—–]+,))+`, 'gi');

// Commas can also separate successive modifiers of the same action.
// Skip adverbs and prepositional adjuncts while looking for an outer
// predicate. Skip grammatical particles by word, never by suffix:
// even a single word ending in -ly can be the whole command.
const focusParticle = /^(?:even|just|right|very|only|simply|merely)$/i;
const actionAdverb = /^(?:ever|now|yet|still|please|again|once|always|also|then|here|there|immediately|briefly)$/i;
const actionPreposition = /^(?:at|by|during|for|from|in|into|of|on|over|through|to|under|until|with|without|within|before|after|despite|as)$/i;
const actionDeterminer = /^(?:a|an|the|this|these|that|those|any|some|each|every|no|whatever|my|our|your|his|her|their)$/i;
const actionQuantity = new RegExp('^(?:single|few|several|many|much|little|half|' + NW + ')$', 'i');

// A preposition can introduce a modified quantity, not just a noun.
// Keep the focus particles inside that phrase. Time and place adverbs
// can themselves complete the phrase. Only a focus particle can
// modify the object without consuming it ("for just once").
function afterAdjunct(words, i) {
  while (i < words.length) {
    const word = words[i];
    if (/^(?:as|so)$/i.test(word) && actionQuantity.test(words[i + 1]) && /^as$/i.test(words[i + 2])) {
      i += 3;
    } else if ((/^(?:more|less|fewer)$/i.test(word) && /^than$/i.test(words[i + 1])) ||
               (/^at$/i.test(word) && /^(?:least|most)$/i.test(words[i + 1]))) {
      i += 2;
    } else if (focusParticle.test(word) || actionDeterminer.test(word) || actionQuantity.test(word)) {
      i++;
    } else {
      break;
    }
  }
  return i + 1; // include the object, or leave an incomplete phrase pending
}

// A semicolon or explicit transition can separate two commands. At
// a loose comma after a prepositional phrase, extra words alone do
// not prove a verb. Require a complement or leave the scope unresolved.
function actionHead(body, looseComma) {
  const words = body.trim().split(/\s+/);
  let adjunct = false;
  for (let i = 0; i < words.length;) {
    if (actionAdverb.test(words[i]) || focusParticle.test(words[i])) {
      i++;
    } else if (actionPreposition.test(words[i])) {
      adjunct = true;
      i = afterAdjunct(words, i + 1);
    } else {
      const next = words[i + 1];
      if (adjunct && looseComma) {
        // An "of" phrase can extend the noun rather than start a verb's object.
        if (/^of$/i.test(next) || !(actionPreposition.test(next) || actionDeterminer.test(next) ||
            /^(?:I|we|you|he|she|they|it|me|us|him|her|them)$/i.test(next))) return null;
      }
      return words[i];
    }
  }
}

function pendingAction(parts) {
  let pending = false;
  const transition = /^(?:instead|then|but|and)$/i;
  // Captured separators distinguish an unmarked comma from the end
  // of a clause or a transition to another command.
  for (let i = 0; i < parts.length - 1; i += 2) {
    const part = parts[i];
    const negative = prohibition.exec(part);
    if (!pending && !negative) continue;
    const body = negative ? part.slice(negative.index + negative[0].length) : part;
    const looseComma = parts[i + 1] === ',' &&
      !transition.test(parts[i + 2] || parts[i + 3]);
    const head = actionHead(body, looseComma);
    if (head === null) return null;
    if (head && /^(?:if|unless|instead|rather|whether|whatever|however)$/i.test(head)) return null;
    // An intervening clause with its own subject cannot be the
    // imperative governed by the outer auxiliary.
    pending = !head || /^(?:I|we|he|she|they|it)$/i.test(head);
  }
  return pending;
}

// A new imperative has its own polarity. A second object without
// a verb still shares the first action ("ignore A and B").
function boardAction(lead) {
  const parts = lead.trim().replace(interruption, '$1 ').split(actionBreak);
  const local = parts.at(-1);
  const distance = singlePly.exec(local);
  const request = boardRequest.exec(local.slice(0, distance?.index));
  const pending = pendingAction(parts);
  if (pending == null) return null;
  const separate = parts.length > 1 && request?.[1] && !pending;
  if (separate && /\b(?:if|unless|suppos(?:e|ing)|imagine)\b/i.test(lead)) return null;
  return {
    separate,
    excluded: excludedBoard.test(separate ? local : lead),
    relative: !!request || distance?.index === 0,
    distance: !!distance,
  };
}

// Detached adverbs have no board as their object. Ignore only that
// occurrence, since another clause may still switch the requested time.
const turnBoundary = /\b(?:(?<=\b(?:ply|plies|moves?) )earlier|before|prior to|after|following|(?:start|beginning|end) of)\b/gi;
function timeCues(text) {
  return [...text.matchAll(turnBoundary)].filter(m => {
    const rest = text.slice(m.index + m[0].length);
    if (/^after$/i.test(m[0])) return !/^\s+all\b(?=\s*[,;:.!?…—])/i.test(rest);
    if (!/^before$/i.test(m[0])) return true;
    if (!rest || /^\s*[.!?…]/.test(rest)) {
      // "I saw it before" has no object, but a board request or
      // distance still selects a time even without a repeated SAN.
      const lead = text.slice(0, m.index).trim();
      return (excludedBoard.test(lead) && /\b(?:board|position)$/i.test(lead)) ||
        /\b(?:plies|ply|moves?|immediately|right|just)$/i.test(lead) ||
        /(?:^|\b(?:look at|consider|focus on|show|review|to) )(?:the )?(?:board|position)\b[^,;.!?]*$/i.test(lead);
    }
    return !(/^\s*[,;:—]/.test(rest) && /\bas\s+$/i.test(text.slice(0, m.index)));
  });
}

const turnLead = /^(?:(you|I|white|black)\s+(?:made|played|make|play)\s+|(?:making|playing)\s+)?(?:the\s+)?$/i;

const phaseShift = /\b(?:(?:back|rewind|return(?:ing)?) to|revisit) (?:the |our |an? )?(?:very )?(?:opening|middlegame|endgame|earlier|previous|later|(?:start|beginning|end)(?! of ))\b/i;
const returnToTurn = /\b(?:(?:back|rewind|return(?:ing)?) to|revisit)\s+(?:[^,;.!?]*?\b(?:move|ply)\b|\d+\.)/i;
// A bare square can name a move in a review instruction. Inside a
// discarded account of piece motion it is only a destination.
const reviewLead = /^(?:(?:now|please|then|let['’]s|you can|you should) )*(?:(?:(?:go|look|think|jump|take (?:me|us)) )?back to|rewind to|return(?:ing)? to|revisit)\s+/i;
function revisitSquare(text) {
  // An imperative starts its own clause. A verb governed by the
  // moving piece ("had to go back") is not a review instruction.
  return text.split(/[,;:—]|\b(?:and|but)\b/i).some(raw => {
    const clause = raw.trim();
    const lead = reviewLead.exec(clause);
    return lead && /^[KQRBN]?[a-h]?x?[a-h][1-8]\b/i.test(clause.slice(lead[0].length));
  });
}

// A dated move names the event even when the requested position is
// immediately before it. Keep that event for link and actor validation.
function defenseTurn(text, history, voss, anchor, refs, established) {
  let ply = anchor?.before ?? anchor;
  if (phaseShift.test(text)) return null;
  const dates = [...text.matchAll(defenseDate)];
  const events = [...dates, ...refs.map(r => ({ index: r.start, ref: r }))].sort((a, b) => a.index - b.index);
  let before, offset = 0;
  const seat = name => /^(white|black)/i.test(name) ? name[0].toLowerCase() : voss && side(name, voss);
  for (const date of events) {
    const lead = text.slice(offset, date.index);
    offset = date.index;
    const times = timeCues(lead);
    if (times.length > 1) return null;
    const time = times[0];
    const clause = time && turnLead.exec(lead.slice(time.index + time[0].length).trimStart());
    if (time && !clause) return null;
    // An alias identifies the event without choosing a side of it.
    // Only explicit timing can change the inherited board.
    if (time) {
      const prior = /^(before|prior to|start|beginning)/i.test(time[0]);
      const action = boardAction(lead.slice(0, time.index));
      if (!action) return null;
      if (action.excluded) {
        if (!established || prior === !!anchor?.before) return null;
      } else {
        if (before != null && before !== prior) return null;
        before = prior;
      }
    }
    const speaker = clause?.[1];
    if (date.ref) {
      if (!date.ref.move || (speaker && seat(speaker) !== date.ref.move.color)) return null;
      continue;
    }
    const [, owner, ordinal, ordinalUnit, unit, number, by] = date;
    const actor = owner ?? by ?? speaker;
    const color = actor && seat(actor);
    if ((actor && !color) || (owner && by) || (speaker && seat(speaker) !== color)) return null;
    const n = numOf(ordinal ?? number);
    const turns = color ? history.filter(h => h.color === color) : history;
    const local = /ply/i.test(ordinalUnit ?? unit);
    const candidates = ordinal && color && !local ? turns.slice(n - 1, n)
      : turns.filter(h => (local ? h.ply : h.num) === n);
    // An unqualified move number can denote either half of a turn.
    // Never use the terminal position to settle that ambiguity.
    if (ply == null && candidates.length === 1) ply = candidates[0].ply;
    if (!candidates.some(h => h.ply === ply)) return null;
  }
  const rest = text.slice(offset);
  const cues = timeCues(rest);
  if (cues.length) {
    // A relative instruction needs a known event. Only its two
    // adjacent boards are supported. Never round a longer offset.
    if (ply == null || before !== undefined) return null;
    let omitted;
    for (const cue of cues) {
      if (!/^(?:before|after|earlier)$/i.test(cue[0])) return null;
      const lead = rest.slice(0, cue.index);
      const action = boardAction(lead);
      if (!action) return null;
      const prior = /^(?:before|earlier)$/i.test(cue[0]);
      if (action.excluded) {
        if (omitted != null && omitted !== prior) return null;
        omitted = prior;
      } else {
        if (!action.relative || (action.distance && !prior)) return null;
        if (before != null && before !== prior) return null;
        before = prior;
      }
    }
    const last = cues.at(-1);
    const tail = rest.slice(last.index + last[0].length).trim();
    // Only a separate aside may follow the last board instruction.
    if (!/^[.!?…]*$/.test(tail) && !(tail.search(actionBreak) === 0 && excludedBoard.test(tail) &&
        !/\b(?:board|position|move|ply)\b/i.test(tail))) return null;
    if (omitted != null) {
      if (before === undefined) return established && omitted !== !!anchor?.before ? anchor : null;
      if (omitted === before) return null;
    }
  }
  if (before === undefined) return anchor ?? ply;
  return before && ply != null ? { before: ply } : ply;
}

// A rejected time switch leaves no usable board. Unlike a disputed
// rank it can be superseded by an independently dated played move.
const discardedTime = Symbol('discarded time');

// The event parser may mark a repeated SAN as hypothetical even when
// the negative belongs to an earlier clause. An incidental "not" only
// permits a restatement through a distinct board request.
function negativeRestatement(lead) {
  const time = /\b(?:before|after) $/i.exec(lead);
  if (!time) return false;
  const prefix = lead.slice(0, time.index);
  if (!/\b(?:board|position)(?: (?:immediately|just|right))? $/i.test(prefix)) return false;
  return /\b(?:do not|never|don['’]t)\b/i.test(prefix) ||
    (/\bnot\b/i.test(prefix) && boardAction(prefix)?.separate);
}

function freshDate(refs) {
  if (refs.length !== 1) return false;
  const [ref] = refs;
  return ref.cited && ref.t.numbered && /^[.!]?$/.test(ref.tail.trim()) &&
    /^(?:now[, ]+)?(?:before|after)\s+$/i.test(ref.lead);
}

// Keep the rank verifier's decision through neutral asides. An
// unresolved or rejected rank (null) must not become an undated claim
// (undefined), which could legitimately refer to the complete game.
export function rankPly(text, checks, priorPly, context) {
  const matches = [...(text ?? '').matchAll(rank)];
  if (!matches.length) {
    if (/\b(?:ranked first|was best)\b/i.test(text)) return null;
    if (priorPly === null) return null;
    if (!checks) {
      if (text && (phaseShift.test(text) || returnToTurn.test(text) || revisitSquare(text) || timeCues(text).length)) {
        return discardedTime;
      }
      return priorPly;
    }
    if (!context) return priorPly;
    const { history, voss, links, resolved } = context;
    if (priorPly === discardedTime) {
      if (!freshDate(resolved.refs)) return discardedTime;
      priorPly = undefined;
    }
    // Without a rank a unique link or an independently resolved
    // played move can still date the observation.
    const anchor = priorPly ?? (links?.length === 1 ? links[0].ply : resolved.refs[0]?.move?.ply);
    // A negated request can mark even a repeated label as hypothetical.
    // Only use that label to confirm an already established event, and
    // require an exact match to the label in the played history.
    let refs = resolved.refs;
    const [ref] = refs;
    if (priorPly != null && refs.length === 1 && !ref.cited && !ref.proposal &&
        ref.t.numbered && /^[.!]?$/.test(ref.tail.trim()) && negativeRestatement(ref.lead)) {
      const move = history.find(h => h.ply === (anchor?.before ?? anchor));
      if (move?.label === ref.t.raw) refs = [{ ...ref, move, cited: true }];
    }
    const date = defenseTurn(text, history, voss, anchor, refs, priorPly != null);
    const ply = date?.before ?? date;
    if (ply == null) return ply;
    const turn = history.find(h => h.ply === ply);
    if (!turn) return null;
    // A restatement must resolve to the same played move, not just
    // share its destination or finish a list on the same date.
    if (refs.some(r => !r.cited || r.invalid || r.move?.ply !== ply) ||
        checks.some(c => c.ply != null && c.ply !== ply)) return null;
    const actor = activity.exec(text)?.[1];
    if (actor) {
      const color = /^(white|black)$/i.test(actor) ? actor[0].toLowerCase() : voss && side(actor, voss);
      if (/^we$/i.test(actor) || color !== turn.color) return null;
    }
    return date;
  }
  if (!checks) return null;
  const plies = new Set(matches.map(m => checks.find(c => c.ok && c.kind === 'consequence' &&
    c.span?.[0] === m.index && c.span[1] === m.index + m[0].length)?.ply));
  return plies.size === 1 ? [...plies][0] ?? null : null;
}

export function parryDetail(text, history, voss, links, priorPly) {
  const prefix = /^(before|after) (\d+\.+[^ ,]+),? (?=(?:you|I|we|white|black) (?:kept|keep) parrying threats\b)/i.exec(text);
  if (prefix) {
    const h = namedTurn(history, prefix[2]);
    const claim = text.slice(prefix[0].length);
    const cutoff = /^before$/i.test(prefix[1]) ? { before: h?.ply } : h?.ply;
    const result = h && parryDetail(claim, history, voss, links, cutoff);
    if (result?.narrow) return { narrow: prefix[0] + result.narrow };
    if (result?.evaluation) result.evaluation.span = result.evaluation.span.map(i => i + prefix[0].length);
    return { ...result, claim };
  }
  if (!parry.test(text)) return;
  if (priorPly === null || priorPly === discardedTime) return {};
  const effort = activity.exec(text);
  const modifier = text.slice(effort[0].length).replace(/[.!]$/, '').trim();
  let turn, event;
  if (priorPly?.before) {
    event = history.find(h => h.ply === priorPly.before);
    turn = history.find(h => h.ply === priorPly.before - 1);
    if (!turn || !event || turn.fenAfter !== event.fenBefore) return {};
  } else if (priorPly !== undefined) turn = history.find(h => h.ply === priorPly);
  else if (!links?.length) turn = history.at(-1);
  else if (links.length === 1) turn = history.find(h => h.ply === links[0].ply);
  if (!turn) return {};
  if (!modifier || subjective.test(modifier)) return { turn, event };
  // Only detach a recognized assessment. Other endings may change
  // the event itself, for example by placing it in another game.
  // Only a score on the cutoff board can support the modifier.
  const cp = turn.playedCpHuman;
  const holds = effortAssessment(modifier, effort[1], cp, turn.color);
  if (holds == null) return {};
  if (!holds || !voss || turn.color === voss || !Number.isFinite(cp)) return { narrow: effort[0] + '.' };
  const start = text.lastIndexOf(modifier);
  return { turn, event, evaluation: { token: modifier, kind: 'consequence', ok: true, ply: turn.ply,
    span: [start, start + modifier.length], via: turn.label + ', recorded evaluation ' + cp + ' cp for you' } };
}

export function repeatedParries(text, history, voss, review, links, detail) {
  if (!/parrying threats/i.test(text)) return;
  const tail = choiceTail(text);
  const claim = detail?.claim ?? tail?.claim ?? text;
  const m = parry.exec(claim);
  if (!m) return;
  const subject = tail && rankedSubject(text, tail, history, review, links);
  const turn = tail ? subject?.turn : detail?.turn;
  const start = text.lastIndexOf(claim);
  const check = { token: m[0], span: [start, start + m[0].length], kind: 'consequence', ply: turn?.ply };
  const actor = /^(white|black)$/i.test(m[1]) ? m[1][0].toLowerCase() : voss && side(m[1], voss);
  if (turn && actor && !/^we$/i.test(m[1]) &&
      (!tail || subject.token === (turn.recordedSan ?? turn.san))) {
    const defenses = defensesThrough(history, turn, actor);
    // A strength may point to both defenses. Require the nominated
    // turn and allow only corroborating witnesses alongside it.
    const matches = (link, h) => link.ply === h.ply && (!link.label || link.label === h.label) &&
      (!link.fenBefore || link.fenBefore === h.fenBefore);
    const event = detail?.event ?? turn;
    const linked = !links?.length || (links.some(l => matches(l, event)) &&
      links.every(l => matches(l, event) || defenses.some(h => matches(l, h))));
    if (linked && defenses.length >= 2) {
      const via = defenses.slice(-2).map(h => h.label + ' stopped ' + h.threat).join(', ');
      return { ...check, ok: true, via };
    }
  }
  return { ...check, ok: false, why: 'no two verified defenses by that side through this turn' };
}

// Use the same bands for dated assessments and current engine claims.
export function evaluationHolds(word, cp) {
  return { winning: cp >= 150, better: cp >= 40, losing: cp <= -150, lost: cp <= -300, worse: cp <= -40 }[word];
}

function effortAssessment(modifier, actor, cp, human) {
  const implied = /^in (?:an? )?(winning|losing|lost|better|worse|equal|level|even|balanced|close) (?:position|game)(?: for (you|me|white|black))?$/i.exec(modifier);
  const named = /^in (?:a |the )?position where (white|black|you|I) (?:was|were|am|is|are) (winning|losing|lost|better|worse|ahead)$/i.exec(modifier);
  if (!implied && !named) return;
  const state = (implied?.[1] ?? named[2]).toLowerCase();
  if (/^(?:equal|level|even|balanced|close)$/.test(state)) return Math.abs(cp) <= 50;
  const owner = (implied?.[2] ?? named?.[1] ?? actor).toLowerCase();
  if (owner === 'we') return false;
  const forHuman = owner === 'you' || owner === (human === 'w' ? 'white' : 'black');
  return evaluationHolds(state === 'ahead' ? 'better' : state, forHuman ? cp : -cp);
}

const assessmentLead = /^(?:(?:it|this|that|the move|you|I|we) )?(?:kept|keeps?)\b|^(?:it|the game|the position) (?:is|was)\b/i;
function rankAssessment(text, history, voss, review, links) {
  const tail = choiceTail(text);
  if (!tail) return;
  let claim = tail.claim.replace(/^(?:the |a )?follow[- ]up to \d+\.(?:\.\.)?\S+,? and /i, '');
  const effort = activity.exec(claim);
  if (effort) {
    claim = claim.slice(effort[0].length).trimStart();
    if (!claim || subjective.test(claim)) return;
  } else if (!assessmentLead.test(claim)) return;
  const subject = rankedSubject(text, tail, history, review, links);
  const turn = subject?.turn;
  if (!turn || !voss || turn.color === voss || subject.token !== (turn.recordedSan ?? turn.san) ||
      !Number.isFinite(turn.playedCpHuman) || turn.bestCpHuman !== turn.playedCpHuman) return { claim, turn, ok: false };
  // Answering a check is a fact about the incoming position and
  // legal reply. A score (even the highest score) cannot show it.
  if (!effort && /^it was an? (?:calm |good |quiet |direct )?(?:answer|reply|response) to (?:a|the) check$/i.test(claim)) {
    const before = turn.fenBefore && new Chess(turn.fenBefore);
    const legal = before && before.turn() === turn.color && before.inCheck() &&
      before.moves({ verbose: true }).some(m => m.lan === turn.uci && m.after === turn.fenAfter &&
        m.san === (turn.recordedSan ?? turn.san) && (!/quiet/i.test(claim) || !m.captured && !/[+#]/.test(m.san)));
    const ok = !!legal && (!links?.length || links.every(l => l.ply === turn.ply &&
      (!l.label || l.label === turn.label) && (!l.fenBefore || l.fenBefore === turn.fenBefore)));
    return { claim, turn, ok, evidence: ok && turn.label + ' legally answers check' };
  }
  const cp = turn.playedCpHuman;
  if (effort) return { claim, turn, ok: !!effortAssessment(claim, effort[1], cp, turn.color) };
  const state = claim.replace(/^(?:(?:it|this|that|the move) )?(?:kept|keeps?) |^(?:it|the game|the position) (?:is|was) /i, '');
  // Same level band as the only-move check, and the existing engine
  // "better" criterion for an explicitly identified beneficiary.
  const close = /^(?:(?:the game|the position|things|us|you|me) )?(?:level|equal|even|balanced|close)$/i;
  const ahead = /^(?:(you|me|white|black) ahead|(your|my|white's|black's) (?:edge|advantage))$/i.exec(state);
  const owner = ahead && (ahead[1] || ahead[2]);
  const color = /^white/i.test(owner) ? 'w' : /^black/i.test(owner) ? 'b' : side(owner, voss);
  const ok = close.test(state) ? Math.abs(cp) <= 50 : !!ahead && (color === turn.color ? cp : -cp) >= 40;
  return { claim, turn, ok };
}

// Match the direct object, not a material word in a dependent
// explanation. Its presence only routes the claim to the gain verifier.
export const materialGain = /^(?:(?:it|I|you|white|black) )?(?:(?:can|would|could|might) (?:have )?)?(?:wins?|won|gained|gains?) (?:me |you )?(?:an?|the) (free )?(pawn|knight|bishop|rook|queen|piece|exchange)(?: (?:on|at) [a-h][1-8])?(?: for (?:me|you|white|black))?$/i;
// A named parry already has a board check. Pass through the whole
// predicate, without extending that exception to a subsequent claim.
const defense = /^it (?:dealt with|answered|stopped|parried) (?:my )?(?:threat of )?[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?(?: threat)?$/i;
function outcomeClaim(claim) {
  if (activity.test(claim) || defense.test(claim) || materialGain.test(claim)) return false;
  // A rank alone cannot establish what the move achieved. Leave
  // other dated actions and player commentary to their own checks.
  return assessmentLead.test(claim) ||
    /^(?:it|this|that|the move|the game|the position|the result)\b/i.test(claim) ||
    /^(?:(?:I|you|we|white|black|which) )?(?:(?:would|could|can|might) (?:have )?)?(?:saves?|saved|secures?|secured|guarantees?|guaranteed|wins?|won|loses?|lost|draws?|drew|forces?|forced|means?|gains?|gained)\b/i.test(claim);
}

// Keep only a complete independently checkable prefix. A subsequent
// conjunction need not have a comma. The retained text is reverified.
function supportedPrefix(claim, praise) {
  for (const m of claim.matchAll(/(?:\s*[,;:–—]\s*|\s+(?:and|but|so|yet|although|though|however)\s+)/gi)) {
    const fact = claim.slice(0, m.index);
    if (rankPredicate.test(fact) || materialGain.test(fact) || praise.test(fact)) return fact;
  }
}

// In a losing position an only_move tag can mean practical resistance.
// Preserve the recorded rank without asserting a draw or a forced reply.
export function gradedChoice(text, history, engine, voss, review, links) {
  // A saved line can already contain the recovered rank. It still
  // carries no evidence about the eventual outcome of the game.
  const saved = choiceTail(text);
  const praise = /^you found it(?:, (?:and I (?:respect|admire|appreciate) that(?: a lot)?|which (?:really |honestly )?(?:hurts|stings)))?$/i;
  // Other dated moves and separately verifiable defenses have their
  // own checks. Narrow only unsupported conclusions about this choice.
  if (saved) {
    if (repeatedParries(text, history, voss, review, links)?.ok === false) return text.slice(0, saved.end) + '.';
    const assessment = rankAssessment(text, history, voss, review, links);
    if (assessment) {
      if (assessment.ok) return text;
      const effort = activity.exec(saved.claim);
      return effort ? text.slice(0, text.lastIndexOf(saved.claim)) + effort[0] + '.' : text.slice(0, saved.end) + '.';
    }
    const claim = saved.claim;
    if (praise.test(claim)) return text;
    const fact = supportedPrefix(claim, praise);
    if (fact) return text.slice(0, text.lastIndexOf(claim)) + fact + '.';
    if (outcomeClaim(claim)) {
      // A contrast can introduce a complete, separately checkable
      // board fact even when the first conclusion cannot be supported.
      const contrast = /,? (?:but|yet) (.+)$/i.exec(claim);
      return text.slice(0, saved.end) + (contrast && rankPredicate.test(contrast[1]) ? ', and ' + contrast[1] : '') + '.';
    }
  }
  if (!/\bthe only (?:good )?move\b/i.test(text) ||
      /\b(?:never|not|false|would|if|last game|previous game|game \d+)\b/i.test(text)) return text;
  const phrase = /\bthe only (?:good )?move(?: that (?:kept you level|holds))?\b/i.exec(text);
  const lead = text.slice(0, phrase.index), rest = text.slice(phrase.index + phrase[0].length);
  const san = /((?:\d+\.(?:\.\.)?)?[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?)(?: was|,) $/.exec(lead)?.[1]
    ?? /^ (\d+\.(?:\.\.)?[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?)/.exec(rest)?.[1];
  const turn = san && /^\d/.test(san) ? history.find(h => norm(h.label) === norm(san)) : !review && history.at(-1);
  if (!voss || !turn || turn.color === voss || !turn.tags?.some(t => t.tag === 'only_move') ||
      !san && !/\b(?:that|this|it) was $/i.test(lead) || san && !/^\d/.test(san) && norm(san) !== turn.san ||
      !Number.isFinite(turn.bestCpHuman) || turn.bestCpHuman !== turn.playedCpHuman || !(turn.onlyMoveGap >= 0.15)) return text;
  const grade = engine?.positions?.find(p => p.fen === turn.fenBefore);
  if (!grade?.only || grade.top?.length !== 1 || norm(grade.top[0]) !== turn.san || norm(grade.played) !== turn.san) return text;
  // Keep the original dated defence if the stronger existing
  // non-losing and runner-up checks can prove it directly.
  const claim = continuation.exec(rest)?.[2];
  const separate = claim && (activity.test(claim) || outcomeClaim(claim) || materialGain.test(claim) ||
    rankPredicate.test(claim) || supportedPrefix(claim, praise));
  if (!separate && san && /^\d/.test(san) && turn.playedCpHuman >= 0 &&
      winChances(turn.bestCpHuman) - turn.onlyMoveGap + 0.0005 <= winChances(-150)) return text;
  if (/kept you level/i.test(phrase[0]) && Math.abs(turn.playedCpHuman) > 50) return text;
  if (/^ (?:that |to (?:hold|save)|held|kept|won|was forced)/i.test(rest)) return text;
  if (links?.length && !links.some(link => link.ply === turn.ply)) return text;
  if (/^ (?:I|you) (?:could|can|had to) play\b/i.test(rest)) return text;
  // Rank licenses a single proposition. Only carry a separate predicate
  // when the board verifier understands the whole clause on recheck.
  const ranked = "the engine's top choice";
  if (san && rest.trimStart().startsWith(san)) return turn.label + ' was ' + ranked + '.';
  const start = choiceLead.test(lead) ? lead : (san ?? 'That') + ' was ';
  if (claim && praise.test(claim)) return start + ranked + ', and ' + claim + '.';
  const tail = claim && (supportedPrefix(claim, praise) ?? claim);
  if (tail && (assessmentLead.test(tail) || activity.test(tail) || materialGain.test(tail) ||
      praise.test(tail) || turn.fenAfter && turn.uci && rankPredicate.test(tail))) {
    const sentence = start + ranked + rest.slice(0, rest.lastIndexOf(claim)) + tail + '.';
    return gradedChoice(sentence, history, engine, voss, review, links);
  }
  return start + ranked + '.';
}
