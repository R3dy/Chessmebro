// Exercise both live emitters, the saved verifier and the browser receipt
// with scripted text and one local candidate. No engine or model is started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// The store captures its directory on first import, including through
// saved-lines -> callbacks -> profile. Load the whole app graph afterwards.
const testDir = mkdtempSync(join(tmpdir(), 'current-game-'));
process.env.OUTPLAYED_DATA_DIR = testDir;
delete process.env.OUTPLAYED_STATELESS;
const { lineContext, reverifyLine, reverifyRecord, VERIFIER_STAMP } = await import('../server/saved-lines.js');
const { compact } = await import('../public/js/store.js');
const { assignChecks, tally } = await import('../public/js/receipt-checks.js');
const { scrubText, splitSentences } = await import('../server/verify.js');
const { DATA_DIR, paths, saveGame } = await import('../server/store.js');
assert.equal(DATA_DIR, testDir);
const { engines } = await import('../server/engine.js');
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
  rmSync(testDir, { recursive: true, force: true });
});

async function live(kind, text, brief = false, score = 'Nf3 d5 Nd4 e5 Nb3 Nf6 e3 Be7 d3', humanColor = 'w', candidate) {
  const g = Game.create({ humanColor });
  play(g, score);
  return verifyLive(g, kind, text, brief, undefined, candidate);
}

function play(g, score) {
  for (const san of score.split(' ')) {
    const before = g.fen, move = g.chess.move(san);
    g.pushMove(move, move.color === g.rec.humanColor ? 'human' : 'ai', before);
  }
}

async function verifyLive(g, kind, text, brief, question, candidate, others = []) {
  const events = [], emit = e => events.push(e);
  if (kind === 'move') {
    g.startRead = g.startPonder = g.checkPredictions = () => null;
    const san = candidate ?? (g.chess.moves().includes('a6') ? 'a6' : 'b6');
    const move = g.chess.moves({ verbose: true }).find(m => m.san === san);
    deps.llmJson = async (_, opts, { onPartial }) => {
      const data = { chosen_move: san, objectives: [], predictions: { likely: [], hope: [], worry: [] }, commentary: text };
      const json = JSON.stringify(data);
      for (let i = 0; i < json.length; i += 7) onPartial(json.slice(0, i + 7));
      return { data, meta: {} };
    };
    await g.aiTurn(emit, { main: { depth: 1, lines: [{ pv: [move.from + move.to], score: { cp: 0 }, depth: 1 }] } });
  } else {
    deps.llmStream = async (_, opts, { onText }) => {
      for (const char of text) onText(char);
      return { text, meta: {} };
    };
    if (kind === 'answer') await g.ask(question, emit);
    else await g.speak({ kind, ply: 9, emit, verifyCtx: lineContext(g.rec, { kind, ply: 9 }),
      wordCeiling: brief ? reactionWordCeiling('brief') : null });
  }
  const end = events.find(e => e.type === 'speech_end');
  assert.ok(end);
  assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), splitSentences(end.text));
  const entry = g.rec.transcript.find(e => e.id === end.id);
  assert.deepEqual(entry.verification, end.verification);
  const ctx = lineContext(g.rec, entry, { others });
  const saved = reverifyLine(entry, ctx) || entry;
  assert.equal(saved.text, end.text);
  const sentences = splitSentences(end.text);
  const render = verification => sentences.map((_, i) => receiptHtml({ ...end, sentences, verification, kindName: kind }, i, g.rec, () => ''));
  const receipts = render(end.verification);
  const assigned = assignChecks(sentences, end.verification);
  const reload = JSON.parse(JSON.stringify(g.rec));
  assert.equal(reload.verifiedWith, VERIFIER_STAMP);
  assert.equal(reverifyRecord(reload, { others }), 0);
  const restored = reload.transcript.find(e => e.id === end.id);
  assert.deepEqual(render(restored.verification), receipts);
  reload.verifiedWith = 'previous';
  reverifyRecord(reload, { others });
  assert.equal(reload.verifiedWith, VERIFIER_STAMP);
  assert.equal(restored.text, end.text);
  assert.deepEqual(render(restored.verification), receipts);
  assert.deepEqual(assignChecks(sentences, restored.verification), assigned);
  assert.deepEqual(render(saved.verification), receipts);
  return { g, entry, end, html: receipts.at(-1), receipts, assigned, ctx, saved };
}

test('earlier placement and ordinary past tense remain separate from a current alternative', async t => {
  const prior = Game.create({});
  play(prior, 'e4 e5 h4 d5 d3 Nc6');
  Object.assign(prior.rec, { num: 5, status: 'over', result: '0-1', termination: 'resignation',
    humanMoves: prior.rec.moves.filter(m => m.color === 'w').map(m => ({ ...m, tags: [], cpLoss: 0 })) });
  t.after(() => rmSync(paths.game(prior.rec.id), { force: true }));
  for (const other of [prior.rec, compact(prior.rec)]) {
    saveGame(other);
    const g = Game.create({});
    t.after(() => rmSync(paths.game(g.rec.id), { force: true }));
    play(g, 'd4 d5 c4');
    assert.equal(g.rec.num, 6);
    const old = 'In game five after 2.h4 your pawn was on e4 and you had space';
    const earlier = old.replace('had space', 'could breathe');
    const mixed = earlier + ', but if I play dxc4 now I would be up one point';
    const answer = [old, old.replace('e4', 'd5'), mixed, mixed.replace('one point', 'two points'),
      mixed.replace('e4', 'd5')].join('. ') + '.';
    const { end, receipts, assigned } = await verifyLive(g, 'answer', answer, false, 'What happened last game?', undefined, [other]);
    assert.equal(end.text, old + '. ' + mixed + '.');
    assert.equal(end.verification.removed.length, 3);
    assert.match(receipts[0], /Matches the record of your earlier games/);
    assert.ok(assigned.shown[0].some(c => c.kind === 'earlier position' && c.ok));
    assert.ok(!assigned.shown[0].some(c => c.origin));
    assert.match(receipts[1], /Material after dxc4/);

    const next = Game.create({});
    t.after(() => rmSync(paths.game(next.rec.id), { force: true }));
    play(next, 'e4 d5 Nf3 dxe4 d4');
    const current = 'If I play Qxd4 now, I would be up two points';
    const join = (a, b) => a + ', and ' + b[0].toLowerCase() + b.slice(1) + '.';
    const valid = [join(current, old), join(old, current)];
    const lines = valid.flatMap(s => [s, s.replace('two points', 'one point'), s.replace('on e4', 'on d5')]);
    const both = await verifyLive(next, 'answer', lines.join(' '), false, 'What about this game?', undefined, [other]);
    assert.equal(both.end.text, valid.join(' '));
    assert.equal(both.end.verification.removed.length, 4);
    for (const html of both.receipts) {
      assert.match(html, /Material after Qxd4: White 37 .*Black 39/);
      assert.match(html, /Matches the record of your earlier games/);
      assert.match(html, /earlier-game claim/);
      assert.doesNotMatch(html, /undefined/);
    }
  }
});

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
      if (correct) {
        assert.match(receipts[1], /2 game-record claims/);
        assert.doesNotMatch(uncheckedHtml(receipts[1]), /two moves later/i);
      }
      assert.equal(tally([{ verification: end.verification }]).checked, correct ? 3 : 1);
      const scrubbed = scrubText(text, ctx);
      assert.deepEqual(assignChecks(splitSentences(scrubbed.text), scrubbed), assigned);
    }
  });

  test(kind + ' uses a recorded date for an explicit different subject', async () => {
    for (const subject of ['your queen is sitting on d1', 'your pawn is sitting on d3', 'my knight is sitting on f6']) {
      for (const [n, ok] of [['Three', true], ['Two', false]]) {
        const text = 'Remember 2.Nd4? ' + n + ' moves later ' + subject + '.';
        const { end, html } = await live(kind, text);
        assert.equal(end.text, ok ? text : 'Remember 2.Nd4?');
        if (ok) assert.doesNotMatch(uncheckedHtml(html), /three moves later/i);
        assert.equal(end.verification.checks.find(c => /moves later/.test(c.token))?.ok, ok);
      }
    }
  });

  test(kind + ' bounds unknown intervals by the game, without certifying them', async () => {
    for (const subject of ['your queen is sitting on d1', 'your pawn is sitting on d3']) {
      const { end, html } = await live(kind, 'One move later, ' + subject + '.');
      assert.ok(end.text);
      assert.match(uncheckedHtml(html), /one move later.*elapsed moves/i);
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

function uncheckedHtml(html) {
  return html.match(/<ul class="rc-unchecked">([\s\S]*?)<\/ul>/)?.[1] || '';
}

test('live and saved answers use the board after 5...a6, including overlapping checks', async () => {
  const { g } = await live('move', 'Your move.');
  assert.equal(g.rec.moves.at(-1).label, '5...a6');
  for (const anchored of [false, true]) {
    for (const square of ['a6', 'a7']) {
      const anchor = anchored ? 'Remember 2.Nd4?' : '';
      const text = anchored ? anchor + ' Three moves later my pawn is sitting on ' + square + '.'
        : 'My pawn is still on ' + square + '.';
      const { end, html } = await verifyLive(g, 'answer', text, false, 'Where is your pawn now?');
      assert.equal(end.text, square === 'a6' ? text : anchor);
      if (square === 'a6') {
        assert.match(html, anchored ? /2 game-record claims/ : /1 game-record claim/);
        assert.doesNotMatch(uncheckedHtml(html), /moves later/i);
      } else assert.equal(end.verification.removed.length, 1);
    }
  }
  const unknown = await verifyLive(g, 'answer', 'One move later my pawn is sitting on a6.', false, 'Where is your pawn now?');
  assert.match(uncheckedHtml(unknown.html), /one move later.*elapsed moves/i);
});

test('a past decision supports historical alternatives but cannot stand in for the preceding ply', async t => {
  const { g } = await live('move', 'Your move.');
  const before = g.fen;
  g.pushMove(g.chess.move('e4'), 'human', before);
  const analyze = t.mock.method(engines.helper, 'analyze', async () => ({
    lines: [{ pv: ['b8a6'], score: { cp: 0 } }],
  }));
  const text = 'Na6 was an option. My pawn is still on a6. My pawn is still on a7. That prevents my a6 push.';
  const { end, entry, ctx, receipts } = await verifyLive(g, 'answer', text, false, 'Why not Na6?');
  assert.match(receipts[0], /A legal move in the position after 5\.d3/);
  assert.equal(analyze.mock.callCount(), 1);
  assert.equal(analyze.mock.calls[0].arguments[0], g.rec.decisions.at(-1).fenBefore);
  assert.equal(entry.engineChecks[0].move, 'Na6');
  assert.equal(end.text, 'Na6 was an option. My pawn is still on a6.');
  assert.deepEqual(ctx.fens, [before, g.fen]);
  assert.ok(end.verification.checks.some(c => c.token === 'Na6' && c.ok && c.via === 'legal'));
});

for (const [human, score, actual, push, capture, reply, uci, gain, loss, before, branch, current] of [
  ['w', 'e4 d5 exd5 Qxd5 Nc3', 'a6', 'g3', 'Qxg2', 'Bxg2', 'd5g2', 'one point', 'eight points', '3.Nc3', /White 37 .*Black 38/, /White 37 .*Black 29/],
  ['b', 'd4 e5 dxe5 d6 exd6 Qxd6 Qd4 Nc6', 'a3', 'g6', 'Qxg7', 'Bxg7', 'd4g7', 'two points', 'seven points', '4...Nc6', /White 38 .*Black 36/, /White 29 .*Black 36/],
]) {
  test(human + ' recapture changes the current answer balance', async () => {
    const { g } = await live('move', 'Your move.', false, score, human, capture);
    const fen = g.fen;
    g.pushMove(g.chess.move(reply), 'human', fen);
    const truth = `You are up ${loss}.`;
    const { end, html } = await verifyLive(g, 'answer', `I am up ${gain}. ${truth}`, false, 'How are we doing?');
    assert.equal(end.text, truth);
    assert.match(html, current);
    const mixed = `After ${capture}, I would be up ${gain}, but now you are up ${loss}.`;
    const stale = `After ${capture}, I would be up ${gain}, but now I am up ${gain}.`;
    const result = await verifyLive(g, 'answer', mixed + ' ' + stale, false, 'What changed?');
    assert.equal(result.end.text, mixed);
    assert.match(result.html, branch);
    assert.match(result.html, current);
  });

  test(human + ' historical material follows each move prefix and the subject of the reply', async () => {
    const { g } = await live('move', 'Your move.', false, score, human, actual);
    const fen = g.fen;
    g.pushMove(g.chess.move(push), 'human', fen);
    const start = `If I had played ${capture}`;
    const first = `I would be up ${gain}`, second = `you would be up ${loss}`;
    const lines = [
      [`${start}, ${first} before you play ${reply}`, [1]],
      [`${start}, ${first} and then you could play ${reply}`, [1]],
      [`${start} and you replied to my capture with ${reply}, ${second}`, [2]],
      [`${start} and you took my queen with ${reply}, ${second}`, [2]],
      [`${start}, ${first}, then you take my queen with ${reply} and ${second}`, [1, 2]],
      [`${start} and you played ${reply}, ${second}; if I had played ${capture} alone, ${first}`, [2, 1]],
      [`${start}, ${first}, but after you recapture with ${reply}, ${second}`, [1, 2]],
      [`${start}, ${first}, and after ${reply}, ${second}`, [1, 2]],
    ];
    const bad = [
      lines[0][0].replace(first, second), lines[1][0].replace(first, second),
      lines[2][0].replace('you replied to my', 'I replied to your'),
      lines[3][0].replace('you took my', 'I took your'),
      lines[4][0].replace(first, second), lines[4][0].replace(second, first),
      lines[5][0].replace(first, second), lines[6][0].replace(second, first),
      lines[7][0].replace(first, second), lines[0][0].replace('before you play', 'before I play'),
    ];
    const valid = lines.map(([text]) => text);
    const { end, receipts, assigned } = await verifyLive(g, 'answer', [...valid, ...bad].join('. ') + '.', false, 'What would happen?');
    assert.equal(end.text, valid.join('. ') + '.');
    assert.equal(end.verification.removed.length, bad.length);
    assert.deepEqual(assigned.withheld.at(-1).find(c => c.variation)?.variation.moves, [capture]);
    assert.ok(assigned.withheld.at(-1).some(c => c.token === reply && !c.ok));
    lines.forEach(([, lengths], i) => {
      const expected = lengths.map(n => [capture, reply].slice(0, n));
      assert.deepEqual(assigned.shown[i].filter(c => c.variation).map(c => c.variation.moves), expected);
      const rows = [...receipts[i].matchAll(/Material after ([^:]+): ([^<]+)/g)];
      assert.deepEqual(rows.map(m => m[1]), expected.map(m => m.join(' ')));
      rows.forEach((m, j) => assert.match(m[2], lengths[j] === 1 ? branch : current));
    });
  });

  test(human + ' named reply identifies the move before the earlier decision', async t => {
    const { g } = await live('move', 'Your move.', false, score, human, actual);
    const fen = g.fen;
    g.pushMove(g.chess.move(push), 'human', fen);
    t.mock.method(engines.helper, 'analyze', async () => ({
      lines: [{ pv: [uci, reply === 'Bxg2' ? 'f1g2' : 'f8g7'], score: { cp: 0 } }],
    }));
    const numbered = (human === 'w' ? '3...' : '5.') + capture;
    const starts = [`If I had played ${numbered}`, `After ${numbered}`, `If I had played ${capture}`];
    const valid = [], invalid = [];
    for (const start of starts) {
      for (const target of ['', ' in reply to your knight move']) {
        valid.push(`${start}${target}, I would be up ${gain}.`);
        invalid.push(`${start}${target}, you would be up ${loss}.`);
      }
      for (const target of ['your pawn move', 'my knight move', 'your knight capture']) {
        invalid.push(`${start} in response to ${target}, I would be up ${gain}.`);
      }
    }
    const { end, assigned, receipts, entry } = await verifyLive(g, 'answer', [...valid, ...invalid].join(' '), false, 'Why not ' + capture + '?');
    assert.deepEqual(entry.engineChecks[0].sans, [capture, reply]);
    assert.equal(end.text, valid.join(' '));
    assert.equal(end.verification.removed.length, invalid.length);
    receipts.forEach((html, i) => {
      assert.equal(assigned.shown[i].find(c => c.origin).origin, g.rec.decisions.at(-1).fenBefore);
      assert.deepEqual(assigned.shown[i].find(c => c.variation).variation.moves, [capture]);
      assert.ok(html.includes('position after ' + before));
      assert.ok(html.includes('Material after ' + capture + ':'));
      assert.match(html, branch);
    });
    for (const checks of assigned.withheld) assert.ok(checks.some(c => !c.ok));
  });

  test(human + ' tense selects between two recorded knight moves', async () => {
    const { g } = await live('move', 'Your move.', false, score, human, actual);
    play(g, human === 'w' ? 'Nb5' : 'Nb4');
    const suffix = `in reply to your knight move, I would be up ${gain}.`;
    const text = `If I had played ${capture} ${suffix} If I play ${capture} now ${suffix}`;
    const { end, assigned, receipts } = await verifyLive(g, 'answer', text, false, 'What would happen?');
    assert.equal(end.text, text);
    assert.deepEqual(assigned.shown.map(row => row.find(c => c.origin).origin), [g.rec.decisions.at(-1).fenBefore, g.fen]);
    assert.ok(receipts[0].includes('position after ' + before));
    assert.ok(receipts[1].includes('position after ' + g.rec.moves.at(-1).label));
  });

  test(human + ' historical capture uses its own material balance and receipt', async t => {
    const { g } = await live('move', 'Your move.', false, score, human, actual);
    const fen = g.fen;
    g.pushMove(g.chess.move(push), 'human', fen);
    t.mock.method(engines.helper, 'analyze', async () => ({
      lines: [{ pv: [uci, reply === 'Bxg2' ? 'f1g2' : 'f8g7'], score: { cp: 0 } }],
    }));
    const first = `After ${capture} I would be up ${gain}.`;
    const second = `If I had played ${capture} I would be ${human === 'w' ? 'a pawn' : 'two pawns'} up.`;
    const wrong = `After ${capture} you would be up ${loss}.`;
    const { end, receipts, entry } = await verifyLive(g, 'answer', `${first} ${second} ${wrong}`, false, 'Why not ' + capture + '?');
    assert.deepEqual(entry.engineChecks[0].sans, [capture, reply]);
    const both = `After ${capture} ${reply} you would be up ${loss}.`;
    const early = `After ${capture} ${reply} I would be up ${gain}.`;
    const sequence = await verifyLive(g, 'answer', both + ' ' + early, false, 'Why not ' + capture + '?');
    assert.equal(sequence.end.text, both);
    assert.match(sequence.html, current);
    const conditions = [
      `If I had played ${capture} and you played ${reply}`,
      `After ${capture} and you recapture with ${reply}`,
      `After ${capture} and you would take back with ${reply}`,
    ];
    const correct = conditions.map(s => s + ', you would be up ' + loss + '.');
    const incorrect = conditions.map(s => s + ', I would be up ' + gain + '.');
    incorrect.push(correct[0].replace('and you played', 'and I played'));
    const prose = await verifyLive(g, 'answer', [...correct, ...incorrect].join(' '), false, 'Why not ' + capture + '?');
    assert.equal(prose.end.text, correct.join(' '));
    assert.equal(prose.end.verification.removed.length, incorrect.length);
    for (const html of prose.receipts) {
      assert.ok(html.includes('Material after ' + capture + ' ' + reply + ':'));
      assert.match(html, current);
      assert.doesNotMatch(html, branch);
    }
    const illegal = `If I play ${capture} now, I would be up ${gain}.`;
    const punctuated = both.replace(capture, capture + ',').replace(reply, reply + ',');
    const leading = illegal.replace('If I', 'Now, if I').replace(' now,', ',');
    const connected = both.replace(capture, capture + ' and then');
    const result = await verifyLive(g, 'answer', [illegal, leading, punctuated, connected].join(' '), false, 'Why not ' + capture + '?');
    assert.equal(result.end.text, punctuated + ' ' + connected);
    assert.equal(end.text, first + ' ' + second);
    for (const html of receipts) {
      assert.ok(html.includes('position after ' + before));
      assert.match(html, branch);
      assert.doesNotMatch(html, current);
    }
  });
}

test('repeated checks use individual occurrences without hiding opinion', async () => {
  const { g } = await live('move', 'Your move.');
  for (const text of [
    'My pawn is still on a6, my pawn is still on a6.',
    'Remember 2.Nd4? Three moves later my pawn is sitting on a6, and my pawn is sitting on a6 for good reason.',
  ]) {
    const { end, html } = await verifyLive(g, 'answer', text, false, 'Where is your pawn?');
    assert.equal(end.text, text);
    assert.doesNotMatch(uncheckedHtml(html), /moves later|pawn is/i);
    if (text.includes('reason')) assert.match(uncheckedHtml(html), /for good reason/);
  }
});

for (const [human, score, actual, push, san, uci, number, word, dots, prior, current] of [
  ['w', 'e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5', 'd6', 'Nxf7', 'Nf6', 'g8f6', 4, 'four', '...', '4.Nxe5', '5.Nxf7'],
  ['b', 'a3 e5 e4 Nf6 Nc3 Bc5 Nd5 Nxe4', 'd3', 'Nxf2', 'Nf3', 'g1f3', 5, 'five', '.', '4...Nxe4', '5...Nxf2'],
]) {
  test(san + ' uses the named turn and preserves both origins in either clause order', async t => {
    const { g } = await live('move', 'Your move.', false, score, human, actual);
    const fen = g.fen;
    g.pushMove(g.chess.move(push), 'human', fen);
    t.mock.method(engines.helper, 'analyze', async () => ({ lines: [{ pv: [uci], score: { cp: 0 } }] }));
    const ask = text => verifyLive(g, 'answer', text, false, 'Why not ' + san + '?');
    const square = san.slice(-2);
    const target = human === 'w' ? 'e4' : 'e5';
    const relation = `If I play ${san} now, my knight on ${square} would attack ${target}.`;
    const balance = `After ${current} I am now down two points.`;
    const probe = await ask([relation, relation.replace(target, human === 'w' ? 'e5' : 'e4'), balance,
      balance.replace('two points', 'one point')].join(' '));
    assert.equal(probe.end.text, relation + ' ' + balance);
    assert.equal(probe.end.verification.removed.length, 2);
    assert.deepEqual(probe.assigned.shown[0].filter(c => c.origin).map(c => c.token), [san]);
    assert.match(probe.receipts[0], /A legal move in the position after/);
    assert.match(probe.receipts[1], /Matches the material on the board/);
    assert.match(probe.receipts[1], /A move played in this game/);
    const old = `If I had played ${san}, you would be up one point`;
    const now = `After ${san} now you would be up two points`;
    const numbered = `After ${number}${dots}${san}, you would be up one point`;
    const dated = `After ${san} on move ${word}, you would be up one point`;
    const leading = `On move ${word}, if I played ${san}, you would be up one point`;
    const valid = [numbered, dated, leading, `After ${san}, you would be up two points`, now];
    const invalid = [
      numbered.replace('one point', 'two points'), dated.replace('one point', 'two points'),
      numbered.replace(dots, dots === '.' ? '...' : '.'),
      dated.replace(word, 'nine'), dated.replace(word, 'nine').replace('one point', 'two points'),
      numbered.replace(number + dots, '9' + dots).replace('one point', 'two points'),
      dated.replace(san, number + 1 + dots + san),
      dated.replace('on move', 'now on move'), old.replace('If I', 'If you'),
      now.replace('two points', 'one point'), leading.replace('one point', 'two points'),
    ];
    const sentences = xs => xs.join('. ') + '.';
    const { end, receipts } = await ask(sentences([...valid, ...invalid]));
    assert.equal(end.text, sentences(valid));
    assert.equal(end.verification.removed.length, invalid.length);
    receipts.forEach((html, i) => assert.ok(html.includes('A legal move in the position after ' + (i < 3 ? prior : current))));
    for (const [a, b, labels] of [[old, now, [prior, current]], [now, old, [current, prior]]]) {
      const text = a + ', but ' + b[0].toLowerCase() + b.slice(1) + '.';
      const { html, end, assigned } = await ask(text);
      assert.equal(end.text, text);
      const moves = assigned.shown[0].filter(c => c.token === san);
      assert.deepEqual(moves.map(c => c.span[0]), [text.indexOf(san), text.lastIndexOf(san)]);
      assert.deepEqual(moves.map(c => c.origin), assigned.shown[0].filter(c => c.variation).map(c => c.variation.origin));
      assert.deepEqual([...html.matchAll(/A legal move in the position after ([\d.]+Nx[ef]\d)/g)].map(m => m[1]), labels);
    }
  });
}

for (const [human, score, capture, recapture, occupied, push] of [
  ['w', 'e4 d5 Nf3 dxe4 d4', 'Qxd4', 'Nxd4', 'e4', 'b3'],
  ['b', 'a3 e5 d4 Nf6 dxe5 d5', 'Qxd5', 'Nxd5', 'e5', 'b6'],
]) {
  test(capture + ' distinguishes descriptive squares from pawn replies', async () => {
    const g = Game.create({ humanColor: human });
    play(g, score);
    const start = `If I play ${capture} now`, first = 'I would be up two points', second = 'you would be up seven points';
    const valid = [
      `${start}, ${first}, with ${occupied} occupied by my pawn`,
      `${start}, with ${occupied} occupied by my pawn, ${first}`,
      `${start}, ${first} before you play ${recapture}`,
      `${start} and you answer with ${push}, ${first}`,
      `${start} and you play ${recapture}, ${second}`,
    ];
    const bad = [valid[0].replace('two points', 'one point'), valid[2].replace(first, second),
      valid[3].replace(push, occupied), valid[3].replace('you answer', 'I answer'), valid[4].replace(second, first)];
    const { end, assigned, receipts } = await verifyLive(g, 'answer', [...valid, ...bad].join('. ') + '.', false, 'What would happen?');
    assert.equal(end.text, valid.join('. ') + '.');
    assert.equal(end.verification.removed.length, bad.length);
    [[], [], [], [push], [recapture]].forEach((suffix, i) => {
      const moves = [capture, ...suffix];
      assert.deepEqual(assigned.shown[i].find(c => c.variation).variation.moves, moves);
      assert.ok(receipts[i].includes('Material after ' + moves.join(' ') + ':'));
      assert.ok(!assigned.shown[i].some(c => c.token === occupied && c.origin));
    });
  });
}

async function checkAnswerPairs(g, pairs) {
  const text = pairs.flatMap(([yes, no]) => [yes, no]).join('. ') + '.';
  const { end, assigned, receipts } = await verifyLive(g, 'answer', text, false, 'What would happen?');
  assert.equal(end.text, pairs.map(([yes]) => yes).join('. ') + '.');
  assert.equal(end.verification.removed.length, pairs.length);
  pairs.forEach(([yes, , expected], i) => {
    const checks = assigned.shown[i].filter(c => c.variation);
    assert.deepEqual(checks.map(c => c.variation.moves.join(' ')), expected, yes);
    assert.deepEqual([...receipts[i].matchAll(/Material after ([^:]+):/g)].map(m => m[1]), expected, yes);
  });
  return { receipts, assigned };
}

for (const [human, score, capture, reply, pawn, illegal, develop, sameTurn, nextTurn] of [
  ['w', 'e4 d5 Nf3 dxe4 d4', 'Qxd4', 'Nxd4', 'b3', 'e4', 'Nc6 Nc3', '4...', '5.'],
  ['b', 'a3 e5 d4 Nf6 dxe5 d5', 'Qxd5', 'Nxd5', 'b6', 'e5', 'Nc3 Nc6', '5.', '5...'],
]) {
  test(capture + ' binds modified actions and keeps competing captures on separate boards', async () => {
    const g = Game.create({ humanColor: human });
    play(g, score);
    const start = `If I play ${capture} now`, gain = 'I would be up two points', loss = 'you would be up seven points';
    const replies = ['simply play', 'decide to play', 'quietly take my queen with', 'respond to my capture with', 'after considering my queen decide to play'];
    const pushes = ['simply choose', 'simply played', 'decide to play', 'opt for'];
    await checkAnswerPairs(g, [
      ...replies.map(verb => [`${start} and you ${verb} ${reply}, ${loss}`,
        `${start} and I ${verb} ${reply}, ${loss}`, [capture + ' ' + reply]]),
      ...pushes.map(verb => [`${start} and you ${verb} ${pawn}, ${gain}`,
        `${start} and you ${verb} ${illegal}, ${gain}`, [capture + ' ' + pawn]]),
    ]);

    play(g, develop);
    const compare = `${start}, ${gain}, `;
    await checkAnswerPairs(g, [
      ...[`whereas after ${sameTurn}`, 'but after I play ', 'but if I choose ', 'but after I instead play ', 'whereas after ', 'or after '].map(lead =>
        [compare + lead + reply + ', ' + gain, compare + lead + reply + ', ' + loss, [capture, reply]]),
      ...[`but after ${nextTurn}`, 'but after you play ', 'and after you take my queen with '].map(lead =>
        [compare + lead + reply + ', ' + loss, compare + lead + reply + ', ' + gain, [capture, capture + ' ' + reply]]),
      [`${start} and you simply play ${reply}, ${loss}`, `${start} and I simply play ${reply}, ${loss}`, [capture + ' ' + reply]],
    ]);
  });

  test(capture + ' scopes reply markers and owners to the compared move', async () => {
    const g = Game.create({ humanColor: human });
    play(g, score + ' ' + develop);
    const gain = 'I would be up two points', loss = 'you would be up seven points';
    const compare = move => `If I play ${capture} now, ${gain}, whereas after ${move}, `;
    const color = human === 'w' ? 'White' : 'Black';
    const answers = [`${reply} by ${color}`, `you reply with ${reply}`, `your reply of ${reply}`, `${reply} in reply`,
      `${reply} as your reply`, `${reply} as ${color}’s reply`, `${nextTurn}${reply}`, `${nextTurn}${reply} in reply`];
    await checkAnswerPairs(g, [
      [compare('your reply of ' + pawn) + gain, compare('your reply of ' + illegal) + gain, [capture, capture + ' ' + pawn]],
      ...answers.map(move => [compare(move) + loss, compare(move) + gain, [capture, capture + ' ' + reply]]),
      ...[reply, sameTurn + reply].map(move => [compare(move) + gain, compare(move) + loss, [capture, reply]]),
    ]);
    const line = compare(`${reply} as your reply and I take back with ${reply}`);
    await checkAnswerPairs(g, [[line + 'you would be up four points', line + loss, [capture, `${capture} ${reply} ${reply}`]]]);
    const conflicts = [`${sameTurn}${reply} as your reply`, `${nextTurn}${reply} as my reply`,
      `I play ${reply} as your reply`, `you reply with ${reply} as my reply`];
    const lines = conflicts.flatMap(move => [compare(move) + gain, compare(move) + loss]);
    const { end, assigned } = await verifyLive(g, 'answer', lines.join('. ') + '.', false, 'What would happen?');
    assert.equal(end.text, '');
    assert.equal(end.verification.removed.length, lines.length);
    for (const checks of assigned.withheld) {
      assert.deepEqual(checks.filter(c => c.variation).map(c => c.variation.moves), [[capture]]);
      assert.ok(checks.some(c => !c.ok && c.token.endsWith(reply)));
    }
  });

  test(capture + ' distinguishes the recorded last move from the proposed capture', async () => {
    const g = Game.create({ humanColor: human });
    play(g, score + ' ' + develop);
    const gain = 'I would be up two points', loss = 'you would be up seven points';
    const compare = move => `If I play ${capture} now, ${gain}, whereas after ${move}, `;
    const alternatives = [
      `${reply} in reply to your last move`, `${reply} in response to your last move`,
      `${sameTurn}${reply} as my reply to your last move`, `I reply to your last move with ${reply}`,
      `I reply with ${sameTurn}${reply}`,
    ];
    const continuations = [
      `${reply} in reply to my queen capture`, `${reply} in response to my proposed capture`,
      `${nextTurn}${reply} as your response to my queen capture`, `you reply to my queen capture with ${reply}`,
    ];
    const { receipts, assigned } = await checkAnswerPairs(g, [
      ...alternatives.map(m => [compare(m) + gain, compare(m) + loss, [capture, reply]]),
      ...continuations.map(m => [compare(m) + loss, compare(m) + gain, [capture, capture + ' ' + reply]]),
    ]);
    const base = human === 'w' ? [37, 39] : [39, 37], taken = human === 'w' ? [37, 30] : [30, 37];
    receipts.forEach((html, i) => {
      const independent = i < alternatives.length;
      const balances = [...html.matchAll(/Material after [^:]+: White (\d+) [^<]*?Black (\d+)/g)];
      assert.deepEqual(balances.map(m => [+m[1], +m[2]]), [base, independent ? base : taken]);
      const [first, second] = assigned.shown[i].filter(c => c.origin);
      assert.equal(first.origin, g.fen);
      assert.equal(second.origin, independent ? g.fen : assigned.shown[i].find(c => c.variation).variation.fen);
    });
    const line = compare(`${reply} as your reply to my queen capture and I take back with ${reply}`);
    await checkAnswerPairs(g, [[line + 'you would be up four points', line + loss, [capture, `${capture} ${reply} ${reply}`]]]);
    const conflicts = [
      `${nextTurn}${reply} in reply to your last move`, `${sameTurn}${reply} in reply to my queen capture`,
      `${reply} as your reply to your last move`, `${reply} as my response to my queen capture`,
      `${reply} in response to my last move`, `${reply} in response to your queen capture`,
    ];
    const text = conflicts.flatMap(m => [compare(m) + gain, compare(m) + loss]).join('. ') + '.';
    const rejected = await verifyLive(g, 'answer', text, false, 'What would happen?');
    assert.equal(rejected.end.text, '');
    assert.equal(rejected.end.verification.removed.length, 2 * conflicts.length);
    for (const checks of rejected.assigned.withheld) {
      assert.deepEqual(checks.filter(c => c.variation).map(c => c.variation.moves), [[capture]]);
      assert.ok(checks.some(c => !c.ok && c.token.endsWith(reply)));
    }
  });
}

test('custom starts date the parries by FEN but link them by local ply', () => {
  for (const color of ['w', 'b']) for (const number of [1, 11]) {
    const g = Game.create({ humanColor: color, fen: 'r3k2r/8/8/8/8/8/8/R3K2R ' + color + ' - - 0 ' + number });
    play(g, color === 'w' ? 'Rb1 Kd7 Rg1' : 'Rb8 Kd2 Rg8');
    const [first, , last] = g.rec.moves;
    const rank = color === 'w' ? '1' : '8';
    for (const [h, file] of [[first, 'a'], [last, 'h']]) {
      g.rec.humanMoves.push({ ...h, aiThreatBefore: { san: 'Rx' + file + rank + '+' }, tags: [{ tag: 'parried_threat' }] });
    }
    const ctx = lineContext(g.rec, { kind: 'review', ply: 3 }, { others: [] });
    const s = 'You kept parrying threats.';
    const v = scrubText(s, ctx);
    assert.equal(v.text, s);
    const check = v.checks.find(c => c.token === s.slice(0, -1));
    assert.equal(check.ply, 3);
    assert.equal(check.via, first.label + ' stopped Rxa' + rank + '+, ' + last.label + ' stopped Rxh' + rank + '+');
    assert.equal(scrubText(s, { ...ctx, reviewLinks: [{ ply: 1 }] }).text, '');
    for (const change of [{ ply: 1 }, { ply: 4 }, { label: '99.Kd2' }, { uci: 'a2a3' }, { fenBefore: last.fenBefore }]) {
      const history = structuredClone(ctx.history);
      Object.assign(history[1], change);
      assert.equal(scrubText(s, { ...ctx, history }).text, '');
    }
  }
});
