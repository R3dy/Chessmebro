// Material claims in spoken lines are checked against the board (issue #19).
// The withheld sentences below are the real false claims from the 2026-12-15 baseline games;
// the kept ones are true claims from the same games, so the check does not over-withhold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyText, scrubText, materialClaims, relationClaims, bothSides } from '../server/verify.js';

// Voss played Black in all three baseline games.
const GM_PLY28 = 'rkb4r/pp2bppp/2n2n2/8/2P2P2/P1N1p3/1PN1P1BP/3RK2R w K - 5 15';
const GM_PLY29 = 'rkb4r/pp2bppp/2n2n2/8/2P2P2/P1N1pB2/1PN1P2P/3RK2R b K - 6 15';
const GM_FINAL = '2r5/4bP1p/2P3p1/k7/8/4p3/1P2Pn1P/2R3K1 w - - 1 31';
const CLUB_PLY38 = 'r1b3k1/ppp4p/4ppp1/2bp4/1P5P/4n3/P2NP1q1/R1K4R w - - 0 20';
const CLUB_PLY39 = 'r1b3k1/ppp4p/4ppp1/2Pp4/7P/4n3/P2NP1q1/R1K4R b - - 0 20';
const GM_PLY16 = 'rnbqkb1r/pp3ppp/5n2/4p3/2P5/4p1P1/PPN1PPBP/RN1QK2R w KQkq - 0 9';
const GM_PLY17 = 'rnbQkb1r/pp3ppp/5n2/4p3/2P5/4p1P1/PPN1PPBP/RN2K2R b KQkq - 0 9';
const ENGINE_PLY28 = '2bqkb1r/p3pppp/2p2n2/2P5/P6N/1rQp1PP1/3PP2P/1qB1K2R w Kk - 1 15';

test('material: the false balances from the baseline are withheld', () => {
  // Black is up exactly a piece (+3); pawns are 6-6
  const a = verifyText("You're lining up through my knight at b7, but that's another quiet move like 14.Rd1 while I'm still a piece and pawn up.",
    { fens: [GM_PLY28, GM_PLY29], lines: [['Rd1']], voss: 'b' });
  assert.equal(a.ok, false);
  assert.deepEqual(a.bad, ['still a piece and pawn up']);
  // Black 14 vs White 10: +4, not a rook
  const b = verifyText("My rook on c8 has your c6 pawn pinned to the rook on c1, and I'm up a full rook's worth of material.", { fens: [GM_FINAL], voss: 'b' });
  assert.equal(b.ok, false);
  // White is down 11 (17 before the capture): far more than "a rook and change"
  const c = verifyText('Still down a rook and change, my friend.', { fens: [CLUB_PLY38, CLUB_PLY39], voss: 'b' });
  assert.equal(c.ok, false);
  const s = scrubText('Nice try. Still down a rook and change, my friend.', { fens: [CLUB_PLY39], voss: 'b' });
  assert.equal(s.text, 'Nice try.');
  assert.equal(s.removed.length, 1);
});

test('material: true balances from the same games are kept', () => {
  const ok = (text, fens) => assert.equal(verifyText(text, { fens, voss: 'b' }).ok, true, text);
  ok("Best damage control, and you're still a bishop down.", [GM_PLY16, GM_PLY17]);
  ok("Queens are gone, and I've still got the extra piece.", [GM_PLY16]);
  ok("You'll trade queens, I'll walk my king to c7, and the rest is just an extra bishop doing chores.", [GM_PLY16]);
  ok("I'm up a piece.", [GM_PLY29]);
  ok("You're a piece down.", [GM_PLY29]);
  ok('My b1 queen takes back, and the more pieces come off, the bigger my extra queen looks.', [ENGINE_PLY28]);
  ok("I'm up four points of material.", [GM_FINAL]);
});

test('material: the side, the direction and the amount all have to match', () => {
  const ctx = { fens: [GM_PLY29], voss: 'b' }; // Black (Voss) +3
  assert.equal(verifyText("You're up a piece.", ctx).ok, false); // wrong side
  assert.equal(verifyText("I'm down a piece.", ctx).ok, false); // wrong direction
  assert.equal(verifyText("I'm three pawns up.", ctx).ok, true); // pawn counts are exact
  assert.equal(verifyText("I'm two pawns up.", ctx).ok, false);
  assert.equal(verifyText("I'm up a rook.", ctx).ok, false);
  assert.equal(verifyText("I'm not up a rook.", ctx).ok, true);
  assert.equal(verifyText("I'm up the exchange.", ctx).ok, false); // rooks are level
  // "the exchange" needs a rook-for-minor imbalance, give or take a pawn
  assert.equal(verifyText("I'm up the exchange.", { fens: ['2b1k3/pppp4/8/8/8/8/PPPP4/R3K3 w - - 0 1'], voss: 'w' }).ok, true);
});

test('material: a future claim may match a position along a verified line', () => {
  const start = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  // 2...Qg5 3.Nxg5: White is up a queen only after the line
  assert.equal(verifyText("After Qg5 you'll be a queen up.", { fens: [start], lines: [['Qg5', 'Nxg5']], voss: 'b' }).ok, true);
  // a present-tense claim is not rescued by the line
  assert.equal(verifyText("You're a queen up.", { fens: [start], lines: [['Qg5', 'Nxg5']], voss: 'b' }).ok, false);
});

test('material: figures of speech and other uses of up/down are not claims', () => {
  for (const s of ['I had you down for castling, and instead your queen strolls to g6.', 'Your bishop and king are lined up behind it.',
    "I'm still the one winning here.", 'You pick up a pawn every time I blink.', 'You give up the exchange for nothing.'])
    assert.deepEqual(materialClaims(s), [], s);
  // without the speaker's colour a claim cannot be attributed, so it is not checked
  assert.equal(verifyText("I'm up a rook.", { fens: [GM_PLY29] }).ok, true);
});

// ---- Attack, defence and check claims (issue #22) ----
// The withheld sentences are the real false claims from the 2026-12-16 regression games (Voss Black).
const GM_PLY58 = '4rr1k/pp3p1p/2p3b1/3pP1b1/3P4/4n1PP/PP2NRB1/4R2K w - - 11 30';
const CLUB_PLY48 = '1r1nnrk1/5pp1/pP1q4/2pP1bPQ/8/2P2P2/1P6/R3RB1K w - - 0 25';
const CLUB_FINAL = '3n4/4kp2/pr4pQ/3P1bP1/8/2q2P2/R7/5B1K w - - 2 31';

test('relations: the false attack, defence and check claims from the regression run are withheld', () => {
  // from f4 the knight attacks g6, where the bishop is
  const a = verifyText("Your knight won't get to hit this bishop from f4.", { fens: [GM_PLY58], voss: 'b' });
  assert.equal(a.ok, false);
  assert.deepEqual(a.bad, ["Your knight won't get to hit this bishop from f4"]);
  // neither queen guards f5 or e8
  const b = verifyText('The queen takes back and guards f5 and e8 at once.', { fens: [CLUB_PLY48], voss: 'b' });
  assert.equal(b.ok, false);
  assert.deepEqual(b.bad, ['The queen takes back and guards f5 and e8']);
  // the king on e7 is not in check from h6 (checked against the game-over context)
  const c = scrubText("You resign with my king strolling around on e7 and your queen checking it from h6, and honestly I can't blame you. Good game.",
    { fens: bothSides(CLUB_FINAL), voss: 'b' });
  assert.equal(c.text, 'Good game.');
  assert.deepEqual(c.removed[0].bad, ['your queen checking it from h6']);
});

test('relations: true claims on the same boards are kept', () => {
  const ok = (text, fens) => assert.equal(verifyText(text, { fens, voss: 'b' }).ok, true, text);
  ok('Your knight on f4 would hit this bishop.', [GM_PLY58]);
  ok('My rook on f8 guards e8.', [GM_PLY58]);
  ok('My rook guards e8, and your queen hits f7.', [CLUB_PLY48]);
  ok("Your queen can't hit my bishop on f5.", [CLUB_PLY48]);
  ok('Your queen on h6 hits my pawn on g6.', [CLUB_FINAL]);
  ok('My queen attacks f3 and your king is next.', [CLUB_FINAL]);
  ok('My queen gives check from f3.', [CLUB_FINAL]);
  ok('Checkmate, and the knight on c4 is guarding my queen.', ['8/8/1q6/8/2n5/8/8/k1K5 w - - 0 1']);
  // a move named in the sentence counts: after Qxd6 the queen guards f8, before it does not
  const before = '1r1nnrk1/5pp1/pP1B4/2pPqbPQ/8/2P2P2/1P6/R3RB1K b - - 0 24';
  ok('Qxd6 and the queen guards f8.', [before]);
  assert.equal(verifyText('The queen guards f8.', { fens: [before], voss: 'b' }).ok, false);
});

test('relations: only confident parses are checked', () => {
  const none = (text) => assert.deepEqual(relationClaims(text, 'b'), [], text);
  none('No knight checks for you.'); // "checks" is a noun here
  none("Now I just keep my bishop clear of your rook checks.");
  none('Nothing guards f3.');
  none('Was your queen guarding e8?');
  none('My knight was guarding e3 last move.'); // past tense
  none('My knight defends the king.'); // general defence, not one square
  none('Your king is in check.');
  // a list stops at a new clause
  const [c] = relationClaims('Pawn hits my knight, and my knight was leaving anyway.', 'b');
  assert.equal(c.targets.length, 1);
  const [d] = relationClaims('My bishop hits f7 and my knight takes.', 'b');
  assert.equal(d.targets.length, 1);
});

test('game-over context: Voss\'s own next move verifies, illegal moves still fail', () => {
  const line = "I'm three points up with Qxf3+ waiting to rip open your king.";
  assert.equal(verifyText(line, { fens: [CLUB_FINAL], voss: 'b' }).ok, false); // White to move: not legal here
  assert.equal(verifyText(line, { fens: bothSides(CLUB_FINAL), voss: 'b' }).ok, true);
  assert.equal(verifyText('Qxa2 was always coming.', { fens: bothSides(CLUB_FINAL), voss: 'b' }).ok, false);
  // a side in check (checkmate) cannot have the move passed to the other side
  assert.deepEqual(bothSides('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'), ['7k/6Q1/6K1/8/8/8/8/8 b - - 0 1']);
  assert.equal(bothSides(CLUB_FINAL)[1], '3n4/4kp2/pr4pQ/3P1bP1/8/2q2P2/R7/5B1K b - - 2 31');
});
