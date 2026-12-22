import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';

const dir = mkdtempSync(join(tmpdir(), 'consequences-'));
process.env.OUTPLAYED_DATA_DIR = dir;
delete process.env.OUTPLAYED_STATELESS;
const { buildHistory, verifyText, scrubText } = await import('../server/verify.js');
const { consequenceChecks } = await import('../server/verify-consequences.js');
const { reverifyRecord } = await import('../server/saved-lines.js');
const { Game, deps } = await import('../server/game.js');
const { DATA_DIR, loadGame } = await import('../server/store.js');
assert.equal(DATA_DIR, dir);
const real = { ...deps };
after(() => {
  Object.assign(deps, real);
  rmSync(dir, { recursive: true, force: true });
});

function play(score, fen) {
  const board = new Chess(fen);
  return score.split(' ').map((san, i) => {
    const n = board.moveNumber();
    const m = board.move(san);
    return { ply: i + 1, san: m.san, color: m.color, uci: m.lan, fenBefore: m.before, fenAfter: m.after,
      label: n + (m.color === 'w' ? '.' : '...') + m.san };
  });
}
const game = play('d4 e6 c4 d5 Nc3 Nf6 Nf3 c5 Bg5 cxd4 e3 dxc3 Qb3 Be7 h4 Qa5 O-O-O Nbd7 Kc2 Nc5 Bxf6 Nxb3 Bxe7 Nd4+ Rxd4 Kxe7 Ng1 cxb2 Kxb2 Rd8 cxd5 e5 Bd3 exd4 Ne2 Qd2+ Bc2 Qxe2 a4 Bf5 e4 Bxe4 Rc1 Rac8 d6+ Kxd6 f4 Rxc2+ Ka1 Rxc1#');
function ctx(moves, voss = 'b') {
  const m = moves.at(-1);
  return { history: buildHistory({ moves }), fens: [m.fenBefore, m.fenAfter], voss };
}
const at = ply => ctx(game.slice(0, ply));
function check(context, text, ok) {
  const v = verifyText(text, context);
  const c = v.checked.find(c => c.kind === 'consequence');
  assert.equal(c?.ok, ok, JSON.stringify({ text, checks: v.checked }));
  assert.equal(v.ok, ok, JSON.stringify({ text, checks: v.checked }));
  return c;
}

test('named threats need a before position and a change in availability or effect', () => {
  check(at(17), 'That neutralizes my threat of cxb2+.', false);
  check(at(17), 'It kills my cxb2+ check.', false);
  check(at(39), 'That warded off Rxd5.', false);
  check(at(39), 'It does stop Rxd5 for now.', false);
  check(at(39), 'That stopped Qxh8.', false);
  assert.match(check(at(23), 'It dealt with my threat of Bxf6.', true).via, /no longer legal/);
  assert.match(check(at(29), 'That parried my Qxa2.', true).via, /loses material/);
  check(at(29), 'Qxa2 is no longer legal.', false);
  check(at(35), 'You defused Qc3+.', true);
  assert.equal(verifyText('That did not stop Rxd5.', at(39)).ok, true);
  assert.equal(verifyText('Next stop c2.', at(39)).ok, true);
});

test('changing the board changes a push, an escape and an offered exchange', () => {
  const advance = '7k/8/8/8/8/3p4/8/3R3K w - - 0 1';
  const exits = '7k/8/8/8/8/1P6/2P5/N6K b - - 0 1';
  for (const ok of [true, false]) {
    check(ctx(play(ok ? 'Rd2' : 'Re1', advance)), 'My d2 push dies here.', ok);
    check(ctx(play('Kg8', ok ? exits : exits.replace('1P6', '8'))), 'Your knight on a1 ran out of safe exits.', ok);
    const trade = ok ? ctx(play('Bf5', game[39].fenBefore.replace('1KB1qPP1', '1KB2PP1').replace('pp2kppp/8', 'pp2kp1p/6p1'))) : at(40);
    check(trade, 'Bf5 offers a swap with your bishop on c2.', ok);
    check(trade, 'Trade it, and I simplify.', ok);
  }
  const undefended = ctx(play('Bf5', game[39].fenBefore.replace('1KB1qPP1', '1KB2PP1')));
  check(undefended, 'Swap it.', false);
  const lines = scrubText('Bf5 offers to trade with your bishop on c2. Swap it, and I simplify. Good fight.', at(40));
  assert.equal(lines.text, 'Good fight.');
  assert.equal(lines.removed.length, 2);
});

test('attacks require the named ray and guards include the king', () => {
  const blocked = game[29].fenBefore;
  const ray = 'Rook to the d-file, targeting your rook on d4.';
  check(at(30), ray, false);
  check(ctx(play('Rd8', blocked.replace('q2p4', 'q7'))), ray, true);
  for (const ok of [true, false]) {
    const corner = 'r7/k7/8/8/8/8/1B6/7K b - - 0 1';
    check(ctx(play('Rh8', ok ? corner : corner.replace('/8/8/1B6', '/8/2p5/1B6')), 'w'),
      'Rh8 reaches a corner my b2 bishop already watches.', ok);
    const guards = '7k/8/8/4p3/5N2/8/6P1/7K b - - 0 1';
    check(ctx(play('exf4', ok ? guards.replace('7K', 'K7') : guards)), 'Last defender of g2 gone.', ok);
  }
  check(at(18), 'f6 doubly covered.', false);
  check(at(18), 'f6 triply covered.', true);
});

test('forced counts every legal response at the cited move, independent of engine preference', () => {
  assert.match(check(at(50), '25.Ka1 was forced after 24...Rxc2+.', false).why, /5 legal replies/);
  for (const ok of [true, false]) {
    const moves = play('Kxa2', '7k/8/8/8/8/' + (ok ? '1r6' : '2r5') + '/r7/K7 w - - 0 1');
    check(ctx(moves), 'You were forced to play Kxa2.', ok);
    check(ctx(moves), 'Kxa2 was your only legal response.', ok);
  }
});

const list = '9.O-O-O stopped cxb2+, 12.Bxe7 stopped Bxf6, 15.Kxb2 stopped Qxa2, 18.Ne2 stopped Qc3+ and 20.a4 stopped Rxd5.';
test('each item gets its own ply, including a check that now loses a queen', () => {
  const checks = consequenceChecks(list, { ...at(50), written: true });
  assert.deepEqual(checks.map(c => [c.ply, c.ok]), [[17, false], [23, true], [29, true], [35, true], [39, false]]);
});

test('written fields are cleaned before save and emit, including old records on reload', async () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  const r = g.rec;
  Object.assign(r, { moves: game, status: 'over', result: '0-1', termination: 'checkmate',
    aiThreats: [{ ply: 16, san: 'cxb2+' }, { ply: 22, san: 'Bxf6' }, { ply: 28, san: 'Qxa2' }] });
  const forced = '25.Ka1 was forced after 24...Rxc2+.';
  const good = '12.Bxe7 stopped Bxf6.';
  deps.llmJson = async () => ({ data: {
    headline: forced, spoken: '20.a4 stopped Rxd5. Nice try.',
    summary: 'You defended my threats correctly at plies 17 and 23. Good fight. You parried my threats at plies 23 and 29.',
    key_moments: [{ ply: 17, comment: 'Good move. It dealt with my threat of cxb2+.' }, { ply: 29, comment: 'It parried my threat of Qxa2.' }],
    strengths: [{ text: list + ' ' + good, plies: [17, 23, 29, 35, 39] }],
    improvements: [{ focus: forced, why: 'It stopped Rxd5.', habit_or_drill: good, plies: [39] }],
  }, meta: {} });
  let emitted;
  await g.review(e => { if (e.type === 'review') emitted = structuredClone(e.review); });
  assert.equal(emitted.headline, '');
  assert.equal(emitted.spoken, 'Nice try.');
  assert.equal(emitted.summary, 'Good fight. You parried my threats at plies 23 and 29.');
  assert.deepEqual(emitted.keyMoments.map(m => m.comment), ['Good move.', 'It parried my threat of Qxa2.']);
  assert.equal(emitted.strengths[0].text, good);
  assert.equal(emitted.strengths[0].refs.length, 5);
  const imp = emitted.improvements[0];
  assert.deepEqual([imp.focus, imp.why, imp.habit], ['', '', good]);
  const saved = loadGame(r.id);
  assert.deepEqual(saved.review, emitted);
  saved.review.keyMoments[0].comment += ' It stopped cxb2+.';
  saved.review.headline = forced;
  saved.review.strengths[0].text = list + ' ' + good;
  saved.verifiedWith = 'old';
  reverifyRecord(saved);
  assert.deepEqual(saved.review, emitted);
  assert.equal(reverifyRecord(saved), 0);
  g.shutdown?.();
});

test('continuous attacks, new defences and safe retreats depend on the path', () => {
  for (const ok of [true, false]) {
    const fen = 'b6k/8/8/8/8/8/6P1/7K b - - 0 1';
    const ray = ok ? play('Kg8 Kh2', fen) : play('e3 Kh2', fen.replace('/8/8/6P1', '/4p3/8/6P1'));
    check(ctx(ray), 'My a8 bishop has been watching g2 the whole time.', ok);
    const queen = '7k/8/8/4p3/8/8/8/7K b - - 0 1';
    const q = play('Qc7', queen.replace('/8/8/', ok ? '/1q6/8/' : '/4q3/8/'));
    check(ctx(q), 'The queen finally covers e5.', ok);
  }
  const escape = ctx(play('Bc6', '4r2k/8/8/1B6/8/8/8/7K w - - 0 1'), 'w');
  check(escape, 'Capture it or lose your rook.', false);
});

test('a whole piece for a pawn requires a pawn deficit on the resulting board', () => {
  const capture = ctx(play('e4 c5 Nf3 Nc6 d4 g6 c3 Bg7 Be2 d6 d5 Nf6 dxc6'), 'w');
  check(capture, "6.d5 chased your knight, and now I'm a full piece up.", true);
  check(at(12), "I'm a whole piece up for a pawn.", false);
  const win = ctx(play('Nxd4', '7k/8/2n5/8/3B4/8/P7/7K b - - 0 1'));
  check(win, "I'm a whole piece up for a pawn.", true);
  check(win, "I'm a full piece ahead.", false);
});

test('a saved losing grade cannot establish a fresh turning point', () => {
  const context = at(39);
  const h = context.history.at(-1);
  h.playedCpHuman = -600;
  for (const ok of [true, false]) {
    h.bestCpHuman = ok ? 0 : -520;
    check(context, '20.a4 cost you the game.', ok);
  }
});

test('a legal reply may lose its mate or allow a new checking fork', () => {
  const attack = '2q1rbk1/1b3p1p/p2ppp2/1p6/4P3/1n4NP/PP3PPN/3QR1K1 w - - 0 21';
  check(ctx(play('Ng4', attack)), 'That parried my Nc5 idea.', true);
  check(ctx(play('Ng4', attack.replace('2q1rbk1', '2q2bk1'))), 'That parried my Nc5 idea.', false);
  const mate = '5rk1/2q2p1p/p5p1/2p5/B5N1/8/PQ3PPP/3R1R1K b - - 2 26';
  const defended = ctx(play('Qf4', mate), 'w');
  check(defended, 'That stopped Nh6#.', true);
  check(defended, 'That stopped my Nh6+ check.', false);
});

test('a pawn keeps its origin through captures and stops at promotion', () => {
  const ep = ctx(play('e4 a6 e5 d5 exd6'), 'w');
  check(ep, 'My e-pawn passed through d6.', true);
  check(ep, 'My d-pawn passed through d6.', false);
  check(ep, 'Your d-pawn passed through d5.', true);
  check(ep, 'Your d-pawn passed through d4.', false);
  const promotion = ctx(play('a4 Kh7 a5 Kh8 a6 Kh7 a7 Kh8 a8=Q Kh7 Qb7', '7k/8/8/8/8/8/P7/7K w - - 0 1'), 'w');
  check(promotion, 'My a-pawn made it to a8.', true);
  check(promotion, 'My a-pawn made it to b7.', false);
  const race = ctx(play('e6 Kg1 exf5 Kh1 f4 Kg1 f3 Kh1 f2', '7k/4pp2/8/5P2/8/8/8/7K b - - 0 1'));
  check(race, 'The e-pawn marched through f2.', true);
  check(race, 'The e-pawn and f-pawn both marched through f2.', false);
  check(race, 'Before 3...f4 the e-pawn marched through f2.', false);
});

test('cumulative material requires an existing net advantage retained after capture', () => {
  for (const ok of [true, false]) {
    const fen = '1q5k/8/2n5/8/3Q4/8/8/7K b - - 0 1';
    const win = ctx(play('Nxd4', ok ? fen : fen.replace('7K', 'B6K')));
    check(win, 'A queen on top of the minor piece I already had.', ok);
  }
  check(at(22), "That's a queen in the bag on top of the piece I already had.", false);
});

test('a forced material loss needs evidence against every legal defence', () => {
  const loss = 'That knight on b3 was going to die anyway.';
  const failure = check(at(24), loss, false);
  assert.match(failure.why, /Qxa2/);
  const saved = play('Qxa2 Kxc3 Kxe7 cxd5 Nc5', game[23].fenBefore);
  assert.equal(saved.at(-1).uci, 'b3c5');
  assert.equal(game[24].san, 'Rxd4');
  const trapped = '7k/8/8/8/8/1P6/1bP5/N6K w - - 0 1';
  const claim = 'That knight on a1 could not be saved.';
  check(ctx(play('b4', trapped)), claim, true);
  check(ctx(play('b4', trapped.replace('N6K', 'N4R1K'))), claim, false);
});

test('recorded worries must contain the named maneuver, and future review topics cannot be promised', () => {
  const moves = play('Kh2', '7k/8/8/8/8/8/8/5R1K w - - 0 1');
  for (const move of ['Re1', 'Rf3']) {
    const decisions = [{ ply: 0, intent: { predictions: { worry: [{ move }] } } }];
    const context = { ...ctx(moves), history: buildHistory({ moves, decisions }) };
    check(context, 'Not the rook lift I braced for.', move === 'Rf3');
  }
  check(at(50), 'Our review will focus on b3.', false);
  assert.ok(verifyText('We can talk more in the review.', at(50)).ok);
});

test('vacating a capture square stops the capture even when a quiet move remains', () => {
  for (const [last, stopped] of [['b5', true], ['h5', false]]) {
    check(ctx(play('e4 d5 Bb5+ c6 Bc4 e6 Ba6 ' + last), 'w'), 'That stopped Bxb7.', stopped);
  }
});
