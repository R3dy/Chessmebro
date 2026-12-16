// Material claims in spoken lines are checked against the board (issue #19).
// The withheld sentences below are the real false claims from the 2026-12-15 baseline games;
// the kept ones are true claims from the same games, so the check does not over-withhold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyText, scrubText, materialClaims } from '../server/verify.js';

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
