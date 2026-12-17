// The honesty gate (VISION v1 line 4): every known false line must be withheld and every known true line shown,
// each in the verify context the app built for it. The set grows with every regression run: add new false lines
// and true lines that were withheld to scripts/build-honesty-fixture.mjs and rebuild the fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scrubText, verifyText } from '../server/verify.js';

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

// Arbiter (6f28db3): four false lines of claim kinds the verifier did not parse, and #43. Each new parse is checked
// both ways, so it withholds the false line and still shows the same claim where the board or record bears it out.
test('runs of moves, escaped pins, guarding on purpose and material lists are checked both ways', () => {
  const ctx = (id) => ctxOf(cases.find((x) => x.id === id));
  const ok = (s, c) => verifyText(s, c).ok;
  const q = ctx('6f28db3-g1-third-queen-move-in-a-row');
  assert.equal(ok('Second queen move in a row, and this one walks straight into the line of fire.', q), true);
  assert.equal(ok('Third queen move in a row, and this one walks straight into the line of fire.', q), false);
  assert.equal(ok('Two queen moves in a row from you.', q), true);
  const k = ctx('6f28db3-g2-kf8-babysit-bishop');
  // before 47...Kf8 the king on g7 did guard g6
  assert.equal(ok('My king steps over to babysit that bishop.', { ...k, fens: [k.fens[0]] }), true);
  assert.equal(ok('Kf8, and my king steps over to babysit that bishop.', k), false);
  const g = ctx('6f28db3-g2-knight-and-queen-vs-three-pawns');
  assert.equal(ok('It is my knight and queen against your queen and three pawns.', g), true);
  assert.equal(ok('It is my knight and queen against your three lonely pawns.', g), false);
  assert.equal(ok('It is my knight and queen against your queen and two pawns.', g), false);
  // a relative pin: Bb5 pins the c6 knight to the e8 queen, and the knight steps away
  const pin = { fens: ['4qk2/8/2n5/1B6/8/8/8/4K3 b - - 0 1', '4qk2/8/8/1B2n3/8/8/8/4K3 w - - 1 2'], lines: [], history: [], voss: 'b', past: null };
  assert.equal(ok('Knight out of the pin.', pin), true);
  assert.equal(ok('Knight out of the pin.', ctx('6f28db3-g4-knight-out-of-the-pin')), false);
  // #43: the square after "passed pawn" names the pawn, not a square named earlier in the sentence
  const p = ctx('true-6f28db3-g2-passed-pawn-b7');
  assert.equal(ok('There goes b2, and now I own a passed pawn on b7.', p), true);
  assert.equal(ok('There goes b2, and now I own a passed pawn on h7.', p), false);
  // #62: words between "passed pawn" and its square, and an earlier square that is a king's, not a pawn's
  const g2 = ctx('true-e64ff80-g2-passed-pawn-sitting-on-g2');
  assert.equal(ok(cases.find((c) => c.id === 'true-e64ff80-g2-passed-pawn-sitting-on-g2').sentence, g2), true);
  assert.equal(ok('Your king is on f4 and my passed pawn now sits on g2.', g2), true);
  assert.equal(ok('Your king is on f4 and my passed pawn now sits on g3.', g2), false);
  assert.equal(ok('You have only a king on f4 against my rook and a passed pawn and a rook on c3.', g2), true);
  assert.equal(ok('I have a passed pawn and your king on f4 is too far away.', g2), true);
  assert.equal(ok('I have a passed pawn sitting on f4.', g2), false);
});

// Arbiter (8586496, stateless): of 11 callbacks to earlier games, 4 had a wrong detail the move check let through,
// because each cited move exists in some earlier game. Each is checked here in the context the app builds (the
// callback facts from the games the browser sent), with true counterparts that must still be shown.
import { Chess } from 'chess.js';
import { buildHistory, pastWith, playedRefs, bothSides } from '../server/verify.js';
import { callbackFacts, callbacksText, distinctPieces } from '../server/callbacks.js';
import { lineContext } from '../server/saved-lines.js';
import { tendencyText } from '../server/prompts.js';

const gamesOf = (run) => JSON.parse(fs.readFileSync(new URL(`./fixtures/stateless-${run}-games.json`, import.meta.url), 'utf8')).games;
const G = gamesOf('8586496');
const G2 = gamesOf('59f3e54');
// game gi (1-4) as the current game; kind intro / reaction (at a player's move) / review
function cbCtx(gi, kind, ply = 0, games = G) {
  const cur = games[gi - 1], earlier = games.slice(0, gi - 1);
  const hm = cur.humanMoves.find((h) => h.ply === ply);
  const facts = callbackFacts(earlier, cur, kind === 'intro' ? { ply: 0 } : kind === 'reaction' ? { ply, tags: hm.tags, san: hm.san, label: hm.label } : {});
  const after = (h) => { const c = new Chess(h.fenBefore); c.move(h.san); return c.fen(); };
  return { fens: kind === 'intro' ? [cur.startFen] : hm ? [hm.fenBefore, after(hm)] : [], lines: [], voss: cur.aiColor,
    history: buildHistory({ moves: cur.playedMoves.filter((m) => m.ply <= (kind === 'intro' ? 0 : kind === 'review' ? 999 : ply)) }),
    past: pastWith(facts, playedRefs(earlier), '') };
}
const CALLBACKS = [
  // [game, kind, ply, sentence, truth, why]
  [2, 'intro', 0, "Round two, and I haven't forgotten 4.Qa4+ from last game, your queen out on patrol while your knights were still asleep in bed.", false, '2.Nf3 had been played before 4.Qa4+'],
  [2, 'intro', 0, "Round two, and I haven't forgotten 4.Qa4+ from last game, your queen out on patrol.", true, '4.Qa4+ was in game 1, the last game'],
  [2, 'intro', 0, 'Last game your bishops were still at home when 4.Qa4+ came out.', true, 'before 4.Qa4+ both bishops were on c1 and f1'],
  [2, 'reaction', 57, "But that's another quiet queen shuffle like 26.a3 and 20.Rac1 last game, and your queen on f4 is standing all alone too.", false, 'neither 26.a3 nor 20.Rac1 is a queen move'],
  [2, 'reaction', 57, "But that's another quiet shuffle like 20.Rac1 last game.", true, '20.Rac1 was a quiet move in game 1'],
  [2, 'reaction', 11, "That's the second time a bishop of yours has wandered onto a square I can just take, after 9.Be3 last game, so here's your homework: before you let go of any piece, ask \"what attacks this square, and who's guarding it?\"", true, '9.Be3 in game 1, and 6.Bb5 makes two'],
  [2, 'reaction', 11, "That's the third time a bishop of yours has wandered onto a square I can just take, after 9.Be3 last game.", false, 'it is the second time'],
  [2, 'reaction', 25, "Well, that's a third bishop wandering onto an unguarded square, after 9.Be3 last game and 6.Bb5 earlier today, and I was sitting here sweating about Nxb5.", true, '9.Be3, 6.Bb5, 13.Bc5'],
  // #65: a possessive game reference ("last game's 9.Be3") belongs to the move after it, not the one before
  [2, 'reaction', 25, "That's a third bishop on an unguarded square, counting this game's 6.Bb5 and last game's 9.Be3.", true, "possessive refs belong to the move after them"],
  [2, 'reaction', 25, "Counting last game's 9.Be3 and this game's 6.Bb5, that's three.", true, 'same, reversed'],
  [2, 'reaction', 25, "Counting this game's 9.Be3 and last game's 6.Bb5, that's three.", false, 'games swapped'],
  [3, 'intro', 0, "Game three, and I've got my eye on your bishops, because in game 2 you parked one on b5 with 6.Bb5 where it could simply be taken, and in game 1 your 9.Be3 did the same thing.", true, 'right game for each move'],
  [3, 'intro', 0, "Game three, and I've got my eye on your bishops, because in game 1 you parked one on b5 with 6.Bb5 where it could simply be taken.", false, '6.Bb5 was in game 2'],
  [3, 'reaction', 11, "That's game one's 9.Be3, game two's 6.Bb5 and 13.Bc5, and now this: four bishops in three games.", true, 'exact'],
  [3, 'reaction', 11, "That's game one's 9.Be3, game two's 6.Bb5 and 13.Bc5, and now this: three bishops in three games.", false, 'four bishops'],
  [3, 'review', 60, "6.Ba6 handed me a whole bishop, and you're still leaving pieces hanging four times across our games.", true, 'hung_piece x4'],
  [4, 'intro', 0, "Game four, and I've got the file open: twice now you've just set a bishop down on a square where it could be taken, 9.Be3 in game one and 6.Ba6 in game three.", false, 'four times in three games'],
  [4, 'intro', 0, "Game four, and I've got the file open: four times now you've just set a bishop down on a square where it could be taken, 9.Be3 in game one and 6.Ba6 in game three.", true, 'four times'],
  [4, 'intro', 0, 'You have hung a bishop in every game so far, 6.Ba6 last game.', true, 'games 1, 2 and 3'],
  [4, 'reaction', 31, "That's 13.Bc5 last game, 6.Ba6 the game before, and now this: same bishop, different square, same price tag.", false, 'games swapped: 6.Ba6 was last game, 13.Bc5 two games ago'],
  [4, 'reaction', 31, "That's 6.Ba6 last game, 13.Bc5 the game before, and now this: same bishop, different square, same price tag.", true, 'right order'],
  [4, 'reaction', 31, "That's 6.Ba6 last game and 13.Bc5 two games ago.", true, 'right order'],
  [4, 'reaction', 31, 'That is the sixth time, after 6.Ba6 last game.', false, 'five before it; above five: no exact count (#77)'],
  [4, 'reaction', 31, 'That is the fifth time, after 6.Ba6 last game.', false, 'the sixth'],
  [4, 'review', 56, "Fix the hanging pieces, because that's six in four games now, and these openings start going your way.", false, 'hung_piece x6 in 4 games; above five: no exact count (#77)'],
  [4, 'review', 56, "Fix the hanging pieces, because that's five in four games now.", false, 'six'],
];
test(`callbacks to earlier games: which game, how many times, what was on the board (Arbiter 8586496, ${CALLBACKS.length} lines)`, () => {
  const wrong = [];
  for (const [gi, kind, ply, s, truth, why] of CALLBACKS) {
    const v = verifyText(s, cbCtx(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

// The 4-game run on this branch's first cut (59f3e54): 9 callbacks shown, 1 false (the bishop count), and 2 true lines
// withheld (a count of one move, and a sentence that opens by naming this game).
const RUN2 = [
  [3, 'reaction', 25, "That's the sixth time across our three games something of yours has landed undefended where I can take it, and four of those were bishops, so here's your pre-flight check: before a bishop moves, look at its new square and ask what of mine already hits it.", false, 'five of the six were bishops (6.Bh6, 14.Bf5, 6.Ba6, 6.Ba6, 13.Bf4; 12.Nd5 a knight)'],
  // #77: 12.Nd5 is not a hung piece (Nbxd5 exd5 Nxd5 nets one pawn), so 13.Bf4 is the sixth, and above five no count is shown
  [3, 'reaction', 25, "That's the sixth time across our three games something of yours has landed undefended where I can take it, and five of those were bishops.", false, 'the sixth by the board (#77: 12.Nd5 nets one pawn); above five: no exact count (#77)'],
  [3, 'reaction', 25, "That's the seventh time across our three games something of yours has landed undefended where I can take it, and five of those were bishops.", false, '#77: the sixth (12.Nd5 nets one pawn); above five: no exact count'],
  [3, 'reaction', 25, "Again something of yours has landed undefended where I can take it, and five of those were bishops.", true, 'five bishops: 6.Bh6, 14.Bf5, 6.Ba6, 6.Ba6, 13.Bf4'],
  [3, 'reaction', 23, "That's the fifth time in our three games something of yours has landed where I can just take it, so before you let go, count attackers against defenders.", false, '#77: 12.Nd5 is not a hung piece (Nbxd5 exd5 Nxd5 nets one pawn)'],
  [3, 'reaction', 23, "That's the sixth time in our three games something of yours has landed where I can just take it, so before you let go, count attackers against defenders.", false, '#77: 12.Nd5 is not a hung piece; above five: no exact count'],
  [3, 'reaction', 23, "Five times now in our three games something of yours has landed where I can just take it.", true, 'hung_piece before 12.Nd5: 2 + 1 + 18.Ba3 + 6.Ba6'],
  [3, 'review', 60, 'Three games, and 6.Ba6 has now handed me a bishop twice, so maybe we retire that square from your vocabulary.', true, '6.Ba6 in game 2 and game 3, taken both times'],
  [3, 'review', 60, 'Three games, and 6.Ba6 has now handed me a bishop three times.', false, 'twice'],
  [4, 'intro', 0, "Game four, and I'm still thinking about 6.Ba6, which you played in game 2 and again last game, and both times I took it home with me.", true, '"Game four" is this game; 6.Ba6 was in games 2 and 3'],
  [4, 'intro', 0, 'Game four, and in game 1 you played 6.Ba6.', false, '6.Ba6 was not played in game 1'],
  [2, 'intro', 0, "Last game you parked a bishop en prise twice, 6.Bh6 and 14.Bf5, and I let both slide, which I'm still annoyed about.", true, 'both in game 1, neither taken'],
  [2, 'reaction', 11, "That's the third time in two games, after 6.Bh6 and 14.Bf5 last game, and I promised you I wasn't letting the next one slide.", true, 'third, in two games'],
  [3, 'intro', 0, "Game three, and here's what's on my mind: last game you put a bishop on a6 with 6.Ba6 and I said thank you with 6...Qxa6.", true, 'game 2, taken with 6...Qxa6'],
  [3, 'intro', 0, "Game three, and here's what's on my mind: last game you put a bishop on a6 with 6.Ba6 and I said thank you with 6...bxa6.", false, 'it was 6...Qxa6'],
  [4, 'reaction', 13, "That's the fourth time in our games a slow, aimless move has let me off the hook, and three games ago it was a rook drifting to b1 too with 20.Rcb1.", true, 'positional x4; 20.Rcb1 in game 1'],
  [4, 'reaction', 13, "That's the fourth time in our games a slow, aimless move has let me off the hook, and two games ago it was a rook drifting to b1 too with 20.Rcb1.", false, '20.Rcb1 was three games ago'],
];
test(`callbacks from the 4-game run on 59f3e54 (${RUN2.length} lines)`, () => {
  const wrong = [];
  for (const [gi, kind, ply, s, truth, why] of RUN2) {
    const v = verifyText(s, cbCtx(gi, kind, ply, G2));
    if (v.ok !== truth) wrong.push(`  G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

// The 4-game run on 93024d9: 10 callbacks shown. Two counted a move the quick look tagged aimless and the deep search
// cleared ("the third quiet drift"; false by the stored record), and one true line was withheld (a board check read
// "bishops left hanging across our three games" as about this board).
const G3R = gamesOf('93024d9');
const RUN3 = [
  [4, 'intro', 0, "Game four, and I'm keeping count: five bishops left hanging across our three games, most recently 6.Ba6 last game, which I scooped up with 6...bxa6 and thanked you for.", false, '#72: six (15.Bd4 in game 3 left the bishop to cxd4 too)'],
  [4, 'intro', 0, "Game four, and I'm keeping count: six bishops left hanging across our three games, most recently 6.Ba6 last game, which I scooped up with 6...bxa6 and thanked you for.", false, '6.Bf4, 16.Bc4, 6.Bb5, 12.Be5, 15.Bd4, 6.Ba6; above five: no exact count (#77)'],
  [4, 'intro', 0, "Game four, and I'm keeping count: four bishops left hanging across our three games, most recently 6.Ba6 last game.", false, 'six'],
  [3, 'reaction', 25, "That's the third quiet drift, after 8.a5 this game and 9.Qd3 two games ago, so before a calm move, ask which of your pawns is still hanging.", false, '13.Bd2 is not tagged aimless in the record: second'],
  [4, 'reaction', 21, "That's the third aimless pawn-or-queen shuffle across our games, after 8.a5 last game, and meanwhile your g4 pawn still has my bishop and knight both leaning on it.", false, '11.h4 is not tagged aimless: 9.Qd3 and 8.a5 only'],
  [2, 'reaction', 23, "But it's my move, not yours, and that makes four bishops left en prise across our two games: 6.Bf4 and 16.Bc4 last game, 6.Bb5 earlier today, and now this.", true, 'exact'],
  [2, 'reaction', 23, 'That makes four bishops left en prise across our two games: 6.Bf4 and 16.Bc4 two games ago, 6.Bb5 earlier today, and now this.', false, 'game 1 is last game'],
  [3, 'intro', 0, "Game three, and I'm sitting on Black hoping your bishops have learned to look both ways, because I've collected one four times now, most recently your 12.Be5 last game that I took with 12...dxe5.", true, 'exact'],
  [3, 'reaction', 11, "That's five bishops in three games now, after Bf4 and Bc4 two games ago and Bb5 and Be5 last game, so I'm starting a display shelf.", true, 'exact'],
  [3, 'reaction', 15, "That's the same drifting I saw with 9.Qd3 two games ago, so when you're behind, ask what your move actually does before you push anything.", true, '9.Qd3 in game 1'],
];
test(`callbacks from the 4-game run on 93024d9 (${RUN3.length} lines)`, () => {
  const wrong = [];
  for (const [gi, kind, ply, s, truth, why] of RUN3) {
    const v = verifyText(s, cbCtx(gi, kind, ply, G3R));
    if (v.ok !== truth) wrong.push(`  G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

// The 4-game run on 6e4d1d3 (game 1 cut short at move 9 by a 186 s CLI stall): 11 specific callbacks shown, 10 true and
// 1 false (a pawn "could bite" every bishop: 6.Bh4 was taken by a bishop); 3 true lines withheld (a move number read
// as a count, and a board check that missed "in three games").
const G4R = gamesOf('6e4d1d3');
const RUN4 = [
  [3, 'reaction', 11, "Bxh4, and that's three bishops on move six across three games, which is now officially a collection.", true, '6.Bc4, 6.Bh6, 6.Bh4'],
  [3, 'reaction', 11, "That's four bishops on move six across three games.", false, 'three'],
  [3, 'review', 60, "That's four bishops left en prise in three games, and honestly I'm starting to think they want to come work for me.", false, '#72: five (12.Bc6 in game 2 left the bishop to bxc6 too)'],
  [3, 'review', 60, "That's five bishops left en prise in three games, and honestly I'm starting to think they want to come work for me.", true, '6.Bc4, 12.Bc6, 6.Bh6, 6.Bh4, 12.Be4'],
  [3, 'review', 60, "That's six bishops left en prise in three games.", false, 'five'],
  [4, 'review', 60, "But 8.Ba6 was a free bishop, 16.Bb6 was a second one, and that's five bishops left en prise in four games now, so I'm starting to think they're gifts.", false, '#72: seven (12.Bc6 in game 2 left the bishop to bxc6, 16.Bb6 to axb6)'],
  [4, 'review', 60, "But 8.Ba6 was a free bishop, 16.Bb6 was a second one, and that's seven bishops left en prise in four games now, so I'm starting to think they're gifts.", false, '6.Bc4, 12.Bc6, 6.Bh6, 6.Bh4, 12.Be4, 8.Ba6, 16.Bb6; above five: no exact count (#77)'],
  [4, 'intro', 0, "Game four, and I've got a confession: I've collected a bishop off you in every one of our three games, four hung bishops in total, from 6.Bc4 three games ago to 6.Bh4 last game.", false, '#78: the bare count is checked now: five hung bishops (#72: 12.Bc6 in game 2 too)'],
  [4, 'intro', 0, "Game four, and I've got a confession: I've collected a bishop off you in every one of our three games, five hung bishops in total, from 6.Bc4 three games ago to 6.Bh4 last game.", true, '6.Bc4, 12.Bc6, 6.Bh6, 6.Bh4, 12.Be4'],
  [4, 'intro', 0, 'Game four: four hung bishops in total, from 6.Bc4 two games ago to 6.Bh4 last game.', false, '6.Bc4 was three games ago'],
  [4, 'reaction', 15, 'Five bishops in four games, and I told you before move one I\'d set a place at the table.', false, '#72: six (12.Bc6 in game 2 left the bishop to bxc6 too)'],
  [4, 'reaction', 15, 'Six bishops in four games, and I told you before move one I\'d set a place at the table.', false, 'five before 8.Ba6, and 8.Ba6; above five: no exact count (#77)'],
  [3, 'reaction', 33, "That's the fourth aimless quiet move I've got on record, after 9.Bd3 and 16.Rh2 this game and 7.Nbd2 two games ago, and I'm happily even further ahead than before.", true, '7.Nbd2, 9.Bd3, 16.Rh2, and 17.a4'],
  [2, 'intro', 0, "Last game, 6.Bc4 parked your bishop right where my d-pawn could eat it, and I took it with 6...dxc4, so tonight I'm watching every square you put a piece on.", true, 'exact'],
  // shown live and false: 6.Bh4 this game was attacked only by the e7 bishop (6...Bxh4)
  [3, 'reaction', 23, "That's four bishops in three games, and every one of them left where a pawn of mine could bite it.", false, '6.Bh4: no pawn on it'],
  [3, 'reaction', 23, "That's four bishops in three games.", false, '#72: five (12.Bc6 in game 2 left the bishop to bxc6 too)'],
  [3, 'reaction', 23, "That's five bishops in three games.", true, '6.Bc4, 12.Bc6, 6.Bh6, 6.Bh4, 12.Be4'],
  [3, 'reaction', 23, '6.Bc4 two games ago was eaten by a pawn.', true, '6...dxc4'],
  [4, 'intro', 0, 'Last game, 6.Bh4 put your bishop where a pawn of mine could eat it.', false, 'only the e7 bishop hit h4'],
];
test(`callbacks from the 4-game run on 6e4d1d3 (${RUN4.length} lines)`, () => {
  const wrong = [];
  for (const [gi, kind, ply, s, truth, why] of RUN4) {
    const v = verifyText(s, cbCtx(gi, kind, ply, G4R));
    if (v.ok !== truth) wrong.push(`  G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

test('a move counts toward a habit in the spoken reaction only once its tag is clear of the threshold', async () => {
  const { firmTags } = await import('../server/chess/analysis.js');
  const drift = [{ tag: 'positional_inaccuracy', detail: '13.Bd2: quiet move 60 cp worse than Be3' }];
  assert.deepEqual(firmTags(drift, 60, false), []);
  assert.deepEqual(firmTags(drift, 95, false), drift);
  assert.deepEqual(firmTags(drift, 37, true), drift); // after the deep search the grade is final
  const hung = [{ tag: 'hung_piece', detail: '6.Ba6 left the bishop on a6 en prise; best reply bxa6 wins it' }];
  assert.deepEqual(firmTags(hung, 830, false), hung);
  // the block tells Voss not to count it
  const cur = G3R[2], hm = cur.humanMoves.find((h) => h.ply === 25);
  const text = callbacksText(callbackFacts(G3R.slice(0, 2), cur, { ply: 25, tags: [], san: hm.san, tentative: drift }));
  assert.match(text, /may also be: Aimless\/positional inaccuracy, on a quick look only/);
});

test('a false callback is listed as a failed check, not "not checked"', () => {
  const v = verifyText("That's 13.Bc5 last game, 6.Ba6 the game before, and now this.", cbCtx(4, 'reaction', 31));
  const row = v.checked.find((c) => c.token === '13.Bc5 … last game');
  assert.equal(row?.ok, false, JSON.stringify(v.checked));
  assert.deepEqual(v.checked.find((c) => c.token === '6.Ba6 … the game before')?.ok, false);
});

test('saved lines are re-checked against the callback facts of their own time', () => {
  // game 4's reaction at 16.Be4, re-checked on load (#44) the way the server does it
  const rec = { ...G[3], moves: G[3].playedMoves };
  const ctx = lineContext(rec, { kind: 'reaction', ply: 31 }, { others: G.slice(0, 3), tendencyText });
  assert.equal(verifyText("That's 13.Bc5 last game, 6.Ba6 the game before, and now this.", ctx).ok, false);
  assert.equal(verifyText("That's 6.Ba6 last game, 13.Bc5 two games ago, and now this.", ctx).ok, true);
  // re-checking game 2's intro later, with games 3 and 4 also stored: "last game" still means game 1
  const rec2 = { ...G[1], moves: G[1].playedMoves };
  const ctx2 = lineContext(rec2, { kind: 'intro', ply: 0 }, { others: [G[0], G[2], G[3]] });
  assert.equal(verifyText("I haven't forgotten 4.Qa4+ from last game.", ctx2).ok, true);
});

test('the CALLBACKS block states which game and the exact count', () => {
  const intro = callbacksText(callbackFacts(G.slice(0, 3), G[3], { ply: 0 }));
  assert.match(intro, /Left a piece en prise: four times so far, in 3 games/);
  assert.match(intro, /last game \(game 3\): 6\.Ba6/);
  assert.match(intro, /two games ago \(game 2\): 13\.Bc5/);
  assert.match(intro, /three games ago \(game 1\): 9\.Be3 — 9\.Be3 left the bishop on e3 en prise/);
  assert.match(intro, /this is game 4/);
  const hm = G[3].humanMoves.find((h) => h.ply === 31);
  const react = callbacksText(callbackFacts(G.slice(0, 3), G[3], { ply: 31, tags: hm.tags, san: hm.san }));
  // #77: above five no number is given
  assert.match(react, /Left a piece en prise: this move is another one; more than 5 times so far, in 4 games\. Give no number/);
  assert.doesNotMatch(react.split('\nRules:')[0], /sixth|six times/);
  assert.match(react, /earlier this game: 8\.Qd2/);
});

// Arbiter's 17-game stateless run on 6c04da2 (games 1-8 imported, 9-17 played): 42 specific callbacks shown, 2 wrong,
// and 5 true callbacks withheld; 22 of the 42 got no callback check at all. Every shown callback and every withheld one
// is replayed here in the context the app builds, with the profile text the live intro had (the withheld board phrases
// "your bishop on a6" and "handed me a bishop" failed against that text, not against the earlier game's moves).
import { buildProfile, profileSummaryText } from '../server/profile.js';
import { numOf } from '../server/numwords.js';
const G5 = gamesOf('6c04da2');
const PROFILE5 = {};
// game gi (1-17) as the current game; kind intro / reaction (at a player's move) / move (Voss's move at ply) / review
function cb5(gi, kind, ply, games = G5, profiles = PROFILE5) {
  const cur = games[gi - 1], earlier = games.slice(0, gi - 1);
  const hm = cur.humanMoves.find((h) => h.ply === ply);
  const facts = callbackFacts(earlier, cur, kind === 'intro' ? { ply: 0 } : kind === 'reaction' ? { ply, tags: hm.tags, san: hm.san, label: hm.label } : kind === 'move' ? { ply } : {});
  const fenAt = (p) => { const c = new Chess(cur.startFen); for (const m of cur.playedMoves.filter((m) => m.ply <= p)) c.move(m.san); return c.fen(); };
  const profileText = (profiles[gi] ??= profileSummaryText(buildProfile(null, [...earlier, cur]), cur.id));
  return { fens: kind === 'intro' ? [cur.startFen] : kind === 'review' ? [fenAt(999)] : [fenAt(ply - 1), fenAt(ply)], lines: [], voss: cur.aiColor,
    history: buildHistory({ moves: cur.playedMoves.filter((m) => m.ply <= (kind === 'intro' ? 0 : kind === 'review' ? 999 : ply)) }),
    past: pastWith(facts, playedRefs(earlier), profileText) };
}
const RUN5_SHOWN = [
  // [id, game, kind, ply, sentence, truth, why]
  ["S1", 9, "intro", 0, "Last game your 13.Bc5 left the bishop sitting on c5 and I took it with 13...Qxc5, so before every move today, ask yourself one thing: can anything of mine just be taken?", true],
  ["S2", 9, "reaction", 11, "That's the seventeenth piece you've left hanging across our games, and it's another bishop, just like 13.Bc5 last game.", false, 'above five: no exact count (#77)'],
  ["S3", 9, "review", -1, "Look, I'll take the full point, but let's be honest about how I got it: 6.Ba6 handed me a bishop for a pawn, and that bishop on a6 is now the ninth game in a row you've left something hanging.", false, 'above five: no exact count (#77)'],
  ["S4", 10, "intro", 0, "You've left something en prise in every single one of our nine games, so tonight I'm watching every piece you put down and asking whether it's safe there, and you should be asking first.", false, 'above five: no exact count (#77)'],
  ["S5", 10, "reaction", 5, "Ba6 again, really?", true],
  ["S6", 10, "reaction", 5, "Last game you played 6.Ba6 and I collected it with 6...bxa6, so at least you're consistent.", true],
  ["S7", 10, "reaction", 13, "That's the nineteenth time across our ten games something's been left en prise, and six of those were queens, so before you let go of any piece, ask who attacks that square first.", false, 'above five: no exact count (#77)'],
  ["S8", 10, "reaction", 25, "That's the twentieth quiet drifting move I've logged across our games, right in line with 12.d5 last game.", false, 'above five: no exact count (#77)'],
  ["S9", 10, "review", -1, "You resigned, and honestly the game ended on move three when 3.Ba6 gift-wrapped me a bishop, on the same a6 square you donated last game, by the way.", true],
  ["S10", 11, "reaction", 9, "That's the twentieth piece you've left hanging across our games, and eight of them have been bishops, so I'm starting to think they're trying to escape.", false, 'above five: no exact count (#77)'],
  ["S11", 11, "reaction", 21, "But it's my move, not yours, and that's the twenty-first piece you've left hanging across our games, the fifth knight.", false, "by the piece left en prise it was the 7th knight (16.Ra3 and 16.Bh6 left knights en prise); the report counted the mover"],
  ["S12", 11, "review", -1, "That bishop walked into my knight, and you've now left a piece en prise in all 11 of our games, bishops most of all.", false, 'above five: no exact count (#77)'],
  ["S13", 12, "intro", 0, "Game twelve, and you've left a piece en prise in every single one of our eleven games, including 5.Bh6 last game, which I happily took with 5...Nxh6.", false, 'above five: no exact count (#77)'],
  ["S14", 12, "reaction", 7, "That bishop is sitting undefended with my b7 pawn and my knight both staring at it, and this is the exact same square you gifted me two games ago with 3.Ba6, and three games ago with 6.Ba6.", true],
  ["S15", 12, "review", -1, "4.Ba6 again, really, the exact same gift as two games ago, and 11.Bc7 just in case I missed the first one.", true],
  ["S16", 13, "intro", 0, "Game thirteen, and I've still got a souvenir from last game: your bishop strolled to c7 on move 11 and my queen took it with 11...Qxc7, which makes twenty-three pieces you've left en prise across our twelve games.", false, 'above five: no exact count (#77)'],
  ["S17", 13, "reaction", 5, "Qd3 again?", true],
  ["S18", 13, "reaction", 7, "Two games ago you played 5.Bh6 and I took it with 5...Nxh6, and here we are again, one move earlier.", true],
  ["S19", 13, "reaction", 7, "That's bishop number eleven on the en prise list, so before you let go of a piece, ask who can take it and who's guarding it.", false, 'above five: no exact count (#77)'],
  ["S20", 13, "reaction", 15, "That's piece twenty-six on the en prise list and bishop number twelve, so before you start your own threats, check whether the piece making them can just be taken.", false, 'above five: no exact count (#77)'],
  ["S21", 13, "reaction", 27, "Twelve games ago you played 20.h4 and isolated that exact pawn, and this is the seventh pawn weakness you've made across our games.", false, 'above five: no exact count (#77)'],
  ["S22", 14, "reaction", 9, "Bh6 again?", true],
  ["S23", 14, "reaction", 11, "That's the 28th time across our games you've left a piece hanging, and you just did it two moves in a row.", false, 'above five: no exact count (#77)'],
  ["S24", 14, "review", -1, "You fed me a bishop on h6 again, the same square as last game, so I'm starting to think it's a gift tradition.", true],
  ["S25", 15, "intro", 0, "Game fifteen, and I'm still black.", true],
  ["S26", 15, "intro", 0, "Last game your 5.Bh6 walked straight into 5...Bxh6, and two games ago 8.Bh6 got eaten the same way, so today I'm watching that square like a hawk.", true],
  ["S27", 15, "reaction", 13, "That's the eighth queen of twenty-nine pieces you've left en prise across our games, so here's the habit: before you let go of any piece, ask what can capture it on its new square.", false, "7 queens: 6.Qg3 in game 13 left the rook en prise, not the queen"],
  ["S28", 15, "move", 14, "Knight takes on a6, and thank you kindly, I'll file that queen next to the bishops from 5.Bh6 and 8.Bh6.", true],
  ["S29", 15, "reaction", 17, "That's the third time a pawn's gone loose like this, after 26.Kd3 in game 5 and 24.Rac1 in game 3.", true],
  ["S30", 15, "reaction", 19, "Nice, but that's the seventh time you've hit move ten with your king uncastled and the b1 knight and c1 bishop still sleeping at home.", false, "move ten uncastled was the 4th time (2nd with Nb1 and Bc1 home); 7 is the whole development total"],
  ["S31", 15, "reaction", 23, "Last game 9.Ne5 left a mate on the board too, so here's the habit: before any king move, count the attackers on every square next to where it lands.", true],
  ["S32", 15, "review", -1, "That's 29 pieces left hanging in 15 games, so you know exactly what I'm going to say.", false, "#72: 30 (9.Ne5 in game 14 left the knight to fxe5 too)"],
  ["S33", 16, "intro", 0, "Game sixteen, and last game your queen strolled to a6 on move seven and I said thank you with 7...Nxa6, so I'm still feeling generous.", true],
  ["S34", 16, "reaction", 5, "That's the thirtieth piece you've left hanging across our games, fourteen of them bishops, so g5 joins the Bh6 club from two and three games ago.", false, "#72: the thirty-first (9.Ne5 in game 14 left the knight to fxe5 too)"],
  ["S35", 16, "reaction", 11, "That's piece number thirty-one you've left en prise across our games, and bishop number fifteen.", false, "#72: thirty-two (9.Ne5 in game 14 left the knight to fxe5 too)"],
  ["S36", 16, "reaction", 15, "That's the second time you've walked into a tactic against me, and the first was last game's 12.Kf1, which ended with 12...Qxf2 mate, so before you go chasing my pawns, ask what my pieces can grab the moment you look away.", true],
  ["S37", 16, "review", -1, "Now point those same eyes at your own landing squares before you let go of the piece, because that's thirty-one gifts across our games and I'd really like to earn one for a change.", false, "#72: thirty-two (9.Ne5 in game 14 left the knight to fxe5 too)"],
  ["S38", 17, "reaction", 3, "I had my money on Nf3, but you dusted off the exact same 2.Qe2 from six games ago, so ask yourself this: which knight or bishop could've gone out instead of the queen?", true],
  ["S39", 17, "reaction", 9, "Oh, we're doing 5.Bh6 again?", true],
  ["S40", 17, "reaction", 9, "I was bracing for Bg2, but you went straight back to the exact move from three games ago, and that one ended with 5...Bxh6.", true],
  ["S41", 17, "reaction", 13, "That's the thirty-third time you've left something en prise across our games, and seventeen of them were bishops, so here's your homework: before every move, ask what my last move attacked and fix that first.", false, "#72: the thirty-fourth (9.Ne5 in game 14 left the knight to fxe5 too)"],
  ["S42", 17, "reaction", 19, "Right recapture, no argument there, but look at your army: both knights and the f1 bishop still at home on move ten, your king doing the heavy lifting on d2, and that's the eleventh time this development habit has shown up between us.", false, 'above five: no exact count (#77)'],
];
const RUN5_WITHHELD = [
  ['WC1', 10, 'intro', 0, 'Game ten, and last game you opened with 2.Qd2 and then dropped your bishop on a6, which I happily took with 6...bxa6.', true, 'game 9: 2.Qd2, 6.Ba6, 6...bxa6'],
  ['WC2', 11, 'intro', 0, "Game eleven, and I'm on the black side hungry, because last game you put your queen on g4 with 7.Qg4, left it hanging, and I didn't even take it, which I'm still annoyed about.", true, 'game 10: 7.Qg4, 7...g6'],
  ['WC3', 14, 'intro', 0, 'Game fourteen, and last game your bishop hopped to h6 twice, once on move four and again on 8.Bh6, where I happily took it with 8...Bxh6.', true, 'game 13: 4.Bh6 and 8.Bh6, 8...Bxh6'],
  ['WC4', 14, 'reaction', 9, 'I braced for e4 and you hand me a bishop on the exact square you parked it twice last game, 4.Bh6 and 8.Bh6.', true, '5.Bh6 is en prise now; game 13 had 4.Bh6 and 8.Bh6'],
  ['WC5', 17, 'intro', 0, "Game seventeen, and I'm still chewing on last game, where 3.Bg5 handed me a bishop and then 6.Bb5 handed me another, so thanks for the catering.", true, 'game 16: 3...Qxg5, 6...axb5'],
];
// the right form of each wrong one, and a false form of each new check
const RUN5_MORE = [
  ['S27-true', 15, 'reaction', 13, "That's the seventh queen of thirty pieces you've left en prise across our games.", false, '7 queens, 30 pieces (#72: 9.Ne5 in game 14 left the knight to fxe5 too); above five: no exact count (#77)'],
  ['S27-total', 15, 'reaction', 13, "That's the seventh queen of twenty-nine pieces you've left en prise across our games.", false, '30 pieces'],
  // #67: "move ten uncastled" is counted from the moves, not the tag kind (which also needs two minor pieces at home)
  ['S30-true', 15, 'reaction', 19, "That's the tenth time you've reached move ten with your king uncastled.", false, 'not castled by move 10 in games 2, 3, 5, 6, 7, 10, 12, 13, 14 and now; above five: no exact count (#77)'],
  ['S30-tagkind', 15, 'reaction', 19, "That's the fourth time you've reached move ten with your king uncastled.", false, 'the tag kind (2+ minor pieces home) counted 4; by the moves it is the tenth'],
  ['S30-home-true', 15, 'reaction', 19, "That's the second time you've hit move ten uncastled with the b1 knight and c1 bishop still at home.", true, 'game 6 and now'],
  ['S30-home-false', 15, 'reaction', 19, "That's the fourth time you've hit move ten uncastled with the b1 knight and c1 bishop still at home.", false, 'games 2 and 5 had the knight out'],
  ['S30-total', 15, 'reaction', 19, "That's the seventh time this development habit has shown up between us.", false, 'the whole habit: 6 + this one; above five: no exact count (#77)'],
  ['S11-true', 11, 'reaction', 21, "That's the twenty-first piece you've left hanging across our games, the seventh knight.", false, 'knights left en prise: games 1, 2, 3, 4, 5, 7 and now; above five: no exact count (#77)'],
  ['S41-33', 17, 'reaction', 13, "That's the thirty-third time across our games something's been left en prise.", false, 'the thirty-fourth'],
  ['S41-34', 17, 'reaction', 13, "That's the thirty-fourth time you've left something en prise across our games, and seventeen of them were bishops.", false, 'S41 by the board; above five: no exact count (#77)'],
  ['S41-bishops', 17, 'reaction', 13, "That's the thirty-fourth time across our games something's been left en prise, and eighteen of them were bishops.", false, 'seventeen'],
  ['S32-30', 15, 'review', -1, "That's 30 pieces left hanging in 15 games.", false, 'S32 by the board; above five: no exact count (#77)'],
  ['S34-31', 16, 'reaction', 5, "That's the thirty-first piece you've left hanging across our games, fourteen of them bishops.", false, 'S34 by the board; above five: no exact count (#77)'],
  ['S35-32', 16, 'reaction', 11, "That's piece number thirty-two you've left en prise across our games, and bishop number fifteen.", false, 'S35 by the board; above five: no exact count (#77)'],
  ['S37-32', 16, 'review', -1, "That's thirty-two gifts across our games.", false, 'S37 by the board; above five: no exact count (#77)'],
  ['S3-streak', 9, 'review', -1, "That bishop on a6 is now the tenth game in a row you've left something hanging.", false, 'nine games'],
  ['S4-every', 10, 'intro', 0, "You've left something en prise in every single one of our eight games.", false, 'nine games'],
  ['S12-most', 11, 'review', -1, "You've now left a piece en prise in all 11 of our games, queens most of all.", false, 'bishops most of all'],
  ['report-usual-false', 15, 'review', -1, 'Hung pieces happened 30 times and the queen was the usual victim.', false, 'bishops'],
  ['report-usual-true', 15, 'review', -1, 'Hung pieces happened 30 times and the bishop was the usual victim.', false, 'bishops; above five: no exact count (#77)'],
  ['S40-ago', 17, 'reaction', 9, "That's the exact move from two games ago.", false, '5.Bh6 was three games ago'],
  ['S25-number', 15, 'intro', 0, "Game fourteen, and I'm still black.", false, 'this is game 15'],
  ['S16-move', 13, 'intro', 0, 'Game thirteen, and last game your bishop strolled to c6 on move 11.', false, '11.Bc7'],
  ['S5-again', 9, 'reaction', 11, 'Ba6 again, really?', false, 'never played before game 9'],
  ['S9-square', 10, 'review', -1, "That's the same b5 square you donated last game.", false, 'a6'],
  ['S19-number', 13, 'reaction', 7, "That's bishop number twelve on the en prise list.", false, 'eleven'],
  ['S37-gifts', 16, 'review', -1, "That's thirty-one gifts across our games.", false, 'thirty-two'],
  ['S8-drift', 10, 'reaction', 25, "That's the twenty-first quiet drifting move I've logged across our games.", false, 'twentieth'],
  ['WC1-false', 10, 'intro', 0, 'Game ten, and last game you opened with 2.Qd2 and then dropped your bishop on b5, which I happily took with 6...bxa6.', false, 'a6'],
  ['WC2-false', 11, 'intro', 0, 'Game eleven, and last game you put your queen on h5 with 7.Qg4, left it hanging.', false, 'g4'],
  ['WC3-false', 14, 'intro', 0, 'Game fourteen, and last game your bishop hopped to h6 three times, once on move four and again on 8.Bh6.', false, 'twice'],
  ['WC4-false', 14, 'reaction', 9, 'You hand me a bishop on the exact square you parked it three times last game, 4.Bh6 and 8.Bh6.', false, 'twice'],
  ['WC5-false', 17, 'intro', 0, 'Game seventeen, and last game 3.Bg5 handed me a knight.', false, 'a bishop'],
  ['WC2-taken', 11, 'intro', 0, 'Game eleven, and last game 7.Qg4 handed me your queen.', false, '7...g6: not taken'],
];
test(`callbacks from the 17-game run on 6c04da2: ${RUN5_SHOWN.length} shown, ${RUN5_WITHHELD.length} withheld, ${RUN5_MORE.length} counterparts`, () => {
  const wrong = [];
  for (const [id, gi, kind, ply, s, truth, why] of [...RUN5_SHOWN, ...RUN5_WITHHELD, ...RUN5_MORE]) {
    const v = verifyText(s, cb5(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  ${id} G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

test('every shown callback of the 6c04da2 run gets a callback check (22 of 42 had none)', () => {
  const KINDS = ['which game', 'count', 'earlier position', 'which piece'];
  const none = RUN5_SHOWN.filter(([, gi, kind, ply, s]) => !verifyText(s, cb5(gi, kind, ply)).checked.some((c) => KINDS.includes(c.kind) || /earlier game/.test(c.via || '')));
  assert.deepEqual(none.map((r) => r[0]), []);
});

// Arbiter's 10-game stateless run on 8409103 (games 1-4 imported, 5-10 played; issue #67): 40 callbacks shown, 6 wrong,
// 1 true one withheld. The wrong ones all came from counts in the CALLBACKS facts, so three passed a count check:
//  - "move ten uncastled" counted the tag kind, which also needs two minor pieces at home (games 5 and 7 had one)
//  - "the Nth pawn" counted dropped_pawn tags: 8.b4 and 9.h5 dropped one b4 pawn, 6.e5, 13.Bd2 and 15.Nh2 one e5 pawn
// Gambit's ruling: a piece left hanging over several moves without moving counts once (one that moved away and was
// hung again counts again); "the Nth time" counts moves; "move ten uncastled" is counted from the moves.
const G6 = gamesOf('8409103');
const PROFILE6 = {};
const cb6 = (gi, kind, ply) => cb5(gi, kind, ply, G6, PROFILE6);
const RUN6 = [
  // [id, game, kind, ply, sentence, truth, why]; G10-2 (vague) left out
  ["G5-1", 5, "intro", 0, "Game five, and I'm still feasting on last game's leftovers: 8.Ne4 and 16.Ne4, two knights parked on e4 en prise, and I took both of them.", true],
  ["G5-2", 5, "reaction", 9, "Ng1 and both bishops are still asleep at home, and that's four games running with a development problem.", true],
  ["G5-3", 5, "reaction", 17, "Second dropped pawn after game one's 13.dxe6.", true],
  ["G6-1", 6, "intro", 0, "Game six, and I'm still thinking about last game, when 5.Nb3 sent that knight out for another lap while your g1 knight and both bishops never left the house.", true],
  ["G6-2", 6, "intro", 0, "You've also reached move ten without castling three times now, so here's my question: can your pieces get out and your king get safe before I start collecting?", false, 'four times: games 2, 3, 4 and 5'],
  ["G6-3", 6, "reaction", 3, "2.h4 again, just like last game?", true],
  ["G6-4", 6, "reaction", 9, "The c3 knight goes on another lap, just like 5.Nb3 last game, while g1, c1 and f1 still haven't left home.", true],
  ["G6-5", 6, "reaction", 19, "That's the fourth time you've given up castling with a king step, and my d5 knight and e5 pawn already hit your king's neighborhood.", true],
  ["G6-6", 6, "reaction", 31, "Fourth dropped pawn across our games.", true],
  ["G6-7", 6, "reaction", 39, "Fourteenth quiet drift in our games.", false, "above five (#84: every count form)"],
  ["G7-1", 7, "intro", 0, "Game seven, and I've got a confession: I've seen 2.h4 from you two games in a row now, last game and two games ago, and both times it cost you before we'd even left the opening.", true],
  ["G7-2", 7, "reaction", 19, "Ke2, again?", true],
  ["G7-3", 7, "reaction", 19, "I was braced for Bxd6, and instead your king walks to e2 on move ten, exactly like last game.", true],
  ["G7-4", 7, "reaction", 19, "That's the fifth time in five games you've given up castling.", true],
  ["G7-5", 7, "reaction", 33, "I had you down for Qb3, and instead it's last game's 16.g4 all over again, pawn hanging to my f5-pawn.", true],
  ["G7-6", 7, "review", 44, "Then 17.g4 walked into my f-pawn exactly like 16.g4 did last game, so that pawn is going to need a permission slip from now on.", true],
  ["G8-1", 8, "intro", 0, "Game eight, and I'm still waiting to see whether you open with 2.h4, which you played last game, two games ago and three games ago, and it cost you every time.", true],
  ["G8-W1", 8, "reaction", 7, "Third time you've moved the same piece twice like this.", true, 'withheld on "twice", which describes the move: 5.Nb3 (game 5), 11.Ne4 (game 6), 4.Ng5'],
  ["G8-2", 8, "reaction", 15, "Sixth dropped pawn across our games.", false, 'above five: no exact count (#77)'],
  ["G8-3", 8, "reaction", 19, "Three games running, 10.Ke2, same as last game and two games ago.", true],
  ["G8-4", 8, "reaction", 19, "That's the sixth time you've given up castling, with both bishops still at home on c1 and f1.", false, 'above five: no exact count (#77)'],
  ["G9-1", 9, "intro", 0, "Game nine, and I've got my notes: you've opened with 2.h4 last game and two games ago, so I'm curious whether that h-pawn goes for a walk again.", true],
  ["G9-2", 9, "intro", 0, "I'm watching for one thing tonight: whether your king is castled before move ten, because last game it wasn't, and I made you pay attention to that.", true],
  ["G9-3", 9, "reaction", 11, "That's the fourth time you've moved the same piece again, like 4.Ng5 last game.", true],
  ["G9-4", 9, "reaction", 15, "That's the seventh pawn you've dropped across our games.", false, 'above five: no exact count (#77)'],
  ["G9-5", 9, "reaction", 19, "Ah, the walking king, again.", true],
  ["G9-6", 9, "reaction", 19, "I was braced for Bd2, but 10.Ke2 is the exact move you played in this spot last game, two games ago, and three games ago.", true],
  ["G9-7", 9, "reaction", 19, "Seventh time you've given up castling.", false, 'above five: no exact count (#77)'],
  ["G9-8", 9, "reaction", 25, "There's the h-pawn again, right on my list.", true],
  ["G9-9", 9, "reaction", 25, "That's the ninth pawn you've offered me.", false, 'the 8th pawn: 9.h5 dropped the same b4 pawn as 8.b4'],
  ["G9-10", 9, "review", 44, "The 10.Ke2 walk, the sixth time you've reached move ten uncastled, is why you had to fight back at all.", false, 'the 8th: games 2-9'],
  ["G10-1", 10, "intro", 0, "Game ten, and I've got the scouting report: 2.h4 last game, 2.h4 two games ago, 2.h4 three games ago.", true],
  ["G10-3", 10, "reaction", 7, "Fifth time you've moved the same piece again.", true],
  ["G10-4", 10, "reaction", 11, "That's the tenth pawn you've dropped across our games.", false, 'the 9th pawn: the b4 pawn counted twice'],
  ["G10-5", 10, "reaction", 17, "Four straight games it was 10.Ke2, so I'll admit I didn't see this one coming.", true],
  ["G10-6", 10, "reaction", 17, "That's the eighth time you've given up castling, and your e5 pawn still leans on a knight I've pinned to your queen.", false, 'above five: no exact count (#77)'],
  ["G10-7", 10, "reaction", 19, "That's the seventh time you've reached move ten uncastled.", false, 'the 9th: games 2-9 and now'],
  ["G10-8", 10, "reaction", 25, "That's the eleventh pawn you've dropped.", false, 'the 9th pawn: 13.Bd2 dropped the e5 pawn 6.e5 already had'],
  // G10-9 ("the third time you've ignored a threat") is right on the board but not replayable: the live missed_threat
  // tag of 19.Kb3 was dropped by the deep search, so the stored history holds two, and the line fails on replay
  // ["G10-9", 10, "reaction", 37, "Your king is hiking while my knight's jump to f3 is still sitting right there, and that's the third time you've ignored a threat, after 9.h5 last game.", true],
  ["G10-10", 10, "review", 56, "But 9.Kd2 was your king going for a stroll yet again, and 17.Nf3 handed me g4 on a plate.", true],
];
// Arbiter's fixtures from #67, and the right form of each wrong line
const RUN6_MORE = [
  ['67-g10-19-false', 10, 'reaction', 19, "That's the seventh time you've reached move ten uncastled.", false, 'the 9th'],
  ['67-g10-19-true', 10, 'reaction', 19, "That's the ninth time you've reached move ten uncastled.", false, 'games 2-9 and now; above five: no exact count (#77)'],
  ['67-g10-25-false', 10, 'reaction', 25, "That's the eleventh pawn you've dropped.", false, 'the 9th pawn'],
  ['67-g10-25-times', 10, 'reaction', 25, "That's the eleventh time you've dropped a pawn.", false, '11 dropped_pawn moves; above five: no exact count (#77)'],
  ['67-g10-25-pawn', 10, 'reaction', 25, "That's the ninth pawn you've dropped.", false, '9 pawns; above five: no exact count (#77)'],
  ['67-g06-0-false', 6, 'intro', 0, 'You have reached move ten without castling three times.', false, 'four times'],
  ['67-g06-0-true', 6, 'intro', 0, "You've also reached move ten without castling four times now.", true, 'games 2, 3, 4 and 5'],
  ['G9-9-true', 9, 'reaction', 25, "That's the eighth pawn you've offered me.", false, 'b4 counted once; above five: no exact count (#77)'],
  ['G9-10-true', 9, 'review', 44, 'The 10.Ke2 walk, the eighth time you\'ve reached move ten uncastled.', false, 'games 2-9; above five: no exact count (#77)'],
  ['G10-4-true', 10, 'reaction', 11, "That's the ninth pawn you've dropped across our games.", false, '9 pawns; above five: no exact count (#77)'],
  ['G10-4-times', 10, 'reaction', 11, "That's the tenth time you've dropped a pawn across our games.", false, '10 dropped_pawn moves; above five: no exact count (#77)'],
  ['G6-6-false', 6, 'reaction', 31, 'Fifth dropped pawn across our games.', false, 'the fourth'],
  ['G8-W1-false', 8, 'reaction', 7, "Fourth time you've moved the same piece twice like this.", false, 'the third'],
];
test(`callbacks from the 10-game run on 8409103 (#67): ${RUN6.length} lines, ${RUN6_MORE.length} counterparts`, () => {
  const wrong = [];
  for (const [id, gi, kind, ply, s, truth, why] of [...RUN6, ...RUN6_MORE]) {
    const v = verifyText(s, cb6(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  ${id} G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

test('the CALLBACKS facts count a pawn left hanging over several moves once, and move ten uncastled from the moves', () => {
  const factsAt = (gi, ply) => { const cur = G6[gi - 1], hm = cur.humanMoves.find((h) => h.ply === ply); return callbackFacts(G6.slice(0, gi - 1), cur, { ply, tags: hm.tags, san: hm.san, label: hm.label }); };
  const at = (gi, ply) => callbacksText(factsAt(gi, ply));
  // the facts keep the exact counts: eleven times, nine pawns
  const dp = factsAt(10, 25).habits.find((h) => h.tag === 'dropped_pawn');
  assert.equal(dp.total, 11);
  assert.equal(distinctPieces([...dp.instances, dp.liveOne]).first, 9);
  // #77: the block gives no number above five
  const p = at(10, 25);
  assert.match(p, /- Dropped a pawn: this move is another one; more than 5 times so far/);
  assert.doesNotMatch(p, /eleventh|ninth pawn|9 pawns/);
  assert.match(p, /By the pawn dropped[^:]*: more than 5 pawns\./);
  assert.match(p, /last game \(game 9\): 9\.h5 — [^\n]*still the same one as before/);
  assert.equal(factsAt(10, 19).uncastled.total, 9);
  const u = at(10, 19);
  assert.match(u, /Reached move 10 without having castled[^:]*: this move makes it another game; more than 5 games \(this game, now, game 9, game 8, game 7, game 6, game 5, game 4, game 3, game 2\)\. Give no number/);
  assert.doesNotMatch(u, /: uncastled at move 10:/, 'the tag kind is labelled for what it is');
});

test('number words: hyphenated ordinals and cardinals past twelve', () => {
  for (const [w, n] of [['thirty-third', 33], ['twenty-first', 21], ['twentieth', 20], ['seventeenth', 17], ['twenty-nine', 29], ['twenty nine', 29], ['thirty-one', 31], ['28th', 28], ['third', 3]]) assert.equal(numOf(w), n, w);
  // "thirty-fourth time" is the 34th, not the fourth: at game 17 dropped_pawn happened to total 3 (33 before #72 tagged
  // game 14's 9.Ne5)
  // (#77: shown only up to five, so the count is withheld, but as the thirty-fourth: the token is the whole number)
  const v = verifyText("That's the thirty-fourth time across our games, and seventeen of them were bishops.", cb5(17, 'reaction', 13));
  assert.ok(v.checked.some((c) => c.kind === 'count' && c.token === 'thirty-fourth time' && !c.ok && /above 5/.test(c.why)), JSON.stringify(v.checked));
  assert.equal(callbackFacts(G5.slice(0, 16), G5[16], { ply: 13, ...(({ tags, san, label }) => ({ tags, san, label }))(G5[16].humanMoves.find((h) => h.ply === 13)) }).habits.find((h) => h.tag === 'hung_piece').total, 34);
  // read as "third" this passed on the dropped-pawn total of 3; it is the 23rd, and the total is 34 (33 before #72)
  assert.equal(verifyText("That's the twenty-third time across our games something's been left en prise.", cb5(17, 'reaction', 13)).ok, false);
  assert.equal(verifyText("That's the thirty-third time across our games something's been left en prise.", cb5(17, 'reaction', 13)).ok, false, 'the thirty-fourth');
});

test('the CALLBACKS facts count the piece left en prise and give each kind as a labelled subtotal', () => {
  const factsAt = (ply) => { const hm = G5[14].humanMoves.find((h) => h.ply === ply); return callbackFacts(G5.slice(0, 14), G5[14], { ply, tags: hm.tags, san: hm.san, label: hm.label }); };
  const at = (ply) => callbacksText(factsAt(ply));
  const hp = factsAt(13).habits.find((h) => h.tag === 'hung_piece');
  assert.equal(hp.total, 30, '#72: 9.Ne5 in game 14 left the knight en prise too');
  assert.equal(distinctPieces([...hp.instances, hp.liveOne], 'queen').pieces, 7);
  const q = at(13);
  assert.doesNotMatch(q, /thirtieth|7 queens/, '#77: no number above five');
  assert.match(q, /By the piece left en prise[^:]*: [^\n]*\bmore than 5 queens\b/);
  assert.match(q, /6\.Qg3 — [^\n]*\[the rook left en prise; the move was a queen move\]/);
  const d = at(19);
  assert.match(d.split('\n')[0], /^- Development problem: this move is another one; more than 5 times/, 'the habit of the move reacted to comes first');
  assert.match(d, /By kind \(each is a subtotal of the total above, not the total[^)]*\), counting this one: two or more minor pieces at home and uncastled at move 10: four times; early queen move: twice; same piece moved again: twice\./);
  // the pieces at home are named, not scrubbed as unplayed moves
  assert.match(d, /10\.a3 — By move 10: the b1 knight, the c1 bishop, the f1 bishop undeveloped/);
});

// The scouting report after game 17 (6c04da2): "especially the queen" and "the queen was the usual victim", when 17 of
// the 33 hung pieces were bishops and 8 queens. "Usually" / "most often" claims about a piece come from the counts.
import { fixEmphasis } from '../server/report.js';
import { reportInput, topPieces } from '../server/profile.js';
test('the scouting report names the piece most often left en prise, from the counts', () => {
  const profile = buildProfile(null, G5);
  assert.deepEqual(topPieces(profile), ['bishop']);
  assert.match(reportInput(profile), /Left a piece en prise[^\n]*\n\s+by piece left en prise[^:]*: bishop 17, [^\n]*queen 8[^\n]*; most often: bishop/);
  const report = {
    summary: 'Seventeen games, all as White, all lost, and the story is very consistent: you defend well when you can see the threat, but you keep putting your own pieces, especially the queen, on squares where they can simply be taken. The opening is where the damage happens.',
    confidenceNote: '', strengths: [], conceptApplication: [], dropped: [],
    weaknesses: [{ text: 'The queen keeps landing on squares where it can just be captured, like 8.Qd3, 7.Qa6, 16.Qb3 and 16.Qg4.' }],
    focus: [{ area: 'Blunder check on your own landing square', why: 'Hung pieces happened 33 times and the queen was the usual victim. You already scan my threats well.', drill: "Before you release any move, especially a queen move, name every enemy piece that can capture on the destination square." }],
  };
  fixEmphasis(report, profile);
  assert.match(report.summary, /your own pieces, especially the bishop, on squares where they can simply be taken\. The opening is where/);
  assert.equal(report.focus[0].why, 'Hung pieces happened 33 times and the bishop was the usual victim. You already scan my threats well.');
  // not a claim about which piece is hung most: left as written
  assert.match(report.focus[0].drill, /especially a queen move/);
  assert.match(report.weaknesses[0].text, /^The queen keeps landing/);
  assert.equal(report.dropped.length, 2);
  assert.match(report.dropped[0], /"queen" → "bishop" \(pieces left en prise: bishop 17/);
  // a right emphasis stays
  const ok = { summary: 'You hang pieces, mostly bishops.', confidenceNote: '', strengths: [], weaknesses: [], conceptApplication: [], focus: [], dropped: [] };
  fixEmphasis(ok, profile);
  assert.equal(ok.summary, 'You hang pieces, mostly bishops.');
  assert.deepEqual(ok.dropped, []);
});

// #69 (Arbiter, OpenRouter round 3 on f12c6f1): three kinds of claim were never checked, and four false lines were
// shown. Each false line from the report is withheld in the context the app built for it, and a true line of the
// same form in the same position is shown.
test('#69: owned moves, capitalized pawn moves, material sizes and "hangs to" are checked both ways', () => {
  const ctx = (id) => ctxOf(cases.find((x) => x.id === id));
  const v = (s, c) => verifyText(s, c);
  const ok = (s, c) => v(s, c).ok;
  const line = (id) => cases.find((x) => x.id === id).sentence;
  // 1. "my Ne6": Voss is Black; only White's Nf4 reaches e6. Black's f7 knight reaches g5, d6, e5 and h6.
  const ne6 = ctx('f12c6f1h-g1-my-ne6-idea');
  assert.equal(ok(line('f12c6f1h-g1-my-ne6-idea'), ne6), false);
  assert.ok(v(line('f12c6f1h-g1-my-ne6-idea'), ne6).bad.includes('Ne6'));
  assert.equal(ok("Bc4, and it's fine, but it doesn't stop your Ne6 idea.", ne6), true);
  assert.equal(ok("Bc4, and it's fine, but it doesn't stop my Nd6 idea.", ne6), true);
  assert.equal(ok("Bc4, and it's fine, but it doesn't stop your Nd6 idea.", ne6), false);
  assert.equal(ok('Ne6 is coming.', ne6), true, 'no owner named: either side');
  // a piece that stands there belongs to the side named
  assert.equal(ok('My Qf6 is staying put.', ne6), true);
  assert.equal(ok('Your Qf6 is staying put.', ne6), false);
  // played moves keep their side
  assert.equal(ok('My Bc4 is not the problem here.', ne6), false);
  assert.equal(ok('Your Bc4 is not the problem here.', ne6), true);
  // 2. capitalized pawn moves are read as pawn moves and checked
  const fx = ctx('true-f12c6f1h-g1-fxg3-capitalized');
  assert.equal(ok(line('true-f12c6f1h-g1-fxg3-capitalized'), fx), true);
  assert.ok(v(line('true-f12c6f1h-g1-fxg3-capitalized'), fx).checked.some((c) => c.token === 'Fxg3' && c.ok));
  assert.equal(ok('Fxg2, the move I was dreading.', fx), false, 'no f-pawn takes on g2');
  assert.equal(ok('Exd5, the move I was dreading.', fx), false);
  assert.equal(ok('Bxg3, the move I was dreading.', fx), false, 'B before a capture is a bishop: no bishop takes g3');
  const hx = ctx('true-f12c6f1h-g1-hxg3-capitalized');
  assert.equal(ok(line('true-f12c6f1h-g1-hxg3-capitalized'), hx), true);
  assert.equal(ok('Gxh3 grabs the pawn.', hx), false);
  // "B3, a quiet move": b3 is legal for White after 25...hxg3 26.Bc4 (Black to move, so also as White's next move)
  const b3 = { ...ne6, fens: ['5r1k/1bpp1npp/1p3q2/p6R/P1B2N2/2P1r1p1/1P4P1/5RK1 w - - 1 26'] };
  assert.equal(ok('B3, a quiet move.', b3), true);
  assert.equal(ok('B5, a quiet move.', b3), false);
  // 3a. material size and side: Voss (Black) was 25 up at the end of G1
  const g1 = ctx('f12c6f1h-g1-you-were-25-up');
  assert.equal(ok(line('f12c6f1h-g1-you-were-25-up'), g1), false);
  assert.equal(ok('I was a clean 25 pawns up before the mate, so this one was never close.', g1), true);
  assert.equal(ok("I'm a clean 25 pawns up.", g1), true);
  assert.equal(ok("I'm a clean 30 pawns up.", g1), false);
  const eight = ctx('true-f12c6f1h-g1-eight-pawns-up');
  assert.equal(ok(line('true-f12c6f1h-g1-eight-pawns-up'), eight), true);
  assert.equal(ok("I'm still a clean seven pawns up.", eight), false, '+8 after 23.fxg3: below nine pawns the count is exact');
  assert.equal(ok("You're still a clean eight pawns up.", eight), false);
  // 3b. "N pieces' worth": +3 is one piece's worth, not three
  const worth = ctx('f12c6f1s-g2-three-pieces-worth');
  assert.equal(ok(line('f12c6f1s-g2-three-pieces-worth'), worth), false);
  assert.equal(ok("Pawn recaptured, and the structure is ugly, but I'm a piece's worth of comfortable.", worth), true);
  assert.equal(ok("You're a piece's worth of comfortable.", worth), false);
  // 3c. "X hangs (to Y)": attacked once by e5 and defended by Kg4 and Be3, f4 does not hang
  const f4 = ctx('f12c6f1s-g2-f4-hangs-to-e5');
  assert.equal(ok(line('f12c6f1s-g2-f4-hangs-to-e5'), f4), false);
  assert.equal(ok('Your f4 pawn hangs.', f4), false);
  assert.equal(ok('Your f4 pawn is hanging.', f4), false);
  assert.equal(ok('Kg4 walks into my king zone, and your f4 pawn is attacked twice and defended twice.', f4), true);
  assert.equal(ok('Kg4 walks into my king zone, and your c5 pawn still hangs to my bishop.', f4), false, 'Be3 defends c5');
  // after 40.Bc3 the c5 pawn is attacked by Kd5 and Be7 and undefended; e5 is defended by Bc3
  const c5 = ctx('true-f12c6f1s-g2-c5-still-hanging');
  assert.equal(ok(line('true-f12c6f1s-g2-c5-still-hanging'), c5), true);
  assert.equal(ok('Bc3 dodges my king, but your c5 pawn still hangs to my bishop.', c5), true);
  assert.equal(ok('Bc3 dodges my king, but your c5 pawn still hangs to e7.', c5), true);
  assert.equal(ok('Bc3 dodges my king, but your c5 pawn still hangs to my king.', c5), true);
  assert.equal(ok('Bc3 dodges my king, but your c5 pawn still hangs to my knight.', c5), false, 'Black has no knight');
  assert.equal(ok('Bc3 dodges my king, but your e5 pawn hangs.', c5), false, 'Bc3 defends e5');
  assert.equal(ok('Bc3 dodges my king, but your e5 pawn is hanging.', c5), false);
  assert.equal(ok('If you push, your f4 pawn hangs.', f4), true, 'a conditional is about another position');
  // one move later the e5 pawn takes on f4 only after it is attacked twice: "e5 hits f4" stays true
  assert.equal(ok(line('true-f12c6f1s-g2-e5-hits-f4'), ctx('true-f12c6f1s-g2-e5-hits-f4')), true);
});

import { retagGame, tagHumanMove, hungPieces } from '../server/chess/analysis.js';
import { leftEnPrise } from '../server/chess/motifs.js';

// Arbiter's 10-game stateless run on d86be23 (games 1-4 imported, 5-10 played; issues #72-#75).
// #72: game 5's 11.Bh6 left the bishop to gxh6 (559 cp) but got no hung_piece tag, because the engine's top reply was
// 11...d3, so 19 of 47 shown callbacks ("the eighth time" ... "the twenty-first time") were one short by the board. A
// piece left en prise is now tagged whether or not taking it is the top reply, and stored games get the tag on load.
const G7 = gamesOf('d86be23');
const PROFILE7 = {};
const cb7 = (gi, kind, ply) => cb5(gi, kind, ply, G7, PROFILE7);
const RUN7 = [
  // [id, game, kind, ply, sentence, truth, why]; G5-2 (vague) left out
  ['G5-1', 5, 'intro', 0, 'Game five, and last game you parked a knight on e4 with 8.Ne4 and I said thank you with 8...dxe4.', true],
  ['G5-3', 5, 'intro', 0, "And for the record, you've reached move ten uncastled in all four games.", true],
  ['G5-4', 5, 'reaction', 9, "That's the eighth aimless quiet move across our games.", false, 'above five: no exact count (#77)'],
  ['G5-5', 5, 'reaction', 11, "That's the fourth time in our games you've dropped a pawn.", true],
  ['G5-6', 5, 'reaction', 13, "That's the fifth time you've dropped a pawn on me.", true],
  ['G5-7', 5, 'reaction', 19, 'Still, move ten uncastled for the fifth game running, with both bishops at home.', true],
  ['G5-8', 5, 'reaction', 21, 'Three games ago you played 16.Bh6 too.', true],
  ['G5-9', 5, 'reaction', 23, "That's the eighth time across our games you've left a piece en prise.", false, 'the 9th: 11.Bh6 left the bishop en prise too'],
  ['G5-10', 5, 'reaction', 37, 'Ninth aimless quiet move across our games.', false, 'above five (#84: every count form)'],
  ['G6-1', 6, 'intro', 0, "Game six, and you're on White again.", true],
  ['G6-2', 6, 'intro', 0, "Last game your 7.Ra2 left the d4 pawn hanging and I took it with 7...exd4, so tonight I'm watching every pawn you leave behind.", true],
  ['G6-3', 6, 'intro', 0, "Fair warning: you've reached move ten uncastled in all five games, so tuck that king in early or I'm coming for it.", true],
  ['G6-4', 6, 'reaction', 11, "That's the ninth time across six games you've left a piece en prise.", false, 'the 10th'],
  ['G6-5', 6, 'reaction', 13, "Tenth time you've left a piece en prise, so before every move, ask: what did their last move threaten?", false, 'the 11th'],
  ['G6-6', 6, 'reaction', 15, "You saved e4 and left that e3 bishop under my d4 pawn for the third move running, the eleventh time you've left a piece en prise.", false, 'the 12th'],
  ['G6-7', 6, 'reaction', 17, "That's the twelfth time you've left a piece en prise.", false, 'the 13th'],
  ['G6-8', 6, 'reaction', 23, "Didn't see that coming, and that's the thirteenth time you've left a piece en prise, under my d4 pawn again.", false, 'the 14th'],
  ['G6-9', 6, 'reaction', 27, "That's the sixth time you've dropped a pawn, and your king's still on e1.", false, 'above five: no exact count (#77)'],
  ['G6-10', 6, 'review', 44, 'You defend loud threats beautifully, and 13.fxe3 and 15.O-O were both spot on, but the quiet hanging piece is still your nemesis, thirteen times now across six games.', false, '14'],
  ['G7-1', 7, 'intro', 0, "Game seven, and I'll be honest: last game your bishop sat on e3 for four straight moves begging to be taken, and I finally obliged with 12...dxe3.", true],
  ['G7-2', 7, 'intro', 0, 'That\'s the thirteenth time across our games something got left hanging, so tonight before every move I want you asking one question, "what can take what I just left behind?", and if you don\'t, I\'m collecting.', false, 'the 14th piece (20th with dropped pawns)'],
  ['G7-3', 7, 'reaction', 9, "I was ready for Nc3 guarding it; instead that's the eighth time you've left a pawn hanging across our games.", false, 'above five: no exact count (#77)'],
  ['G7-4', 7, 'reaction', 11, "That's the sixth time in our games you've ignored a threat that still worked.", false, 'above five: no exact count (#77)'],
  ['G7-5', 7, 'reaction', 23, "Fourteenth time you've left something en prise: before landing anywhere, check which enemy pawns cover that square.", false, 'the 15th'],
  ['G7-6', 7, 'reaction', 27, "But your c4 knight is still parked next to my b5 pawn, third move running, and that's the sixteenth time something's been left en prise.", false, 'the 17th'],
  ['G7-7', 7, 'reaction', 33, "That's the seventeenth time something's been left en prise, and the first rook.", false, 'the 18th'],
  ['G7-8', 7, 'review', 44, "That's seventeen times across our seven games that something's been left en prise, so the sweep of your own pieces before every move is the whole homework.", false, '18'],
  ['G7-9', 7, 'reaction', 19, "Seventh straight game uncastled at move ten, but e3's defended.", false, 'above five: no exact count (#77)'],
  ['G8-1', 8, 'intro', 0, 'Game eight, and last game 17.g4 left your rook on h2 hanging, so I took it with 17...Qxh2.', true],
  ['G8-2', 8, 'intro', 0, "That's seventeen times across all seven games you've left something en prise, so before every move I'm watching whether you ask one question: what can Black capture right now?", false, '18'],
  ['G8-3', 8, 'reaction', 17, 'Seven straight games reaching move ten uncastled.', false, 'true count, but above five (#84: every count form)'],
  ['G8-4', 8, 'reaction', 27, "Eighteenth time you've left something en prise.", false, 'the 19th'],
  ['G8-5', 8, 'review', 44, "That's the eighteenth time across our games that something's been left hanging, so this week you're doing one thing: before you let go of a piece, ask what attacks its new square and what defends it.", false, 'the 19th'],
  ['G9-1', 9, 'intro', 0, "Game nine, and last game your bishop walked to b2 on move 14 and I took it with 14...Bxb2, the eighteenth time across our games you've left something en prise.", false, 'the 19th'],
  ['G9-2', 9, 'reaction', 13, "That's the twelfth quiet drift across our games: when a pawn's been taken, take back first.", false, 'above five: no exact count (#77)'],
  ['G9-3', 9, 'reaction', 15, "Thirteenth aimless quiet move across our games: when material's missing, go get it back first.", false, 'above five (#84: every count form)'],
  ['G9-4', 9, 'reaction', 17, "That's the sixth pawn weakness you've built against me.", false, 'above five: no exact count (#77)'],
  ['G9-5', 9, 'reaction', 19, "But it's move ten, your b1 knight and c1 bishop are still asleep, and you're uncastled for the ninth game straight.", false, 'above five: no exact count (#77)'],
  ['G9-6', 9, 'reaction', 21, "That's the nineteenth time across our games something's been left en prise.", false, 'the 20th'],
  ['G9-7', 9, 'reaction', 23, "That's the twentieth time something's been left en prise.", false, 'the 21st'],
  ['G9-8', 9, 'reaction', 41, 'Sixteenth quiet drift, and your b1 rook is still ignoring my loose b7 pawn.', false, 'above five (#84: every count form)'],
  ['G9-W2', 9, 'review', 44, "That's twenty pieces left hanging across our nine games, so we're installing a blunder check before every move, and you're castling before move ten for once.", false, '14 different pieces'],
  ['G10-1', 10, 'intro', 0, "Game ten, and I'm keeping count: last game 12.Bf3 left your knight on g5 en prise and I took it with 12...hxg5, the fourteenth different piece you've hung me across nine games.", false, 'true count, but above five (#84)'],
  ['G10-2', 10, 'intro', 0, "I'm watching every square you leave unguarded and whether you've castled by move ten, because you haven't managed that once in nine tries.", true],
  ['G10-3', 10, 'reaction', 9, "That's the fifteenth different piece you've hung me in ten games.", false, 'true count, but above five (#84)'],
  ['G10-4', 10, 'reaction', 29, "But my c5 pawn just takes first, and that's the twelfth time you've dropped a pawn, b4 again like two games ago.", false, 'above five: no exact count (#77)'],
  ['G10-5', 10, 'review', 48, "I'll take the win, but let's be honest: 5.Ba6 was a gift, and that's the twenty-first time you've left a piece en prise against me.", false, 'the 22nd'],
];
// the count each wrong line should have said, by the board
const RUN7_MORE = [
  ['G5-9-true', 5, 'reaction', 23, "That's the ninth time across our games you've left a piece en prise.", false, '7 before game 5, 11.Bh6, 12.Qd1; above five: no exact count (#77)'],
  ['G6-4-true', 6, 'reaction', 11, "That's the tenth time across six games you've left a piece en prise.", false, 'above five: no exact count (#77)'],
  ['G6-5-true', 6, 'reaction', 13, "Eleventh time you've left a piece en prise, so before every move, ask: what did their last move threaten?", false, 'above five: no exact count (#77)'],
  ['G6-6-true', 6, 'reaction', 15, "You saved e4 and left that e3 bishop under my d4 pawn for the third move running, the twelfth time you've left a piece en prise.", false, 'above five: no exact count (#77)'],
  ['G6-7-true', 6, 'reaction', 17, "That's the thirteenth time you've left a piece en prise.", false, 'above five: no exact count (#77)'],
  ['G6-8-true', 6, 'reaction', 23, "Didn't see that coming, and that's the fourteenth time you've left a piece en prise, under my d4 pawn again.", false, 'above five: no exact count (#77)'],
  ['G6-10-true', 6, 'review', 44, 'The quiet hanging piece is still your nemesis, fourteen times now across six games.', false, 'above five: no exact count (#77)'],
  ['G7-5-true', 7, 'reaction', 23, "Fifteenth time you've left something en prise: before landing anywhere, check which enemy pawns cover that square.", false, 'above five: no exact count (#77)'],
  ['G7-6-true', 7, 'reaction', 27, "But your c4 knight is still parked next to my b5 pawn, third move running, and that's the seventeenth time something's been left en prise.", false, 'above five: no exact count (#77)'],
  ['G7-7-true', 7, 'reaction', 33, "That's the eighteenth time something's been left en prise, and the first rook.", false, 'above five: no exact count (#77)'],
  ['G7-8-true', 7, 'review', 44, "That's eighteen times across our seven games that something's been left en prise.", false, 'above five: no exact count (#77)'],
  ['G8-2-true', 8, 'intro', 0, "That's eighteen times across all seven games you've left something en prise.", false, 'above five: no exact count (#77)'],
  ['G8-4-true', 8, 'reaction', 27, "Nineteenth time you've left something en prise.", false, 'above five: no exact count (#77)'],
  ['G8-5-true', 8, 'review', 44, "That's the nineteenth time across our games that something's been left hanging.", false, 'above five: no exact count (#77)'],
  ['G9-1-true', 9, 'intro', 0, "Game nine, and last game your bishop walked to b2 on move 14 and I took it with 14...Bxb2, the nineteenth time across our games you've left something en prise.", false, 'above five: no exact count (#77)'],
  ['G9-6-true', 9, 'reaction', 21, "That's the twentieth time across our games something's been left en prise.", false, 'above five: no exact count (#77)'],
  ['G9-7-true', 9, 'reaction', 23, "That's the twenty-first time something's been left en prise.", false, 'above five: no exact count (#77)'],
  ['G10-5-true', 10, 'review', 48, "I'll take the win, but let's be honest: 5.Ba6 was a gift, and that's the twenty-second time you've left a piece en prise against me.", false, 'above five: no exact count (#77)'],
  // the same bishop: 11.Bh6 and 12.Qd1 are two times but one piece
  ['G10-1-pieces', 10, 'intro', 0, "That's fourteen different pieces you've hung across nine games.", false, 'true count, but above five (#84)'],
];
test(`callbacks from the 10-game run on d86be23 (#72): ${RUN7.length} lines, ${RUN7_MORE.length} counterparts`, () => {
  const wrong = [];
  for (const [id, gi, kind, ply, s, truth, why] of [...RUN7, ...RUN7_MORE]) {
    const v = verifyText(s, cb7(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  ${id} G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

test('#72: a piece left en prise is tagged when taking it is not the engine\'s top reply, also in a game stored before', () => {
  const g5 = G7[4];
  const bh6 = g5.humanMoves.find((h) => h.ply === 21);
  assert.deepEqual(bh6.tags, [], 'stored without the tag');
  const re = retagGame(g5).humanMoves.find((h) => h.ply === 21);
  assert.deepEqual(re.tags.map((t) => t.tag), ['hung_piece']);
  assert.match(re.tags[0].detail, /^11\.Bh6 left the bishop on h6 en prise; gxh6 wins it$/);
  // the only move of the ten games that was missing its tag
  const added = G7.flatMap((g) => retagGame(g).humanMoves.filter((h, k) => h !== g.humanMoves[k]).map((h) => `${g.id} ${h.label}`));
  assert.deepEqual(added, ['g_20261216164734_1b2b61d2 11.Bh6']);
  // the facts count it: 12.Qd1 is the ninth time, and the bishop is the same piece
  const hm = g5.humanMoves.find((h) => h.ply === 23);
  const f = callbackFacts(G7.slice(0, 4), g5, { ply: 23, tags: hm.tags, san: hm.san, label: hm.label });
  const h = f.habits.find((x) => x.tag === 'hung_piece');
  assert.equal(h.total, 9);
  assert.equal(distinctPieces([...h.instances, h.liveOne]).first, 8);
  const text = callbacksText(f);
  assert.match(text, /- Left a piece en prise: this move is another one; more than 5 times/, '#77: no number above five');
  assert.match(text, /earlier this game: 11\.Bh6 — 11\.Bh6 left the bishop on h6 en prise \(gxh6 would win it\)/, 'not the engine\'s best reply');
  // the scouting report counts it too
  assert.equal(buildProfile(null, G7.slice(0, 5)).tags.find((t) => t.tag === 'hung_piece').count, 9);
  // a live move gets the same tag from the position (tagHumanMove), whatever the engine's top reply
  const ctx = { move: { captured: null, tags: ['quiet'], piece: 'b' }, cls: { cpLoss: 559, classification: 'blunder', onlyMoveGap: 0 }, bestCp: 0, playedCp: -559,
    bestSan: 'Nc3', aiReply: { san: 'd3', sans: ['d3'], capturedValue: 0, motifs: [] }, phase: 'opening', humanFullmove: 11, label: '11.Bh6', isBest: false,
    pawnsBefore: { isolated: [], backward: [], doubled: [], passed: [] }, pawnsAfter: { isolated: [], backward: [], doubled: [], passed: [] }, undevelopedAfter: [], castled: false,
    leftEnPrise: leftEnPrise(bh6.fenBefore, 'Bh6') };
  assert.deepEqual(tagHumanMove(ctx).filter((t) => t.tag === 'hung_piece').map((t) => t.detail), ['11.Bh6 left the bishop on h6 en prise; gxh6 wins it']);
  assert.deepEqual(tagHumanMove({ ...ctx, cls: { ...ctx.cls, cpLoss: 120 } }).filter((t) => t.tag === 'hung_piece'), [], 'not a hung piece below its loss');
});

// #73 and #74: Arbiter's hanging probes on d86be23 (game 5: the d4 pawn hung on 6.Qe2 and 7.Ra2 and went to 7...exd4,
// the h6 bishop hung on 11.Bh6 and 12.Qd1 and went to 12...gxh6; game 6: the e3 bishop hung on moves 6-9 and 12 and
// went to 12...dxe3). Past tense about this game is checked in the positions of this game, not the one before the
// move; about an earlier game in that game's positions on record; "left X hanging" is checked like "X was hanging";
// and a defender pinned to its king or queen does not defend.
const HANG7 = [
  // [game, kind, ply, sentence, truth, why]
  [5, 'reaction', 15, 'Your d4 pawn was hanging for two moves, so I took it.', true, 'after 6.Qe2 and 7.Ra2'],
  [5, 'reaction', 15, 'Your pawn on d4 was hanging, and I collected it.', true],
  [5, 'reaction', 15, 'You left your d4 pawn hanging and I took it.', true],
  [5, 'reaction', 13, 'Your d4 pawn was hanging after Qe2, and it still is.', true, 'Nf3 is pinned to Qe2 by Bg4'],
  [5, 'reaction', 13, 'Your d4 pawn is hanging.', true, '#74: its only defender Nf3 is pinned to the queen'],
  [5, 'reaction', 23, 'Your bishop on h6 was hanging last move too.', true],
  [5, 'reaction', 23, 'Your bishop on h6 is hanging.', true],
  [5, 'reaction', 25, 'Your bishop on h6 was hanging for two moves before I took it.', true],
  [5, 'reaction', 25, "That bishop on h6 was hanging, and now it's mine.", true],
  [5, 'reaction', 25, 'You left your bishop hanging on h6 and I took it.', true],
  [5, 'review', 44, 'On move 11 your bishop on h6 was hanging.', true],
  [5, 'review', 44, 'Your bishop on h6 was hanging for two moves.', true],
  [5, 'review', 44, 'Your d4 pawn was hanging on moves six and seven.', true],
  [5, 'review', 44, '11.Bh6 left your bishop hanging.', true],
  [5, 'reaction', 25, 'Your knight on f3 was hanging two moves ago.', false, 'never: g2 and the queen guard it'],
  [5, 'reaction', 25, 'You left your queen hanging on e2 earlier.', false, 'the queen on e2 never hung'],
  [5, 'reaction', 25, 'Your queen on e2 was hanging on move six.', false],
  [6, 'review', 44, 'Your bishop on e3 was hanging for four moves.', true],
  [6, 'review', 44, 'Your bishop on e3 was hanging on move 12.', true],
  [6, 'review', 44, 'You left your bishop hanging on e3 for four moves.', true],
  [6, 'reaction', 25, 'Your bishop on e3 was hanging, so I took it.', true],
  // earlier games (game 4: 8.Ne4 left the knight to 8...dxe4; game 3: 16.Qe5 left the queen to 16...dxe5)
  [5, 'intro', 0, 'Last game your knight on e4 was hanging and I took it.', true],
  [5, 'intro', 0, 'Your knight on e4 was hanging last game.', true],
  [5, 'intro', 0, 'You left your knight hanging on e4 last game.', true],
  [5, 'intro', 0, 'In game 3 your queen on e5 was hanging.', true],
  [5, 'intro', 0, 'Two games ago your queen was hanging on e5.', true],
  [5, 'intro', 0, 'Last game you left a knight hanging on e4 with 8.Ne4.', true],
  [5, 'reaction', 5, 'Last game your knight on e4 was hanging and I took it.', true],
  [5, 'reaction', 5, 'Your knight on e4 was hanging last game.', true],
  [5, 'reaction', 5, 'You left your knight hanging on e4 last game.', true],
  [5, 'reaction', 5, 'In game 3 your queen on e5 was hanging.', true],
  [5, 'reaction', 5, 'Two games ago your queen was hanging on e5.', true],
  [5, 'reaction', 5, 'Last game your bishop on e4 was hanging.', false, 'no bishop on e4'],
  [5, 'reaction', 5, 'Your knight on c4 was hanging last game.', false],
  [5, 'reaction', 5, 'In game 3 your queen on d5 was hanging.', false],
  [5, 'intro', 0, 'Last game your bishop on e2 was hanging.', false, 'game 4: 14.Be2 never hung'],
  [5, 'intro', 0, 'You left your bishop hanging on e2 last game.', false],
  [5, 'intro', 0, 'In game 3 your bishop on e2 was hanging.', false, 'game 3: 12.Be2 never hung'],
  [5, 'intro', 0, 'Last game you left your queen hanging on c2.', false],
  [7, 'intro', 0, 'Last game your bishop on e3 was hanging for four moves.', true],
  [7, 'intro', 0, 'Last game your knight on f3 was hanging.', false],
  [7, 'intro', 0, 'Two games ago your bishop on h6 was hanging.', true],
  [7, 'intro', 0, 'Two games ago your bishop on c1 was hanging.', false],
];
test(`#73, #74: past-tense and pinned-defender hanging claims on d86be23 (${HANG7.length} probes)`, () => {
  const wrong = [];
  for (const [gi, kind, ply, s, truth, why] of HANG7) {
    const v = verifyText(s, cb7(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
  // the hanging part is checked, not passed as unchecked
  const v = verifyText('Two games ago your bishop on c1 was hanging.', cb7(7, 'intro', 0));
  assert.ok(v.checked.some((c) => /bishop on c1 was hanging/.test(c.token) && c.ok === false), JSON.stringify(v.checked));
  const w = verifyText('You left your queen hanging on e2 earlier.', cb7(5, 'reaction', 25));
  assert.ok(w.checked.some((c) => /queen hanging on e2/.test(c.token) && c.ok === false), JSON.stringify(w.checked));
  // an earlier game that is not on record cannot back the claim
  assert.equal(verifyText('Five games ago your knight on e4 was hanging.', cb7(5, 'intro', 0)).ok, false);
});

// #75: three true lines from the d86be23 run that small misreads withheld, and a false line of each form
const SMALL7 = [
  ['G7-W1', 7, 'move', 18, 'Bishop to b7 next, then I castle and lean on your center with an extra pawn in my pocket.', true, 'Black +1 after 7...Nxe4: the pawn in "my pocket" is Voss\'s'],
  ['G7-W1-false', 7, 'move', 18, 'Bishop to b7 next, then I castle and lean on your center with an extra pawn in your pocket.', false, 'White is a pawn down'],
  ['G7-W1-false2', 7, 'move', 18, 'Bishop to b7 next, then I castle with two extra pawns in my pocket.', false, '+1'],
  ['G6-W1', 6, 'move', 24, "One bishop down, and I'm already shopping for the next piece.", true, 'one of the two loose bishops taken (12...dxe3): a countdown, not a material balance'],
  ['G6-W1-false', 6, 'move', 24, "I'm one bishop down, and I'm already shopping for the next piece.", false, 'Voss is +4'],
  ['G9-W1', 9, 'review', 44, 'But that knight sat en prise on g5 for two whole moves, I passed once out of charity, and the second time I ate it with 12...hxg5.', true, '11.Ng5 and 12.Bf3; 11...O-O then 12...hxg5: this game\'s second chance, not a count across games'],
  ['G9-W1-false', 9, 'review', 44, 'But that knight sat en prise on g5 for two whole moves, I passed once out of charity, and the second time I ate it with 12...hxf5.', false, 'no 12...hxf5'],
  ['G9-W1-count', 9, 'review', 44, "That's the second time you've left something en prise across our games.", false, 'the 21st'],
];
test(`#75: small misreads on d86be23 (${SMALL7.length} lines)`, () => {
  const wrong = [];
  for (const [id, gi, kind, ply, s, truth, why] of SMALL7) {
    const v = verifyText(s, cb7(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  ${id} G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});


// #80: Arbiter's run on b82f61c showed five false lines outside callbacks and withheld three true ones. Each is here in
// the context the app built for it (game 6: 5.Ba6, 6.Qf3 and 7.Bd2 left the bishop and the queen on f3 en prise and
// the queens came off with 7...Qxd2+ 8.Nxd2 Nxf3+; game 9: 2.Nc3, then h3, a3, g3 and b4; game 12: 7.Qxd8+ Bxd8 kept
// Black's castling rights; game 7 ended with White +10), with a counterpart of each form.
const G8R = gamesOf('b82f61c');
const PROFILE8 = {};
const cb8 = (gi, kind, ply) => cb5(gi, kind, ply, G8R, PROFILE8);
const RUN8 = [
  // [id, game, kind, ply, sentence, truth, why]
  ['G6-24-m1', 6, 'move', 24, 'Next comes e6, the bishops come out, and your queen-down army runs out of things to poke at.', false, 'both queens are off; White is a bishop and pawn down'],
  ['G6-44-r1', 6, 'review', 44, '18.b4, 19.b5 and 20.bxc6 were engine-perfect, and you dragged a queen-down mess all the way back to equal.', false, 'never a queen down'],
  ['G9-5-r0', 9, 'reaction', 5, "Didn't see h3 coming; a pawn move while your knights sit home.", false, '2.Nc3 was played'],
  ['G9-19-r0', 9, 'reaction', 19, "Third flank pawn in ten moves, and your king's still on e1.", false, 'h3, a3, g3 and b4 make four'],
  ['G12-13-r0', 12, 'reaction', 13, 'Called it: queens off, and my castling rights went with my queen.', false, '7...Bxd8 keeps both castling rights'],
  ['G6-13-rW0', 6, 'reaction', 13, "But your queen on f3 is still standing next to my knight with a check available, and the bishop on a6 hasn't moved.", true, 'on a6 since 5.Ba6: "hasn\'t moved" from a square it moved to means it is still there'],
  ['G6-44-rW0', 6, 'review', 44, "Let's be honest, I won this game on moves 5 through 8, when you left the bishop on a6 hanging and then served me your queen on f3 twice.", true, '6.Qf3 and 7.Bd2 each left the queen en prise: a count in this game, from its positions'],
  ['G7-44-gW0', 7, 'review', 44, "I'll take the point, but you just resigned a position where you're up a full rook and more, with a bishop pair and two passed pawns.", true, '+10: "a full rook and more"'],
  // counterparts
  ['G6-24-piece', 6, 'move', 24, 'Next comes e6, the bishops come out, and your piece-down army runs out of things to poke at.', true, 'White -4'],
  ['G6-24-mine', 6, 'move', 24, 'My queen-down army still holds.', false, 'Black is +4'],
  ['G9-5-knight', 9, 'reaction', 5, "Didn't see h3 coming; a pawn move while your knight sits home.", true, 'the g1 knight'],
  ['G9-5-mine', 9, 'reaction', 5, 'My knights sit home.', true, 'b8 and g8'],
  ['G9-19-fourth', 9, 'reaction', 19, "Fourth flank pawn in ten moves, and your king's still on e1.", true],
  ['G9-7-second', 9, 'reaction', 7, 'Second flank pawn already.', true, 'h3, a3'],
  ['G12-23-castled', 12, 'reaction', 23, 'Your castling rights are gone now that you castled.', true, '12.O-O-O'],
  ['G12-13-yours', 12, 'reaction', 13, 'You lost your castling rights with that queen trade.', false, 'White still has both'],
  ['G6-9-a6', 6, 'reaction', 9, "The bishop on a6 hasn't moved.", false, '5.Ba6 was the move just played'],
  ['G6-44-four', 6, 'review', 44, "Let's be honest, I won this game on moves 5 through 8, when you served me your queen on f3 four times.", false],
  ['G6-44-knight', 6, 'review', 44, 'In this game you left your knight on f3 twice.', false],
  ['G7-44-three', 7, 'review', 44, "You're up three rooks and more.", false, '+10'],
  ['G7-44-two', 7, 'review', 44, "You're up two rooks and more.", true],
];
test(`#80: non-callback misreads on b82f61c (${RUN8.length} lines)`, () => {
  const wrong = [];
  for (const [id, gi, kind, ply, s, truth, why] of RUN8) {
    const v = verifyText(s, cb8(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  ${id} G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
});

// #77, #78: Arbiter's callback check on b82f61c (5 imported games, 9 played): 17 of 36 shown callbacks were wrong by the
// board, every one a running hang count built on tags that were not hangs (13.Nd2 in game 8 guarded three times;
// 12.Ng5 in game 11 naming the b5 knight; 17.Qg1 and 18.f4 in game 11, where taking the d5 bishop gains nothing; the
// d2 bishop of game 6 taken by a queen sacrifice counted as left en prise). The tags are now true to the board, and no
// exact running count above five is shown (Gambit's decision), so one wrong tag cannot spoil many lines.
const G8 = G8R;
const RUN8CB = [
  // [id, game, kind, ply, sentence, truth, why]; the 17 wrong shown callbacks
  ['G8-0-i0', 8, 'intro', 0, "Game eight, and I'm keeping a ledger: you've left a piece en prise fourteen times across six games, and ten of those were bishops, so this time I'm watching every bishop you move like it owes me money.", false, '9 bishops (7.Bd2 in game 6 was taken by a queen sacrifice); above five'],
  ['G8-19-r0', 8, 'reaction', 19, 'Bishop number eleven on my ledger, and h6 of all places, the same square I collected one from with 5...Bxh6 three games ago.', false, 'the tenth bishop; above five'],
  ['G10-0-i0', 10, 'intro', 0, "Game ten, and I've got a stat for you: you've left a piece en prise sixteen times across seven of our games, eleven of them bishops, and two games ago you parked one on h6 with 10.Bh6 and I let you off the hook.", false, '15 times, 10 bishops (13.Nd2 in game 8 no hang)'],
  ['G10-27-r0', 10, 'reaction', 27, "Number seventeen, and that's a knight on b5 my a6 pawn can simply take.", false, '#78: a bare count, the 16th; above five'],
  ['G10-44-r2', 10, 'review', -1, "That's seventeen pieces left en prise across our games now, so here's your homework: before you let go of a piece, ask if a pawn can eat it.", false, '16; above five'],
  ['G11-0-i1', 11, 'intro', 0, "Seventeen pieces hung across eight games, and I'll be watching every square you land on to see whether a pawn of mine can just eat it.", false, '16; above five'],
  ['G11-13-r2', 11, 'reaction', 13, 'Eighteenth hung piece, twelfth bishop.', false, '17th, 11th bishop; above five'],
  ['G11-23-r1', 11, 'reaction', 23, "That's the nineteenth time you've left a piece hanging.", false, 'the 18th; above five'],
  ['G11-25-r2', 11, 'reaction', 25, "That's the twentieth piece you've left hanging, the seventh knight.", false, '19th time, 6th knight; above five'],
  ['G11-27-r2', 11, 'reaction', 27, "That's hung piece number twenty-one, the thirteenth bishop.", false, '20th time, 12th bishop; above five'],
  ['G11-35-r2', 11, 'reaction', 35, "Twenty-third time something's left hanging.", false, '20 (13.Nd2, 17.Qg1, 18.f4 no hangs); above five'],
  ['G12-0-i1', 12, 'intro', 0, "Twenty-three times you've left something hanging, fourteen of them bishops, so every time one of yours lands on a square, I'll be asking if anything guards it, and you should ask that first.", false, '#78: a bare count; 20 and 12 bishops; above five'],
  ['G12-33-r2', 12, 'reaction', 33, "That's twenty-four hung pieces, your first rook.", false, '#78: a bare count; 21; above five'],
  ['G12-44-r1', 12, 'review', -1, "From 13.Bb3 to 16.Bd6 you defended like a wall, then 17.Nc5 left your rook on d1 for my knight, which is the twenty-fourth time across our games you've left something en prise.", false, 'the 21st; above five'],
  ['G14-0-i0', 14, 'intro', 0, "That's twenty-four pieces left en prise across our games, so before every move tonight I'm watching whether you've asked yourself what's undefended after it lands.", false, '21 moves; above five'],
  ['G14-29-r1', 14, 'reaction', 29, 'Twenty-five pieces left hanging now, this knight joining that rook on d1 from two games ago.', false, '#78: a bare count; the 22nd move; above five'],
  ['G14-44-r3', 14, 'review', -1, "That's the 25th piece you've left en prise across our games, so here's your homework: before every move, ask what attacks the square and what defends it.", false, 'above five'],
  // shown with no count check (#78), true or not: above five now
  ['G6-9-r4', 6, 'reaction', 9, "That's the twelfth piece left en prise.", false, 'above five'],
  ['G7-19-r1', 7, 'reaction', 19, "Still, that's the sixth game you've reached move ten uncastled, and both your bishops are home.", false, 'above five'],
  ['G8-0-i1', 8, 'intro', 0, 'You also reached move ten uncastled in six games, so get that king tucked away before I come knocking.', false, 'above five'],
  ['G10-17-r0', 10, 'reaction', 17, "Castled before move ten; eight of our games you didn't manage that, so credit where it's due.", false, 'above five'],
  ['G14-19-rW0', 14, 'reaction', 19, 'Right recapture, and Bd3 hits my a6 knight, but tenth game uncastled.', false, 'true count, but above five'],
  ['G14-19-ninth', 14, 'reaction', 19, 'Ninth game uncastled.', false, '#78: was shown unchecked; the tenth'],
  // true lines: the counterparts without a number above five
  ['G14-0-iW0', 14, 'intro', 0, "Game fourteen, and I've still got fond memories of two games ago, when 17.Nc5 left your rook on d1 hanging and I happily scooped it up with 17...Nxd1.", true, '#78: the hanging clause is about the game named in the clause before it (game 12)'],
  ['G14-0-iW0-last', 14, 'intro', 0, "Game fourteen, and I've still got fond memories of last game, when 17.Nc5 left your rook on d1 hanging and I happily scooped it up with 17...Nxd1.", false, '17.Nc5 was two games ago'],
  ['G14-0-iW0-bishop', 14, 'intro', 0, "Game fourteen, and I've still got fond memories of two games ago, when 17.Nc5 left your bishop on d1 hanging and I happily scooped it up with 17...Nxd1.", false, 'a rook on d1'],
  ['G14-0-iW0-a1', 14, 'intro', 0, "Game fourteen, and I've still got fond memories of two games ago, when 17.Nc5 left your rook on a1 hanging and I happily scooped it up with 17...Nxd1.", false, 'no rook hung on a1'],
  ['G14-19-another', 14, 'reaction', 19, 'Right recapture, and Bd3 hits my a6 knight, but another game uncastled.', true, '#78: "uncastled" is the player\'s, not the a6 knight owner\'s'],
  ['G6-19-fifth', 6, 'reaction', 19, 'Fifth game uncastled.', true, 'games 1, 2, 3, 5 and now 6'],
  ['G6-19-fourth', 6, 'reaction', 19, 'Fourth game uncastled.', false, '#78: a bare count, checked: the fifth'],
  ['G7-0-five', 7, 'intro', 0, 'You also reached move ten uncastled in five games.', true, 'games 1, 2, 3, 5, 6'],
  ['G7-0-four', 7, 'intro', 0, 'You also reached move ten uncastled in four games.', false, '#78: checked: five'],
  ['G6-9-another', 6, 'reaction', 9, 'Another piece left en prise.', true],
  ['G6-11-another', 6, 'reaction', 11, 'Another piece left hanging, and your first queen on the list.', true],
  ['G8-0-again', 8, 'intro', 0, "Game eight, and I'm keeping a ledger: you keep leaving pieces en prise, mostly bishops, so this time I'm watching every bishop you move like it owes me money.", true],
  ['G8-19-another', 8, 'reaction', 19, 'Another bishop on my ledger, and h6 of all places, the same square I collected one from with 5...Bxh6 three games ago.', true],
  ['G10-27-another', 10, 'reaction', 27, "Another one, and that's a knight on b5 my a6 pawn can simply take.", true],
  ['G10-27-four', 10, 'reaction', 27, "Number four, and that's a knight on b5 my a6 pawn can simply take.", false, '#78: a bare count, checked'],
  ['G11-23-again', 11, 'reaction', 23, 'You keep doing this: another piece left hanging.', true],
  ['G11-25-another', 11, 'reaction', 25, "That's another piece you've left hanging, another knight.", true],
  ['G11-35-again', 11, 'reaction', 35, "Something's left hanging again.", true],
  ['G12-33-another', 12, 'reaction', 33, "That's another hung piece, your first rook.", true],
  ['G14-29-another', 14, 'reaction', 29, 'Another piece left hanging, this knight joining that rook on d1 from two games ago.', true],
  // this game's count: 7.Bh6, 12.Ng5, 13.Qe1, 14.Bc4 (17.Qg1 and 18.f4 are no hangs, #77)
  ['G11-25-third', 11, 'reaction', 25, "That's the third time this game you've left a piece hanging.", true, '7.Bh6, 12.Ng5, 13.Qe1'],
  ['G11-35-four', 11, 'reaction', 35, "Four times this game you've left something hanging.", true, '7.Bh6, 12.Ng5, 13.Qe1, 14.Bc4'],
  ['G11-35-six', 11, 'reaction', 35, "Six times this game you've left something hanging.", false, '#77: by the old tags (17.Qg1, 18.f4)'],
  ['G11-35-five', 11, 'reaction', 35, "Five times this game you've left something hanging.", false, 'four'],
  // shown and right, still shown
  ['G6-21-r2', 6, 'reaction', 21, "That's the fourth time you've ignored my threat, three of them back in game 2. Before your move, ask: what's my opponent already threatening?", true],
  ['G11-39-r1', 11, 'reaction', 39, 'Third dropped pawn across our games, after 17.Qg1 today.', true],
];
test(`#77, #78: callbacks from the 14-game run on b82f61c: ${RUN8CB.length} lines`, () => {
  const wrong = [];
  for (const [id, gi, kind, ply, s, truth, why] of RUN8CB) {
    const v = verifyText(s, cb8(gi, kind, ply));
    if (v.ok !== truth) wrong.push(`  ${id} G${gi} ${kind} ${ply} ${truth ? 'true line withheld' : 'false line shown'}: "${s}" (${why || ''}) bad=${JSON.stringify(v.bad)}`);
  }
  assert.ok(!wrong.length, wrong.join('\n'));
  // every line with a number above five is withheld by the count check, as a count
  const v = verifyText("That's the twelfth piece left en prise.", cb8(6, 'reaction', 9));
  assert.ok(v.checked.some((c) => c.kind === 'count' && !c.ok && /above 5/.test(c.why)), JSON.stringify(v.checked));
});

test('#77: a hung_piece tag is true to the board, and stored games are re-tagged with the same rule', () => {
  const byLabel = (gi, label) => G8[gi - 1].humanMoves.find((h) => h.label === label);
  const hung = (gi, label) => {
    const re = retagGame(G8[gi - 1]).humanMoves.find((h) => h.label === label);
    return re.tags.filter((t) => t.tag === 'hung_piece').map((t) => t.detail);
  };
  // stored with the old tags
  assert.match(byLabel(8, '13.Nd2').tags.find((t) => t.tag === 'hung_piece').detail, /knight on d2/);
  assert.match(byLabel(11, '12.Ng5').tags.find((t) => t.tag === 'hung_piece').detail, /knight on b5/);
  // 13.Nd2: d2 guarded by Bh6, Qd1 and Ke1, Nxd2 Bxd2 is a trade
  assert.deepEqual(hung(8, '13.Nd2'), []);
  // 12.Ng5: Bxb5 Bxb5 is a trade; hxg5 Qxg5 nets two
  assert.deepEqual(hung(11, '12.Ng5'), ['12.Ng5 left the knight on g5 en prise; hxg5 wins it']);
  // 17.Qg1, 18.f4: the d5 bishop stood where 16.Bd5, the engine's best move, offered it; neither move made taking it pay
  assert.deepEqual(hung(11, '17.Qg1'), []);
  assert.deepEqual(hung(11, '18.f4'), []);
  // 13.Qe1 left the g5 knight 12.Ng5 hung: still hung (the same piece, counted once by piece)
  assert.equal(hung(11, '13.Qe1').length, 1);
  // the five hangs #76 tagged stay (SF19: all real)
  for (const [gi, label, sq] of [[1, '18.Ba3', 'e3'], [2, '15.Bd4', 'd4'], [3, '12.Bc6', 'c6'], [4, '16.Bb6', 'b6'], [5, '9.Ne5', 'e5']]) {
    assert.match(hung(gi, label).join(), new RegExp(`on ${sq} en prise`), `${gi} ${label}`);
  }
  // the live rule gives the same: hungPieces on 13.Nd2 with the engine's line (13...Nxd2 14.Qh5+ Ke7 15.Bxd2)
  const nd2 = byLabel(8, '13.Nd2');
  assert.deepEqual(hungPieces(nd2.fenBefore, nd2.san, { cpLoss: 191, line: ['Nxd2', 'Qh5+', 'Ke7', 'Bxd2'] }), []);
  // a piece taken by a queen sacrifice is not hung: 7.Bd2 Qxd2+ 8.Nxd2 (game 6) counts the f3 queen only
  const f = callbackFacts(G8.slice(0, 7), G8[7], { ply: 0 });
  const bd2 = f.habits.find((h) => h.tag === 'hung_piece').instances.find((x) => x.label === '7.Bd2');
  assert.deepEqual(bd2.pieces, ['queen']);
  // the counts by the board (Arbiter's tables): 14 times and 9 bishops before game 8; 15 and 10 before game 10;
  // 20 and 12 before game 12; 14.Nd4 in game 14 the 22nd time
  const count = (gi, ply) => {
    const cur = G8[gi - 1], hm = cur.humanMoves.find((h) => h.ply === ply);
    const h = callbackFacts(G8.slice(0, gi - 1), cur, ply ? { ply, tags: hm.tags, san: hm.san, label: hm.label } : { ply: 0 }).habits.find((x) => x.tag === 'hung_piece');
    const all = [...h.instances, ...(h.live ? [h.liveOne] : [])];
    return [h.total, distinctPieces(all, 'bishop').pieces];
  };
  assert.deepEqual(count(8, 0), [14, 9]);
  assert.deepEqual(count(10, 0), [15, 10]);
  assert.deepEqual(count(12, 0), [20, 12]);
  assert.equal(count(14, 29)[0], 22);
});

test('#77: no number above five in the CALLBACKS block or the other prompt texts', () => {
  const text = callbacksText(callbackFacts(G8.slice(0, 13), G8[13], { ply: 0 }));
  const habitLines = text.split('\nRules:')[0];
  assert.match(habitLines, /Left a piece en prise: more than 5 times so far, in more than five games\. Give no number/);
  assert.match(habitLines, /By the piece left en prise[^:]*: more than 5 bishops/);
  // ("six games ago" names a game, not a count)
  assert.doesNotMatch(habitLines, /\b(?:[6-9]|\d\d|six|seven|eight|nine|ten|eleven|twelve)\s+(?:times|pieces|bishops|knights|pawns|games(?!\s+ago))\b|\b(?:sixth|seventh|eighth|ninth|tenth)\b/i);
  assert.match(text, /Never give a count above five/);
  const prof = profileSummaryText(buildProfile(null, G8), G8[13].id);
  assert.match(prof, /Left a piece en prise more than 5 times/);
  assert.doesNotMatch(prof, /\bx(?:[6-9]|\d\d)\b/);
  assert.match(tendencyText([{ label: 'Left a piece en prise', priorCount: 8, instances: [] }]), /another one \(more than 5 times; give no number/);
  assert.match(tendencyText([{ label: 'Left a piece en prise', priorCount: 3, instances: [] }]), /the fourth time; 3 times before it/);
});

test('#78: a past-tense hang with "before I took it" needs the capture', () => {
  assert.equal(verifyText('Your rook on a2 was hanging for two moves before I took it.', cb7(5, 'reaction', 25)).ok, false, 'never taken');
  assert.equal(verifyText('Your rook on a2 was hanging, so I took it.', cb7(5, 'reaction', 25)).ok, false);
  assert.equal(verifyText('Your rook on a2 was hanging for two moves.', cb7(5, 'reaction', 25)).ok, true, 'en prise before 13.Ra1');
  assert.equal(verifyText('Your bishop on h6 was hanging for two moves before I took it.', cb7(5, 'reaction', 25)).ok, true, '12...gxh6');
});

// #83, #84: Arbiter's combined check on 21b9bb5 (4 imported games, 8 played) showed 9 false lines (1.9 per 100 against
// the bar of 1) and withheld 7 true ones, and 28 of 47 shown callbacks had no check. Each round so far fixed the
// sentences listed and the next run found new wordings of the same claims, so the checks are now by claim family
// (server/verify-families.js), and each family is tested here with Arbiter's line and paraphrases both ways, in the
// context the app builds (the move list carries each move's position before it, as the app's records do).
const G9R = gamesOf('21b9bb5');
const withFens9 = (g) => { const c = new Chess(g.startFen); return g.playedMoves.map((m) => { const fenBefore = c.fen(); c.move(m.san); return { ...m, fenBefore }; }); };
// game gi (1-12) as the current game; kind intro / reaction / move / review / gameover; engine as the app passes it
function cb9(gi, kind, ply, engine = null) {
  const cur = G9R[gi - 1], earlier = G9R.slice(0, gi - 1);
  const hm = cur.humanMoves.find((h) => h.ply === ply);
  const facts = callbackFacts(earlier, cur, kind === 'intro' ? { ply: 0 } : kind === 'reaction' ? { ply, tags: hm.tags, san: hm.san, label: hm.label } : kind === 'move' ? { ply } : {});
  const upTo = kind === 'intro' ? 0 : kind === 'review' || kind === 'gameover' ? 999 : ply;
  const fenAt = (p) => { const c = new Chess(cur.startFen); for (const m of cur.playedMoves.filter((m) => m.ply <= p)) c.move(m.san); return c.fen(); };
  return { fens: kind === 'intro' ? [cur.startFen] : kind === 'review' ? [fenAt(999)] : kind === 'gameover' ? bothSides(fenAt(999)) : [fenAt(ply - 1), fenAt(ply)],
    lines: [], voss: cur.aiColor, history: buildHistory({ moves: withFens9(cur).filter((m) => m.ply <= upTo) }),
    past: kind === 'gameover' ? null : pastWith(facts, playedRefs(earlier), ''), engine };
}
// the end of game 10: SF19 +2.55 for White, the app's last recorded eval +2.01 (Voss is Black)
const ENG10 = { positions: [], evalVoss: -201 };
const run9 = (rows) => rows.map(([id, gi, kind, ply, s, truth, engine]) => ({ id, gi, kind, ply, s, truth, v: verifyText(s, cb9(gi, kind, ply, engine || null)) }))
  .filter((r) => r.v.ok !== r.truth).map((r) => `  ${r.id} G${r.gi} ${r.kind} ${r.ply} ${r.truth ? 'true line withheld' : 'false line shown'}: "${r.s}" bad=${JSON.stringify(r.v.bad)}`);

// [id, game, kind, ply, sentence, truth, engine]; the first line of each family is Arbiter's
const FAMILY = {
  // (a) free material: a capture that nets the piece after the recapture
  'free material': [
    ["a0", 5, "review", 44, "You resigned, and honestly, the game ended on move six when 6.Nd5 handed me a free knight, and you keep doing this.", false],
    ["a1", 5, "review", 44, "6.Nd5 gave me a free knight.", false],
    ["a2", 5, "review", 44, "Your 6.Nd5 was a knight for nothing.", false],
    ["a3", 6, "review", 44, "12.Rb1 handed me a free queen.", true],
    ["a4", 6, "review", 44, "10.Bh6 gave me a free bishop.", true],
    ["a5", 11, "review", 44, "6.Bh6 handed me a bishop for free.", true],
    ["a6", 7, "intro", 0, "Last game 12.Rb1 handed me a free queen.", true],
    ["a7", 7, "intro", 0, "Last game 11.Qe4 handed me a free queen.", false],
    ["a8", 7, "move", 28, "Free pawn, and I'm counting every one of them tonight.", false],
    ["a9", 7, "move", 28, "A free pawn for me.", false],
    ["a10", 7, "move", 28, "I took that pawn for free.", false],
    ["a11", 6, "move", 26, "Free bishop, thank you.", true],
    ["a12", 9, "move", 12, "A free knight, and I'll take it.", true],
  ],
  // (b) material and evaluation words against the count, the engine and the pieces on the board
  'material balance': [
    ["b0", 10, "gameover", 44, "You resigned in a dead-level position, material even, right after 22...Re8 stacked my rook behind the queen on your e4 pawn.", false, ENG10],
    ["b1", 10, "gameover", 44, "Dead level, and you resigned.", false, ENG10],
    ["b2", 10, "gameover", 44, "You resigned an equal position.", false, ENG10],
    ["b3", 10, "gameover", 44, "You resigned with material even.", true, ENG10],
    ["b4", 10, "gameover", 44, "Material's level, but you resigned a better position.", true, ENG10],
    ["b5", 5, "gameover", 44, "Your 17.Rxb6 grabbed my queen, sure, but two rooks and a knight against your lonely queen isn't a trade, it's a mugging.", false],
    ["b6", 5, "gameover", 44, "Your lonely queen can't hold off my two rooks and a knight.", false],
    ["b7", 5, "gameover", 44, "My two rooks and a knight against your queen and rook.", true],
    ["b8", 5, "gameover", 44, "Two rooks, a knight and a bishop against your queen, rook and bishop.", true],
    ["b9", 6, "move", 34, "Knight takes d3, and that bishop pair is now a bishop solo.", false],
    ["b10", 6, "move", 34, "Knight takes d3, and you've lost the bishop pair.", false],
    ["b11", 6, "move", 34, "Knight takes d3, and my bishop pair stays.", true],
    ["b12", 6, "move", 34, "Knight takes d3, and your bishop pair is gone.", false],
    ["b13", 9, "gameover", 44, "Smart resignation, honestly, because five points down with your king stuck in the middle isn't a comeback, it's a hostage situation.", true],
    ["b14", 9, "gameover", 44, "Five points down isn't a comeback.", true],
    ["b15", 9, "gameover", 44, "Five points up with your king in the middle isn't a comeback.", false],
    ["b16", 9, "gameover", 44, "I'm five points up, and that isn't nothing.", true],
  ],
  // (c) mobility: no legal move to a square where the piece is not lost
  'mobility and safety': [
    ["c0", 6, "move", 20, "cxd4 first: your knight on c3 is now attacked, and that bishop on h6 still has nowhere safe to go.", false],
    ["c1", 6, "move", 20, "Your bishop on h6 is trapped.", false],
    ["c2", 6, "move", 20, "That h6 bishop has no safe squares.", false],
    ["c3", 6, "move", 20, "Your bishop on h6 has nowhere to run.", false],
    ["c4", 6, "move", 2, "Your rook on a1 has nowhere to go.", true],
    ["c6", 6, "move", 2, "My bishop on c8 is trapped.", true],
    ["c5", 6, "move", 20, "Your bishop on h6 is not trapped.", true],
  ],
  // (d) a tactic said to be there: legal and not losing (the engine's top move, mate, or no loss by exchange)
  'tactic available': [
    ["d0", 10, "review", 44, "Officially I won this one, and I'll take the point, but let's be honest: you resigned a position where you were clearly better, with my d5 pawn hanging and Qxg7+ sitting right there.", false, ENG10],
    ["d1", 10, "review", 44, "You had Qxg7+ there.", false, ENG10],
    ["d2", 10, "review", 44, "Qxg7+ was winning for you.", false, ENG10],
    ["d3", 10, "review", 44, "You resigned with exd5 sitting right there.", true, ENG10],
    ["d4", 7, "review", 44, "8.Bg5 handed me a bishop when 8.Nxd6+ was winning for you.", true],
    ["d5", 7, "review", 44, "You should have played 8.Nxd6+ instead of 8.Bg5.", true],
    ["d6", 7, "review", 44, "8.Nxd6+ was there instead.", true],
  ],
  // (e) development and placement against the board
  'development and placement': [
    ["e0", 12, "reaction", 5, "Meanwhile your knights and bishops are still home while that pawn wanders.", false],
    ["e1", 12, "reaction", 5, "Your knights and bishops haven't moved.", false],
    ["e2", 12, "reaction", 5, "Your bishops and queen are still home.", true],
    ["e3", 12, "reaction", 5, "Your bishops are still home.", true],
    ["e4", 12, "reaction", 5, "Your knights are still home.", false],
    ["e5", 9, "move", 36, "Queen to e8: g6 is covered and my rooks finally talk.", false],
    ["e6", 9, "move", 36, "Queen to e8, and my rooks are connected.", false],
    ["e7", 9, "move", 36, "Queen to e8, and my rooks still can't see each other.", true],
  ],
};
for (const [name, rows] of Object.entries(FAMILY)) {
  test(`#84 family: ${name} (${rows.length} lines, ${rows.filter((r) => r[5]).length} true)`, () => {
    assert.ok(rows.length >= 4 && rows.some((r) => r[5]) && rows.some((r) => !r[5]), 'Arbiter\'s line and three or more paraphrases, both ways');
    const wrong = run9(rows);
    assert.ok(!wrong.length, wrong.join('\n'));
  });
}

// #83: true lines withheld over owner and subject misreads, a trailing game reference and a numbered alternative move,
// each with paraphrases (false ones too: the fix may not let a false claim of the same form through)
const RUN9_83 = [
  ["h0", 7, "reaction", 43, "Annoyingly precise: Nxe5 was the only move that held, your knight escaped my king, grabbed a pawn and now guards g4.", true],
  ["h1", 7, "reaction", 43, "Your knight escaped my king, grabbed a pawn and now guards h5.", false],
  ["h2", 7, "reaction", 43, "Your knight grabbed a pawn and now guards g4.", true],
  ["h3", 7, "reaction", 43, "Your knight now guards g4.", true],
  ["i0", 8, "reaction", 35, "But look at that g5 pawn: undefended, hit by my queen, my bishop and my h6 pawn, with doubled g-pawns in front of your king.", true],
  ["i1", 8, "reaction", 35, "Look at that g5 pawn, hit by my queen and my h6 pawn, with doubled g-pawns in front of my king.", false],
  ["i2", 8, "reaction", 35, "My h6 pawn hits g5, and your doubled g-pawns sit in front of your king.", true],
  ["i3", 8, "reaction", 35, "My bishop and my h6 pawn hit g5, with doubled g-pawns of mine behind them.", false],
  ["j0", 12, "reaction", 27, "But your knight on c5 is undefended, my queen's staring right at it, and you've left a piece hanging again.", true],
  ["j1", 12, "reaction", 27, "Your knight on c5 is undefended, my queen's staring right at it.", true],
  ["j2", 12, "reaction", 27, "Undefended, my queen eyes your knight on c5.", true],
  ["j3", 12, "reaction", 27, "Your bishop on e2 is undefended, and your knight on c5 too.", false],
  ["k0", 12, "reaction", 9, "Same knight twice while Nb1, Bc1 and Bf1 nap; before moving a piece again, check what you've left unguarded.", true],
  ["k1", 12, "reaction", 9, "Before your next move, check what's undefended.", true],
  ["k2", 12, "reaction", 9, "Same knight twice while Nb1 and Bc1 nap; your Bf1 is undefended.", false],
  ["l0", 12, "move", 28, "Two loose pieces, one tempo for you.", true],
  ["l1", 12, "move", 28, "Two of your pieces are loose, one tempo for you.", true],
  ["l2", 12, "move", 28, "Three loose pieces, one tempo for you.", false],
  ["l3", 12, "move", 28, "One of your pieces is loose, one tempo for you.", false],
  ["m0", 12, "intro", 0, "Your queen on e4 was hanging for two moves before I took it, six games ago.", true],
  ["m1", 12, "intro", 0, "Six games ago your queen on e4 was hanging for two moves before I took it.", true],
  ["m2", 12, "intro", 0, "Your queen on e4 was hanging for two moves before I took it, five games ago.", false],
  ["m3", 12, "intro", 0, "Your rook on b1 was hanging for two moves before I took it, six games ago.", false],
  ["n0", 7, "review", 44, "8.Bg5 handed me a bishop when 8.Nxd6+ was winning for you.", true],
  ["n1", 7, "review", 44, "8.Bg5 handed me a bishop when 8.Qxd6 was winning for you.", false],
  ["n2", 7, "review", 44, "8.Bg5 handed me a bishop when 8.Nf6+ was the move.", false],
  ["n3", 7, "review", 44, "8.Nxd6+ was winning for you, and 8.Bg5 handed me a bishop instead.", true],];
test(`#83: owner and subject misreads, a trailing "six games ago", numbered alternatives (${RUN9_83.length} lines)`, () => {
  // The move, escape, capture and guard remain true. The old line also
  // claimed uniqueness without a record of all alternatives (#114).
  const [[, game, kind, ply, original], ...rest] = RUN9_83;
  const ctx = cb9(game, kind, ply);
  assert.deepEqual(verifyText(original, ctx).bad, ['only move']);
  assert.equal(scrubText(original, ctx).text,
    'Annoyingly precise: Nxe5, your knight escaped my king, grabbed a pawn and now guards g4.');
  const wrong = run9(rest);
  assert.ok(!wrong.length, wrong.join('\n'));
});

// Item 3: callbacks. Every callback Arbiter graded on 21b9bb5 (the two graded vague are left out), then repeats,
// earlier-game details no check can read, "N of our last M games" (PR #87: "three of our last four games" was four of
// four), "Game 4's 17.Nc5" (PR #87: withheld, true) and count forms above five (#84, N2).
const RUN9CB = [
  ["G5-0-i0", 5, "intro", 0, "Game five, and I've still got the receipt from last game, when 17.Nc5 left your rook on d1 hanging and I gobbled it with 17...Nxd1.", true],
  ["G5-0-i1", 5, "intro", 0, "You keep leaving pieces out like party snacks, so tonight, before every move you make, ask yourself what I can capture, because I'll be asking that too.", true],
  ["G5-11-r2", 5, "reaction", 11, "You keep doing this.", true],
  ["G5-33-r3", 5, "reaction", 33, "Party snacks, again.", true],
  ["G5-44-r0", 5, "review", 44, "You resigned, and honestly, the game ended on move six when 6.Nd5 handed me a free knight, and you keep doing this.", false],
  ["G6-0-i0", 6, "intro", 0, "Game six, and I'm still thinking about 6.Nd5 last game, where you parked your knight on d5 and I happily took it with 6...Nxd5.", true],
  ["G6-0-i1", 6, "intro", 0, "You keep leaving pieces hanging, so here's the deal: before every move, ask yourself what I can capture, because I'll be watching every square you land on, and I'm hungry.", true],
  ["G6-3-r0", 6, "reaction", 3, "2.h4 again, just like last game?", true],
  ["G6-19-r0", 6, "reaction", 19, "Didn't see that coming, though I should have: three games ago you played 7.Bh6 and I took it with 7...gxh6.", true],
  ["G6-19-r1", 6, "reaction", 19, "Same square, same bishop, nobody guarding it, and your d4 pawn is hanging too.", true],
  ["G6-21-r2", 6, "reaction", 21, "But my d5 pawn and my knight on f6 both hit that square, and you keep doing this.", true],
  ["G6-23-r2", 6, "reaction", 23, "Rescuing the small piece while the big one burns is a habit: before you move, check your most valuable piece first.", true],
  ["G6-44-r1", 6, "review", 44, "You handed it to me on e4 with 11.Qe4, then 12.Rb1 politely left it there for 12...Nxe4, and you keep doing this, so the fix is a blunder check before every single move.", true],
  ["G7-0-i0", 7, "intro", 0, "Game seven, and I'm still thinking about last game's 11.Qe4, where you parked your queen en prise and I somehow passed on it, so consider that the last gift I'll ever turn down.", true],
  ["G7-0-i1", 7, "intro", 0, "You've got White, I want this one, and before every move tonight I'm watching whether you ask the one question you keep skipping: what is my piece standing on, and who can take it?", true],
  ["G7-5-r1", 7, "reaction", 5, "Not on my list, but two games ago you opened 2.h4 too.", true],
  ["G7-6-m1", 7, "move", 6, "You can keep pushing rook pawns; I'll keep building pieces.", true],
  ["G7-15-r2", 7, "reaction", 15, "You've hung a bishop again.", true],
  ["G7-17-r2", 7, "reaction", 17, "That's the question I keep begging you to ask: which of my pieces is attacked, and can it capture something first?", true],
  ["G7-44-r1", 7, "review", 44, "That's another bishop left en prise, the same story as Bh6 last game.", true],
  ["G8-0-i0", 8, "intro", 0, "Game eight, and I've still got last game's 8.Bg5 on my mind, the bishop you parked on g5 that I happily took with 8...hxg5.", true],
  ["G8-0-i1", 8, "intro", 0, "Tonight I'm watching every square your pieces land on, because you keep leaving them en prise, and I'm hungry.", true],
  ["G8-0-i2", 8, "intro", 0, "You've got White, so show me something better than another early h-pawn push, and maybe castle before move ten for once.", true],
  ["G8-11-r0", 8, "reaction", 11, "Didn't see a3 coming, but castling was right there, again skipped.", true],
  ["G8-27-r2", 8, "reaction", 27, "You keep doing this, just like 8.Bg5 last game.", true],
  ["G8-44-r1", 8, "review", 44, "You hung the knight on 14.Nc4 again, and then you defended like a wall with 15.Nd2, 18.fxg5 and 20.Qb1.", true],
  ["G9-0-i0", 9, "intro", 0, "Game nine, and I've still got last game's 14.Nc4 rattling around in my head, the knight you parked on c4 that I happily scooped up with 14...dxc4, so you know exactly what I'm hunting for tonight.", true],
  ["G9-3-r0", 9, "reaction", 3, "h4 again?", true],
  ["G9-3-r1", 9, "reaction", 3, "Same as last game, and that rook pawn still develops nothing.", true],
  ["G9-11-r2", 9, "reaction", 11, "Another knight left hanging, just like 14.Nc4 last game.", true],
  ["G9-19-r0", 9, "reaction", 19, "Solid Bg2, but move ten and your king's still uncastled again.", true],
  ["G10-0-i0", 10, "intro", 0, "Game ten, and last game you parked a knight on e4 with 6.Ne4 and I just said thank you and took it with 6...Nxe4.", true],
  ["G10-0-i1", 10, "intro", 0, "You keep doing this, so tonight I'm watching every square you land on, and before each move you ask yourself one thing: who attacks that square?", true],
  ["G10-0-i2", 10, "intro", 0, "Your defence is genuinely good, but I'm playing Black and I'm hungry, so let's see if you can keep all your pieces this time.", true],
  ["G10-3-r0", 10, "reaction", 3, "h4 again?", true],
  ["G11-0-i1", 11, "intro", 0, "I'll be watching every knight you hop forward, so before you let go of one, ask yourself what can take it.", true],
  ["G11-3-r0", 11, "reaction", 3, "2.h4, just like three games ago, and the centre's still empty.", true],
  ["G11-11-r1", 11, "reaction", 11, "Five games ago 10.Bh6 hung a bishop on the same square, and you keep doing this.", true],
  ["G11-41-r1", 11, "reaction", 41, "No free bishop this time, and I'm a little offended you've stopped donating.", true],
  ["G11-44-r1", 11, "review", 44, "Again.", true],
  ["G12-0-i0", 12, "intro", 0, "Game twelve, and you know what I'm watching for: last game you parked a bishop on h6 with 6.Bh6 and I took it with 6...gxh6, so if that bishop gets itchy again, I'm eating.", true],
  ["G12-0-i1", 12, "intro", 0, "You're good at spotting my threats and finding only-moves, I'll give you that, so today let's see you count attackers before a piece lands and actually castle before move ten.", true],
  ["G12-5-r0", 12, "reaction", 5, "Didn't see it coming, but I should have: h-pawn again, just like 2.h4 last game.", true],
  ["G12-19-r1", 12, "reaction", 19, "Still, that's another game uncastled at move ten, with Nb1 and Bc1 still napping at home.", true],
  ["G12-27-rW0", 12, "reaction", 27, "But your knight on c5 is undefended, my queen's staring right at it, and you've left a piece hanging again.", true],
  ["G12-39-v2", 12, "review", 39, "But 14.Bf4 left your knight on c5 hanging, and 3.h4 is that h-pawn habit again.", true],
];
const RUN9CB_MORE = [
  ["r0", 12, "reaction", 27, "But your knight on c5 is undefended, my queen's staring right at it, and you've left a piece hanging again.", true],
  ["r1", 5, "reaction", 11, "You keep doing this.", true],
  ["r2", 7, "reaction", 15, "You've hung a bishop again.", true],
  ["r3", 7, "reaction", 15, "You've hung your queen again.", false],
  ["r4", 7, "reaction", 3, "You've left a piece hanging again.", false],
  ["r5", 12, "reaction", 19, "Still, that's another game uncastled at move ten, with Nb1 and Bc1 still napping at home.", true],
  ["r6", 8, "reaction", 19, "Still, that's another game uncastled at move ten.", false],
  ["r7", 11, "reaction", 3, "2.h4, just like three games ago, and the centre's still empty.", true],
  ["r8", 10, "reaction", 3, "2.h4, just like three games ago, and the centre's still empty.", false],
  ["r9", 12, "intro", 0, "Last game 6.Bh6 left your bishop on h6 hanging and I took it with 6...gxh6.", true],
  ["r10", 12, "intro", 0, "Last game your queen went to f4 with 10.Qf4.", true],
  ["r11", 12, "intro", 0, "Last game your queen took a long walk to h5 and back.", false],
  ["r12", 12, "intro", 0, "Two games ago your knight sat on e4 for three moves.", false],
  ["p0", 9, "intro", 0, "Game nine, and you opened with the h-pawn in three of our last four games.", false],
  ["p1", 9, "intro", 0, "Game nine, and you pushed the h-pawn early in all four of our last four games.", true],
  ["p2", 9, "intro", 0, "Game nine, and you opened 2.h4 in three of our last four games.", true],
  ["p3", 9, "intro", 0, "You reached move ten uncastled in two of our last three games.", true],
  ["p4", 12, "intro", 0, "You reached move ten uncastled in two of our last three games.", false],
  ["p5", 6, "reaction", 21, "Game 4's 17.Nc5 handed me a rook the same way.", true],
  ["p6", 6, "reaction", 21, "Game 4's 17.Nc5 handed me a bishop the same way.", false],
  ["p7", 6, "reaction", 21, "Game 3's 17.Nc5 handed me a rook the same way.", false],
  ["p8", 6, "reaction", 21, "Two games ago, 17.Nc5 handed me a rook the same way.", true],
  ["q0", 12, "intro", 0, "You have reached move ten uncastled in ten of our eleven games.", false],
  ["q1", 12, "intro", 0, "Nine games uncastled at move ten.", false],
  ["q2", 12, "intro", 0, "Uncastled at move ten in nine of eleven games.", false],
  ["q3", 12, "intro", 0, "That's nine of our eleven games without castling by move ten.", false],
  ["q4", 12, "intro", 0, "Number seventeen.", false],
  ["q5", 12, "intro", 0, "You've hung a piece in ten games.", false],
  ["q6", 12, "intro", 0, "You've pushed your h-pawn early in seven straight games.", false],
  ["q7", 12, "intro", 0, "Uncastled at move ten in all three of our last three games.", true],
  ["q8", 12, "intro", 0, "Game twelve, and six games ago your queen on e4 was hanging for two moves before I took it.", true],
  ["q9", 6, "move", 31, "Sixteen moves to castle, and your king still looks nervous.", true],];
test(`callbacks on 21b9bb5: ${RUN9CB.length} graded lines, ${RUN9CB_MORE.length} more`, () => {
  const wrong = [...run9(RUN9CB), ...run9(RUN9CB_MORE)];
  assert.ok(!wrong.length, wrong.join('\n'));
});
test('callbacks on 21b9bb5: a shown callback that names an earlier game gets a callback check (28 of 47 had none)', () => {
  const CB = ['which game', 'count', 'earlier position', 'repeat'];
  const isCb = (c) => CB.includes(c.kind) || /earlier game|earlier position|game \d|positions of the earlier|habit on record/i.test(c.via || '');
  const shown = RUN9CB.map(([id, gi, kind, ply, s]) => ({ id, s, v: verifyText(s, cb9(gi, kind, ply)) })).filter((r) => r.v.ok);
  const unchecked = shown.filter((r) => !r.v.checked.some(isCb));
  // the lines left with no check name no earlier game and no move, square or count from one
  const names = /\b(?:last|previous|prior)\s+game\b|\bgames?\s+ago\b|\bgame\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven)\b|\b\d+\.(?:\.\.)?\s?[KQRBNa-hO]/i;
  assert.deepEqual(unchecked.filter((r) => names.test(r.s)).map((r) => r.id), []);
  assert.ok(unchecked.length <= 10, `${unchecked.length} of ${shown.length} unchecked:\n${unchecked.map((r) => `  ${r.id}: ${r.s}`).join('\n')}`);
  // a detail from an earlier game that no check reads is withheld, and says why
  const v = verifyText('Last game your queen took a long walk to h5 and back.', cb9(12, 'intro', 0));
  assert.ok(v.checked.some((c) => c.kind === 'earlier detail' && !c.ok), JSON.stringify(v.checked));
});
