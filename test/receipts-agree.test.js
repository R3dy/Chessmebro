// The receipt and the verifier must never disagree (follow-up to #34 / PR #35). For every sentence in the honesty
// fixture, run the server's own verifier, hand its saved-verification shape to the receipt logic the browser uses,
// and check: every server check lands on the sentence (shown, or withheld when it failed), every claim the server
// could not check appears under "Not checked", and nothing a check covered is listed as not checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { verifyText } from '../server/verify.js';
import { assignChecks, notChecked, serverUnchecked, locate, claimKind } from '../public/js/receipt-checks.js';

const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/honesty.json', import.meta.url), 'utf8'));
const ctxOf = (c) => ({ ...c.ctx, past: c.ctx.past ? { labels: new Set(c.ctx.past.labels), sans: new Set(c.ctx.past.sans), games: c.ctx.past.games || [], text: c.ctx.past.text } : null });
const low = (t) => String(t).toLowerCase();
const within = (text, claim) => low(claim).split(/\s*…\s*/).filter(Boolean).every((p) => low(text).includes(p));

test(`receipts agree with the verifier on all ${cases.length} honesty-fixture sentences`, () => {
  const problems = [];
  let engineChecks = 0, serverUnc = 0;
  for (const c of cases) {
    const v = verifyText(c.sentence, ctxOf(c));
    const verification = v.ok
      ? { checks: v.checked, removed: [], unchecked: v.unchecked.length ? [{ sentence: c.sentence, claims: v.unchecked }] : [] }
      : { checks: v.checked, removed: [{ sentence: c.sentence, bad: v.bad }], unchecked: [] };
    const sentences = v.ok ? [c.sentence] : [];
    const { shown, withheld } = assignChecks(sentences, verification);
    const placed = v.ok ? shown[0] : withheld[0];
    if (placed.length !== v.checked.length) {
      problems.push(`${c.id}: ${placed.length}/${v.checked.length} checks placed (missing ${v.checked.filter((x) => !placed.includes(x)).map((x) => x.token).join(', ')})`);
    }
    engineChecks += v.checked.filter((x) => ['best', 'evaluation'].includes(claimKind(x))).length;
    if (!v.ok) continue;
    const items = notChecked(c.sentence, shown[0], serverUnchecked(verification, c.sentence));
    serverUnc += v.unchecked.length;
    for (const u of v.unchecked) if (!items.some((it) => within(it.text, u.text))) problems.push(`${c.id}: server unchecked "${u.text}" missing from Not checked`);
    for (const ch of shown[0]) {
      const r = locate(c.sentence, ch);
      if (!r || claimKind(ch) === 'move') continue; // move names are single words: covered by the move rows
      const phrase = c.sentence.slice(r[0], r[1]).trim();
      if (items.some((it) => !v.unchecked.some((u) => within(it.text, u.text)) && low(it.text).includes(low(phrase)))) problems.push(`${c.id}: checked "${phrase}" also listed as not checked`);
    }
  }
  assert.ok(engineChecks > 0 && serverUnc > 0, `the fixture exercises engine checks (${engineChecks}) and unchecked claims (${serverUnc})`);
  assert.deepEqual(problems, []);
});

// #40: every part of a shown sentence that no check covers is under Not checked. Word by word: each word is inside a
// checked (non-move) phrase, is a checked move name, or appears in a Not checked item.
test('every word no check covers is listed under Not checked', () => {
  const problems = [];
  const sentences = [...cases.map((c) => [c.id, c.sentence, ctxOf(c)]),
    ...['Good.', 'Qxe4 was juicier, though.', 'a4, and now your queenside pawns get a nasty little shove.'].map((s, i) => [`extra${i}`, s, { fens: [], lines: [], history: [] }])];
  for (const [id, sentence, ctx] of sentences) {
    const v = verifyText(sentence, ctx);
    if (!v.ok) continue;
    const verification = { checks: v.checked, removed: [], unchecked: v.unchecked.length ? [{ sentence, claims: v.unchecked }] : [] };
    const checks = assignChecks([sentence], verification).shown[0];
    const items = notChecked(sentence, checks, serverUnchecked(verification, sentence)).map((it) => low(it.text)).join(' | ');
    const covered = checks.filter((c) => claimKind(c) !== 'move').map((c) => locate(sentence, c)).filter(Boolean);
    const moves = new Set(checks.filter((c) => claimKind(c) === 'move').map((c) => low(String(c.token).replace(/^\d+\.(\.\.)?/, '').replace(/[+#!?]/g, ''))));
    for (const m of sentence.matchAll(/(?:\d+\.(?:\.\.)?)?[\p{L}\p{N}][\p{L}\p{N}'’+#=-]*/gu)) {
      const w = low(m[0]);
      if (covered.some(([a, b]) => m.index >= a && m.index < b)) continue;
      if (/^(?:and|but|so|while|because|which|then)$/.test(w)) continue; // the joins the list splits clauses at
      if (moves.has(w.replace(/^\d+\.(\.\.)?/, '').replace(/[+#!?]/g, ''))) continue;
      if (!items.includes(w)) { problems.push(`${id}: "${m[0]}" in "${sentence}" is neither checked nor listed`); break; }
    }
  }
  assert.deepEqual(problems, []);
});
