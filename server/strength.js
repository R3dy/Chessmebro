// How strongly Voss plays. Stockfish always does the calculation; the strength level decides which of the
// engine's candidate moves Voss "sees" at the board on a given turn.
//
// Engine: the old behaviour. Only moves within a hair of the engine's #1 are allowed.
// Human levels: one candidate is drawn at random, weighted towards the best moves (softmax over the drop in
// winning chances). Voss may play it or a move of about the same value; better moves are treated as unseen.
// So a GM usually plays the top move or something close, and now and then a real (small) inaccuracy.
import { winChances } from './engine.js';

// gap = drop in Lichess-style winning chances (range -1..1) versus the engine's best move.
// Near equality 0.01 is roughly 5 centipawns, so 0.05 is about a quarter of a pawn.
export const STRENGTHS = [
  { id: 'club', name: 'Club', desc: 'Strong club player: decent moves with real inaccuracies', temp: 0.25, maxGap: 0.8 },
  { id: 'master', name: 'Master', desc: 'Master: solid, with the occasional slip', temp: 0.1, maxGap: 0.35 },
  { id: 'gm', name: 'Grandmaster', desc: 'Human GM: strong, not always the engine move, rare inaccuracies', temp: 0.045, maxGap: 0.18 },
  { id: 'engine', name: 'Engine', desc: 'Full engine strength: the top move every time', engine: true },
];
export const DEFAULT_STRENGTH = 'gm';
// Moves this close to the drawn move count as "the same idea" and Voss may pick any of them.
const SAME_VALUE = 0.012;
// Engine-mode tolerance (the original rule).
const ENGINE_GAP = 0.035;

export function strengthOf(id) { return STRENGTHS.find((s) => s.id === id) || STRENGTHS.find((s) => s.id === 'engine'); }
export function normalizeStrength(id) { return STRENGTHS.some((s) => s.id === id) ? id : DEFAULT_STRENGTH; }

// Marks each candidate with playable/why (and unseen for better moves Voss did not spot). cands[0] is the engine's #1.
// Returns the drawn candidate (or null in engine mode).
export function applyStrength(cands, strengthId, rand = Math.random) {
  if (!cands.length) return null;
  const best = cands[0];
  const prof = strengthOf(strengthId);
  const gapOf = (c) => winChances(best.cp) - winChances(c.cp);
  // A forced mate is always found, whatever the level.
  if (best.mate != null && best.mate > 0) {
    for (const c of cands) { c.playable = c.mate != null && c.mate > 0; c.why = c.playable ? '' : 'misses the forced mate'; }
    return null;
  }
  if (prof.engine) {
    for (const c of cands) {
      c.playable = c === best || gapOf(c) <= ENGINE_GAP || (best.cp >= 400 && c.cp >= 400 && best.cp - c.cp <= 150);
      c.why = c.playable ? '' : `${((best.cp - c.cp) / 100).toFixed(2)} pawns worse than ${best.san}`;
    }
    return null;
  }
  // Never walk into a forced mate unless every option does.
  const safe = (c) => !(c.mate != null && c.mate < 0) || (best.mate != null && best.mate < 0);
  const eligible = cands.filter((c) => c === best || (safe(c) && gapOf(c) <= prof.maxGap));
  const weights = eligible.map((c) => Math.exp(-Math.max(0, gapOf(c)) / prof.temp));
  let x = rand() * weights.reduce((a, b) => a + b, 0);
  let drawn = eligible[eligible.length - 1];
  for (let i = 0; i < eligible.length; i++) { x -= weights[i]; if (x <= 0) { drawn = eligible[i]; break; } }
  const g0 = gapOf(drawn);
  for (const c of cands) {
    const g = gapOf(c);
    c.playable = eligible.includes(c) && Math.abs(g - g0) <= SAME_VALUE;
    c.unseen = !c.playable && g < g0;
    c.why = c.playable ? '' : c.unseen ? 'missed at the board' : `${((best.cp - c.cp) / 100).toFixed(2)} pawns worse than ${best.san}`;
  }
  return drawn;
}
