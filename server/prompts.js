// Builders for the data part of each prompt. Everything here is verified data.
import { TRASH_LEVELS } from './persona.js';
import { CLASS_LABEL } from './chess/analysis.js';
import { outcomeDetail } from './profile.js';
import { COUNT_CAP } from './numwords.js';

const C = { w: 'White', b: 'Black' };
export const pawns = (cp) => `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(2)}`;
export function evalWords(cp, mate) {
  if (mate != null && mate !== 0) return mate > 0 ? `forced mate in ${mate} for you` : `you get mated in ${-mate}`;
  const a = Math.abs(cp);
  const s = pawns(cp);
  if (a < 30) return `about equal (${s})`;
  if (a < 100) return `${cp > 0 ? 'slightly better for you' : 'slightly worse for you'} (${s})`;
  if (a < 250) return `${cp > 0 ? 'clearly better for you' : 'clearly worse for you'} (${s})`;
  return `${cp > 0 ? 'winning for you' : 'losing for you'} (${s})`;
}

export function movesText(rec, maxPlies = 80) {
  const ms = rec.moves.slice(-maxPlies);
  if (!ms.length) return '(no moves yet)';
  return ms.map((m, i) => (m.color === 'w' || i === 0 ? m.label : m.san)).join(' ');
}

export function trashLine(level) {
  const t = TRASH_LEVELS[level] || TRASH_LEVELS[2];
  return `Trash-talk intensity: ${t.level} (${t.name}: ${t.desc}).`;
}

const LENGTH = { silent: 'say nothing (empty commentary)', brief: 'a few words, at most ~12', normal: '1-2 sentences', major: '2-4 sentences' };
export const lengthGuide = (level) => LENGTH[level] || LENGTH.normal;
// Spoken reactions: a word budget per significance level, the same on every model. The prompt states it and it sizes
// max_tokens; the model ends its own sentences. Arbiter 4db1ad1: cutting at the budget (PR #63) dropped 62 sentences
// and left Voss flatter, since Sonnet and Haiku do not write to a cap. Game.speak steps in only past a hard ceiling
// of twice the budget, and then drops whole trailing sentences and records them.
export const REACTION_WORDS = { brief: 12, normal: 30, major: 50 };
export const reactionWordBudget = (level) => REACTION_WORDS[level] || REACTION_WORDS.normal;
export const reactionWordCeiling = (level) => 2 * reactionWordBudget(level);
// Room for reasoning on models that cannot turn it off (issue #88). Opus 5.5 on OpenRouter thinks before some spoken
// lines whatever is asked (no reasoning setting turns it off or caps it: reasoning.max_tokens 1 still thought for 266
// tokens), and at 304 max_tokens 7 of 37 reactions ended with nothing but reasoning. max_tokens only caps; a reply
// that does not think uses none of this.
export const REASONING_ALLOWANCE = 2048;
// about 1.3 tokens a word, so the ceiling fits twice over, on top of the reasoning allowance
export const reactionMaxTokens = (level) => REASONING_ALLOWANCE + 4 * reactionWordBudget(level);
// the other spoken lines (intro, game over, resign, answers): a few sentences, plus the same allowance
export const SPOKEN_MAX_TOKENS = REASONING_ALLOWANCE + 400;
// Said when the model gave no reaction at all, even on a retry (issue #88): the engine's grade of the move, in his
// voice, with no board claim beyond it.
const FALLBACK = {
  brilliant: 'Brilliant. I did not want to see that.', great: 'Great move. Now I actually have to think.',
  best: 'Best move. Fine, my turn.', good: 'Solid. My turn.', okay: 'Fine. My move.',
  inaccuracy: 'Playable, but you just made my life easier.', mistake: "That's a mistake, and I intend to prove it.",
  blunder: "That's a blunder. Thank you.",
};
export const reactionFallback = (a) => FALLBACK[a?.classification] || 'Noted. My move.';
const REACTION_LENGTH = {
  brief: 'one sentence, 12 words or fewer',
  normal: '1-2 sentences, 30 words or fewer',
  major: '2-4 sentences, 50 words or fewer',
};
export const reactionLength = (level) => REACTION_LENGTH[level] || REACTION_LENGTH.normal;
export const countWords = (s) => (String(s).match(/[A-Za-z0-9][\w'’.+#=-]*/g) || []).length;

export function recentLines(rec, n = 6) {
  const ls = rec.transcript.filter((t) => t.speaker === 'ai' && t.text).slice(-n);
  return ls.length ? ls.map((t) => `- "${t.text}"`).join('\n') : '(nothing yet)';
}

// The stable, append-only part of the reaction and deliberation prompts (issue #25 cost): the game's constants, then
// one block per ply, oldest first, with what Voss said at that ply. A ply's block does not change once the ply is
// over, so each call's blocks are a prefix of the next call's. Providers that support it put a cache breakpoint after
// the last block; the next call reads everything up to there from the cache and writes only the new plies.
// `uptoPly`: the last ply whose move and spoken lines are final (the move being reacted to goes in the per-move part).
export function gameLogBlocks(rec, uptoPly) {
  const said = new Map();
  for (const t of rec.transcript) {
    if (t.speaker !== 'ai' || !t.text || !(t.ply <= uptoPly)) continue;
    if (!said.has(t.ply)) said.set(t.ply, []);
    said.get(t.ply).push(t.text);
  }
  const quote = (ply) => said.get(ply).map((x) => `"${x}"`).join(' ');
  // the trash-talk level is part of the game's constants (it changes only when the player sets it), so it is cached
  const head = ['## THIS GAME', `You play ${C[rec.aiColor]}; your opponent plays ${C[rec.humanColor]}.`, trashLine(rec.trash),
    rec.customStart ? `The game started from a custom position: ${rec.startFen}` : null,
    '## GAME LOG (every move before the current one, oldest first, with what you said; never repeat a line, joke shape or opener from it)'];
  const blocks = [head.filter(Boolean).join('\n') + '\n'];
  if (said.has(0)) blocks.push(`Before the first move you said: ${quote(0)}\n`);
  for (const m of rec.moves) {
    if (m.ply > uptoPly) break;
    blocks.push(`${m.label} (${m.by === 'ai' ? 'you' : 'them'})${said.has(m.ply) ? ` — you said: ${quote(m.ply)}` : ''}\n`);
  }
  return blocks;
}

// How his last few lines began, for the per-move part: the full game log is long, and a reply that opens the way the
// last three did ("Nf3? I braced for ...") reads like a template.
export function recentOpeners(rec, n = 4) {
  const ls = rec.transcript.filter((t) => t.speaker === 'ai' && t.text && t.kind !== 'intro').slice(-n);
  if (!ls.length) return null;
  return `Your last ${ls.length} lines began: ${ls.map((t) => `"${t.text.split(/\s+/).slice(0, 5).join(' ')}…"`).join(', ')}. Open differently this time (not "<move>? I had/braced/expected …" again if you just did).`;
}

export function predictionText(intent, match) {
  if (!intent) return 'No prediction recorded (this is your first decision or the game was loaded).';
  const p = intent.predictions;
  const list = (a) => (a?.length ? a.map((x) => `${x.move} (${x.why})`).join('; ') : 'none');
  const lines = [
    `Recorded right after your move ${intent.label}, before they replied:`,
    `  likely: ${list(p.likely)}`, `  hoped for: ${list(p.hope)}`, `  worried about: ${list(p.worry)}`,
    `  engine's expected reply: ${intent.engineExpectedReply || 'n/a'}`,
    `  opportunities you were developing: ${(p.developing || []).join('; ') || 'none'}`,
    `  your plan is invalidated if: ${(p.invalidated_if || []).join('; ') || 'n/a'}`,
  ];
  if (match) {
    const s = {
      concerned: 'They played the reply you were WORRIED about.',
      hoped: 'They played the reply you HOPED for.',
      expected: match.engineExpected && !match.likely ? 'They played the engine\'s expected reply (you did not list it yourself).' : 'They played one of the replies you EXPECTED.',
      surprise: 'They played something you did NOT predict. Admit the surprise in a clause at most, then talk about the move itself.',
    }[match.status];
    if (s) lines.push(`RESULT: ${s}`);
  }
  return lines.join('\n');
}

// `recentMoves`: list only that many of the latest moves that served each objective (the deliberation needs the plan
// and its latest moves; the full list grows every turn and is processed again before the move is chosen).
export function objectivesText(rec, { recentMoves = Infinity } = {}) {
  const act = rec.objectives.filter((o) => o.status === 'active');
  const recent = rec.objectives.filter((o) => o.status !== 'active').slice(-2);
  if (!act.length && !recent.length) return 'No objectives recorded yet. Set 1-2 concrete ones now.';
  const served = (ms) => (!ms.length ? 'none yet' : ms.length <= recentMoves ? ms.join(', ') : `${ms.slice(-recentMoves).join(', ')} (and ${ms.length - recentMoves} earlier)`);
  const fmt = (o) => `${o.id} [${o.status}, since ${o.createdLabel}]: ${o.text}. Moves that served it: ${served(o.linkedMoves)}.${o.history.length ? ` Last note (${o.history.at(-1).label}): ${o.history.at(-1).note}` : ''}`;
  return [...act.map(fmt), ...recent.map((o) => `(closed) ${fmt(o)}`)].join('\n');
}

export function humanMoveBlock(a) {
  if (!a) return 'This is the first move of the game; there is no opponent move to assess.';
  const lines = [];
  // Issue #34: a move graded "Best" on the quick look that is not the engine's top choice must not read as the best
  // move: Voss said "it's the best move on the board" of 19.Re1+ when the top choice was Nd2.
  const verdict = a.isBest ? `${CLASS_LABEL[a.classification]} (the engine's top choice)`
    : `${a.classification === 'best' ? 'Close to best, but not the top choice' : CLASS_LABEL[a.classification]}; the engine's top choice was ${a.bestSan}, so do not call their move the best move`;
  lines.push(`Engine verdict: ${verdict}. Evaluation from YOUR side: before their move ${evalWords(-a.bestCpHuman)}; after it ${evalWords(-a.playedCpHuman)}.`);
  if (a.facts.length) lines.push(`What the move does: ${a.facts.join('; ')}.`);
  if (a.changes.length) lines.push(`What changed: ${a.changes.join(' ')}`);
  if (a.attacksNow.length) lines.push(`Their moved piece now attacks: ${a.attacksNow.join(', ')}.`);
  if (a.humanThreat) lines.push(`Intention probe (null-move engine check): if they could move again right now, they would play ${a.humanThreat.san}${a.humanThreat.gain >= 80 ? `, which would gain about ${(a.humanThreat.gain / 100).toFixed(1)} pawns` : ' (no big threat)'}.`);
  if (a.aiReply) lines.push(`Your best reply per engine: ${a.aiReply.san}; line ${a.aiReply.line}${a.aiReply.notes?.length ? ` (${a.aiReply.notes.join('; ')})` : ''}.`);
  if (a.aiThreatBefore) lines.push(`Before their move you were threatening ${a.aiThreatBefore.san} (worth ~${(a.aiThreatBefore.gain / 100).toFixed(1)}). ${a.tags.some((t) => t.tag === 'missed_threat') ? 'They IGNORED it.' : a.tags.some((t) => t.tag === 'parried_threat') ? 'They dealt with it.' : a.aiReply?.uci === a.aiThreatBefore.uci ? `It is still on: ${a.aiThreatBefore.san} is still your best reply.` : ''}`);
  // you have not replied yet: an engine reply is what you could play, not something that happened (issue #38)
  const tg = a.tags.map((t) => `${t.label}: ${outcomeDetail(t, a, [])}`);
  if (tg.length) lines.push(`Evidence tags recorded: ${tg.join(' | ')}`);
  return lines.join('\n');
}

export function tendencyText(matches) {
  if (!matches?.length) return 'No match with previously recorded tendencies.';
  const times = (n) => (['zero times', 'once', 'twice'][n] || `${n} times`);
  const ord = (n) => (['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'][n] || `${n}th`);
  // no exact running count above five (#77); the wording is his (voice.js)
  const count = (m) => (m.priorCount + 1 > COUNT_CAP ? `this move is another one (more than ${COUNT_CAP} times; give no number; say it is a repeat in your own words)` : `this move is the ${ord(m.priorCount + 1)} time; ${times(m.priorCount)} before it`);
  return matches.map((m) => `${m.label} — ${count(m)}${m.instances.length < m.priorCount ? ` (the ${m.instances.length} most recent below)` : ''}: ${m.instances.map((i) => `${i.where}: ${i.detail}`).join(' | ')}`).join('\n');
}

// The player's legal replies differ little from one candidate to the next, and SAN lists cost many tokens, so
// later candidates list only how their replies differ from the first playable one's.
function repliesText(c, base) {
  if (!base || base === c) return c.replies.join(' ');
  const have = new Set(c.replies), had = new Set(base.replies);
  const plus = c.replies.filter((x) => !had.has(x)), minus = base.replies.filter((x) => !have.has(x));
  if (plus.length + minus.length > 12) return c.replies.join(' ');
  return `as after ${base.san}${plus.length ? `, plus ${plus.join(' ')}` : ''}${minus.length ? `, minus ${minus.join(' ')}` : ''}${plus.length || minus.length ? '' : ' (identical)'}`;
}

export function candidatesText(cands) {
  const base = cands.find((c) => c.playable);
  return cands.map((c, i) => [
    `${i + 1}. ${c.san} | eval ${c.mate != null ? (c.mate > 0 ? `mate in ${c.mate}` : `mated in ${-c.mate}`) : pawns(c.cp)} | ${c.playable ? 'PLAYABLE' : `not playable (${c.why})`}`,
    `   Line: ${c.line}${c.materialSwing ? ` (net material ${c.materialSwing > 0 ? '+' : ''}${c.materialSwing} for you)` : ''}`,
    // Moves you cannot play only need their eval and line (for "why not" comparisons); details are for playable ones.
    c.playable && c.facts.length ? `   What it does: ${c.facts.join('; ')}` : null,
    c.playable && c.after?.length ? `   After it: ${c.after.join(' ')}` : null,
    c.playable && c.notes.length ? `   Line notes: ${c.notes.join(' | ')}` : null,
    // Predictions are only made for the move you choose, which must be playable: other moves skip the reply list.
    c.playable ? `   Their legal replies after it: ${repliesText(c, base)}` : null,
  ].filter(Boolean).join('\n')).join('\n');
}

export { C, CLASS_LABEL };
