import { Chess } from 'chess.js';
import { idx, parseFen, see } from './chess/board.js';
import { COUNT_CAP, NW, OW, numOf } from './numwords.js';

// The event and its window belong to this ordinal, not to every habit
// mentioned in the sentence. Leave unrelated piece ordinals alone.
export const pawnOrdinal = new RegExp(String.raw`\b((?:(?:the|my|your) )?(${OW}) pawn) (?:that )?(you|I)(?:'ve| have| had)? (handed|given|gifted|offered|took|taken|captured|won)(?: (me|you))? (?:across|over|in) (?:(?:our |the |these )?(?:last )?(${NW}) games?|this game)\b`, 'i');

function offered(m, target, reply) {
  const board = new Chess(m.after);
  const take = board.moves({ verbose: true }).find(x => x.san === reply && x.to === target && x.captured === 'p');
  // Verify the actual proposed reply. A different attacker may win on
  // the same square while the named one loses to a recapture.
  return take && see(parseFen(take.after).board, idx(target), m.color, { pins: true }) <= 0;
}

function liveTargets(m, prefix, grade) {
  const piece = /\bmy (king|rook|bishop|queen|knight|pawn) (?:is |was )?(?:standing |sitting )?(?:right )?next to it\b/i.exec(prefix)?.[1];
  const target = /\byour ([a-h][1-8])[- ]pawn\b/i.exec(prefix)?.[1];
  const by = { king: 'k', rook: 'r', bishop: 'b', queen: 'q', knight: 'n', pawn: 'p' };
  const board = new Chess(m.after);
  const targets = new Set();
  for (const x of board.moves({ verbose: true })) {
    if (x.captured !== 'p' || (piece && by[piece.toLowerCase()] !== x.piece) || (target && x.to !== target)) continue;
    // Without a named witness, don't promote a standing opportunity
    // on an unrelated turn to a fresh gift. Use the drop threshold
    // from analysis, or the pawn actually moved on this turn.
    if (!target && !piece && x.to !== m.to && !(grade.bestCpHuman - grade.playedCpHuman >= 90)
      && !grade.tags?.some(t => t?.tag === 'dropped_pawn'
        && t.detail === grade.label + ' dropped the pawn on ' + x.to + ' to ' + x.san)) continue;
    board.move(x.san);
    if (!board.moves({ verbose: true }).some(y => y.to === x.to && y.captured)) targets.add(x.to);
    board.undo();
  }
  return targets;
}

// A past grade identifies a candidate event, never proof by itself.
// At the reaction ply the grade may still change. Use the board at that
// boundary, not the eventual reply or any later analysis.
function gifts(moves, grades, human, prefix, compact) {
  if (!moves?.length || !Array.isArray(grades) || !['w', 'b'].includes(human)) return null;
  const byPly = new Map(grades.map(h => [h.ply, h]));
  if (byPly.size !== grades.length) return null;
  const seen = new Set();
  const origins = new Map();
  for (const [i, m] of moves.entries()) {
    const from = origins.get(m.from) || m.from;
    origins.delete(m.isEnPassant() ? m.to[0] + m.from[1] : m.to);
    origins.delete(m.from);
    if (m.piece === 'p' && !m.promotion) origins.set(m.to, from);
    if (m.color !== human) continue;
    if (prefix != null && i === moves.length - 1) {
      const targets = liveTargets(m, prefix, grades[i]);
      if (!targets.size || [...targets].some(s => seen.has(origins.get(s) || s))) return null;
      // One reaction, even when more than one free capture is legal.
      return seen.size + 1;
    }
    const h = byPly.get(i + 1);
    // Older compact records elide empty arrays.
    if (compact && h && h.tags === undefined) continue;
    if (!Array.isArray(h?.tags)) return null;
    for (const t of h.tags) {
      if (t?.tag !== 'dropped_pawn') continue;
      const hit = /^(\S+) dropped the pawn on ([a-h][1-8]) to (\S+)$/.exec(t.detail);
      if (!hit || hit[1] !== h.label || !offered(m, hit[2], hit[3])) return null;
      seen.add(origins.get(hit[2]) || hit[2]);
    }
  }
  return prefix == null ? seen.size : null;
}

export function pawnOrdinalMatches(m, facts, history, replay) {
  const [, token, ordinal, actor, verb, recipient, window] = m;
  const n = numOf(ordinal), games = numOf(window) ?? 1;
  const current = facts?.current;
  if (!current || !facts.games || !['w', 'b'].includes(current.humanColor)
    || n > COUNT_CAP || games < 1 || games > n || current.num < games
    || (games > 1 && current.ambiguousPrior)) return false;
  const capture = /^(?:took|taken|captured|won)$/i.test(verb);
  if (!capture && (!/^you$/i.test(actor) || !/^me$/i.test(recipient))) return false;
  if (capture && (!/^I$/i.test(actor) || recipient)) return false;
  if (/^my /i.test(token)) return false;
  const priors = facts.games.slice(0, games - 1);
  if (priors.length !== games - 1 || new Set([current.id, ...priors.map(g => g.id)]).size !== games
    || priors.some((g, i) => g.num !== current.num - i - 1)) return false;
  let total = 0;
  for (const g of [...priors, current]) {
    const live = g === current, moves = live ? replay.current : replay.game(g);
    if (!moves?.length) return false;
    const count = capture
      ? moves.filter(x => x.color !== g.humanColor && x.captured === 'p').length
      : gifts(moves, live ? history : g.rec.humanMoves, g.humanColor, live ? m.input.slice(0, m.index) : null, g.rec?.compact);
    if (!count) return false;
    total += count;
  }
  return total === n;
}
