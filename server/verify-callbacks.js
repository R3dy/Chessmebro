// Checks of what Voss says about earlier games, against the callback facts (callbacks.js), which the verify context
// carries as `past.callbacks`. Arbiter (8586496) found four wrong details the move-token check let through, because a
// move that exists in some earlier game passed whatever was said about it:
//  - which game: "That's 13.Bc5 last game, 6.Ba6 the game before" (13.Bc5 was two games ago, 6.Ba6 last game)
//  - how many times: "twice now you've just set a bishop down ..." (it was four times)
//  - the board in that game: "4.Qa4+ from last game ... while your knights were still asleep" (2.Nf3 had been played)
//  - which piece: "another quiet queen shuffle like 26.a3 and 20.Rac1" (neither is a queen move)
// Each claim here is checked when it is parsed; a false one fails the sentence like an unverifiable move.
import { Chess } from 'chess.js';
import { SAN_RE } from './chess/motifs.js';
import { boardOf } from './verify-board.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');
const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const pieceOf = (san) => (/^O-O/.test(san) ? 'king' : PIECE[san[0]] || 'pawn');
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const numOf = (w) => { const s = String(w).toLowerCase(); return NUM[s] ?? ORD[s] ?? (/^\d+/.test(s) ? parseInt(s, 10) : null); };
const NW = `(?:${Object.keys(NUM).join('|')}|\\d+)`;
const OW = `(?:${Object.keys(ORD).join('|')}|\\d+(?:st|nd|rd|th))`;
const PIECES = '(?:king|queen|rook|bishop|knight|pawn|piece|minor piece)';

// Which game a phrase names.
const REF_RE = new RegExp([
  `\\b(?:the\\s+|that\\s+|our\\s+|your\\s+)?(?:last|previous|prior)\\s+(?:game|time|round|match|outing)\\b`,
  `\\b(?:the\\s+)?game\\s+before(?:\\s+(?:last|that))?\\b`,
  `\\b${NW}\\s+games?\\s+ago\\b`,
  `\\bgame\\s+${NW}(?:'s)?(?![\\w])`,
  `\\b(?:our|your|the|that)\\s+${OW}\\s+game\\b`,
  `\\b(?:earlier\\s+)?(?:this|tonight's|today's)\\s+game\\b`,
  `\\b(?:earlier\\s+)?(?:today|tonight)\\b`,
].join('|'), 'gi');

function resolveRef(text, facts, sentence) {
  const t = text.toLowerCase();
  const games = facts.games;
  const byNum = (n) => games.filter((g) => g.num === n);
  if (/\b(?:this|tonight's|today's)\s+game\b/.test(t)) return { current: true, games: [] };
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

// The numbered moves of a sentence, each with the game the sentence puts it in.
function attribute(text, facts, history) {
  const toks = [...text.matchAll(SAN_RE)].filter((m) => /\d+\./.test(m[0])).map((m) => {
    const raw = m[0].trim();
    const start = m.index + (m[0].length - m[0].trimStart().length);
    const mm = raw.match(/^(\d+)\.(\.\.)?\s?/);
    const san = norm(m[1]);
    const key = `${mm[1]}${mm[2] ? '...' : '.'}${san}`;
    return { raw, start, end: m.index + m[0].length, key, san, num: Number(mm[1]), color: mm[2] ? 'b' : 'w', ref: null, refSpan: null };
  });
  const refs = [...text.matchAll(REF_RE)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length, used: false }));
  toks.forEach((tk, i) => {
    const stop = toks[i + 1]?.start ?? text.length;
    tk.joined = i > 0 && /^\s*(?:,|and|or|&|,\s*and)?\s*$/i.test(text.slice(toks[i - 1].end, tk.start));
    // after the move: "13.Bc5 last game", "4.Qa4+ from last game", "9.Be3 in game one" (same clause, within 3 words)
    const after = refs.find((r) => !r.used && r.start >= tk.end && r.end <= stop && /^[\s]*(?:[\w']+\s+){0,3}$/.test(text.slice(tk.end, r.start)) && !/[,;:.!?—–(]/.test(text.slice(tk.end, r.start)));
    if (after) { after.used = true; tk.ref = after; return; }
    // before it: "in game 2 you parked one on b5 with 6.Bb5", "game two's 6.Bb5"
    const from = toks[i - 1]?.end ?? 0;
    // (same clause: in "Game four, and I'm still thinking about 6.Ba6" the game named is not the move's)
    const before = refs.filter((r) => !r.used && r.start >= from && r.end <= tk.start && !/[,;:—–]/.test(text.slice(r.end, tk.start))).at(-1);
    if (before) { before.used = true; tk.ref = before; }
  });
  // "game two's 6.Bb5 and 13.Bc5": a move joined to the one before it by "and" or a comma shares its game; and
  // "26.a3 and 20.Rac1 last game" the one after it
  toks.forEach((tk, i) => { if (!tk.ref && tk.joined && toks[i - 1].ref) tk.ref = toks[i - 1].ref; });
  for (let i = toks.length - 2; i >= 0; i--) if (!toks[i].ref && toks[i + 1].joined && toks[i + 1].ref) toks[i].ref = toks[i + 1].ref;
  for (const tk of toks) {
    tk.inCurrent = history.some((h) => h.num === tk.num && h.color === tk.color && h.san === tk.san);
    tk.where = tk.ref ? resolveRef(tk.ref.text, facts, text) : null;
    // the earlier game the move is from: the named one, else the only earlier game that has it
    const named = tk.where?.games?.filter((g) => g.moves.has(tk.key)) || [];
    const any = facts.games.filter((g) => g.moves.has(tk.key));
    tk.game = named[0] || (!tk.where && !tk.inCurrent && any.length === 1 ? any[0] : null);
  }
  return toks;
}

function attributionChecks(toks, facts) {
  const out = [];
  for (const tk of toks) {
    if (!tk.where) continue;
    const span = [Math.min(tk.start, tk.ref.start), Math.max(tk.end, tk.ref.end)];
    const token = tk.ref.start > tk.start ? `${tk.raw} … ${tk.ref.text}` : `${tk.ref.text} … ${tk.raw}`;
    const inNamed = tk.where.games.some((g) => g.moves.has(tk.key));
    const ok = inNamed || (!!tk.where.current && tk.inCurrent);
    const g = tk.where.games.find((x) => x.moves.has(tk.key));
    out.push({ token, ok, via: ok ? (g ? `earlier game record (game ${g.num}, ${agoText(g.ago)})` : 'history') : null, span, kind: 'which game' });
  }
  return out;
}
const agoText = (n) => (n === 1 ? 'last game' : `${n} games ago`);

// ---- counts: "twice now", "the third time", "four bishops in three games", "every game" ----
const KEYWORDS = [
  [/\b(?:hang\w*|hung|en\s+prise|loose|for\s+free|(?:can|could)\s+(?:just\s+|simply\s+)?(?:be\s+)?tak\w+|unguarded|undefended|blunder\w*|drop\w*|wander\w*|parked)\b/i, ['hung_piece', 'dropped_pawn']],
  [/\bthreat\w*\b/i, ['missed_threat']],
  [/\bmate\b/i, ['allowed_mate']],
  [/\bdevelop\w*|asleep|castl\w*|king\s+in\s+the\s+(?:middle|centre|center)\b/i, ['development_issue', 'king_safety_issue']],
  [/\bpawn\s+(?:structure|weakness)\w*|doubled|isolated\b/i, ['pawn_structure_issue']],
  [/\bexchange|trade\w*\b/i, ['bad_exchange']],
  [/\btactic\w*|fork\w*|pin\w*|skewer\w*\b/i, ['walked_into_tactic', 'missed_tactic']],
  [/\baimless|quiet|shuffl\w*|drift\w*\b/i, ['positional_inaccuracy']],
];
function countClaims(text) {
  const out = [];
  const taken = [];
  const push = (m, c) => {
    const span = [m.index, m.index + m[0].length];
    if (taken.some(([a, b]) => span[0] < b && span[1] > a)) return;
    if (/\b(?:move|ply)\s+$/i.test(text.slice(0, span[0]))) return; // "on move six across three games": a move number
    const tail = text.slice(span[1], span[1] + 12);
    if (/^\s+in\s+a\s+row\b/i.test(tail)) return; // runs in this game are checked elsewhere
    taken.push(span);
    out.push({ ...c, token: m[0], span });
  };
  // "four bishops in three games", "six in four games", "four times across our games"
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+(?:(${PIECES}s?|times|blunders|mistakes|hanging\\s+pieces)\\s+)?(?:(?:left|hung|parked|dropped|en|prise|hanging|undefended|loose|given|away)\\s+){0,3}(?:in|across|over|from)\\s+(?:(?:our|your|the|these|those|last)\\s+)?(?:(${NW})\\s+)?games\\b`, 'gi'))) {
    push(m, { n: numOf(m[1]), noun: m[2] || null, games: m[3] ? numOf(m[3]) : null });
  }
  for (const m of text.matchAll(/\b(?:every|each)\s+(?:single\s+)?game\b|\bboth\s+games\b/gi)) push(m, { every: true });
  for (const m of text.matchAll(new RegExp(`\\ball\\s+(${NW})\\s+(?:of\\s+(?:our|your|the)\\s+)?games\\b`, 'gi'))) push(m, { every: true, games: numOf(m[1]) });
  // "three bishops on move six": how many instances were of one piece on one move number
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+(${PIECES})s?\\s+(?:[\\w-]+\\s+){0,3}?on\\s+move\\s+(${NW})\\b`, 'gi'))) push(m, { n: numOf(m[1]), noun: m[2], moveNo: numOf(m[3]) });
  // "four of those were bishops": how many of the instances were of one piece
  for (const m of text.matchAll(new RegExp(`\\b(${NW})\\s+of\\s+(?:those|them|these|which|the\\s+\\w+)\\s+(?:were|was|are|have\\s+been)?\\s*(${PIECES})s?\\b`, 'gi'))) push(m, { n: numOf(m[1]), noun: m[2] });
  // "the third time", "a third bishop"
  for (const m of text.matchAll(new RegExp(`\\b(${OW})\\s+time\\b`, 'gi'))) if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]) });
  for (const m of text.matchAll(new RegExp(`\\ba\\s+(${OW})\\s+(${PIECES})\\b`, 'gi'))) if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]), noun: m[2] });
  // "the third quiet drift", "your second aimless pawn-or-queen shuffle in two games": an ordinal before a word for a
  // habit counts its instances
  for (const m of text.matchAll(new RegExp(`\\b(?:the|a|your|that's|this\\s+is)\\s+(${OW})\\s+(?:[\\w-]+\\s+){0,3}?(?:drift|shuffle|blunder|gift|giveaway|freebie|slip|mistake|oversight|hang|donation|present)s?\\b(?:\\s+(?:in|across|over)\\s+(?:(?:our|your|the|these)\\s+)?(${NW})\\s+games)?`, 'gi'))) {
    if (numOf(m[1]) >= 2) push(m, { n: numOf(m[1]), games: m[2] ? numOf(m[2]) : null });
  }
  // "twice now", "four times"
  for (const m of text.matchAll(new RegExp(`\\b(twice|thrice|(${NW})\\s+times)\\b(?!\\s+(?:as|more|less|the|over))`, 'gi'))) {
    if (/\bthink\s+$/i.test(text.slice(0, m.index))) continue;
    push(m, { n: m[1].toLowerCase() === 'twice' ? 2 : m[1].toLowerCase() === 'thrice' ? 3 : numOf(m[2]) });
  }
  return out;
}

// only sentences about earlier games: a move or a game named from one, or "games"
const aboutEarlier = (text, toks) => toks.some((t) => t.game || (t.where && !t.where.current)) || /\bgames\b/i.test(text)
  || [...text.matchAll(REF_RE)].some((m) => !/\b(?:this|today|tonight)/i.test(m[0]));

// the habits a sentence speaks of: the tags its cited moves share, else its words, else the move being reacted to
function habitsFor(text, toks, facts, live) {
  const tagsOf = (t) => {
    if (t.game) return t.game.moves.get(t.key)?.tags || [];
    if (t.inCurrent) return facts.habits.filter((h) => h.instances.some((x) => x.ago === 0 && norm(x.label) === t.key)).map((h) => h.tag);
    return [];
  };
  const cited = toks.map(tagsOf).filter((x) => x.length);
  let tags = cited.length ? cited.reduce((a, b) => a.filter((x) => b.includes(x))) : [];
  if (!tags.length && cited.length) tags = [...new Set(cited.flat())];
  if (!tags.length) tags = [...new Set(KEYWORDS.filter(([re]) => re.test(text)).flatMap(([, t]) => t))];
  let habits = facts.habits.filter((h) => tags.includes(h.tag));
  if (!habits.length && !tags.length) habits = live.length ? facts.habits.filter((h) => live.includes(h.tag)) : facts.habits;
  return habits;
}

function countChecks(text, toks, facts, live) {
  const claims = countClaims(text);
  if (!claims.length) return [];
  if (!aboutEarlier(text, toks)) return [];
  const habits = habitsFor(text, toks, facts, live);
  // "twice before" / "already twice": a count of the instances before the move being reacted to
  const beforeNear = (c) => /^\W*(?:[\w']+\s+){0,2}?(?:before|previously)\b/i.test(text.slice(c.span[1]))
    || /\b(?:already|previously)\s+(?:[\w']+\s+){0,2}$/i.test(text.slice(0, c.span[0]));
  // "6.Ba6 has now handed me a bishop twice": how often that very move was played with the habit
  const sameMove = (n) => toks.some((t) => facts.habits.some((h) => h.instances.filter((x) => norm(x.label) === t.key).length === n));
  const out = [];
  for (const c of claims) {
    const piece = c.noun && !/^(?:piece|pieces|times|blunders|mistakes|hanging)/i.test(c.noun) ? c.noun.toLowerCase().replace(/s$/, '').replace(/^minor piece$/, '') : null;
    const ok = habits.some((h) => {
      const onMove = (x) => !c.moveNo || parseInt(x.label, 10) === c.moveNo;
      const inst = h.instances.filter((x) => (!piece || x.piece === piece) && onMove(x));
      const liveOne = h.live && (!piece || facts.livePiece === piece) && (!c.moveNo || facts.liveMoveNo === c.moveNo) ? 1 : 0;
      const total = inst.length + liveOne;
      const games = new Set(inst.map((x) => x.gameId)).size + (liveOne && !inst.some((x) => x.ago === 0) ? 1 : 0);
      if (c.every) {
        const all = facts.games.length + (liveOne || inst.some((x) => x.ago === 0) ? 1 : 0);
        return games >= 2 && games === all && (c.games == null || c.games === all);
      }
      const nOk = c.n === total || (liveOne && beforeNear(c) && c.n === total - 1);
      return nOk && (c.games == null || c.games === games);
    });
    const okMove = !ok && !piece && !c.every && c.games == null && sameMove(c.n);
    out.push({ token: c.token, ok: ok || okMove, via: ok ? 'count from the earlier games' : okMove ? 'count of the move named, from the earlier games' : null, span: c.span, kind: 'count' });
  }
  return out;
}

// ---- the board in an earlier game: "your knights were still asleep" at the move cited ----
const HOME = { w: { n: ['b1', 'g1'], b: ['c1', 'f1'] }, b: { n: ['b8', 'g8'], b: ['c8', 'f8'] } };
const ASLEEP = '(?:asleep|sleeping|in\\s+bed|at\\s+home|undeveloped|unmoved|in\\s+the\\s+stable|on\\s+(?:their|its|the)\\s+(?:starting|home|original)\\s+squares?|(?:had|has|have)(?:\\s+not|n\'t)\\s+moved|not\\s+(?:yet\\s+)?developed)';
function developmentChecks(text, toks, voss) {
  const out = [];
  const res = [
    new RegExp(`\\b(?:(my|your|his|their)\\s+)?(knights?|bishops?|minor\\s+pieces)\\b(?:\\s+[\\w']+){0,3}?\\s+(?:still\\s+)?${ASLEEP}`, 'gi'),
    new RegExp(`\\b(?:(my|your|his|their)\\s+)?(?:undeveloped|sleeping|unmoved)\\s+(knights?|bishops?|minor\\s+pieces)\\b`, 'gi'),
  ];
  for (const re of res) for (const m of text.matchAll(re)) {
    const cited = toks.filter((t) => t.game && t.game.moves.get(t.key)?.fenBefore);
    if (!cited.length) continue;
    const at = m.index;
    const tk = cited.reduce((a, b) => (Math.abs(b.start - at) < Math.abs(a.start - at) ? b : a));
    const g = tk.game;
    const color = m[1]?.toLowerCase() === 'my' ? (voss || (g.humanColor === 'w' ? 'b' : 'w')) : g.humanColor;
    if (!color) continue;
    const board = boardOf(g.moves.get(tk.key).fenBefore);
    const kind = m[2].toLowerCase();
    const types = /minor/.test(kind) ? ['n', 'b'] : [kind[0] === 'k' ? 'n' : 'b'];
    const plural = /s$/.test(kind);
    const own = Object.entries(board).filter(([, p]) => p.color === color && types.includes(p.type));
    const home = own.filter(([sq, p]) => HOME[color][p.type].includes(sq));
    const ok = own.length > 0 && (plural ? home.length === own.length : home.length > 0);
    out.push({ token: `${m[0]} … ${tk.raw}`, ok, via: ok ? `position before ${tk.raw} in game ${g.num}` : null, span: [Math.min(at, tk.start), Math.max(at + m[0].length, tk.end)], kind: 'earlier position' });
  }
  return out;
}

// ---- what could take it: "every one of them left where a pawn of mine could bite it", "both eaten by a pawn" ----
// Checked on the position after each earlier move named (or, for "every one of them" / "both", each instance of the
// habit counted, of the piece named): a pawn of the other side must attack the square, and for "eaten by a pawn" the
// reply must be a pawn capture there. Run on 6e4d1d3: 6.Bh4 was taken by a bishop, with no pawn on it.
const PAWN_CAN = /\b(?:a|my|one\s+of\s+my|the|an?|your)\s+(?:[a-h]-)?pawns?(?:\s+of\s+(?:mine|yours))?\s+(?:can|could|would|will|was\s+able\s+to)\s+(?:just\s+|simply\s+|happily\s+)?(?:eat|take|bite|grab|capture|munch|snap|nab|hit)\b/i;
const PAWN_ATE = /\b(?:eaten|taken|bitten|grabbed|captured|swallowed|munched)\s+by\s+(?:a|my|the|one\s+of\s+my)?\s*(?:[a-h]-)?pawns?\b/i;
const ALL_OF = new RegExp(`\\b(?:every\\s+(?:single\\s+)?one|all\\s+of\\s+them|each\\s+of\\s+them|each\\s+one|both|all\\s+${NW})\\b`, 'i');
function afterMove(fen, san) {
  try { const c = new Chess(fen); const mv = c.move(san); return { c, to: mv.to, opp: mv.color === 'w' ? 'b' : 'w' }; } catch { return null; }
}
function pawnTakerChecks(text, toks, facts, live) {
  const can = PAWN_CAN.exec(text), ate = PAWN_ATE.exec(text);
  if (!can && !ate) return [];
  let inst = [];
  if (ALL_OF.test(text) && aboutEarlier(text, toks)) {
    const piece = (text.match(/\b(king|queen|rook|bishop|knight)s\b/i) || [])[1]?.toLowerCase();
    inst = habitsFor(text, toks, facts, live).filter((h) => ['hung_piece', 'dropped_pawn'].includes(h.tag))
      .flatMap((h) => h.instances).filter((x) => !piece || x.piece === piece);
  } else {
    for (const t of toks.filter((x) => x.game)) {
      const mv = t.game.moves.get(t.key);
      if (mv?.human) inst.push({ fenBefore: mv.fenBefore, san: mv.san, label: mv.label, reply: replyIn(t.game, mv.ply) });
    }
  }
  inst = inst.filter((x) => x.fenBefore);
  if (!inst.length) return [];
  const out = [];
  for (const [m, eaten] of [[can, false], [ate, true]]) {
    if (!m) continue;
    const bad = inst.filter((x) => {
      const a = afterMove(x.fenBefore, x.san);
      if (!a) return false;
      if (eaten) {
        if (!x.reply?.san) return false; // not on record: not checked
        return !(/^[a-h]x/.test(x.reply.san) && (x.reply.uci ? x.reply.uci.slice(2, 4) === a.to : x.reply.san.includes(a.to)));
      }
      return !a.c.attackers(a.to, a.opp).some((sq) => a.c.get(sq)?.type === 'p');
    });
    out.push({ token: m[0], ok: !bad.length, via: bad.length ? null : `position after ${inst.map((x) => x.label).join(', ')}`, span: [m.index, m.index + m[0].length], kind: 'earlier position' });
  }
  return out;
}
const replyIn = (g, ply) => { for (const mv of g.moves.values()) if (mv.ply === ply + 1) return { san: mv.san, uci: null }; return null; };

// ---- which piece: "a quiet queen shuffle like 26.a3 and 20.Rac1" ----
const MOVE_WORDS = '(?:quiet\\s+|aimless\\s+|little\\s+|pointless\\s+|early\\s+|another\\s+)*(?:moves?|shuffles?|sorties?|trips?|retreats?|lifts?|jumps?|hops?|excursions?|walks?|wander(?:ing)?s?|adventures?|outings?|raids?|swings?|mano?euvres?|maneuvers?|journeys?|pushe?s?|advances?|steps?)?';
function pieceChecks(text) {
  const out = [];
  const re = new RegExp(`\\b(king|queen|rook|bishop|knight|pawn)s?\\s+${MOVE_WORDS}\\s*(?:,\\s*)?(?:just\\s+)?(?:like|such\\s+as|same\\s+as|as\\s+with)\\s+`, 'gi');
  for (const m of text.matchAll(re)) {
    const from = m.index + m[0].length;
    const seg = text.slice(from).split(/[;:!?—–(]|\.(?=\s|$)/)[0];
    for (const t of seg.matchAll(SAN_RE)) {
      if (!/\d+\./.test(t[0])) continue;
      const san = norm(t[1]);
      const p = pieceOf(san);
      const want = m[1].toLowerCase();
      const ok = p === want || (want === 'rook' && /^O-O/.test(san));
      out.push({ token: `${m[1]} … ${t[0].trim()}`, ok, via: ok ? 'piece of the move named' : null, span: [m.index, from + t.index + t[0].length], kind: 'which piece' });
    }
  }
  return out;
}

export function verifyCallbacks(sentence, { history = [], past = null, voss = null } = {}) {
  const text = String(sentence).replace(/[’]/g, "'");
  const out = [...pieceChecks(text)];
  const facts = past?.callbacks;
  if (!facts?.games) return out;
  if (/\?\s*$/.test(text) && !/[.!]/.test(text)) return out; // a question asserts nothing
  const toks = attribute(text, facts, history);
  out.push(...attributionChecks(toks, facts), ...countChecks(text, toks, facts, facts.liveTags || []), ...developmentChecks(text, toks, voss),
    ...pawnTakerChecks(text, toks, facts, facts.liveTags || []));
  return out;
}
