// Issue #34: Voss said of 19.Re1+ "it's the best move on the board" when the engine's best was 19.Nd2; his reaction
// prompt read "Engine verdict: Best; their best was Nd2" (a quick-look grade, not the engine's top choice).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-engineclaims-'));
const { Game, deps } = await import('../server/game.js');
const { humanMoveBlock } = await import('../server/prompts.js');
const real = { ...deps };
after(() => { Object.assign(deps, real); fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true }); });

test('the reaction prompt does not call a non-top move "Best"', () => {
  const a = { classification: 'best', isBest: false, bestSan: 'Nd2', san: 'Re1+', bestCpHuman: -1149, playedCpHuman: -1193, facts: [], changes: [], attacksNow: [],
    humanThreat: null, aiReply: null, aiThreatBefore: null, tags: [] };
  const text = humanMoveBlock(a);
  assert.doesNotMatch(text, /Engine verdict: Best;/);
  assert.match(text, /top choice was Nd2/);
  assert.match(humanMoveBlock({ ...a, isBest: true, bestSan: 'Re1+' }), /Engine verdict: Best \(the engine's top choice\)/);
});

test('a spoken line saves which claims were not checked', async () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  const fen = new Chess().fen();
  deps.llmStream = async (role, opts, { onText }) => { const text = 'Well played. Your knight is now staring at a protected piece.'; onText(text + ' '); return { text, meta: {} }; };
  const res = await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 0, emit: () => {},
    verifyCtx: { fens: [fen], lines: [], history: [], past: null, voss: g.rec.aiColor, engine: { positions: [], evalVoss: 0, subject: null } } });
  const u = res.entry.verification.unchecked;
  assert.equal(u.length, 1, JSON.stringify(u));
  assert.equal(u[0].sentence, 'Your knight is now staring at a protected piece.');
  assert.ok(u[0].claims.some((c) => c.kind === 'defence'));
});

test('a best-move claim about the move just played is checked against the engine verdict', async () => {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  const c = new Chess(); const before = c.fen(); c.move('e4');
  const say = async (text, pos) => {
    deps.llmStream = async (role, opts, { onText }) => { onText(text + ' '); return { text, meta: {} }; };
    return (await g.speak({ kind: 'reaction', system: 's', prompt: 'p', ply: 1, emit: () => {},
      verifyCtx: { fens: [before, c.fen()], lines: [], history: [], past: null, voss: 'b', engine: { positions: [pos], evalVoss: -30, subject: 'e4', subjectOwner: 'your' } } })).text;
  };
  assert.equal(await say("Fine, that's the best move.", { fen: before, top: ['d4'], played: 'e4', only: null }), '');
  assert.equal(await say("Fine, that's the best move.", { fen: before, top: ['e4'], played: 'e4', only: null }), "Fine, that's the best move.");
});

test('fallback distinguishes a precise top choice from other best moves', async () => {
  const { verifyEngineClaims } = await import('../server/verify-engine.js');
  const fen = new Chess().fen();
  const engine = { positions: [{ fen, top: ['d4', 'e4'] }] };
  const check = text => verifyEngineClaims(text, { engine }).checked;
  assert.equal(check('e4 was the best move.')[0].ok, true);
  assert.equal(check('e4 was the top choice.')[0].ok, false);
  assert.equal(check('d4 was the top choice.')[0].ok, true);
  assert.deepEqual(check('If e4 was the top choice, I would be surprised.'), []);
  engine.positions[0].top = [];
  assert.deepEqual(check('e4 was the top choice.'), []);
  const board = new Chess();
  board.move('Nf3');
  board.move('Nc6');
  engine.positions.push({ fen: board.fen(), top: ['e4'] });
  assert.deepEqual(check('1.e4 was the top choice.'), []);
});

test('a date selects a single fallback board before testing ambiguity', async () => {
  const { verifyEngineClaims } = await import('../server/verify-engine.js');
  const board = new Chess();
  const early = { fen: board.fen(), top: ['e4'] };
  board.move('Nf3');
  board.move('Nc6');
  const later = { fen: board.fen(), top: ['d4', 'e4'] };
  const check = text => verifyEngineClaims(text, { engine: { positions: [early, later] } }).checked.map(c => c.ok);
  assert.deepEqual(check('The top choice was 1.e4.'), [true]);
  assert.deepEqual(check('2.e4 was the top move.'), [false]);
  assert.deepEqual(check('The best move was 2.e4.'), [true]);
  assert.deepEqual(check('e4 was the top move.'), []);
});

test('a streamed or saved capture cannot borrow the other player’s rook', async t => {
  const { reverifyLine } = await import('../server/saved-lines.js');
  const fens = ['8/K1bPk3/4P2p/8/6pP/6r1/6P1/8 b - - 3 48'];
  const game = Game.create({ humanColor: 'w', trash: 2 });
  const ctx = { fens, history: [], voss: 'b' };
  const text = 'White’s rook on the g-file can take the g2 pawn for free. Black’s rook on the g-file can take the g2 pawn for free.';
  const events = [];
  t.mock.method(deps, 'llmStream', async (_, opts, { onText }) => {
    onText(text.slice(0, 5));
    onText(text.slice(5));
    return { text, meta: {} };
  });
  await game.speak({ kind: 'reaction', system: '', prompt: '', ply: 0, emit: e => events.push(e), verifyCtx: ctx });
  const expected = text.slice(text.indexOf('Black'));
  assert.equal(events.filter(e => e.type === 'speech_part').map(e => e.text).join(' '), expected);
  for (const line of [events.at(-1), reverifyLine({ text }, ctx)]) {
    assert.equal(line.text, expected);
    assert.deepEqual(line.verification.checks.map(c => [c.ok, c.span]), [[false, [43, 56]], [true, [43, 56]]]);
    assert.match(line.verification.checks[1].via, /Rxg2/);
  }
});
