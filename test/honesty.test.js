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
