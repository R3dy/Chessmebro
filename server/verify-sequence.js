// A dated move is evidence of an event, not of its order relative to
// another event, nor of every move in a range between citations.
import { Chess } from 'chess.js';
import { NW, numOf } from './numwords.js';
import { actorColor, assertionScope, positionDate } from './verify-history.js';
import { motion } from './verify-motion.js';
import { NAMES } from './chess/board.js';

const san = String.raw`(?:[KQRBN]?[a-h1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?`;
const label = String.raw`\d+\.(?:\.\.)?${san}`;
const actor = '(?:I|you|white|black)';
const event = String.raw`(?:${label}|${san})(?![\w+#=])`;
const movement = /moved (my|your|the|white['’]s|black['’]s) (bishop|knight|rook|pawn|king|queen) (?:from ([a-h][1-8]) )?to ([a-h][1-8])\b/i;
const recentAction = String.raw`(?:have |has )?just (?:${movement.source}|(?:played|made) ${event})`;
const recent = new RegExp(String.raw`\b(${actor}) (${recentAction})`, 'gi');
const played = String.raw`(?:actually |then )?(?:${recentAction}|(?:played|made) ${event})`;
const firstMove = new RegExp(String.raw`\b(?:in (?:this|our|the) game,? |in fact,? |actually,? )?(?<first>${actor}) ` +
  String.raw`(?<verb>${played}|never ${played}|(?:did not|didn['’]t) (?:play|make) ${event})`, 'gi');
const nextMove = new RegExp(String.raw`,? (?<immediate>immediately |right )?(?<order>before|after|(?:and )?then) ` +
  String.raw`(?<second>${actor}) (?<reply>${played})`, 'iy');

// Keep the shared event in a chain. Starting a new pair after the
// previous match would skip the relation from its final move.
function* chains(text) {
  if (!/\b(?:before|after|then)\b/i.test(text)) return;
  let consumed = 0;
  for (const first of text.matchAll(firstMove)) {
    if (first.index < consumed) continue;
    const steps = [];
    nextMove.lastIndex = first.index + first[0].length;
    for (let next; (next = nextMove.exec(text));) {
      consumed = nextMove.lastIndex;
      steps.push({ ...next.groups, end: consumed });
    }
    if (!steps.length) continue;
    // A dangling or unrecognised further comparison cannot be
    // certified by the complete links that precede it.
    const open = /^,? (?:(?:immediately|right) )?(?:before|after|(?:and )?then)\b/i.test(text.slice(consumed));
    yield { index: first.index, 0: text.slice(first.index, open ? text.length : consumed), ...first.groups, steps, open };
  }
}
const interval = new RegExp(String.raw`\b(my|your) (?:play|defen[cs]e|run) from (${label}) (?:to|through|until) (${label}) was (?:perfect|spotless|flawless|faultless)\b`, 'gi');
const loss = new RegExp(String.raw`\bfor (${NW}) moves?,? (?:and )?then (?:the |my |your )?([a-h][1-8])[- ](bishop|knight|rook|pawn|queen)\b`, 'gi');

export function datedTurn(history, token) {
  return history.find(h => h.label === token || h.label?.replace(/[+#]$/, '') === token);
}

// Resolve the comparison only when both dates identify real events.
// A gap, duplicate or wrong owner is not evidence of the reverse order.
function occurrence(history, token, color) {
  const turn = datedTurn(history, token);
  if (!turn || turn.color !== color || history[turn.ply - 1] !== turn || !turn.uci) return;
  if (history.some((h, i) => i !== turn.ply - 1 && (h.label === turn.label || h.ply === turn.ply))) return;
  // A matching label alone cannot prove or disprove an ordering.
  // Use the FEN counter for the label, leaving ply relative to the game.
  if (!turn.fenBefore) return;
  try {
    const board = new Chess(turn.fenBefore);
    const number = board.moveNumber();
    const move = board.move(turn.recordedSan ?? turn.san);
    if (move.color === color && move.after === turn.fenAfter && move.lan === turn.uci &&
        move.san.replace(/[+#!?]/g, '') === turn.san &&
        (!turn.recordedSan || move.san === turn.recordedSan) &&
        turn.label === number + (color === 'w' ? '.' : '...') + move.san) return turn;
  } catch { /* incomplete or illegal event */ }
}

function connected(history, a, b) {
  if (!a || !b || a === b) return false;
  const start = Math.min(a.ply, b.ply), end = Math.max(a.ply, b.ply);
  for (let i = start; i < end; i++) {
    if (history[i]?.ply !== i + 1 || !history[i].fenBefore ||
        history[i - 1].fenAfter !== history[i].fenBefore) return false;
  }
  return true;
}

// A link names the event. A before-clause selects the position
// preceding that event, so its latest move can be a different ply.
const before = new RegExp(String.raw`\b(?:(?:right|immediately|just|directly) )?before (${label}),? $`, 'i');
function asOf(text, match, history, turn, side) {
  const prefix = text.slice(0, match.index);
  // Walk through the same reminders and denials as the final claim
  // check, without consuming any polarity inside the boundary.
  const prior = /\bbefore\b/i.test(prefix) &&
    before.exec(text.slice(0, assertionScope(text, match, turn).claim.index));
  const date = prior || [...prefix.matchAll(positionDate)].at(-1);
  const at = !date ? turn : date[1] ? datedTurn(history, date[1]) :
    /ply/i.test(date[2]) ? history[Number(date[3]) - 1] : history.find(h => h.num === Number(date[3]) && h.color === side);
  const anchor = at?.label && occurrence(history, at.label, at.color);
  if (!prior) return { anchor, cutoff: anchor, match };
  const prev = anchor && history[anchor.ply - 2];
  const cutoff = connected(history, prev, anchor) ? occurrence(history, prev.label, prev.color) : undefined;
  return { anchor, cutoff, match: { ...match, boundary: prior } };
}

function latest(history, cutoff, side) {
  const last = cutoff && (cutoff.color === side ? cutoff : history[cutoff.ply - 2]);
  const event = last?.label && occurrence(history, last.label, side);
  if (event && (event === cutoff || connected(history, event, cutoff))) return event;
}

function matches(event, token) {
  return token.includes('.') ? event.label === token || event.label.replace(/[+#]$/, '') === token :
    event.san === token.replace(/[+#]$/, '') && (!/[+#]$/.test(token) || event.label.endsWith(token));
}

function resolveMove(history, cutoff, side, verb, voss) {
  const token = verb.split(' ').at(-1);
  if (/\bjust\b/i.test(verb)) {
    const event = latest(history, cutoff, side);
    if (!event) return;
    const described = movement.exec(verb);
    if (!described) return matches(event, token) ? event : undefined;
    const [, owner, piece, from, to] = described;
    if (!/^the$/i.test(owner) && actorColor(owner, voss) !== side) return;
    const type = Object.keys(NAMES).find(k => NAMES[k] === piece.toLowerCase());
    const path = type && motion(event, type);
    if (path?.to === to && (!from || path.from === from)) return event;
    return;
  }
  if (token.includes('.')) return occurrence(history, token, side);
  const moves = history.filter(h => h.color === side && h.ply <= (cutoff?.ply ?? history.length) && matches(h, token));
  if (moves.length === 1) return occurrence(history, moves[0].label, side);
}

// "Just" selects the actor's most recent turn at the cutoff. A
// stationary occupant, even one still attacking, cannot prove arrival.
export function recentMoves(text, history, turn, voss, add, links) {
  if (!/\bjust\b/i.test(text)) return;
  // A comparison has one scope and one outcome. Do not also approve
  // either individual event while its relation is still in question.
  const pairs = [...chains(text)];
  for (const m of text.matchAll(recent)) {
    if (pairs.some(p => m.index >= p.index && m.index < p.index + p[0].length)) continue;
    const [, actor, verb] = m;
    const side = actorColor(actor, voss);
    const { anchor, cutoff, match } = asOf(text, m, history, turn, side);
    const event = resolveMove(history, cutoff, side, verb, voss);
    const { claim, denied, uncertain } = assertionScope(text, match, cutoff);
    const ok = event && !denied && !uncertain &&
      (!links?.length || links.every(l => l.ply === anchor.ply && (!l.label || l.label === anchor.label) &&
        (!l.fenBefore || l.fenBefore === anchor.fenBefore)));
    add(claim[0], event, { ok: !!ok, span: [claim.index, claim.index + claim[0].length],
      ...(ok ? { via: 'last move by this side ' + event.label } : { why: 'last move by this side unverified' }) });
  }
}

function compareChain(text, chain, history, voss, turn, links) {
  const side = actorColor(chain.first, voss);
  const timed = /\bjust\b/i.test(chain[0]);
  const { anchor, cutoff, match } = timed ? asOf(text, chain, history, turn, side) : { match: chain };
  const moves = [resolveMove(history, cutoff, side, chain.verb, voss)];
  const { claim, denied, uncertain } = assertionScope(text, match, timed ? cutoff : moves[0], /^(?:never|did)/i.test(chain.verb));
  let resolved = !uncertain && !!moves[0], ordered = true, prefix;
  for (const step of chain.steps) {
    const a = moves.at(-1);
    const b = resolveMove(history, cutoff, actorColor(step.second, voss), step.reply, voss);
    moves.push(b);
    resolved &&= connected(history, a, b) && (!timed || (!!cutoff && a.ply <= cutoff.ply && b.ply <= cutoff.ply));
    const gap = (b?.ply - a?.ply) * (/after/i.test(step.order) ? -1 : 1);
    ordered &&= gap > 0 && (!step.immediate || gap === 1);
    if (resolved && ordered && !denied) prefix = step.end;
  }
  const linked = !links?.length || links.every(l => (timed ? [anchor] : moves).some(h =>
    h && h.ply === l.ply && (!l.label || l.label === h.label) && (!l.fenBefore || l.fenBefore === h.fenBefore)));
  return { claim, moves, ok: !chain.open && resolved && linked && ordered !== denied, prefix: linked && prefix };
}

// Only a complete affirmative prefix can survive a bad continuation.
// The shortened sentence goes through the normal verifier again.
export function narrowOrder(text, history, voss, links) {
  for (const chain of chains(text)) {
    if (chain.steps.length < 2 || !/^[.!?]?$/.test(text.slice(chain.index + chain[0].length))) continue;
    const turn = links?.length === 1 ? history[links[0].ply - 1] : history.at(-1);
    const { ok, prefix } = compareChain(text, chain, history, voss, turn, links);
    if (!ok && prefix) return text.slice(0, prefix) + '.';
  }
  return text;
}

export function sequenceChecks(text, history, voss, add, links, turn = history.at(-1)) {
  for (const chain of chains(text)) {
    const result = compareChain(text, chain, history, voss, turn, links);
    const { claim, moves, ok } = result;
    add(claim[0], moves[0], { ok, span: [claim.index, claim.index + claim[0].length],
      ...(ok ? { via: 'game record, plies ' + moves.map(m => m.ply).join(' and ') }
        : { why: 'move order or owner conflicts with the record' }) });
  }
  for (const m of text.matchAll(interval)) {
    const a = datedTurn(history, m[2]), b = datedTurn(history, m[3]), color = actorColor(m[1], voss);
    const run = history.filter(h => h.ply >= a?.ply && h.ply <= b?.ply && h.color === color);
    const ok = !!run.length && run[0] === a && run.at(-1) === b &&
      run.every((h, i) => h.ply === a.ply + 2 * i && Number.isFinite(h.bestCpHuman) && h.bestCpHuman === h.playedCpHuman);
    add(m[0], a, { ok, span: [m.index, m.index + m[0].length],
      ...(ok ? { via: 'recorded grades across the interval' } : { why: 'not every move matches its best score' }) });
  }
  for (const m of text.matchAll(loss)) {
    const events = history.filter(h => h.uci?.slice(2, 4) === m[2] && NAMES[h.captured] === m[3].toLowerCase());
    if (events.length === 1 && events[0].num <= numOf(m[1])) {
      add(m[0], events[0], { ok: false, why: 'capture inside the stated interval', span: [m.index, m.index + m[0].length] });
    }
  }
}

export function narrowInterval(text, history, voss) {
  let result = text;
  if (!/\b(?:from \d+\.|for \S+ moves?)/i.test(text)) return result;
  sequenceChecks(text, history, voss, (token, h, check) => {
    if (check.ok) return;
    if (token.match(loss)) {
      // A summary can name a real capture but place it after a
      // longer stretch. Retain the recorded event without the count.
      if (h && /\b(?:lost|fell|walked into|taken|captured)\b/i.test(text.slice(check.span[1]))) {
        result = h.label + ' took the ' + NAMES[h.captured] + '.';
      }
      return;
    }
    if (!token.match(interval)) return;
    const lead = text.slice(0, check.span[0]);
    if (/[, ](?:and|but) $/i.test(lead)) result = lead.replace(/,? (?:and|but) $/i, '.');
  });
  return result;
}

// Removing an interval verdict must not leave its next sentence
// implying that an event inside that interval happened afterwards.
export function narrowThen(text, previous, history) {
  if (!/^Then \d+\./i.test(text) || !previous) return text;
  const end = [...previous.matchAll(interval)].at(-1)?.[3];
  const start = new RegExp('^Then (' + label + ')', 'i').exec(text)?.[1];
  return end && start && datedTurn(history, start)?.ply <= datedTurn(history, end)?.ply
    ? text.slice(5) : text;
}
