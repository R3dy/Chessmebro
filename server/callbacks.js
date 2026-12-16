// Callbacks to earlier games, built from the stored games instead of the model's recall (Arbiter, 8586496: 4 of 11
// callbacks had a wrong detail, e.g. "13.Bc5 last game, 6.Ba6 the game before" with the games swapped, or "twice now"
// when it was four times). Voss gets a CALLBACKS block that already says which game ("last game", "two games ago",
// "game 3") and how many times; the verifier (verify-callbacks.js) checks what he says against the same facts.
import { TAG_INFO } from './chess/analysis.js';
import { outcomeDetail } from './profile.js';
import { playedRefs, recordedMoves } from './verify.js';
import { gameNumbers } from './game-numbers.js';
export { gameNumbers, nextGameNumber } from './game-numbers.js';

const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
export const pieceOfSan = (san) => (/^O-O/.test(san || '') ? 'king' : PIECE[String(san || '')[0]] || 'pawn');
const played = (g) => (g?.humanMoves?.length || 0) > 0;
const keyOf = (label) => { const m = String(label || '').match(/^(\d+)\.(\.\.)?(.*)$/); return m ? `${m[1]}${m[2] ? '...' : '.'}${m[3].replace(/[+#!?]/g, '')}` : null; };

const ORD = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const WORD = ['zero', 'once', 'twice', 'three times', 'four times', 'five times', 'six times', 'seven times', 'eight times', 'nine times', 'ten times'];
export const timesWord = (n) => WORD[n] || `${n} times`;
export const ordinal = (n) => ORD[n] || `${n}th`;
export const agoWords = (ago) => (ago === 0 ? 'this game' : ago === 1 ? 'last game' : `${['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][ago] || ago} games ago`);

// The facts: the earlier games (most recent first) with every move of theirs on record, and each weakness of theirs
// with every instance so far.
//   earlier: the other recorded games; only those played before `current` are used.
//   current: the game being played (or whose saved line is re-checked).
//   ply: instances in the current game count up to (not including) this ply; null = the whole game so far.
//   tags: the tags of the move being reacted to (it counts as the next instance of those habits).
export function callbackFacts(earlier, current, { ply = null, tags = [], san = null, label = null, tentative = [] } = {}) {
  const all = [...earlier.filter((g) => g && g.id !== current?.id), ...(current ? [current] : [])];
  const nums = gameNumbers(all);
  const curNum = current ? nums.get(current.id) ?? (Math.max(0, ...nums.values()) + 1) : null;
  const before = earlier.filter((g) => g && g.id !== current?.id && played(g) && nums.has(g.id)
    && (curNum == null || nums.get(g.id) < curNum || (nums.get(g.id) === curNum && String(g.createdAt) < String(current.createdAt))))
    .sort((a, b) => nums.get(b.id) - nums.get(a.id) || String(b.createdAt).localeCompare(String(a.createdAt)));
  const games = before.map((g, i) => {
    const moves = new Map();
    const list = recordedMoves(g);
    const hmBy = new Map((g.humanMoves || []).map((h) => [h.ply, h]));
    for (const mv of list || []) {
      const k = keyOf(mv.label);
      if (!k) continue;
      const hm = hmBy.get(mv.ply);
      moves.set(k, { label: mv.label, san: mv.san, ply: mv.ply, piece: pieceOfSan(mv.san), fenBefore: mv.fenBefore || hm?.fenBefore || null,
        human: !!hm, tags: (hm?.tags || []).map((t) => t.tag) });
    }
    return { id: g.id, num: nums.get(g.id), ago: i + 1, date: String(g.createdAt || '').slice(0, 10), humanColor: g.humanColor, moves, rec: g };
  });

  const habits = new Map();
  const add = (g, num, ago, hm, t, isCurrent = false) => {
    const info = TAG_INFO[t.tag];
    if (!info || info.polarity >= 0) return;
    const h = habits.get(t.tag) || { tag: t.tag, label: info.label, instances: [] };
    habits.set(t.tag, h);
    const next = (g === current ? current.moves || [] : recordedMoves(g)).find((m) => m.ply === hm.ply + 1);
    h.instances.push({ gameId: g.id, num, ago, label: hm.label, san: hm.san, piece: pieceOfSan(hm.san), ply: hm.ply, current: isCurrent,
      fenBefore: hm.fenBefore || null, reply: next ? { san: next.san, uci: next.uci || null } : null,
      detail: g === current ? outcomeDetail(t, hm, current.moves || []) : outcomeDetail(t, hm, recordedMoves(g), playedRefs([g])) });
  };
  for (const gg of games) for (const hm of gg.rec.humanMoves || []) for (const t of hm.tags || []) add(gg.rec, gg.num, gg.ago, hm, t);
  if (current) for (const hm of current.humanMoves || []) if (ply == null || hm.ply < ply) for (const t of hm.tags || []) add(current, curNum, 0, hm, t);
  const liveTags = new Set(tags.filter((t) => TAG_INFO[t.tag]?.polarity < 0).map((t) => t.tag));
  for (const tag of liveTags) {
    const h = habits.get(tag) || { tag, label: TAG_INFO[tag].label, instances: [] };
    habits.set(tag, h);
    h.live = true;
  }
  for (const h of habits.values()) {
    h.earlier = h.instances.filter((x) => x.ago > 0).length;
    h.thisGame = h.instances.filter((x) => x.ago === 0).length;
    h.total = h.instances.length + (h.live ? 1 : 0);
    h.games = new Set(h.instances.map((x) => x.gameId)).size + (h.live && !h.thisGame ? 1 : 0);
    h.earlierGames = new Set(h.instances.filter((x) => x.ago > 0).map((x) => x.gameId)).size;
  }
  return { games, current: current ? { id: current.id, num: curNum, humanColor: current.humanColor, date: String(current.createdAt || '').slice(0, 10) } : null,
    habits: [...habits.values()], liveTags: [...liveTags], livePiece: san ? pieceOfSan(san) : null, liveMoveNo: label ? parseInt(label, 10) || null : null,
    tentative: tentative.filter((t) => TAG_INFO[t.tag]?.polarity < 0).map((t) => TAG_INFO[t.tag].label) };
}

// The CALLBACKS block for a prompt. Habits seen at least twice (or matched by the move being reacted to), each with
// every instance, most recent first, the game named the way Voss should name it, and the exact count.
export function callbacksText(facts, { max = 4, perHabit = 6 } = {}) {
  if (!facts?.games.length) return 'No earlier games are recorded, so there is nothing from earlier games to cite.';
  const out = [];
  const shown = facts.habits.filter((h) => h.live || h.instances.length >= 2).sort((a, b) => (b.live - a.live) || b.total - a.total).slice(0, max);
  for (const h of shown) {
    const n = h.total;
    const head = h.live
      ? `- ${h.label}: this move is the ${ordinal(n)} time (${timesWord(n)} in ${h.games} game${h.games === 1 ? '' : 's'}, counting this one; ${timesWord(n - 1)} before it).`
      : `- ${h.label}: ${timesWord(n)} so far, in ${h.games} game${h.games === 1 ? '' : 's'}${h.earlierGames === facts.games.length && facts.games.length >= 2 ? ` (every one of the ${facts.games.length} earlier games)` : ''}.`;
    // by piece, so "four of those were bishops" comes from the record
    const byPiece = {};
    for (const x of h.instances) byPiece[x.piece] = (byPiece[x.piece] || 0) + 1;
    if (h.live && facts.livePiece) byPiece[facts.livePiece] = (byPiece[facts.livePiece] || 0) + 1;
    const split = Object.entries(byPiece).sort((a, b) => b[1] - a[1]).map(([p, k]) => `${k} ${p}${k === 1 ? '' : 's'}`).join(', ');
    out.push(`${head} By piece${h.live ? ', counting this one' : ''}: ${split}.`);
    const inst = [...h.instances].sort((a, b) => a.ago - b.ago || b.ply - a.ply);
    for (const x of inst.slice(0, perHabit)) {
      out.push(`    ${x.ago === 0 ? 'earlier this game' : `${agoWords(x.ago)} (game ${x.num})`}: ${x.label}${x.detail ? ` — ${x.detail}` : ''} [a ${x.piece} move]`);
    }
    if (inst.length > perHabit) out.push(`    (and ${inst.length - perHabit} earlier)`);
  }
  if (!shown.length) out.push('- No weakness of theirs has come up twice yet.');
  if (facts.tentative?.length) out.push(`The move just played may also be: ${facts.tentative.join('; ')}, on a quick look only. That is not confirmed: do not count it toward a habit or call it a repeat.`);
  const last = facts.games[0];
  const lastMoves = (last.rec.humanMoves || []).filter((hm) => (hm.tags || []).some((t) => TAG_INFO[t.tag]?.polarity < 0)).slice(0, 3);
  if (lastMoves.length) {
    out.push(`Last game (game ${last.num}, ${last.date}), their costliest tagged moves:`);
    for (const hm of lastMoves) out.push(`    ${hm.label} [a ${pieceOfSan(hm.san)} move] — ${(hm.tags || []).filter((t) => TAG_INFO[t.tag]?.polarity < 0).map((t) => outcomeDetail(t, hm, recordedMoves(last.rec), playedRefs([last.rec]))).join('; ')}`);
  }
  out.push(`Game numbers: this is game ${facts.current?.num ?? facts.games[0].num + 1}; ${facts.games.slice(0, 4).map((g) => `game ${g.num} = ${agoWords(g.ago)}`).join(', ')}.`);
  out.push('Rules: cite an earlier game only with a move listed here, name the game the way it is written next to that move ("last game", "two games ago", "game 2"), and use the count exactly as written ("four times", not "twice"). Say nothing else about the board in an earlier game (which other pieces were out, what the move was for) beyond what is written here.');
  return out.join('\n');
}
