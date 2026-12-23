// A dated move is evidence of an event, not of its order relative to
// another event, nor of every move in a range between citations.
import { NW, numOf } from './numwords.js';
import { actorColor } from './verify-history.js';
import { NAMES } from './chess/board.js';

const label = String.raw`\d+\.(?:\.\.)?(?:[KQRBN]?[a-h1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?`;
const play = String.raw`(I|you|white|black) (?:played|made) (${label})`;
const sequence = new RegExp(String.raw`\b${play},? (immediately )?(before|after) ${play}`, 'gi');
const interval = new RegExp(String.raw`\b(my|your) (?:play|defen[cs]e|run) from (${label}) (?:to|through|until) (${label}) was (?:perfect|spotless|flawless|faultless)\b`, 'gi');
const loss = new RegExp(String.raw`\bfor (${NW}) moves?,? (?:and )?then (?:the |my |your )?([a-h][1-8])[- ](bishop|knight|rook|pawn|queen)\b`, 'gi');

export function datedTurn(history, token) {
  return history.find(h => h.label === token || h.label?.replace(/[+#]$/, '') === token);
}

export function sequenceChecks(text, history, voss, add, links) {
  const linked = (a, b) => !links?.length || links.every(l => [a, b].some(h =>
    h && h.ply === l.ply && (!l.label || l.label === h.label) && (!l.fenBefore || l.fenBefore === h.fenBefore)));
  for (const m of text.matchAll(sequence)) {
    const a = datedTurn(history, m[2]), b = datedTurn(history, m[6]);
    const gap = (b?.ply - a?.ply) * (/before/i.test(m[4]) ? 1 : -1);
    const ok = gap > 0 && linked(a, b) && (!m[3] || gap === 1) &&
      a.color === actorColor(m[1], voss) && b.color === actorColor(m[5], voss);
    add(m[0], a, { ok, span: [m.index, m.index + m[0].length],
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
