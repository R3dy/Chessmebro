// Review fields mix positions. Run the same consequence checks as speech,
// using explicit citations or the field's single linked move, never the
// final position as a fallback for an unanchored claim.
import { extractSanTokens } from './chess/motifs.js';
import { currentClauses } from './verify-claims.js';
import { buildHistory, splitSentences } from './verify.js';
import { consequenceChecks } from './verify-consequences.js';

export function checkCurrentReview(review, rec) {
  if (!review || review.error || review.engineOnly) return;
  const history = buildHistory(rec);
  const voss = rec.aiColor;
  function clean(item, key) {
    if (!item?.[key]) return;
    // The model returns ply numbers. Saved reviews carry resolved links.
    const plies = item.plies ?? item.refs?.map(ref => ref.ply);
    const ply = item.ply ?? (plies?.length === 1 ? plies[0] : null);
    let subject = ply == null ? null : history.find(m => m.ply === ply);
    const sentences = splitSentences(item[key]).flatMap(s => s.split(/(?<=\d\.)\s+(?=[A-Z][a-z]{2,}\b)/));
    const kept = sentences.filter(sentence => {
      const current = currentClauses(sentence.replace(/’/g, "'"));
      const checks = consequenceChecks(current, { history, voss, subject, written: true });
      const labels = extractSanTokens(current).filter(t => t.numbered).map(t => t.raw.replace(/\s/g, ''));
      const anchors = history.filter(m => labels.includes(m.label));
      if (anchors.length === 1) subject = anchors[0];
      return checks.every(c => c.ok);
    });
    if (kept.length !== sentences.length) item[key] = kept.join(' ');
  }
  for (const key of ['headline', 'summary', 'spoken']) clean(review, key);
  for (const m of review.keyMoments || review.key_moments || []) clean(m, 'comment');
  for (const s of review.strengths || []) clean(s, 'text');
  for (const i of review.improvements || []) for (const key of ['focus', 'why', 'habit', 'habit_or_drill']) clean(i, key);
}
