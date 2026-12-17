import { mentionsResults, repeatedOffer, phraseStreak, withResults } from './verify-comparisons.js';
// The written review ranges over many positions. Only send sentences about
// game history through the callback gate. The final board alone cannot
// validate the prose attached to an arbitrary earlier ply of this game.
import { REF_RE, resolveRef } from './verify-callbacks.js';
import { lowerPawnMoves, splitSentences, verifyText } from './verify.js';
import { freeChecks, mentionsGainMove } from './verify-families.js';
import { currentClauses } from './verify-claims.js';
import { boardEvidence, consequenceChecks, moveReferences, retainedTurn } from './verify-consequences.js';

function mentionsHistory(text, past) {
  const named = [...text.matchAll(REF_RE)].some((m) => !resolveRef(m[0], past.callbacks, text)?.current);
  return named || repeatedOffer(text) || mentionsResults(text) || /\b(?:games|round|game (?:opening with|playing) it|(?:every|each|earlier) game|every time we meet|between us|previously|before last)\b/i.test(text);
}

// Walk the mapped fields once. Neither a current-game failure nor a
// historical failure may change the position for the next sentence.
export function checkReview(review, ctx) {
  ctx = withResults(ctx);
  const { history, voss, past } = ctx;
  const positions = boardEvidence();
  function clean(item, key) {
    if (!item?.[key]) return;
    const ply = item.ply ?? (item.refs?.length === 1 ? item.refs[0].ply : null);
    const links = ply == null ? item.refs : [{ ply }];
    const linked = ply == null ? null : history.find(m => m.ply === ply);
    let subject = linked;
    // Distinguish sentence endings like "at ply 24." from "24. Nc3".
    const sentences = splitSentences(item[key]).flatMap(s => s.split(/(?<=\bply \d+\.)\s+|(?<=\d\.)\s+(?=[A-Z][a-z]{2,}\b)/i));
    const kept = [];
    for (const raw of sentences) {
      const sentence = phraseStreak(raw, ctx);
      const text = sentence.replace(/’/g, "'");
      const current = currentClauses(text, past);
      const resolved = moveReferences(current, history, voss);
      let replyStarts;
      if (mentionsHistory(text, past)) {
        // Full speech verification also checks the current clauses.
        const verdict = verifyText(sentence, { ...ctx, previous: kept.at(-1), reviewTurn: subject, reviewLinks: links });
        if (!verdict.ok) continue;
        // Only replies already verified on a hypothetical continuation
        // must avoid a second legality check on the actual game board.
        replyStarts = new Set(verdict.checked.filter(c => c.ok && c.origin && c.after && c.span).map(c => c.span[0]));
      } else if (consequenceChecks(current, { history, voss, subject, linked, previous: kept.at(-1),
        engine: ctx.engine, links: item.refs, written: true, positions, resolved }).some(c => !c.ok)) {
        continue;
      }
      // Proposals and explicit played moves have a specific board to replay.
      // A general material claim cannot be checked on the final board.
      if (mentionsGainMove(current) && freeChecks(lowerPawnMoves(current).text, {
        history, voss, subject: linked ?? subject, links, proposalsOnly: true, replyStarts,
      }).some(c => !c.ok)) continue;
      subject = retainedTurn(current, history, subject, voss, resolved);
      kept.push(sentence);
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
