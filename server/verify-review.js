import { nameAfterCut } from './verify-position.js';
import { parrySubjects } from './verify-history.js';
import { matchesRankSubject, rankSubjects } from './verify-choices.js';
import { defenseRate, mentionsTally } from './verify-tallies.js';
import { mentionsResults, repeatedOffer, narrowTarget, phraseStreak, withResults } from './verify-comparisons.js';
// The written review ranges over many positions. Only send sentences about
// game history through the callback gate. The final board alone cannot
// validate the prose attached to an arbitrary earlier ply of this game.
import { REF_RE, resolveRef } from './verify-callbacks.js';
import { lowerPawnMoves, splitSentences, verifyText } from './verify.js';
import { freeChecks, mentionsGainMove } from './verify-families.js';
import { currentClauses, linkedTurn } from './verify-claims.js';
import { boardEvidence, consequenceChecks, moveReferences, retainedTurn } from './verify-consequences.js';

function mentionsHistory(text, past) {
  const named = [...text.matchAll(REF_RE)].some((m) => !resolveRef(m[0], past.callbacks, text)?.current);
  return named || /\bgame with \d+\./i.test(text) || /both times a king move (?:ignored|stopped)|moving the same piece|castled yet again|different pawn this time|game after game|souvenirs from you|that pawn left [a-h][1-8] on move/i.test(text) || mentionsTally(text) || repeatedOffer(text) || mentionsResults(text) || /\b(?:games|round|game (?:opening with|playing) it|(?:every|each|earlier) game|every time we meet|between us|previously|before last)\b/i.test(text);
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
    const reviewLinks = !item.refs?.length ? links : item.ply == null || item.refs.every(r => r.ply === item.ply)
      ? item.refs : [...links, ...item.refs];
    const adviceLink = reviewLinks?.length ? linkedTurn(reviewLinks, history, past?.callbacks?.current) ?? null : undefined;
    const linked = ply == null ? null : history.find(m => m.ply === ply);
    let subject = linked;
    // Distinguish sentence endings like "at ply 24." from "24. Nc3".
    const sentences = splitSentences(item[key]).flatMap(s => s.split(/(?<=\bply \d+\.)\s+|(?<=\d\.)\s+(?=[A-Z][a-z]{2,}\b)/i));
    const kept = [];
    let antecedents = [];
    let prior, cut;
    for (const raw of sentences) {
      // Only adjacent accepted sentences can supply an implied subject.
      const previous = prior;
      prior = undefined;
      // A cut earlier sentence may have supplied the antecedents. Restore
      // explicit names from the two links, then check both recorded ranks.
      let named = narrowTarget(nameAfterCut(raw, cut), previous);
      cut = raw;
      if (/^Both were the (?:engine|computer|stockfish)['’]s (?:first|top) choice[.!]?$/i.test(raw)) {
        const moves = links?.map(l => history.find(h => h.ply === l.ply));
        const labels = moves?.map(h => h?.label);
        if (labels?.length !== 2 || !labels.every(Boolean) || labels[0] === labels[1]) continue;
        if (antecedents.length && (antecedents.length !== 2 ||
            !moves.some((h, i) => matchesRankSubject(antecedents[0], h, voss) &&
              matchesRankSubject(antecedents[1], moves[1 - i], voss)))) continue;
        named = raw.replace(/^Both/i, labels.join(' and '));
      }
      // A recorded first place can support praise for finding a move,
      // even when the engine did not evaluate every alternative.
      const praise = /^(\d+\.(?:\.\.)?\S+) was the only (?:good|reasonable|strong) (?:move|option)(?: in (?:the|this) position)?,? and (you|I) found it[.!]?$/.exec(named);
      const narrower = praise && linked?.label === praise[1] && (linked.color === voss) === (praise[2] === 'I')
        ? named.replace(/only .+?(?=,? and )/, "engine's top choice") : named;
      let sentence = phraseStreak(narrower, ctx, adviceLink, previous);
      // A separately named group can fail without discrediting the
      // earlier, individually dated move. Check the retained prefix anew.
      if (/\b(?:each|both|all|never|neither)\b.*\bthreats?\b/i.test(sentence)) {
        const clause = currentClauses(sentence, past);
        const refs = moveReferences(clause, history, voss);
        const groups = parrySubjects(clause, refs.refs, voss);
        if (groups.some(g => g.cut != null)) {
          const checks = consequenceChecks(clause, { history, voss, subject, linked, engine: ctx.engine,
            links, written: true, positions, resolved: refs });
          const failed = groups.find(g => checks.some(c => !c.ok && c.span &&
            (c.span[0] === g.span[0] || g.parts.some(p => p.interval?.span[0] === c.span[0] ||
              p.interval?.anchor?.span[0] === c.span[0] ||
              p.owners.some(owner => owner.span[0] === c.span[0])))));
          if (failed?.cut != null) sentence = sentence.slice(0, failed.cut).trimEnd() + '.';
        }
      }
      const text = sentence.replace(/’/g, "'");
      const current = currentClauses(text, past);
      const resolved = moveReferences(current, history, voss);
      // Keep explicit subjects across short asides, even if the sentence
      // was cut. Links may supply dates, never substitute different moves.
      const subjects = rankSubjects(resolved.refs);
      if (subjects.length) antecedents = subjects;
      const nominations = [];
      let replyStarts;

      // A frequency followed by worked examples has two scopes.
      // Check the rate against all grades, and each reply against
      // its own numbered board, just as for a standalone example.
      const rate = defenseRate(text);
      const examples = rate && text.indexOf(':', rate.index + rate[0].length);
      const datedExamples = examples > 0 && resolved.refs.some(r => r.t.numbered);
      if (datedExamples && (mentionsHistory(text.slice(examples + 1), past) ||
          !verifyText(sentence.slice(0, examples), ctx).ok ||
          resolved.refs.some(r => r.t.numbered && (!r.move || r.invalid)))) continue;
      if (!datedExamples && mentionsHistory(text, past)) {
        // Full speech verification also checks the current clauses.
        const verdict = verifyText(sentence, { ...ctx, previous, reviewTurn: subject, reviewLinks });
        if (!verdict.ok) continue;
        // Only replies already verified on a hypothetical continuation
        // must avoid a second legality check on the actual game board.
        replyStarts = new Set(verdict.checked.filter(c => c.ok && c.origin && c.after && c.span).map(c => c.span[0]));
      } else if (consequenceChecks(current, { history, voss, subject, linked, previous,
        engine: ctx.engine, links, written: true, positions, resolved, nominations }).some(c => !c.ok)) {
        continue;
      }
      // Proposals and explicit played moves have a specific board to replay.
      // A general material claim cannot be checked on the final board.
      if ((mentionsGainMove(current) || nominations.length) && freeChecks(lowerPawnMoves(current).text, {
        history, voss, subject: linked ?? subject, links, nominations, previous, proposalsOnly: true, replyStarts,
      }).some(c => !c.ok)) continue;
      subject = retainedTurn(current, history, subject, voss, resolved);
      kept.push(sentence);
      prior = sentence;
      cut = undefined;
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
