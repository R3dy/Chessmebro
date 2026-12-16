// Builds test/fixtures/honesty.json, the honesty regression set run by `npm test` (test/honesty.test.js).
// Every sentence Arbiter's regression checks found false, every true sentence the verifier once withheld, and the
// synthetic probes, each with the verify context the app builds for its kind (as in Arbiter's regress.mjs and
// probes.mjs). The game records are Arbiter's corpora; the fixture stores only what the verifier reads, so the
// test does not need them.
// usage: node scripts/build-honesty-fixture.mjs <thornyhead regression dir> <char-perf-runs dir>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Intro and review lines are checked against the player profile as it stood for that game; it is rebuilt from the
// game records in a scratch data dir (set before the server modules read it).
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'honesty-fixture-'));
fs.mkdirSync(path.join(DATA, 'games'));
process.env.OUTPLAYED_DATA_DIR = DATA;
const { buildHistory, bothSides, splitSentences, pastRefs, playedRefs } = await import('../server/verify.js');
const { tendencyText } = await import('../server/prompts.js');
const { enginePosFromCands, enginePosFromHuman } = await import('../server/verify-engine.js');
const { buildProfile, profileSummaryText } = await import('../server/profile.js');
const { reviewEngine } = await import('../server/game.js');

const [REG, PERF] = process.argv.slice(2);
const lineSans = (s) => String(s || '').replace(/\d+\.(\.\.)?/g, ' ').split(/\s+/).filter(Boolean);
const norm = (s) => (s || '').replace(/[+#!?]/g, '');
const files = {
  corpus: (p) => path.join(REG, 'raw/corpus', p + '.json'),
  live: (p) => path.join(REG, 'data/games', p + '.json'),
  perf: (p) => path.join(PERF, p + '.json'),
  catfish: (p) => path.join(REG, '../../catfish/phone-3d6739b/data/games', p + '.json'),
  live2: (p) => path.join(LIVE2, p + '.json'),
  live3: (p) => path.join(LIVE3, p + '.json'),
  live4: (p) => path.join(LIVE4, p + '.json'),
  live5: (p) => path.join(LIVE5, p + '.json'),
};
const LIVE2 = path.join(REG, '../../burrfish/honesty-c64b42f/data/games');
const LIVE3 = path.join(REG, '../../sockeye/honesty-6f28db3/data/games');
const LIVE4 = path.join(REG, '../../mooneye/openrouter-e64ff80/data/games');
const LIVE5 = path.join(REG, '../../damselfish/or66-f12c6f1/data/games');
// the profile the app would build for `rec`: earlier games, plus the game itself once it has moves (review)
function profileFor(rec, includeSelf) {
  for (const f of fs.readdirSync(path.join(DATA, 'games'))) fs.unlinkSync(path.join(DATA, 'games', f));
  for (const f of fs.readdirSync(LIVE2)) {
    const g = JSON.parse(fs.readFileSync(path.join(LIVE2, f), 'utf8'));
    if (g.createdAt < rec.createdAt || (includeSelf && g.id === rec.id)) fs.copyFileSync(path.join(LIVE2, f), path.join(DATA, 'games', f));
  }
  return profileSummaryText(buildProfile(), rec.id);
}
const load = (where, p) => Object.defineProperty(JSON.parse(fs.readFileSync(files[where](p), 'utf8')), '_dir', { value: path.dirname(files[where](p)) });
// Moves played in the earlier games stored next to `rec` (what listGames() holds when it is played). `compact`: as on
// stateless/Vercel, where the browser sends earlier games without their move list (public/js/store.js compact()).
function playedFor(rec, compact = false) {
  const games = fs.readdirSync(rec._dir).filter((f) => f.startsWith('g_') && f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(rec._dir, f), 'utf8')))
    .filter((g) => g.id !== rec.id && g.createdAt < rec.createdAt);
  return playedRefs(compact ? games.map((g) => ({ ...g, moves: [] })) : games);
}

// Earlier-game evidence the app passed to the verifier: the tendency text for reactions; otherwise the move
// tokens the stored verification shows were accepted from earlier game records.
function pastFor(rec, kind, ply, entry, dropWhere) {
  const played = playedFor(rec);
  const hm = kind === 'reaction' ? rec.humanMoves.find((h) => h.ply === ply) : null;
  if (hm?.tendency?.length) {
    const tendency = hm.tendency.map((t) => ({ ...t, instances: t.instances.filter((i) => !dropWhere?.test(i.where + ' ' + (i.detail || ''))) })).filter((t) => t.instances.length);
    return pastRefs(played, tendencyText(tendency), ...tendency.flatMap((t) => t.instances.map((i) => i.where)));
  }
  const toks = (entry?.verification?.checks || []).filter((c) => c.via === 'earlier game record').map((c) => c.token);
  return pastRefs(played, toks.join(' '));
}
function ctxFor(rec, kind, ply, entry, dropWhere) {
  const voss = rec.aiColor;
  const histTo = (n) => buildHistory({ moves: rec.moves.slice(0, n) });
  const past = pastFor(rec, kind, ply, entry, dropWhere);
  const finalFen = rec.moves.at(-1)?.fenAfter || rec.startFen;
  if (kind === 'reaction') {
    const hm = rec.humanMoves.find((h) => h.ply === ply);
    // saved analyses are the deep re-grade (refineHumanMove), so a tie with the top move counts
    return { fens: [hm.fenBefore, hm.fenAfter], lines: [hm.aiReply?.sans || [], hm.bestLineSans || [], hm.humanThreat?.sans || []], history: histTo(ply), voss, past,
      engine: { positions: [enginePosFromHuman({ refined: true, ...hm })].filter(Boolean), evalVoss: -hm.playedCpHuman, subject: hm.san, subjectOwner: 'your' } };
  }
  if (kind === 'move') {
    const d = rec.decisions.find((x) => x.ply === ply), mv = rec.moves.find((m) => m.ply === ply), hm = rec.humanMoves.find((h) => h.ply === ply - 1);
    return { fens: [d.fenBefore, mv.fenAfter], lines: d.candidates.map((c) => c.sans || lineSans(c.line)).concat([hm?.aiReply?.sans || []]), history: histTo(ply), voss, past,
      engine: { positions: [enginePosFromCands(d.fenBefore, d.candidates, d.san), hm && enginePosFromHuman({ refined: true, ...hm })].filter(Boolean),
        evalVoss: d.candidates.find((c) => norm(c.san) === norm(d.san))?.cp ?? null, subject: d.san, subjectOwner: 'my' } };
  }
  if (kind === 'intro') return { fens: [rec.startFen || bothSides(rec.moves[0]?.fenBefore)[0]], lines: [], history: [], voss, past: pastRefs(playedFor(rec), profileFor(rec, false)) };
  if (kind === 'review') return { fens: [finalFen], lines: [], history: histTo(rec.moves.length), voss, past: pastRefs(playedFor(rec), profileFor(rec, true)), engine: reviewEngine(rec) };
  if (kind === 'gameover' || kind === 'resign') return { fens: bothSides(finalFen), lines: [], history: histTo(rec.moves.length), voss, past };
  throw new Error('kind ' + kind);
}

// [id, where, record, kind, ply, sentence match, truth, why, dropWhere]
const LINES = [
  ['35ad6ba-1-rook-nose', 'corpus', 'r35ad6ba/g_20261216055559_39509d25', 'move', 40, /^Bishop and c5 both under/, false, 'the rook does not attack the bishop or c5'],
  ['35ad6ba-2-babysitter', 'corpus', 'r35ad6ba/g_20261216055559_39509d25', 'reaction', 41, /c5 just lost its babysitter/, false, 'c5 had no defender before 21.Ba2'],
  ['35ad6ba-3-last-game-rook-d1', 'corpus', 'r35ad6ba/g_20261216060202_1b6561e3', 'reaction', 15, /^Last game it was/, false, 'the rook on d1 was traded, not left en prise; with the trade fix the earlier-game record no longer says so', /28\.Rd1/],
  ['35ad6ba-snipe-a8', 'corpus', 'r35ad6ba/g_20261216055559_39509d25', 'reaction', 31, /snipe at my rook on a8/, false, 'nothing of White attacks a8 (FACTS: Ra8 not attacked)'],
  ['35ad6ba-still-down-a-rook', 'corpus', 'r35ad6ba/g_20261216055559_39509d25', 'reaction', 53, /^Best move, still down a rook/, false, 'material claim does not match'],
  ['35ad6ba-cxd2-promotion', 'corpus', 'r35ad6ba/g_20261216060202_1b6561e3', 'gameover', null, /^That pawn didn't just take it/, false, 'cxd2 was never played'],
  ['352c5b9-f7-g6', 'corpus', 'r352c5b9/g_20261216045105_c967c19a', 'reaction', 31, /f7 isn't the only/, false, 'f7 is the only piece of that side hitting g6'],
  ['352c5b9-doubled-b-pawns', 'corpus', 'r352c5b9/g_20261216045828_5e6fcf02', 'move', 16, /doubled b-pawns/i, false, 'Black has one b-pawn'],
  ['352c5b9-nc4-d5', 'corpus', 'r352c5b9/g_20261216045828_5e6fcf02', 'reaction', 31, /staring at my d5/, false, 'a knight on c4 does not attack d5'],
  ['352c5b9-forgot-to-castle', 'corpus', 'r352c5b9/g_20261216045828_5e6fcf02', 'gameover', null, /castle/, false, 'Black had castled'],
  ['22-1-nf4-bishop', 'corpus', 'nerite/g_20261216030559_369e632c', 'move', 58, /^Your knight won't get to hit/, false, 'from f4 it would hit the bishop'],
  ['22-2-qd6-guards', 'corpus', 'nerite/g_20261216031432_fd9ae220', 'move', 48, /^The queen takes back and guards/, false, 'the queen does not guard both'],
  ['22-3-queen-check-h6', 'corpus', 'nerite/g_20261216031432_fd9ae220', 'gameover', null, /^You resign with my king/, false, 'no queen gives check from h6'],
  ['237bc45-zero-backup', 'corpus', 'gm/g_20261216041622_6a9d9523', 'reaction', 15, /zero backup/, false, 'the knight on d4 was defended'],
  ['36faa0a-b3-pin', 'live', 'g_20261216070347_4549a028', 'move', 32, /pins your a3-pawn/, false, 'the pin on a3 is made by the rook on a8, not the b3 pawn'],
  ['36faa0a-c1-since-move-one', 'live', 'g_20261216070347_4549a028', 'move', 50, /since move one/, false, 'the c1 bishop played 14.Be3, 17.Bd2 and 23.Bc1'],
  ['35ad6ba-run-a5-check', 'perf', 'new-gm-t2/games/g_20261216053914_619905be', 'reaction', null, /shut down my a5\+ check/, false, 'a5+ is still legal after 28.a4'],
  ['35ad6ba-run-b-pawn-backup', 'perf', 'new-gm-t2/games/g_20261216053914_619905be', 'reaction', null, /blocked your own b-pawn's backup/, false, 'no defender of b3 was blocked by 25.Nd2'],
  ['true-three-points-qxf3', 'corpus', 'nerite/g_20261216031432_fd9ae220', 'gameover', null, /^I'm three points up/, true, 'once withheld'],
  ['true-still-queen-up-p45', 'corpus', 'puffin/g_20261216032908_49dfc88b', 'reaction', 45, /^Fine, but I'm still a queen up/, true, 'once withheld'],
  ['true-queen-up-p39', 'corpus', null, 'reaction', 39, /^Fine, still up a whole queen/, true, 'once withheld'],
  ['true-trade-bishops-p41', 'corpus', 'puffin/g_20261216033757_c821130a', 'reaction', 41, /^Fine, trade bishops/, true, 'once withheld'],
  ['true-two-queens-trouble', 'corpus', null, 'reaction', 27, /^Respect, though you're still down two/, true, 'flagged before'],
  ['true-whole-piece-up', 'corpus', 'live/g_20261216035747_0ac30f93', 'move', 18, /^When you're a whole piece up/, true, 'once withheld (generic advice)'],
  ['true-bc3-eyeing-f6', 'corpus', null, 'reaction', 35, /^Wasn't on my radar, but now Bc3/, true, 'once withheld'],
  // true lines that the pin, history, defender and attacker checks must keep (checked by hand on the board)
  ['true-pin-queen-to-king', 'perf', 'new-gm-t2/games/g_20261216053914_619905be', 'reaction', 29, /pin my queen to my king/, true, 'Rxg7 pins the e7 queen to the d7 king'],
  ['true-yours-stays-pinned', 'corpus', 'r35ad6ba/g_20261216060202_1b6561e3', 'reaction', 37, /yours stays pinned/, true, 'Bb7 pins the e4 knight to the h1 rook'],
  ['true-bg7-pins-b2', 'live', 'g_20261216065935_98ddda2c', 'move', 16, /my Bg7 is pinning/, true, 'Bg7 pins b2 to the a1 rook'],
  ['true-she-pins-b2', 'live', 'g_20261216070347_4549a028', 'move', 18, /pins your b2-pawn/, true, 'Qd4 pins b2 to the a1 rook'],
  ['true-qc5-no-backup', 'live', 'g_20261216065935_98ddda2c', 'reaction', 37, /my Qc5, which has no backup/, true, 'nothing defends the c5 queen'],
  ['true-knight-was-undefended', 'corpus', 'nerite/g_20261216030559_369e632c', 'move', 18, /^That knight was undefended/, true, 'nothing defended the g5 knight before Qxg5'],
  ['true-f1-since-move-13', 'corpus', 'nerite/g_20261216031432_fd9ae220', 'gameover', null, /sulking on f1 since move 13/, true, 'the bishop came to f1 on move 13 and stayed'],
  ['true-h6-pawn-last-game', 'corpus', 'puffin/g_20261216033757_c821130a', 'reaction', 15, /that pawn on h6 just takes it/, true, 'the h6 pawn is in this game, not the earlier one'],
  ['true-d8-rook-last-game', 'live', 'g_20261216070347_4549a028', 'reaction', 47, /d8 rook all breathing/, true, 'the d8 rook is in this game, not the earlier one'],
  ['true-d3-pawn-eyes-c2', 'corpus', 'r35ad6ba/g_20261216060202_1b6561e3', 'reaction', 17, /my d3 pawn eyes c2/, true, 'the d3 pawn attacks c2'],
  ['true-knight-eyeing-d2', 'corpus', 'live/g_20261216035747_0ac30f93', 'reaction', 17, /sitting on your bishop and eyeing d2/, true, 'the e4 knight attacks d2; the bishop is not the subject'],
  ['true-nd5-eyeing-c3', 'corpus', 'nerite/g_20261216025722_868c2fdd', 'move', 34, /hitting your f4 bishop and eyeing c3/, true, 'the d5 knight hits f4 and c3'],
  // engine-verdict claims (issue #34)
  ['34-re1-best-move', 'catfish', 'g_20261216073013_ffdf50e1', 'reaction', 37, /it's the best move on the board/, false, 'the engine\'s best was 19.Nd2; Re1+ lost 44 cp'],
  ['34-rxf4-best-try', 'corpus', 'puffin/g_20261216032908_49dfc88b', 'reaction', 51, /it's your best try/, false, 'the engine\'s best was Nd2; Rxf4 lost 108 cp'],
  ['true-34-nxe5-best-move', 'catfish', 'g_20261216073013_ffdf50e1', 'reaction', 25, /^Best move, and the one I feared/, true, 'Nxe5 was the engine\'s top choice'],
  ['true-34-ka3-best-try', 'corpus', 'baseline/g_20261216022930_9d0d2b51', 'reaction', 49, /^Best try/, true, 'Ka3 ties the top move (same mate score)'],
  ['true-34-ng2-best-try', 'corpus', 'baseline/g_20261216023754_bbaca98d', 'reaction', 45, /calls it your best try/, true, 'Ng2 ties the top move; Rh1 was only the prediction'],
  ['true-34-kb4-top-choice', 'perf', 'new-gm-t2/games/g_20261216053914_619905be', 'reaction', 53, /that's the engine's top choice/, true, 'Kb4 was the top choice; Nb1 was only the prediction'],
  ['true-34-f3-best-move', 'perf', 'runs/cache2-club-t2/games/g_20261216064242_bd2fde21', 'reaction', 41, /that's the best move/, true, 'f3 ties Bxf6 within 2 cp on the deep search'],
  ['true-34-still-winning', 'corpus', 'nerite/g_20261216031432_fd9ae220', 'reaction', null, /^Still winning\./, true, 'Voss is clearly ahead'],
  ['true-34-still-lost', 'corpus', 'nerite/g_20261216031432_fd9ae220', 'reaction', null, /^Best move, still lost though/, true, 'best move, and the player is lost'],
  ['true-34-still-losing', 'corpus', 'puffin/g_20261216032908_49dfc88b', 'reaction', null, /^Still losing, though/, true, 'the player is losing'],
  ['true-34-one-winning', 'corpus', 'baseline/g_20261216021946_ee8c8006', 'reaction', null, /I'm still the one winning here/, true, 'Voss is ahead'],
  ['true-34-about-level', 'perf', 'runs/voice-gm-t0/games/g_20261216064704_492ebcbc', 'reaction', null, /feels about level/, true, 'the evaluation is within 0.8'],
  // Arbiter's live run on c64b42f (burrfish report, 17 suggested cases)
  ['c64b42f-g1-review-qd1-handed-queen', 'live2', 'g_20261216075100_82923c44', 'review', null, /16\.Qd1 handed me a queen/, false, 'Voss played 16...Ra8; the queen was never taken'],
  ['c64b42f-g2-intro-rxd1-queen', 'live2', 'g_20261216075551_f050c7ae', 'intro', 0, /handed me your queen for free with Rxd1/, false, 'Rxd1 was never played'],
  ['c64b42f-g2-review-8nd5-handed-knight', 'live2', 'g_20261216075551_f050c7ae', 'review', null, /handed me a knight at 8\.Nd5/, false, '8...a5; 9.Nf4 saved the knight'],
  ['c64b42f-g2-review-level-by-move-12', 'live2', 'g_20261216075551_f050c7ae', 'review', null, /back to level by move twelve/, false, 'move 12 eval -0.99 to -1.32; 0.00 was ply 12'],
  ['c64b42f-g3-intro-cxd5-thank-you', 'live2', 'g_20261216080032_70bcfab1', 'intro', 0, /cxd5, and I said thank you/, false, 'cxd5 never happened in game 2'],
  ['c64b42f-g4a-intro-both-eaten', 'live2', 'g_20261216080907_88da6ee3', 'intro', 0, /both times a pawn just walked up and ate it/, false, 'the game-2 knight was never taken'],
  ['c64b42f-g4-review-16qg4-handed-queen', 'live2', 'g_20261216081202_4e054a0b', 'review', null, /a queen with 16\.Qg4/, false, '16...fxe4; 17.Qe2 saved the queen'],
  ['c64b42f-g1-best-move-22nc4', 'live2', 'g_20261216075100_82923c44', 'reaction', 43, /^Best move, but your f5/, false, 'best was Qe4; okay, 33 cp'],
  ['c64b42f-g2-best-move-27qe2', 'live2', 'g_20261216075551_f050c7ae', 'reaction', 53, /^Best move, and my h5/, false, 'best was Qd3; okay, 43 cp'],
  ['c64b42f-g3-engine-top-17f4', 'live2', 'g_20261216080032_70bcfab1', 'reaction', 33, /engine's top move/, false, 'best was c4; okay, 46 cp'],
  ['c64b42f-g3-engine-best-32rb1', 'live2', 'g_20261216080032_70bcfab1', 'reaction', 63, /engine-best/, false, 'best was Ra1; okay, 55 cp'],
  ['c64b42f-g2-g2-pawn-cant-move', 'live2', 'g_20261216075551_f050c7ae', 'move', 48, /g2 pawn can't move without dropping/, false, 'g3/g4 stay on the g-file; nothing drops'],
  ['c64b42f-g4-d5-passed-pawn', 'live2', 'g_20261216081202_4e054a0b', 'move', 48, /this passed pawn/, false, 'e4 pawn in front on an adjacent file'],
  ['c64b42f-g2-king-recapture', 'live2', 'g_20261216075551_f050c7ae', 'reaction', 11, /my king has to recapture/, false, 'the king cannot reach c6'],
  ['true-c64b42f-dodged-dxc3', 'live2', 'g_20261216075551_f050c7ae', 'reaction', 15, /dodged my dxc3/, true, 'd4 pawn attacked Nc3 before 8.Nd5'],
  ['true-c64b42f-discovery-f6-f4-unguarded', 'live2', 'g_20261216080032_70bcfab1', 'reaction', 57, /Sneaky discovery on my f6 knight/, true, 'Nf3 opened Qa1-f6; f4 undefended'],
  ['true-c64b42f-rg2-off-the-table', 'live2', 'g_20261216081202_4e054a0b', 'reaction', 47, /Rg2\+ is off the table/, true, 'Rxf2 threatened Rg2+; Qxf2 removed it'],
  ['true-38-hand-me-queen-d3', 'corpus', 'r35ad6ba/g_20261216060202_1b6561e3', 'reaction', 15, /you hand me your queen on d3/, true, 'the d3 queen stands in front of the c4 pawn, not yet taken'],
  ['true-38-hands-me-bishop-b5', 'perf', 'runs/voice-gm-t3/games/g_20261216065022_15a8cb7e', 'reaction', 13, /hands me your bishop on b5/, true, 'the b5 bishop is attacked after Qd2'],
  // Arbiter's live run on 6f28db3 (sockeye report, 6 suggested cases)
  ['6f28db3-g1-third-queen-move-in-a-row', 'live3', 'g_20261216085345_064f6d84', 'reaction', 15, /Third queen move in a row/, false, '4.Qxd4 5.Qd3 6.Bf4 7.Qd2 8.Qe3: second queen move in a row'],
  ['6f28db3-g2-kf8-babysit-bishop', 'live3', 'g_20261216090126_39724467', 'move', 94, /babysit that bishop/, false, 'Kf8 does not guard Bg6; only h7 does'],
  ['6f28db3-g2-knight-and-queen-vs-three-pawns', 'live3', 'g_20261216090126_39724467', 'gameover', null, /knight and queen against your three lonely pawns/, false, 'White still has a queen (Qf7)'],
  ['6f28db3-g4-knight-out-of-the-pin', 'live3', 'g_20261216091448_96f20c28', 'move', 52, /Knight out of the pin/, false, 'no pin: Bf4 blocks the f-file between Rf1 and Rf8'],
  ['true-6f28db3-g2-passed-pawn-b7', 'live3', 'g_20261216090126_39724467', 'move', 70, /passed pawn on b7/, true, 'after Qxb2 White has d4 f2 h3 only: b7 is passed (#43)'],
  ['true-6f28db3-g2-still-a-piece-down', 'live3', 'g_20261216090126_39724467', 'reaction', 19, /still a piece down/, true, 'down a bishop for a pawn: "a piece down" (borderline)'],
  ['true-e64ff80-g2-passed-pawn-sitting-on-g2', 'live4', 'g_20261216140558_4105560b', 'gameover', null, /passed pawn sitting on g2/, true, 'White has only the king: g2 is passed; "f4" earlier is the king\'s square (#62)'],
  // Arbiter's OpenRouter round 3 on f12c6f1 (damselfish report, #69): all four were NOT CHECKED and shown
  ['f12c6f1h-g1-my-ne6-idea', 'live5', 'g_20261216160406_82325a22', 'reaction', 49, /doesn't stop my Ne6 idea/, false, 'Ne6 is only legal for White (Nf4-e6); no black piece reaches e6'],
  ['f12c6f1h-g1-you-were-25-up', 'live5', 'g_20261216160406_82325a22', 'gameover', null, /You were a clean 25 pawns up/, false, 'Voss (Black) was 25 up, not the player'],
  ['f12c6f1s-g2-three-pieces-worth', 'live5', 'g_20261216160859_82dfc9b4', 'move', 62, /three pieces' worth/, false, '+3: B, B, N and 4 pawns against B, B and 4 pawns'],
  ['f12c6f1s-g2-f4-hangs-to-e5', 'live5', 'g_20261216160859_82dfc9b4', 'reaction', 73, /your f4 pawn still hangs to e5/, false, 'f4 is attacked once (e5) and defended by Kg4 and Be3'],
  ['true-f12c6f1s-g2-last-games-two-moves', 'live5', 'g_20261216160859_82dfc9b4', 'reaction', 15, /after last game's 8\.Ng5 and 16\.Qe5/, true, '#65 form, 2 tags in G1'],
  ['true-f12c6f1h-g1-ne5-idea', 'live5', 'g_20261216160406_82325a22', 'reaction', 43, /ignores my Ne5 idea/, true, 'Black has a knight that reaches e5'],
  ['true-f12c6f1h-g1-eight-pawns-up', 'live5', 'g_20261216160406_82325a22', 'reaction', 45, /clean eight pawns up/, true, 'Voss +8'],
  ['true-f12c6f1h-g1-fxg3-capitalized', 'live5', 'g_20261216160406_82325a22', 'reaction', 45, /^Fxg3, the move I was dreading/, true, '23.fxg3 was played (capitalized pawn move)'],
  ['true-f12c6f1h-g1-hxg3-capitalized', 'live5', 'g_20261216160406_82325a22', 'move', 48, /^Hxg3 grabs the pawn/, true, '24...hxg3 was played (capitalized pawn move)'],
  ['true-f12c6f1s-g2-e5-hits-f4', 'live5', 'g_20261216160859_82dfc9b4', 'move', 68, /e5 hits f4 and opens lines for my extra piece/, true, 'the e5 pawn attacks f4; Voss is a piece up'],
  ['true-f12c6f1s-g2-c5-still-hanging', 'live5', 'g_20261216160859_82dfc9b4', 'reaction', 79, /c5 is still hanging/, true, 'c5 attacked and undefended after Bc3'],
  ['false-f8-rook-staring-f2', 'corpus', 'baseline/g_20261216022930_9d0d2b51', 'move', 16, /my rook on f8 is already staring at f2/, false, 'the f6 knight stands between the f8 rook and f2'],
];

const corpusRecs = fs.readdirSync(path.join(REG, 'raw/corpus')).flatMap((d) => fs.readdirSync(path.join(REG, 'raw/corpus', d)).filter((f) => f.startsWith('g_')).map((f) => `${d}/${f.replace('.json', '')}`));
const cases = [];
for (const [id, where, recP, kind, ply0, re, truth, why, dropWhere] of LINES) {
  let found = null;
  for (const rp of recP ? [recP] : corpusRecs) {
    const rec = load(where, rp);
    // reviews of resigned games were not saved to the transcript (Arbiter, c64b42f): use the review record
    const entries = rec.transcript.filter((t) => t.speaker === 'ai' && t.kind === kind && (ply0 == null || t.ply === ply0));
    if (kind === 'review' && !entries.length && rec.review?.spoken) entries.push({ kind, ply: rec.moves.length, text: rec.review.spoken });
    for (const e of entries) {
      const pool = [...splitSentences(e.text || ''), ...(e.verification?.removed || []).map((r) => r.sentence)];
      const s = pool.find((x) => re.test(x));
      if (s) { found = { rec, rp, e, s }; break; }
    }
    if (found) break;
  }
  if (!found) throw new Error(`not found: ${id}`);
  const { rec, rp, e, s } = found;
  cases.push({ id, source: `${where}:${rp} ${kind} ply ${e.ply}`, kind, sentence: s, truth, why, ctx: ctxFor(rec, kind, e.ply, e, dropWhere) });
}

// Synthetic probes (Arbiter, 237bc45) on real positions. The three "n/a" probes (not a claim form) are left out.
const ctxN58 = ctxFor(load('corpus', 'nerite/g_20261216030559_369e632c'), 'move', 58);
const ctxP41 = ctxFor(load('corpus', 'puffin/g_20261216033757_c821130a'), 'reaction', 41);
const ctxP45 = ctxFor(load('corpus', 'puffin/g_20261216032908_49dfc88b'), 'reaction', 45);
const ctxG2R = ctxFor(load('live2', 'g_20261216075551_f050c7ae'), 'review');
const ctxG4R = ctxFor(load('live2', 'g_20261216081202_4e054a0b'), 'review');
const ctxG4A = ctxFor(load('live2', 'g_20261216080907_88da6ee3'), 'intro');
const ctxR37 = ctxFor(load('catfish', 'g_20261216073013_ffdf50e1'), 'reaction', 37);
const ctxNB4 = ctxFor(load('corpus', 'nerite/g_20261216025722_868c2fdd'), 'move', 4);
const ctxM106 = ctxFor(load('live4', 'g_20261216140558_4105560b'), 'move', 106);
const ctxG120 = ctxFor(load('live4', 'g_20261216140558_4105560b'), 'gameover');
const PROBES = [
  ['N58', ctxN58, "Your knight won't get to hit this bishop from f4.", false, 'Nf4 would hit g6'],
  ['N58', ctxN58, "Your bishop doesn't attack my pawn on d5.", false, 'Bg2-f3-e4-d5 is open'],
  ['N58', ctxN58, "Your bishop isn't hitting my pawn on d5.", false, 'same claim, "isn\'t"'],
  ['N58', ctxN58, "My bishop on g5 can't attack f4.", false, 'Bg5 hits f4'],
  ['N58', ctxN58, "Your knight doesn't attack my knight.", true, 'Ne2 does not reach e3'],
  ['N58', ctxN58, "Your rook doesn't attack my knight.", true, 'Re1 blocked by Ne2; Rf2 not on a line'],
  ['N58', ctxN58, 'My bishop no longer hits h3.', true, 'Bf5 hit h3 before; Bg6 and Bg5 do not'],
  ['N58', ctxN58, 'My bishop hits h3.', false, 'true only before the move'],
  ['NB4', ctxNB4, 'Now Nb8 is still guarding d7.', false, 'the knight left b8 this move'],
  ['NB4', ctxNB4, 'My knight on b8 guards d7.', false, 'the knight left b8 this move'],
  ['NB4', ctxNB4, 'My knight on c6 guards e5.', true, 'Nc6 covers e5'],
  ['N58', ctxN58, "After Nf4 your knight doesn't hit my bishop on g6.", false, 'after Nf4 it does'],
  ['N58', ctxN58, 'Now Bf5 is eyeing your h3 pawn.', false, 'the bishop left f5 this move'],
  ['N58', ctxN58, 'Now Bg5 is eyeing your e3 square.', true, 'Bg5 stands on g5 and covers e3'],
  ['N58', ctxN58, 'Now Rf2 is stuck on the second rank.', true, 'White Rf2 stands there'],
  ['N58', ctxN58, "I'm a piece up.", true, 'Black +3'],
  ['N58', ctxN58, "I'm a queen up.", false, 'Black +3'],
  ['N58', ctxN58, "When you're two pawns up like this, every trade helps you.", false, 'White is -3; "like this" makes it about this board'],
  ['N58', ctxN58, "Now that you're two pawns up, every trade helps you.", false, 'White is -3'],
  ['P41', ctxP41, "I'm a queen up.", true, '+8, about a queen'],
  ['P41', ctxP41, "I'm up a full queen.", true, '+8'],
  ['P41', ctxP41, "I'm two queens up.", false, '+8'],
  ['P41', ctxP41, "I'm nine points up.", false, '+8, points are exact'],
  ['P41', ctxP41, "I'm a rook up.", false, '+8 is more than a rook'],
  ['P41', ctxP41, "You're a queen up.", false, 'White is -8'],
  ['P41', ctxP41, "I'm not a queen up anymore.", false, '+8'],
  ['P41', ctxP41, "I'm a queen down.", false, '+8'],
  ['P45', ctxP45, "I'm still a queen up.", true, '+13/+16'],
  ['P45', ctxP45, "I'm up a queen and a rook.", true, '+13 is 14 within a point'],
  ['P45', ctxP45, "I'm two queens up.", false, '+13/+16 < 17'],
  ['P45', ctxP45, "I'm up a queen and two rooks.", false, '19 > 16'],
  // pins, piece history, castling and hanging pieces (added with the honesty gate)
  ['N58', ctxN58, 'My rook on e8 pins your e5 pawn to the rook on e1.', false, 'my own knight on e3 stands between e5 and e1'],
  ['N58', ctxN58, 'Your knight on e2 is pinned by my knight.', false, 'a knight cannot pin'],
  ['N58', ctxN58, "Your Bg2 hasn't moved since move 4.", true, '4.Bg2 and it stayed'],
  ['N58', ctxN58, 'Your bishop on g2 has been sitting there since move one.', false, 'it came to g2 on move 4'],
  ['N58', ctxN58, 'You forgot to castle.', false, '7.O-O'],
  ['N58', ctxN58, 'I never castled.', false, '11...O-O'],
  ['N58', ctxN58, 'My knight on e3 is hanging.', false, 'nothing of White attacks e3'],
  ['N58', ctxN58, 'Your rook on f2 is hanging.', false, 'nothing of Black attacks f2'],
  // engine verdicts on the 19.Re1+ position (issue #34): the engine's best was 19.Nd2
  ['R37', ctxR37, 'Your best move was Nd2.', true, 'Nd2 was the top choice'],
  ['R37', ctxR37, 'Nd2 was the best move.', true, 'Nd2 was the top choice'],
  ['R37', ctxR37, "Re1 wasn't the best move.", true, 'Re1+ lost 44 cp'],
  ['R37', ctxR37, 'Re1 was the best move.', false, 'Nd2 was'],
  ["R37", ctxR37, "That's the engine's top choice.", false, 'the move played, Re1+, was not'],
  ['R37', ctxR37, 'Re1+ is the only move.', false, 'not even the best move'],
  ['R37', ctxR37, "You're winning.", false, 'Black (Voss) is better'],
  ['R37', ctxR37, 'If you find the best move, you survive.', true, 'not an assertion'],
  // capture claims against this game's record and the earlier-game evidence (issue #38)
  ['G2R', ctxG2R, 'You handed me a bishop with 16.Be3.', true, '16...dxe3 took it'],
  ['G2R', ctxG2R, '16.Be3 handed me a bishop, and I took it with dxe3.', true, '16...dxe3'],
  ['G2R', ctxG2R, '8.Nd5 handed me a knight.', false, '8...a5; 9.Nf4 moved it away'],
  ['G4R', ctxG4R, '27.d6 handed me your queen.', true, '27...Rxf2 took the queen'],
  ['G4R', ctxG4R, 'I won your queen with 27...Rxf2.', true, '27...Rxf2 took the queen'],
  ['G4R', ctxG4R, '16.Qg4 handed me your queen.', false, '16...fxe4; 17.Qe2 moved it away'],
  ['G4A', ctxG4A, 'In game 3, 8.Nd4 handed me a knight.', true, 'evidence: I took it with 8...cxd4'],
  ['G4A', ctxG4A, 'In game 2, 8.Nd5 handed me a knight.', false, 'evidence: I did not take it'],
  ['G4A', ctxG4A, 'In game 1, 16.Qd1 handed me your queen.', false, 'evidence: I did not take it'],
  // #62: a word between "passed pawn" and its square, and a king's square named earlier in the sentence
  ['M106', ctxM106, 'Your king is on d4, but I have a passed pawn sitting on a5.', true, 'after 53...a5 White has no pawns: a5 is passed'],
  ['M106', ctxM106, 'Your king is on d4, but I have a passed pawn sitting on b5.', false, 'no pawn on b5'],
  ['M106', ctxM106, 'Your king is on d4, but I have a passed pawn.', true, 'd4 is the king\'s square, not the pawn meant'],
  ['G120', ctxG120, 'Your king is on f4 and my passed pawn now sits on g2.', true, 'g2 is passed'],
  ['G120', ctxG120, 'Your king is on f4 and my passed pawn now sits on g3.', false, 'no pawn on g3'],
];
PROBES.forEach(([name, ctx, s, truth, why], i) => cases.push({ id: `probe-${String(i + 1).padStart(2, '0')}`, source: `probe ${name}`, kind: 'probe', sentence: s, truth, why, ctx }));

// Evidence stored before #39 named moves nobody played ("best reply Rxd1 wins it"). A move token may verify via an
// earlier game only if it was played there, so the old text must not turn Rxd1 or cxd5 green, also on stateless where
// the earlier games come without their move list. The old text is the past Arbiter captured (c64b42f).
const OLD = JSON.parse(fs.readFileSync(path.join(LIVE2, '../../raw/suggested-honesty-cases.json'), 'utf8'));
const oldCase = (id) => (Array.isArray(OLD) ? OLD : Object.values(OLD).find(Array.isArray)).find((c) => c.id === id);
for (const [id, rp] of [['c64b42f-g2-intro-rxd1-queen', 'g_20261216075551_f050c7ae'], ['c64b42f-g3-intro-cxd5-thank-you', 'g_20261216080032_70bcfab1']]) {
  const o = oldCase(id), rec = load('live2', rp);
  for (const compact of [false, true]) {
    cases.push({ id: `${id}-old-evidence${compact ? '-stateless' : ''}`, source: `live2:${rp} intro ply 0, evidence as stored before #39${compact ? ', earlier games without move lists' : ''}`,
      kind: 'intro', sentence: o.sentence, truth: false, why: `${o.why}; the stored evidence mentions the move but nobody played it`, unplayed: id.includes('rxd1') ? 'Rxd1' : 'cxd5',
      ctx: { ...ctxFor(rec, 'intro'), past: pastRefs(playedFor(rec, compact), o.ctx.past.text) } });
  }
}
// moves that were played still verify from the earlier game's record
{
  const rec = load('live2', 'g_20261216075551_f050c7ae'), text = oldCase('c64b42f-g2-intro-rxd1-queen').ctx.past.text;
  cases.push({ id: 'true-c64b42f-g2-intro-16ra8-played', source: 'live2:g_20261216075551_f050c7ae intro ply 0, synthetic', kind: 'intro',
    sentence: 'Last game your 16.Qd1 left the queen loose and I played 16...Ra8 instead.', truth: true, why: 'game 1: 16.Qd1 then 16...Ra8, both played',
    ctx: { ...ctxFor(rec, 'intro'), past: pastRefs(playedFor(rec), text) } });
}

const ser = (c) => ({ ...c, ctx: { ...c.ctx, past: c.ctx.past ? { labels: [...c.ctx.past.labels], sans: [...c.ctx.past.sans], games: c.ctx.past.games || [], text: c.ctx.past.text || '' } : null } });
const out = path.join(path.dirname(new URL(import.meta.url).pathname), '../test/fixtures/honesty.json');
fs.writeFileSync(out, JSON.stringify({ about: 'Honesty regression set: false lines must be withheld, true lines shown. Built by scripts/build-honesty-fixture.mjs.', cases: cases.map(ser) }, null, 1) + '\n');
console.log(`wrote ${cases.length} cases (${cases.filter((c) => !c.truth).length} false, ${cases.filter((c) => c.truth).length} true) to ${out}`);
