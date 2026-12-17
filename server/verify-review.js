import { mentionsResults, repeatedOffer, phraseStreak } from './verify-comparisons.js';
// The written review ranges over many positions. Only send sentences about
// game history through the callback gate. The final board alone cannot
// validate the prose attached to an arbitrary earlier ply of this game.
import { REF_RE, resolveRef } from './verify-callbacks.js';
import { splitSentences, verifyText } from './verify.js';

function writtenSentence(sentence, ctx) {
  const text = sentence.replace(/’/g, "'");
  const named = [...text.matchAll(REF_RE)].some((m) => !resolveRef(m[0], ctx.past.callbacks, text)?.current);
  if (!named && !repeatedOffer(text) && !mentionsResults(text) && !/\b(?:games|round|game (?:opening with|playing) it|(?:every|each|earlier) game|every time we meet|between us|previously|before last)\b/i.test(text)) return null;
  return verifyText(sentence, ctx);
}

// Mutate only the model's prose, leaving labels, valid ply links, metadata
// and section ordering intact.
export function checkReview(review, ctx) {
  function clean(item, key) {
    if (!item?.[key]) return;
    // Prose often ends with "at ply 24." The speech splitter preserves
    // trailing move numbers in case the next word is SAN ("24. Nc3").
    const sentences = splitSentences(item[key]).flatMap((s) => s.split(/(?<=\bply \d+\.)\s+/i));
    const kept = [];
    for (const raw of sentences) {
      const s = phraseStreak(raw, ctx);
      if (writtenSentence(s, { ...ctx, previous: kept.at(-1) })?.ok !== false) kept.push(s);
    }
    if (kept.length !== sentences.length || kept.some((s, i) => s !== sentences[i])) item[key] = kept.join(' ');
  }
  clean(review, 'headline');
  clean(review, 'summary');
  for (const m of review.keyMoments || []) clean(m, 'comment');
  for (const s of review.strengths || []) clean(s, 'text');
  for (const i of review.improvements || []) {
    for (const key of ['focus', 'why', 'habit']) clean(i, key);
  }
}
