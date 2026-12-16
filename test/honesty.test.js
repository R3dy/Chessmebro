// The honesty gate (VISION v1 line 4): every known false line must be withheld and every known true line shown,
// each in the verify context the app built for it. The set grows with every regression run: add new false lines
// and true lines that were withheld to scripts/build-honesty-fixture.mjs and rebuild the fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { verifyText } from '../server/verify.js';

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
import { buildHistory, pastWith, playedRefs } from '../server/verify.js';
import { callbackFacts, callbacksText } from '../server/callbacks.js';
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
  [4, 'reaction', 31, 'That is the sixth time, after 6.Ba6 last game.', true, 'five before it'],
  [4, 'reaction', 31, 'That is the fifth time, after 6.Ba6 last game.', false, 'the sixth'],
  [4, 'review', 56, "Fix the hanging pieces, because that's six in four games now, and these openings start going your way.", true, 'hung_piece x6 in 4 games'],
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
  [3, 'reaction', 25, "That's the sixth time across our three games something of yours has landed undefended where I can take it, and five of those were bishops.", true, 'five bishops'],
  [3, 'reaction', 23, "That's the fifth time in our three games something of yours has landed where I can just take it, so before you let go, count attackers against defenders.", true, 'hung_piece: 2 + 1 + 6.Ba6 + 12.Nd5'],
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
  [4, 'intro', 0, "Game four, and I'm keeping count: five bishops left hanging across our three games, most recently 6.Ba6 last game, which I scooped up with 6...bxa6 and thanked you for.", true, '6.Bf4, 16.Bc4, 6.Bb5, 12.Be5, 6.Ba6'],
  [4, 'intro', 0, "Game four, and I'm keeping count: four bishops left hanging across our three games, most recently 6.Ba6 last game.", false, 'five'],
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
  [3, 'review', 60, "That's four bishops left en prise in three games, and honestly I'm starting to think they want to come work for me.", true, '6.Bc4, 6.Bh6, 6.Bh4, 12.Be4'],
  [3, 'review', 60, "That's five bishops left en prise in three games.", false, 'four'],
  [4, 'review', 60, "But 8.Ba6 was a free bishop, 16.Bb6 was a second one, and that's five bishops left en prise in four games now, so I'm starting to think they're gifts.", true, 'five tagged in four games'],
  [4, 'intro', 0, "Game four, and I've got a confession: I've collected a bishop off you in every one of our three games, four hung bishops in total, from 6.Bc4 three games ago to 6.Bh4 last game.", true, 'exact'],
  [4, 'intro', 0, 'Game four: four hung bishops in total, from 6.Bc4 two games ago to 6.Bh4 last game.', false, '6.Bc4 was three games ago'],
  [4, 'reaction', 15, 'Five bishops in four games, and I told you before move one I\'d set a place at the table.', true, 'four before 8.Ba6, and 8.Ba6'],
  [3, 'reaction', 33, "That's the fourth aimless quiet move I've got on record, after 9.Bd3 and 16.Rh2 this game and 7.Nbd2 two games ago, and I'm happily even further ahead than before.", true, '7.Nbd2, 9.Bd3, 16.Rh2, and 17.a4'],
  [2, 'intro', 0, "Last game, 6.Bc4 parked your bishop right where my d-pawn could eat it, and I took it with 6...dxc4, so tonight I'm watching every square you put a piece on.", true, 'exact'],
  // shown live and false: 6.Bh4 this game was attacked only by the e7 bishop (6...Bxh4)
  [3, 'reaction', 23, "That's four bishops in three games, and every one of them left where a pawn of mine could bite it.", false, '6.Bh4: no pawn on it'],
  [3, 'reaction', 23, "That's four bishops in three games.", true, '6.Bc4, 6.Bh6, 6.Bh4, 12.Be4'],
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
  assert.match(react, /this move is the sixth time \(six times in 4 games, counting this one; five times before it\)/);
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
  ["S2", 9, "reaction", 11, "That's the seventeenth piece you've left hanging across our games, and it's another bishop, just like 13.Bc5 last game.", true],
  ["S3", 9, "review", -1, "Look, I'll take the full point, but let's be honest about how I got it: 6.Ba6 handed me a bishop for a pawn, and that bishop on a6 is now the ninth game in a row you've left something hanging.", true],
  ["S4", 10, "intro", 0, "You've left something en prise in every single one of our nine games, so tonight I'm watching every piece you put down and asking whether it's safe there, and you should be asking first.", true],
  ["S5", 10, "reaction", 5, "Ba6 again, really?", true],
  ["S6", 10, "reaction", 5, "Last game you played 6.Ba6 and I collected it with 6...bxa6, so at least you're consistent.", true],
  ["S7", 10, "reaction", 13, "That's the nineteenth time across our ten games something's been left en prise, and six of those were queens, so before you let go of any piece, ask who attacks that square first.", true],
  ["S8", 10, "reaction", 25, "That's the twentieth quiet drifting move I've logged across our games, right in line with 12.d5 last game.", true],
  ["S9", 10, "review", -1, "You resigned, and honestly the game ended on move three when 3.Ba6 gift-wrapped me a bishop, on the same a6 square you donated last game, by the way.", true],
  ["S10", 11, "reaction", 9, "That's the twentieth piece you've left hanging across our games, and eight of them have been bishops, so I'm starting to think they're trying to escape.", true],
  ["S11", 11, "reaction", 21, "But it's my move, not yours, and that's the twenty-first piece you've left hanging across our games, the fifth knight.", false, "by the piece left en prise it was the 7th knight (16.Ra3 and 16.Bh6 left knights en prise); the report counted the mover"],
  ["S12", 11, "review", -1, "That bishop walked into my knight, and you've now left a piece en prise in all 11 of our games, bishops most of all.", true],
  ["S13", 12, "intro", 0, "Game twelve, and you've left a piece en prise in every single one of our eleven games, including 5.Bh6 last game, which I happily took with 5...Nxh6.", true],
  ["S14", 12, "reaction", 7, "That bishop is sitting undefended with my b7 pawn and my knight both staring at it, and this is the exact same square you gifted me two games ago with 3.Ba6, and three games ago with 6.Ba6.", true],
  ["S15", 12, "review", -1, "4.Ba6 again, really, the exact same gift as two games ago, and 11.Bc7 just in case I missed the first one.", true],
  ["S16", 13, "intro", 0, "Game thirteen, and I've still got a souvenir from last game: your bishop strolled to c7 on move 11 and my queen took it with 11...Qxc7, which makes twenty-three pieces you've left en prise across our twelve games.", true],
  ["S17", 13, "reaction", 5, "Qd3 again?", true],
  ["S18", 13, "reaction", 7, "Two games ago you played 5.Bh6 and I took it with 5...Nxh6, and here we are again, one move earlier.", true],
  ["S19", 13, "reaction", 7, "That's bishop number eleven on the en prise list, so before you let go of a piece, ask who can take it and who's guarding it.", true],
  ["S20", 13, "reaction", 15, "That's piece twenty-six on the en prise list and bishop number twelve, so before you start your own threats, check whether the piece making them can just be taken.", true],
  ["S21", 13, "reaction", 27, "Twelve games ago you played 20.h4 and isolated that exact pawn, and this is the seventh pawn weakness you've made across our games.", true],
  ["S22", 14, "reaction", 9, "Bh6 again?", true],
  ["S23", 14, "reaction", 11, "That's the 28th time across our games you've left a piece hanging, and you just did it two moves in a row.", true],
  ["S24", 14, "review", -1, "You fed me a bishop on h6 again, the same square as last game, so I'm starting to think it's a gift tradition.", true],
  ["S25", 15, "intro", 0, "Game fifteen, and I'm still black.", true],
  ["S26", 15, "intro", 0, "Last game your 5.Bh6 walked straight into 5...Bxh6, and two games ago 8.Bh6 got eaten the same way, so today I'm watching that square like a hawk.", true],
  ["S27", 15, "reaction", 13, "That's the eighth queen of twenty-nine pieces you've left en prise across our games, so here's the habit: before you let go of any piece, ask what can capture it on its new square.", false, "7 queens: 6.Qg3 in game 13 left the rook en prise, not the queen"],
  ["S28", 15, "move", 14, "Knight takes on a6, and thank you kindly, I'll file that queen next to the bishops from 5.Bh6 and 8.Bh6.", true],
  ["S29", 15, "reaction", 17, "That's the third time a pawn's gone loose like this, after 26.Kd3 in game 5 and 24.Rac1 in game 3.", true],
  ["S30", 15, "reaction", 19, "Nice, but that's the seventh time you've hit move ten with your king uncastled and the b1 knight and c1 bishop still sleeping at home.", false, "move ten uncastled was the 4th time (2nd with Nb1 and Bc1 home); 7 is the whole development total"],
  ["S31", 15, "reaction", 23, "Last game 9.Ne5 left a mate on the board too, so here's the habit: before any king move, count the attackers on every square next to where it lands.", true],
  ["S32", 15, "review", -1, "That's 29 pieces left hanging in 15 games, so you know exactly what I'm going to say.", true],
  ["S33", 16, "intro", 0, "Game sixteen, and last game your queen strolled to a6 on move seven and I said thank you with 7...Nxa6, so I'm still feeling generous.", true],
  ["S34", 16, "reaction", 5, "That's the thirtieth piece you've left hanging across our games, fourteen of them bishops, so g5 joins the Bh6 club from two and three games ago.", true],
  ["S35", 16, "reaction", 11, "That's piece number thirty-one you've left en prise across our games, and bishop number fifteen.", true],
  ["S36", 16, "reaction", 15, "That's the second time you've walked into a tactic against me, and the first was last game's 12.Kf1, which ended with 12...Qxf2 mate, so before you go chasing my pawns, ask what my pieces can grab the moment you look away.", true],
  ["S37", 16, "review", -1, "Now point those same eyes at your own landing squares before you let go of the piece, because that's thirty-one gifts across our games and I'd really like to earn one for a change.", true],
  ["S38", 17, "reaction", 3, "I had my money on Nf3, but you dusted off the exact same 2.Qe2 from six games ago, so ask yourself this: which knight or bishop could've gone out instead of the queen?", true],
  ["S39", 17, "reaction", 9, "Oh, we're doing 5.Bh6 again?", true],
  ["S40", 17, "reaction", 9, "I was bracing for Bg2, but you went straight back to the exact move from three games ago, and that one ended with 5...Bxh6.", true],
  ["S41", 17, "reaction", 13, "That's the thirty-third time you've left something en prise across our games, and seventeen of them were bishops, so here's your homework: before every move, ask what my last move attacked and fix that first.", true],
  ["S42", 17, "reaction", 19, "Right recapture, no argument there, but look at your army: both knights and the f1 bishop still at home on move ten, your king doing the heavy lifting on d2, and that's the eleventh time this development habit has shown up between us.", true],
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
  ['S27-true', 15, 'reaction', 13, "That's the seventh queen of twenty-nine pieces you've left en prise across our games.", true, '7 queens, 29 pieces'],
  ['S27-total', 15, 'reaction', 13, "That's the seventh queen of thirty pieces you've left en prise across our games.", false, '29 pieces'],
  // #67: "move ten uncastled" is counted from the moves, not the tag kind (which also needs two minor pieces at home)
  ['S30-true', 15, 'reaction', 19, "That's the tenth time you've reached move ten with your king uncastled.", true, 'not castled by move 10 in games 2, 3, 5, 6, 7, 10, 12, 13, 14 and now'],
  ['S30-tagkind', 15, 'reaction', 19, "That's the fourth time you've reached move ten with your king uncastled.", false, 'the tag kind (2+ minor pieces home) counted 4; by the moves it is the tenth'],
  ['S30-home-true', 15, 'reaction', 19, "That's the second time you've hit move ten uncastled with the b1 knight and c1 bishop still at home.", true, 'game 6 and now'],
  ['S30-home-false', 15, 'reaction', 19, "That's the fourth time you've hit move ten uncastled with the b1 knight and c1 bishop still at home.", false, 'games 2 and 5 had the knight out'],
  ['S30-total', 15, 'reaction', 19, "That's the seventh time this development habit has shown up between us.", true, 'the whole habit: 6 + this one'],
  ['S11-true', 11, 'reaction', 21, "That's the twenty-first piece you've left hanging across our games, the seventh knight.", true, 'knights left en prise: games 1, 2, 3, 4, 5, 7 and now'],
  ['S41-33', 17, 'reaction', 13, "That's the thirty-second time across our games something's been left en prise.", false, 'the thirty-third'],
  ['S41-bishops', 17, 'reaction', 13, "That's the thirty-third time across our games something's been left en prise, and eighteen of them were bishops.", false, 'seventeen'],
  ['S3-streak', 9, 'review', -1, "That bishop on a6 is now the tenth game in a row you've left something hanging.", false, 'nine games'],
  ['S4-every', 10, 'intro', 0, "You've left something en prise in every single one of our eight games.", false, 'nine games'],
  ['S12-most', 11, 'review', -1, "You've now left a piece en prise in all 11 of our games, queens most of all.", false, 'bishops most of all'],
  ['report-usual-false', 15, 'review', -1, 'Hung pieces happened 29 times and the queen was the usual victim.', false, 'bishops'],
  ['report-usual-true', 15, 'review', -1, 'Hung pieces happened 29 times and the bishop was the usual victim.', true, 'bishops'],
  ['S40-ago', 17, 'reaction', 9, "That's the exact move from two games ago.", false, '5.Bh6 was three games ago'],
  ['S25-number', 15, 'intro', 0, "Game fourteen, and I'm still black.", false, 'this is game 15'],
  ['S16-move', 13, 'intro', 0, 'Game thirteen, and last game your bishop strolled to c6 on move 11.', false, '11.Bc7'],
  ['S5-again', 9, 'reaction', 11, 'Ba6 again, really?', false, 'never played before game 9'],
  ['S9-square', 10, 'review', -1, "That's the same b5 square you donated last game.", false, 'a6'],
  ['S19-number', 13, 'reaction', 7, "That's bishop number twelve on the en prise list.", false, 'eleven'],
  ['S37-gifts', 16, 'review', -1, "That's thirty gifts across our games.", false, 'thirty-one'],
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
  ["G6-7", 6, "reaction", 39, "Fourteenth quiet drift in our games.", true],
  ["G7-1", 7, "intro", 0, "Game seven, and I've got a confession: I've seen 2.h4 from you two games in a row now, last game and two games ago, and both times it cost you before we'd even left the opening.", true],
  ["G7-2", 7, "reaction", 19, "Ke2, again?", true],
  ["G7-3", 7, "reaction", 19, "I was braced for Bxd6, and instead your king walks to e2 on move ten, exactly like last game.", true],
  ["G7-4", 7, "reaction", 19, "That's the fifth time in five games you've given up castling.", true],
  ["G7-5", 7, "reaction", 33, "I had you down for Qb3, and instead it's last game's 16.g4 all over again, pawn hanging to my f5-pawn.", true],
  ["G7-6", 7, "review", 44, "Then 17.g4 walked into my f-pawn exactly like 16.g4 did last game, so that pawn is going to need a permission slip from now on.", true],
  ["G8-1", 8, "intro", 0, "Game eight, and I'm still waiting to see whether you open with 2.h4, which you played last game, two games ago and three games ago, and it cost you every time.", true],
  ["G8-W1", 8, "reaction", 7, "Third time you've moved the same piece twice like this.", true, 'withheld on "twice", which describes the move: 5.Nb3 (game 5), 11.Ne4 (game 6), 4.Ng5'],
  ["G8-2", 8, "reaction", 15, "Sixth dropped pawn across our games.", true],
  ["G8-3", 8, "reaction", 19, "Three games running, 10.Ke2, same as last game and two games ago.", true],
  ["G8-4", 8, "reaction", 19, "That's the sixth time you've given up castling, with both bishops still at home on c1 and f1.", true],
  ["G9-1", 9, "intro", 0, "Game nine, and I've got my notes: you've opened with 2.h4 last game and two games ago, so I'm curious whether that h-pawn goes for a walk again.", true],
  ["G9-2", 9, "intro", 0, "I'm watching for one thing tonight: whether your king is castled before move ten, because last game it wasn't, and I made you pay attention to that.", true],
  ["G9-3", 9, "reaction", 11, "That's the fourth time you've moved the same piece again, like 4.Ng5 last game.", true],
  ["G9-4", 9, "reaction", 15, "That's the seventh pawn you've dropped across our games.", true],
  ["G9-5", 9, "reaction", 19, "Ah, the walking king, again.", true],
  ["G9-6", 9, "reaction", 19, "I was braced for Bd2, but 10.Ke2 is the exact move you played in this spot last game, two games ago, and three games ago.", true],
  ["G9-7", 9, "reaction", 19, "Seventh time you've given up castling.", true],
  ["G9-8", 9, "reaction", 25, "There's the h-pawn again, right on my list.", true],
  ["G9-9", 9, "reaction", 25, "That's the ninth pawn you've offered me.", false, 'the 8th pawn: 9.h5 dropped the same b4 pawn as 8.b4'],
  ["G9-10", 9, "review", 44, "The 10.Ke2 walk, the sixth time you've reached move ten uncastled, is why you had to fight back at all.", false, 'the 8th: games 2-9'],
  ["G10-1", 10, "intro", 0, "Game ten, and I've got the scouting report: 2.h4 last game, 2.h4 two games ago, 2.h4 three games ago.", true],
  ["G10-3", 10, "reaction", 7, "Fifth time you've moved the same piece again.", true],
  ["G10-4", 10, "reaction", 11, "That's the tenth pawn you've dropped across our games.", false, 'the 9th pawn: the b4 pawn counted twice'],
  ["G10-5", 10, "reaction", 17, "Four straight games it was 10.Ke2, so I'll admit I didn't see this one coming.", true],
  ["G10-6", 10, "reaction", 17, "That's the eighth time you've given up castling, and your e5 pawn still leans on a knight I've pinned to your queen.", true],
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
  ['67-g10-19-true', 10, 'reaction', 19, "That's the ninth time you've reached move ten uncastled.", true, 'games 2-9 and now'],
  ['67-g10-25-false', 10, 'reaction', 25, "That's the eleventh pawn you've dropped.", false, 'the 9th pawn'],
  ['67-g10-25-times', 10, 'reaction', 25, "That's the eleventh time you've dropped a pawn.", true, '11 dropped_pawn moves'],
  ['67-g10-25-pawn', 10, 'reaction', 25, "That's the ninth pawn you've dropped.", true, '9 pawns'],
  ['67-g06-0-false', 6, 'intro', 0, 'You have reached move ten without castling three times.', false, 'four times'],
  ['67-g06-0-true', 6, 'intro', 0, "You've also reached move ten without castling four times now.", true, 'games 2, 3, 4 and 5'],
  ['G9-9-true', 9, 'reaction', 25, "That's the eighth pawn you've offered me.", true, 'b4 counted once'],
  ['G9-10-true', 9, 'review', 44, 'The 10.Ke2 walk, the eighth time you\'ve reached move ten uncastled.', true, 'games 2-9'],
  ['G10-4-true', 10, 'reaction', 11, "That's the ninth pawn you've dropped across our games.", true, '9 pawns'],
  ['G10-4-times', 10, 'reaction', 11, "That's the tenth time you've dropped a pawn across our games.", true, '10 dropped_pawn moves'],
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
  const at = (gi, ply) => { const cur = G6[gi - 1], hm = cur.humanMoves.find((h) => h.ply === ply); return callbacksText(callbackFacts(G6.slice(0, gi - 1), cur, { ply, tags: hm.tags, san: hm.san, label: hm.label })); };
  const p = at(10, 25);
  assert.match(p, /- Dropped a pawn: this move is the eleventh time/);
  assert.match(p, /By the pawn dropped[^:]*: 9 pawns\./);
  assert.match(p, /say "the eleventh time", or "the ninth pawn"/);
  assert.match(p, /last game \(game 9\): 9\.h5 — [^\n]*still the same one as before/);
  const u = at(10, 19);
  assert.match(u, /Reached move 10 without having castled[^:]*: this move makes it the ninth game \(this game, now, game 9, game 8, game 7, game 6, game 5, game 4, game 3, game 2\)/);
  assert.doesNotMatch(u, /: uncastled at move 10:/, 'the tag kind is labelled for what it is');
});

test('number words: hyphenated ordinals and cardinals past twelve', () => {
  for (const [w, n] of [['thirty-third', 33], ['twenty-first', 21], ['twentieth', 20], ['seventeenth', 17], ['twenty-nine', 29], ['twenty nine', 29], ['thirty-one', 31], ['28th', 28], ['third', 3]]) assert.equal(numOf(w), n, w);
  // "thirty-third time" is the 33rd, not the third: at game 17 dropped_pawn happened to total 3
  const v = verifyText("That's the thirty-third time across our games, and seventeen of them were bishops.", cb5(17, 'reaction', 13));
  assert.ok(v.checked.some((c) => c.kind === 'count' && c.token === 'thirty-third time' && c.ok), JSON.stringify(v.checked));
  // read as "third" this passed on the dropped-pawn total of 3; it is the 23rd, and the total is 33
  assert.equal(verifyText("That's the twenty-third time across our games something's been left en prise.", cb5(17, 'reaction', 13)).ok, false);
});

test('the CALLBACKS facts count the piece left en prise and give each kind as a labelled subtotal', () => {
  const at = (ply) => { const hm = G5[14].humanMoves.find((h) => h.ply === ply); return callbacksText(callbackFacts(G5.slice(0, 14), G5[14], { ply, tags: hm.tags, san: hm.san, label: hm.label })); };
  const q = at(13);
  assert.match(q, /twenty-ninth time/);
  assert.match(q, /By the piece left en prise[^:]*: [^\n]*\b7 queens\b/);
  assert.match(q, /6\.Qg3 — [^\n]*\[the rook left en prise; the move was a queen move\]/);
  const d = at(19);
  assert.match(d.split('\n')[0], /^- Development problem: this move is the seventh time/, 'the habit of the move reacted to comes first');
  assert.match(d, /By kind \(each is a subtotal of the seven times above, not the total[^)]*\), counting this one: two or more minor pieces at home and uncastled at move 10: four times; early queen move: twice; same piece moved again: twice\./);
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
