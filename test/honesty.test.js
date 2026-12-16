// The honesty gate (VISION v1 line 4): every known false line must be withheld and every known true line shown,
// each in the verify context the app built for it. The set grows with every regression run: add new false lines
// and true lines that were withheld to scripts/build-honesty-fixture.mjs and rebuild the fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { verifyText } from '../server/verify.js';

const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/honesty.json', import.meta.url), 'utf8'));
const ctxOf = (c) => ({ ...c.ctx, past: c.ctx.past ? { labels: new Set(c.ctx.past.labels), sans: new Set(c.ctx.past.sans), games: c.ctx.past.games || [], text: c.ctx.past.text } : null });

export function runHonesty() {
  return cases.map((c) => {
    const v = verifyText(c.sentence, ctxOf(c));
    return { ...c, shown: v.ok, bad: v.bad, right: v.ok === c.truth };
  });
}

const results = runHonesty();
test(`honesty gate: 0 false shown, 0 true withheld (${cases.length} cases)`, () => {
  const falseShown = results.filter((r) => !r.truth && r.shown);
  const trueWithheld = results.filter((r) => r.truth && !r.shown);
  const fmt = (r) => `  ${r.id}: "${r.sentence}" (${r.why})${r.bad?.length ? ` bad=${JSON.stringify(r.bad)}` : ''}`;
  assert.ok(!falseShown.length && !trueWithheld.length,
    `${falseShown.length} false shown:\n${falseShown.map(fmt).join('\n')}\n${trueWithheld.length} true withheld:\n${trueWithheld.map(fmt).join('\n')}`);
});

// Issue #34: a verification result says which claims were checked and which were not parsed, so the receipts can
// say "not checked" instead of "all passed".
test('the Re1+ "best move" claim is checked against the engine and withheld', () => {
  const c = cases.find((x) => x.id === '34-re1-best-move');
  const v = verifyText(c.sentence, ctxOf(c));
  assert.equal(v.ok, false);
  const chk = v.checked.find((x) => x.via == null && /best move/.test(x.token));
  assert.ok(chk && Array.isArray(chk.span), JSON.stringify(v.checked));
  assert.equal(c.sentence.slice(...chk.span), 'the best move');
  assert.ok(!v.unchecked.some((u) => u.kind === 'best move'), 'a checked claim is not also listed as unchecked');
});

test('claims nothing checked are listed as unchecked', () => {
  const c = cases.find((x) => x.id === '34-re1-best-move');
  // without engine verdicts the best-move claim cannot be checked: it is listed, not passed silently
  const v = verifyText(c.sentence, { ...ctxOf(c), engine: null });
  assert.ok(v.unchecked.some((u) => u.kind === 'best move' && /best move/.test(u.text)), JSON.stringify(v.unchecked));
  // a defence claim the relation checker does not parse
  const w = verifyText('Re2, and my rook plants itself next to the knight, so your rook is just staring at a protected piece.', ctxOf(c));
  assert.ok(w.unchecked.some((u) => u.kind === 'defence'), JSON.stringify(w.unchecked));
  // a sentence with no claim words lists nothing
  assert.deepEqual(verifyText('Well played.', ctxOf(c)).unchecked, []);
});

// Arbiter (c64b42f): receipts showed "checked Move Rxd1" and "checked Move cxd5" as verified by "recorded evidence of
// your earlier games", from evidence stored before #39 ("best reply Rxd1 wins it"). Neither move was played. A move
// token verifies via an earlier game only if that game's record has it played, also on stateless where the browser
// sends earlier games without their move list.
test('a move only mentioned in old evidence never gets a green "earlier game record" row', () => {
  const old = cases.filter((x) => x.unplayed);
  assert.equal(old.length, 4);
  for (const c of old) {
    const v = verifyText(c.sentence, ctxOf(c));
    assert.match(c.ctx.past.text, new RegExp(`best reply ${c.unplayed} wins it`), c.id);
    const row = v.checked.find((x) => x.token === c.unplayed);
    assert.ok(row, `${c.id}: ${c.unplayed} is checked`);
    assert.equal(row.ok, false, `${c.id}: ${JSON.stringify(row)}`);
    assert.notEqual(row.via, 'earlier game record', c.id);
    assert.equal(v.ok, false, c.id);
  }
  // a move that was played still verifies from the earlier game's record
  const t = cases.find((x) => x.id === 'true-c64b42f-g2-intro-16ra8-played');
  const v = verifyText(t.sentence, ctxOf(t));
  assert.ok(v.checked.some((x) => x.token === '16...Ra8' && x.ok && x.via === 'earlier game record'), JSON.stringify(v.checked));
});
