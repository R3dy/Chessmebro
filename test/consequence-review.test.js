import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';

const dir = mkdtempSync(join(tmpdir(), 'review-plies-'));
process.env.OUTPLAYED_DATA_DIR = dir;
process.env.OUTPLAYED_STATELESS = '1';
after(() => rmSync(dir, { recursive: true, force: true }));
const { Game, deps } = await import('../server/game.js');
const { runWithContext } = await import('../server/runtime.js');
const { lineContext, reverifyRecord } = await import('../server/saved-lines.js');
const { verifyText } = await import('../server/verify.js');
const { consequenceChecks } = await import('../server/verify-consequences.js');
const { assignChecks, locate } = await import('../public/js/receipt-checks.js');

function record(score, startFen = new Chess().fen(), aiColor = 'b', num = 1) {
  const board = new Chess(startFen);
  const moves = score.split(' ').map((san, i) => {
    const number = board.moveNumber(), m = board.move(san);
    return { ply: i + 1, san: m.san, color: m.color, uci: m.lan, fenBefore: m.before, fenAfter: m.after,
      label: number + (m.color === 'w' ? '.' : '...') + m.san };
  });
  return { id: 'game' + num, num, createdAt: new Date(num * 1000).toISOString(), status: 'over',
    result: '0-1', termination: 'resignation', startFen, moves, aiColor, humanColor: aiColor === 'b' ? 'w' : 'b',
    humanMoves: [], decisions: [], evals: [], gameTags: [], transcript: [], trash: 2 };
}

function surfaces(rec, text, expected) {
  const r = structuredClone(rec), ply = r.moves.length;
  const kind = r.moves.at(-1).color === r.aiColor ? 'move' : 'reaction';
  const e = { speaker: 'ai', kind, ply, text, verification: {} };
  const live = verifyText(text, lineContext(r, e));
  assert.equal(live.ok, expected, JSON.stringify({ text, checks: live.checked }));
  r.transcript = [e];
  r.review = { summary: text, spoken: text, keyMoments: [{ ply, comment: text }], strengths: [{ refs: [{ ply }], text }] };
  reverifyRecord(r);
  const review = r.review;
  for (const field of [e.text, review.spoken, review.summary, review.keyMoments[0].comment, review.strengths[0].text]) {
    assert.equal(field, expected ? text : '', text);
  }
  const { shown, withheld } = assignChecks(expected ? [text] : [], e.verification);
  const checks = (expected ? shown : withheld)[0];
  assert.ok(checks.some(c => c.ok === expected && locate(text, c)), text);
}

test('proposed answers use the speaker’s actual turn, even beside a real threat', () => {
  for (const [game, bad, good] of [[record('e4'), 'Bc4', 'Nc6'], [record('e5', new Chess().move('e4').after, 'w'), 'Bc5', 'Nc3']]) {
    surfaces(game, 'My answer is ' + bad + '.', false);
    surfaces(game, 'My answer is ' + good + '.', true);
    const ctx = lineContext(game, { kind: 'reaction', ply: game.moves.length });
    const v = verifyText('You threatened ' + bad + ' and my answer is ' + bad + '.', ctx);
    assert.equal(v.ok, false);
    assert.ok(v.checked.some(c => c.token === bad && !c.ok));
  }
});

test('a checking sacrifice differs from a move which no longer checks', () => {
  const fen = 'r6k/8/8/8/4N3/8/7K/8 w - - 0 1';
  for (const san of ['Nd2', 'Nc3']) {
    const r = record(san, fen);
    surfaces(r, 'That stopped my Ra2+ from giving check.', san === 'Nd2');
    surfaces(r, 'That neutralized my Ra2+ threat.', true);
    surfaces(r, 'Ra2+ is no longer legal.', false);
    const later = record(san + ' Kg8', fen);
    later.review = { summary: 'Your ' + san + ' stopped my Ra2+ from giving check.', spoken: san + ' stopped my Ra2+ check.' };
    reverifyRecord(later);
    assert.equal(!!later.review.summary, san === 'Nd2');
    assert.equal(!!later.review.spoken, san === 'Nd2');
  }
});

test('permission to exchange requires a legal capture and recapture for either color', () => {
  for (const pinned of [true, false]) {
    const black = record('Be5', (pinned ? '2r4k' : '1r5k') + '/8/5p2/8/5b2/2B5/8/2K5 b - - 0 1');
    const white = record('Be4', '2k5/8/2b5/5B2/8/5P2/8/' + (pinned ? '2R4K' : '1R5K') + ' w - - 0 1', 'w');
    for (const r of [black, white]) surfaces(r, 'You can trade it.', !pinned);
  }
});

test('unique SAN and explicit links resolve without falling back to the final position', () => {
  for (const forced of [true, false]) {
    const fen = '8/8/8/8/8/' + (forced ? '2k5' : '3k4') + '/8/K6r w - - 0 1';
    surfaces(record('Ka2', fen), 'Ka2 was forced.', forced);
    const r = record('Ka2 Rh2', fen);
    r.review = { summary: 'Ka2 was forced.', headline: '1.Ka2. It was forced.', spoken: 'Ka2 was forced.' };
    reverifyRecord(r);
    assert.equal(r.review.summary, forced ? 'Ka2 was forced.' : '');
    assert.equal(r.review.spoken, r.review.summary);
    assert.equal(r.review.headline, forced ? '1.Ka2. It was forced.' : '1.Ka2.');
  }
  const r = record('Nf3 Nf6 Ng1 Ng8 Nf3');
  const ctx = lineContext(r, { kind: 'review', ply: 5 });
  const text = 'Nf3 was forced.';
  assert.deepEqual(consequenceChecks(text, { ...ctx, written: true }), []);
  assert.ok(verifyText(text, ctx).unchecked.some(c => c.text === 'forced'));
  r.review = { summary: text, keyMoments: [{ ply: 1, comment: text }], spoken: text };
  reverifyRecord(r);
  assert.equal(r.review.summary, text);
  assert.equal(r.review.keyMoments[0].comment, '');
  assert.equal(r.review.spoken, text);
});

test('mixed review preserves the original order, evidence and indices of spoken removals', async t => {
  const prior = record('d4 h6 Bg5 a6 Bf4');
  const current = record('e4 e5 Nf3 Nc6', undefined, 'b', 2);
  const games = new Map([[prior.id, prior]]);
  const no = ['Last game you played 1.e4.', '1.e4 was forced.', 'Last game you played 1.Nf3.'];
  const text = no.join(' ') + ' Nice fight.';
  await runWithContext({ games, saved: new Set() }, async () => {
    const g = new Game(current);
    const data = { headline: text, summary: text, spoken: text, key_moments: [{ ply: 1, comment: text }],
      strengths: [{ plies: [1], text }], improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [1] }] };
    t.mock.method(deps, 'llmJson', async () => ({ data, meta: {} }));
    const events = [];
    await g.review(e => events.push(structuredClone(e)));
    const saved = games.get(current.id);
    const check = verification => {
      assert.deepEqual(verification.removed.map(r => r.sentence), no);
      const { withheld } = assignChecks(['Nice fight.'], verification);
      withheld.forEach((cs, i) => assert.ok(cs.some(c => c.removedIndex === i && !c.ok && locate(no[i], c))));
      assert.ok(withheld[1].some(c => c.ok && c.token === '1.e4'));
      assert.ok(withheld[1].some(c => !c.ok && c.why.includes('20 legal replies')));
    };
    const emitted = events.find(e => e.type === 'review').review;
    assert.equal(emitted.spoken, 'Nice fight.');
    assert.deepEqual(saved.review, emitted);
    assert.equal(emitted.strengths[0].refs[0].ply, 1);
    assert.ok(!emitted.summary.includes('forced'));
    check(events.find(e => e.type === 'speech_end').verification);
    check(saved.transcript.at(-1).verification);
    saved.verifiedWith = 'old';
    saved.review.spoken = text;
    reverifyRecord(saved, { others: [prior] });
    assert.equal(saved.review.spoken, 'Nice fight.');
    check(saved.transcript.at(-1).verification);
  });
});
