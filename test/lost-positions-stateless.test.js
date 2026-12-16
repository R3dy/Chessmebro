// Positions already lost to a forced mate (Arbiter's live check of e64ff80, sample positions s43, s46, s47). The rules:
//  - the safety check stays quiet when Voss already mates whatever the player does (coach.js alreadyLost), even when
//    the short baseline search has not seen that mate yet;
//  - "He fears" is the player's strongest reply, which in a lost position is the longest defence.
// The positions run on the deployed engine (lite network, stateless); the full network's longest defences, from
// Stockfish 19 full network at depth 56+ (5 s, 4 threads), are noted per case.
process.env.OUTPLAYED_STATELESS = '1';
// issue #90: searches spend a node budget (the lite engine's speed on an idle machine) instead of wall-clock time, so a
// busy machine searches as deep as an idle one and every run gives the same verdict
process.env.OUTPLAYED_ENGINE_NODES_PER_MS ||= '600';
const { test, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { engines, scoreCp } = await import('../server/engine.js');
const { safetyCheck } = await import('../server/coach.js');
const { fearSearch, strongestReply, playerMated } = await import('../server/game.js');

after(() => { for (const e of Object.values(engines)) e.proc?.kill?.(); setTimeout(() => process.exit(0), 50).unref(); });

// White (the player) to move after Voss's move.
const S43 = '8/p2kbppp/4p3/3pP2P/P7/r3P3/1rn1NKP1/8 w - - 3 28'; // after 27...Ra3; full: g3, h6, a5, Kf3 all mated in 6
const S46 = '4kb1r/p3pppp/2p2n2/2P5/P2q3N/1b1P1PP1/q5KP/2B1R3 w k - 1 21'; // after 20...Qa2+; full: Kh3, Bd2 mated in 5, Kh1 in 4
const S47 = 'r1b3k1/ppp4p/4ppp1/2P5/2q1p2P/K3n3/P3P3/4R3 w - - 0 26'; // after 25...dxe4; full: Kb2, Rb1 mated in 4

const result = (fen, lines) => ({ fen, lines: lines.map(([pv, cp, mate = null], i) => ({ multipv: i + 1, depth: 18, pv, score: { cp: mate == null ? cp : null, mate } })), depth: 18 });
const shortTop = async (fen) => { engines.helper.send('ucinewgame'); return engines.helper.analyze(fen, { multipv: 3, movetime: 250 }); };

test('safety check, s43: a move that hangs a knight in a position already mated stays quiet (no "mating attack")', { timeout: 60_000 }, async () => {
  // Live warned "Careful: this lets him start a mating attack." on 28.Nc3: the short baseline was about +27 for Voss.
  for (let i = 0; i < 2; i++) {
    const top = await shortTop(S43);
    const r = await safetyCheck({ fen: S43, from: 'e2', to: 'c3', baseCp: -scoreCp(top.lines[0].score), threat: null });
    assert.equal(r.warn, false, JSON.stringify(r));
    assert.equal(r.alreadyLost, true);
  }
});

test('safety check, s46: quiet in a lost position even when the baseline it was given missed the mate', { timeout: 60_000 }, async () => {
  // Live warned on 21.Re2. A baseline of +3 pawns stands in for a short search that has not found the mate yet.
  const r = await safetyCheck({ fen: S46, from: 'e1', to: 'e2', baseCp: 300, threat: null });
  assert.equal(r.warn, false, JSON.stringify(r));
  assert.equal(r.alreadyLost, true);
});

test('He fears, s43 / s46 / s47: the longest defence, not a move mated sooner', { timeout: 60_000 }, async () => {
  const longest = { [S43]: ['g3', 'h6', 'a5', 'Kf3'], [S46]: ['Kh3', 'Bd2'], [S47]: ['Kb2', 'Rb1'] };
  for (const [fen, ok] of Object.entries(longest)) {
    const fear = strongestReply(fen, await fearSearch(fen, await shortTop(fen)));
    assert.ok(ok.includes(fear.move), `${fen}: feared ${fear.move}, longest defences ${ok.join(' ')}`);
  }
});

test('He fears: of several mates against the player, the longest is named, whatever order the search reported them in', () => {
  // s46 as a stopped search can report it: the mate in 4 ahead of the mate in 5
  const top = result(S46, [['g2h1'], ['g2h3'], ['c1d2']].map(([pv], i) => [[pv], null, [-4, -5, -5][i]]));
  assert.equal(playerMated(top), true);
  assert.equal(strongestReply(S46, top).move, 'Kh3');
  // not mated: the first line stands, even if a line left from the previous depth shows a higher score
  const quiet = result(S47, [[['a3b2'], -900], [['e1b1'], -850]]);
  assert.equal(playerMated(quiet), false);
  assert.equal(strongestReply(S47, quiet).move, 'Kb2');
});

test('He fears: a position that is not decided keeps the Read\'s own search (no second search)', async () => {
  const top = result(S47, [[['a3b2'], -120], [['e1b1'], -150]]);
  let calls = 0;
  const eng = { analyze: async () => { calls++; return null; } };
  assert.equal(await fearSearch(S47, top, eng), top);
  assert.equal(calls, 0);
});
