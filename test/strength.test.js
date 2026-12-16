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

// Arbiter's run on 21b9bb5, club level. Each candidate as the engine gave it (cp from Voss's side, its line); the
// material each line nets is measured the way buildCandidates does it.
import { describeLine } from '../server/chess/motifs.js';
const fromRecord = (fen, rows) => rows.map(([san, cp, line]) => {
  const sans = line.split(' ');
  return { san, cp, mate: null, materialSwing: describeLine(fen, sans, 8).materialSwing };
});
// g08, after 21.Qxg6: the queen on g6 hangs to Nxg6 (and fxg6). 21...Rd8 was played and left it there.
const G08 = fromRecord('r1b1r1k1/pp2bpp1/4p1Q1/2P1n1p1/1PB3P1/P1P1P3/1B1N4/R3R1K1 b - - 0 21', [
  ['Nxg6', -33, 'Nxg6 Bb5 Rd8 Red1 Bd7 Bxd7 Rxd7 Nc4'],
  ['fxg6', -184, 'fxg6 Be2 Bf6 c4 b6 Bd4 bxc5 Bxc5'],
  ['Rd8', -611, 'Rd8 Qe4 Rxd2 Re2 Nxc4 Qxc4 b5 cxb6'],
  ['Bd7', -611, 'Bd7 Qe4 Nxc4 Nxc4 Bc6 Qc2 Rf8 e4'],
  ['Bxc5', -628, 'Bxc5 Qe4 Bd6 Be2 f5 Qc2 Kf7 gxf5'],
]);
// g12, after 18.O-O: 18...Qxe5 gave the queen for a knight and a bishop (19.Bxe5 Rxe5), in a position already lost.
const G12 = fromRecord('1r2r1k1/p1p2ppp/2pq1n2/3pNb2/7P/8/PPP1BPPB/RN1Q1RK1 b - - 12 18', [
  ['Rxe5', -632, 'Rxe5 Nd2 Rxe2 Qxe2 Qc5 Rfe1 Bg6 c4'],
  ['Qxe5', -732, 'Qxe5 Bxe5 Rxe5 f3 Nh5 Rf2 Ng3 Bf1'],
  ['Qe6', -754, 'Qe6 Nc3 Rb4 Re1 Rxh4 Nf3 Rh6 Bg3'],
  ['Rxb2', -773, 'Rxb2 Nd3 Bxd3 Bxd3 Qd8 Nd2 Rb4 Nf3'],
  ['Bxc2', -779, 'Bxc2 Qxc2 Rxe5 Bf3 Nd7 Nc3 Qf6 Qd2'],
]);

test('no human level plays a move that gives up a piece or more the best move keeps (g08 21...Rd8, g12 18...Qxe5)', () => {
  for (const [name, rows, bad] of [['g08', G08, ['Rd8', 'Bd7', 'Bxc5']], ['g12', G12, ['Qxe5']]]) {
    for (const level of ['club', 'master', 'gm']) {
      const r = rng(11);
      for (let i = 0; i < 300; i++) {
        const c = rows.map((x) => ({ ...x }));
        const drawn = applyStrength(c, level, r);
        assert.ok(!bad.includes(drawn.san), `${name} ${level}: drew ${drawn.san}`);
        for (const b of bad) assert.equal(c.find((x) => x.san === b).playable, false, `${name} ${level}: ${b} playable`);
      }
      // the last eligible move, the weakest one a level may draw
      const c = rows.map((x) => ({ ...x }));
      applyStrength(c, level, () => 0.9999);
      for (const b of bad) assert.match(c.find((x) => x.san === b).why, /gives up material/);
    }
  }
  // Moves that keep the material are still there for club to play worse: g12's 18...Qe6 is a pawn worse, not a queen.
  const r = rng(5);
  let other = 0;
  for (let i = 0; i < 300; i++) { const c = G12.map((x) => ({ ...x })); if (applyStrength(c, 'club', r).san !== 'Rxe5') other++; }
  assert.ok(other > 30, `${other}`);
});

test('a sacrifice the engine rates close to its best move stays playable', () => {
  const c = [{ san: 'a', cp: 40, mate: null, materialSwing: 0 }, { san: 'sac', cp: 10, mate: null, materialSwing: -3 }];
  applyStrength(c, 'gm', () => 0.9999);
  assert.equal(c[1].playable, true);
});
