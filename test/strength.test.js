// Voss's playing-strength levels: which engine candidates he is allowed to play (no engine, no LLM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStrength, normalizeStrength } from '../server/strength.js';

const mk = (...cps) => cps.map((cp, i) => (typeof cp === 'object' ? { san: `m${i}`, ...cp } : { san: `m${i}`, cp, mate: null }));
// Deterministic pseudo-random sequence.
function rng(seed = 1) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

test('engine strength keeps the original rule: only near-best moves', () => {
  const c = mk(50, 40, -20, -150);
  applyStrength(c, 'engine');
  assert.deepEqual(c.map((x) => x.playable), [true, true, false, false]);
  assert.ok(c.every((x) => !x.unseen));
});

test('a forced mate is always played, at every strength', () => {
  for (const s of ['club', 'master', 'gm', 'engine']) {
    const c = mk({ cp: null, mate: 2 }, 300, 100);
    c[0].cp = 9980;
    applyStrength(c, s, () => 0.999);
    assert.deepEqual(c.map((x) => x.playable), [true, false, false], s);
  }
});

test('human levels never walk into a forced mate and never play far-off moves', () => {
  for (let i = 0; i < 200; i++) {
    const c = mk(30, 10, { cp: -9970, mate: -3 }, -400);
    applyStrength(c, 'club', rng(i + 1));
    assert.equal(c[2].playable, false);
    assert.equal(c[3].playable, false);
  }
});

test('better moves than the drawn one are marked unseen, and some move is always playable', () => {
  const c = mk(40, 0, -5);
  applyStrength(c, 'master', () => 0.9999); // draws the last eligible move
  assert.ok(c.some((x) => x.playable));
  assert.equal(c[0].unseen, true);
  assert.equal(c[0].why, 'missed at the board');
});

test('GM mostly plays the top move; weaker levels deviate more', () => {
  // A typical spread of engine candidates near equality.
  const spread = [25, 15, 0, -20, -45];
  const rate = (level) => {
    const r = rng(7); let top = 0; const N = 4000;
    for (let i = 0; i < N; i++) { const c = mk(...spread); const d = applyStrength(c, level, r); if (d === c[0]) top++; }
    return top / N;
  };
  const gm = rate('gm'), master = rate('master'), club = rate('club');
  assert.ok(gm > 0.4 && gm < 0.8, `gm ${gm}`);
  assert.ok(master < gm && club < master, `${club} ${master} ${gm}`);
});

test('unknown strength ids fall back to the GM default for new games', () => {
  assert.equal(normalizeStrength('nope'), 'gm');
  assert.equal(normalizeStrength('club'), 'club');
});
