// Exercise both live emitters, the saved verifier and the browser receipt
// with scripted text and one local candidate. No engine or model is started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineContext, reverifyLine } from '../server/saved-lines.js';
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

async function live(kind, text, brief = false) {
  const g = Game.create({ humanColor: 'w' });
  for (const san of 'Nf3 d5 Nd4 e5 Nb3 Nf6 e3 Be7 d3'.split(' ')) {
    const before = g.fen, move = g.chess.move(san);
    g.pushMove(move, move.color === 'w' ? 'human' : 'ai', before);
  }
  const events = [], emit = e => events.push(e);
  if (kind === 'move') {
    g.startRead = g.startPonder = g.checkPredictions = () => null;
    deps.llmJson = async (_, opts, { onPartial }) => {
      const data = { chosen_move: 'a6', objectives: [], predictions: { likely: [], hope: [], worry: [] }, commentary: text };
      onPartial(JSON.stringify(data));
      return { data, meta: {} };
    };
    await g.aiTurn(emit, { main: { depth: 1, lines: [{ pv: ['a7a6'], score: { cp: 0 }, depth: 1 }] } });
  } else {
    deps.llmStream = async (_, opts, { onText }) => {
      for (const s of splitSentences(text)) onText(s + ' ');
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
  const render = verification => receiptHtml({ ...end, sentences, verification, kindName: kind }, sentences.length - 1, g.rec, () => '');
  const html = render(end.verification);
  assert.equal(render(saved.verification), html);
  return { end, html, ctx, saved };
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
