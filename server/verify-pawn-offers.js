import { Chess } from 'chess.js';
import { PAWN_DROP_LOSS, TAG_INFO } from './chess/analysis.js';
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

// Resolve the assertion before consulting the board. A rejected alternative
// can neither supply a missing argument nor override a complete assertion.
const attackers = { king: 'k', rook: 'r', bishop: 'b', queen: 'q', knight: 'n', pawn: 'p' };
const capture = /\b(?:take|takes|taken|capture|captures|captured|next to|beside|adjacent to)\b/;
const pieceName = /\b(?:my|the) (king|rook|bishop|queen|knight|pawn)\b/g;
const pawnName = /\b(?:([a-h][1-8])[- ]pawn|pawn on ([a-h][1-8]))\b/g;
const dismissed = /\b(?:not|never|cannot|forget|ignore|disregard|instead of|rather than|\w+n't)\b/;
const contrast = /^(?:but|yet|whereas|however|instead|i )/;
const boundary = /([,;:—]|\b(?:but|yet|and|whereas|while|however|instead(?! of))\b|\bi (?:said|meant|mean|say)\b)/;

function offerReference(prefix) {
  let offer, mentioned = false, reset = false;
  const parts = prefix.toLowerCase().split(boundary);
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i].trim();
    if (i && contrast.test(parts[i - 1])) reset = true;
    const targets = [...clause.matchAll(pawnName)].map(m => m[1] || m[2]);
    const action = capture.exec(clause);
    const pieces = [...clause.matchAll(pieceName)].filter(m => m[0] !== 'the pawn');
    if (!targets.length && !pieces.length) continue;
    const previous = mentioned;
    mentioned = true;
    if (dismissed.test(clause)) {
      // A new denied capture isn't a witness. A trailing exclusion
      // (“not your g2 pawn”) leaves the asserted capture intact.
      if (action && reset) offer = null;
      continue;
    }
    // A standalone topic before a new assertion isn't its object. Keep
    // a bare square only if the speaker actually points to that pawn.
    if (!action && !/^(?:your |the )?(?:[a-h][1-8][- ]pawn|pawn on [a-h][1-8])$/.test(clause)) {
      if (pieces.length && parts[i + 1] === 'and' && clause === pieces[0][0]) return null;
      continue;
    }
    if (pieces.length > 1 || new Set(targets).size > 1 || /\bor\b/.test(clause)) return null;
    if (/\bmy (?:[a-h][1-8][- ]pawn|pawn on [a-h][1-8])\b/.test(clause)) return null;
    const actor = pieces[0];
    if (actor && (!action || (actor.index > action.index && !/\bby $/.test(clause.slice(0, actor.index))))) return null;
    const piece = actor && attackers[actor[1]], target = targets[0];
    // A pronoun with competing antecedents is not a fresh target.
    // Two coordinated offers cannot be resolved by trying both captures.
    if (previous && !target) return null;
    if (offer && !reset && (offer.piece !== piece || offer.target !== target)) return null;
    offer = { piece, target };
    reset = false;
  }
  return offer || (mentioned ? null : {});
}

function liveTargets(m, prefix, grade) {
  const offer = offerReference(prefix);
  if (!offer) return new Set();
  const { piece, target } = offer;
  const board = new Chess(m.after);
  const targets = new Set();
  for (const x of board.moves({ verbose: true })) {
    if (x.captured !== 'p' || (piece && piece !== x.piece) || (target && x.to !== target)) continue;
    // Without a named witness, don't promote a standing opportunity
    // on an unrelated turn to a fresh gift. Use the drop threshold
    // from analysis, or the pawn actually moved on this turn.
    if (!target && !piece && x.to !== m.to && !(grade.bestCpHuman - grade.playedCpHuman >= PAWN_DROP_LOSS)
      && !grade.tags?.some(t => t?.tag === 'dropped_pawn'
        && t.detail === grade.label + ' dropped the pawn on ' + x.to + ' to ' + x.san)) continue;
    board.move(x.san);
    if (!board.moves({ verbose: true }).some(y => y.to === x.to && y.captured)) targets.add(x.to);
    board.undo();
  }
  // An unnamed reaction counts once. A named attacker pointing to
  // multiple different pawns does not identify the pawn being counted.
  return piece && targets.size > 1 ? new Set() : targets;
}

// A past grade identifies a candidate event, never proof by itself.
// At the reaction ply the grade may still change. Use the board at that
// boundary, not the eventual reply or any later analysis.
function gifts(moves, grades, human, prefix, legacy) {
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
    if (!h || h.tagsUnknown) return null;
    // Legacy omissions are safe only when the grading rule itself
    // excludes a dropped pawn, irrespective of the played reply.
    if (legacy && h.tags === undefined && Number.isFinite(h.cpLoss)
      && h.cpLoss >= 0 && h.cpLoss < PAWN_DROP_LOSS) continue;
    if (!Array.isArray(h.tags) || h.tags.some(t => !Object.hasOwn(TAG_INFO, t?.tag))) return null;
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
    || (games > 1 && (current.ambiguousPrior || (current.recordedNum != null && current.num !== current.recordedNum)))) return false;
  const capture = /^(?:took|taken|captured|won)$/i.test(verb);
  if (!capture && (!/^you$/i.test(actor) || !/^me$/i.test(recipient))) return false;
  if (capture && (!/^I$/i.test(actor) || recipient)) return false;
  if (/^my /i.test(token)) return false;
  // Collision repair can move a cloned game into the window. Never
  // treat a renumbered claimant as evidence for an adjacent game.
  const priors = facts.games.slice(0, games - 1);
  if (priors.length !== games - 1 || new Set([current.id, ...priors.map(g => g.id)]).size !== games
    || priors.some((g, i) => g.num !== current.num - i - 1 || (g.rec.num != null && g.num !== g.rec.num))) return false;
  const prefix = m.input.slice(0, m.index);
  const denied = /\b(?:not|isn't|wasn't|(?:cannot|can't|couldn't|can not|could not) be)(?: (?:really|actually|even|quite|exactly))*\s+$/i.test(prefix);
  let total = 0;
  for (const g of [...priors, current]) {
    const live = g === current, moves = live ? replay.current : replay.game(g);
    if (!moves?.length) return false;
    const count = capture
      ? moves.filter(x => x.color !== g.humanColor && x.captured === 'p').length
      : gifts(moves, live ? history : g.rec.humanMoves, g.humanColor, live ? prefix : null, g.rec?.compact && !g.rec.explicitTags);
    if (!count) return false;
    total += count;
  }
  // Negation changes only an established verdict. Invalid actors,
  // windows and missing event evidence above never prove a denial.
  return denied ? total !== n : total === n;
}
