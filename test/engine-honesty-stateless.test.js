// The deployed engine (Vercel: Stockfish 19's lite network, one thread, short searches) must not name a threat the
// full engine does not see, or miss a hanging piece the full engine sees. playtest/landing-check.mjs (lite mode) found
// "He threatens d4" after 3.Bc4 (full engine: no direct threat) and 4...Nxe4 passing the safety check in 2 of 5 runs.
// playtest/engine-agreement.mjs measures this over a fixed position set; these tests pin the rules and the two cases.
process.env.OUTPLAYED_STATELESS = '1';
// issue #90: searches spend a node budget (the lite engine's speed on an idle machine) instead of wall-clock time, so a
// busy machine searches as deep as an idle one and every run gives the same verdict
process.env.OUTPLAYED_ENGINE_NODES_PER_MS ||= '600';
const { test, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { Chess } = await import('chess.js');
const fs = await import('node:fs');
const { engines, scoreCp } = await import('../server/engine.js');
const B = await import('../server/chess/board.js');
const { THREAT_CP, threatCutoff, describeThreat, probeThreat, safetyCheck, SEARCH } = await import('../server/coach.js');

after(() => { for (const e of Object.values(engines)) e.proc?.kill?.(); setTimeout(() => process.exit(0), 50).unref(); });

const pos = (moves) => { const c = new Chess(); for (const m of moves) c.move(m); return c.fen(); };
const LINE = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5', 'Na5'];
const result = (fen, lines) => ({ fen, lines: lines.map(([pv, cp, mate = null], i) => ({ multipv: i + 1, depth: 18, pv, score: { cp: mate == null ? cp : null, mate } })), depth: 18 });
// Replace the helper's search with scripted results, one per call, and record the calls.
function scripted(results) {
  const calls = [];
  const orig = engines.helper.analyze;
  engines.helper.analyze = (fen, opts) => { calls.push({ fen, opts }); const r = results.shift(); const p = Promise.resolve(typeof r === 'function' ? r(fen) : r); p.stop = () => {}; return p; };
  return { calls, restore: () => { engines.helper.analyze = orig; } };
}

test('the threat cutoff has a margin above THREAT_CP that grows once one side is several pawns up', () => {
  assert.equal(threatCutoff(0), THREAT_CP + 45);
  assert.equal(threatCutoff(-250), THREAT_CP + 45);
  assert.equal(threatCutoff(900), THREAT_CP + 45 + 150);
  assert.equal(threatCutoff(-900), threatCutoff(900));
  const nf = B.nullMoveFen(pos(LINE.slice(0, 5)));
  assert.equal(describeThreat(nf, { pv: ['d2d4'], score: { cp: 110 } }, 110).real, true, 'the definition: 100 cp');
  assert.equal(describeThreat(nf, { pv: ['d2d4'], score: { cp: 110 } }, 110, threatCutoff(20)).real, false, 'a measured 110 cp is inside the margin');
  assert.equal(describeThreat(nf, { pv: ['d2d4'], score: { cp: null, mate: 3 } }, 0, threatCutoff(20)).real, true, 'a mate is always named');
});

test('probeThreat: no threat below the cutoff, without waiting for the Read\'s top-3 search', async () => {
  const fen = pos(LINE.slice(0, 5));
  const nf = B.nullMoveFen(fen);
  const s = scripted([result(nf, [[['d2d4', 'e5d4'], 110]])]);
  let asked = false;
  try {
    const t = await probeThreat({ fen, baseCp: 20, top: () => { asked = true; return null; } });
    assert.equal(t.real, false);
    assert.match(t.sentence, /^No direct threat/);
    assert.equal(t.gain, 90);
    assert.equal(asked, false, 'the top-3 search is not awaited');
    assert.deepEqual(s.calls[0].opts, { multipv: 1, ...SEARCH.threat });
    assert.ok(SEARCH.threat.minDepth >= 16 && SEARCH.threat.maxTime <= 700, 'a depth floor, capped to keep the Read under a second');
  } finally { s.restore(); }
});

test('probeThreat: a threat must also hold against the Read\'s own search of the position', async () => {
  const fen = pos(LINE.slice(0, 5));
  const nf = B.nullMoveFen(fen);
  // gain 180 against his decision search (+20); the Read's search says White is already +80 (Black's view -80): 120
  for (const [topCp, real, gain] of [[-80, false, 120], [-10, true, 180]]) {
    const s = scripted([result(nf, [[['d2d4', 'e5d4'], 200]])]);
    try {
      const t = await probeThreat({ fen, baseCp: 20, top: () => Promise.resolve(result(fen, [[['g8f6'], topCp]])) });
      assert.equal(t.real, real, `top ${topCp}`);
      assert.equal(t.gain, gain);
    } finally { s.restore(); }
  }
  // a top-3 search of another position is not a baseline
  const s = scripted([result(nf, [[['d2d4', 'e5d4'], 200]])]);
  try {
    const t = await probeThreat({ fen, baseCp: 20, top: () => result(pos(LINE.slice(0, 4)), [[['g8f6'], -500]]) });
    assert.equal(t.real, true);
    assert.equal(t.gain, 180);
  } finally { s.restore(); }
});

test('safety check: a quiet verdict near the line is searched again, longer', async () => {
  const fen = pos(LINE.slice(0, 7));
  const after = pos([...LINE.slice(0, 7), 'Nxe4']);
  // first search: +1.30 for White (drop 120: quiet, but near); the confirmation: Bxf7+ +2.50; the position before: +0.10
  const s = scripted([result(after, [[['c4f7', 'e8e7'], 130]]), result(after, [[['c4f7', 'e8e7', 'g5e4'], 250]]), result(fen, [[['d7d5'], -10]])]);
  try {
    const r = await safetyCheck({ fen, from: 'f6', to: 'e4', baseCp: 10, threat: null });
    assert.equal(r.warn, true);
    assert.equal(r.reply.san, 'Bxf7+');
    assert.equal(r.recheck, 'near');
    assert.deepEqual(s.calls.map((c) => [c.fen, c.opts]), [[after, { multipv: 1, ...SEARCH.safety }], [after, { multipv: 1, ...SEARCH.confirm }], [fen, { multipv: 1, ...SEARCH.base }]]);
    assert.ok(SEARCH.confirm.minDepth > SEARCH.safety.minDepth, 'the confirmation searches deeper');
  } finally { s.restore(); }
});

test('safety check: the confirmation measures the position before the move again, and the larger drop counts', async () => {
  const fen = pos(LINE.slice(0, 7));
  const after = pos([...LINE.slice(0, 7), 'Nxe4']);
  // his decision said +0.60 for White before the move (a short multipv search); after the move +1.90 is a drop of only
  // 130, but against the position before measured again (+0.10) it is 180
  for (const [before, warn] of [[-10, true], [-60, false]]) {
    const s = scripted([result(after, [[['c4f7'], 130]]), result(after, [[['c4f7', 'e8e7'], 190]]), result(fen, [[['d7d5'], before]])]);
    try {
      const r = await safetyCheck({ fen, from: 'f6', to: 'e4', baseCp: 60, threat: null });
      assert.equal(r.warn, warn, `position before ${-before}`);
    } finally { s.restore(); }
  }
});

test('safety check: a clearly sound move is searched once', async () => {
  const fen = pos(LINE.slice(0, 7));
  const after = pos([...LINE.slice(0, 7), 'd5']);
  const s = scripted([result(after, [[['e4d5', 'c6a5'], 15]])]);
  try {
    const r = await safetyCheck({ fen, from: 'd7', to: 'd5', baseCp: 10, threat: null });
    assert.equal(r.warn, false);
    assert.equal(s.calls.length, 1);
  } finally { s.restore(); }
});

test('safety check: a move that leaves a piece en prise is searched again even when the first search is calm', async () => {
  // 1.e4 e5 2.Nf3: ...Qg5 puts the queen where the knight takes it
  const fen = pos(['e4', 'e5', 'Nf3']);
  const after = pos(['e4', 'e5', 'Nf3', 'Qg5']);
  const s = scripted([result(after, [[['d2d4'], 0]]), result(after, [[['f3g5'], 900]]), result(fen, [[['b8c6'], -30]])]);
  try {
    const r = await safetyCheck({ fen, from: 'd8', to: 'g5', baseCp: -30 });
    assert.equal(r.warn, true);
    assert.equal(s.calls.length, 3);
  } finally { s.restore(); }
});

// A slow engine (issue #85: a busy serverless CPU). Each search reaches the depth its time cap allows at `msPerPly`
// milliseconds a ply, and its verdict is `score(fen, depth)`.
function slowEngine(msPerPly, score) {
  return (fen) => (opts) => {
    const depth = Math.floor((opts.maxTime ?? opts.movetime) / msPerPly);
    const [pv, cp] = score(fen, depth);
    return { fen, lines: [{ multipv: 1, depth, pv, score: { cp, mate: null } }], depth };
  };
}
function scriptedSlow(engine) {
  const calls = [];
  const orig = engines.helper.analyze;
  engines.helper.analyze = (fen, opts) => { calls.push({ fen, opts }); const p = Promise.resolve(engine(fen)(opts)); p.stop = () => {}; return p; };
  return { calls, restore: () => { engines.helper.analyze = orig; } };
}

test('safety check (#85): a near verdict from a confirmation that ran out of time is searched again, then warned', async () => {
  const fen = pos(LINE.slice(0, 7));
  const after = pos([...LINE.slice(0, 7), 'Nxe4']);
  // So slow that no search reaches its depth floor, even with twice the time; every search says +1.30 after 4...Nxe4
  // (a drop of 120 from +0.10: quiet, but near the line). Before the fix this came back {warn:false, recheck:"near"}.
  const s = scriptedSlow(slowEngine(200, (f) => (f === after ? [['c4f7', 'e8e7'], 130] : [['d7d5'], -10])));
  try {
    const r = await safetyCheck({ fen, from: 'f6', to: 'e4', baseCp: 10, threat: null });
    assert.equal(r.warn, true, JSON.stringify(r));
    assert.equal(r.recheck, 'near');
    assert.equal(r.outOfTime, true);
    assert.equal(r.reply.san, 'Bxf7+');
    assert.match(r.sentence, /pawn on f7 hanging/);
    const twice = (o) => ({ multipv: 1, ...o, movetime: o.movetime * 2, maxTime: o.maxTime * 2 });
    assert.deepEqual(s.calls.map((c) => [c.fen, c.opts]), [[after, { multipv: 1, ...SEARCH.safety }],
      [after, { multipv: 1, ...SEARCH.confirm }], [fen, { multipv: 1, ...SEARCH.base }], [after, twice(SEARCH.confirm)], [fen, twice(SEARCH.base)]]);
  } finally { s.restore(); }
});

test('safety check (#85): when the longer look reaches its depth, its verdict stands', async () => {
  const fen = pos(LINE.slice(0, 7));
  const after = pos([...LINE.slice(0, 7), 'Nxe4']);
  // 70 ms a ply: the confirmation (1000 ms cap) stops at depth 14, short of its floor of 18; with twice the time it
  // reaches it. Deep, the move is either really bad (+2.50: warned, not as a timeout) or really fine (+0.30: quiet).
  for (const [deepCp, warn] of [[250, true], [30, false]]) {
    const s = scriptedSlow(slowEngine(70, (f, d) => (f === after ? [['c4f7', 'e8e7'], d >= SEARCH.confirm.minDepth ? deepCp : 130] : [['d7d5'], -10])));
    try {
      const r = await safetyCheck({ fen, from: 'f6', to: 'e4', baseCp: 10, threat: null });
      assert.equal(r.warn, warn, `deep ${deepCp}: ${JSON.stringify(r)}`);
      assert.equal(r.outOfTime, undefined);
      assert.equal(s.calls.length, 5, 'the short confirmation was searched again');
    } finally { s.restore(); }
  }
});

test('safety check (#85): a clearly sound move is not warned because a search ran out of time', async () => {
  const fen = pos(LINE.slice(0, 7));
  const after = pos([...LINE.slice(0, 7), 'd5']);
  const s = scriptedSlow(slowEngine(200, (f) => (f === after ? [['e4d5', 'c6a5'], 15] : [['d7d5'], -10])));
  try {
    const r = await safetyCheck({ fen, from: 'd7', to: 'd5', baseCp: 10, threat: null });
    assert.equal(r.warn, false);
    assert.equal(s.calls.length, 1);
  } finally { s.restore(); }
});

// The two cases from the landing page, on the real lite engine, several runs each.
test('lite engine: after 3.Bc4 the Read says "No direct threat" in every run', { timeout: 60_000 }, async () => {
  const before = pos(LINE.slice(0, 4)), fen = pos(LINE.slice(0, 5));
  // his decision search, as game.js aiTurn runs it in stateless mode
  const dec = await engines.main.analyze(before, { multipv: 5, movetime: 1400 });
  const l = dec.lines.find((x) => x.pv[0] === 'f1c4') || (await engines.main.analyze(before, { multipv: 1, movetime: 1400, searchmoves: ['f1c4'] })).lines[0];
  for (let i = 0; i < 4; i++) {
    let topP = null;
    const p = probeThreat({ fen, baseCp: scoreCp(l.score), top: () => topP });
    topP = engines.helper.analyze(fen, { multipv: 3, movetime: 250 });
    const t = await p;
    assert.equal(t.real, false, `run ${i + 1}: ${t.sentence} (gain ${t.gain})`);
    await topP;
  }
});

test('lite engine: the safety check warns on 4...Nxe4 (Bxf7+) in every run', { timeout: 60_000 }, async () => {
  const fen = pos(LINE.slice(0, 7));
  for (let i = 0; i < 4; i++) {
    const top = await engines.helper.analyze(fen, { multipv: 3, movetime: 250 });
    const r = await safetyCheck({ fen, from: 'f6', to: 'e4', baseCp: -scoreCp(top.lines[0].score), threat: { real: true, uci: 'g5f7' } });
    assert.equal(r.warn, true, `run ${i + 1}`);
    assert.equal(r.reply.san, 'Bxf7+');
  }
});

test('the agreement set\'s reference agrees with the landing page', () => {
  const f = JSON.parse(fs.readFileSync(new URL('./fixtures/engine-agreement.json', import.meta.url), 'utf8'));
  const t = Object.fromEntries(f.threats.map((x) => [x.id, x.ref]));
  assert.equal(t['landing-Bc4'].real, false);
  assert.equal(t['landing-Ng5'].uci, 'g5f7');
  assert.equal(t['landing-exd5'].uci, 'd5c6');
  const s = Object.fromEntries(f.safety.map((x) => [x.id, x.ref]));
  assert.equal(s['landing-4...Nxe4'].warn, true);
  assert.equal(s['landing-4...d5'].warn, false);
});

test('the landing page no longer hedges the Read', () => {
  const html = fs.readFileSync(new URL('../public/landing/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /can come out differently|word the Read differently/);
});
