import { NW, OW, numOf } from './numwords.js';

// Which game a phrase names.
export const REF_RE = new RegExp([
  `\\b(?:the\\s+|that\\s+|our\\s+|your\\s+)?(?:last|previous|prior)\\s+(?:game|time|round|match|outing)\\b`,
  `\\b(?:the\\s+)?game\\s+before(?:\\s+(?:last|that))?\\b`,
  `\\b${NW}\\s+games?\\s+ago\\b`,
  `\\bgame\\s+${NW}(?:'s)?(?![\\w])`,
  `\\b(?:our|your|the|that)\\s+${OW}\\s+game\\b(?!\\s+in\\s+a\\s+row)`,
  `\\b(?:earlier\\s+)?(?:this|tonight's|today's)\\s+game\\b`,
  `\\b(?:earlier\\s+)?(?:today|tonight)\\b`,
].join('|'), 'gi');

export function resolveRef(text, facts, sentence) {
  const t = text.toLowerCase();
  if (/\b(?:this|tonight's|today's)\s+game\b/.test(t)) return { current: true, games: [] };
  const games = facts.games;
  const byNum = (n) => games.filter((g) => g.num === n);
  if (/\b(?:today|tonight)\b/.test(t)) {
    const today = facts.current?.date || games[0]?.date;
    return { current: true, games: games.filter((g) => today && g.date === today) };
  }
  let m;
  if ((m = t.match(new RegExp(`(${NW})\\s+games?\\s+ago`)))) return { games: games.filter((g) => g.ago === numOf(m[1])) };
  if (/game\s+before/.test(t)) {
    if (/before\s+last/.test(t)) return { games: games.filter((g) => g.ago === 2) };
    // "13.Bc5 last game, 6.Ba6 the game before": the one before last; alone it may also mean the game before this one
    return { games: games.filter((g) => g.ago === 2 || (!/\b(?:last|previous|prior)\s+(?:game|time)\b/i.test(sentence) && g.ago === 1)) };
  }
  // "last time" may also mean earlier in this game
  if (/\blast\s+time\b/.test(t)) return { current: true, games: games.filter((g) => g.ago === 1) };
  if (/\b(?:last|previous|prior)\s+(?:game|time|round|match|outing)/.test(t)) return { games: games.filter((g) => g.ago === 1) };
  // "Game four, and ...": the number of this game names this game
  if ((m = t.match(new RegExp(`game\\s+(${NW})`))) || (m = t.match(new RegExp(`(${OW})\\s+game`)))) {
    const n = numOf(m[1]);
    return n === facts.current?.num ? { current: true, games: [] } : { games: byNum(n), num: n };
  }
  return null;
}
