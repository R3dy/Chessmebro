import { checkedLesson } from './verify-lessons.js';
import { moveQuestionField, withResults } from './verify-comparisons.js';
// Saved lines are re-checked with the current verifier when a game is loaded or resumed (issue #44).
// A transcript line keeps the verification it was saved with, so a game saved before a verifier fix (#41: earlier-game
// moves must have been played) would keep showing "✓ checked Rxd1 via earlier games" for a move that never happened.
// On load, every saved line of Voss's is re-run through verifyText with the context it was spoken in, rebuilt from the
// record (the positions around its ply, the engine lines and analysis saved for that ply, the moves played up to it,
// and the moves played in the other recorded games). A sentence that now fails is withheld: it leaves the text and is
// listed under the line's removed sentences, so it is counted like any other withheld sentence. The record is stamped
// with the verifier's fingerprint, so this runs once per verifier change, not on every load.
// This file only calls the verifier; the rules live in verify*.js.
import { repairCaptureReceipts } from '../public/js/receipt-checks.js';
import { checkReview } from './verify-review.js';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import * as V from './verify.js';
import * as VE from './verify-engine.js';
import { answerBoards, buildHistory, sentenceVerifier, recordSentence, splitSentences, pastRefs, pastWith, playedRefs, bothSides } from './verify.js';
import { callbackFacts, endPast } from './callbacks.js';
import { enginePosFromCands, enginePosFromHuman } from './verify-engine.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');

// The verifier's fingerprint: its source files when they can be read, else the source of its exported functions.
export const VERIFIER_STAMP = (() => {
  const h = crypto.createHash('sha256');
  try {
    const dir = new URL('.', import.meta.url);
    for (const f of fs.readdirSync(dir).filter((f) => /^verify.*\.js$/.test(f)).sort()) h.update(f).update(fs.readFileSync(new URL(f, dir)));
  } catch {
    for (const m of [V, VE]) for (const [k, v] of Object.entries(m).sort()) h.update(k).update(String(v));
  }
  return h.digest('hex').slice(0, 16);
})();

const sansOfLine = (line) => String(line || '').replace(/\d+\.(\.\.)?/g, ' ').split(/\s+/).filter(Boolean);

// Old answers have no result flag. A postgame line before the question
// establishes the order even if both answers were made at the same ply.
// Without such evidence only a terminal board can establish the result.
function answerAfterEnd(rec, entry) {
  if (entry.resultKnown != null) return entry.resultKnown === true;
  const transcript = rec.transcript || [];
  const index = transcript.indexOf(entry);
  if (index < 0) return false;
  const question = transcript.slice(0, index).findLastIndex(e => e.kind === 'question');
  return transcript.slice(0, question < 0 ? index : question).some(e =>
    e.ply === entry.ply && ['resign', 'gameover', 'review'].includes(e.kind));
}

// The context a saved line was checked against when it was spoken (mirrors the Game.speak callers in game.js).
// `others` are the other recorded games; `profileText` the profile summary Voss had for this game.
export function lineContext(rec, e, { others = [], profileText = '', tendencyText = () => '' } = {}) {
  const earlier = ['resign', 'gameover'].includes(e.kind) ? null : playedRefs(others);
  const byPly = new Map(rec.moves.map((m) => [m.ply, m]));
  const fenAt = (ply) => (ply <= 0 ? rec.startFen : byPly.get(ply)?.fenAfter) || null;
  const history = buildHistory({ ...rec, moves: rec.moves.filter((m) => m.ply <= e.ply) });
  const voss = rec.aiColor;
  const over = rec.status === 'over' && e.ply >= rec.moves.length;
  // the callback facts as they were when the line was spoken: only games played before this one, and this game's
  // moves up to the line (callbacks.js)
  const cb = (opts) => callbackFacts(others, rec, opts);
  switch (e.kind) {
    case 'intro':
      return { fens: [rec.startFen], lines: [], history: [], past: pastWith(cb({ ply: 0 }), earlier, profileText), voss };
    case 'reaction': {
      const a = rec.humanMoves.find((h) => h.ply === e.ply) || {};
      const m = byPly.get(e.ply);
      return { fens: [m?.fenBefore || fenAt(e.ply - 1), fenAt(e.ply)].filter(Boolean), lines: [a.aiReply?.sans || [], a.bestLineSans || [], a.humanThreat?.sans || []], history, voss,
        engine: { positions: [enginePosFromHuman(a)].filter(Boolean), evalVoss: over || a.playedCpHuman == null ? null : -a.playedCpHuman, subject: a.san || m?.san || null, subjectOwner: 'your' },
        past: pastWith(cb({ ply: e.ply, tags: a.tags || [], san: a.san || m?.san, label: a.label || m?.label }), earlier, tendencyText(a.tendency), ...(a.tendency || []).flatMap((t) => (t.instances || []).map((i) => i.where))) };
    }
    case 'move': {
      const d = rec.decisions.find((x) => x.ply === e.ply) || {};
      const m = byPly.get(e.ply);
      const human = rec.humanMoves.find((h) => h.ply === e.ply - 1) || null;
      const cands = (d.candidates || []).map((c) => ({ ...c, sans: c.sans || sansOfLine(c.line) }));
      const fenBefore = d.fenBefore || m?.fenBefore || fenAt(e.ply - 1);
      return { fens: [fenBefore, fenAt(e.ply)].filter(Boolean), lines: cands.map((c) => c.sans).concat([human?.aiReply?.sans || []]), history, voss,
        past: pastWith(cb(human ? { ply: human.ply, tags: human.tags || [], san: human.san, label: human.label } : { ply: e.ply }), earlier, profileText, human ? tendencyText(human.tendency) : ''),
        engine: { positions: [enginePosFromCands(fenBefore, cands, m?.san), enginePosFromHuman(human)].filter(Boolean),
          evalVoss: m ? cands.find((c) => norm(c.san) === norm(m.san))?.cp ?? null : null, subject: m?.san || null, subjectOwner: 'my' } };
    }
    case 'answer': {
      const lastDec = [...rec.decisions].reverse().find((d) => d.ply <= e.ply);
      const decs = rec.decisions.filter((d) => d.ply <= e.ply).slice(-3);
      const lines = (e.engineChecks || []).map((c) => c.sans || []).concat(decs.flatMap((d) => (d.candidates || []).map((c) => sansOfLine(c.line))));
      const lastHuman = [...rec.humanMoves].reverse().find((h) => h.ply <= e.ply) || null;
      const facts = over && answerAfterEnd(rec, e) ? cb() : cb({ ply: e.ply + 1 });
      return { ...answerBoards(fenAt(e.ply), byPly.get(e.ply), lastDec), lines, history, voss, past: pastWith(facts, earlier, profileText),
        engine: { positions: [lastDec && enginePosFromCands(lastDec.fenBefore, lastDec.candidates, lastDec.san), enginePosFromHuman(lastHuman)].filter(Boolean), evalVoss: null, subject: null } };
    }
    case 'review':
      return { review: true, fens: [fenAt(e.ply)].filter(Boolean), lines: [], history, voss, past: pastWith(cb({ ply: e.ply + 1 }), earlier, profileText), engine: reviewEngine(rec) };
    case 'resign': case 'gameover': {
      const f = fenAt(e.ply);
      // the evaluation at that point (#84: "a dead-level position" at +2.55)
      const atEnd = { ...rec, evals: (rec.evals || []).filter((x) => x.ply <= e.ply) };
      return { fens: f ? bothSides(f) : [], lines: [], history, voss,
        past: endPast(rec, () => others, over ? null : e.ply + 1), engine: reviewEngine(atEnd) };
    }
    default:
      return null; // lesson callbacks are checked separately from speech
  }
}

// Engine data for the spoken review (as game.js reviewEngine).
export function reviewEngine(r) {
  const moves = new Map((r.moves || []).map(m => [m.ply, m]));
  const last = r.evals?.at(-1);
  const positions = (r.humanMoves || []).map(h => enginePosFromHuman({ refined: true, ...h })).filter(Boolean);
  for (const d of r.decisions || []) {
    const move = moves.get(d.ply);
    if (!move || (d.fenBefore && d.fenBefore !== move.fenBefore)) continue;
    const position = enginePosFromCands(move.fenBefore, d.candidates, move.san);
    if (position) positions.push(position);
  }
  return { positions,
    evalVoss: last ? (r.aiColor === 'w' ? last.cpWhite : -last.cpWhite) : null, subject: null,
    evals: (r.evals || []).map((x) => ({ ply: x.ply, label: moves.get(x.ply)?.label || null, cpVoss: r.aiColor === 'w' ? x.cpWhite : -x.cpWhite })) };
}

// Re-check one saved line. Sentences that were withheld stay withheld (with their recorded checks); the shown
// sentences are verified again. Returns the new { text, verification, withheld } or null when nothing changed.
export function reverifyLine(e, ctx) {
  ctx = withResults(ctx);
  const old = repairCaptureReceipts(e.verification) || { checks: [], removed: [], unchecked: [] };
  const removed = [...(old.removed || [])];
  // Existing withheld sentences retain their indices. Older records only
  // identify the failing tokens, so never infer a passing check's owner.
  const denials = new Map();
  const keptChecks = (old.checks || []).filter(c => {
    if (c.removedIndex == null) return !c.ok && removed.some(r => (r.bad || []).includes(c.token));
    const row = removed[c.removedIndex];
    if (!row) return false;
    // Older held lines could certify a denial on the live board after
    // an impossible proposal. Keep the original hold, but retain that
    // positive subclaim only if its source and occurrence still agree.
    if (!c.ok || !c.deniedFrom || c.after || !row.sentence) return true;
    if (!denials.has(row)) denials.set(row, sentenceVerifier(ctx)(row.sentence).checked);
    return denials.get(row).some(x => x.ok && x.deniedFrom === c.deniedFrom &&
      x.token === c.token && x.span?.[0] === c.span?.[0]);
  });
  // Only legacy records need text-based exclusion. With provenance the
  // same words can be true after one anchor and false after another.
  const legacyRemoved = new Set((old.checks || []).some(c => c.removedIndex != null)
    ? [] : removed.map(r => r.sentence));
  const checks = [], unchecked = [], spoken = [];
  const verify = sentenceVerifier(ctx);
  // Streamed checks retain ordering even when the rejected text was
  // already deleted. Never let a later gain jump back over that cut.
  const cuts = new Map();
  // Replay every intervening rejection in order. The last cut alone
  // could hide a rejected rank behind an unrelated failed move.
  let pending = new Set();
  for (const c of old.checks || []) {
    if (removed[c.removedIndex]?.sentence) pending.add(c.removedIndex);
    if (pending.size && c.shownIndex != null) {
      cuts.set(c.shownIndex, pending);
      pending = new Set();
    }
  }
  for (const [i, raw] of splitSentences(e.text || '').entries()) {
    if (legacyRemoved.has(raw)) { verify.skip(raw); continue; }
    let cut;
    for (const index of cuts.get(i) ?? []) {
      cut = removed[index].sentence;
      verify.skip(cut);
    }
    // A historical cut still breaks adjacency. Only a question that
    // passes in full today can independently substantiate a saved answer.
    const current = cut && moveQuestionField(cut) && V.verifyText(cut, ctx).ok
      ? { ...ctx, verifiedQuestion: cut } : ctx;
    const v = verify(verify.phrase(raw, current)), s = v.sentence;
    if (recordSentence({ checks, removed, unchecked }, s, spoken.length, v, true)) spoken.push(s);
  }
  const text = spoken.join(' ').trim();
  // A spoken line can have a withheld sentence between two surviving ones.
  // Repairing a split capture can change property order. Compare values
  // so that a repaired receipt stays in its original sentence order.
  const unchanged = text === e.text && keptChecks.length &&
    old.checks.length === checks.length + keptChecks.length &&
    isDeepStrictEqual(checks, old.checks.filter(c => c.shownIndex != null));
  const verification = { checks: unchanged ? old.checks : [...checks, ...keptChecks], removed, unchecked };
  const same = text === (e.text || '').trim() && JSON.stringify(verification) === JSON.stringify({ checks: old.checks || [], removed: old.removed || [], unchecked: old.unchecked || [] });
  if (same && (!e.verification || old === e.verification)) return null;
  return { text, verification, withheld: !text && removed.length > 0 };
}

// Re-check every saved line of a record whose stamp is not the current verifier's. Mutates the record and returns
// the number of lines that changed (0 when the record was already checked by this verifier).
export function reverifyRecord(rec, opts = {}) {
  if (!rec || rec.verifiedWith === VERIFIER_STAMP) return 0;
  let changed = 0;
  for (const e of rec.transcript || []) {
    if (e.kind === 'lesson') {
      const before = e.text;
      checkedLesson(e, rec, opts.others || [], rec.decisions?.find(d => d.ply === e.ply)?.lesson);
      if (before !== e.text) changed++;
      continue;
    }
    if (e.speaker !== 'ai' || !e.verification) continue;
    const ctx = lineContext(rec, e, opts);
    if (!ctx) continue;
    let next;
    try { next = reverifyLine(e, ctx); } catch (err) { console.warn('[reverify]', rec.id, e.id, err.message); continue; }
    if (!next) continue;
    changed++;
    // Only the transcript knows where hidden sentences occurred.
    // Keep its matching spoken copy in sync before checking the fields
    // independently. A different draft has no such provenance.
    if (e.kind === 'review' && rec.review?.spoken && rec.review.spoken === e.text) {
      rec.review.spoken = next.text;
    }
    e.text = next.text;
    e.verification = next.verification;
    if (next.withheld) e.withheld = true; else delete e.withheld;
    // the decision record keeps the move commentary too (Inspector)
    if (e.kind === 'move') {
      const d = rec.decisions?.find((x) => x.ply === e.ply);
      if (d) { d.commentary = next.text; d.verification = next.verification.checks; }
    }
  }
  if (rec.review && !rec.review.engineOnly && !rec.review.error) {
    const ctx = withResults(lineContext(rec, { kind: 'review', ply: rec.moves.length }, opts));
    checkReview(rec.review, ctx);
    if (rec.review.spoken) rec.review.spoken = V.scrubText(rec.review.spoken, ctx).text;
  }
  rec.verifiedWith = VERIFIER_STAMP;
  return changed;
}

