// A dated move is evidence of an event, not of its order relative to
// another event, nor of every move in a range between citations.
import { Chess } from 'chess.js';
import { NW, numOf } from './numwords.js';
import { actorColor, assertionScope, positionDate } from './verify-history.js';
import { motion } from './verify-motion.js';
import { NAMES } from './chess/board.js';

const label = String.raw`\d+\.(?:\.\.)?(?:[KQRBN]?[a-h1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?`;
const actor = '(I|you|white|black)';
const played = '(?:actually |then )?(?:played|made)';
const event = String.raw`(${label})(?![\w+#=])`;
const sequence = new RegExp(String.raw`\b(?:in (?:this|our|the) game,? |in fact,? |actually,? )?${actor} ` +
  String.raw`(${played}|never ${played}|(?:did not|didn['’]t) (?:play|make)) ${event},? ` +
  String.raw`(immediately |right )?(before|after) ${actor} ${played} ${event}`, 'gi');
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

const recent = /\b(I|you|white|black) (?:have |has )?just (?:moved (my|your|the|white['’]s|black['’]s) (bishop|knight|rook|pawn|king|queen) (?:from ([a-h][1-8]) )?to ([a-h][1-8])|played ([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#]?))(?![\w+#])/gi;

// "Just" selects the actor's most recent turn at the cutoff. A
// stationary occupant, even one still attacking, cannot prove arrival.
export function recentMoves(text, history, turn, voss, add, links) {
  for (const m of text.matchAll(recent)) {
    const [, actor, owner, piece, from, to, san] = m;
    const side = actorColor(actor, voss);
    const date = [...text.slice(0, m.index).matchAll(positionDate)].at(-1);
    const at = !date ? turn : date[1] ? datedTurn(history, date[1]) :
      /ply/i.test(date[2]) ? history[Number(date[3]) - 1] : history.find(h => h.num === Number(date[3]) && h.color === side);
    const cutoff = at?.label && occurrence(history, at.label, at.color);
    const last = cutoff && (cutoff.color === side ? cutoff : history[cutoff.ply - 2]);
    const event = last?.label && occurrence(history, last.label, side);
    const { claim, denied, uncertain } = assertionScope(text, m, cutoff);
    const type = piece && Object.keys(NAMES).find(k => NAMES[k] === piece.toLowerCase());
    const path = event && type && motion(event, type);
    const ok = event && !denied && !uncertain && (event === cutoff || connected(history, event, cutoff)) &&
      (!links?.length || links.every(l => l.ply === cutoff.ply && (!l.label || l.label === cutoff.label) &&
        (!l.fenBefore || l.fenBefore === cutoff.fenBefore))) &&
      (san ? event.san === san.replace(/[+#]$/, '') && (!/[+#]$/.test(san) || event.label.endsWith(san))
        : (/^the$/i.test(owner) || actorColor(owner, voss) === side) && path?.to === to && (!from || path.from === from));
    add(claim[0], event, { ok: !!ok, span: [claim.index, claim.index + claim[0].length],
      ...(ok ? { via: 'last move by this side ' + event.label } : { why: 'last move by this side unverified' }) });
  }
}

export function sequenceChecks(text, history, voss, add, links) {
  const linked = (a, b) => !links?.length || links.every(l => [a, b].some(h =>
    h && h.ply === l.ply && (!l.label || l.label === h.label) && (!l.fenBefore || l.fenBefore === h.fenBefore)));
  for (const m of text.matchAll(sequence)) {
    const [, first, verb, move, immediate, order, second, reply] = m;
    const a = occurrence(history, move, actorColor(first, voss));
    const b = occurrence(history, reply, actorColor(second, voss));
    const { claim, denied, uncertain } = assertionScope(text, m, a, /^(?:never|did)/i.test(verb));
    const gap = (b?.ply - a?.ply) * (/before/i.test(order) ? 1 : -1);
    const inOrder = gap > 0 && (!immediate || gap === 1);
    const end = m.index + m[0].length;
    const ok = (!uncertain && connected(history, a, b) && linked(a, b) && inOrder !== denied);
    add(text.slice(claim.index, end), a, { ok, span: [claim.index, end],
      ...(ok ? { via: 'game record, plies ' + a.ply + ' and ' + b.ply } : { why: 'move order or owner conflicts with the record' }) });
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
