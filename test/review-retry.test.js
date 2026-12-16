// #79 (Arbiter, b82f61c): the post-game review failed the schema ("$.improvements[0].plies missing") with no retry, so
// game g08 had no review. A reply that does not fit the schema is retried once; if that fails too, the review is a short
// engine-only one built from the grades of the player's moves, not an error.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-review-'));
const { Game, deps, engineReview } = await import('../server/game.js');
const real = { ...deps };
after(() => { Object.assign(deps, real); fs.rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true }); });

const SCHEMA_ERR = 'Model JSON does not match the schema: $.improvements[0].plies missing; $.improvements[1].plies missing';
const GOOD = { headline: 'Close game.', summary: 'You held on.', key_moments: [], strengths: [], improvements: [{ focus: 'Develop', why: 'Slow start.', habit_or_drill: 'Knights first.', plies: [] }], spoken: '' };
// a finished game with two graded moves of the player
function finished() {
  const g = Game.create({ humanColor: 'w', trash: 2 });
  const r = g.rec;
  r.status = 'over'; r.result = '0-1'; r.termination = 'resignation';
  r.moves = [
    { ply: 1, san: 'e4', label: '1.e4', color: 'w', by: 'human', fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
    { ply: 2, san: 'e5', label: '1...e5', color: 'b', by: 'ai' },
    { ply: 3, san: 'Qh5', label: '2.Qh5', color: 'w', by: 'human', fenBefore: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2' },
  ];
  r.humanMoves = [
    { ply: 1, label: '1.e4', san: 'e4', cpLoss: 0, isBest: true, classification: 'best', bestSan: 'e4', bestLine: '1.e4', tags: [] },
    { ply: 3, label: '2.Qh5', san: 'Qh5', cpLoss: 120, isBest: false, classification: 'mistake', bestSan: 'Nf3', bestLine: '2.Nf3 Nc6', tags: [] },
  ];
  return g;
}
async function reviewWith(replies) {
  const calls = [];
  deps.llmJson = async (role, req) => {
    calls.push(req.prompt);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return { data: next, meta: {} };
  };
  const g = finished();
  const events = [];
  await g.review((ev) => events.push(ev));
  g.shutdown?.();
  return { review: g.rec.review, calls, events };
}

test('a review that fails the schema is retried once, naming the errors', async () => {
  const { review, calls } = await reviewWith([new Error(SCHEMA_ERR), GOOD]);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /improvements\[0\]\.plies missing/);
  assert.equal(review.error, undefined);
  assert.equal(review.headline, 'Close game.');
  assert.ok(!review.engineOnly);
});

test('two schema failures give a short engine-only review, not none', async () => {
  const { review, calls, events } = await reviewWith([new Error(SCHEMA_ERR), new Error(SCHEMA_ERR)]);
  assert.equal(calls.length, 2);
  assert.equal(review.error, undefined, 'the review view shows an error only when there is no review');
  assert.equal(review.engineOnly, true);
  assert.match(review.headline, /0-1/);
  assert.match(review.summary, /2 of your moves graded: 1 the engine's top choice, 0 inaccuracies, 1 mistakes, 0 blunders/);
  assert.deepEqual(review.keyMoments.map((k) => k.label), ['2.Qh5']);
  assert.match(review.improvements[0].why, /120 cp lost; the engine preferred Nf3 \(2\.Nf3 Nc6\)/);
  assert.equal(review.improvements[0].refs[0].label, '2.Qh5');
  assert.match(review.llmError, /plies missing/);
  assert.ok(events.some((e) => e.type === 'review' && e.review === review));
});

test('an error that is not about the schema is not retried, and still gets the engine-only review', async () => {
  const { review, calls } = await reviewWith([new Error('network down')]);
  assert.equal(calls.length, 1);
  assert.equal(review.engineOnly, true);
  assert.equal(review.llmError, 'network down');
});

test('the engine-only review of a game with no moves of the player', () => {
  const rv = engineReview({ result: '1-0', termination: 'resignation', moves: [], humanMoves: [] }, 'x');
  assert.equal(rv.summary, 'No moves of yours to grade.');
  assert.deepEqual(rv.keyMoments, []);
});
