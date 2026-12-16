// A recorded game (Claude CLI provider, test/fixtures/game-best-move.json, built by playtest/make-best-move-fixture.mjs)
// whose reaction to 11.Qe3 claims "the best move" (checked against the engine: true), "the only move" (false, so the
// sentence was withheld), "You are better" (checked against the engine evaluation) and "My best reply is Nf5" (no
// engine verdict for that position: unchecked). The receipt must say exactly what the verifier said, line by line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { splitSentences, assignChecks, notChecked, serverUnchecked, claimKind } from '../public/js/receipt-checks.js';

const rec = JSON.parse(fs.readFileSync(new URL('./fixtures/game-best-move.json', import.meta.url), 'utf8'));
const line = rec.transcript.find((e) => e.kind === 'reaction' && e.verification?.checks.some((c) => c.via === 'engine verdict'));

test('the recorded game has a reaction with an engine-checked best-move claim', () => {
  assert.ok(line, 'reaction with an engine verdict');
  assert.equal(rec.moves.find((m) => m.ply === line.ply)?.label, '11.Qe3');
});

test('the receipt shows the engine checks as checked, on the sentence that made them', () => {
  const sentences = splitSentences(line.text);
  const { shown, withheld } = assignChecks(sentences, line.verification);
  const rows = shown.map((cs) => cs.map((c) => [c.token, claimKind(c)]));
  assert.deepEqual(rows, [
    [['Qe3', 'move'], ['Qe3: the best move', 'best']],
    [['You are better', 'evaluation']],
    [['Nf5', 'move']],
  ]);
  assert.ok(shown.flat().every((c) => c.ok));
  // the false "only move" claim is on the withheld sentence, never on a shown one
  assert.deepEqual(withheld.map((cs) => cs.map((c) => [c.token, c.ok])), [[['Qe3: the only move', false]]]);
  // every server check is placed exactly once
  assert.equal(shown.flat().length + withheld.flat().length, line.verification.checks.length);
});

test("the server's unchecked best-move claim is listed once under Not checked, and checked claims are not", () => {
  const sentences = splitSentences(line.text);
  const { shown } = assignChecks(sentences, line.verification);
  const items = sentences.map((s, i) => notChecked(s, shown[i], serverUnchecked(line.verification, s)));
  const all = items.flat();
  const reply = all.filter((it) => /best reply/i.test(it.text));
  assert.equal(reply.length, 1, 'listed once, merged with the clause detection');
  assert.ok(reply[0].kinds.includes('best move'));
  assert.ok(reply[0].whys.includes('no engine verdict for that position'));
  // the server's claim and the client's clause around it are one item: the claim's words in the sentence
  assert.deepEqual(items[2].map((it) => it.text), ['My best reply is Nf5', 'the knight escapes']);
  // nothing the engine checked shows up as not checked
  assert.ok(!all.some((it) => /the best move|you are better/i.test(it.text)), JSON.stringify(all));
});
