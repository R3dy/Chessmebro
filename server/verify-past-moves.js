// A named game owns occurrences, not SAN strings. Resolve the reference
// before looking at legal moves, engine lines or the current score.
import { REF_RE, resolveRef } from './verify-callbacks.js';
import { verifiedGame, verifiedMove } from './verify-record.js';

const clean = s => String(s || '').replace(/[+#]/g, '');
const current = /\b(?:now|currently|today|tonight|this (?:time|game|round)|on this board|in this position|whereas|unlike)\b/i;
const reset = /(?:[,;—–]|\b(?:and|but|while)\b)\s*(?:(?:and|but) )?(?:here|instead|(?:I|you) can|if (?:I|you))\b/i;
const owner = /\b(my|your|I|you)\s+(?:(?:also|then|just|finally)\s+)?(?:(?:played|chose|tried|went for|answered with|replied with|took with|captured with)\s+)?$/i;
const piece = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };

function reference(text, refs, start, end, next) {
  // Postfix references take precedence, except when they introduce
  // the next clause ("Ba6 and last game's Ba6").
  const before = refs.findLast(r => r.end <= start);
  const after = refs.find(r => r.start >= end && r.end <= next &&
    (!text.slice(end, r.start).includes(',') || /^\s*[,;.!?—–]/.test(text.slice(r.end))) &&
    !/['’]s$/i.test(text.slice(r.start, r.end)) && !/^['’]s\b/.test(text.slice(r.end)) &&
    /^\s*(?:(?:collected|took|captured) it|cost (?:you|me) (?:a|the) \w+)?\s*,?\s*(?:(?:back )?(?:from|in|during) )?$/i.test(text.slice(end, r.start)));
  if (after) return after;
  if (/^\s+(?:now|here|today|tonight|this time|is legal)\b/i.test(text.slice(end, next))) return null;
  if (!before || /\b(?:same|as)\s+$/i.test(text.slice(0, before.start))) return null;
  const between = text.slice(before.end, start);
  if (current.test(between) || reset.test(between)) return null;
  return before;
}

function occurrence(game, t, prefix, prior) {
  if (!game || game.rec?.status !== 'over') return null;
  const who = owner.exec(prefix)?.[1];
  const matches = [...game.moves.values()].filter(m =>
    clean(t.numbered ? m.label : m.san) === clean(t.raw.replace(/\s/g, '')) &&
    (!who || m.human === /^you/i.test(who)) &&
    (!prior || (m.ply > prior.ply && m.ply <= prior.ply + 2)));
  if (matches.length !== 1) return null;
  const [m] = matches;
  const played = verifiedMove(game, m, m.human);
  if (!played || (/[+#]$/.test(t.token) && played.san !== t.token)) return null;
  return { ...m, played };
}

function citation(game, move) {
  const { played, ply } = move;
  // Only a continuous replay establishes a pawn's starting file.
  const score = played.piece === 'p' && played.captured && verifiedGame(game);
  const origin = score && score.slice(0, ply - 1).reduceRight((sq, m) =>
    m.color === played.color && m.to === sq ? m.from : sq, played.from);
  return { game: game.num, ago: game.ago, ply, label: move.label, from: played.from, to: played.to,
    ...(origin && origin !== played.from && { origin }), ...(played.captured && { captured: piece[played.captured] }) };
}

export function pastMoves(text, tokens, facts, history) {
  const scoped = new Map();
  if (!tokens.length) return scoped;
  const refs = [...text.matchAll(REF_RE)].map(m => ({
    start: m.index, end: m.index + m[0].length, where: resolveRef(m[0], facts || { games: [] }, text),
  }));
  if (!refs.length) return scoped;
  const moves = tokens.filter(t => t.numbered || !t.bareSquare).map(t => {
    const end = t.index + t.token.length, start = end - t.raw.length;
    return { t, start, end };
  });
  // A date after a list applies to the joined moves as well. Stop at
  // an explicit date or a clause boundary, even for identical SAN.
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], next = moves[i + 1];
    m.ref = reference(text, refs, m.start, m.end, next?.start ?? text.length);
    if (!m.ref && next?.ref && /^\s*(?:,|and|then|,\s*and)?\s*$/i.test(text.slice(m.end, next.start)) &&
        !current.test(text.slice(0, m.start).split(/[,;—–]/).at(-1))) m.ref = next.ref;
  }
  let anchor;
  for (const [i, { t, start, end, ref }] of moves.entries()) {
    const next = moves[i + 1]?.start ?? text.length;
    if (!ref || ref.where?.current) { anchor = null; continue; }
    const games = ref.where?.games || [];
    const named = games.length === 1 && games[0];
    // A missing game must not promote an older score to "last game".
    // At the intro the new game's number is still provisional.
    const dated = named && (!history.length || !facts.current?.num || named.num + named.ago === facts.current.num);
    const game = dated || ref.where?.num ? named : null;
    const prefix = text.slice(0, start);
    // A bare follow-up is evidence of the sequence only if its
    // numbered anchor was established in this very game.
    const follows = !t.numbered && anchor?.ref === ref;
    const move = follows && !anchor.move ? null : occurrence(game, t, prefix, follows && anchor.move);
    if (t.numbered) anchor = { ref, move };
    const result = { token: t.raw, span: [start, end] };
    scoped.set(start, result);
    if (!move) {
      // A different move recorded at an exact turn contradicts the
      // claim. A gap or an ambiguous bare SAN supplies no such proof.
      if (follows && anchor.move) {
        const replies = verifiedGame(game)?.slice(anchor.move.ply, anchor.move.ply + 2);
        result.contradiction = replies?.length === 2 && replies.every(m => clean(m.san) !== clean(t.token));
      }
      if (game?.rec?.status === 'over' && t.numbered) {
        const turn = t.raw.match(/^\d+\.+/)[0];
        result.contradiction = [...game.moves.values()].some(m =>
          m.label.match(/^\d+\.+/)?.[0] === turn && clean(m.san) !== clean(t.token) && verifiedMove(game, m, m.human));
      }
      continue;
    }
    result.record = citation(game, move);
    result.annotation = { token: text.slice(ref.start, ref.end), span: [ref.start, ref.end] };
    // Show the immediate capture as evidence only when it actually
    // took the named mover. This says nothing about the analogy or cause.
    const tail = text.slice(end, next).replace(text.slice(ref.start, ref.end), '');
    const cost = /^\s*cost (you|me) (?:a|the|your|my) (bishop|rook|knight|queen|pawn)\b/i.exec(tail);
    if (cost && move.human === /^you$/i.test(cost[1])) {
      const reply = [...game.moves.values()].find(m => m.ply === move.ply + 1);
      const capture = verifiedMove(game, reply, !move.human);
      if (capture && capture.to === move.played.to && piece[capture.captured] === cost[2].toLowerCase()) {
        result.record.reply = citation(game, { ...reply, played: capture });
      }
    }
  }
  return scoped;
}
