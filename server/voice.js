// Variety in how Voss calls back a repeat and how he opens a game (Arbiter, 21b9bb5: "you keep doing this" in 7 of 8
// games, "h4 again?" word for word in two, and all eight intros on one template, "Game N, and I'm still thinking about
// last game's X..."). The prompts used to hand him the words for a repeat ("again", "another one", "you keep doing
// this"), and he read from that list. Now he is told which phrasings he already used, this game and in the last few
// games, and to find new ones; and each intro is given an angle that changes from game to game.
// This file only builds prompt text from what he said before; the facts he may cite still come from CALLBACKS.

const played = (g) => (g?.humanMoves?.length || 0) > 0;

// Words that mark a line as calling back a repeat (this game or an earlier one).
const MARK = new RegExp(String.raw`\b(again|once more|keep(?:s)? (?:doing|hanging|leaving|giving|playing|pushing|moving|parking|forgetting)|you keep|kept|another|same (?:\w+ )?(?:as|mistake|trick|idea|story|square|piece|move|habit|thing)|every (?:single )?game|games? ago|last game|(?:game|games) (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)|habit|tradition|ritual|signature|favou?rite|old friend|here we go|d[ée]j[àa] vu|as usual|like clockwork|on schedule|never learn|third time|fourth time|fifth time|repeat)\b`, 'i');

const sentences = (text) => String(text || '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const words = (s) => s.split(/\s+/).filter(Boolean);
const norm = (s) => s.toLowerCase().replace(/[“”"’]/g, (c) => (c === '’' ? "'" : '')).replace(/[^\w' .?!-]/g, ' ').replace(/\s+/g, ' ').trim();

// The repeat-flagging phrase of one sentence: the clause holding the marker, at most `max` words around it.
export function callbackPhrase(sentence, max = 8) {
  const m = MARK.exec(sentence);
  if (!m) return null;
  const clauses = sentence.split(/(?<=[,;:—–])\s+|\s+[—–]\s+/);
  let at = 0;
  const clause = clauses.find((c) => { const end = at + c.length + 1; const hit = m.index >= at && m.index < end; at = end; return hit; }) || sentence;
  const w = words(clause.replace(/^[,;:—–\s]+|[,;:—–\s]+$/g, ''));
  if (w.length <= max) return w.join(' ');
  const i = Math.max(0, words(clause.slice(0, Math.max(0, clause.toLowerCase().indexOf(m[0].toLowerCase())))).length);
  const from = Math.max(0, Math.min(i - Math.floor(max / 2), w.length - max));
  return w.slice(from, from + max).join(' ');
}

// The repeat phrasings in a list of spoken lines, most used first: [{ phrase, n }].
function tally(lines) {
  const by = new Map();
  for (const t of lines) for (const s of sentences(t)) {
    const p = callbackPhrase(s);
    if (!p) continue;
    const k = norm(p).replace(/[.?!]+$/, '');
    const e = by.get(k) || { phrase: p.replace(/[.,;:]+$/, ''), n: 0 };
    e.n += 1;
    by.set(k, e);
  }
  return [...by.values()].sort((a, b) => b.n - a.n);
}

// every spoken line (intros too: a repeat flagged in the intro counts), or only the intros
const spoken = (g, { intro = false } = {}) => (g?.transcript || []).filter((t) => t.speaker === 'ai' && t.text && !t.withheld && (!intro || t.kind === 'intro')).map((t) => t.text);

// The earlier games, most recent first (played ones, before `current` by date).
export function recentGames(earlier, current, n = 3) {
  return (earlier || []).filter((g) => g && g.id !== current?.id && played(g) && (!current || String(g.createdAt) < String(current.createdAt)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, n);
}

// What he has already said to flag a repeat: { thisGame, earlier } (each [{ phrase, n }]).
export function usedCallbackPhrases(current, earlier, { games = 3, ply = Infinity } = {}) {
  const mine = (current?.transcript || []).filter((t) => t.ply == null || t.ply < ply);
  return {
    thisGame: tally(spoken({ transcript: mine })),
    earlier: tally(recentGames(earlier, current, games).flatMap((g) => spoken(g))),
    games: recentGames(earlier, current, games).length,
  };
}

const quoteList = (xs, cap = 10) => xs.slice(0, cap).map((x) => `"${x.phrase}"${x.n > 1 ? ` (${x.n} times)` : ''}`).join(', ');

// The VOICE block for a spoken line that may call back a repeat (reaction, move commentary, review).
export function callbackVoiceText(used) {
  const out = ['## YOUR CALLBACK VOICE (how you flag a repeat; the facts still come only from CALLBACKS)'];
  if (used?.thisGame?.length) out.push(`Already said this game: ${quoteList(used.thisGame)}.`);
  if (used?.earlier?.length) out.push(`Said in the last ${used.games} game${used.games === 1 ? '' : 's'}: ${quoteList(used.earlier)}.`);
  // the shape: callbacks that begin with the same two words ("last game the ...", "you keep ...") read as one template
  const shapes = new Map();
  for (const x of [...(used?.thisGame || []), ...(used?.earlier || [])]) {
    const k = norm(x.phrase).split(' ').slice(0, 2).join(' ');
    if (k.split(' ').length === 2) shapes.set(k, (shapes.get(k) || 0) + x.n);
  }
  const worn = [...shapes].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([k]) => `"${k} …"`);
  if (worn.length) out.push(`Worn openings for a callback: ${worn.join(', ')}. Build it another way this time (put the earlier game at the end, ask it, or skip the game reference and name the square).`);
  if (used?.thisGame?.length || used?.earlier?.length) out.push('Do not reuse any of those phrasings or their sentence shape (if you asked "X again?", do not ask it again about another move).');
  out.push('When this move repeats a recorded habit, say so in words you have not used, and make it about this move: tie it to the earlier move, square, piece or game named in CALLBACKS, or to what it cost them then. Choose the angle the moment calls for (a comparison with the earlier game, a question, deadpan understatement, mock surprise, a bet you just collected on, the lesson they skipped), or let the punishment speak and do not mention the repeat at all. The stock forms "again", "another one" and "you keep doing this" are allowed at most once a game, and not if you used them last game. Above five, still give no number.');
  return out.join('\n');
}

// ---------------- intros ----------------
const RESULT = (g) => {
  const h = /^b/.test(String(g.humanColor || 'w')) ? 'b' : 'w';
  if (g.result === '1/2-1/2') return 'a draw';
  if (g.result !== '1-0' && g.result !== '0-1') return 'unfinished';
  const won = (g.result === '1-0') === (h === 'w');
  const how = g.termination ? String(g.termination).replace(/\s*\(AI\)\s*/i, '') : '';
  const who = /\(AI\)/i.test(String(g.termination || '')) ? 'I resigned' : null;
  return `${won ? 'they won' : 'you (Voss) won'}${who ? ` (${who})` : how && how !== 'resignation' ? ` by ${how}` : how === 'resignation' ? ' (they resigned)' : ''}`;
};

// The last few results, most recent first, and the current streak: "last game (game 11): you (Voss) won (they
// resigned); ... Streak: you (Voss) won the last 3 games." A streak above five gets no number (#77).
export function resultsText(earlier, current, nums, n = 4) {
  const all = recentGames(earlier, current, 50);
  if (!all.length) return null;
  const gs = all.slice(0, n);
  const won = (g) => RESULT(g).split(' ')[0];
  let k = 0;
  while (k < all.length && won(all[k]) === won(all[0]) && RESULT(all[k]) !== 'a draw' && RESULT(all[k]) !== 'unfinished') k += 1;
  const who = won(all[0]) === 'they' ? 'they' : 'you (Voss)';
  const streak = k >= 2 ? ` Streak: ${who} won ${k > 5 ? 'more than five games in a row (give no number)' : k === all.length ? `all ${k} games so far` : `the last ${k} games`}.` : '';
  return `Recent results, most recent first: ${gs.map((g, i) => `${i === 0 ? 'last game' : `${i + 1} games ago`}${nums?.get(g.id) ? ` (game ${nums.get(g.id)})` : ''}: ${RESULT(g)}`).join('; ')}.${streak}`;
}

const ANGLES = {
  moment: 'Open on one specific moment from an earlier game listed in CALLBACKS (a move of theirs, with the game named as written there), and say what you will be watching for.',
  habit: 'Open on a habit that runs across their games (from CALLBACKS or PLAYER HISTORY, with its count as written, no number above five), not on a single move from last game.',
  result: 'Open on how the recent games ended (the results below), not on a single move: a score to settle, a streak to keep or break.',
  fresh: 'No callback this time: greet them, set the stakes for this game (your colour, what you want from it), and keep the history for when the board brings it up.',
};
const ORDER = ['habit', 'result', 'fresh', 'moment'];

// The angle for the intro to game `num`: it turns from game to game, so no two games in a row open the same way.
// `has`: which angles the records support ({ moment, habit, result }).
export function introAngle(num, has = {}) {
  const ok = ORDER.filter((a) => a === 'fresh' || has[a]);
  if (!ok.length) return 'fresh';
  return ok[((Number(num) || 1) - 1) % ok.length];
}

// The HOW TO OPEN block for the intro: the angle, and how his last few intros began so he opens differently.
export function introVoiceText(current, earlier, { num, has = {}, results = null } = {}) {
  const prev = recentGames(earlier, current, 5).map((g) => spoken(g, { intro: true })[0]).filter(Boolean);
  if (!prev.length && !has.moment && !has.habit) return null;
  const angle = introAngle(num, has);
  return ['## HOW TO OPEN THIS INTRO',
    `Angle this time: ${ANGLES[angle]}`,
    angle === 'result' && results ? results : null,
    prev.length ? `Your last ${prev.length} intro${prev.length === 1 ? '' : 's'} began: ${prev.map((t) => `"${words(t).slice(0, 8).join(' ')}…"`).join(', ')}. Open differently: do not start with the game number, do not say you are "still thinking about" a move, and do not reuse their sentence shape.` : null,
  ].filter(Boolean).join('\n');
}
