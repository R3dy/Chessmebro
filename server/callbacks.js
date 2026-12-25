// Callbacks to earlier games, built from the stored games instead of the model's recall (Arbiter, 8586496: 4 of 11
// callbacks had a wrong detail, e.g. "13.Bc5 last game, 6.Ba6 the game before" with the games swapped, or "twice now"
// when it was four times). Voss gets a CALLBACKS block that already says which game ("last game", "two games ago",
// "game 3") and how many times; the verifier (verify-callbacks.js) checks what he says against the same facts.
import { TAG_INFO, retagGame, hungByPly } from './chess/analysis.js';
import { historyEvents, hangingOutcome } from './callback-history.js';
import { outcomeDetail } from './profile.js';
import { playedRefs, recordedMoves } from './verify.js';
import { gameNumbers } from './game-numbers.js';
import { COUNT_CAP } from './numwords.js';
export { gameNumbers, nextGameNumber } from './game-numbers.js';
import { Chess } from 'chess.js';
import { pieceOfSan, pieceOfTag, piecesOfTag, SUBTYPES, subtypeOf, homePiecesOf, squaresOfTag, keyPieces, distinctPieces, hungOfTag } from './habit-kinds.js';
export { pieceOfSan, pieceOfTag, piecesOfTag, SUBTYPES, subtypeOf, homePiecesOf, squaresOfTag, keyPieces, distinctPieces } from './habit-kinds.js';
const played = (g) => (g?.humanMoves?.length || 0) > 0;
const keyOf = (label) => { const m = String(label || '').match(/^(\d+)\.(\.\.)?(.*)$/); return m ? `${m[1]}${m[2] ? '...' : '.'}${m[3].replace(/[+#!?]/g, '')}` : null; };

const ORD = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth',
  'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const WORD = ['zero', 'once', 'twice', 'three times', 'four times', 'five times', 'six times', 'seven times', 'eight times', 'nine times', 'ten times'];
export const timesWord = (n) => WORD[n] || `${n} times`;
export const ordinal = (n) => ORD[n] || (n < 100 && n % 10 === 0 ? `${TENS[n / 10].replace(/y$/, 'ieth')}` : n < 100 ? `${TENS[Math.floor(n / 10)]}-${ORD[n % 10]}` : `${n}th`);
export const agoWords = (ago) => (ago === 0 ? 'this game' : ago === 1 ? 'last game' : `${['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][ago] || ago} games ago`);

// The facts: the earlier games (most recent first) with every move of theirs on record, and each weakness of theirs
// with every instance so far.
//   earlier: the other recorded games; only those played before `current` are used.
//   current: the game being played (or whose saved line is re-checked).
//   ply: instances in the current game count up to (not including) this ply; null = the whole game so far.
//   tags: the tags of the move being reacted to (it counts as the next instance of those habits).
export function callbackFacts(earlier, current, { ply = null, tags = [], san = null, label = null, tentative = [] } = {}) {
  // games stored before #72 get the hung-piece tags they are missing (a piece left en prise when taking it was not
  // the engine's top reply)
  earlier = earlier.map(retagGame);
  const stored = current;
  current = current ? retagGame(current) : current;
  // the move being reacted to, when its stored tags are passed (a saved line re-checked), gets the same re-tag (#77)
  const storedHm = ply != null ? stored?.humanMoves?.find((x) => x?.ply === ply) : null;
  if (storedHm && tags === storedHm.tags) tags = current.humanMoves.find((x) => x?.ply === ply)?.tags || tags;
  const all = [...earlier.filter((g) => g && g.id !== current?.id), ...(current ? [current] : [])];
  const nums = gameNumbers(all);
  const curNum = current ? nums.get(current.id) ?? (Math.max(0, ...nums.values()) + 1) : null;
  // Collision repair can put a second claimant after the current game,
  // outside the visible history. Explicit numbers take priority over dates.
  const numbered = new Set(), disputed = new Set();
  for (const g of all) if (g.num && played(g)) {
    if (numbered.has(g.num)) disputed.add(g.num);
    numbered.add(g.num);
  }
  const ambiguousPrior = curNum > 1 && all.filter(g => g.num === curNum - 1 && played(g)).length > 1;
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
      moves.set(k, { label: mv.label, uci: mv.uci, san: mv.san, ply: mv.ply, piece: pieceOfSan(mv.san), fenBefore: mv.fenBefore || hm?.fenBefore || null,
        human: !!hm, tags: (hm?.tags || []).map((t) => t.tag) });
    }
    return { id: g.id, num: nums.get(g.id), disputed: disputed.has(g.num) || disputed.has(nums.get(g.id)), ago: i + 1, date: String(g.createdAt || '').slice(0, 10), humanColor: g.humanColor, moves, rec: g };
  });

  const repeats = { instances: [], turns: [], gaps: [], uncertain: false };
  const captures = [];
  for (const { rec, num, ago } of [...games, ...(current ? [{ rec: current, num: curNum, ago: 0 }] : [])]) {
    const r = historyEvents(rec, num, ago, recordedMoves(rec), ago ? null : ply, !ago && san);
    if (r.gap !== Infinity) repeats.gaps.push({ gameId: rec.id, ago, ply: r.gap });
    repeats.uncertain ||= r.gap <= 24;
    repeats.turns.push(...r.turns);
    captures.push(...r.captures);
    repeats.instances.push(...r.instances);
  }
  const habits = new Map();
  const lists = new Map();
  const hungLists = (g) => { if (!lists.has(g.id)) lists.set(g.id, hungByPly(g)); return lists.get(g.id); };
  const add = (g, num, ago, hm, t, isCurrent = false) => {
    const info = TAG_INFO[t.tag];
    if (!info || info.polarity >= 0) return;
    const h = habits.get(t.tag) || { tag: t.tag, label: info.label, instances: [] };
    habits.set(t.tag, h);
    const moves = g === current ? (current.moves || []).filter((m) => ply == null || m.ply <= ply) : recordedMoves(g);
    const next = moves.find((m) => m.ply === hm.ply + 1);
    const hung = hungOfTag(t, hm, t.tag === 'hung_piece' ? hungLists(g).get(hm.ply) : null, next);
    h.instances.push({ gameId: g.id, num, ago, label: hm.label, san: hm.san, piece: pieceOfTag(t, hm.san), pieces: hung.pieces, squares: hung.squares, mover: pieceOfSan(hm.san), subtype: subtypeOf(t),
      outcomes: ['hung_piece', 'dropped_pawn'].includes(t.tag) ? hung.squares.map((sq) => hangingOutcome(moves, hm.ply, sq)) : [],
      home: homePiecesOf(t), ply: hm.ply, current: isCurrent,
      fenBefore: hm.fenBefore || null, reply: next ? { san: next.san, uci: next.uci || null } : null,
      detail: g === current ? outcomeDetail(t, hm, moves) : outcomeDetail(t, hm, moves, playedRefs([g])) });
  };
  for (const gg of games) for (const hm of gg.rec.humanMoves || []) for (const t of hm.tags || []) add(gg.rec, gg.num, gg.ago, hm, t);
  if (current) for (const hm of current.humanMoves || []) if (ply == null || hm.ply < ply) for (const t of hm.tags || []) add(current, curNum, 0, hm, t);
  const liveList = tags.filter((t) => TAG_INFO[t.tag]?.polarity < 0);
  const liveTags = new Set(liveList.map((t) => t.tag));
  const liveHm = current?.humanMoves?.find((x) => x.ply === ply) || null;
  for (const tag of liveTags) {
    const h = habits.get(tag) || { tag, label: TAG_INFO[tag].label, instances: [] };
    habits.set(tag, h);
    h.live = true;
    // the move being reacted to, once per habit, with each kind it is (10.Bb5 can be both "uncastled at move 10" and
    // "same piece moved again")
    const mine = liveList.filter((t) => t.tag === tag);
    // the live tag carries the pieces the move hung (analysis.js); a re-checked saved line reads them from the record
    const liveHung = mine[0].tag === 'hung_piece' ? (mine[0].pieces || (liveHm ? hungLists(current).get(ply) : null)) : null;
    const lh = hungOfTag(mine[0], { san, fenBefore: liveHm?.fenBefore || null }, liveHung, null);
    h.liveOne = { piece: pieceOfTag(mine[0], san), pieces: lh.pieces, squares: lh.squares,
      mover: san ? pieceOfSan(san) : null, subtypes: mine.map(subtypeOf).filter(Boolean), home: mine.map(homePiecesOf).find(Boolean) || null, label, san,
      gameId: current?.id, ply: ply ?? Infinity, ago: 0 };
  }
  // the same piece hung again counts once by piece (habit-kinds.js keyPieces): each instance gets a key per piece
  const movesOf = new Map(games.map((gg) => [gg.id, { color: colorOf(gg.rec), moves: (gg.rec.humanMoves || []).map(mineOf) }]));
  if (current) {
    const mine = (current.humanMoves || []).filter((hm) => ply == null || hm.ply <= ply).map(mineOf);
    if (ply != null && san && !mine.some((m) => m.ply === ply)) mine.push({ ply, san, fenBefore: liveHm?.fenBefore || null });
    movesOf.set(current.id, { color: colorOf(current), moves: mine });
  }
  for (const h of habits.values()) {
    if (!['hung_piece', 'dropped_pawn'].includes(h.tag)) continue;
    keyPieces([...h.instances, ...(h.live && h.liveOne && ply != null ? [h.liveOne] : [])], (id) => movesOf.get(id));
  }
  for (const h of habits.values()) {
    h.earlier = h.instances.filter((x) => x.ago > 0).length;
    h.thisGame = h.instances.filter((x) => x.ago === 0).length;
    h.total = h.instances.length + (h.live ? 1 : 0);
    h.games = new Set(h.instances.map((x) => x.gameId)).size + (h.live && !h.thisGame ? 1 : 0);
    h.earlierGames = new Set(h.instances.filter((x) => x.ago > 0).map((x) => x.gameId)).size;
  }
  // reached move 10 without castling, by the moves played (not the development tag, which also needs two minor pieces
  // at home: Arbiter 8409103 counted 8 such games where the tag kind said 6)
  const uncastled = { tag: 'uncastled_at_move_10', label: 'Reached move 10 without castling', instances: [], live: false, liveOne: null };
  for (const gg of games) { const u = uncastledAt10(gg.rec, null); if (u) uncastled.instances.push({ gameId: gg.id, num: gg.num, ago: gg.ago, label: u.label, ply: u.ply, home: u.home, pieces: [], subtype: null }); }
  if (current) {
    const u = uncastledAt10(current, ply, san, label, liveHm?.fenBefore || null);
    if (u?.live) { uncastled.live = true; uncastled.liveOne = { label: u.label, home: u.home, pieces: [], subtypes: [] }; }
    else if (u) uncastled.instances.push({ gameId: current.id, num: curNum, ago: 0, label: u.label, ply: u.ply, home: u.home, pieces: [], subtype: null, current: true });
  }
  uncastled.total = uncastled.instances.length + (uncastled.live ? 1 : 0);
  uncastled.games = uncastled.total;
  return { games, uncastled, repeats, captures, current: current && { ...currentRecord(current, ply), num: curNum, ambiguousPrior },
    habits: [...habits.values()], liveTags: [...liveTags], livePiece: liveList.some((t) => t.tag === 'hung_piece') ? pieceOfTag(liveList.find((t) => t.tag === 'hung_piece'), san) : san ? pieceOfSan(san) : null,
    liveSan: san || null, liveLabel: label || null, liveMoveNo: label ? parseInt(label, 10) || null : null,
    tentative: tentative.filter((t) => TAG_INFO[t.tag]?.polarity < 0).map((t) => TAG_INFO[t.tag].label) };
}

function currentRecord(current, ply) {
  // Imported scores can keep the line in playedMoves with an empty moves
  // array. An unscoped snapshot describes the completed record, whereas
  // a line at its last ply may still precede resignation.
  const endPly = current?.moves?.length || current?.playedMoves?.length || 0;
  return current ? { id: current.id, recordedNum: current.num, humanColor: current.humanColor,
    aiColor: current.aiColor, startFen: current.startFen,
    finished: current.status === 'over' && (ply == null || ply >= endPly - 1)
      ? { ply: endPly, atEnd: ply == null, result: current.result, termination: current.termination } : null,
    date: String(current.createdAt || '').slice(0, 10) } : null;
}

// A game-end utterance already knows the result. Resolve the earlier
// records only if a claim needs them, once within this emission.
export function endPast(rec, readEarlier, ply = null) {
  let earlier, callbacks, refs;
  const records = () => earlier ??= readEarlier();
  const facts = () => callbacks ??= callbackFacts(records(), rec, { ply });
  const played = () => refs ??= playedRefs(records());
  return {
    text: '',
    get labels() { return played().labels; },
    get sans() { return played().sans; },
    get games() { return played().games; },
    callbacks: {
      current: { ...currentRecord(rec, ply), get num() { return facts().current.num; },
        get ambiguousPrior() { return facts().current.ambiguousPrior; } },
      liveTags: [], livePiece: null, liveSan: null, liveLabel: null, liveMoveNo: null, tentative: [],
      get games() { return facts().games; },
      get uncastled() { return facts().uncastled; },
      get habits() { return facts().habits; },
      get repeats() { return facts().repeats; },
      get captures() { return facts().captures; },
    },
  };
}

const colorOf = (g) => (/^b/.test(String(g?.humanColor || 'w')) ? 'b' : 'w');
const mineOf = (hm) => ({ ply: hm.ply, san: hm.san, fenBefore: hm.fenBefore || null });
const HOME = { w: ['Nb1', 'Bc1', 'Bf1', 'Ng1'], b: ['Nb8', 'Bc8', 'Bf8', 'Ng8'] };
// Whether the player had not castled after their 10th move in game g, counting moves before `ply` only (null: the whole
// game), or with the move at `ply` (san, label) as the 10th: { label, ply, home, live } or null. `home`: the minor
// pieces still on their first squares then, when the position is known.
function uncastledAt10(g, ply, san = null, label = null, fenBefore = null) {
  const color = colorOf(g);
  const moves = (g.humanMoves || []).filter((hm) => ply == null || hm.ply < ply).map((hm) => ({ ...mineOf(hm), label: hm.label }));
  if (ply != null && san && label) moves.push({ ply, san, label, fenBefore, live: true });
  const tenth = moves.find((m) => parseInt(m.label, 10) === 10);
  if (!tenth || moves.some((m) => parseInt(m.label, 10) <= 10 && /^O-O/.test(m.san))) return null;
  let home = null;
  try {
    const c = new Chess(tenth.fenBefore || undefined);
    if (tenth.fenBefore) { c.move(tenth.san); home = HOME[color].filter((p) => { const x = c.get(p.slice(1)); return x && x.color === color && x.type === p[0].toLowerCase(); }); }
  } catch { home = null; }
  return { label: tenth.label, ply: tenth.ply, home, live: !!tenth.live };
}

// The CALLBACKS block for a prompt. Habits seen at least twice (or matched by the move being reacted to), each with
// every instance, most recent first, the game named the way Voss should name it, and the exact count.
const bishopsHome = (x) => x.home.filter((p) => p.startsWith('B')).length === 2;
export function callbacksText(facts, { max = 4, perHabit = 6 } = {}) {
  if (!facts?.games.length) return 'No earlier games are recorded, so there is nothing from earlier games to cite.';
  const out = [];
  const shown = facts.habits.filter((h) => h.live || h.instances.length >= 2).sort((a, b) => (Number(!!b.live) - Number(!!a.live)) || b.total - a.total).slice(0, max);
  for (const h of shown) {
    const n = h.total;
    // above the cap no number is given (#77); how to say it is left to him (voice.js lists what he already said)
    const over = n > COUNT_CAP;
    const gamesTxt = h.games > COUNT_CAP ? 'more than five games' : `${h.games} game${h.games === 1 ? '' : 's'}`;
    const head = over
      ? `- ${h.label}: ${h.live ? 'this move is another one; ' : ''}more than ${COUNT_CAP} times so far, in ${gamesTxt}. Give no number for this habit or its pieces: say it is a repeat in your own words.`
      : h.live
        ? `- ${h.label}: this move is the ${ordinal(n)} time (${timesWord(n)} in ${gamesTxt}, counting this one; ${timesWord(n - 1)} before it).`
        : `- ${h.label}: ${timesWord(n)} so far, in ${gamesTxt}${h.earlierGames === facts.games.length && facts.games.length >= 2 ? ` (every one of the ${facts.games.length} earlier games)` : ''}.`;
    // by piece, so "four of those were bishops" comes from the record: for a hung piece, the piece left en prise
    const all = [...h.instances, ...(h.live && h.liveOne ? [h.liveOne] : [])];
    const byKey = ['hung_piece', 'dropped_pawn'].includes(h.tag);
    const byPiece = {};
    if (byKey) for (const p of new Set(all.flatMap((x) => x.pieces))) byPiece[p] = distinctPieces(all, p).pieces;
    else for (const x of all) for (const p of x.pieces) byPiece[p] = (byPiece[p] || 0) + 1;
    const split = Object.entries(byPiece).sort((a, b) => b[1] - a[1]).map(([p, k]) => (k > COUNT_CAP ? `more than ${COUNT_CAP} ${p}s` : `${k} ${p}${k === 1 ? '' : 's'}`)).join(', ');
    const pieceHead = h.tag === 'hung_piece' ? 'By the piece left en prise (not always the piece that moved; one move can leave two pieces en prise; a piece left there over several moves without moving counts once)'
      : h.tag === 'dropped_pawn' ? 'By the pawn dropped (a pawn left hanging over several moves without moving counts once)' : 'By the piece that moved';
    out.push(`${head} ${pieceHead}${h.live ? ', counting this one' : ''}: ${split}.`);
    if (byKey) {
      const d = distinctPieces(all);
      if (d.first !== n && !over) out.push(`    The same ${h.tag === 'dropped_pawn' ? 'pawn' : 'piece'} was left hanging over more than one move without moving, so this is ${timesWord(n)} but only ${d.first} different ${h.tag === 'dropped_pawn' ? 'pawn' : 'piece'}${d.first === 1 ? '' : 's'}: say "the ${ordinal(n)} time", or "the ${ordinal(d.first)} ${h.tag === 'dropped_pawn' ? 'pawn' : 'piece'}"${h.live ? ' (counting this one)' : ''}.`);
    }
    // by kind: each a subtotal of the total above, never to be quoted as the total
    if (SUBTYPES[h.tag]) {
      // The bishops-home board count below can differ from the tag count.
      // Don't give competing numbers for this move, or a number across gaps.
      const kinds = subtypeCounts(h).filter(([k]) => k !== 'same piece moved again'
        || (!facts.repeats?.uncertain && !facts.repeats?.instances.some((x) => x.live && bishopsHome(x))));
      if (kinds.some(([k]) => k === 'same piece moved again')) out.push('    Graded development errors only. Use the separate move counts below for board claims.');
      if (kinds.length) {
        out.push(`    By kind (each is a subtotal of the ${over ? 'total' : timesWord(n)} above, not the total; quote it as "the Nth time" only for that kind)${h.live ? ', counting this one' : ''}: ${kinds.map(([k, c]) => `${k}: ${c > COUNT_CAP ? `more than ${COUNT_CAP} times (no number)` : timesWord(c)}`).join('; ')}.`);
      }
    }
    const inst = [...h.instances].sort((a, b) => a.ago - b.ago || b.ply - a.ply);
    for (const x of inst.slice(0, perHabit)) {
      const what = x.pieces.length > 1 ? `the ${x.pieces.join(' and the ')} left en prise; the move was a ${x.mover} move` : x.piece !== x.mover ? `the ${x.piece} left en prise; the move was a ${x.mover} move` : `a ${x.mover} move`;
      const again = byKey && x.keys?.length && x.keys.every((k) => all.some((y) => y !== x && y.gameId === x.gameId && y.ply < x.ply && y.keys?.includes(k)));
      out.push(`    ${x.ago === 0 ? 'earlier this game' : `${agoWords(x.ago)} (game ${x.num})`}: ${x.label}${x.detail ? ` — ${x.detail}` : ''} [${what}${x.subtype ? `; ${x.subtype}` : ''}${again ? '; still the same one as before, not a new one' : ''}]`);
    }
    if (inst.length > perHabit) out.push(over ? '    (and more earlier)' : `    (and ${inst.length - perHabit} earlier)`);
  }
  if (!shown.length) out.push('- No weakness of theirs has come up twice yet.');
  const r = facts.repeats;
  if (r?.instances.length || r?.uncertain) {
    const total = (xs) => r.uncertain || xs.length > COUNT_CAP ? 'give no number' : timesWord(xs.length);
    out.push(`- Quiet repeat moves through move 12 with at least two minor pieces home, including other tags: ${total(r.instances)}. With both of their bishops home: ${total(r.instances.filter(bishopsHome))}. Use only these move counts for board claims. Give no number with other conditions.`);
  }
  const u = facts.uncastled;
  if (u && (u.live || u.instances.length >= 2)) {
    const list = [...u.instances].sort((a, b) => a.ago - b.ago).map((x) => (x.ago === 0 ? 'this game' : `game ${x.num}`));
    out.push(u.total > COUNT_CAP
      ? `- Reached move 10 without having castled (from the moves, whatever else was developed): ${u.live ? 'this move makes it another game; ' : ''}more than ${COUNT_CAP} games (${[...(u.live ? ['this game, now'] : []), ...list].join(', ')}). Give no number for it: say it is a repeat in your own words.`
      : `- Reached move 10 without having castled (from the moves, whatever else was developed): ${u.live ? `this move makes it the ${ordinal(u.total)} game` : `${u.total} game${u.total === 1 ? '' : 's'}`} (${[...(u.live ? ['this game, now'] : []), ...list].join(', ')}). Quote this count for "move ten uncastled" or "move ten without castling", never a development count.`);
  }
  if (facts.tentative?.length) out.push(`The move just played may also be: ${facts.tentative.join('; ')}, on a quick look only. That is not confirmed: do not count it toward a habit or call it a repeat.`);
  const last = facts.games[0];
  const lastMoves = (last.rec.humanMoves || []).filter((hm) => (hm.tags || []).some((t) => TAG_INFO[t.tag]?.polarity < 0)).slice(0, 3);
  if (lastMoves.length) {
    out.push(`Last game (game ${last.num}, ${last.date}), their costliest tagged moves:`);
    for (const hm of lastMoves) out.push(`    ${hm.label} [a ${pieceOfSan(hm.san)} move] — ${(hm.tags || []).filter((t) => TAG_INFO[t.tag]?.polarity < 0).map((t) => outcomeDetail(t, hm, recordedMoves(last.rec), playedRefs([last.rec]))).join('; ')}`);
  }
  out.push(`Game numbers: this is game ${facts.current?.num ?? facts.games[0].num + 1}; ${facts.games.slice(0, 4).map((g) => `game ${g.num} = ${agoWords(g.ago)}`).join(', ')}.`);
  out.push('Rules: cite an earlier game only with a move listed here, name the game the way it is written next to that move ("last game", "two games ago", "game 2"), and use the count exactly as written ("four times", not "twice"). Never give a count above five (no "the sixth time", "nine pieces", "in seven games"): where no number is written, give none and say it is a repeat in words you have not used yet (see YOUR CALLBACK VOICE when given). A count by piece or by kind is a subtotal: never quote a tag subtotal as a board count; "move ten uncastled" uses the "Reached move 10 without having castled" count; and for a hung piece name the piece that was left en prise. Say nothing else about the board in an earlier game (which other pieces were out, what the move was for) beyond what is written here.');
  return out.join('\n');
}

// Instances per kind of a habit (SUBTYPES), counting the move being reacted to, most first.
export function subtypeCounts(h) {
  const c = {};
  for (const x of h.instances) if (x.subtype) c[x.subtype] = (c[x.subtype] || 0) + 1;
  if (h.live) for (const k of h.liveOne?.subtypes || []) c[k] = (c[k] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]);
}
