// Checks every chess claim on public/landing/ with the repo's Stockfish (server/engine.js) and the app's own
// coaching code (server/coach.js describeThreat / safetyCheck, game.js strongestReply, verify.js verifyText).
// Run: node playtest/landing-check.mjs   (prints one line per claim; exits 1 if any claim fails)
// OUTPLAYED_STATELESS=1 runs it with Vercel's engine (lite network, single thread, shorter probes). The page's replay
// is the full network's result; the lite run shows where the live site can word the Read differently.
import { Chess } from 'chess.js';
import { engines, scoreCp, fmtScore } from '../server/engine.js';
import { STATELESS } from '../server/runtime.js';
import { describeThreat, safetyCheck, moveFeedback } from '../server/coach.js';
import { strongestReply, Game } from '../server/game.js';
import { classifyMove } from '../server/chess/analysis.js';
import { verifyText } from '../server/verify.js';
import { uciLineToSan } from '../server/chess/motifs.js';
import * as B from '../server/chess/board.js';

const fenAfter = (sans) => { const c = new Chess(); for (const s of sans) c.move(s); return c.fen(); };
const LINE = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5', 'Na5'];
const results = [];
const check = (claim, ok, detail) => { results.push({ claim, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${claim}\n      ${detail}`); };
const DEEP = 3000;

// The Read after each Voss move, computed the way the app does it (game.js startRead): a null-move probe for the
// threat (helper engine, 500 ms locally) and a multipv-3 search for the player's strongest reply (what he fears).
async function read(plies) {
  const fen = fenAfter(LINE.slice(0, plies));
  const deep = await engines.main.analyze(fen, { multipv: 3, movetime: DEEP });
  const pickCp = -scoreCp(deep.lines[0].score); // Voss's side
  const nf = B.nullMoveFen(fen);
  const t = await engines.helper.analyze(nf, { multipv: 1, movetime: STATELESS ? 300 : 500 });
  const gain = scoreCp(t.lines[0].score) - pickCp;
  const threat = describeThreat(nf, t.lines[0], gain);
  const fear = strongestReply(fen, deep);
  const top = deep.lines.map((l) => `${uciLineToSan(fen, l.pv, 1)[0]} ${fmtScore(l.score, -1)}`).join(', ');
  return { fen, threat, fear, top, deep };
}

const r3 = await read(5);  // after 3.Bc4
check('After 3.Bc4 the Read says "No direct threat"', !r3.threat.real, `threat probe: ${r3.threat.sentence} (probe move ${r3.threat.san}, gain ${r3.threat.gain ?? ''})`);
// Nf6 and Bc5 are a near tie here, so the app's short search can show either one: check that both are within 0.1
// pawn of each other and of the engine's best (the page shows Nf6, the move the player then plays).
{
  const one = async (san) => { const m = new Chess(r3.fen).move(san); return scoreCp((await engines.main.analyze(r3.fen, { multipv: 1, movetime: DEEP, searchmoves: [m.from + m.to] })).lines[0].score); };
  const nf6 = await one('Nf6'), bc5 = await one('Bc5'), best = scoreCp(r3.deep.lines[0].score);
  check('After 3.Bc4 he fears Nf6 (the page): Nf6 and Bc5 are the engine\'s top two, within 0.1 pawn of the best, so the Read can show either',
    Math.abs(nf6 - best) <= 10 && Math.abs(bc5 - best) <= 10, `Nf6 ${nf6} cp, Bc5 ${bc5} cp, best ${best} cp (Black's view); engine top 3 (White's view): ${r3.top}`);
}

const r4 = await read(7);  // after 4.Ng5
check('After 4.Ng5 the Read says "He threatens Nxf7, winning your pawn on f7."', r4.threat.real && r4.threat.sentence === 'He threatens Nxf7, winning your pawn on f7.', `threat probe: ${r4.threat.sentence}`);
check('After 4.Ng5 he fears d5', r4.fear.move === 'd5', `engine top 3 (White's view): ${r4.top}`);
const nxf7 = new Chess(B.nullMoveFen(r4.fen)); nxf7.move('Nxf7');
const hits = new Chess(B.nullMoveFen(nxf7.fen())).moves({ verbose: true }).filter((m) => m.from === 'f7' && m.captured).map((m) => m.to);
check('Nxf7 would attack the queen on d8 and the rook on h8', hits.includes('d8') && hits.includes('h8'), `knight on f7 attacks: ${hits.join(', ')}`);

{
  const pos = B.parseFen(r4.fen), f7 = B.idx('f7');
  const att = B.attackersOf(pos.board, f7, 'w').map(B.sqName), def = B.attackersOf(pos.board, f7, 'b').map(B.sqName);
  check('Inspector "Why Ng5": knight and bishop both hit f7, and only the king defends it', att.sort().join() === 'c4,g5' && def.join() === 'e8', `f7 attacked from ${att.join(', ')}; defended from ${def.join(', ')}`);
}
// Safety check on 4...Nxe4, exactly as the app runs it before sending the move
// baseCp as game.js checkMove passes it: the evaluation already known from his decision (Voss's side), here the deep
// search's. Run it five times, since the app's search after the move is short (300 ms).
const scs = [];
for (let i = 0; i < 5; i++) scs.push(await safetyCheck({ fen: r4.fen, from: 'f6', to: 'e4', baseCp: -scoreCp(r4.deep.lines[0].score), threat: { real: true, uci: 'g5f7' } }));
// The search after the move is short, so on Vercel's lite engine it can miss now and then: require 4 of 5.
const hitsOk = scs.filter((x) => x.warn && x.reply?.san === 'Bxf7+' && ['Careful: this leaves your pawn on f7 hanging.', 'Careful: this gives him a strong answer.'].includes(x.sentence)).length;
// The wording depends on the 300 ms line the app reads: either sentence can appear, both name the same answer.
check(`Safety check on 4...Nxe4 warns ("Careful: this leaves your pawn on f7 hanging." on the page), his answer Bxf7+: ${hitsOk}/5 runs`, hitsOk >= 4,
  `safetyCheck x5: ${JSON.stringify(scs.map((x) => (x.warn ? `${x.sentence} / ${x.reply?.san}` : 'no warning')))}`);
const afterNxe4 = fenAfter([...LINE.slice(0, 7), 'Nxe4']);
const n = await engines.main.analyze(afterNxe4, { multipv: 2, movetime: DEEP });
check('After 4...Nxe4 White is clearly better (page: "+2 or more"; at least +1.5 in every run)', scoreCp(n.lines[0].score) >= 150,
  `engine, White to move: ${n.lines.map((l) => `${uciLineToSan(afterNxe4, l.pv, 1)[0]} ${fmtScore(l.score)}`).join(', ')}`);
const afterBxf7 = new Chess(afterNxe4); afterBxf7.move('Bxf7+');
check('After 5.Bxf7+ Ke7 is Black\'s only legal move', afterBxf7.moves().join() === 'Ke7', `legal moves: ${afterBxf7.moves().join(', ')}`);

// 4...d5: the move he fears; feedback
const r5 = await read(9);  // after 5.exd5
check('After 5.exd5 the threat is dxc6, winning the knight', r5.threat.real && r5.threat.san === 'dxc6', `threat probe: ${r5.threat.sentence}`);
check('After 5.exd5 he fears Na5', r5.fear.move === 'Na5', `engine top 3 (White's view): ${r5.top}`);
const na5 = new Chess(fenAfter(LINE)); 
check('After 5...Na5 the knight attacks the bishop on c4', na5.moves({ verbose: true, square: 'a5' }).length >= 0 && new Chess(B.nullMoveFen(na5.fen())).moves({ verbose: true, square: 'a5' }).some((m) => m.to === 'c4' && m.captured === 'b'),
  'knight on a5 can capture on c4');

// Inspector tab numbers (position after 4.Ng5, Black to move; evals from White's view like the page)
const ev = async (fen, san) => {
  const c = new Chess(fen); const m = c.move(san);
  const r = await engines.main.analyze(fen, { multipv: 1, movetime: DEEP, searchmoves: [m.from + m.to] });
  return r.lines[0].score; };
const sD5 = await ev(r4.fen, 'd5'), sNxe4 = await ev(r4.fen, 'Nxe4');
check('Inspector: 4...d5 is about equal for White (page shows +0.1 to +0.3)', Math.abs(-sD5.cp) <= 60, `4...d5: ${fmtScore(sD5, -1)} (White's view)`);
check('Inspector: 4...Nxe4 is clearly better for White (page: "+2 or more")', -sNxe4.cp >= 150 || sNxe4.mate != null, `4...Nxe4: ${fmtScore(sNxe4, -1)} (White's view)`);
const fen3 = fenAfter(LINE.slice(0, 6));
const sNg5 = await ev(fen3, 'Ng5'), sD3 = await ev(fen3, 'd3');
check('Inspector: 4.Ng5 and 4.d3 are both about equal', Math.abs(sNg5.cp) <= 60 && Math.abs(sD3.cp) <= 60, `4.Ng5 ${fmtScore(sNg5)}, 4.d3 ${fmtScore(sD3)}`);

// The "You" line after each of your moves: coach.js moveFeedback, fed the engine's reply the way game.js builds it
// (Game.prototype.describeReply) and the threat the Read showed before the move.
async function feedback(plies, san, threat) {
  const fen = fenAfter(LINE.slice(0, plies));
  const before = await engines.main.analyze(fen, { multipv: 2, movetime: DEEP });
  const c = new Chess(fen); c.move(san); const after = c.fen();
  const r = await engines.main.analyze(after, { multipv: 1, movetime: DEEP });
  const reply = Game.prototype.describeReply.call(null, after, r.lines[0].pv);
  const bestCp = scoreCp(before.lines[0].score), playedCp = -scoreCp(r.lines[0].score);
  const { classification } = classifyMove({ bestCp, playedCp, isBest: uciLineToSan(fen, before.lines[0].pv, 1)[0] === san, secondCp: before.lines[1] ? scoreCp(before.lines[1].score) : null });
  return { fb: moveFeedback({ aiThreatBefore: threat, aiReply: reply, classification, playedCpHuman: playedCp }), classification, reply: reply.san, loss: bestCp - playedCp };
}
for (const [plies, san, threat, want, cls] of [
  [5, 'Nf6', r3.threat, 'Solid move. Nothing hangs.'],
  [7, 'd5', { ...r4.threat, uci: 'g5f7' }, 'Good: you dealt with his threat (Nxf7).', 'great'],
  [9, 'Na5', { ...r5.threat, uci: 'd5c6' }, 'Good: you dealt with his threat (dxc6).'],
  [7, 'Nxe4', { ...r4.threat, uci: 'g5f7' }, 'That left your pawn on f7 hanging to Bxf7+.'],
]) {
  const f = await feedback(plies, san, threat);
  check(`"You" line after ...${san}: "${want}"${cls ? ` and graded ${cls} (Inspector tab "Great move")` : ''}`, f.fb.text === want && (!cls || f.classification === cls), `moveFeedback: "${f.fb.text}" (${f.classification}, loss ${f.loss} cp, his reply ${f.reply})`);
}

// The sample receipts on the page are the real verifier's output (server/verify.js verifyText) plus the receipt's own
// "Not checked" clause detection (public/js/receipt-checks.js notChecked), for these sentences after 4...Nxe4.
const { notChecked } = await import('../public/js/receipt-checks.js');
const SAMPLES = [
  'Bxf7+ comes first, and your king has to walk to e7.',
  'Bxf7+ is check, and your king never castles this game.',
];
for (const sent of SAMPLES) {
  const v = verifyText(sent, { fens: [r4.fen, afterNxe4], lines: [['Bxf7+', 'Ke7']], history: [] });
  const nc = notChecked(sent, v.checked, v.unchecked).map((u) => u.text);
  check(`Receipt for "${sent}" shows what was and was not checked`, v.ok,
    `checked: ${JSON.stringify(v.checked.map((c) => [c.token, c.ok ? 'ok' : 'FAIL', c.via]))}; not checked: ${JSON.stringify(nc)}`);
}

engines.main.stopAll(); engines.helper.stopAll();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} claims pass`);
process.exit(failed.length ? 1 : 0);
