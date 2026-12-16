// #44: games saved before #41 kept the verification they were saved with, so reloading them still showed
// "✓ checked Rxd1 via earlier games" (game 2's intro) and "✓ checked cxd5" (game 3's, an active game) for moves that
// were never played. Loading a game now re-runs the current verifier on its saved lines; a sentence that fails is
// withheld and counted. Fixture: Arbiter's saved c64b42f games (burrfish), slimmed to moves and intro lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-reverify-'));
fs.mkdirSync(path.join(dir, 'games'));
const { games } = JSON.parse(fs.readFileSync(new URL('./fixtures/c64b42f-games.json', import.meta.url), 'utf8'));
for (const g of games) fs.writeFileSync(path.join(dir, 'games', `${g.id}.json`), JSON.stringify(g));
process.env.OUTPLAYED_DATA_DIR = dir;
delete process.env.OUTPLAYED_STATELESS; delete process.env.VERCEL;
const { getGame } = await import('../server/game.js');
const { loadGame } = await import('../server/store.js');
const { VERIFIER_STAMP, reverifyRecord } = await import('../server/saved-lines.js');
const { tally } = await import('../public/js/receipt-checks.js');

const intro = (rec) => rec.transcript.find((e) => e.kind === 'intro');
const passing = (e, token) => (e.verification.checks || []).some((c) => c.token === token && c.ok);

for (const [id, token, words] of [
  ['g_20261216075551_f050c7ae', 'Rxd1', 'handed me your queen for free with Rxd1'],
  ['g_20261216080032_70bcfab1', 'cxd5', 'my pawn could take it with cxd5'],
]) {
  test(`${id}: on load, the intro's "${token}" (never played there) is withheld, not shown as checked`, () => {
    const before = intro(games.find((g) => g.id === id));
    assert.ok(before.text.includes(words) && passing(before, token), 'the saved record shows it as checked');
    const g = getGame(id);
    const e = intro(g.rec);
    assert.ok(!e.text.includes(words), 'the sentence is no longer shown');
    assert.ok(!passing(e, token), `no passing ${token} check is left`);
    const w = e.verification.removed.find((r) => r.sentence.includes(words));
    assert.ok(w && w.bad.includes(token), 'it is listed as withheld, failing on the move');
    // counted like any other withheld sentence
    const R = new Map([[e.id, { verification: e.verification }]]);
    assert.ok(tally(R).withheldSentences >= 1);
    // the record on disk is updated and stamped
    const saved = loadGame(id);
    assert.equal(saved.verifiedWith, VERIFIER_STAMP);
    assert.deepEqual(intro(saved).verification, e.verification);
    assert.equal(intro(saved).text, e.text);
  });
}

test('lines that still hold are kept as they were, and a stamped record is not checked again', () => {
  const id = 'g_20261216080907_88da6ee3';
  const before = intro(games.find((g) => g.id === id));
  const e = intro(getGame(id).rec);
  // #25 (6c04da2 fix): "in game 2 it was 8.Nd5, and both times a pawn just walked up and ate it" is now checked
  // against game 2's own moves, and it is false there (8...a5, and the knight left with 9.Nf4); the rest still holds
  const wrong = 'In game 3 you parked one on d4 with 8.Nd4, and in game 2 it was 8.Nd5, and both times a pawn just walked up and ate it.';
  assert.ok(before.text.includes(wrong));
  assert.equal(e.text, before.text.replace(` ${wrong}`, ''));
  assert.ok(e.verification.removed.some((r) => r.sentence === wrong && r.bad.includes('pawn just walked up and ate it')));
  const saved = loadGame(id);
  assert.equal(reverifyRecord(saved, {}), 0, 'already checked by this verifier');
});

test('a new game is stamped with the verifier that checks its lines live', async () => {
  const { Game } = await import('../server/game.js');
  const g = Game.create({ humanColor: 'w' });
  assert.equal(g.rec.verifiedWith, VERIFIER_STAMP);
  g.shutdown();
});
