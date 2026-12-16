// Exercise both live emitters, the saved verifier and the browser receipt
// with scripted text and one local candidate. No engine or model is started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineContext, reverifyLine, reverifyRecord, VERIFIER_STAMP } from '../server/saved-lines.js';
import { assignChecks, tally } from '../public/js/receipt-checks.js';
import { scrubText, splitSentences } from '../server/verify.js';

process.env.OUTPLAYED_DATA_DIR = mkdtempSync(join(tmpdir(), 'current-game-'));
delete process.env.OUTPLAYED_STATELESS;
const { Game, deps } = await import('../server/game.js');
const { reactionWordCeiling } = await import('../server/prompts.js');
const hooks = registerHooks({ resolve(specifier, ctx, next) {
  return next(specifier === '/vendor/chess.js/chess.js' ? 'chess.js' : specifier, ctx);
} });
const { receiptHtml } = await import('../public/js/receipts.js');
hooks.deregister();
const real = { ...deps };
after(() => {
  Object.assign(deps, real);
  rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true });
});

async function live(kind, text, brief = false, score = 'Nf3 d5 Nd4 e5 Nb3 Nf6 e3 Be7 d3') {
  const g = Game.create({ humanColor: 'w' });
  for (const san of score.split(' ')) {
    const before = g.fen, move = g.chess.move(san);
    g.pushMove(move, move.color === 'w' ? 'human' : 'ai', before);
  }
  const events = [], emit = e => events.push(e);
  if (kind === 'move') {
    g.startRead = g.startPonder = g.checkPredictions = () => null;
    const san = g.chess.moves().includes('a6') ? 'a6' : 'b6';
    deps.llmJson = async (_, opts, { onPartial }) => {
      const data = { chosen_move: san, objectives: [], predictions: { likely: [], hope: [], worry: [] }, commentary: text };
      const json = JSON.stringify(data);
      for (let i = 0; i < json.length; i += 7) onPartial(json.slice(0, i + 7));
      return { data, meta: {} };
    };
    await g.aiTurn(emit, { main: { depth: 1, lines: [{ pv: [san[0] + '7' + san], score: { cp: 0 }, depth: 1 }] } });
  } else {
    deps.llmStream = async (_, opts, { onText }) => {
      for (const char of text) onText(char);
      return { text, meta: {} };
    };
    await g.speak({ kind, ply: 9, emit, verifyCtx: lineContext(g.rec, { kind, ply: 9 }),
      wordCeiling: brief ? reactionWordCeiling('brief') : null });
  }
  const end = events.find(e => e.type === 'speech_end');
  assert.ok(end);
  assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), splitSentences(end.text));
  const entry = g.rec.transcript.find(e => e.id === end.id);
  assert.deepEqual(entry.verification, end.verification);
  const ctx = lineContext(g.rec, entry);
  const saved = reverifyLine(entry, ctx) || entry;
  assert.equal(saved.text, end.text);
  const sentences = splitSentences(end.text);
  const render = verification => sentences.map((_, i) => receiptHtml({ ...end, sentences, verification, kindName: kind }, i, g.rec, () => ''));
  const receipts = render(end.verification);
  const assigned = assignChecks(sentences, end.verification);
  const reload = JSON.parse(JSON.stringify(g.rec));
  assert.equal(reload.verifiedWith, VERIFIER_STAMP);
  assert.equal(reverifyRecord(reload), 0);
  const restored = reload.transcript.find(e => e.id === end.id);
  assert.deepEqual(render(restored.verification), receipts);
  reload.verifiedWith = 'previous';
  reverifyRecord(reload);
  assert.equal(reload.verifiedWith, VERIFIER_STAMP);
  assert.equal(restored.text, end.text);
  assert.deepEqual(render(restored.verification), receipts);
  assert.deepEqual(assignChecks(sentences, restored.verification), assigned);
  assert.deepEqual(render(saved.verification), receipts);
  return { end, html: receipts.at(-1), receipts, assigned, ctx, saved };
}

for (const kind of ['reaction', 'move']) {
  test(kind + ' uses the preceding accepted sentence live and on reload', async () => {
    const anchor = 'Remember 2.Nd4?';
    for (const [sentence, ok] of [
      ['And one move later it landed on b3.', true], ['Two moves later it landed on b3.', false],
      ['Three moves later it is sitting on b3.', true], ['And one move later it is sitting on b3.', false],
    ]) {
      const text = anchor + ' ' + sentence;
      const { end, html, ctx, saved } = await live(kind, text);
      assert.equal(end.text, ok ? text : anchor);
      assert.equal(scrubText(text, ctx).text, end.text);
      for (const v of [end.verification, saved.verification]) {
        assert.equal(v.checks.find(c => /moves? later/.test(c.token))?.ok, ok);
        assert.equal(v.removed.length, Number(!ok));
      }
      if (ok) {
        assert.match(html, /game-record claim/);
        assert.doesNotMatch(html, /Passed the check|attack \/ defence statement|material count/);
      }
    }
  });
}

test('a stationary piece has position evidence but no guessed elapsed time', async () => {
  const text = 'One move later, your queen is sitting on d1.';
  const { end, html } = await live('reaction', text);
  assert.equal(end.text, text);
  assert.match(html, /game-record claim/);
  assert.match(html, /elapsed moves/);
  assert.doesNotMatch(html, /Passed the check|material count/);
});

test('a brief replacement cannot use the draft as a timing anchor', async () => {
  const { end } = await live('reaction', 'Remember 2.Nd4? Final: Two moves later it landed on b3.', true);
  assert.equal(end.text, 'Two moves later it landed on b3.');
  assert.ok(!end.verification.checks.some(c => c.token === '2.Nd4'));
  assert.ok(end.verification.unchecked.some(u => u.claims.some(c => c.kind === 'elapsed moves')));
});

test('a rejected brief revision leaves the verified anchor and its receipt intact', async () => {
  const { end } = await live('reaction', 'Remember 2.Nd4? Final: Qxh7 is mate.', true);
  assert.equal(end.text, 'Remember 2.Nd4?');
  assert.ok(end.verification.checks.some(c => c.ok && c.token === '2.Nd4'));
  assert.equal(end.verification.removed.length, 1);
});

for (const kind of ['reaction', 'move']) {
  test(kind + ' traces each half of castling independently', async () => {
    const score = 'e4 e5 Nf3 Nc6 Bc4 Nf6 O-O d6 Re1';
    for (const [start, end, ok] of [
      ['king went to g1', 'landed on e1', false],
      ['rook went to f1', 'landed on e1', true],
      ['rook went to f1', 'is sitting on g1', false],
      ['king went to g1', 'is sitting on g1', true],
    ]) {
      const text = 'On move four your ' + start + ', and one move later it ' + end + '.';
      const result = await live(kind, text, false, score);
      assert.equal(result.end.text, ok ? text : '');
      assert.equal(result.end.verification.checks.find(c => /move later/.test(c.token))?.ok, ok);
    }
  });

  test(kind + ' keeps repeated-square evidence on its original sentence', async () => {
    for (const correct of [true, false]) {
      const anchor = 'Remember 3.Nb3?';
      const text = anchor + (correct ? ' Two' : ' One') + ' moves later your knight is sitting on b3.';
      const { end, assigned, receipts, ctx } = await live(kind, text);
      assert.equal(end.text, correct ? text : anchor);
      assert.deepEqual(assigned.shown[0].map(c => c.token), ['3.Nb3']);
      assert.doesNotMatch(receipts[0], /game-record claim/);
      const claims = correct ? assigned.shown[1] : assigned.withheld[0];
      assert.equal(claims.length, 2);
      assert.ok(claims.some(c => c.ok && c.token.includes('sitting on b3')));
      if (correct) assert.match(receipts[1], /2 game-record claims/);
      assert.equal(tally([{ verification: end.verification }]).checked, correct ? 3 : 1);
      const scrubbed = scrubText(text, ctx);
      assert.deepEqual(assignChecks(splitSentences(scrubbed.text), scrubbed), assigned);
    }
  });

  test(kind + ' uses a recorded date for an explicit different subject', async () => {
    for (const subject of ['your queen is sitting on d1', 'your pawn is sitting on d3', 'my knight is sitting on f6']) {
      for (const [n, ok] of [['Three', true], ['Two', false]]) {
        const text = 'Remember 2.Nd4? ' + n + ' moves later ' + subject + '.';
        const { end } = await live(kind, text);
        assert.equal(end.text, ok ? text : 'Remember 2.Nd4?');
        assert.equal(end.verification.checks.find(c => /moves later/.test(c.token))?.ok, ok);
      }
    }
  });

  test(kind + ' bounds unknown intervals by the game, without certifying them', async () => {
    for (const subject of ['your queen is sitting on d1', 'your pawn is sitting on d3']) {
      const { end, html } = await live(kind, 'One move later, ' + subject + '.');
      assert.ok(end.text);
      assert.match(html, /elapsed moves/);
      assert.ok(!end.verification.checks.some(c => /move later/.test(c.token)));
      const impossible = await live(kind, 'Ninety moves later, ' + subject + '.');
      assert.equal(impossible.end.text, '');
    }
  });
}

test('a rejected draft cannot supply evidence to a repeated square', async () => {
  const { end, assigned, html } = await live('reaction', 'Remember 3.Nb3? Final: Your knight is sitting on b3 and Qxh7 is mate.', true);
  assert.equal(end.text, 'Remember 3.Nb3?');
  assert.deepEqual(assigned.shown[0].map(c => c.token), ['3.Nb3']);
  assert.ok(assigned.withheld[0].some(c => c.ok && /sitting on b3/.test(c.token)));
  assert.doesNotMatch(html, /game-record claim/);
});

test('identical wording can be withheld and shown under different time references', async () => {
  const sentence = 'One move later it landed on b3.';
  const { assigned, end } = await live('reaction', 'Remember 1.Nf3? ' + sentence + ' Remember 2.Nd4? ' + sentence);
  assert.equal(end.text, 'Remember 1.Nf3? Remember 2.Nd4? ' + sentence);
  assert.equal(assigned.shown[2][0].ok, true);
  assert.equal(assigned.withheld[0][0].ok, false);
});
