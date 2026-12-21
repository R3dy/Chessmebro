import { Chess } from 'chess.js';
import { actorColor, dateQualifier, positionDate } from './verify-history.js';
import { NW, OW, numOf } from './numwords.js';

const norm = san => san?.replace(/[+#!?]/g, '');
const pieces = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

// Walk back from the recapturer through adjacent time and truth modifiers.
// Each truth statement scopes over the rest of this clause. The negative
// in "can't take back without" belongs to the consequence itself.
export const exposureModifier = new RegExp(
  String.raw`(?:\bit(?:\s+is|['’]s|\s+isn['’]t)\s+(?:not\s+)?(?<truth>true|false|untrue|incorrect|the case)\s+that` +
  String.raw`|(?:\b(?:(?:(?:right|just|as of|(?:right )?here and)\s+)?now|currently|as things stand|(?:right )?at (?:(?:the|this) moment|present))` +
  String.raw`|${positionDate.source}|\b(?:at|on)\s+(?:(?<side>my|your|white's|black's)\s+)?` +
  String.raw`(?:(?<unit>move|ply)\s+(?:(?<count>${NW})|(?<unknown>[\w-]+(?:\s*(?:[-–—/]|to|through|or|and)\s*${NW})?))|(?<ordinal>${OW})\s+move))` +
  String.raw`(?: by (?<by>white|black|me|you))?${dateQualifier.source}),?\s+(?:and\s+)?$`, 'i');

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

function reply(history, dates, trigger, links) {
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
  const turn = unique(history, ply);
  const prior = unique(history, ply - 1);
  if (!turn || (ply > 1 && (!played(prior) || prior.fenAfter !== turn.fenBefore))) return;
  const move = played(turn);
  if (move) return { turn, move };
}

export function recordedCaptures(text, history, voss, links, add) {
  for (const m of text.matchAll(/\b(I|you) (?:took|captured) (my|your) (knight|bishop|rook|queen|pawn|piece)\b/gi)) {
    const end = m.index + m[0].length;
    const scope = exposureScope(text, m.index);
    const recapture = /^[^;!?]*\btake back without leaving\b/i.test(text.slice(end));
    if (!recapture && !scope.dates?.some(d => d.label)) continue;
    const record = reply(history, scope.dates, recapture, links);
    const move = record?.move;
    const type = m[3].toLowerCase();
    const match = !!move?.captured && actorColor(m[1], voss) === move.color &&
      actorColor(m[2], voss) !== move.color &&
      (type === 'piece' ? move.captured !== 'p' : move.captured === pieces[type]);
    const ok = !!move && !!voss && match !== scope.denied;
    const start = scope.denied ? scope.index : m.index;
    add(text.slice(start, end), record?.turn, { ok, span: [start, end], captureSpan: [m.index, end],
      ...(ok ? { via: 'game record' } : { why: move ? 'capture contradicted by record' : 'unverified reply' }) });
  }
}
