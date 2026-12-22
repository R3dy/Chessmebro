// #111. The same SAN can be a legal proposal now and a different
// player's move from an earlier score. Use public score prefixes only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compact } from '../public/js/store.js';
import { assignChecks, claimKind, locateRanges, notChecked, tally } from '../public/js/receipt-checks.js';

const dir = mkdtempSync(join(tmpdir(), 'past-moves-'));
process.env.OUTPLAYED_DATA_DIR = dir;
delete process.env.OUTPLAYED_STATELESS;
const { Game, deps } = await import('../server/game.js');
const { verifyText } = await import('../server/verify.js');
const { checkReview } = await import('../server/verify-review.js');
const { lineContext, reverifyLine, reverifyRecord } = await import('../server/saved-lines.js');
const original = deps.llmStream;
after(() => {
  deps.llmStream = original;
  rmSync(dir, { recursive: true, force: true });
});

const a = 'e4 e5 h4 d5 Nf3 dxe4 Ng5 Nc6 Nf3 Bf5 d4 exf3 dxe5 Qxd1+ Kxd1 O-O-O+ Nd2 Nxe5 Ba6 bxa6';
const b = 'e4 d5 exd5 h5 Nc3 Nf6 Nf3 Ng4 d4 Nf6 Bd3 a5 Bc4 g6 Bg5 Rh6';
const c = 'd4 c6 h4 Qa5+ Nd2 e5 dxe5 f6 Nf3 fxe5 c4 e4 e3';
const bishop = "Because it parked right on my g5 bishop's diagonal, and Ba6 last game cost you a bishop the same way.";
const pawn = 'Two games ago, 6.d4 left a knight on that very square, and exf3 collected it.';

function game(score, num, humanColor = 'w') {
  const g = Game.create({ humanColor });
  for (const san of score.split(' ')) {
    const before = g.fen, m = g.chess.move(san);
    g.pushMove(m, m.color === humanColor ? 'human' : 'ai', before);
  }
  Object.assign(g.rec, { num, createdAt: new Date(Date.UTC(2021, 3, num)).toISOString(),
    humanMoves: g.rec.moves.filter(m => m.color === humanColor).map(m => ({ ...m, tags: [], cpLoss: 0 })),
    status: 'over', result: '0-1', termination: 'resignation' });
  return g;
}

function context(rec, others, kind = 'reaction') {
  return lineContext(rec, { kind, ply: rec.moves.length }, { others });
}

for (const pack of [r => r, compact]) {
  for (const [text, spans] of [[bishop, [[56, 59]]], [pawn, [[15, 19], [59, 63]]]]) {
    test(`${pack === compact ? 'compact' : 'full'}: ${text} survives speech, written review and reload`, async () => {
      const others = [game(a, 4).rec];
      if (text === pawn) others.push(game(b, 5, 'b').rec);
      const g = text === bishop ? game(b, 5, 'b') : game(c, 6);
      const history = others.map(pack);
      const events = [];
      deps.llmStream = async (_, opts, { onText }) => {
        for (const ch of text) onText(ch);
        return { text, meta: {} };
      };
      await g.speak({ kind: 'reaction', ply: g.rec.moves.length, verifyCtx: context(g.rec, history), emit: e => events.push(e) });
      const end = events.find(e => e.type === 'speech_end');
      assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), [text]);
      assert.equal(end.text, text);
      assert.equal(tally([end]).checked, spans.length);
      const checks = assignChecks([text], end.verification).shown[0];
      assert.deepEqual(checks.map(x => locateRanges(text, x)[0]), spans);
      assert.ok(checks.every(x => x.record.game === 4 && x.via === 'earlier game record'));
      assert.deepEqual(checks.map(x => x.record.ply), text === bishop ? [19] : [11, 12]);
      if (text === bishop) {
        assert.equal(checks[0].record.reply.label, '10...bxa6');
        assert.equal(checks[0].record.reply.ply, 20);
      } else {
        assert.equal(checks[1].record.origin, 'd7');
        assert.equal(checks[1].record.captured, 'knight');
      }
      g.rec.review = { strengths: [{ text }] };
      checkReview(g.rec.review, context(g.rec, history, 'review'));
      for (const stamp of [g.rec.verifiedWith, 'legacy', undefined]) {
        const saved = JSON.parse(JSON.stringify(g.rec));
        saved.verifiedWith = stamp;
        if (stamp === 'legacy') saved.transcript[0].verification.checks = [{ token: checks.at(-1).token, ok: true, via: 'legal' }];
        reverifyRecord(saved, { others: history });
        assert.equal(saved.review.strengths[0].text, text);
        assert.equal(saved.transcript[0].text, text);
        assert.deepEqual(saved.transcript[0].verification, end.verification);
      }
    });
  }
}

test('identical captures use their own actor, pawn and date even with reversed input', () => {
  const old = game(a, 4).rec, recent = game(c + ' exf3', 5, 'b').rec;
  const now = game(c, 6).rec;
  for (const others of [[recent, old], [compact(old), compact(recent)]]) {
    const ctx = context(now, others);
    const line = 'Two games ago I played exf3, last game you played exf3, and now exf3 is legal.';
    const v = verifyText(line, ctx);
    assert.deepEqual(v.checked.map(x => x.record?.origin || x.via), ['d7', 'f7', 'legal']);
    assert.deepEqual(v.checked.map(x => x.span[0]), [...line.matchAll(/exf3/g)].map(m => m.index));
    for (const wrong of ['Last game I played exf3.', 'Two games ago you played exf3.', 'Last game 6...exf3.']) {
      assert.ok(!verifyText(wrong, ctx).checked.some(x => x.ok && x.token.includes('exf3')));
    }
  }
});

test('a missing or conflicting reply cannot borrow a legal capture, another score or a later ply', () => {
  const now = game(c, 6).rec, recent = game(c + ' exf3', 5).rec;
  for (const damage of [
    r => { delete r.humanMoves[5].reply; },
    r => { r.humanMoves[5].reply.uci = 'f7f3'; },
    r => { r.humanMoves[5].reply.label = '7...exf3'; },
    r => { r.humanMoves[5].reply.san = 'Qxd4'; },
  ]) {
    const old = compact(game(a, 4).rec);
    damage(old);
    const v = verifyText(pawn, context(now, [old, recent]));
    assert.ok(v.checked.some(x => x.record?.ply === 11));
    assert.ok(!v.checked.some(x => x.ok && x.token.includes('exf3')));
    assert.ok(v.unchecked.some(x => x.text === 'exf3'));
  }
});

test('postfix and prefix references leave the current occurrence alone', () => {
  const ctx = context(game(b, 5, 'b').rec, [game(a, 4).rec]);
  for (const [s, expected] of [
    ['Ba6 last game, but Ba6 now.', [19, 'legal']],
    ['Ba6 now, and Ba6 last game.', ['legal', 19]],
    ['Last game you played Ba6 and now I can play Ba6.', [19, 'legal']],
  ]) {
    const v = verifyText(s, ctx);
    assert.deepEqual(v.checked.map(x => x.record?.ply || x.via), expected);
    assert.deepEqual(v.checked.map(x => x.span[0]), [s.indexOf('Ba6'), s.lastIndexOf('Ba6')]);
  }
});

test('the same numbered sequence in two earlier games keeps the right pawn and human seat', () => {
  const old = game(a, 4).rec;
  const recent = game('e4 e5 h4 f5 Nf3 fxe4 Ng5 Nc6 Nf3 Nf6 d4 exf3', 5, 'b').rec;
  const now = game(c, 6).rec;
  for (const others of [[recent, old], [compact(old), compact(recent)]]) {
    const ctx = context(now, others);
    for (const [date, actor, origin] of [['Two games ago', 'I', 'd7'], ['Last game', 'you', 'f7']]) {
      const text = date + ', 6.d4 left a knight and ' + actor + ' played exf3.';
      const v = verifyText(text, ctx);
      assert.equal(v.checked.find(x => x.token === 'exf3')?.record?.origin, origin);
      const shifted = text.replace('6.d4', '5.d4');
      assert.ok(!verifyText(shifted, ctx).checked.some(x => x.ok && x.token === 'exf3'));
    }
  }
});

test('gaps never redate a game and a missing reply cannot certify a loss', () => {
  const old = compact(game(a, 4).rec);
  delete old.humanMoves.at(-1).reply;
  const v = verifyText(bishop, context(game(b, 5, 'b').rec, [old]));
  assert.equal(v.checked[0].record.ply, 19);
  assert.equal(v.checked[0].record.reply, undefined);
  const shifted = verifyText(bishop, context(game(b, 6, 'b').rec, [old]));
  assert.ok(!shifted.checked.some(x => x.ok && x.token === 'Ba6'));
});

test('dated lists and trailing dates bind the capture without treating a square as a time change', () => {
  const ctx = context(game(c, 6).rec, [game(a, 4).rec, game(b, 5, 'b').rec]);
  for (const text of [
    '6.d4 and exf3 two games ago.',
    'Two games ago 6.d4 left a knight here, and exf3 collected it.',
    'Two games ago 6.d4 and I could play exf3.',
    'I played exf3 two games ago.',
    'exf3 collected it two games ago.',
  ]) {
    const v = verifyText(text, ctx);
    assert.deepEqual(v.checked.filter(x => x.token === 'exf3').map(x => x.record?.ply), [12], text);
    if (text.includes('6.d4')) assert.equal(v.checked.find(x => x.token === '6.d4').record.ply, 11);
  }
});

test('independent current moves use their own position and span, in either order', () => {
  const old = game(a, 4).rec, recent = game(b, 5, 'b').rec;
  const ctx = context(recent, [compact(old)]);
  const current = context(game(c, 6).rec, [old, recent]);
  for (const [board, past, ply, proposal, ok] of [
    [ctx, 'Last game you played Ba6', 19, 'Qh8 is also legal here', false],
    [ctx, 'Last game you played Ba6', 19, 'Qh8 works now', false],
    [ctx, 'Last game you played Ba6', 19, 'Qd2 is also legal here', true],
    [ctx, 'Last game you played Ba6', 19, 'Qd2 wins now', true],
    [ctx, 'Last game you played Ba6', 19, 'Ba6 is also legal here', true],
    [ctx, 'Last game you played 10. Ba6', 19, '9. Qd2 works now', true],
    [ctx, 'Last game you played 10.Ba6', 19, '10.Ba6 works now', false],
    [ctx, 'Last game you played Ng5', 7, 'Ng5 is legal here', false],
    [ctx, 'Last game I played Qxd1+', 14, 'Qxd1+ is also legal here', false],
    [current, 'Two games ago I played exf3', 12, 'exf3 is also legal here', true],
    [current, 'Two games ago I played exf3', 12, 'Qxd1+ works here', false],
    [current, 'Two games ago I played 6... exf3', 12, '7... exf3 is still legal here', true],
  ]) {
    for (const text of [past + ', but ' + proposal + '.', proposal + ' but ' + past + '.']) {
      const v = verifyText(text, board);
      assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
      const earlier = v.checked.filter(x => x.record);
      assert.deepEqual(earlier.map(x => x.record.ply), [ply], text);
      const now = v.checked.find(x => x.span?.[0] === text.indexOf(proposal));
      assert.equal(now?.ok, ok, text);
      assert.equal(now.via, ok ? 'legal' : null, text);
      if (ok) assert.equal(now.origin, board.fens.at(-1));
      for (const check of [...earlier, now]) assert.equal(text.slice(...check.span), check.token);
    }
  }
});

test('suffixes, modifiers and changed speakers preserve the date and actor of each move', () => {
  const old = game(a, 4).rec, recent = game(b, 5, 'b').rec;
  const ctx = context(recent, [old]);
  for (const text of ['Ba6 was played last game.', 'Ba6 was actually played by you last game.',
    'Last game you actually played Ba6.', 'Last game you moved Ba6.']) {
    const v = verifyText(text, ctx);
    assert.equal(v.ok, true, text);
    assert.deepEqual(v.checked.map(x => x.record?.ply), [19]);
  }
  for (const text of ['Last game I actually played Ba6.', 'Last game I went Ba6.', 'Last game I moved Ba6.',
    'Ba6 was played by me last game.', 'Last game you played Ba6, but you can also play Ba6 here.',
    'Last game I actually played 10. Ba6, but Qd2 works now.']) {
    assert.equal(verifyText(text, ctx).ok, false, text);
  }
  const conflict = verifyText('9.Ba6 last game, but 9.Ba6 works now.', ctx);
  assert.deepEqual(conflict.checked.filter(x => !x.ok).map(x => x.token), ['9.Ba6 … last game']);
  assert.equal(conflict.checked.find(x => x.ok)?.via, 'legal');
  assert.deepEqual(verifyText('Last game you played Ba6 and I replied with bxa6.', ctx).checked.map(x => x.record?.ply), [19, 20]);
  assert.ok(!verifyText('Last game you played Ba6 and I answered with Qxd1+.', ctx).ok);
  assert.ok(verifyText('Last game you played Ba6 and I played Qxd1+ earlier.', ctx).ok);
  const current = context(game(c, 6).rec, [compact(old), compact(recent)]);
  for (const date of ['6.d4', '6. d4']) {
    const text = 'I played exf3 after ' + date + ' two games ago, but exf3 also works now.';
    const v = verifyText(text, current);
    assert.deepEqual(v.checked.map(x => x.record?.ply || x.via), [12, 11, 'legal']);
    assert.equal(v.checked[0].record.origin, 'd7');
    assert.ok(!verifyText(text.replace(date, '5.Nf3'), current).ok);
  }
  assert.ok(!verifyText('Two games ago you played 6.d4 and you actually played exf3.', current).ok);
  const damaged = compact(old);
  delete damaged.humanMoves[5].reply;
  const v = verifyText('I played exf3 after 6.d4 two games ago, but exf3 works now.',
    context(game(c, 6).rec, [damaged, recent]));
  assert.deepEqual(v.checked.map(x => x.record?.ply || x.via), [11, 'legal']);
  assert.equal(v.unchecked[0].text, 'exf3');
});

test('the mixed sentence passes or fails as a unit across speech, written fields and saved rechecks', async () => {
  for (const previous of [game(a, 4).rec, compact(game(a, 4).rec)]) {
    const others = [previous];
    for (const [san, ok] of [['Qh8', false], ['Qd2', true], ['Ba6', true]]) {
      const g = game(b, 5, 'b');
      const text = 'Last game you played Ba6, but ' + san + ' is also legal here.';
      const events = [];
      deps.llmStream = async (_, opts, { onText }) => {
        for (const ch of text) onText(ch);
        return { text, meta: {} };
      };
      await g.speak({ kind: 'reaction', ply: 16, verifyCtx: context(g.rec, others), emit: e => events.push(e) });
      assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), ok ? [text] : []);
      const end = events.find(e => e.type === 'speech_end');
      assert.equal(end.text, ok ? text : '');
      assert.equal(tally([end]).checked, ok ? 2 : 0);
      assert.equal(tally([end]).withheldClaims, ok ? 0 : 1);
      for (const stamp of ['legacy', undefined]) {
        const saved = structuredClone(g.rec);
        saved.verifiedWith = stamp;
        Object.assign(saved.transcript[0], { text, verification: { checks: [], removed: [] } });
        saved.review = { summary: text, strengths: [{ text }], keyMoments: [{ ply: 16, comment: text }] };
        reverifyRecord(saved, { others });
        const expected = ok ? text : '';
        assert.equal(saved.transcript[0].text, expected);
        assert.equal(saved.review.summary, expected);
        assert.equal(saved.review.strengths[0].text, expected);
        assert.equal(saved.review.keyMoments[0].comment, expected);
        assert.deepEqual(saved.transcript[0].verification.checks, end.verification.checks);
      }
    }
  }
});

function orders(past, proposal) {
  return [past + ', but ' + proposal + '.', proposal + ', but ' + past + '.'];
}

test('coordinated choices share a turn, replies advance it, and neither borrows the dated move', () => {
  const old = game(a, 4).rec, live = game(b, 5, 'b').rec;
  const before = live.moves.at(-1).fenAfter;
  const after = game(b + ' Qd2', 5, 'b').fen;
  for (const rec of [old, compact(old)]) {
    const ctx = context(live, [rec]);
    for (const [proposal, ok, reply] of [
      ['I can play Qd2 or Qh8', false],
      ['I can play Qh8 or Qd2', false],
      ['I can play Qd2 or Qxd1+', false],
      ['I can play Qd2 or Qd3', true],
      ['I can play Qd2 or Ba6', true],
      ['I can play Qd2 or 9. Ba6', true],
      ['you can play Qd2 or Ba6', false],
      ['if I play Qd2 now, you can play Bd7', true, true],
      ['if I play Qd2 now, you can play Qh8', false, true],
      ['if I play Qd2 now, I can play Bd7', false, true],
      ['after 9.Qd2 you can play 9...Bd7', true, true],
      ['I can play Qd2 and then you can play Bd7', true, true],
      ['I can play Qd2 now and you can reply with Bd7', true, true],
    ]) for (const text of orders('Last game you played Ba6', proposal)) {
      const v = verifyText(text, ctx);
      assert.equal(v.ok, ok, text);
      assert.deepEqual(v.checked.filter(x => x.record).map(x => x.record.ply), [19], text);
      const choices = v.checked.filter(x => !x.record);
      assert.equal(choices.length, 2, text);
      if (proposal.startsWith('you')) assert.ok(choices.every(x => !x.ok));
      for (const [i, check] of choices.entries()) {
        assert.equal(text.slice(...check.span), check.token);
        if (check.ok) assert.equal(check.origin, i && reply ? after : before, text);
      }
    }
  }
});

test('a trailing date cannot overwrite the other game in an after clause', () => {
  const ctx = context(game(c, 6).rec, [game(a, 4).rec, game(b, 5, 'b').rec]);
  for (const label of ['6.d4', '6. d4']) {
    const phrase = 'I played exf3 after ' + label + ' two games ago';
    const v = verifyText('Last game ' + phrase + ', but exf3 works now.', ctx);
    assert.deepEqual(v.checked.map(x => x.record?.ply || x.via), [11, 'legal']);
    assert.deepEqual(v.unchecked.map(x => x.text), ['exf3']);
    for (const prefix of ['', 'Two games ago ', 'In game 4 ']) {
      assert.deepEqual(verifyText(prefix + phrase + '.', ctx).checked.map(x => x.record?.ply), [12, 11]);
    }
  }
});

test('mixed alternatives and replies keep their positions across speech, writing and saved text', async () => {
  const old = game(a, 4).rec, recent = game(b, 5, 'b').rec;
  const past = 'Two games ago you played 6.d4';
  for (const pack of [r => r, compact]) {
    for (const [prefix, proposal, ok] of [
      ['Last game you played Ba6', 'I can play Qd2 or Qh8', false],
      ['Last game you played Ba6', 'if I play Qd2 now, you can play Bd7', true],
      ['Two games ago I played exf3', 'I can play exf3 or Qh8', false],
      ['Two games ago I played exf3', 'if I play exf3 now, you can play gxf3', true],
      ['Two games ago I played exf3', 'if I play exf3 now, you can play hxf3', false],
      [past, 'you could have played 5.exf6 instead of 5.Nf3 this game', true],
      [past, 'you missed a free pawn with 5.exf6 this game', false],
      [past, 'this game you missed a free pawn with 5.exf6', false],
      [past, 'you could have played 5.exf6 for a free pawn this game', false],
      [past, 'you could have played 5.exf6 instead of 6.c4 this game', false],
      [past, 'this game you could have played 5.exf6', true],
      [past, 'you could have played 5.exf6 two games ago', false],
      [past, 'this game you could have played 6.exf6', false],
    ]) for (const text of orders(prefix, proposal)) {
      const isB = prefix.startsWith('Last');
      const others = (isB ? [old] : [old, recent]).map(pack);
      const g = isB ? game(b, 5, 'b') : game(prefix === past ? c.split(' ').slice(0, 11).join(' ') : c, 6);
      const ply = g.rec.moves.length, events = [];
      deps.llmStream = async (_, opts, { onText }) => {
        for (const ch of text) onText(ch);
        return { text, meta: {} };
      };
      await g.speak({ kind: 'reaction', ply, verifyCtx: context(g.rec, others), emit: e => events.push(e) });
      const end = events.find(e => e.type === 'speech_end');
      assert.deepEqual(events.filter(e => e.type === 'speech_part').map(e => e.text), ok ? [text] : [], text);
      assert.equal(end.text, ok ? text : '', text);
      if (ok && proposal.endsWith('play gxf3')) {
        const [recorded, live] = ['record', 'origin'].map(k =>
          end.verification.checks.find(x => x.token === 'exf3' && x[k]));
        assert.equal(recorded.record.ply, 12);
        assert.equal(live.origin, g.rec.moves[12].fenAfter);
        const board = new Chess(live.origin);
        board.move('exf3');
        const reply = end.verification.checks.find(x => x.token === 'gxf3');
        assert.equal(reply.origin, board.fen());
        assert.equal(reply.after, '7...exf3');
      }
      if (proposal.includes('free pawn')) {
        const { checked } = verifyText(text, context(g.rec, others));
        assert.deepEqual(checked.filter(x => !x.ok).map(x => x.token), ['free pawn']);
        assert.equal(checked.find(x => x.token === '5.exf6').origin, g.rec.moves[8].fenBefore);
      }
      if (ok && prefix === past) {
        const alt = end.verification.checks.find(x => x.token === '5.exf6');
        assert.equal(alt.origin, g.rec.moves[8].fenBefore);
        assert.notEqual(alt.via, 'history');
        assert.equal(alt.insteadOf, '5.Nf3');
      }
      if (ok) for (const check of end.verification.checks) assert.ok(locateRanges(text, check).length, text);
      const saved = structuredClone(g.rec);
      saved.verifiedWith = 'old';
      Object.assign(saved.transcript[0], { text, verification: { checks: [], removed: [] } });
      // The reaction comes after 6.c4 (ply 11). Link the alternative
      // to the actual move it discusses, 5.Nf3 (ply 9).
      const linkedPly = proposal.includes('5.exf6') ? 9 : ply;
      saved.review = { summary: text, strengths: [{ text }], keyMoments: [{ ply: linkedPly, comment: text }] };
      reverifyRecord(saved, { others });
      for (const result of [saved.transcript[0].text, saved.review.summary, saved.review.strengths[0].text, saved.review.keyMoments[0].comment]) {
        assert.equal(result, end.text, text);
      }
    }
  }
});

test('coordinated choices share a mover and a parent, including repeated SAN and comma lists', () => {
  const old = game(a, 4).rec, recent = game(b, 5, 'b').rec;
  for (const [live, past, prefix, proposals] of [
    [recent, [old], 'Last game you played Ba6', [
      'I can play Qd2 and I can play Qd3', 'I can play Qd2, Qd3 or Ba6',
      'I can play Qh8, Qd3 or Ba6', 'I can play Qd2, Qh8, or Ba6', 'I can play Qd2, Qd3 and Qh8',
    ]],
    [game(c, 6).rec, [old, recent], 'Two games ago I played exf3', [
      'now I can play exf3 and I can play Qb4', 'I can play exf3, Qb4 or Qh8',
      'I can play exf3, Qh8 or Qb6', 'I can play exf3 or Qb6', 'I can play exf3 or Nf6',
      'I can play exf3 or e3', 'now I can play e3 or exf3',
    ]],
  ]) for (const proposal of proposals) for (const text of orders(prefix, proposal)) {
    const v = verifyText(text, context(live, past));
    assert.equal(v.ok, !/Qh8|e3/.test(proposal), text);
    assert.equal(v.checked.filter(x => x.record).length, 1);
    const options = v.checked.filter(x => !x.record);
    assert.equal(options.length, proposal.includes(',') ? 3 : 2);
    for (const x of options) {
      assert.equal(text.slice(...x.span), x.token);
      assert.equal(x.ok, !['Qh8', 'e3'].includes(x.token));
      if (x.ok) assert.equal(x.origin, live.moves.at(-1).fenAfter);
    }
  }
  const ctx = context(game(c, 6).rec, [old, recent]);
  for (const reply of ['you can play gxf3 or Qxf3', 'I can play gxf3', 'you can play hxf3']) {
    const v = verifyText('Two games ago I played exf3, but if I play exf3 now, ' + reply + '.', ctx);
    assert.equal(v.ok, reply.includes('Qxf3'), reply);
    assert.equal(v.checked[0].record.ply, 12);
    if (v.ok) for (const x of v.checked.slice(2)) assert.equal(x.origin, game(c + ' exf3', 6).fen);
  }
});

test('dated quiet moves and captures bind the replacement, seat, board and mapped review to one turn', () => {
  const past = [game(a, 4).rec, game(b, 5, 'b').rec];
  for (const seat of ['w', 'b']) {
    const live = game(c.split(' ').slice(0, 11).join(' '), 6, seat).rec;
    const ctx = context(live, past);
    const who = seat === 'w' ? 'you' : 'I';
    for (const [actor, choice, ok] of [
      [who, '5.a3 instead of 5.Nf3', true], [who, '5. exf6 rather than 5. Nf3', true],
      [who, '5.a3 instead of 6.c4', false], [who, '5. exf6 rather than 6. c4', false],
      [who, '5.Nh3 instead of 5.Nf3', true], [who, '5.Nh3 instead of 6.c4', false],
      [who, '5.a3+ instead of 5.Nf3', false], [who, '5.a3 instead of 5.Nf3+', false],
      [who, '5.a3 instead of 5...fxe5', false], [who, '5.exf6 instead of 5.Nc3', false],
      [seat === 'w' ? 'I' : 'you', '5.a3 instead of 5.Nf3', false],
      [seat === 'w' ? 'I' : 'you', '5.exf6 instead of 5.Nf3', false],
    ]) {
      const proposal = actor + ' could have played ' + choice;
      for (const dated of [proposal, 'this game ' + proposal, proposal + ' this game']) {
        for (const text of orders('Two games ago you played 6.d4', dated)) {
          const v = verifyText(text, ctx);
          assert.equal(v.ok, ok, text);
          if (!ok) continue;
          const alt = v.checked.find(x => x.insteadOf);
          assert.equal(alt.origin, live.moves[8].fenBefore);
          assert.equal(alt.insteadOf, '5.Nf3');
          for (const x of v.checked) assert.equal(text.slice(...x.span), x.token);
        }
      }
    }
    const text = 'Two games ago you played 6.d4, but this game ' + who + ' could have played 5.a3 instead of 5.Nf3.';
    const review = { strengths: [9, 11].map(ply => ({ text, refs: [{ ply }] })),
      keyMoments: [9, 11].map(ply => ({ ply, comment: text })) };
    checkReview(review, ctx);
    assert.deepEqual(review.strengths.map(x => x.text), [text, '']);
    assert.deepEqual(review.keyMoments.map(x => x.comment), [text, '']);
    ctx.history[8].fenBefore = ctx.history[10].fenBefore;
    assert.equal(verifyText(text, ctx).ok, false);
  }
});

test('the historical date on a replacement cannot produce a current proposal receipt', () => {
  const ctx = context(game(c, 6).rec, [game(a, 4).rec, game(b, 5, 'b').rec]);
  for (const text of orders('Two games ago you played 6.d4', 'you could have played 5.a3 instead of 5.Nf3 in game 4')) {
    const v = verifyText(text, ctx);
    assert.ok(!v.checked.some(x => x.token === '5.a3' && x.ok));
    assert.ok(v.unchecked.some(x => x.text === '5.a3'));
    assert.equal(v.checked.find(x => x.token === '5.Nf3').record.game, 4);
  }
});

// A square assertion is not another move option. It has its own proof
// after the reply, while sibling alternatives use the first move's board.
function checkReplySquares(verdict, text, score) {
  const facts = verdict.checked.filter(x => x.variation);
  const expected = score ? [...text.matchAll(/([a-h][1-8]) is (empty|occupied)\b/g)] : [];
  assert.equal(facts.length, expected.length, text);
  if (!expected.length) return 0;
  const board = new Chess();
  for (const san of score.split(' ')) board.move(san);
  const origin = board.fen(), moves = score === b ? ['Qd2', 'Bd7'] : ['exf3', 'gxf3'];
  for (const san of moves) board.move(san);
  for (const [i, fact] of facts.entries()) {
    const m = expected[i];
    assert.deepEqual(fact.variation, { origin, moves, fen: board.fen() }, text);
    assert.equal(fact.ply, undefined, text);
    assert.deepEqual(fact.span, [m.index, m.index + m[0].length], text);
    assert.equal(fact.ok, !!board.get(m[1]) === (m[2] === 'occupied'), text);
  }
  return facts.length;
}

test('a square assertion ends a list, while a pawn choice or conditional reply gets its own board', () => {
  const old = game(a, 4).rec, recent = game(b, 5, 'b').rec;
  for (const seat of ['w', 'b']) {
    for (const [score, number, past, prefix, earlier, first, proposals] of [
      [b, 5, [old], 'Last game you played Ba6', 19, 'Qd2', [
        ['and e3 is empty'], [', e3 is a target'], ['and a3 is empty'], [', and a3 is a square'],
        ['or a3', 'a3', true], ['or e3', 'e3', false], ['or e3 is legal here', 'e3', false],
      ]],
      [c, 6, [old, recent], 'Two games ago I played exf3', 12, 'exf3', [
        ['and e3 is occupied'], [', and e3 is a target'], ['and a3 is empty'], ['or e3', 'e3', false],
      ]],
    ]) {
      const live = game(score, number, seat), ctx = context(live.rec, past);
      const [actor, other] = live.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
      function check(phrase, expected) {
        for (const text of orders(prefix, phrase)) {
          const v = verifyText(text, ctx);
          const hasReply = phrase.startsWith('if ') && phrase.includes('can reply with');
          const squaresOk = !checkReplySquares(v, text, hasReply ? score : null) ||
            v.checked.filter(x => x.variation).every(x => x.ok);
          assert.equal(v.ok, squaresOk && expected.every(([, ok]) => ok), text);
          assert.deepEqual(v.checked.filter(x => x.record).map(x => x.record.ply), [earlier], text);
          const moves = v.checked.filter(x => !x.record && !x.variation);
          assert.equal(moves.length, expected.length, text);
          for (const [i, [token, ok, board = live.fen, parent]] of expected.entries()) {
            const start = text.indexOf(phrase) + phrase.indexOf(token);
            const x = moves[i];
            assert.deepEqual([x.token, x.span, x.ok, x.origin, x.after],
              [token, [start, start + token.length], ok, ok ? board : undefined, parent], text);
          }
        }
      }
      for (const [tail, option, ok] of proposals) {
        const phrase = actor + ' can play ' + first + (tail.startsWith(',') ? '' : ' ') + tail;
        check(phrase, [[first, true], ...(option ? [[option, ok]] : [])]);
      }
      const choice = score === b ? 'a3' : 'a6', numberPrefix = score === b ? '9. ' : '7... ';
      for (const tail of ['immediately', 'right now', 'to gain space', 'looks legal here',
        'before the queen retreats', 'without committing the knight', 'if I want', 'is a pawn push', 'is a pawn break', 'looks like a legal move']) {
        for (const [token, ok] of [[choice, true], ['e3', false], [numberPrefix + 'e3', false]]) {
          check(actor + ' can play ' + first + ' or ' + token + ' ' + tail, [[first, true], [token, ok]]);
        }
      }
      for (const tail of ['is still occupied', 'is your pawn', 'is my knight', 'remains a target', 'looks empty', 'is under attack']) {
        check(actor + ' can play ' + first + ' or e3 ' + tail, [[first, true]]);
      }
      const after = game(score + ' ' + first, number, seat);
      const parent = after.rec.moves.at(-1).label;
      const legal = number === 5 ? 'e6' : 'a3', label = number === 5 ? '9...' : '8.';
      const sibling = score === b ? 'Bd7' : 'gxf3';
      // Each proposal inherits the actor and board of its sibling. A time
      // phrase mentioning a different move does not introduce an option.
      for (const join of ['and', 'or']) {
        const start = actor + ' can play ' + first + ' ' + join + ' ';
        const reply = 'if ' + actor + ' play ' + first + ' now, ' + other + ' can reply with ' + sibling + ' ' + join + ' ';
        const replies = [[first, true], [sibling, true, after.fen, parent]];
        for (const tail of ['is permitted here', 'is allowed here', 'is a valid continuation here',
          'is also legal after that move', 'would be perfectly playable', 'is my other idea', 'is a reasonable continuation after that move',
          'is just as legal here']) {
          for (const ok of [true, false]) {
            const move = ok ? choice : 'e3', response = ok ? legal : 'e3';
            check(start + move + ' ' + tail, [[first, true], [move, ok]]);
            check(reply + response + ' ' + tail, [...replies, [response, ok, after.fen, parent]]);
          }
        }
        for (const state of ['empty', 'occupied']) check(reply + 'e3 is ' + state, replies);
        for (const tail of ['is empty after that move', 'is occupied on the next move',
          'is occupied since your move', 'is empty throughout the next move',
          'is still a weakness despite the legal reply', 'has your pawn on it before that capture']) {
          for (const square of ['e3', choice]) check(start + square + ' ' + tail, [[first, true]]);
          for (const square of ['e3', legal]) check(reply + square + ' ' + tail, replies);
        }
      }
      for (const tail of ['is unoccupied', 'has no pawn on it', 'has your pawn on it', 'is a weakness', 'is still a weakness']) {
        for (const join of ['and', 'or']) {
          for (const square of [choice, 'e3']) {
            check(actor + ' can play ' + first + ' ' + join + ' ' + square + ' ' + tail, [[first, true]]);
          }
          check('if ' + actor + ' play ' + first + ' now, ' + other + ' can reply with ' + sibling + ' ' + join + ' e3 ' + tail,
            [[first, true], [sibling, true, after.fen, parent]]);
        }
      }
      for (const tail of ['immediately', 'to gain space', 'looks legal here']) {
        for (const [token, ok] of [[legal, true], ['e3', false], [label + ' e3', false]]) {
          check('if ' + actor + ' play ' + first + ' now, ' + other + ' can reply with ' + sibling + ' or ' + token + ' ' + tail,
            [[first, true], [sibling, true, after.fen, parent], [token, ok, after.fen, parent]]);
        }
      }
      for (const verb of ['play', 'reply with']) for (const date of ['', label, label + ' ']) {
        for (const [reply, ok] of [[legal, true], ['e3', false]]) {
          const move = date + reply;
          check('if ' + actor + ' play ' + first + ' now, ' + other + ' can ' + verb + ' ' + move,
            [[first, true], [move, ok, after.fen, parent]]);
        }
      }
      check('if ' + actor + ' play ' + first + ' now, ' + actor + ' can reply with ' + legal,
        [[first, true], [legal, false, after.fen, parent]]);
      if (score === b) for (const start of ['a3', '9.a3', '9. a3']) {
        check('if ' + actor + ' play ' + start + ' now, ' + other + ' can play Bd7',
          [[start, true], ['Bd7', true, game(b + ' a3', 5, seat).fen, '9.a3']]);
      }
    }
  }
});

test('disjunctions in the offer checker respect the mixed move scope', () => {
  const ctx = context(game(c, 6).rec, [game(a, 4).rec, game(b, 5, 'b').rec]);
  for (const [move, tails] of [
    [true, ['e3', 'e3 immediately', 'e3 to gain space', 'e3 looks legal', 'e3 is a pawn push']],
    [false, ['e3 is a target', 'a3 is empty', 'e3 is unoccupied', 'e3 has your pawn on it', 'e3 is still a weakness']],
  ]) for (const tail of tails) {
    for (const text of orders('Two games ago I played exf3', 'I can play exf3 or ' + tail)) {
      const v = verifyText(text, ctx);
      const expected = move ? [12, 'legal', 'no such move on this turn'] : [12, 'legal'];
      if (text.startsWith('I can')) expected.push(expected.shift());
      assert.deepEqual(v.checked.map(x => x.record?.ply || x.via || x.why), expected, text);
      const review = { summary: text };
      checkReview(review, ctx);
      assert.equal(review.summary, move ? '' : text);
    }
  }
});

test('this game until 14.Nd5 uses just the current score even with an identical earlier move', () => {
  const score = 'd4 Nf6 c4 c6 Nc3 g6 Nf3 d5 e3 a6 Bd3 Bg7 O-O Qd6 Ne5 Nbd7 f4 O-O c5 Qc7 Bd2 Nxe5 dxe5 Ne8 e4 dxe4';
  const previous = game(score + ' Nd5 cxd5', 1).rec;
  for (const prior of [previous, compact(previous)]) {
    const ctx = context(game(score + ' Nd5 cxd5', 2).rec, [prior], 'review');
    const text = 'You had the better side of this game until 14.Nd5.';
    const result = verifyText(text, ctx);
    assert.deepEqual(result.checked.map(c => [c.via, claimKind(c), c.span]), [['history', 'move', [43, 49]]]);
    for (const sentence of orders('Last game you played 14.Nd5', 'this game you played 14.Nd5')) {
      const v = verifyText(sentence, ctx);
      assert.equal(v.ok, true);
      assert.equal(v.checked.length, 2);
      assert.deepEqual(v.checked.map(c => c.span[0]), [sentence.indexOf('14.Nd5'), sentence.lastIndexOf('14.Nd5')]);
      assert.equal(v.checked.find(c => c.record).record.ply, 27);
      assert.equal(v.checked.filter(c => c.via === 'history').length, 1);
    }
    const missing = verifyText(text, context(game(score, 2).rec, [prior], 'review'));
    assert.equal(missing.ok, false);
    assert.ok(!missing.checked.some(c => c.ok));
  }
});

test('one cxd4 can have both a legality and a recorded prediction with different spans', () => {
  const live = game('e4 e6 d4 d5 e5 c5 Nf3 Nc6 Bd3 Nf6 exf6 Be7 fxe7 Qa5+ Bd2 Qc7 Bb5 f5', 2, 'b');
  const rec = live.rec;
  const text = 'My pawn on d4 was there for the taking, and I was worried about cxd4.';
  const worry = 'I was worried about cxd4';
  const run = s => verifyText(s, context(rec, []));
  rec.decisions = [{ ply: 17, intent: { predictions: { worry: [{ move: 'cxd4' }] } } }];
  const v = run(text);
  assert.equal(v.ok, true);
  assert.deepEqual(v.checked.map(c => [claimKind(c), c.span]), [['move', [64, 68]], ['prediction', [44, 68]]]);
  assert.deepEqual(notChecked(text, v.checked, v.unchecked).map(x => x.text), ['My pawn on d4 was there for the taking']);
  const twice = run(worry + ' and ' + worry + '.');
  assert.deepEqual(twice.checked.map(c => c.span), [[20, 24], [49, 53], [0, 24], [29, 53]]);
  rec.decisions[0].intent.predictions.worry = [{ move: 'f5' }];
  const mismatch = run(text);
  assert.equal(mismatch.ok, false);
  assert.deepEqual(mismatch.checked.map(c => [c.ok, c.span]), [[true, [64, 68]], [false, [44, 68]]]);
  rec.decisions = [];
  const missing = run(text);
  assert.deepEqual(missing.checked.map(claimKind), ['move']);
  assert.ok(notChecked(text, missing.checked, missing.unchecked).some(x => x.text === worry));
});

test('permission and denial keep their own polarity, mover and parent through modifiers', () => {
  const old = game(a, 4).rec, recent = game(b, 5, 'b').rec;
  for (const [score, prior, past, ply, first, choice, sibling, reply] of [
    [b, [old], 'Last game you played Ba6', 19, 'Qd2', 'a3', 'Bd7', 'e6'],
    [c, [old, recent], 'Two games ago I played exf3', 12, 'exf3', 'a6', 'gxf3', 'a3'],
  ]) for (const seat of ['w', 'b']) {
    const live = game(score, prior.length + 4, seat), ctx = context(live.rec, prior);
    const [actor, other] = live.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
    const after = game(score + ' ' + first, prior.length + 4, seat);
    const parent = after.rec.moves.at(-1).label;
    for (const join of ['and', 'or']) for (const conditional of [false, true]) {
      const lead = conditional ? 'if ' + actor + ' play ' + first + ' now, ' + other + ' can reply with ' + sibling
        : actor + ' can play ' + first;
      const board = conditional ? after.fen : live.fen;
      for (const tail of ['is permitted', 'is indeed legal', 'is in fact legal', 'is one of the legal moves',
        'is not permitted', 'is indeed not legal', 'is not one of the legal replies', 'is illegal']) {
        const denied = /\b(?:not|illegal)\b/.test(tail);
        for (const legal of [false, true]) {
          const token = legal ? (conditional ? reply : choice) : 'e3';
          const phrase = lead + ' ' + join + ' ' + token + ' ' + tail + ' here';
          for (const text of orders(past, phrase)) {
            const v = verifyText(text, ctx);
            assert.equal(v.ok, legal !== denied, text);
            assert.deepEqual(v.checked.filter(x => x.record).map(x => x.record.ply), [ply], text);
            const moves = v.checked.filter(x => !x.record);
            assert.equal(moves.length, conditional ? 3 : 2, text);
            assert.equal(moves[0].origin, live.fen, text);
            if (conditional) assert.equal(moves[1].origin, after.fen, text);
            const x = moves.at(-1), start = text.indexOf(token + ' ' + tail);
            assert.deepEqual([x.token, x.span, x.ok, x.after],
              [token, [start, start + 2], legal !== denied, conditional ? parent : undefined], text);
            assert.equal(x.origin, !denied && legal ? board : undefined, text);
            assert.equal(x.deniedFrom, denied ? board : undefined, text);
            if (denied) {
              assert.equal(claimKind(x), 'legality');
              assert.equal(locateRanges(text, x).length, 2);
              assert.equal(x.via, legal ? null : 'not legal on this turn');
            }
          }
        }
      }
    }
  }
});

test('missing position, mover, date or continuation cannot prove a denied move', () => {
  const ctx = context(game(b, 5, 'b').rec, [game(a, 4).rec]);
  const text = 'Last game you played Ba6, but I can play Qd2 or e3 is not permitted here.';
  for (const [s, input] of [[text, { ...ctx, fens: [] }], [text, { ...ctx, voss: null }],
    [text.replace('I can', 'you can'), ctx], [text.replace('or e3', 'or 7.e3'), ctx],
    ['Last game you played Ba6, but if I play Qh8 now, you can reply with Bd7 or e3 is not permitted here.', ctx]]) {
    const v = verifyText(s, input);
    assert.ok(!v.checked.some(x => x.deniedFrom), s);
    assert.ok(v.unchecked.some(x => x.text.includes('e3 is not permitted')), s);
  }
  for (const s of ['I can play Qd2 or e3 is not permitted here.', 'e3 is not permitted here.']) {
    const v = verifyText(s, ctx);
    assert.equal(v.checked.at(-1).deniedFrom, ctx.fens.at(-1));
  }
});

test('a numbered move evaluated in retrospect stays on its recorded turn', () => {
  const ctx = context(game(b, 5, 'b').rec, [game(a, 4).rec]);
  for (const tail of ["was the engine's top choice", 'was a legal move']) {
    const v = verifyText('5.d4 ' + tail + '.', ctx);
    const played = v.checked.find(x => x.token === '5.d4');
    assert.equal(played?.via, 'history');
    assert.equal(played.origin, undefined);
  }
});

test('an exclusivity assertion counts choices, while preference and rank require separate evidence', () => {
  const played = context(game('e4 e5 c3', 1).rec, []);
  assert.equal(verifyText('c3 is a tidy little move.', played).ok, true);
  const forced = { fens: ['1r6/8/8/8/8/k3P3/8/K7 w - - 0 1'] };
  const only = verifyText('e4 is the only legal move here.', forced);
  assert.equal(only.ok, true);
  assert.equal(only.checked[0].legalCount, 1);
  assert.equal(verifyText('e4 is not the only legal move here.', forced).ok, false);
  for (const [score, past, first, pawn, count] of [
    [b, 'Last game you played Ba6', 'Qd2', 'a3', 44],
    [c, 'Two games ago I played exf3', 'exf3', 'a6', 40],
  ]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (score === c) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const actor = g.chess.turn() === seat ? 'you' : 'I';
    for (const [tail, expected] of [['is not the only legal move', true], ['is the only legal move', false],
      ['is not my first choice'], ['is my preferred move'], ["is not the engine's top choice"]]) {
      for (const text of orders(past, actor + ' can play ' + first + ' and ' + pawn + ' ' + tail + ' here')) {
        const v = verifyText(text, ctx), start = text.indexOf(pawn);
        if (tail.includes("engine's top choice")) {
          assert.equal(v.ok, false, text);
          const rank = v.checked.find(c => c.token === "engine's top choice");
          assert.equal(rank?.ok, false, text);
          assert.equal(rank.ply, ctx.history.at(-1).ply + 1, text);
          assert.equal(text.slice(...rank.span), rank.token, text);
          assert.match(rank.why, /no legal option and recorded first choice/, text);
          continue;
        }
        assert.equal(v.ok, expected !== false, text);
        assert.equal(v.checked.length, expected == null ? 2 : 3, text);
        if (expected == null) {
          assert.deepEqual(v.unchecked.map(x => x.text), [pawn + ' ' + tail], text);
          continue;
        }
        const check = v.checked.find(x => x.token === pawn);
        assert.deepEqual([check.legalCount, check.checkedFrom, check.ok], [count, g.fen, expected]);
        assert.deepEqual(check.span, [start, start + 2]);
        assert.deepEqual(check.annotation, { token: tail, span: [start + 3, start + 3 + tail.length] });
      }
    }
  }
});

test('direct and coordinated reply predicates use the responding side after the conditional move', () => {
  for (const [score, past, first, reply, other] of [
    [b, 'Last game you played Ba6', 'Qd2', 'e6', 'Bd7'],
    [c, 'Two games ago I played exf3', 'exf3', 'a3', 'gxf3'],
  ]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (score === c) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const after = game(score + ' ' + first, prior.length + 4, seat);
    const [actor, responder, who, wrong] = g.chess.turn() === seat ? ['you', 'I', 'me', 'you'] : ['I', 'you', 'you', 'me'];
    const lead = 'if ' + actor + ' play ' + first + ' now, ';
    for (const prefix of ['', responder + ' can reply with ' + other + ' and ']) {
      for (const [move, negated] of [[reply, false], [reply, true], ['e3', true]]) {
        const tail = 'is ' + (negated ? 'not ' : '') + 'a legal reply for ' + who;
        for (const text of orders(past, lead + prefix + move + ' ' + tail)) {
          const v = verifyText(text, ctx), start = text.indexOf(move + ' ' + tail);
          assert.equal(v.ok, !negated || move === 'e3', text);
          assert.equal(v.checked.length, prefix ? 4 : 3, text);
          const checks = v.checked.filter(x => !x.record), last = checks.at(-1);
          assert.equal(checks[0].origin, g.fen);
          if (prefix) assert.equal(checks[1].origin, after.fen);
          assert.equal(last.after, after.rec.moves.at(-1).label);
          assert.equal(negated ? last.deniedFrom : last.origin, after.fen);
          assert.deepEqual(last.span, [start, start + 2]);
          assert.deepEqual(last.annotation, { token: tail, span: [start + 3, start + 3 + tail.length] });
          assert.ok(!notChecked(text, v.checked, v.unchecked).some(x => x.text.includes(tail)));
        }
      }
    }
    for (const phrase of [lead + 'e3 is not a legal reply for ' + wrong,
      lead + 'e3 is not a legal reply on move 5', lead + 'e3 is not permitted last game',
      lead.replace(first, 'Qh8') + 'e3 is not a legal reply']) {
      const v = verifyText(past + ', but ' + phrase + '.', ctx);
      assert.ok(!v.checked.some(x => x.token === 'e3' && x.ok), phrase);
      assert.ok(v.unchecked.some(x => x.text.includes('e3')), phrase);
    }
    const purpose = lead + reply + ' is a legal reply to gain space.';
    const v = verifyText(purpose, ctx);
    assert.ok(notChecked(purpose, v.checked, v.unchecked).some(x => x.text === 'to gain space'));
    const direct = lead + reply + ' is a legal reply for ';
    assert.equal(verifyText(direct + wrong + '.', ctx).ok, false);
    assert.equal(verifyText(direct + who + '.', ctx).checked.at(-1).origin, after.fen);
    const stale = { ...ctx, moveFens: [g.rec.moves.at(-3).fenAfter] };
    assert.ok(!verifyText('e3 is not permitted here.', stale).checked.some(x => x.deniedFrom));
  }
});

test('a question after a historical assertion preserves the assertion and its single receipt', () => {
  const g = game(b, 5, 'b'), prior = game(a, 4).rec;
  for (const rec of [prior, compact(prior)]) {
    const ctx = context(g.rec, [rec]);
    for (const [move, ok] of [['Ba6', true], ['Na8', false]]) {
      const text = 'Last game you played ' + move + ', so here is my question: why?';
      const v = verifyText(text, ctx);
      assert.equal(v.ok, ok);
      assert.equal(v.checked.length, 1);
      assert.deepEqual(v.checked[0].span, ok ? [21, 24] : [0, 24]);
      const review = { summary: text };
      checkReview(review, ctx);
      assert.equal(review.summary, ok ? text : '');
    }
    assert.equal(verifyText('Did you play Na8 last game?', ctx).ok, true);
  }
});

test('upgrade drops a stale positive denial after a failed parent without reviving the held sentence', () => {
  const ctx = context(game(b, 5, 'b').rec, [game(a, 4).rec]);
  const sentence = 'Last game you played Ba6, but if I play Qh8 now, e3 is not a legal reply here.';
  const checks = verifyText(sentence, ctx).checked.map(x => ({ ...x, removedIndex: 0 }));
  assert.deepEqual(checks.map(c => c.ok), [true, false]);
  const stale = { token: 'e3', ok: true, span: [49, 51], kind: 'legality', deniedFrom: ctx.fens.at(-1), removedIndex: 0 };
  const removed = [{ sentence, bad: ['Qh8'] }];
  const old = { text: '', verification: { checks: [...checks, stale], removed, unchecked: [] } };
  const saved = reverifyLine(old, ctx);
  assert.equal(saved.withheld, true);
  assert.deepEqual(saved.verification, { checks, removed, unchecked: [] });
  assert.equal(reverifyLine(saved, ctx), null);
});

test('positive comparisons check only the proposed move on its own turn', () => {
  for (const [score, past, first, pawn, sibling, reply] of [
    [b, 'Last game you played Ba6', 'Qd2', 'a3', 'Bd7', 'e6'],
    [c, 'Two games ago I played exf3', 'exf3', 'a6', 'gxf3', 'a3'],
  ]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (score === c) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const after = game(score + ' ' + first, g.rec.num, seat);
    const [actor, responder] = g.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
    const options = actor + ' can play ' + first;
    const condition = 'if ' + actor + ' play ' + first + ' now, ';
    for (const [prefix, tail, legal, board, count] of [
      [options + ' and ', 'is the best move', pawn, g, 3],
      [options + ' and ', 'is the best legal move here', pawn, g, 3],
      [options + ' or ', 'is clearly even better', pawn, g, 3],
      [condition, 'looks like the strongest reply', reply, after, 3],
      [condition + responder + ' can reply with ' + sibling + ' and ', 'is even better', reply, after, 4],
    ]) for (const move of [legal, 'e3']) for (const text of orders(past, prefix + move + ' ' + tail)) {
      const v = verifyText(text, ctx), start = text.indexOf(move + ' ' + tail);
      assert.equal(v.ok, move === legal, text);
      assert.equal(v.checked.length, count, text);
      assert.equal(v.checked.find(x => x.record)?.record.ply, score === b ? 19 : 12);
      const live = v.checked.filter(x => !x.record);
      assert.equal(live[0].origin, g.fen);
      if (count === 4) assert.equal(live[1].origin, after.fen);
      const check = live.at(-1);
      assert.deepEqual(check.span, [start, start + 2], text);
      assert.equal(check.origin, v.ok ? board.fen : undefined);
      assert.equal(check.after, board === after ? after.rec.moves.at(-1).label : undefined);
      assert.equal(check.annotation, undefined);
      assert.deepEqual(v.bad, v.ok ? [] : ['e3']);
      assert.deepEqual(v.unchecked.map(x => x.text), [tail.replace(/ here$/, '')]);
    }
    for (const tail of ['is my preferred move', 'is not my first choice', 'is not the best move']) {
      const v = verifyText(past + ', but ' + options + ' and e3 ' + tail + '.', ctx);
      assert.ok(v.ok);
      assert.equal(v.checked.length, 2);
      assert.deepEqual(v.unchecked.map(x => x.text), ['e3 ' + tail]);
    }
    const square = verifyText(past + ', but ' + options + ' and e3 is a better target.', ctx);
    assert.equal(square.checked.length, 2);
    assert.ok(square.ok);
    const missing = verifyText(condition + reply + ' is even better.', { ...ctx, fens: [], moveFens: [] });
    assert.ok(!missing.checked.some(x => x.token === reply && x.ok));
    for (const parent of [condition.replace(first, 'Qh8'), condition.replace(actor, responder)]) {
      const v = verifyText(past + ', but ' + parent + reply + ' is even better.', ctx);
      assert.equal(v.ok, false);
      assert.ok(!v.checked.some(x => x.token === reply && x.ok));
    }
  }
});

test('square protection and personal rankings do not substitute for move legality', () => {
  for (const [score, past, first, pawn, sibling, reply] of [
    [b, 'Last game you played Ba6', 'Qd2', 'a3', 'Bd7', 'e6'],
    [c, 'Two games ago I played exf3', 'exf3', 'a6', 'gxf3', 'a3'],
  ]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (score === c) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const after = game(score + ' ' + first, g.rec.num, seat);
    if (score === b) {
      assert.deepEqual(g.chess.attackers('e3', 'w').sort(), ['f2', 'g5']);
      assert.deepEqual(after.chess.attackers('e3', 'w').sort(), ['d2', 'f2', 'g5']);
    }
    const [actor, responder] = g.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
    const options = actor + ' can play ' + first;
    const replies = 'if ' + actor + ' play ' + first + ' now, ' + responder + ' can reply with ' + sibling;
    for (const [prefix, who, board, legal, count] of [
      [options, actor, g, pawn, 2], [replies, responder, after, reply, 3],
    ]) {
      const [owner, object, wrong] = who === 'I' ? ['my', 'me', 'your'] : ['your', 'you', 'my'];
      for (const [move, tail, ok] of [
        ['e3', 'is better defended after that move'],
        [legal, 'is better defended after that move'],
        ['e3', 'is much better protected now'],
        ['e3', 'is not better controlled by my queen'],
        ['e3', 'is clearly better defended next move'],
        [legal, 'is the best available square for my bishop'],
        ['e3', 'is ' + owner + ' preferred move'],
        [legal, 'is not ' + owner + ' best legal move'],
        ['e3', 'is even better right now', false],
        ['e3', 'is ' + owner + ' best legal move here', false],
        [legal, 'is ' + owner + ' best legal move here', true],
        [legal, 'is ' + wrong + ' best legal move here', false],
        ['e3', 'is the best legal move for ' + object + ' here', false],
        [legal, 'is the best legal move for ' + object + ' here', true],
      ]) for (const text of orders(past, prefix + ' and ' + move + ' ' + tail)) {
        const v = verifyText(text, ctx);
        assert.equal(v.ok, ok !== false, text);
        assert.equal(v.checked.length, count + Number(ok != null), text);
        assert.equal(v.checked.find(x => x.record)?.record.ply, score === b ? 19 : 12);
        const live = v.checked.filter(x => !x.record);
        assert.equal(live[0].origin, g.fen);
        if (board === after) assert.equal(live[1].origin, after.fen);
        if (ok == null) continue;
        const check = live.at(-1), start = text.indexOf(move + ' ' + tail);
        assert.deepEqual(check.span, [start, start + 2], text);
        assert.equal(check.origin, ok ? board.fen : undefined);
        assert.equal(check.annotation, undefined);
        assert.deepEqual(v.bad, ok ? [] : [move]);
        assert.deepEqual(v.unchecked.map(x => x.text), [tail.replace(/ (?:here|right now)$/, '')]);
      }
    }
  }
});

test('comparison modifiers preserve each option unless they describe the square', () => {
  for (const [score, past, first, sibling] of [
    [b, 'Last game you played Ba6', 'Qd2'],
    [c, 'Two games ago I played exf3', 'exf3', 'gxf3'],
  ]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (sibling) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const [actor, responder] = g.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
    const prefix = sibling ? 'if ' + actor + ' play ' + first + ' now, ' + responder + ' can reply with ' + sibling
      : actor + ' can play ' + first;
    const board = sibling ? game(score + ' ' + first, g.rec.num, seat) : g;
    for (const [tail, square] of [
      ['is even better overall'], ['is better still'], ['is best played now'], ['is better right away'],
      ['is better defended after that move', true], ['is under better control now', true],
      ['is much better protected here', true], ['is better left unoccupied', true],
      ['is better supported after that move', true], ['is better supported by the queen', true],
      ['has much better support', true], ['is now under better guard', true],
      ['is best left open', true], ['is a better place for a knight', true],
      ['is best played to gain support'], ['is the better legal move here'],
      ['is a better home for the knight', true], ['is better shielded by the bishop', true],
      ['is the better move for the queen'], ['is by far the better move'],
      ['is by far the best supported square', true],
      ['is the best legal defense'], ['is under these circumstances the best legal move'],
      ['is under pressure the best defense'], ['is the best defence here'], ['is better under time pressure'],
      ['is the strongest defense ' + (sibling ? responder : actor) + ' can play'],
      ['is under better defense', true], ['is under better guard after the legal move', true],
      ['is better supported because the move is legal', true],
      ['is under better cover after that move', true], ['is under much better pawn cover', true],
      ['is under better cover from three pieces after that move', true],
      ['is under much better cover now', true], ['is under far better coverage here', true],
      ['is under considerably better protection after that move', true],
      ['is under the strongest pressure', true], ['is under better watch', true],
      ['is the best legal reply under these circumstances'],
      ['is under real pressure still the best legal move'],
      ['is under the best possible cover', true], ['is under the best available cover', true],
      ['is under better cover even though the alternative is legal', true],
      ['is the best legal cover move'],
    ]) for (const move of ['e3', 'a3']) for (const text of orders(past, prefix + ' and ' + move + ' ' + tail)) {
      const v = verifyText(text, ctx), ok = square || move === 'a3';
      assert.equal(v.ok, ok, text);
      assert.deepEqual(v.bad, ok ? [] : ['e3'], text);
      assert.equal(v.checked.length, (sibling ? 3 : 2) + Number(!square), text);
      assert.equal(v.checked.find(x => x.record)?.record.ply, sibling ? 12 : 19);
      const live = v.checked.filter(x => !x.record);
      assert.equal(live[0].origin, g.fen);
      if (sibling) assert.equal(live[1].origin, board.fen);
      if (square) continue;
      const check = live.at(-1), start = text.indexOf(move + ' ' + tail);
      assert.deepEqual(check.span, [start, start + 2]);
      assert.equal(check.origin, ok ? board.fen : undefined);
      assert.equal(check.after, sibling ? '7...exf3' : undefined);
      assert.equal(check.annotation, undefined);
      assert.deepEqual(v.unchecked.map(x => x.text), [tail.replace(/ (?:now|here|to gain support|for the queen)$/, '')]);
    }
  }
});

test('a covered square can also be proposed on the same turn as its sibling', () => {
  for (const [score, past, first, sibling] of [
    [b, 'Last game you played Ba6', 'Qd2'],
    [c, 'Two games ago I played exf3', 'exf3', 'gxf3'],
  ]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (sibling) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const [actor, responder] = g.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
    const prefix = sibling ? 'if ' + actor + ' play exf3 now, ' + responder + ' can reply with gxf3'
      : actor + ' can play ' + first;
    const board = sibling ? game(score + ' ' + first, g.rec.num, seat) : g;
    for (const sq of ['e3', 'a3']) for (const [description, assertion, denied] of [
      ['is under better cover and ', 'is legal to play'],
      ['is under better cover and ' + sq + ' ', 'is a legal move'],
      ['is under better protection and ' + sq + ' ', 'is not permitted', true],
      ['is under better cover and ', 'can legally be played now'],
      ['is better defended but ', 'cannot be played', true],
      ['is under better cover and ', 'legal to play'],
      ['is under better cover even though the alternative is legal'],
      ['is under better cover and the other move is playable'],
      ['is under better cover'],
    ]) for (const text of orders(past, prefix + ' and ' + sq + ' ' + description + (assertion || ''))) {
      const v = verifyText(text, ctx);
      const ok = !assertion || (sq === 'a3') !== !!denied;
      assert.equal(v.ok, ok, text);
      assert.deepEqual(v.bad, ok ? [] : [sq], text);
      assert.equal(v.checked.length, (sibling ? 3 : 2) + Number(!!assertion), text);
      const historical = v.checked.find(x => x.record);
      assert.deepEqual([historical.record.game, historical.record.ply], [4, sibling ? 12 : 19]);
      const live = v.checked.filter(x => !x.record);
      assert.equal(live[0].origin, g.fen);
      if (sibling) assert.equal(live[1].origin, board.fen);
      if (!assertion) continue;
      const check = live.at(-1), start = text.lastIndexOf(sq);
      assert.deepEqual(check.span, [start, start + 2], text);
      assert.equal(check.after, sibling ? '7...exf3' : undefined);
      assert.equal(check.origin, !denied && ok ? board.fen : undefined);
      assert.equal(check.deniedFrom, denied ? board.fen : undefined);
      const [from, to] = check.annotation.span;
      assert.equal(from, text.indexOf(assertion), text);
      assert.equal(text.slice(from, to), check.annotation.token);
      assert.ok(assertion.startsWith(check.annotation.token));
    }
  }
});

test('a destination tests the named piece and a target opinion tests no move', () => {
  for (const [score, past, reply] of [[b, 'Last game you played Ba6', false],
    [c, 'Two games ago I played exf3', true]]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(score, prior.length + 4, seat), ctx = context(g.rec, prior);
    const [actor, responder] = g.chess.turn() === seat ? ['you', 'I'] : ['I', 'you'];
    const prefix = reply ? 'if ' + actor + ' play exf3 now, ' + responder + ' can reply with gxf3'
      : actor + ' can play Qd2';
    const board = reply ? game(score + ' exf3', g.rec.num, seat) : g;
    for (const [subject, predicate, legal, piece, route] of [
      ['e3 is empty and ', 'is a legal destination for the bishop', !reply, 'bishop', 'Be3'],
      ['a3 is empty but ', 'is not a legal destination for either bishop', false, 'bishop'],
      ['a3 is empty and a3 ', 'is a legal destination for the bishop', false, 'bishop'],
      ['a3 is empty and e3 ', 'is not a legal destination for the bishop', !reply, 'bishop', 'Be3'],
      ['e3 is defended and a3 ', 'is a legal destination for a pawn', true, 'pawn', 'a3'],
      ['d3 ', 'is a legal destination for the bishop', true, 'bishop', 'Bd3'],
      ['d3 ', 'is a legal bishop move', true, 'bishop', 'Bd3'],
      ['a3 is empty and e3 ', 'is a legal move', false],
      ['e3 is defended and a3 ', 'is a legal move', true],
      ['e3 is under better cover but ', 'is still a possible target'],
      ['a3 is empty and ', 'is a possible target for the bishop'],
    ]) for (const text of orders(past, prefix + ' and ' + subject + predicate)) {
      const v = verifyText(text, ctx), ok = legal == null || legal !== predicate.includes('not');
      const falseSquare = reply && subject.startsWith('e3 is empty');
      assert.equal(v.ok, ok && !falseSquare, text);
      assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), (reply ? 3 : 2) + Number(legal != null), text);
      assert.equal(v.checked.find(x => x.record).record.ply, reply ? 12 : 19);
      const live = v.checked.filter(x => !x.record && !x.variation);
      assert.equal(live[0].origin, g.fen);
      if (reply) assert.equal(live[1].origin, board.fen);
      if (legal == null) continue;
      const x = live.at(-1), token = subject.match(/[a-h][1-8]/g).at(-1), at = text.lastIndexOf(token);
      assert.deepEqual(v.bad, [...(ok ? [] : [token]), ...(falseSquare ? ['e3 is empty'] : [])], text);
      assert.deepEqual(x.span, [at, at + 2], text);
      assert.equal(x.after, reply ? '7...exf3' : undefined);
      assert.equal(x.annotation.token, predicate);
      assert.equal(text.slice(...x.annotation.span), predicate);
      if (!piece) {
        assert.equal(x.origin, legal ? board.fen : undefined);
        continue;
      }
      assert.equal(x.kind, 'legality');
      assert.equal(x.destinationPiece, piece);
      assert.equal(x.checkedFrom, board.fen);
      assert.equal(x.origin, undefined);
      assert.equal(x.legal, legal);
      assert.deepEqual(x.routes.map(m => m.san), legal ? [route] : []);
      if (legal && token === 'e3') assert.equal(x.routes[0].from, 'g5');
    }
  }
});

test('passive play keeps the actor and turn with or without a modifier', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const turn = board.chess.moveNumber();
    for (const modal of ['can', 'can legally', 'cannot legally']) for (const [suffix, valid] of [
      ['for White', true], ['by White', true], ['by Black', false], ['for Black', false],
      ['by me', white === 'I'], ['for you', white === 'you'],
      ['for White on move ' + turn, true], ['by White on move ' + (turn + 1), false],
    ]) {
      const denied = modal.startsWith('cannot');
      const predicate = modal + ' be played ' + suffix;
      for (const text of orders(past, prefix + ' and a3 is empty and ' + predicate)) {
        const v = verifyText(text, ctx);
        const x = v.checked.find(c => c.token === 'a3');
        assert.equal(v.ok, denied ? !valid : valid, text);
        assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), (reply ? 3 : 2) + Number(!denied || valid), text);
        if (denied && !valid) {
          assert.equal(x, undefined, text);
          assert.ok(v.unchecked.some(u => u.text.includes(predicate)), text);
          continue;
        }
        assert.equal(x.ok, valid && !denied, text);
        assert.equal(x.annotation.token, predicate);
        assert.equal(text.slice(...x.annotation.span), predicate);
        assert.equal(x.origin, valid && !denied ? board.fen : undefined);
        assert.equal(x.deniedFrom, denied ? board.fen : undefined);
        assert.equal(x.after, reply ? '7...exf3' : undefined);
      }
    }
  }
});

test('a route must satisfy the source, piece, mover and date together before negation', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const turn = board.chess.moveNumber(), bishop = reply ? 'f1' : 'c4', other = reply ? 'c1' : 'g5';
    for (const [subject, piece, from, san] of [
      ['d3 is empty and ', 'bishop', bishop, 'Bd3'],
      ['d3 is empty and d3 ', 'bishop', other],
      ['e3 is defended but a3 ', 'pawn', 'a2', 'a3'],
      ['a3 is empty and ', 'pawn', 'b2'],
      ['d3 ', 'queen', 'd1', reply ? undefined : 'Qd3'],
      ['b1 ', 'rook', 'a1', 'Rb1'],
      ['b1 ', 'rook', 'h1'],
    ]) for (const denied of [false, true]) for (const dated of [false, true]) {
      const claim = (denied ? 'is not' : 'is') + ' a legal destination for the ' + piece +
        (dated ? ' from ' : ' on ') + from + (dated ? ' for White on move ' + turn : '');
      for (const text of orders(past, prefix + ' and ' + subject + claim)) {
        const v = verifyText(text, ctx), ok = !!san !== denied;
        const token = subject.match(/[a-h][1-8]/g).at(-1), at = text.lastIndexOf(token);
        assert.equal(v.ok, ok, text);
        assert.deepEqual(v.bad, ok ? [] : [token], text);
        assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), reply ? 4 : 3, text);
        assert.equal(v.checked.find(x => x.record).record.ply, reply ? 12 : 19);
        const x = v.checked.find(x => x.destinationPiece);
        assert.equal(x.checkedFrom, board.fen);
        assert.equal(x.after, reply ? '7...exf3' : undefined);
        assert.equal(x.source, from);
        assert.deepEqual(x.span, [at, at + 2]);
        assert.equal(text.slice(...x.annotation.span), claim);
        assert.deepEqual(x.routes, san ? [{ san, from }] : []);
      }
    }
    for (const text of orders(past, prefix + ' and a3 is a legal pawn move on move ' + turn)) {
      const v = verifyText(text, ctx);
      assert.equal(v.ok, true, text);
      assert.equal(v.checked.length, reply ? 4 : 3);
    }
    for (const claim of ['is a legal pawn move on move 20', 'is a legal pawn move for Black', 'is a legal destination for a pawn on move 20',
      'is a legal pawn move by White for Black', 'is a legal destination for Black’s pawn on a2 for White']) {
      for (const text of orders(past, prefix + ' and a3 is empty and ' + claim)) {
        const v = verifyText(text, ctx);
        assert.deepEqual(v.bad, ['a3'], text);
        assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), reply ? 4 : 3);
        const x = v.checked.find(x => !x.ok);
        assert.equal(x.checkedFrom, board.fen);
        assert.equal(x.annotation.token, claim);
        assert.equal(x.why, claim.includes('20') ? 'wrong turn' : 'wrong mover');
      }
    }
  }
});

test('unresolved sources and missing positions cannot establish a route or its denial', () => {
  const ctx = context(game(b, 5, 'b').rec, [game(a, 4).rec]);
  for (const verb of ['is', 'is not']) for (const suffix of ['from there', 'on a6', 'on c4 or g5', 'on c4']) {
    const text = 'Last game you played Ba6, but I can play Qd2 and d3 ' + verb + ' a legal destination for the bishop ' + suffix + '.';
    const v = verifyText(text, suffix === 'on c4' ? { ...ctx, moveFens: [], fens: [] } : ctx);
    assert.ok(!v.checked.some(x => x.token === 'd3'), text);
    assert.ok(v.unchecked.some(x => x.kind === 'move legality'), text);
  }
});

test('each destination predicate keeps its source and the same verified reply position', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const good = reply ? 'f1' : 'c4', wrong = reply ? 'c1' : 'g5';
    const yes = 'is available to the bishop at ' + good;
    const no = 'is available to the bishop currently at ' + wrong;
    const denial = 'is not available to the bishop from ' + wrong;
    const turn = ' at move ' + board.chess.moveNumber();
    const blackPawn = 'is a legal pawn move for Black';
    for (const [phrase, expected] of [
      [yes + turn, [[yes + turn, true]]],
      [no + turn, [[no + turn, false]]],
      [yes + ' and ' + no, [[yes, true], [no, false]]],
      [no + ' and ' + yes, [[no, false], [yes, true]]],
      [yes + ' and ' + denial, [[yes, true], [denial, true]]],
      [yes + ' but ' + denial.slice(3), [[yes, true], [denial.slice(3), true]]],
      [yes + ' and d3 ' + no, [[yes, true], [no, false]]],
      [yes + ' and d3 is empty and ' + no, [[yes, true], [no, false]]],
      [yes + ' and a3 ' + blackPawn, [[yes, true], [blackPawn, false]]],
      [yes + ' and a3 is empty and ' + blackPawn, [[yes, true], [blackPawn, false]]],
      [yes + ' but not for the bishop on ' + wrong, [[yes, true], ['not for the bishop on ' + wrong, true]]],
    ]) for (const text of orders(past, prefix + ' and d3 is empty and ' + phrase)) {
      const v = verifyText(text, ctx);
      const claims = v.checked.filter(x => x.destinationPiece);
      assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), (reply ? 3 : 2) + expected.length, text);
      assert.deepEqual(claims.map(x => [x.annotation.token, x.ok]), expected, text);
      assert.deepEqual(v.bad, expected.filter(x => !x[1]).map(([p]) => p === blackPawn ? 'a3' : 'd3'), text);
      for (const x of claims) {
        assert.equal(x.checkedFrom, board.fen);
        assert.equal(x.after, reply ? '7...exf3' : undefined);
        assert.equal(text.slice(...x.annotation.span), x.annotation.token);
        const at = text.lastIndexOf(x.token, x.annotation.span[0]);
        assert.deepEqual(x.span, [at, at + 2]);
        if (x.destinationPiece === 'bishop') assert.deepEqual(x.routes,
          x.source === good ? [{ san: 'Bd3', from: good }] : []);
      }
    }

    for (const [left, right] of [[good, wrong], [wrong, good]]) for (const sq of ['d3', 'a3']) {
      for (const denied of [false, true]) for (const explicit of [false, true]) {
        const predicate = (denied ? 'is not' : 'is') + ' a legal destination for the bishop on ' +
          left + ' or ' + (explicit ? 'the bishop at ' : '') + right;
        for (const text of orders(past, prefix + ' and ' + sq + ' is empty and ' + predicate)) {
          const v = verifyText(text, ctx);
          assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), (reply ? 3 : 2) + Number(explicit), text);
          assert.equal(v.ok, !explicit || (sq === 'd3') !== denied, text);
          if (!explicit) {
            assert.ok(v.unchecked.some(x => x.kind === 'move legality'), text);
            continue;
          }
          const x = v.checked.find(x => x.destinationPiece);
          assert.equal(x.checkedFrom, board.fen);
          assert.equal(x.annotation.token, predicate);
          assert.deepEqual(x.routes, sq === 'd3' ? [{ san: 'Bd3', from: good }] : []);
        }
      }
    }
  }
});

test('shortened destination predicates agree with their fully repeated equivalents', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const good = reply ? 'f1' : 'c4', wrong = reply ? 'c1' : 'g5';
    const illegal = 'is an illegal destination for', available = 'is available to', unavailable = 'is not available to';
    for (const [square, first, left, join, short, full, right, expected] of [
      ['d3', illegal, wrong, 'and', 'for', illegal, good, [true, false]],
      ['d3', illegal, good, 'and', 'also for', illegal, wrong, [false, true]],
      ['a3', illegal, wrong, 'and', 'for', illegal, good, [true, true]],
      ['d3', unavailable, wrong, 'and', 'to', unavailable, good, [true, false]],
      ['a3', unavailable, good, 'and', 'also to', unavailable, wrong, [true, true]],
      ['a3', 'is unavailable to', wrong, 'and', 'likewise to', 'is unavailable to', good, [true, true]],
      ['d3', unavailable, wrong, 'yet', 'unavailable to', 'is unavailable to', good, [true, false]],
      ['d3', available, good, 'but', 'not to', unavailable, wrong, [true, true]],
      ['d3', illegal, wrong, 'but', 'not for', 'is a legal destination for', good, [true, true]],
      ['d3', unavailable, wrong, 'but', 'available to', available, good, [true, true]],
      ['d3', available, good, 'right now and', 'also to', available, wrong, [true, false]],
      ['d3', available, good, 'and', '', available, wrong, [true, false]],
    ]) for (const relation of [short, full]) {
      const p = first + ' the bishop at ' + left;
      const q = (relation ? relation + ' ' : '') + 'the bishop on ' + right;
      for (const text of orders(past, [prefix, 'and', square, p, join, q].join(' '))) {
        const v = verifyText(text, ctx);
        const routes = v.checked.filter(x => x.destinationPiece);
        assert.equal(v.checked.length, reply ? 5 : 4, text);
        assert.deepEqual(v.bad, expected.filter(ok => !ok).map(() => square), text);
        assert.deepEqual(routes.map(x => x.ok), expected, text);
        assert.deepEqual(routes.map(x => x.source), [left, right]);
        assert.deepEqual(routes.map(x => x.annotation.token), [p, q]);
        assert.equal(v.checked.find(x => x.record).record.ply, reply ? 12 : 19);
        assert.equal(v.checked.find(x => x.token === (reply ? 'gxf3' : 'Qd2')).origin, board.fen);
        for (const x of routes) {
          assert.equal(x.checkedFrom, board.fen);
          assert.equal(x.after, reply ? '7...exf3' : undefined);
          assert.equal(text.slice(...x.annotation.span), x.annotation.token);
          assert.equal(text.slice(...x.span), square);
          assert.deepEqual(x.routes, square === 'd3' && x.source === good ? [{ san: 'Bd3', from: good }] : []);
        }
      }
    }
  }
});

test('availability to a player and to a piece use the same sibling board', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const player = white === 'I' ? 'me' : 'you';
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const bishop = reply ? 'c1' : 'g5';
    const turn = board.chess.moveNumber();
    for (const [subject, phrase, ok, piece] of [
      ['a3', 'is unavailable', false],
      ['a3', 'is unavailable to White', false],
      ['a3', 'is unavailable to White as a pawn move', false],
      ['a3', 'is unavailable to ' + player + ' as a pawn push', false],
      ['a3', 'is not available to ' + player + ' on move ' + turn, false],
      ['a3', 'is unavailable to the player to move', false],
      ['the pawn move a3', 'is unavailable to White', false],
      ['a3', 'is available to White', true],
      ['a3', 'is available to ' + player + ' at move ' + turn, true],
      ['a3', 'is unavailable to the pawn on a2', false, 'pawn'],
      ['a3', 'is unavailable to the bishop on ' + bishop, true, 'bishop'],
      ['a3', 'is unavailable to White as a bishop move', true, 'bishop'],
      ['a3', 'is available to Black', false],
      ['a3', 'is available to White on move 20', false],
      ['a3', 'is unavailable to Black', null],
      ['a3', 'is unavailable to White on move 20', null],
      ['a3', 'is unavailable to the bishop at a6', null],
      ['a3', 'is empty', null],
      ['a3', 'is available to White as a target', null],
    ]) for (const text of orders(past, [prefix, 'and', subject, phrase].join(' '))) {
      const v = verifyText(text, ctx);
      assert.equal(v.checked.length - checkReplySquares(v, text, reply ? c : null), (reply ? 3 : 2) + Number(ok !== null), text);
      assert.deepEqual(v.bad, ok === false ? ['a3'] : [], text);
      assert.equal(v.checked.find(x => x.record).record.ply, reply ? 12 : 19);
      assert.equal(v.checked.find(x => x.token === (reply ? 'gxf3' : 'Qd2')).origin, board.fen);
      if (ok === null) continue;
      const x = v.checked.find(x => x.token === 'a3');
      assert.equal(x.ok, ok, text);
      assert.equal(x.destinationPiece, piece);
      assert.equal(x.after, reply ? '7...exf3' : undefined);
      assert.equal(text.slice(...x.span), 'a3');
      assert.equal(text.slice(...x.annotation.span), phrase);
      if (piece) assert.deepEqual(x.routes, piece === 'pawn' ? [{ san: 'a3', from: 'a2' }] : []);
      if (piece) assert.equal(x.checkedFrom, board.fen);
      else if (ok) assert.equal(x.origin, board.fen);
      else if (phrase.includes('unavailable') || phrase.includes('not available')) {
        assert.equal(x.deniedFrom, board.fen);
        assert.equal(x.why, 'legal on this turn');
      }
    }
  }
});

test('pawn actions bind the stated source while square descriptions do not imply pushes', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const player = white === 'I' ? 'me' : 'you';
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const turn = board.chess.moveNumber(), bishop = reply ? 'f1' : 'c4';
    const cases = [];
    for (const source of ['a2', 'b2', 'a6']) for (const denial of [false, true]) {
      const verb = denial ? 'is unavailable to ' : 'is available to ';
      const proof = source === 'a6' ? [] : [[source, (source === 'a2') !== denial]];
      cases.push(
        ['a3', verb + 'White as a pawn push from ' + source, proof],
        ['a3', verb + player + ' on move ' + turn + ' as a pawn advance from ' + source, proof],
        ['a3', verb + 'White as a pawn move from ' + source + ' on move ' + turn, proof],
        ['a3', verb + 'White as a pawn move from ' + source + ' on move 20', denial ? [] : [[source, false]]],
      );
    }
    for (const [square, phrase, expected] of [
      ...cases,
      ['d3', 'is available to White as a landing square', []],
      ['d3', 'is available to White as a landing square via Bd3', [[undefined, true]]],
      ['d3', 'is unavailable to White as a landing square via Bd3', [[undefined, false]]],
      ['d3', 'is available to ' + player + ' as a useful central square here', []],
      ['a3', 'is not available to White as an escape square', []],
      ['d3', 'is available to White as a landing square for the bishop on ' + bishop, [[bishop, true]]],
      ['a3', 'is available to Black as a pawn push from a2', [['a2', false]]],
      ['a3', 'is not available to White as a pawn push from b2', [['b2', true]]],
      ...['to', 'is available to'].map(join => ['a3', 'is available to White as a pawn move from a2 and ' +
        join + ' ' + player + ' as a pawn push from b2', [['a2', true], ['b2', false]]]),
    ]) for (const text of orders(past, [prefix, 'and', square, phrase].join(' '))) {
      const v = verifyText(text, ctx), routes = v.checked.filter(x => x.token === square);
      assert.equal(v.checked.length, (reply ? 3 : 2) + expected.length, text);
      assert.deepEqual(routes.map(x => [x.source, x.ok]), expected, text);
      assert.deepEqual(v.bad, expected.filter(([, ok]) => !ok).map(() => square), text);
      assert.equal(v.checked.find(x => x.record).record.ply, reply ? 12 : 19);
      assert.equal(v.checked.find(x => x.token === (reply ? 'gxf3' : 'Qd2')).origin, board.fen);
      for (const [i, x] of routes.entries()) {
        assert.equal(x.checkedFrom, board.fen);
        assert.equal(x.after, reply ? '7...exf3' : undefined);
        assert.equal(text.slice(...x.span), square);
        assert.equal(text.slice(...x.annotation.span), phrase.split(' and ')[i]);
        if (!x.why) assert.deepEqual(x.routes, x.source === 'b2' ? [] :
          [{ san: square === 'd3' ? 'Bd3' : 'a3', from: x.source ?? bishop }]);
      }
    }
  }
});

test('each landing route has its own predicate and consumes only its own SAN occurrence', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const prefix = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3'
      : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const turn = board.chess.moveNumber(), bishop = reply ? 'f1' : 'c4', wrong = reply ? 'c1' : 'g5';
    const landing = 'as a landing square ';
    const first = 'is available to White ' + landing + 'via Bd3';
    const bRoute = [{ san: 'Bd3', from: bishop }];
    const qRoute = reply ? [] : [{ san: 'Qd3', from: 'd1' }];
    for (const [join, phrase, ok, routes] of [
      ['but', 'unavailable via Qd3', reply, qRoute],
      ['but', 'illegal via Qd3', reply, qRoute],
      ['but', 'is impossible via Bd3', false, bRoute],
      ['and', 'legal via Bd3', true, bRoute],
      ['and', 'is permitted via Qd3', !reply, qRoute],
      ['and', 'also available via Qd3', !reply, qRoute],
      ['but', 'is unavailable via Bd3', false, bRoute],
      ['but', 'not available via Bd3', false, bRoute],
      ['and', 'available via Bd3 from ' + wrong, false, []],
      ['and', 'available via Bd3 from ' + bishop + ' on move ' + turn, true, bRoute],
      ['and', 'available to White via ' + turn + '.Bd3', true, bRoute],
      ['and', 'available to Black via Bd3', false, undefined],
      ['and', 'available via Bd3 on move 20', false, undefined],
      ['and', 'available via Bd3+', false, []],
      ['and', 'available for the bishop on ' + bishop + ' via Bd3', true, bRoute],
      ['but', 'unavailable via Nd3', true, []],
    ]) for (const second of [phrase, phrase.replace('via ', landing + 'via ')]) {
      for (const text of orders(past, [prefix, 'and d3', first, join, second].join(' '))) {
        const v = verifyText(text, ctx);
        assert.deepEqual(v.bad, ok ? [] : ['d3'], text);
        assert.equal(v.checked.length, reply ? 5 : 4, text);
        assert.equal(v.checked.find(x => x.record).record.ply, reply ? 12 : 19);
        assert.equal(v.checked.find(x => x.token === (reply ? 'gxf3' : 'Qd2')).origin, board.fen);
        const claims = v.checked.filter(x => x.token === 'd3');
        assert.deepEqual(claims.map(x => x.ok), [true, ok], text);
        assert.deepEqual(claims.map(x => x.routes), [bRoute, routes], text);
        for (const [i, x] of claims.entries()) {
          assert.equal(x.checkedFrom, board.fen);
          assert.equal(x.after, reply ? '7...exf3' : undefined);
          assert.equal(text.slice(...x.span), 'd3');
          assert.equal(text.slice(...x.annotation.span), i ? second : first, text);
        }
      }
    }
    for (const text of orders(past, [prefix, 'and d3', first, 'but the pawn push d3 is unavailable'].join(' '))) {
      const v = verifyText(text, ctx);
      const [route, push] = v.checked.filter(x => x.token === 'd3');
      assert.equal(v.ok, true, text);
      assert.equal(route.checkedFrom, board.fen);
      assert.equal(push.deniedFrom, board.fen);
      assert.equal(push.span[0], text.indexOf('d3 is unavailable'));
    }
    for (const [suffix, ok] of [['and via Nd3', false], ['but not via Bd3', false],
      ['and also via Qd3', !reply], ['but not via Qd3', reply], ['or Nd3', false]]) {
      for (const text of orders(past, [prefix, 'and d3', first, suffix].join(' '))) {
        const v = verifyText(text, ctx);
        assert.deepEqual(v.bad, ok ? [] : ['d3'], text);
        assert.equal(v.checked.length, reply ? 5 : 4, text);
        assert.equal(v.checked.filter(x => x.token === 'd3').at(-1).annotation.token, suffix.split(' ').slice(1).join(' '));
      }
    }
  }
});

test('independent proposals after landing routes retain the choice board and their own polarity', () => {
  for (const reply of [false, true]) for (const seat of ['w', 'b']) {
    const prior = [game(a, 4).rec];
    if (reply) prior.push(game(b, 5, 'b').rec);
    const g = game(reply ? c : b, prior.length + 4, seat), ctx = context(g.rec, prior);
    const board = reply ? game(c + ' exf3', g.rec.num, seat) : g;
    const [white, black] = seat === 'w' ? ['you', 'I'] : ['I', 'you'];
    const lead = reply ? 'if ' + black + ' play exf3 now, ' + white + ' can reply with gxf3' : white + ' can play Qd2';
    const past = reply ? 'Two games ago I played exf3' : 'Last game you played Ba6';
    const route = ' and d3 is available to White as a landing square via Bd3';
    const pair = route + (reply ? ' but unavailable via Qd3' : ' and legal via Qd3');
    const turn = board.chess.moveNumber();
    for (const [count, bridge] of ['', route, pair].entries()) {
      for (const [phrase, token, ok, denied] of [
        ['White can play Qh8', 'Qh8', false],
        ['White can play e3', 'e3', false],
        ['White can play a3', 'a3', true],
        ['Black can play Bd3', 'Bd3', false],
        [white + ' can also play Bd3', 'Bd3', true],
        [black + ' can play a3', 'a3', false],
        ['Bd3 is illegal', 'Bd3', false, true],
        ['Bd3 is legal', 'Bd3', true],
        ['White cannot play Bd3', 'Bd3', false, true],
        ['White cannot play Qh8', 'Qh8', true, true],
        ['White can play Bd3 on move ' + turn, 'Bd3', true],
        ['White can play Bd3 on move 20', 'Bd3', false],
      ]) for (const text of orders(past, lead + bridge + ' and ' + phrase)) {
        const v = verifyText(text, ctx);
        const start = text.lastIndexOf(token);
        assert.deepEqual(v.bad, ok ? [] : [token], text);
        assert.deepEqual(v.checked.filter(x => x.record).map(x => [x.record.game, x.record.ply]),
          [[4, reply ? 12 : 19]], text);
        assert.equal(v.checked.length, (reply ? 4 : 3) + count, text);
        const last = v.checked.filter(x => !x.record).at(-1);
        assert.deepEqual(last.span, [start, start + token.length], text);
        assert.equal(last.after, reply ? '7...exf3' : undefined, text);
        assert.equal(denied ? last.deniedFrom : ok ? last.origin : last.checkedFrom, board.fen, text);
        if (last.annotation) assert.equal(text.slice(...last.annotation.span), last.annotation.token);
        const routes = v.checked.filter(x => x.destinationPiece);
        assert.equal(routes.length, count, text);
        assert.ok(routes.every(x => x.ok && x.checkedFrom === board.fen), text);
        if (count) assert.equal(routes[0].routes[0].from, reply ? 'f1' : 'c4');
      }
    }
    for (const text of orders(past, lead + pair + ' and Bd3 is legal but Bd3 is illegal')) {
      const v = verifyText(text, ctx);
      const independent = v.checked.filter(x => x.token === 'Bd3');
      assert.deepEqual(v.bad, ['Bd3'], text);
      assert.deepEqual(independent.map(x => x.span[0]), [text.indexOf('Bd3 is legal'), text.indexOf('Bd3 is illegal')]);
      assert.equal(independent[0].origin, board.fen);
      assert.equal(independent[1].deniedFrom, board.fen);
    }
  }
});

test('a numbered live nomination checks the next grade independently of the preceding choice', () => {
  for (const seat of ['w', 'b']) {
    const g = game(b, 5, seat), ctx = context(g.rec, [game(a, 4).rec]);
    const lead = (seat === 'w' ? 'you' : 'I') + ' can play Qd2 and ';
    for (const top of [null, 'Qd2', 'a3']) {
      ctx.engine.positions = [{ fen: g.rec.moves.at(-1).fenBefore, top: ['Rh6'] }];
      if (top) ctx.engine.positions.push({ fen: g.fen, top: [top] });
      for (const label of ['top move', 'best move', 'first choice', 'engine’s top choice']) {
        for (const denied of [false, true]) {
          const phrase = '9.a3 is ' + (denied ? 'not ' : '') + 'the ' + label + ' here';
          const ok = !!top && (top === 'a3') !== denied;
          for (const text of orders('Last game you played Ba6', lead + phrase)) {
            const v = verifyText(text, ctx);
            assert.deepEqual(v.bad, ok ? [] : [label], text);
            assert.equal(v.checked.length, 4, text);
            assert.equal(v.checked.find(x => x.token === 'Ba6').record.ply, 19);
            assert.equal(v.checked.find(x => x.token === 'Qd2').origin, g.fen);
            const [option, rank] = v.checked.filter(x => x.ply === 17);
            assert.equal(option.token, '9.a3');
            assert.equal(option.origin, g.fen);
            assert.equal(rank.ok, ok);
            assert.equal(text.slice(...rank.span), label);
            assert.equal(text.slice(...option.span), option.token);
            if (top) assert.match(rank.via || rank.why, new RegExp('first choice ' + top));
            const review = { summary: text, keyMoments: [{ ply: 16, comment: text }] };
            checkReview(review, ctx);
            assert.equal(review.summary, ok ? text : '');
            assert.equal(review.keyMoments[0].comment, review.summary);
          }
        }
      }
      for (const personal of ['9.a3 is my first choice', '9.a3 is not your first choice', 'a3 is not the best move']) {
        for (const text of orders('Last game you played Ba6', lead + personal + ' here')) {
          const v = verifyText(text, ctx);
          assert.deepEqual(v.unchecked.map(x => x.text), [personal], text);
          assert.equal(v.checked.length, 2);
          assert.ok(v.ok);
        }
      }
    }
  }
});

test('numbered current ranks route separately from personal and bare preferences', async () => {
  const g = game(b, 5, 'b'), ctx = context(g.rec, [game(a, 4).rec]);
  const fen = g.fen;
  const before = deps.llmStream;
  try {
    for (const first of [null, 'Qd2', 'a3']) {
      ctx.engine.positions = ctx.engine.positions.filter(p => p.fen !== fen);
      if (first) ctx.engine.positions.push({ fen, top: [first] });
      for (const phrase of ['9.a3 is the top move', '9.a3 is the best move', '9.a3 is the first choice',
        '9.a3 is the engine’s top choice', 'a3 is the engine’s top choice', '9.a3 is my first choice',
        'a3 is not my first choice', 'a3 is not the best move']) {
        const preference = phrase.includes('my') || phrase.includes('not the best');
        const ok = preference || first === 'a3';
        for (const text of orders('Last game you played Ba6', 'I can play Qd2 and ' + phrase + ' here')) {
          const v = verifyText(text, ctx);
          assert.equal(v.ok, ok, text + JSON.stringify(v));
          assert.equal(v.checked.filter(c => c.token === 'Ba6' && c.via === 'earlier game record').length, 1, text);
          assert.ok(v.checked.some(c => c.token === 'Qd2' && c.via === 'legal'), text);
          if (preference) assert.ok(v.unchecked.some(c => c.text === phrase), text);
          else {
            const rank = v.checked.filter(c => /choice|move/.test(c.token));
            assert.equal(rank.length, 1, text);
            assert.equal(rank[0].ply, 17, text);
            assert.equal(rank[0].ok, ok);
            assert.equal(text.slice(...rank[0].span), rank[0].token);
            assert.equal(v.checked.filter(c => c.token.endsWith('a3')).length, 1, text);
            assert.ok(v.checked.some(c => c.origin === fen && c.token.endsWith('a3')), text);
          }
          const w = { summary: text, keyMoments: [{ ply: 16, comment: text }] };
          checkReview(w, ctx);
          assert.equal(w.summary, ok ? text : '', text);
          assert.equal(w.keyMoments[0].comment, ok ? text : '', text);
          const parts = [];
          deps.llmStream = async (_, __, { onText }) => {
            for (let i = 0; i < text.length; i += 8) onText(text.slice(i, i + 8));
            return { text, meta: {} };
          };
          await new Game({...g.rec, transcript: []}).speak({ kind: 'reaction', ply: 16, fallback: null, verifyCtx: ctx,
            emit: e => { if (e.type === 'speech_part') parts.push(e.text); } });
          assert.equal(parts.join(' '), ok ? text : '', text);
        }
      }
    }
  } finally { deps.llmStream = before; }
});

test('a live rank owns its date, side and opinion in either order, independently of numbered legality', () => {
  for (const seat of ['w', 'b']) {
    const g = game(b, 5, seat), ctx = context(g.rec, [game(a, 4).rec]);
    const sibling = (seat === 'w' ? 'you' : 'I') + ' can play Qd2';
    for (const [top, phrase, outcome] of [
      ['a3', 'engine’s top choice at ply 19', false],
      ['a3', 'engine’s top choice at ply 17', true],
      ['a3', 'top move on move 9 for White', true],
      ['a3', 'top move for Black on move 9', false],
      ['a3', 'best move on move 20', false],
      ['Qd2', 'first choice for White', false],
      ['Qd2', 'not the top move at ply 17', true],
      ['Qd2', 'not the top move at ply 19', false],
      [null, 'not the top move for White', false],
      ['Qd2', 'top move in my opinion', null],
      ['Qd2', 'best move for me personally', null],
      ['a3', 'not the first choice in my view', null],
      ['Qd2', 'engine’s top choice in my opinion', false],
    ]) {
      ctx.engine.positions = [{ fen: g.rec.moves.at(-1).fenBefore, top: ['a3'] }];
      if (top) ctx.engine.positions.push({ fen: g.fen, top: [top] });
      const label = phrase.replace(/^not the /, '');
      const option = '9.a3 is ' + (phrase.startsWith('not ') ? '' : 'the ') + phrase;
      for (const live of [sibling + ' and ' + option, option + ' and ' + sibling]) {
        for (const text of orders('Last game you played Ba6', live)) {
          const v = verifyText(text, ctx);
          assert.deepEqual(v.bad, outcome === false ? [label] : [], text);
          assert.equal(v.checked.length, outcome === null ? 3 : 4, text);
          for (const x of v.checked) assert.equal(text.slice(...x.span), x.token);
          const past = v.checked.find(x => x.token === 'Ba6').record;
          assert.deepEqual([past.game, past.ply], [4, 19]);
          for (const san of ['9.a3', 'Qd2']) assert.equal(v.checked.find(x => x.token === san).origin, g.fen);
          if (outcome === null) {
            assert.deepEqual(v.unchecked.map(x => text.slice(...x.span)), [option.slice(5)]);
          } else {
            const rank = v.checked.find(x => x.token === label);
            assert.equal(rank.ply, 17);
            assert.equal(rank.ok, outcome);
          }
        }
      }
    }
    ctx.engine.positions = [{ fen: g.fen, top: ['Qd2'] }];
    const text = 'Last game you played Ba6, but 9.a3 is the top move here and ' + sibling + ' in my opinion.';
    assert.deepEqual(verifyText(text, ctx).bad, ['top move']);
    ctx.engine.positions = [{ fen: g.fen, top: ['a3'] }];
    assert.deepEqual(verifyText(text, { ...ctx, reviewLinks: [{ ply: 14 }] }).bad, ['top move']);
    ctx.engine.positions.push({ fen: g.fen, top: ['Qd2'] });
    assert.deepEqual(verifyText(text, ctx).bad, ['top move']);
  }
});

test('personal quality leaves factual roles intact and an attributed grade keeps its own date', () => {
  for (const seat of ['w', 'b']) {
    const g = game(b, 5, seat), ctx = context(g.rec, [game(a, 4).rec]);
    const sibling = (seat === 'w' ? 'you' : 'I') + ' can play Qd2';
    for (const [top, phrase, token, ok] of [
      ['a3', 'best move for Black in my opinion', 'for Black', false],
      [null, 'best move for White in my opinion', 'for White', true],
      ['Qd2', 'best move on move 9, in my opinion', 'on move 9', true],
      ['a3', 'best move on move 20, in my opinion', 'on move 20', false],
      [null, 'not the top move in my view at ply 19', 'at ply 19', false],
      ['Qd2', 'not the top move at ply 17 in my opinion', 'at ply 17', true],
      ['a3', 'top move according to the engine at ply 19', null, false],
      ['a3', 'top move according to the engine at ply 17', null, true],
      [null, 'top move according to the engine at ply 17', null, false],
      ['Qd2', 'not the top move according to the engine at ply 17', null, true],
      ['Qd2', 'top move in my opinion according to the engine', null, false],
    ]) {
      ctx.engine.positions = top ? [{ fen: g.fen, top: [top] }] : [];
      const label = token || phrase.replace(/^not the /, '');
      const option = '9.a3 is ' + (phrase.startsWith('not ') ? '' : 'the ') + phrase;
      for (const live of [sibling + ' and ' + option, option + ' and ' + sibling]) {
        for (const text of orders('Last game you played Ba6', live)) {
          const v = verifyText(text, ctx);
          assert.deepEqual(v.bad, ok ? [] : [label], text);
          assert.equal(v.checked.length, 4, text);
          const past = v.checked.find(c => c.token === 'Ba6').record;
          assert.deepEqual([past.game, past.ply], [4, 19]);
          for (const san of ['Qd2', '9.a3']) assert.equal(v.checked.find(c => c.token === san).origin, g.fen);
          const fact = v.checked.find(c => c.token === label);
          assert.equal(fact.ply, 17);
          assert.equal(fact.ok, ok);
          for (const c of v.checked) assert.equal(text.slice(...c.span), c.token);
          assert.equal(v.unchecked.length > 0, !!token);
          for (const c of v.unchecked) {
            assert.equal(text.slice(...c.span), c.text);
            assert.ok(c.span[1] <= fact.span[0] || c.span[0] >= fact.span[1]);
          }
        }
      }
    }
    ctx.engine.positions = [{ fen: g.fen, top: ['a3'] }];
    const lead = 'Last game you played Ba6, but 9.a3 is the top move';
    const v = verifyText(lead + ' for White at ply 17 and White can play Qh8.', ctx);
    assert.deepEqual(v.bad, ['Qh8']);
    assert.ok(v.checked.some(c => c.token === 'top move for White at ply 17' && c.ok));
    const q = verifyText(lead + ' for White and for Black in my opinion.', ctx);
    assert.deepEqual(q.bad, ['for Black']);
    assert.ok(q.checked.some(c => c.token === 'for White' && c.ok));
    const separate = verifyText(lead + ' and in my opinion ' + sibling + '.', ctx);
    assert.ok(separate.checked.some(c => c.token === 'top move' && c.ok));
  }
});

test('personal emphasis retains the nominated engine player until attribution is resolved', () => {
  for (const seat of ['w', 'b']) {
    const g = game(b, 5, seat), ctx = context(g.rec, [game(a, 4).rec]);
    const [white, black] = seat === 'w' ? ['you', 'me'] : ['me', 'you'];
    for (const [top, phrase, ok] of [
      ['a3', 'engine’s top choice for ' + black + ' personally', false],
      ['a3', 'engine’s top choice for ' + white + ' personally at ply 17', true],
      ['a3', 'top move for ' + black + ' personally according to the engine', false],
      ['a3', 'top move according to the engine for ' + white + ' personally on move 20', false],
      ['Qd2', 'not the engine’s top choice for ' + black + ' personally on move 9', false],
      ['Qd2', 'not the engine’s top choice for ' + white + ' personally', true],
      [null, 'not the top move for ' + white + ' personally according to Stockfish', false],
      ['Qd2', 'best move for ' + black + ' personally', null],
    ]) {
      ctx.engine.positions = top ? [{ fen: g.fen, top: [top] }] : [];
      const option = '9.a3 is ' + (phrase.startsWith('not ') ? '' : 'the ') + phrase;
      for (const live of [option + ' and White can play Qd2', 'White can play Qd2 and ' + option]) {
        for (const text of orders('Last game you played Ba6', live)) {
          const v = verifyText(text, ctx);
          const rank = phrase.replace(/^not the /, '');
          assert.deepEqual(v.bad, ok === false ? [rank] : [], text);
          assert.equal(v.checked.length, ok === null ? 3 : 4, text);
          assert.equal(v.checked.find(c => c.token === rank)?.ply, ok === null ? undefined : 17);
          assert.equal(v.unchecked.length > 0, ok === null);
          for (const c of v.checked) assert.equal(text.slice(...c.span), c.token);
        }
      }
    }
  }
});

test('fronted and trailing facts belong to the independent proposal beside an opinion', () => {
  for (const seat of ['w', 'b']) {
    const g = game(b, 5, seat), ctx = context(g.rec, [game(a, 4).rec]);
    const option = '9.a3 is the best move on move 9 for White in my opinion';
    for (const [fact, ok] of [
      ['for White', true], ['for Black', false], ['on move 9', true],
      ['on move 20', false], ['at ply 17', true], ['at ply 19', false],
    ]) {
      const proposal = fact.startsWith('for') ? 'Qd2 is legal' : 'White can play Qd2';
      for (const other of [fact + ' ' + proposal, proposal + ' ' + fact]) {
        for (const live of [option + ' and ' + other, other + ' and ' + option]) {
          for (const text of orders('Last game you played Ba6', live)) {
            const v = verifyText(text, ctx);
            assert.deepEqual(v.bad, ok ? [] : ['Qd2'], text);
            assert.equal(v.checked.length, 5, text);
            const c = v.checked.find(c => c.token === 'Qd2');
            assert.equal(c.ok, ok);
            assert.equal(c.origin || c.checkedFrom, g.fen);
            assert.equal(text.slice(...c.annotation.span), c.annotation.token);
            assert.ok(c.annotation.token.includes(fact));
            assert.equal(v.checked.find(c => c.token === '9.a3').origin, g.fen);
            const past = v.checked.find(c => c.token === 'Ba6').record;
            assert.deepEqual([past.game, past.ply], [4, 19]);
          }
        }
      }
    }
  }
});

test('the complete player and date prefix belongs only to the following proposal', () => {
  for (const seat of ['w', 'b']) {
    const g = game(b, 5, seat), ctx = context(g.rec, [game(a, 4).rec]);
    const [white, black] = seat === 'w' ? ['you', 'me'] : ['me', 'you'];
    for (const [other, legal] of [
      ['for ' + black + ' personally, Qd2 is legal', false],
      ['for ' + white + ' personally Qd2 is legal', true],
      ['Qd2 is legal for ' + white + ' personally', true],
      ['for White on move 20 Qd2 is legal', false],
      ['at ply 17, for White, on move 9, Qd2 is legal', true],
      ['on move 9 for Black Qd2 is a legal move', false],
      ['for White at ply 19 Qd2 is legal', false],
      ['Qd2 is legal, at ply 19', false],
      ['for White on move 9 Qd2 is not legal', false],
      ['on move 9 Black can play Qd2', false],
    ]) {
      const label = 'engine’s top choice for White at ply 17';
      const rank = '9.a3 is the ' + label;
      ctx.engine.positions = [{ fen: g.fen, top: ['a3'] }];
      for (const live of [rank + ' and ' + other, other + ' and ' + rank]) {
        for (const text of orders('Last game you played Ba6', live)) {
          const v = verifyText(text, ctx);
          assert.deepEqual(v.bad, legal ? [] : ['Qd2'], text);
          assert.equal(v.checked.length, 4, text);
          const q = v.checked.find(c => c.token === 'Qd2');
          assert.equal(q.ok, legal);
          assert.equal(q.origin || q.checkedFrom || q.deniedFrom, g.fen);
          assert.equal(text.slice(...q.annotation.span), q.annotation.token);
          assert.ok(other.includes(q.annotation.token));
          const first = v.checked.find(c => c.token === label);
          assert.deepEqual(first.span, [text.indexOf(label), text.indexOf(label) + label.length]);
          assert.equal(first.ply, 17);
          assert.ok(first.ok);
          assert.equal(v.checked.find(c => c.token === '9.a3').origin, g.fen);
          assert.equal(v.checked.find(c => c.token === 'Ba6').record.ply, 19);
        }
      }
    }
  }
});

test('stacked proposal facts cannot mask an absent or contrary grade', () => {
  const g = game(b, 5, 'b'), ctx = context(g.rec, [game(a, 4).rec]);
  const label = 'engine’s top choice for me personally at ply 17';
  for (const top of ['a3', 'Qd2', null]) for (const denied of [false, true]) {
    ctx.engine.positions = top ? [{ fen: g.fen, top: [top] }] : [];
    const rank = '9.a3 is ' + (denied ? 'not ' : '') + 'the ' + label;
    const other = 'for White, on move 20, at ply 17, Qd2 is legal';
    for (const live of [rank + ' and ' + other, other + ' and ' + rank]) {
      const text = 'Last game you played Ba6, but ' + live + '.';
      const v = verifyText(text, ctx);
      const ok = !!top && (top === 'a3') !== denied;
      assert.equal(v.checked.find(c => c.token === label).ok, ok, text);
      assert.deepEqual(v.bad.sort(), (ok ? ['Qd2'] : ['Qd2', label]).sort());
      assert.equal(v.checked.find(c => c.token === 'Qd2').annotation.token, other);
    }
  }
});

test('a contrasted recorded rank takes its own leading or trailing game date', () => {
  const prior = game('e4 c5 Nf3 d6', 5, 'b').rec;
  const now = game('e4 e5 Nf3 Nc6', 6, 'b').rec;
  const rank = '2...Nc6 was the best move';
  const first = 'last game you played 1...c5';
  for (const old of [prior, compact(prior)]) {
    const ctx = context(now, [old], 'review');
    ctx.engine = { positions: [{ fen: now.moves[3].fenBefore, top: ['Nc6'] }] };
    for (const date of ['last game', 'this game']) {
      for (const clause of [date + ' ' + rank, rank + ' ' + date, rank + ' for Black ' + date, rank + ' at ply 4 ' + date]) {
        for (const text of [first + ', but ' + clause, clause + ', but ' + first]) {
          const v = verifyText(text, ctx);
          const current = date === 'this game';
          assert.equal(v.ok, current, text + JSON.stringify(v.checked));
          assert.equal(v.checked.find(c => c.token === '1...c5').record.ply, 2);
          assert.equal(v.checked.filter(c => c.ok).length, current ? 3 : 1, text);
          assert.equal(v.checked.find(c => c.token.includes('best move')).ok, current);
        }
      }
    }
  }
  for (const bestSan of [null, 'e5', 'c5']) {
    const dated = structuredClone(prior);
    Object.assign(dated.humanMoves[0], { bestSan, cpLoss: 100 });
    const ctx = context(now, [dated], 'review');
    const v = verifyText('1...c5 was the best move last game.', ctx);
    assert.equal(v.ok, bestSan === 'c5', JSON.stringify(v.checked));
    assert.equal(v.checked.find(c => c.record).record.game, 5);
  }
});

test('historical location, castling and exposure remain three distinct facts', () => {
  const prior = game('d4 e6 Nc3 d5 e4 Nf6 e5 Be7 exf6 O-O fxe7 c5', 5, 'b').rec;
  Object.assign(prior.humanMoves[4], { cpLoss: 368, classification: 'mistake', bestSan: 'Bxf6', reply: prior.moves[10] });
  const now = game('e4 e5 Nf3 Nc6 Bb5 a6 O-O', 6).rec;
  const text = 'Last game you castled with 5...O-O and left a bishop on e7 hanging; same move, same bishop tax.';
  for (const old of [prior, compact(prior)]) {
    const ctx = context(now, [old]);
    const v = verifyText(text, ctx);
    assert.equal(v.ok, true, JSON.stringify(v.checked));
    assert.deepEqual(v.checked.map(c => [claimKind(c), c.span, c.kind]), [
      ['callback', [27, 34], 'which game'],
      ['callback', [44, 58], 'earlier location'],
      ['callback', [44, 66], 'earlier position'],
    ]);
    assert.equal(v.checked[0].record.ply, 10);
    assert.equal(v.checked[0].record.game, 5);
    for (const check of v.checked) assert.equal(text.slice(...check.span), check.token);
    const repeated = 'Last game a bishop on e7, last game a bishop on e7.';
    const positions = verifyText(repeated, ctx).checked.filter(c => c.token === 'a bishop on e7');
    assert.deepEqual(positions.map(c => c.span), [[10, 24], [36, 50]]);
    const wrong = verifyText(text.replace('e7', 'a1'), ctx);
    assert.ok(wrong.checked.some(c => c.ok && c.record?.ply === 10));
    assert.ok(wrong.checked.some(c => !c.ok && c.token.includes('hanging')));
  }
});

test('recorded ranks bind local dates, seats and turns independently of occurrence and polarity', () => {
  const old = game('e4 c5 Nf3 Nc6', 5, 'b').rec;
  Object.assign(old.humanMoves[1], { bestSan: 'Nc6' });
  const now = game('e4 e5 Nf3 d6', 6).rec;
  for (const prior of [old, compact(old)]) {
    const ctx = context(now, [prior], 'review');
    for (const [fact, matches] of [
      ['for Black', true], ['for White', false], ['for you', true], ['for me', false],
      ['at ply 4', true], ['at ply 6', false], ['on move 2', true], ['on move 20', false],
    ]) {
      for (const text of [
        `Last game 2...Nc6 was the best move ${fact}.`,
        `2...Nc6 was the best move ${fact} last game.`,
        `2...Nc6 was the best move last game ${fact}.`,
        `2...Nc6 ${fact} last game was the best move.`,
        `2...Nc6 was ${fact} last game the best move.`,
        `${fact} last game, 2...Nc6 was the best move.`,
      ]) {
        const v = verifyText(text, ctx);
        const rank = v.checked.find(c => c.token.includes('best move'));
        assert.equal(v.ok, matches, text + JSON.stringify(v.checked));
        assert.equal(v.checked.length, 2, text);
        assert.equal(v.checked.find(c => c.record?.game === 5)?.record.ply, 4);
        assert.equal(rank.ok, matches);
        assert.ok([rank, rank.annotation].some(c => c && text.slice(...c.span).includes(fact)), text);
      }
    }
  }
});

test('recorded ranks keep a following nomination and its game separate', () => {
  const old = game('e4 c5 Nf3 Nc6', 5, 'b').rec;
  Object.assign(old.humanMoves[1], { bestSan: 'Nc6' });
  const now = game('e4 e5 Nf3 d6', 6).rec;
  const ctx = context(now, [old], 'review');
  ctx.engine = { positions: [{ fen: now.moves[2].fenBefore, top: ['Nf3'] }] };
  const earlier = 'last game 2...Nc6 was the best move for Black';
  for (const date of ['last game', 'this game']) {
    for (const fact of ['for White', 'at ply 3', 'for Black']) {
      const live = `2.Nf3 was the best move ${fact} ${date}`;
      const prefix = `${fact} ${date} 2.Nf3 was the best move`;
      for (const text of [earlier + ', but ' + live, live + ', but ' + earlier, earlier + ' and ' + prefix]) {
        const v = verifyText(text + '.', ctx);
        assert.equal(v.ok, date === 'this game' && fact !== 'for Black',
          text + JSON.stringify(v.checked));
        assert.equal(v.checked.filter(c => c.via === 'recorded grade in game 5, ply 4').length, 1, text + JSON.stringify(v.checked));
      }
    }
  }
});

test('recorded rank denials need agreeing grades and a matching turn in either order', () => {
  const now = game('e4 e5', 6).rec;
  for (const grades of [['c5', 'c5'], ['e5', 'e5'], ['e5', 'c5'], ['c5', 'e5'], ['c5', null], [null]]) {
    const old = game('e4 c5', 5, 'b').rec;
    old.humanMoves = grades.map(bestSan => ({ ...old.humanMoves[0], bestSan, cpLoss: 80 }));
    const ctx = context(now, [old], 'review');
    for (const neg of ['', ' not']) {
      for (const actor of ['Black', 'White']) {
        const text = `1...c5 was${neg} the best move for ${actor} at ply 2 last game.`;
        const v = verifyText(text, ctx);
        assert.equal(v.ok, actor === 'Black' && grades.every(g => g === (neg ? 'e5' : 'c5')), JSON.stringify(v.checked));
        assert.equal(v.checked.find(c => c.record)?.record.ply, 2);
      }
    }
  }
});

test('an independent last-game count cannot date the preceding current rank', () => {
  const old = game('e4 c5 Nf3 d6', 5, 'b').rec;
  const now = game('e4 e5 Nf3 Nc6', 6, 'b').rec;
  const ctx = context(now, [old], 'review');
  ctx.engine = { positions: [{ fen: now.moves[3].fenBefore, top: ['Nc6'] }] };
  for (const join of [' and ', ', and ', ', but ', ', ']) {
    const v = verifyText('2...Nc6 was the best move' + join + 'last game White won two free pawns.', ctx);
    assert.equal(v.checked.find(c => c.token === '2...Nc6')?.via, 'history');
    assert.deepEqual(v.checked.filter(c => c.token.includes('best move')).map(c => c.ok), [true]);
    assert.equal(v.checked.find(c => c.token === 'two free pawns')?.ok, false);
  }
});

test('a fronted player and turn belong to the next recorded move, not its neighboring rank', () => {
  const old = game('e4 c5 Nf3 Nc6 d4 g6 d5 Bg7 dxc6 d6 Be2 Nf6 c7 O-O cxd8=Q Rxd8 Nc3 Re8', 5, 'b').rec;
  old.humanMoves[7].bestSan = 'Rxd8';
  const now = game('e4 e5 Nf3 d6', 6).rec;
  const rank = '8...Rxd8 was the best move';
  for (const rec of [old, compact(old)]) {
    const ctx = context(now, [rec], 'review');
    for (const [played, ok] of [
      ['at ply 4 you played 2...Nc6', true], ['at ply 4, you played 2...Nc6', true],
      ['you played 2...Nc6 at ply 4', true], ['at ply 4 you played 2...Nf6', false],
      ['on move 9 you played 9...Re8', true], ['on move 8 you played 9...Re8', false],
      ['for Black at ply 4 you played 2...Nc6', true], ['for White at ply 4 you played 2...Nc6', false],
      ['for White this game you played 2.Nf3', true], ['for Black this game you played 2.Nf3', false],
      ['at ply 4 this game you played 2.Nf3', false],
    ]) {
      const mixed = played.includes('this game');
      for (const text of [
        'Last game ' + rank + ' and ' + played + '.',
        (mixed ? '' : 'Last game ') + played + ' and ' + (mixed ? 'last game ' : '') + rank + '.',
      ]) {
        const v = verifyText(text, ctx);
        const message = text + JSON.stringify(v.checked);
        assert.equal(v.ok, ok, message);
        assert.equal(v.checked.length, 3, message);
        const start = text.indexOf('was');
        const proof = v.checked.find(c => c.token === 'was the best move');
        assert.deepEqual(proof?.span, [start, start + 17], message);
        assert.equal(proof.via, 'recorded grade in game 5, ply 16');
        assert.equal(v.checked.find(c => c.record?.ply === 16)?.record.game, 5);
        assert.equal(v.checked.filter(c => !c.ok).length, ok ? 0 : 1);
      }
    }
    for (const ply of [4, 16]) {
      const text = 'Last game ' + rank + ' for Black and at ply ' + ply + '.';
      const v = verifyText(text, ctx);
      assert.equal(v.ok, ply === 16);
      assert.deepEqual(v.checked.find(c => c.token.startsWith('was')).span, [19, text.length - 1]);
    }
  }
});

test('compact rank evidence respects first choice, ties and absent grades for both polarities', () => {
  const now = game('e4 e5', 6).rec;
  for (const [grade, ranked] of [
    [{ bestSan: 'e5', cpLoss: 23 }, false],
    [{ bestSan: 'e5', cpLoss: 4, refined: true, bestCpHuman: 4, playedCpHuman: 0 }, true],
    [{ bestSan: 'e5', cpLoss: 4, refined: false, bestCpHuman: 4, playedCpHuman: 0 }, false],
    [{ bestSan: 'e5', cpLoss: 0, refined: true, bestCpHuman: 0, playedCpHuman: -9500 }, false],
    [{ bestSan: 'e5', cpLoss: 0, bestCpHuman: -9200, playedCpHuman: -9500 }, true],
    [{ bestSan: 'e5', isBest: true }, true],
    [{ bestSan: null }, null],
  ]) {
    const old = game('e4 c5 Nf3 Nc6', 5, 'b').rec;
    Object.assign(old.humanMoves[0], grade);
    old.humanMoves[1].bestSan = 'Nc6';
    for (const rec of [old, compact(old)]) {
      const ctx = context(now, [rec], 'review');
      for (const denied of [true, false]) {
        const v = verifyText('Last game 1...c5 was ' + (denied ? 'not ' : '') + 'the best move for Black.', ctx);
        assert.equal(v.ok, ranked != null && ranked !== denied, JSON.stringify({ grade, v }));
        assert.equal(v.checked.length, 2);
      }
      for (const name of ['top move', 'first choice']) {
        for (const denied of [true, false]) {
          const v = verifyText('Last game 1...c5 was ' + (denied ? 'not ' : '') + 'the ' + name + ' for Black.', ctx);
          assert.equal(v.ok, !!grade.bestSan && denied, JSON.stringify({ grade, v }));
        }
      }
      const nc6 = verifyText('Last game 2...Nc6 was the best move for Black.', ctx);
      assert.ok(nc6.ok && nc6.checked.length === 2);
    }
  }
});

test('a lost tie grade cannot prove either best polarity, but the recorded leader still settles first choice', async () => {
  const now = game('e4 e5 Nf3 d6', 6).rec;
  const prior = game('e4 c5 Nf3 Nc6', 5, 'b').rec;
  const before = deps.llmStream;
  try {
    for (const [evidence, best] of [
      [{ cpLoss: 5 }, null], // The old compact format dropped all four tie inputs.
      [{ cpLoss: 5, refined: true, bestCpHuman: -83, playedCpHuman: -88 }, true],
      [{ cpLoss: 11 }, false],
    ]) {
      const old = compact(prior);
      Object.assign(old.humanMoves[0], { bestSan: 'e5', ...evidence });
      const ctx = context(now, [compact(old)], 'review');
      for (const word of ['best move', 'first choice']) for (const denied of [false, true]) {
        const rank = word === 'best move' ? best : false;
        const text = 'Last game 1...c5 was ' + (denied ? 'not ' : '') + 'the ' + word + ' for Black.';
        const expected = rank !== null && rank !== denied ? text : '';
        const v = verifyText(text, ctx);
        assert.equal(v.checked.length, 2);
        const move = v.checked.find(c => c.record);
        assert.deepEqual(move.span, [10, 16]);
        assert.deepEqual(move.annotation.span, [0, 9]);
        assert.equal(move.record.ply, 2);
        assert.ok(move.ok);
        assert.equal(v.ok, !!expected, text);
        const review = { summary: text, headline: text, strengths: [{ text, refs: [{ ply: 3 }] }],
          keyMoments: [{ ply: 3, comment: text }] };
        checkReview(review, ctx);
        const parts = [];
        deps.llmStream = async (_, __, { onText }) => {
          onText(text.slice(0, 20)); onText(text.slice(20));
          return { text, meta: {} };
        };
        const { entry } = await new Game({ ...now, transcript: [] }).speak({ kind: 'review', ply: 4, fallback: null,
          verifyCtx: ctx, emit: e => { if (e.type === 'speech_part') parts.push(e.text); } });
        assert.deepEqual([parts.join(' '), entry.text, review.headline, review.summary, review.strengths[0].text,
          review.keyMoments[0].comment], Array(6).fill(expected));
      }
    }
  } finally { deps.llmStream = before; }
});

test('historical grade gaps, losses and conflicting ties stay distinct from the leader', () => {
  const now = game('e4 e5', 6).rec;
  const old = game('e4 c5 Nf3 Nc6', 5, 'b').rec;
  const row = { ...old.humanMoves[0], bestSan: 'e5', cpLoss: 10 };
  const tied = { ...row, refined: true, bestCpHuman: 5, playedCpHuman: -5 };
  for (const [rows, best] of [
    [[row], null], [[tied], true], [[tied, tied], true],
    [[row, tied], null], [[tied, row], null],
    [[{ ...tied, playedCpHuman: undefined }], null],
    [[{ ...tied, bestCpHuman: null }], null],
    [[{ ...tied, refined: undefined }], null],
    [[{ ...tied, cpLoss: '11' }], null], [[{ ...tied, cpLoss: -1 }], null],
    [[{ ...tied, cpLoss: undefined }], null],
    [[{ ...tied, cpLoss: 0, bestCpHuman: -1904, playedCpHuman: -2438 }], true],
    [[{ ...row, cpLoss: 0, bestCpHuman: -1904, playedCpHuman: -9500 }], false],
    [[{ ...row, cpLoss: 0, bestCpHuman: -9000, playedCpHuman: -9500 }], true],
    [[{ ...row, cpLoss: 0 }], null],
  ]) {
    const rec = { ...old, humanMoves: [...rows, old.humanMoves[1]] };
    for (const record of [rec, compact(compact(rec))]) {
      const ctx = context(now, [record], 'review');
      for (const deny of [false, true]) {
        const v = verifyText('Last game 1...c5 was ' + (deny ? 'not ' : '') + 'the best move.', ctx);
        assert.equal(v.ok, best !== null && deny !== best, JSON.stringify(rows));
      }
      assert.ok(verifyText('Last game 1...c5 was not the first choice.', ctx).ok);
    }
  }
});
