import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.OUTPLAYED_DATA_DIR = mkdtempSync(join(tmpdir(), 'review-history-'));
process.env.OUTPLAYED_STATELESS = '1';
after(() => rmSync(process.env.OUTPLAYED_DATA_DIR, { recursive: true, force: true }));
const { Chess } = await import('chess.js');
const { Game, deps } = await import('../server/game.js');
const { runWithContext } = await import('../server/runtime.js');
const { lineContext, reverifyRecord, reverifyLine } = await import('../server/saved-lines.js');
const { compact } = await import('../public/js/store.js');
const { verifyText } = await import('../server/verify.js');
const { assignChecks, locate } = await import('../public/js/receipt-checks.js');

function game(num, humanColor, moves, exposed, startFen) {
  const c = new Chess(startFen);
  const g = { id: 'game' + num, num, createdAt: new Date(num * 1000).toISOString(), startFen: c.fen(),
    humanColor, aiColor: humanColor === 'b' ? 'w' : 'b', status: 'over', termination: 'resignation', result: '0-1',
    moves: [], humanMoves: [], decisions: [], transcript: [], evals: [], gameTags: [], trash: 2 };
  for (const san of moves.split(' ')) {
    const m = c.move(san), ply = g.moves.length + 1;
    const label = Math.ceil(ply / 2) + (m.color === 'w' ? '.' : '...') + san;
    const move = { ply, label, san, color: m.color, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
    g.moves.push(move);
    if (m.color !== humanColor) continue;
    const tags = exposed === san ? [{ tag: 'hung_piece', detail: label + ' left the bishop on ' + m.to + ' en prise' }] : [];
    g.humanMoves.push({ ...move, tags, cpLoss: tags.length ? 350 : 0 });
  }
  return g;
}

function expect(rec, others, yes, no) {
  const ctx = lineContext(rec, { kind: 'reaction', ply: rec.humanMoves.at(-1).ply }, { others });
  for (const text of [...yes, ...no]) {
    const v = verifyText(text, ctx);
    const show = yes.includes(text);
    assert.equal(v.ok, show, text + JSON.stringify(v.checked));
    const saved = reverifyLine({ text }, ctx);
    assert.equal(saved.text, show ? text : '', text);
    const checks = assignChecks(show ? [text] : [], saved.verification)[show ? 'shown' : 'withheld'][0];
    assert.ok(checks.some((x) => x.ok === show && ['earlier position', 'count'].includes(x.kind)
      && JSON.stringify(locate(text, x)) === JSON.stringify(x.span)), text);
  }
}

for (const format of ['full', 'compact']) for (const side of ['w', 'b']) {
  const records = (...gs) => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const current = game(5, side === 'w' ? 'b' : 'w', 'e4 d5 Nc3 h5 d4 Nf6 e5 Ng4 a3 Nf6 exf6 a5');
  const white = side === 'w';
  const start = white ? 'd4 h6 Bg5' : 'h3 d5 a3 Bg4';
  const escape = game(4, side, start + (white ? ' a6 Bf4' : ' b3 Bf5'), white ? 'Bg5' : 'Bg4');
  const taken = game(4, side, start + (white ? ' hxg5' : ' hxg4'), white ? 'Bg5' : 'Bg4');
  const sq = white ? 'g5' : 'g4';
  const lucky = 'Last game your bishop wandered to ' + sq + " and got lucky; d6 won't be so forgiving.";
  const loss = 'Last game you lost your bishop on ' + sq + '.';
  const hung = 'Last game your bishop on ' + sq + ' was en prise.';
  const decisive = 'Leaving pieces en prise keeps deciding our games, from the bishop on ' + sq + ' last game to today.';
  const name = format + ' human ' + side;

  test(name + ' counts a move by the historical player in each completed game', () => {
    const prior = [1, 2, 3, 4].map((n) => game(n, side, white ? (n === 3 ? 'd4 e5 e3 c5 h4' : 'e4 c5 h4') : 'a3 h5 b3 h4'));
    const claim = 'You played h4 in all four previous games.';
    const shuffle = "That's the h4 shuffle from all four games, just flipped to the a-file.";
    expect(current, records(...prior), [claim, shuffle], [claim.replace('four', 'five'), claim.replace('You', 'I'), shuffle.replace('h4', 'c4')]);
    prior[1].humanColor = current.humanColor;
    expect(current, records(...prior), [], [claim]);
    prior[1].humanColor = side;
    prior[1].status = 'active';
    expect(current, records(...prior), [], [claim]);
  });

  test(name + ' exposure, loss and escape are different claims', () => {
    const capture = 'Last game I took your bishop on ' + sq + '.';
    expect(current, records(escape), [hung, lucky], [loss, capture, lucky.replace('your', 'my'), lucky.replace(sq, 'a5')]);
    expect(current, records(taken), [hung, loss, capture], [lucky, decisive]);
    const gap = compact(escape);
    delete gap.humanMoves[1].reply;
    expect(current, [gap], [], [loss, lucky]);
  });

  test(name + ' requires an observed escape and binds modified loss claims to the speaker', () => {
    for (const human of [true, false]) {
      const sideThen = human ? side : current.humanColor;
      const who = human ? 'you' : 'I', other = human ? 'I' : 'you', owner = human ? 'your' : 'my';
      const prior = (g) => records(game(4, sideThen, g.moves.map((m) => m.san).join(' ')));
      const lost = ['a', 'one', owner].map((word) => `Last game ${who} also lost ${word} bishop on ${sq}.`);
      const escaped = [`Last game ${who} never lost ${owner} bishop on ${sq}.`,
        `Last game ${who} didn't lose a bishop on ${sq}.`, `Last game ${owner} bishop on ${sq} was never taken.`];
      const wrong = lost.map((s) => s.replace(who + ' also', other + ' also'));
      expect(current, prior(taken), lost, [...escaped, ...wrong, lost[0].replace(who + ' also', 'they also')]);
      expect(current, prior(escape), escaped, [...lost, escaped[0].replace(who + ' never', other + ' never')]);
      expect(current, records(game(4, sideThen, start)), [], [...lost, ...escaped]);
      const [gap] = prior(escape);
      const missing = escape.moves.at(-2).ply;
      gap.moves = gap.moves.filter((m) => m.ply !== missing);
      gap.humanMoves = gap.humanMoves.filter((m) => m.ply !== missing);
      for (const m of gap.humanMoves) if (m.ply === missing - 1) delete m.reply;
      expect(current, [gap], [], escaped);
    }
  });

  test(name + ' checks each review field before saving, emitting, speaking and reloading', async (t) => {
    const others = records(escape);
    const games = new Map(others.map((g) => [g.id, g]));
    await runWithContext({ games, saved: new Set() }, async () => {
      const g = new Game(structuredClone(current));
      const text = 'Keep this. ' + loss + ' ' + lucky;
      const keep = 'Keep this. ' + lucky;
      const ply = 2;
      const data = { headline: text, summary: text, key_moments: [{ ply, comment: text }], strengths: [{ text, plies: [ply] }],
        improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [ply, 500] }], spoken: text };
      t.mock.method(deps, 'llmJson', async () => ({ data, meta: {} }));
      const events = [];
      await g.review((e) => events.push(structuredClone(e)));
      const r = games.get(current.id);
      const review = events.find((e) => e.type === 'review').review;
      assert.deepEqual(review, r.review);
      const i = review.improvements[0];
      for (const s of [review.headline, review.summary, review.keyMoments[0].comment, review.strengths[0].text,
        i.focus, i.why, i.habit, review.spoken]) assert.equal(s, keep);
      assert.equal(i.refs[0].label, current.moves[1].label);
      assert.deepEqual(review.droppedRefs, [500]);
      assert.equal(events.filter((e) => e.type === 'speech_part').map((e) => e.text).join(' '), keep);
      assert.equal(r.transcript.at(-1).verification.removed[0].sentence, loss);
      r.review.summary = r.review.spoken = text;
      r.verifiedWith = 'old';
      reverifyRecord(r, { others });
      assert.deepEqual(r.review, review);
      assert.equal(r.transcript.at(-1).text, keep);
    });
  });
}

test('a ply number ends the valid sentence and each cited loss needs its own evidence', () => {
  const previous = game(2, 'w', 'e4 c5 h4 e5 Nf3 Bd6 Ng5 Nf6 Nf3 Bc7 a4 Nxe4 Nc3 Nd6 Nd5 Nf5 Ng5 h6 Nxf7 Kxf7 Bc4 Ba5 Qf3 d6 Ba6 Nc6 Bc4', 'Ba6');
  const current = game(3, 'b', 'e4 d5 Nc3 h5');
  const first = 'Both pieces you lost this game went to squares my pawns already covered: the knight on f6 at ply 10 and the bishop on b4 at ply 24.';
  const bad = "Losing pieces that way has shown up in every game we've played, from 13.Ba6 last game to 9.Nc3 two games ago.";
  const last = 'Check the destination before moving.';
  const second = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
  for (const others of [[second, previous], [compact(second), compact(previous)]]) {
    const rec = structuredClone(current);
    rec.review = { summary: [first, bad, last].join(' '), headline: 'Last game you lost your bishop after 13.Ba6.' };
    reverifyRecord(rec, { others });
    assert.equal(rec.review.summary, first + ' ' + last);
    assert.equal(rec.review.headline, '');
    expect(rec, others, ['Last game your bishop on a6 was en prise.'], ['Last game you lost your bishop after 13.Ba6.']);
  }
});

test('the earlier a5 bishop escaped while a different piece was captured', async (t) => {
  const previous = game(1, 'w', 'Nf3 Nc6 h4 Nf6 Ng5 h6 Nf3 e5 d4 e4 e3 exf3 Bd2 d5 gxf3 Qe7 Qe2 Be6 Kd1 Qd8 h5 Be7 Ba5 Nxh5 Bxc7', 'Ba5');
  const current = game(2, 'b', 'c4 Nf6 Nf3 h5 Nc3 Ng4 e4 Nf6 e5 d5 d4 e6 Qa4+ Nfd7 Bg5 Be7 Bd2 dxc4 Rd1 a6 Qxc4 b5 Qd3 Bd6');
  const yes = "Last game your bishop wandered to a5 and got lucky; d6 won't be so forgiving.";
  const no = yes.replace('got lucky', 'got taken');
  for (const others of [[previous], [compact(previous)]]) {
    const escape = 'Last game your bishop hung on a5 and escaped.';
    expect(current, others, [yes, escape], [no, escape.replace('escaped', 'was taken'), 'Last game I took your bishop on a5.']);
    const g = new Game(current);
    const ctx = lineContext(current, { kind: 'reaction', ply: 24 }, { others });
    let text;
    const mock = t.mock.method(deps, 'llmStream', async (role, opts, { onText }) => {
      onText(text);
      return { text, meta: {} };
    });
    for (text of [yes, no]) {
      const parts = [];
      await g.speak({ kind: 'reaction', ply: 24, verifyCtx: ctx, emit(e) { if (e.type === 'speech_part') parts.push(e.text); } });
      assert.equal(parts.join(' '), text === yes ? yes : '');
    }
    mock.mock.restore();
  }
});

test('a recorded trade proves a loss but cannot establish a decisive result or a pawn capture across a gap', () => {
  const old = game(1, 'w', 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
  const rec = game(2, 'b', 'e4 e5');
  const claim = 'Last game you lost your bishop on c6.';
  for (const prior of [old, compact(old)]) {
    expect(rec, [prior], [claim, 'Last game after 4.Bxc6 your bishop was taken by a pawn.'], [claim.replace('bishop', 'rook'), claim.replace('on c6.', 'on c6 and it decided the game.')]);
  }
  const gap = compact(old);
  delete gap.humanMoves.at(-1).reply;
  expect(rec, [gap], [], [claim, 'Last game after 4.Bxc6 your bishop was taken by a pawn.']);
});

const priorA = game(4, 'w', 'e4 c5 h4 e5 Nf3 Bd6 Ng5 Nf6 Nf3 Bc7 a4 Nxe4 Nc3 Nd6 Nd5 Nf5 Ng5 h6 Nxf7 Kxf7 Bc4 Ba5 Qf3 d6 Ba6 Nc6 Bc4', 'Ba6');
const wholeA = game(4, 'w', priorA.moves.map((m) => m.san).join(' ') +
  ' Kf8 c3 Rb8 g4 e4 Qf4 Ne5 d3 Ng6 Qxe4 Nfe7 Rh3 Nxd5 Qxg6 Qe8+ Qxe8+ Kxe8', 'Ba6');
const currentB = game(5, 'b', 'e4 d5 Nc3 h5 d4 Nf6 e5 Ng4 a3 Nf6 exf6 a5');

async function reviewCases(t, others, yes, no, receipts) {
  const games = new Map(others.map((g) => [g.id, g]));
  await runWithContext({ games, saved: new Set() }, async () => {
    const g = new Game(structuredClone(currentB));
    const text = [...yes, ...no].join(' ');
    const data = { headline: text, summary: text, key_moments: [{ ply: 10, comment: text }],
      strengths: [{ text, plies: [10] }], improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [10] }], spoken: text };
    t.mock.method(deps, 'llmJson', async () => ({ data, meta: {} }));
    const events = [];
    await g.review((e) => events.push(structuredClone(e)));
    assert.deepEqual(events.filter((e) => e.type === 'speech_part').map((e) => e.text), yes);
    const saved = games.get(currentB.id);
    const review = events.find((e) => e.type === 'review').review;
    assert.deepEqual(saved.review, review);
    const i = review.improvements[0];
    for (const field of [review.headline, review.summary, review.keyMoments[0].comment,
      review.strengths[0].text, i.focus, i.why, i.habit, review.spoken]) assert.equal(field, yes.join(' '));
    const verify = () => {
      const e = saved.transcript.at(-1);
      assert.equal(e.text, yes.join(' '));
      assert.deepEqual(e.verification.removed.map((x) => x.sentence), no);
      const { shown, withheld } = assignChecks(yes, e.verification);
      for (const [sets, sentences, show] of [[shown, yes, true], [withheld, no, false]]) {
        sets.forEach((cs, index) => {
          const checks = cs.filter((c) => c.span);
          assert.ok(checks.some((c) => c.ok === show), sentences[index]);
          for (const c of checks) assert.deepEqual(locate(sentences[index], c), c.span, c.token);
        });
      }
      receipts(shown, withheld);
    };
    verify();
    saved.review.summary = saved.review.spoken = text;
    saved.verifiedWith = 'old';
    reverifyRecord(saved, { others });
    assert.deepEqual(saved.review, review);
    verify();
  });
}

for (const format of ['full', 'compact']) {
  const records = (...gs) => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const others = records(game(1, 'w', 'e4 c5 h4'), game(2, 'w', 'e4 c5 h4'), game(3, 'w', 'e4 c5 a3 d6 h4'), priorA);
  const yes = [
    'You played h4 by move three in all four previous games.',
    'I also played c5 on move one in all four previous games.',
    'You played e4 and h4 in all four previous games.',
    'Last game your knight on f7 was taken and your bishop on a6 escaped.',
    'Last game your bishop on a6 escaped, but this game you lost your knight on f6.',
    'You lost your knight on f6 this game, unlike last game when your bishop on a6 escaped.',
    'Last game you never lost your bishop on a6.',
    'Last game you also lost one knight on f7.',
    'Last game you also lost a knight on f7.',
    'Last game I also lost one pawn on f7.',
    'Last game I also lost a pawn on f7.',
    'You played h4 in all four previous games and you played h5 this game.',
    'Last game your knight on f7 was taken and so was my pawn on f7.',
    'You played h4 in all four previous games and this game you played h5.',
    'This game you played h5 and you played h4 in all four previous games.',
    'Last game your bishop on a6 escaped, but this game you lost your knight on f6 to my pawn.',
    'This game you lost your knight on f6 to my pawn but last game your bishop on a6 escaped.',
  ];
  const no = [
    'You played h4 on move two in all four previous games.',
    'I also played h4 in all four previous games.',
    'You never played h4 in all four previous games.',
    'You played h4 and a4 in all four previous games.',
    'Last game your knight on f7 was taken and your bishop on a6 was taken.',
    'Last game you lost your knight on f7 and your bishop on a6.',
    'Last game your bishop on a6 escaped, but this game you lost your knight on b8.',
    'You lost your knight on f6 this game, unlike last game when your knight on f7 escaped.',
    'Last game you never lost your knight on f7.',
    'Last game I also lost one knight on f7.',
    'Last game I also lost a knight on f7.',
    'Last game I never lost my pawn on f7.',
    'You played h4 in all four previous games and this game I played h5.',
    'This game you played h5 on move one and you played h4 in all four previous games.',
    'Last game your knight on f7 was taken and so was your bishop on a6.',
    'You played h4 in all four previous games and a4 and this game you played h5.',
    'This game you played h5 and you played h4 and a4 in all four previous games.',
    'Last game your bishop on a6 escaped, but this game you lost your knight on f6 to my rook.',
    'This game you lost your knight on f6 to my rook but last game your bishop on a6 escaped.',
  ];

  test(format + ' historical move lists bind every actor, time and conjunct', () => {
    expect(currentB, others, [
      'You played 1.e4 and I played 1...c5 in all four previous games.',
      'In all four previous games, you played h4.',
      'In all four previous games, you played h4 and this game you played h5.',
      'You played h4 in all four previous games, but this game you played h5.',
      'You played h4 in all four previous games while this game I played e4.',
      'You played e4 then h4 in all four previous games.',
      'You played h4 in all four previous games and I played c5 in all four previous games.',
      'You played h4 in all four previous games by move three.',
      'Last game your bishop on a6 escaped and this game you lost your knight on f6.',
      'This game you lost your knight on f6 but last game your bishop on a6 escaped.',
      'Last game your bishop on a6 was en prise and your knight on f7 was taken.',
      'Last game your bishop on a6 was not taken.',
      'Last game your bishop on a6 escaped to c4.',
      'Last game you also lost a knight on f7 and one pawn on e4.',
    ], [
      'They played h4 in all four previous games.',
      'You played h4 then e4 in all four previous games.',
      'You played h4 in all four previous games and a4.',
      'You played h4 in all four previous games by move three and a4 and this game you played h5.',
      'You played h4 in all four previous games, and a4, but this game you played h5.',
      'Last game your knight on f7 and your bishop on a6 were taken.',
      'Last game I also lost a pawn on f7 and one knight on f7.',
      'Last game you never lost your bishop on a6 and your knight on f7.',
      'Last game your bishop on a6 got lucky and escaped to h4.',
      "You didn't play h4 in all four previous games.",
      'You played h4 in all four previous games on move two.',
      'You played h4 in all four previous games and I played h4 in all four previous games.',
      'You played 2.h4 in all four previous games.',
      'You played h4 and I played e4 in all four previous games.',
    ]);
  });

  test(format + ' each review field, spoken sentence and reloaded receipt keeps its own evidence', async (t) => {
    await reviewCases(t, others, yes, no, (shown, withheld) => {
      for (const [set, token, ok] of [
        [shown, 'you never lost your bishop on a6', true],
        [withheld, 'you never lost your knight on f7', false],
        [shown, 'you also lost one knight on f7', true],
        [withheld, 'I also lost one knight on f7', false],
        [withheld, 'I also lost a knight on f7', false],
        [withheld, 'so was your bishop on a6', false],
        [shown, 'You played h4 in all four previous games', true],
        [shown, 'this game you played h5', true],
        [shown, 'you lost your knight on f6 to my pawn', true],
        [withheld, 'you lost your knight on f6 to my rook', false],
      ]) assert.ok(set.flat().some((c) => c.token === token && c.ok === ok), token);
      const losses = withheld[4].filter((c) => c.kind === 'earlier position');
      assert.deepEqual(losses.map((c) => [c.token, c.ok]), [['your knight on f7 was taken', true], ['your bishop on a6 was taken', false]]);
    });
  });

  test(format + ' separates active loss lists from later independent outcomes in both orders', async (t) => {
    const knight = 'your knight on f7', pawn = 'your pawn on e4', bishop = 'your bishop on a6';
    const spared = bishop + ' was never taken', queen = 'your queen on f3 was never taken';
    const taken = 'your queen on e8 was taken by my king';
    const cases = [];
    for (const [second, separator, last] of [
      [bishop, ', but ', queen], [pawn, ', but ', spared], [pawn, ', and ', taken],
      [bishop, ' while ', queen], [pawn, ', whereas ', spared], [pawn, ' and ', taken],
    ]) {
      for (const [x, y] of [[knight, second], [second, knight]]) {
        const first = 'you lost ' + x;
        const checks = [[first, x !== bishop], [y, y !== bishop], [last, true]];
        cases.push({ text: 'Last game ' + first + ' and ' + y + separator + last + '.', checks });
      }
    }
    const yes = cases.filter(({ checks }) => checks.every(([, ok]) => ok)).map((c) => c.text);
    const no = cases.filter(({ checks }) => checks.some(([, ok]) => !ok)).map((c) => c.text);
    yes.push(
      'Last game your pawn on e4 and your knight on f7 were taken, but your bishop on a6 was never taken.',
      'Last game your knight on f7, your pawn on e4, and your queen on e8 were taken.',
      'Last game you lost your knight on f7 and your pawn on e4, and your bishop on a6 and your queen on f3 were never taken.',
      'Last game your pawn on e4 and your knight on f7 got taken, but your bishop on a6 was never taken.',
      'Last game you lost your knight on f7 and your pawn on e4, but your bishop on a6 and your queen on f3 were never taken.',
      'Last game you lost your knight on f7 to my king and your pawn on e4 to my knight, but your bishop on a6 was never taken.',
      'Last game your bishop on a6 was never taken, but you lost your pawn on e4 and your knight on f7.',
    );
    no.push(
      'Last game you lost your knight on f7 and your bishop on a6, but your queen on f3 and your knight on c3 were never taken.',
      'Last game you lost your knight on f7, but your pawn on e4 and your knight on d5 were taken by my king.',
      'Last game my king took your knight on f7 and your pawn on e4, but your bishop on a6 was never taken.',
      'Last game your bishop on a6 and your knight on f7 got taken, but your queen on f3 was never taken.',
    );
    await reviewCases(t, records(wholeA), yes, no, (shown, withheld) => {
      for (const { text, checks } of cases) {
        const assigned = yes.includes(text) ? shown[yes.indexOf(text)] : withheld[no.indexOf(text)];
        const outcomes = assigned.filter((c) => c.kind === 'earlier position');
        assert.deepEqual(outcomes.map((c) => [c.token, c.ok]), checks, text);
        for (const c of outcomes) assert.equal(text.slice(...c.span), c.token, text);
      }
    });
  });

  test(format + ' starts a shared passive subject after a separate loss or escape', async (t) => {
    const knight = 'your knight on f7', pawn = 'your pawn on e4', queen = 'your queen on e8';
    const loss = 'you lost ' + knight, escape = 'your bishop on a6 was never taken';
    const leads = [['', ''], [loss, ', but '], [escape, ', but ']];
    for (const separator of [' and ', ', and ']) {
      leads.push([loss, separator], [escape, separator], ['your bishop on a6 escaped', separator, 'escaped'],
        ['your bishop on a6 was en prise', separator]);
    }
    const yes = [], no = [], expected = new Map();
    for (const [lead, separator, receipt = lead] of leads) for (const verb of ['got', 'were']) {
      for (const [x, y] of [[pawn, queen], [queen, pawn], [knight, queen], [queen, knight]]) {
        const last = y + ' ' + verb + ' taken by my king';
        const text = 'Last game ' + lead + separator + x + ' and ' + last + '.';
        const checks = [[x, x !== pawn], [last, y !== pawn]];
        if (lead) checks.unshift([receipt, true]);
        expected.set(text, checks);
        (checks.every(([, ok]) => ok) ? yes : no).push(text);
      }
    }
    yes.push(
      'Last game you lost your knight on f7, your pawn on e4, and your queen on e8.',
      'Last game you lost your knight on f7 and your pawn on e4, and your queen on e8 got taken by my king.',
      'Last game your knight on f7, your pawn on e4, and your queen on e8 got taken.',
      'Last game you lost your knight on f7 and your pawn on e4, and your queen on e8 was taken by my king.',
      'Last game you lost your knight on f7 and your pawn on e4, and your bishop on a6 and your queen on f3 never got taken.',
    );
    no.push(
      'Last game you lost your knight on f7, your bishop on a6, and your queen on e8.',
      'Last game you lost your knight on f7 and your bishop on a6, and your queen on f3 never got taken.',
      'Last game you lost your knight on f7, your queen on e8, and your bishop on a6.',
      'Last game your bishop on a6, your pawn on e4, and your queen on e8 got taken.',
      'Last game you lost your knight on f7 and your bishop on a6, and your queen on f3 was never taken.',
    );
    await reviewCases(t, records(wholeA), yes, no, (shown, withheld) => {
      for (const [text, checks] of expected) {
        const assigned = yes.includes(text) ? shown[yes.indexOf(text)] : withheld[no.indexOf(text)];
        const outcomes = assigned.filter((c) => c.kind === 'earlier position');
        // A matching placement alone cannot satisfy the capture claim.
        assert.deepEqual(outcomes.map((c) => [text.slice(...c.span), c.ok]), checks, text);
        assert.deepEqual(outcomes.map((c) => c.token), checks.map(([token]) => token), text);
      }
    });
  });

  test(format + ' omitted passive verbs retain polarity and each victim’s own capturer', async (t) => {
    const knight = ['your knight on f7', 'my king', true];
    const pawn = ['your pawn on e4', 'my knight', true];
    const bishop = ['your bishop on a6', 'my king', true];
    const cases = [];
    for (const [verb, a, b] of [
      ['was taken', knight, pawn],
      ['was taken', knight, ['your pawn on e4', 'my queen', false]],
      ['was never taken', bishop, ['your queen on f3', 'my knight', true]],
      ['was never taken', bishop, ['your pawn on e4', 'my knight', false]],
    ]) {
      for (const [x, y] of [[a, b], [b, a]]) for (const join of [' and ', ', and ']) {
        for (const repeat of [true, false]) {
          const first = x[0] + ' ' + verb + ' by ' + x[1];
          const second = y[0] + (repeat ? ' ' + verb : '') + ' by ' + y[1];
          cases.push({ text: 'Last game ' + first + join + second + '.', checks: [[first, x[2]], [second, y[2]]] });
        }
      }
    }
    const yes = cases.filter(({ checks }) => checks.every(([, ok]) => ok)).map((c) => c.text);
    const no = cases.filter(({ checks }) => checks.some(([, ok]) => !ok)).map((c) => c.text);
    yes.push(
      'Last game your knight on f7 was captured and your pawn on e4 by my knight.',
      'Last game your knight on f7 was taken by my king, while your pawn on e4 by my knight.',
      'Last game your knight on f7 was taken by my king and your pawn on e4 by my knight, and your bishop on a6 and your queen on f3 were never taken.',
    );
    no.push(
      'Last game your knight on f7 was captured and your pawn on e4 by your knight.',
      'Last game your knight on f7 was taken by my king, while your pawn on e4 by my queen.',
      'Last game your knight on f7 was taken by my king and your pawn on e4 not by my knight.',
      'Last game your knight on f7 was taken by my king and your pawn on e4 by my queen, and your bishop on a6 and your queen on f3 were never taken.',
    );
    await reviewCases(t, records(wholeA), yes, no, (shown, withheld) => {
      for (const { text, checks } of cases) {
        const assigned = yes.includes(text) ? shown[yes.indexOf(text)] : withheld[no.indexOf(text)];
        const outcomes = assigned.filter((c) => c.kind === 'earlier position');
        assert.deepEqual(outcomes.map((c) => [c.token, c.ok]), checks, text);
        for (const c of outcomes) assert.equal(text.slice(...c.span), c.token, text);
      }
    });
  });

  test(format + ' a denied capturer is checked against the loss of the named side’s pawn', async (t) => {
    // Both players lost a pawn on e4. Black played Nxe4 and White later played Qxe4.
    const cases = [];
    for (const [victim, actual, other] of [
      ['your pawn on e4', 'my knight', 'my queen'],
      ['my pawn on e4', 'your queen', 'your knight'],
    ]) {
      for (const [taker, denied] of [[actual, false], [other, true]]) {
        for (const wording of ['was never taken by', 'was not taken by', 'was taken not by', 'was taken by']) {
          const claim = [victim, wording, taker].join(' ');
          cases.push([[claim, wording === 'was taken by' ? !denied : denied]]);
        }
        const lead = ['your knight on f7 was taken by my king', true];
        for (const wording of ['not by', 'was not taken by']) {
          cases.push([lead, [[victim, wording, taker].join(' '), denied]]);
        }
        const escape = ['your bishop on a6 was never taken by my king', true];
        cases.push([escape, [victim + ' by ' + taker, denied]]);
        cases.push([[victim + ' was never taken by ' + taker, denied], ['your bishop on a6 by my king', true]]);
      }
      cases.push([[victim + ' was never taken', false]]);
    }
    cases.push([['your knight on f7 was taken by my king', true], ['your bishop on a6 not by my queen', true]],
      [['your pawn on e4 was never taken by your queen', false]],
      [['my pawn on e4 was never taken by my knight', false]],
      [['the pawn on e4 was never taken by a rook', false]]);
    const sentence = (checks) => 'Last game ' + checks.map(([token]) => token).join(' and ') + '.';
    const yes = cases.filter((checks) => checks.every(([, ok]) => ok)).map(sentence);
    const no = cases.filter((checks) => checks.some(([, ok]) => !ok)).map(sentence);
    await reviewCases(t, records(wholeA), yes, no, (shown, withheld) => {
      for (const checks of cases) {
        const text = sentence(checks);
        const assigned = yes.includes(text) ? shown[yes.indexOf(text)] : withheld[no.indexOf(text)];
        const outcomes = assigned.filter((c) => c.kind === 'earlier position');
        assert.deepEqual(outcomes.map((c) => [c.token, c.ok]), checks, text);
        for (const c of outcomes) assert.equal(text.slice(...c.span), c.token, text);
      }
    });
  });

  test(format + ' a named denial needs a resolved victim and consistent capture evidence', () => {
    const claim = 'Last game your pawn on e4 was never taken by my queen.';
    const pair = 'Last game your knight on f7 was taken by my king and your pawn on e4 not by my queen.';
    expect(currentB, records(wholeA), [claim, pair], []);
    for (const change of [null, { san: 'Qxe4' }, { uci: 'd8e4' }, { label: '6...Qxe4' }, { color: 'w' }]) {
      const [prior] = records(wholeA);
      const before = prior.humanMoves.find((m) => m.ply === 11);
      if (change) Object.assign(prior.compact ? before.reply : prior.moves[11], change);
      else if (prior.compact) delete before.reply;
      else prior.moves.splice(11, 1);
      expect(currentB, [prior], [], [claim, pair]);
      const ctx = lineContext(currentB, { kind: 'review', ply: currentB.moves.length }, { others: [prior] });
      const failed = verifyText(pair, ctx).checked.filter((c) => !c.ok);
      assert.ok(failed.some((c) => c.token === 'your pawn on e4 not by my queen'), JSON.stringify(change));
    }
    const twoVisitors = game(4, 'w', 'e4 d5 e5 Nf6 d3 Ne4 dxe4 dxe4');
    expect(currentB, records(twoVisitors), ['Last game your pawn on e4 was taken by my pawn.'], [claim]);
    // Even if SAN agrees with the edited label and coordinates, the
    // following position still shows the first pawn's earlier visit.
    for (const edit of [{ san: 'a3', label: '1.a3' }, { san: 'a3', label: '1.a3', uci: 'a2a3' }]) {
      const [prior] = records(twoVisitors);
      Object.assign(prior.humanMoves[0], edit);
      if (!prior.compact) Object.assign(prior.moves[0], edit);
      expect(currentB, [prior], [], [claim]);
    }
    const returning = game(4, 'w', 'Nf3 d5 Ng1 e5 Nf3 e4 a3 exf3');
    expect(currentB, records(returning), ['Last game your knight on f3 was never taken by my queen.'],
      ['Last game your knight on f3 was never taken by my pawn.']);

    // An unrelated missing reply is recoverable from the next board.
    const [unrelated] = records(wholeA);
    if (unrelated.compact) delete unrelated.humanMoves.find((m) => m.ply === 39).reply;
    else unrelated.moves.splice(39, 1);
    expect(currentB, [unrelated], [claim, pair, 'Last game my pawn on e4 was never taken by your knight.',
      'Last game your bishop on a6 was never taken.'], ['Last game you lost two knights.']);
  });

  for (const [ply, corrupt] of [[0, false], [4, false], [8, false], [4, true], [8, true]]) {
    const state = !ply ? 'intact' : (corrupt ? 'contradictory' : 'missing') + ' ply ' + ply;
    test(format + ' repeated pawn denials remain ambiguous with ' + state, async (t) => {
      const [prior] = records(game(4, 'w', 'e4 d5 d3 dxe4 dxe4 Nf6 h3 Nxe4'));
      if (ply) {
        const before = prior.humanMoves.find((m) => m.ply === ply - 1);
        if (corrupt) (prior.compact ? before.reply : prior.moves[ply - 1]).san = 'a6';
        else if (prior.compact) delete before.reply;
        else prior.moves.splice(ply - 1, 1);
      }
      const lead = 'your pawn on e4 was taken by my ' + (ply === 4 ? 'knight' : 'pawn');
      const no = ['pawn', 'knight', 'queen'].flatMap((piece) => [
        'Last game your pawn on e4 was never taken by my ' + piece + '.',
        'Last game ' + lead + ' and your pawn on e4 not by my ' + piece + '.',
      ]);
      await reviewCases(t, [prior], ['Last game ' + lead + '.'], no, (shown, withheld) => {
        const outcomes = (cs) => cs.filter((c) => c.kind === 'earlier position').map((c) => [c.token, c.ok]);
        assert.deepEqual(outcomes(shown[0]), [[lead, true]]);
        withheld.forEach((cs, i) => {
          const tokens = no[i].slice('Last game '.length, -1).split(' and ');
          assert.deepEqual(outcomes(cs), tokens.map((token, j) => [token, j < tokens.length - 1]), no[i]);
        });
      });
    });
  }

  for (const gap of [0, 40]) test(format + ' coordinated captures and exact totals ' + (gap ? 'without ply 40' : 'on a complete score'), async (t) => {
    const [prior] = records(wholeA);
    if (gap && prior.compact) delete prior.humanMoves.find((m) => m.ply === gap - 1).reply;
    else if (gap) prior.moves = prior.moves.filter((m) => m.ply !== gap);
    const both = (a, b, end, lead = '') => [[a, b], [b, a]].map(([x, y]) => `Last game ${lead}${x} and ${y}${end}.`);
    const knight = 'your knight on f7', pawn = 'your pawn on e4', bishop = 'your bishop on a6';
    const byKnight = ' were taken by my knight';
    const verified = [
      'Last game you lost your knight on f7.',
      'Last game you lost your queen on e8.',
      ...both(knight, 'a pawn', '', 'you lost '),
      ...both(bishop, 'your queen on f3', ' were never taken'),
      ...both(knight + ' was taken by my king', pawn + ' was taken by my knight', ''),
      ...both(knight + ' to my king', 'a pawn to my knight', '', 'you lost '),
      ...both('a pawn', 'a queen', '', 'I lost '),
    ];
    const rejected = [
      'Last game you lost one knight.',
      ...both(knight, pawn, byKnight),
      ...both(knight, pawn, '', 'my knight took '),
      'Last game your pawn on e4, your knight on f7 and your knight on d5 were taken by my knight.',
      ...both(knight, pawn, ' to my knight', 'you lost '),
      ...both(knight, pawn, ' with my knight', 'I took '),
      ...both(knight, bishop, ' were never taken'),
      ...both(knight, 'a rook', '', 'you lost '),
      ...both('a pawn', 'a rook', '', 'I lost '),
    ];
    (gap ? rejected : verified).push('Last game you lost two knights.',
      'Last game your pawn on e4, your knight on f7 and your knight on d5 were taken.',
      ...both('your knight on d5', pawn, '', 'my knight took '),
      ...both('your knight on d5', pawn, byKnight), ...both('your knight on d5', pawn, ' to my knight', 'you lost '));
    await reviewCases(t, [prior], verified, rejected, (shown, withheld) => {
      const outcomes = (text) => withheld[rejected.indexOf(text)].filter((c) => c.kind === 'earlier position').map((c) => [c.token, c.ok]);
      assert.deepEqual(outcomes(both(knight, pawn, byKnight)[0]), [[knight, false], [pawn + byKnight, true]]);
      assert.deepEqual(outcomes(both(knight, pawn, byKnight)[1]), [[pawn, true], [knight + byKnight, false]]);
      assert.deepEqual(outcomes(both(knight, 'a rook', '', 'you lost ')[0]), [['you lost ' + knight, true], ['a rook', false]]);
      const counts = (gap ? withheld : shown)[(gap ? rejected : verified).indexOf('Last game you lost two knights.')];
      assert.deepEqual(counts.map((c) => [c.token, c.ok]), [['you lost two knights', !gap]]);
      if (gap) assert.match(counts[0].why, /complete move record/);
    });
  });

  test(format + ' rejects inconsistent replies even when a hanging tag identifies the victim', () => {
    const g = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const claims = ['Last game you lost your bishop on g5.', 'Last game I took your bishop on g5.',
      'Last game your bishop on g5 was taken by a pawn.'];
    expect(currentB, records(g), claims, ['Last game your bishop on g5 was not taken.', 'Last game you lost two bishops on g5.']);
    for (const change of [{ label: '2...a6' }, { san: 'Nxf6' }, { ply: 8 }, { color: 'w' }, { by: 'human' },
      { uci: 'h7g5' }, { fenBefore: g.startFen }, { fenAfter: g.startFen }, { label: undefined }]) {
      const prior = records(g);
      const reply = prior[0].compact ? prior[0].humanMoves.at(-1).reply : prior[0].moves.at(-1);
      Object.assign(reply, change);
      expect(currentB, prior, [], claims);
    }
  });

  test(format + ' a repeated pawn move and a returning knight need the cited earlier moves', () => {
    const pawn = '2.h4, the same h-pawn lunge from games one and two; develop something first.';
    const knight = "Didn't have that on my list, but I've seen this exact knight before: 4...Nb4, two games ago, and it bailed back to c6 then.";
    const route = game(3, 'b', 'e4 c5 c3 h5 Bc4 Nc6 Nf3 Nb4 Ne5 Nc6');
    const current = game(5, 'b', 'e4 c5 c3 h5 Bc4 Nc6 Nf3 Nb4');
    const ctx = lineContext(current, { kind: 'reaction', ply: 8 }, { others: [...others.slice(0, 2), ...records(route, priorA)] });
    for (const [text, ok] of [[pawn, true], [pawn.replace('two', 'three'), false], [knight, true], [knight.replace('c6', 'a6'), false]]) {
      const v = verifyText(text, ctx);
      assert.equal(v.ok, ok, text + JSON.stringify(v.checked));
      assert.ok(v.checked.some((c) => c.kind === 'which game' && c.ok === ok && locate(text, c)), text);
    }
  });
}

const { checkReview } = await import('../server/verify-review.js');
const { scrubText } = await import('../server/verify.js');

function paired(ctx, yes, no) {
  for (const s of [...yes, ...no]) {
    const v = verifyText(s, ctx);
    assert.equal(v.ok, yes.includes(s), s + JSON.stringify(v.checked));
    const item = { why: s };
    checkReview({ improvements: [item] }, ctx);
    assert.equal(item.why, yes.includes(s) ? s : '', s);
    const saved = reverifyLine({ text: s }, ctx);
    assert.equal(saved?.text ?? s, item.why);
  }
}

for (const format of ['full', 'compact']) {
  const records = (...gs) => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const prior = game(3, 'w', 'e4 c5 Nc3 Nc6 Nf3 e6 d4 Na5 d5 b6 Bg5 Qc7 Bh6 gxh6 Qd2 Bb7 Nb5 Qb8 O-O-O Nf6 d6 Bc6 Ng5 Bg7 Qe1 Qd8 Bc4 hxg5', 'Bh6');
  const trade = game(4, 'w', 'e3 e5 d4 Nc6 dxe5 d6 Nf3 Nxe5 Nc3 Be7 Nxe5 dxe5 Qxd8+ Bxd8 Bc4 f5 Bd2 h5 e4 c6 f4 Nf6 O-O-O b5 Bb3 b4 Na4 Nxe4 Bxb4 a5 Bd6 Nf2 Nc5 Nxd1 Rxd1', 'Nc5');
  const live = game(5, 'w', 'Nf3 Nf6 h4 a6 Ng5 h6 Nf3 c5 d4 e6 e3 Qc7 Be2 d5 b3 Be7 Ba3 O-O Ng5 cxd4 Nh3 dxe3 Bb5 Bxa3 Bd3', 'Bb5');
  const at = (g, others, ply = g.moves.length, kind = 'review') => lineContext(g, { kind, ply }, { others });

  test(format + ' follows both original pieces, distinguishing pawn origin and capture square', () => {
    const ctx = at(live, records(prior, trade), 19, 'reaction');
    const claim = 'Two games ago the pawn that took your knight on g5 started on g7.';
    const exact = 'My h6-pawn is still standing right there, and two games ago that exact knight on g5 ended up eaten by that exact pawn.';
    paired(ctx, [claim, 'Two games ago my h6 pawn took your knight on g5.'],
      [claim.replace('g7', 'h7'), claim.replace('knight', 'bishop'), exact, 'Two games ago my h7 pawn took your knight on g5.']);
    const same = game(5, 'w', 'd4 e6 Bh6 gxh6 Nf3 Nc6 Ng5');
    paired(at(same, records(prior, trade), 7, 'reaction'), [exact], []);
    const otherKnight = game(5, 'w', 'd4 e6 Bh6 gxh6 Nc3 Nc6 Ne4 a6 Ng5');
    paired(at(otherKnight, records(prior, trade), 9, 'reaction'), [], [exact]);
  });

  test(format + ' binds a follow-up to the landing piece, including after a color change', () => {
    const rec = game(6, 'b', 'e4 d5');
    const ctx = at(rec, records(live));
    paired(ctx, [], ['Last game you played 12.Bb5 and I immediately won that bishop.']);
    const echo = "This has come up in earlier games as well, including last game's 12.Bb5.";
    const lead = 'A piece went to a square with no defender';
    for (const [end, ok] of [['.', true], [' and I took it straight away.', false], [' and it escaped.', true]]) {
      const text = lead + end + ' ' + echo;
      const review = { summary: text };
      checkReview(review, ctx);
      assert.equal(review.summary, ok ? text : lead + end);
      assert.equal(scrubText(text, ctx).text, review.summary);
    }
    const taken = game(5, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const text = lead + ' and I took it straight away. ' + echo.replace('12.Bb5', '2.Bg5');
    assert.equal(scrubText(text, at(rec, records(taken))).text, text);
  });

  test(format + ' verifies the exchange, immediate win, delayed denial and escape', () => {
    const exchange = 'Last game I took your rook with 17...Nxd1 and you played 18.Rxd1.';
    paired(at(currentB, records(trade)), [exchange], [exchange.replace('you played', 'I played'), exchange.replace('rook', 'queen')]);
    const immediate = 'Last game you played 13.Ba6 and I immediately won that bishop.';
    paired(at(currentB, records(priorA)), ['Last game your bishop escaped from a6.'], [immediate, 'Every time we meet, I win your bishop on a6.']);
    const win = game(4, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    paired(at(currentB, records(win)), [immediate.replace('13.Ba6', '2.Bg5'), 'Every time we meet, I win your bishop on g5.'], []);
    const denial = 'Last game I never got your knight on g5.';
    paired(at(trade, records(prior)), [], [denial]);
    paired(at(trade, records(game(3, 'w', 'Nf3 e5 Ng5 a6 Nf3'))), [denial], []);
  });

  test(format + ' scopes castling deadlines, ordinals and named opening comparisons', () => {
    const score = 'e4 c5 h4 g6 Nf3 Nc6 Ng5 h6 Nf3 d5 Bc4 dxc4 Qe2 Nf6 e5 Nd5 h5 Nf4 Qxc4 g5';
    const gs = [1, 2, 3, 4, 5].map(n => game(n, n === 5 ? 'b' : 'w', score, 'Bc4'));
    const all = "You've now reached move ten without castling in all 5 of our games, and the early knight wanderings also cost the d5 pawn.";
    paired(at(gs[4], records(...gs.slice(0, 4))), [all], [all.replace('5', '4'), 'You castled by move ten in all 5 of our games.']);
    const ctx = at(gs[2], records(gs[0], gs[1]), 3, 'reaction');
    const ordinal = '2.h4, your third game opening with it.';
    const games = '2.h4, straight out of game 1 and game 2?';
    paired(ctx, [ordinal, games], [ordinal.replace('third', 'fifth'), games.replace('game 2', 'game 25')]);
    const home = "Your b1 knight and c1 bishop are still home and your king's uncastled at move ten, same story as game 1.";
    paired(at(gs[2], records(gs[0], gs[1]), 19, 'reaction'), [home], [home.replace('b1', 'g1')]);
  });

  test(format + ' binds each hang to the right game and piece independently of the total', () => {
    const old = game(3, 'w', 'e4 e5 Nc3 d6 h4 Nf6 Nge2 d5 Ng3 d4 Nb1 Be6 Bb5+ c6 Be2 h5 Nc3 dxc3', 'Nc3');
    const a = game(4, 'w', 'e4 c5 h4 g6 Nf3 Nc6 Ng5 h6 Nf3 d5 Bc4 dxc4', 'Bc4');
    const b = game(5, 'b', 'e4 d5');
    const c = game(6, 'w', 'd4 f5 h4 Nf6 Nf3 b6 Ng5 d5 Nf3 Ba6 c4 dxc4 e3 c5 Ng5 cxd4 exd4 e5 Be2 Qxd4 Nf7', 'Nf7');
    const all = "6.Bc4 dropped a bishop to a pawn, and you've hung a piece in every game we've played, including the knight on c3 last game.";
    paired(at(a, records(old)), [all], [all.replace('knight', 'rook'), all.replace('a piece', 'a bishop')]);
    const echo = "That's a knight hung on f7 to go with the one on c3 three games ago.";
    paired(at(c, records(old, a, b), 21, 'reaction'), [echo], [echo.replace('c3', 'd3'), echo.replace('three', 'two')]);
  });

  test(format + ' verifies offers independently of acceptance and the example independently of the total', () => {
    const offered = game(2, 'w', 'd4 e6 Nd2 a5 e3 Be7 e4 Nf6 e5 Nd5 Ne4 d6 Nf3 Nc6 a3 f5 exf6 Nxf6 Bh6 Nxe4 Bxg7', 'Bh6');
    const intro = at(live, records(offered, prior, trade), 0, 'intro');
    const line = 'The free pieces you keep leaving out for me, bishops on h6 twice now.';
    paired(intro, [line], [line.replace('twice', 'thrice'), line.replace('h6', 'a6')]);
    const total = "You've left pieces hanging in every game we've played, including the rook on d1 after 17.Nc5 last game.";
    paired(at(live, records(offered, prior, trade)), [total], [total.replace('rook', 'queen'), total.replace('pieces', 'bishops')]);
  });

  test(format + ' rephrases only verified long streaks on live speech, in reviews and after reload', async t => {
    const rec = game(6, 'w', 'f3 e5 g4 Qh4#');
    rec.termination = 'checkmate';
    const others = records(...[1, 2, 3, 4, 5].map(n => game(n, 'w', 'e4 e5')));
    const ctx = at(rec, others, 4, 'move');
    const intro = at(rec, others, 0, 'intro');
    paired(intro, ['Five games, five wins for me.'], ['Five games, five wins for you.', 'Five games, five wins for me, and the last two ended with your king in a net.']);
    const text = 'Six for six, and you can put your king back in the box.';
    const expected = 'My winning streak continues, and you can put your king back in the box.';
    assert.equal(verifyText(text, ctx).ok, false);
    assert.equal(scrubText('That makes six games and six wins, and the streak is still mine.', ctx).text, 'My winning streak continues.');
    assert.equal(scrubText('Six consecutive wins.', ctx).text, 'My winning streak continues.');
    assert.equal(scrubText(text, intro).text, '');
    const changed = structuredClone(others);
    changed[2].result = '1-0';
    assert.equal(scrubText(text, at(rec, changed)).text, '');
    t.mock.method(deps, 'llmStream', async (role, opts, { onText }) => { onText(text); return { text, meta: {} }; });
    await runWithContext({ games: new Map(), saved: new Set() }, async () => {
      const parts = [];
      await new Game(rec).speak({ kind: 'move', ply: 4, verifyCtx: ctx, emit(e) { if (e.type === 'speech_part') parts.push(e.text); } });
      assert.deepEqual(parts, [expected]);
    });
    rec.review = { summary: text };
    rec.transcript = [{ speaker: 'ai', kind: 'move', ply: 4, text, verification: {} }];
    reverifyRecord(rec, { others });
    assert.equal(rec.review.summary, expected);
    const e = rec.transcript[0];
    assert.equal(e.text, expected);
    assert.ok(e.verification.checks.some(c => c.ok && c.shownIndex === 0 && c.kind === 'count'));
    delete rec.verifiedWith;
    assert.equal(reverifyRecord(rec, { others }), 0);
  });
}

// Exercise both original model output and an unstamped save from a build
// that accepted it. Browser checks must belong to the actual displayed or
// withheld sentence even when a number was replaced.
const { splitSentences } = await import('../public/js/receipt-checks.js');
async function surfaces(t, rec, others, kind, cases) {
  const ply = kind === 'intro' ? 0 : rec.moves.length;
  const ctx = lineContext(rec, { kind, ply }, { others });
  let text;
  const mapped = t.mock.method(deps, 'llmJson', async () => ({ meta: {}, data: {
    headline: text, summary: text, spoken: text, key_moments: [{ ply, comment: text }],
    strengths: [{ plies: [ply], text }], improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [ply] }],
  } }));
  const stream = t.mock.method(deps, 'llmStream', async (_, opts, { onText }) => {
    onText(text);
    return { text, meta: {} };
  });
  try {
    for (const [input, expected, noReceipt] of cases) {
      text = input;
      const parts = [];
      const result = await runWithContext({ games: new Map(), saved: new Set() }, () =>
        new Game(structuredClone(rec)).speak({ kind, ply, verifyCtx: ctx, emit(e) {
          if (e.type === 'speech_part') parts.push(e.text);
        } }));
      assert.equal(parts.join(' '), expected, input);
      if (kind === 'review') {
        const games = new Map(others.map(g => [g.id, g]));
        await runWithContext({ games, saved: new Set() }, () => new Game(structuredClone(rec)).review(() => {}));
        const actual = games.get(rec.id), r = actual.review;
        for (const field of [r.spoken, r.headline, r.summary, r.strengths[0].text, r.keyMoments[0].comment,
          r.improvements[0].why, r.improvements[0].focus, r.improvements[0].habit]) assert.equal(field, expected, input);
        assert.equal(r.strengths[0].refs[0].ply, ply);
        const snapshot = structuredClone([r, actual.transcript]);
        delete actual.verifiedWith;
        reverifyRecord(actual, { others });
        assert.deepEqual([actual.review, actual.transcript], snapshot);
      }
      const review = { headline: input, summary: input, strengths: [{ text: input }], keyMoments: [{ comment: input }],
        improvements: [{ why: input, focus: input, habit: input }] };
      const saved = { ...structuredClone(rec), review: structuredClone(review),
        transcript: [{ kind, ply, speaker: 'ai', text: input, verification: {} }] };
      checkReview(review, ctx);
      for (const field of [review.headline, review.summary, review.strengths[0].text, review.keyMoments[0].comment,
        ...Object.values(review.improvements[0])]) assert.equal(field, expected, input);
      reverifyRecord(saved, { others });
      assert.equal(saved.transcript[0].text, expected, input);
      assert.deepEqual(saved.review, review);
      for (const verification of [result.entry.verification, saved.transcript[0].verification]) {
        const sentences = splitSentences(expected);
        const { shown, withheld } = assignChecks(sentences, verification);
        if (noReceipt) {
          assert.deepEqual(verification.checks ?? [], [], input);
          continue;
        }
        const failed = verification.removed.length > 0;
        const checks = failed ? withheld.flat() : shown.flat();
        assert.ok(checks.some(c => c.ok !== failed && c.span && locate(failed
          ? verification.removed[c.removedIndex].sentence : sentences[c.shownIndex], c)), input);
      }
      delete saved.verifiedWith;
      assert.equal(reverifyRecord(saved, { others }), 0, input);
    }
  } finally { stream.mock.restore(); mapped.mock.restore(); }
}

for (const format of ['full', 'compact']) {
  const records = gs => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const prior = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
  const current = game(2, 'w', 'd4 h6 Bg5');
  const castle = n => game(n, 'w', 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6 d3 Nf6');
  const intro = { ...game(7, 'w', 'e4 e5'), status: 'active', result: null, termination: null };
  const wins = Array.from({ length: 6 }, (_, i) => ({
    ...game(i + 1, 'w', 'f3 e5 g4 Qh4#'), termination: 'checkmate',
  }));
  const ctx = (rec, gs, kind = 'review') => lineContext(rec, { kind, ply: kind === 'intro' ? 0 : rec.moves.length }, { others: records(gs) });

  test(format + ' checks stated origins even when the two pawns match', async t => {
    const exact = 'My h6-pawn started on h7, and last game that exact bishop on g5 was taken by that exact pawn.';
    const plain = 'Last game my pawn took your bishop on g5 after starting on h7.';
    await surfaces(t, current, records([prior]), 'reaction',
      [[exact, exact], [exact.replace('h7', 'g7'), ''], [plain, plain], [plain.replace('h7', 'g7'), '']]);
    const reversed = exact.replace('My', 'Your');
    paired(ctx(game(2, 'b', 'd4 h6 Bg5'), [game(1, 'b', 'd4 h6 Bg5 hxg5')]), [reversed], [reversed.replace('h7', 'g7')]);
  });

  test(format + ' scopes deadlines and their receipt to each actor and rejects missing games', async t => {
    const rec = game(2, 'w', 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 d6 Nc3 Nf6');
    const s = 'Last game you castled by move four, and your queen was not attacked.';
    const c = ctx(rec, [castle(1)]);
    const receipt = verifyText(s, c).checked.find(x => x.kind === 'earlier position');
    assert.equal(s.slice(...locate(s, receipt)), 'you castled by move four');
    await surfaces(t, rec, records([castle(1)]), 'review', [[s, s], [s.replace('four', 'three'), '']]);
    const both = 'Last game you castled by move four but I had not castled by move five.';
    paired(c, [both, 'Last game you castled by move four without losing a pawn.'],
      [both.replace('had not', 'had'), both.replace('four', 'three'), 'Last game I castled by move four.']);
    const count = 'You castled by move four in all three of our games.';
    const ordinal = '2.Nf3, your third game opening with it.';
    const gap = ctx(castle(3), [castle(1)]);
    paired(gap, [], [count, count.replace('three', 'two'), ordinal, ordinal.replace('third', 'second')]);
    paired(ctx(castle(3), [castle(1), castle(2)]), [count, ordinal], [count.replace('three', 'two'), ordinal.replace('third', 'second')]);
    const partial = records([castle(1), castle(2)]);
    partial[0].humanMoves.splice(1, 1);
    const broken = lineContext(castle(3), { kind: 'review', ply: 10 }, { others: partial });
    paired(broken, [], [count, ordinal]);
  });

  test(format + ' verifies a denial independently of the exposed landing square', async t => {
    const rec = game(2, 'b', 'e4 e5');
    const lead = 'A piece went to a square with no defender and I did not take it.';
    const echo = " This has come up in earlier games as well, including last game's 2.Bg5.";
    const positive = lead.replace('did not take', 'took');
    await surfaces(t, rec, records([prior]), 'review', [[lead + echo, lead], [positive + echo, positive + echo]]);
    const escaped = game(1, 'w', 'd4 h6 Bg5 a6 Bf4', 'Bg5');
    const delayed = game(1, 'w', 'd4 h6 Bg5 a6 a4 hxg5', 'Bg5');
    const first = lead.replace('it.', 'it immediately.');
    await surfaces(t, rec, records([escaped]), 'review', [[lead + echo, lead + echo], [positive + echo, positive]]);
    await surfaces(t, rec, records([delayed]), 'review', [[lead + echo, lead], [first + echo, first + echo]]);
    const reverse = lead.replace('I did', 'you did');
    await surfaces(t, rec, records([game(1, 'b', 'd4 h6 Bg5 hxg5')]), 'review', [[reverse + echo, reverse]]);
  });

  test(format + ' requires consistent winners before any streak replacement', async t => {
    const exact = 'Six for six.', phrase = 'My winning streak continues.';
    const bad = structuredClone(wins);
    bad[5] = { ...game(6, 'w', 'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#'), termination: 'checkmate' };
    await surfaces(t, intro, records(bad), 'intro', [[exact, ''], [phrase, '']]);
    for (const change of [g => { g.aiColor = 'w'; }, g => { g.result = '1-0'; }, g => { delete g.result; },
      g => { g.termination = 'stalemate'; }, g => { g.humanMoves[1].san = 'a4'; }, g => { g.status = 'active'; }]) {
      const gs = structuredClone(wins);
      change(gs[4]);
      const c = ctx(intro, gs, 'intro');
      assert.equal(scrubText(exact, c).text, '');
      assert.equal(scrubText(phrase, c).text, '');
    }
    const resigned = [...wins.slice(0, 5), game(6, 'w', 'e4 e5')];
    assert.equal(scrubText(exact, ctx(intro, resigned, 'intro')).text, phrase);
    resigned[5].termination = 'resignation (AI)';
    assert.equal(scrubText(exact, ctx(intro, resigned, 'intro')).text, '');
    const other = wins.map(g => ({ ...game(g.num, 'b', 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
    await surfaces(t, intro, records(other), 'intro', [["You're six for six.", 'Your winning streak continues.'], [exact, '']]);
  });

  test(format + ' binds every win count and result clause before display', async t => {
    const mixed = [{ ...game(1, 'b', 'f3 e5 g4 Qh4#'), termination: 'checkmate' }, ...wins.slice(1)];
    const pair = 'Five wins for me and one win for you.';
    const checks = verifyText(pair, ctx(intro, mixed, 'intro')).checked.filter(c => c.kind === 'count');
    assert.deepEqual(checks.map(c => pair.slice(...locate(pair, c))), ['Five wins for me', 'one win for you']);
    await surfaces(t, intro, records(mixed), 'intro', [[pair, pair], [pair.replace('one win', 'six wins'), ''], [pair.replace('one win', 'five wins'), '']]);
    await surfaces(t, intro, records(wins), 'intro', [
      ['Ready? Six for six. Your move.', 'Ready? My winning streak continues. Your move.'],
      ['Six for six, and I lost last game.', ''], ['Six for six, and last game you won.', ''],
      ['Six for six, and I won last game.', 'My winning streak continues, and I won last game.'],
      ['Six for six, and six wins for me.', ''], ['Quiet start, round six.', ''],
    ]);
  });
}

for (const format of ['full', 'compact']) {
  test(format + ' mapped review combines a streak rewrite with ordered historical and current removals', async t => {
    const wins = Array.from({ length: 6 }, (_, i) => ({ ...game(i + 1, 'w', 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
    const current = wins.pop();
    const others = format === 'compact' ? wins.map(compact) : wins;
    const games = new Map(others.map(g => [g.id, g]));
    const removed = ['Last game you played 1.e4.', '1.f3 was forced.', 'Five wins for me and six wins for you.'];
    const text = [removed[0], 'Six for six.', removed[1], 'Last game you played 1.f3.', removed[2]].join(' ');
    const expected = 'My winning streak continues. Last game you played 1.f3.';
    const data = { headline: text, summary: text, spoken: text, key_moments: [{ ply: 1, comment: text }],
      strengths: [{ plies: [1], text }], improvements: [{ focus: text, why: text, habit_or_drill: text, plies: [1] }] };
    t.mock.method(deps, 'llmJson', async () => ({ data, meta: {} }));
    await runWithContext({ games, saved: new Set() }, async () => {
      const events = [];
      await new Game(current).review(e => events.push(structuredClone(e)));
      const saved = games.get(current.id);
      const review = events.find(e => e.type === 'review').review;
      assert.deepEqual(saved.review, review);
      for (const field of [review.headline, review.summary, review.spoken, review.keyMoments[0].comment, review.strengths[0].text,
        review.improvements[0].focus, review.improvements[0].why, review.improvements[0].habit]) assert.equal(field, expected);
      const evidence = events.find(e => e.type === 'speech_end').verification;
      assert.deepEqual(evidence.removed.map(r => r.sentence), removed);
      const sentences = splitSentences(expected);
      const { shown, withheld } = assignChecks(sentences, evidence);
      shown.forEach((cs, i) => assert.ok(cs.some(c => c.ok && c.shownIndex === i && locate(sentences[i], c))));
      withheld.forEach((cs, i) => assert.ok(cs.some(c => !c.ok && c.removedIndex === i && locate(removed[i], c))));
      saved.verifiedWith = 'force';
      reverifyRecord(saved, { others });
      assert.deepEqual(saved.review, review);
      assert.deepEqual(saved.transcript.at(-1).verification, evidence);
    });
  });
}

for (const format of ['full', 'compact']) for (const side of ['w', 'b']) {
  const prefix = format + ' human ' + side + ' ';
  const records = gs => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const white = side === 'w';
  const wins = Array.from({ length: 6 }, (_, i) => ({ ...game(i + 1, side, 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
  const six = white ? 'Six for six.' : "You're six for six.";
  const seven = six.replaceAll(/six/gi, s => s === 'Six' ? 'Seven' : 'seven');
  const phrase = (white ? 'My' : 'Your') + ' winning streak continues.';

  test(prefix + 'final reviews count resignations and draws without changing earlier speech at the same ply', async t => {
    const others = records(wins);
    const final = { ...game(7, side, 'e4 e5 Nf3'), result: '1-0', termination: white ? 'resignation (AI)' : 'resignation' };
    const repeated = { ...game(7, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const won = { ...final, result: '0-1', termination: white ? 'resignation' : 'resignation (AI)' };
    for (const end of [final, repeated, won]) {
      await surfaces(t, end, others, 'review', [[six, ''], [seven, end === won ? phrase : ''], [phrase, end === won ? phrase : '']]);
    }
    const kind = white ? 'reaction' : 'move';
    const rec = structuredClone(final);
    rec.transcript = [['intro', 0], [kind, 3], ['review', 3]].map(([kind, ply]) => ({ speaker: 'ai', kind, ply, text: six, verification: {} }));
    for (let n = 0; n < 2; n++) {
      delete rec.verifiedWith;
      reverifyRecord(rec, { others });
      assert.deepEqual(rec.transcript.map(e => e.text), [phrase, phrase, '']);
    }
    const before = lineContext(repeated, { kind: white ? 'move' : 'reaction', ply: 8 }, { others });
    assert.equal(scrubText(phrase, before).text, '');
  });

  test(prefix + 'a result snapshot lasts for one pass and rechecks every rewritten suffix', async t => {
    const rec = wins.at(-1), others = records(wins.slice(0, -1));
    const yes = six.slice(0, -1) + ', and you ' + (white ? 'lost' : 'won') + ' our last game.';
    const no = yes.replace(white ? 'lost' : 'won', white ? 'won' : 'lost');
    const expected = yes.replace(six.slice(0, -1), phrase.slice(0, -1));
    await surfaces(t, rec, others, 'review', [[yes, expected], [no, ''], [yes.slice(0, -1) + ' and I lost our previous game.', white ? '' : expected.slice(0, -1) + ' and I lost our previous game.']]);
    const ctx = lineContext(rec, { kind: 'review', ply: 4 }, { others });
    const prior = ctx.past.callbacks.games[0].rec;
    let reads = 0, value = prior.result;
    Object.defineProperty(prior, 'result', { get() { reads++; return value; } });
    const checked = scrubText(yes + ' ' + no, ctx);
    assert.equal(checked.text, expected);
    assert.equal(reads, 1);
    assert.ok(checked.checks.some(c => !c.ok && c.removedIndex === 0 && c.token.includes('our last game')));
    value = '1-0';
    assert.equal(scrubText(yes, ctx).text, '');
    assert.equal(reads, 2);
    // An inconsistent result is still one verdict for this entire pass.
    assert.equal(scrubText(no + ' ' + yes, ctx).text, '');
    assert.equal(reads, 3);
    const fresh = lineContext(rec, { kind: 'review', ply: 4 }, { others: records(wins.slice(0, -1)) });
    assert.equal(scrubText(yes, fresh).text, expected);
    assert.equal(scrubText(yes, ctx).text, '');
  });

  test(prefix + 'the origin of each participant is separate from the other', async t => {
    const prior = game(1, side, 'd4 h6 Bg5 hxg5', 'Bg5');
    const rec = game(2, side, 'd4 h6 Bg5');
    const pawn = white ? 'My' : 'Your', bishop = white ? 'your' : 'my';
    const text = pawn + ' h6-pawn started on h7, and last game that exact bishop on g5 was taken by that exact pawn, and ' + bishop + ' bishop started on c1.';
    await surfaces(t, rec, records([prior]), 'review', [[text, text], [text.replace('c1', 'h7'), ''], [text.replace('h7', 'c1'), '']]);
  });

  test(prefix + 'each king has a deadline and a separate receipt', async t => {
    const prior = game(1, side, 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6 d3 Nf6');
    const rec = game(2, white ? 'b' : 'w', 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 d6 Nc3 Nf6');
    const lead = 'Last game ' + (white ? 'you' : 'I') + ' castled by move four';
    const tail = (white ? 'my' : 'your') + ' king was uncastled by move five';
    const text = lead + ' and ' + tail + '.';
    const others = records([prior]);
    const checks = verifyText(text, lineContext(rec, { kind: 'review', ply: 10 }, { others })).checked;
    assert.ok(checks.some(c => c.ok && text.slice(...locate(text, c)) === tail));
    const three = lead + ' but not by move three.';
    await surfaces(t, rec, others, 'review', [[text, text], [text.replace('uncastled', 'castled'), ''],
      [text.replace('four', 'three'), ''], [three, three], [three.replace('three', 'five'), '']]);
  });

  test(prefix + 'a denied immediate reply and later capture require two witnesses', async t => {
    const rec = game(2, white ? 'b' : 'w', 'e4 e5');
    const lead = 'A piece went to a square with no defender and ' + (white ? 'I' : 'you') + ' did not take it immediately';
    const both = lead + ' but took it later.';
    const echo = " This has come up in earlier games as well, including last game's 2.Bg5.";
    for (const end of ['hxg5', 'a6 a4 hxg5', 'a6 Bf4']) {
      const others = records([game(1, side, 'd4 h6 Bg5 ' + end, 'Bg5')]);
      await surfaces(t, rec, others, 'review', [[both + echo, both + (end === 'a6 a4 hxg5' ? echo : '')],
        [lead + '.' + echo, lead + '.' + (end === 'hxg5' ? '' : echo)]]);
    }
  });
}

for (const format of ['full', 'compact']) for (const side of ['w', 'b']) {
  const prefix = format + ' human ' + side + ' ';
  const records = gs => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const white = side === 'w';
  const wins = Array.from({ length: 6 }, (_, i) => ({ ...game(i + 1, side, 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
  const lead = white ? 'Six for six' : "You're six for six";
  const rewritten = (white ? 'My' : 'Your') + ' winning streak continues';

  test(prefix + 'abbreviated deadlines follow the resolved player before or after a date', async t => {
    const prior = game(1, side, 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3 O-O');
    const current = game(2, white ? 'b' : 'w', 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 d6 Nc3 Nf6');
    const others = records([prior]);
    const ctx = lineContext(current, { kind: 'review', ply: 10 }, { others });
    const cases = [];
    for (const subject of ['I had castled', 'my king was castled', 'you had castled']) {
      const later = /^you/.test(subject) ? !white : white;
      for (const first of ['by move five ' + subject, subject + ' by move five']) {
        const text = 'Last game, ' + first + ', but not by move four.';
        const checks = verifyText(text, ctx).checked.filter(c => c.kind === 'earlier position');
        assert.deepEqual(checks.map(c => [text.slice(...locate(text, c)), c.ok]), [[first, true], ['not by move four', later]]);
        cases.push([text, later ? text : '']);
      }
    }
    const switched = 'Last game, by move five I had castled and you had castled by move five but not by move four.';
    cases.push([switched, white ? '' : switched]);
    await surfaces(t, current, others, 'review', cases);
  });

  test(prefix + 'win goals stay prospective and each historical total still needs evidence', async t => {
    const current = wins.at(-1), others = records(wins.slice(0, -1));
    const ctx = lineContext(current, { kind: 'review', ply: 4 }, { others });
    const material = 'The bishop ' + (white ? 'I' : 'you') + ' lost this game was undefended.';
    assert.equal(verifyText(material, ctx).checked.some(c => c.kind === 'which game' && /lost this game/i.test(c.token)), false);
    const goals = ['One more win and I get bragging rights.', 'I need one more win.', 'One more win for you would tie it.'];
    const suffix = ', and one more win would make it seven.';
    const text = lead + suffix;
    const checks = scrubText(text, ctx).checks.filter(c => c.kind === 'count');
    assert.deepEqual(checks.map(c => (rewritten + suffix).slice(...locate(rewritten + suffix, c))), [rewritten.split(' continues')[0]]);
    const actor = white ? 'I' : 'you';
    const opposite = white ? 'you' : 'I';
    const yes = ', and ' + actor + ' won this game.';
    const no = ', and ' + opposite + ' won this game.';
    await surfaces(t, current, others, 'review', [
      ...goals.map(s => [s, s, true]), [text, rewritten + suffix], [lead + yes, rewritten + yes], [lead + no, ''],
      [lead + ', and ' + actor + ' lost this game.', ''], [lead + ', and this game was a draw.', ''],
      [lead + ', and I need one more win, but ' + opposite + ' won this game.', ''],
      [lead + ', and ' + actor + ' have six wins.', ''],
    ]);
    const mixed = [...wins.slice(0, -1), { ...current, humanColor: current.aiColor, aiColor: current.humanColor }];
    const pair = white ? 'Five wins for me and one more win for you.' : 'Five wins for you and one more win for me.';
    await surfaces(t, mixed.at(-1), others, 'review', [[pair, pair], [pair.replace('one more', 'two more'), ''],
      [pair.replace('one more', 'six more'), ''], ['I need one more win, but ' + pair.toLowerCase(), 'I need one more win, but ' + pair.toLowerCase()],
      ['I need one more win, but ' + pair.toLowerCase().replace('five', 'four'), '']]);
  });

  test(prefix + 'same-ply resignation cannot supply a current winner to an earlier line', async t => {
    const current = { ...game(7, side, 'e4 e5 Nf3'), termination: white ? 'resignation' : 'resignation (AI)' };
    const others = records(wins);
    const suffix = ', and ' + (white ? 'I' : 'you') + ' won this game.';
    const seven = lead.replace(/six/gi, word => word === 'Six' ? 'Seven' : 'seven');
    const kind = white ? 'reaction' : 'move';
    const ctx = lineContext(current, { kind, ply: 3 }, { others });
    const input = lead + suffix;
    t.mock.method(deps, 'llmStream', async (_, opts, { onText }) => { onText(input); return { text: input, meta: {} }; });
    const parts = [];
    await runWithContext({ games: new Map(), saved: new Set() }, () =>
      new Game(structuredClone(current)).speak({ kind, ply: 3, verifyCtx: ctx, emit(e) {
        if (e.type === 'speech_part') parts.push(e.text);
      } }));
    assert.deepEqual(parts, []);
    current.transcript = [[kind, input], ['review', seven + suffix]].map(([kind, text]) => ({ kind, text, ply: 3, speaker: 'ai', verification: {} }));
    for (let i = 0; i < 2; i++) {
      delete current.verifiedWith;
      reverifyRecord(current, { others });
      assert.deepEqual(current.transcript.map(e => e.text), ['', rewritten + suffix]);
    }
  });
}

const browserStore = await import('../public/js/store.js');
for (const format of ['full', 'compact']) for (const side of ['w', 'b']) {
  const label = format + ' human ' + side + ' ';
  const prior = gs => format === 'compact' ? gs.map(compact) : structuredClone(gs);
  const wins = Array.from({ length: 6 }, (_, i) => ({ ...game(i + 1, side, 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
  const winner = side === 'w' ? 'I' : 'you', loser = side === 'w' ? 'you' : 'I';

  test(label + 'past win totals still count before a conjunction, while genuine goals get no receipt', async t => {
    const goal = 'One more win and I get bragging rights.';
    const future = 'I need one more win.';
    const pairs = [[goal, goal, true], [future, future, true]];
    for (const n of ['six', 'seven']) {
      for (const verb of ['racked up', 'picked up', 'banked']) {
        pairs.push([winner + ' ' + verb + ' ' + n + ' more wins and ' + loser + ' have none.', '']);
      }
    }
    const rec = wins.at(-1), others = prior(wins.slice(0, -1));
    await surfaces(t, rec, others, 'review', pairs);
    const exact = winner + ' picked up five more wins and ' + loser + ' have none.';
    await surfaces(t, wins[4], prior(wins.slice(0, 4)), 'review', [[exact, exact], [exact.replace('five', 'four'), '']]);
  });

  test(label + 'parallel scores require separate evidence even after a goal or streak', async t => {
    const owner = side === 'w' ? 'me' : 'you';
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const replacement = (side === 'w' ? 'My' : 'Your') + ' winning streak continues.';
    const goal = 'One more win and ' + winner + ' make it seven.';
    const tally = 'seven more wins for ' + owner + ' and ' + loser + ' still have none.';
    const rec = wins[5], others = prior(wins.slice(0, 5));
    const ctx = lineContext(rec, { kind: 'review', ply: 4 }, { others });
    const split = lead + '. ' + goal + ' Final tally: ' + tally;
    const kept = replacement + ' ' + goal;
    const { shown, withheld } = assignChecks(splitSentences(kept), scrubText(split, ctx));
    assert.deepEqual(shown.map(cs => cs.map(c => c.ok)), [[true], []]);
    assert.deepEqual(withheld.flat().map(c => [c.ok, c.removedIndex]), [[false, 0], [true, 0]]);
    const pairs = [[split, kept], ['One more win and ' + winner + ' will make it seven, but so far: ' + tally, ''],
      [lead + ', and one more win would make seven, but so far: ' + tally, '']];
    const below = [];
    for (const ending of ['have none', 'still have none', 'lost them all', 'never won once']) {
      for (const n of ['Six', 'Seven']) pairs.push([n + ' more wins, and ' + loser + ' ' + ending + '.', '']);
      const start = 'Final tally: five more wins for ' + owner + ' and ';
      const valid = start + loser + ' ' + ending + '.';
      below.push([valid, valid], [valid.replace('five', 'four'), ''], [start + winner + ' ' + ending + '.', '']);
    }
    await surfaces(t, rec, others, 'review', pairs);
    await surfaces(t, wins[4], prior(wins.slice(0, 4)), 'review', below);
  });

  test(label + 'each count keeps its local unit and player across seat changes and draws', async t => {
    const owner = side === 'w' ? 'me' : 'you';
    const split = wins.slice(0, 5).map((g, i) => i < 2
      ? { ...game(i + 1, g.aiColor, 'f3 e5 g4 Qh4#'), termination: 'checkmate' } : g);
    const cases = [];
    for (const ending of ['two', 'two wins', 'only two', 'exactly two wins']) {
      const text = 'Three wins for ' + owner + ', and ' + loser + ' still have ' + ending + '.';
      cases.push([text, text], [text.replace('two', 'three'), '']);
    }
    const joined = loser + ' still have only two wins and three losses.';
    cases.push([joined, joined], [joined.replace('three', 'two'), '']);
    const switched = 'Three wins for ' + owner + ', but as for losses, ' + loser + ' still have three.';
    cases.push([switched, switched], [switched.replace('three', 'two'), '']);
    await surfaces(t, split[4], prior(split.slice(0, 4)), 'review', cases);

    const drawn = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const start = 'Four wins for ' + owner + ', but as for draws, ' + loser;
    const draw = start + ' still have only one.';
    const losses = start + ' have one, and ' + loser + ' have four losses.';
    await surfaces(t, wins[4], prior([drawn, ...wins.slice(1, 4)]), 'review', [
      [draw, draw], [draw.replace('one', 'none'), ''], [losses, losses], [losses.replace('four', 'five'), ''],
    ]);
  });

  test(label + 'modifiers keep the coordinated player until the next explicit subject', async t => {
    const split = wins.slice(0, 5).map((g, i) => i < 2
      ? { ...game(i + 1, g.aiColor, 'f3 e5 g4 Qh4#'), termination: 'checkmate' } : g);
    const [won, lost] = side === 'w' ? ['two', 'three'] : ['three', 'two'];
    const start = 'You have ' + won + ' wins and ';
    const cases = [];
    for (const modifier of ['only', 'just', 'exactly', 'a total of', 'you have only', 'I have just']) {
      const switched = modifier.startsWith('I ');
      const prefix = start + modifier + ' ';
      const valid = prefix + (switched ? won : lost) + ' losses.';
      cases.push([valid, valid], [prefix + (switched ? lost : won) + ' losses.', '']);
    }
    const goal = 'One more win and you get the prize, but you still have ' + won + ' wins and just ';
    cases.push([goal + lost + ' losses.', goal + lost + ' losses.'], [goal + won + ' losses.', '']);
    const explicit = start + 'only ' + won + ' losses for me.';
    cases.push([explicit, explicit], [explicit.replace('for me', 'for you'), '']);
    await surfaces(t, split[4], prior(split.slice(0, 4)), 'review', cases);
  });

  test(label + 'a material loss or draw offer never borrows a game result', async t => {
    const capture = { ...game(1, side, 'd4 h6 Bg5 hxg5 e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#'),
      result: '1-0', termination: 'checkmate' };
    for (const rec of [capture, wins[0]]) {
      const humanWon = rec === capture ? side === 'w' : side === 'b';
      const text = humanWon ? 'You have one win and no losses.' : 'You have no wins and one loss.';
      const wrong = humanWon ? 'You suffered one loss.' : 'You suffered zero losses.';
      const unrelated = ['There was no loss of material.', 'You suffered no loss of tempo.',
        'I suffered one loss of material.', 'No material was lost.', 'There were no draw offers this game.'];
      await surfaces(t, rec, [], 'review', [...unrelated.map(s => [s, s, true]), [text, text], [wrong, '']]);
    }
    const drawn = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const draw = 'One draw and no draw offers.';
    const ctx = lineContext(drawn, { kind: 'review', ply: drawn.moves.length }, { others: [] });
    assert.deepEqual(scrubText(draw, ctx).checks.map(c => c.token), ['One draw']);
    await surfaces(t, drawn, [], 'review', [[draw, draw], ['No draws.', ''], ['One draw.', 'One draw.'],
      ['There were no draw offers this game.', 'There were no draw offers this game.', true],
      ['As for draws, we have none.', '']]);
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const replacement = (side === 'w' ? 'My' : 'Your') + ' winning streak continues';
    const suffix = ', but as for draw offers, ' + winner + ' have none.';
    const streakCtx = lineContext(wins[5], { kind: 'review', ply: 4 }, { others: prior(wins.slice(0, 5)) });
    assert.deepEqual(scrubText(lead + suffix, streakCtx).checks.map(c => c.token), [replacement.split(' continues')[0]]);
    await surfaces(t, wins[5], prior(wins.slice(0, 5)), 'review', [[lead + suffix, replacement + suffix],
      [lead + ', but ' + loser + ' have no wins and only six losses.', '']]);
  });

  test(label + 'reward goals and unrelated nouns receive no borrowed score receipts', async t => {
    const owner = side === 'w' ? 'me' : 'you';
    const start = 'Five wins for ' + owner + ', ';
    const others = prior(wins.slice(0, 4));
    const ctx = lineContext(wins[4], { kind: 'review', ply: 4 }, { others });
    const cases = [];
    for (const subject of [winner, loser]) {
      const text = start + 'and of the two bishops ' + subject + ' still have two.';
      assert.deepEqual(scrubText(text, ctx).checks.map(c => c.token), ['Five wins for ' + owner]);
      cases.push([text, text]);
    }
    const loss = 'but as for losses, ' + winner + ' have none.';
    cases.push([start + loss, start + loss], [start + loss.replace('none', 'five'), ''],
      [start + 'but as for losses, ' + loser + ' have none.', '']);
    const goal = 'One more win and ' + winner + ' ';
    for (const reward of ['win the match', 'win the title', 'get the prize', 'get the trophy', 'take the lead']) {
      const text = goal + reward + '.';
      cases.push([text, text, true]);
    }
    const combined = goal + 'get the prize, but ' + winner + ' already have five wins.';
    cases.push([combined, combined], [combined.replace('five', 'four'), '']);
    await surfaces(t, wins[4], others, 'review', cases);

    const lead = (side === 'w' ? 'Six for six' : "You're six for six") + ', ';
    const replacement = (side === 'w' ? 'My' : 'Your') + ' winning streak continues, ';
    const condition = 'and one more win and ' + winner + ' get the prize.';
    await surfaces(t, wins[5], prior(wins.slice(0, 5)), 'review', [
      [lead + loss, replacement + loss], [lead + loss.replace('none', 'six'), ''],
      [lead + condition, replacement + condition], [lead + condition + ' ' + loser + ' have six losses.', replacement + condition],
      ['Six straight losses for ' + (side === 'w' ? 'you' : 'me') + '.', ''],
    ]);
  });

  test(label + 'a conditional win goal has no historical receipt, including after a streak rewrite', async t => {
    const rec = wins.at(-1), others = prior(wins.slice(0, -1));
    const ctx = lineContext(rec, { kind: 'review', ply: 4 }, { others });
    const subject = side === 'w' ? 'I' : 'you';
    const contracted = side === 'w' ? "I'm" : "you're";
    const goals = [
      'One more win.', 'One more win and we are even.',
      'One more win and ' + subject + ' make it seven.',
      'One more win and ' + subject + ' will make it seven.',
      'One more win and ' + subject + '’ll make it seven.',
      'One more win and ' + contracted + ' the champion.',
      'One more win, and ' + subject + ' claim the crown.',
    ];
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const replacement = (side === 'w' ? 'My' : 'Your') + ' winning streak continues';
    const pairs = goals.map(s => [s, s, true]);
    for (const ending of [contracted + ' at seven.', subject + ' make it seven.']) {
      const suffix = ', and one more win and ' + ending;
      const input = lead + suffix, expected = replacement + suffix;
      const { shown } = assignChecks([expected], scrubText(input, ctx));
      assert.deepEqual(shown[0].map(c => expected.slice(...locate(expected, c))), [replacement.split(' continues')[0]]);
      pairs.push([input, expected]);
    }
    pairs.push(['Six more wins and you have none.', ''],
      ['I need one more win, and ' + winner + ' racked up seven more wins and ' + loser + ' have none.', ''],
      [lead + ', and one more win and we celebrate, but ' + winner + ' picked up six more wins.', '']);
    await surfaces(t, rec, others, 'review', pairs);

    const earned = 'One more win and we celebrate, but ' + winner + ' picked up five more wins.';
    await surfaces(t, wins[4], prior(wins.slice(0, 4)), 'review', [[earned, earned], [earned.replace('five', 'four'), '']]);
  });

  test(label + 'square and relative pronoun belong to the material object, not the result', async t => {
    const rec = { ...game(2, side, 'd4 h6 Bg5 hxg5 e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#'), result: '1-0', termination: 'checkmate' };
    // White lost a bishop and won the game.
    const claims = ['', ' that', ' which'].map(link => 'Remember the bishop on g5' + link + ' ' + loser + ' lost this game.');
    claims.push('The bishop on g5 ' + winner + ' won this game did not save me.');
    const result = loser + ' won this game.';
    await surfaces(t, rec, prior(wins.slice(0, 1)), 'review', [
      ...claims.map(s => [s, s, true]), [result, result], [result.replace('won', 'lost'), ''],
    ]);
  });

  test(label + 'an object after lost, won or drew stays outside result receipts in either word order', async t => {
    // White loses a bishop, Black loses a pawn, and White wins.
    const games = Array.from({ length: 6 }, (_, i) => ({
      ...game(i + 1, side, 'd4 h6 Bg5 hxg5 e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#'), result: '1-0', termination: 'checkmate',
    }));
    const draw = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const lead = side === 'w' ? "You're six for six" : 'Six for six';
    const streak = (side === 'w' ? 'Your' : 'My') + ' winning streak';
    const others = prior(games.slice(0, 5));
    const ctx = lineContext(games[5], { kind: 'review', ply: 11 }, { others });
    const alone = [], following = [];
    for (const actor of ['I', 'you']) {
      const other = actor === 'I' ? 'you' : 'I';
      const clauses = ['lost more material than ' + other + ' did', 'lost less material', 'lost control of the center',
        'won back material', 'drew attention to the center', 'drew ' + (actor === 'I' ? 'you' : 'me') + ' into a trap'];
      for (const clause of clauses) {
        const predicate = actor + ' ' + clause;
        for (const text of ['This game, ' + predicate + '.', predicate + ' this game.']) alone.push([text, text, true]);
        const suffix = ', but this game ' + predicate + '.';
        const input = lead + suffix, expected = streak + ' continues' + suffix;
        const { shown } = assignChecks([expected], scrubText(input, ctx));
        assert.deepEqual(shown[0].map(c => expected.slice(...locate(expected, c))), [streak]);
        following.push([input, expected]);
      }
    }
    await surfaces(t, games[0], [], 'review', alone);
    await surfaces(t, draw, [], 'review', alone);
    await surfaces(t, games[5], others, 'review', following);
  });

  test(label + 'changing the resignation leaves races and material comparisons untouched', async t => {
    // White castles first and later trades a bishop for a pawn. Keep
    // these moves identical while changing which player resigns.
    const moves = 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6 d3 Nf6 Nc3 O-O Bxf7+ Rxf7';
    const white = side === 'w' ? 'you' : 'I';
    const beat = white + ' beat ' + (white === 'I' ? 'you' : 'me');
    const loss = (white === 'I' ? 'my' : 'your') + ' loss';
    const race = 'This game, ' + beat + ' to kingside castling';
    const material = 'Remember ' + loss + ' in material this game';
    for (const winningColor of ['w', 'b']) {
      const games = Array.from({ length: 6 }, (_, i) => ({
        ...game(i + 1, side, moves), result: winningColor === 'w' ? '1-0' : '0-1',
        termination: winningColor === side ? 'resignation (AI)' : 'resignation',
      }));
      const others = prior(games.slice(0, 5)), rec = games[5];
      const ctx = lineContext(rec, { kind: 'review', ply: rec.moves.length }, { others });
      const cases = [];
      for (const text of [race + '.', beat + ' to short castling this game.', beat + ' to move ten this game.',
        beat + ' to finally move ten this game.', material + '.',
        'This game, ' + loss + ' in material was obvious.']) {
        cases.push([text, text, true]);
      }
      const won = winningColor === 'w';
      for (const [text, token, ok] of [
        [race + ', but ' + white + ' won this game.', white + ' won this game', won],
        [material + ', even though ' + white + ' won by resignation this game.', white + ' won by resignation this game', won],
        ['Remember ' + loss + ' this game.', loss + ' this game', !won],
        ['This game, ' + beat + ' to secure a win.', 'This game, ' + beat, won],
        [beat + ' to take the lead this game.', beat, won],
      ]) {
        const checks = scrubText(text, ctx).checks;
        assert.deepEqual(checks.map(c => [text.slice(...locate(text, c)), c.ok]), [[token, ok]], text);
        cases.push([text, ok ? text : '']);
      }
      const lead = winningColor === side ? "You're six for six" : 'Six for six';
      const streak = (winningColor === side ? 'Your' : 'My') + ' winning streak';
      // A modifier may change the delivery, never the winning seat or
      // the extent of the result evidence. Keep the goal outside it.
      for (const purpose of ['earn a point', 'win the match', 'collect the prize', 'move into first place']) {
        for (const modifier of ['', 'finally ', 'at last ', 'just barely ', 'once again ']) {
          const action = ' to ' + modifier + purpose;
          for (const [token, tail] of [['This game, ' + beat, '.'], [beat, ' this game.']]) {
            const text = token + action + tail;
            const checks = scrubText(text, ctx).checks;
            assert.deepEqual(checks.map(c => [text.slice(...locate(text, c)), c.ok]), [[token, won]], text);
            if (modifier === 'finally ') cases.push([text, won ? text : '']);
          }
        }
      }
      for (const clause of ['this game ' + beat + ' to finally earn a point', beat + ' to eventually win the match this game']) {
        const suffix = ', and ' + clause + '.';
        const input = lead + suffix;
        const checks = scrubText(input, ctx).checks;
        assert.deepEqual(checks.map(c => c.ok), [true, won], input);
        cases.push([input, won ? streak + ' continues' + suffix : '']);
      }
      for (const clause of [race, material]) {
        const suffix = ', but ' + clause[0].toLowerCase() + clause.slice(1) + '.';
        const input = lead + suffix;
        assert.deepEqual(scrubText(input, ctx).checks.map(c => c.token), [streak], input);
        cases.push([input, streak + ' continues' + suffix]);
      }
      await surfaces(t, rec, others, 'review', cases);
    }
  });

  test(label + 'a purpose preserves the winner and each nested result owns its method', async t => {
    const draw = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const resignation = { ...game(1, side, 'e4 e5'), result: '1-0', termination: side === 'b' ? 'resignation' : 'resignation (AI)' };
    const owner = actor => actor === 'I' ? 'my' : 'your';
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const streak = (side === 'w' ? 'My' : 'Your') + ' winning streak continues';
    const mates = [], draws = [], following = [], nested = [];
    const ctx = lineContext(wins[1], { kind: 'review', ply: 4 }, { others: prior([resignation]) });
    for (const actor of [winner, loser]) {
      const beat = actor + ' beat ' + (actor === 'I' ? 'you' : 'me');
      const ok = actor === winner;
      for (const [predicate, purpose] of [['This game, ' + beat, ' to earn a point.'], [beat, ' to win the match this game.']]) {
        const text = predicate + purpose;
        assert.deepEqual(scrubText(text, ctx).checks.map(c => [text.slice(...locate(text, c)), c.ok]), [[predicate, ok]]);
        mates.push([text, ok ? text : '']);
        draws.push([text, '']);
      }
      const suffix = ', and one more win and ' + winner + ' get the prize, but this game ' + beat + ' to extend the streak.';
      following.push([lead + suffix, ok ? streak + suffix : '']);
    }
    for (const [current, past, currentOK, pastOK] of [
      [winner + ' won this game', owner(loser) + ' win by resignation last game', true, true],
      ['This game, ' + winner + ' won', owner(loser) + ' victory last game by resignation', true, true],
      ['This game, ' + winner + ' won by checkmate', owner(loser) + ' win by mate last game', true, false],
      ['This game, ' + winner + ' won by resignation', owner(loser) + ' win by resignation last game', false, true],
      ['This game, ' + loser + ' won', owner(winner) + ' win last game', false, false],
      ['This game, ' + winner + ' won', 'last game, ' + owner(loser) + ' win by resignation', true, true],
    ]) {
      const text = current + ' despite ' + past + '.';
      const checks = scrubText(text, ctx).checks;
      assert.deepEqual(checks.map(c => [text.slice(...locate(text, c)), c.ok]), [[current, currentOK], [past, pastOK]], text);
      nested.push([text, currentOK && pastOK ? text : '']);
    }
    const nestedLead = ', and this game ' + winner + ' won after ' + owner(winner) + ' win last game by ';
    following.push([lead + nestedLead + 'mate.', streak + nestedLead + 'mate.'], [lead + nestedLead + 'resignation.', '']);
    const repeated = 'This game, ' + winner + ' won in spite of ' + owner(loser) + ' draw by repetition last game.';
    await surfaces(t, wins[1], prior([draw]), 'review', [[repeated, repeated], [repeated.replace('repetition', 'stalemate'), '']]);
    await surfaces(t, wins[1], prior([resignation]), 'review', nested);
    await surfaces(t, wins[0], [], 'review', mates);
    await surfaces(t, draw, [], 'review', draws);
    await surfaces(t, wins[5], prior(wins.slice(0, 5)), 'review', following);
  });

  test(label + 'races and drawn-in pieces cannot borrow game results', async t => {
    // White castles first (ply 7 versus 12), then resigns.
    const games = Array.from({ length: 6 }, (_, i) => ({
      ...game(i + 1, side, 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6 d3 Nf6 Nc3 O-O a3 a6'),
      result: '0-1', termination: side === 'w' ? 'resignation' : 'resignation (AI)',
    }));
    const draw = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const others = prior(games.slice(0, 5));
    const ctx = lineContext(games[5], { kind: 'review', ply: 14 }, { others });
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const streak = (side === 'w' ? 'My' : 'Your') + ' winning streak';
    const goal = ', and one more win and ' + winner + ' get the trophy, but ';
    const plain = [], following = [], results = [], mates = [], draws = [];
    for (const actor of [winner, loser]) {
      const beat = actor + ' beat ' + (actor === 'I' ? 'you' : 'me');
      for (const phrase of [beat + ' to castling', beat + ' to the center', beat + ' to e4', actor + ' drew in my queen', actor + ' drew my queen in']) {
        for (const text of ['This game, ' + phrase + '.', phrase + ' this game.']) {
          plain.push([text, text, true]);
          const input = lead + goal + text;
          const expected = streak + ' continues' + goal + text;
          assert.deepEqual(scrubText(input, ctx).checks.map(c => c.token), [streak], input);
          following.push([input, expected]);
        }
      }
      const mixed = beat + ' to castling this game, but ' + winner + ' won this game by ';
      results.push([mixed + 'resignation.', mixed + 'resignation.'], [mixed + 'mate.', '']);
      const decisive = beat + ' hands down by mate this game.';
      mates.push([decisive, actor === winner ? decisive : ''], [beat + ' hands down by resignation this game.', '']);
      const drawn = actor + ' drew in spite of the attack this game';
      draws.push([drawn + '.', drawn + '.'], [drawn + ' by stalemate.', '']);
      mates.push([drawn + '.', '']);
    }
    await surfaces(t, games[0], [], 'review', [...plain, ...results]);
    await surfaces(t, draw, [], 'review', [...plain, ...draws]);
    await surfaces(t, wins[0], [], 'review', [...plain, ...mates]);
    await surfaces(t, games[5], others, 'review', following);
  });

  test(label + 'the opponent completes the result before a modifier in either date order', async t => {
    const draw = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const ctx = lineContext(wins[0], { kind: 'review', ply: 4 }, { others: [] });
    const mateCases = [], drawCases = [];
    for (const actor of [winner, loser]) {
      const beat = actor + ' beat ' + (actor === 'I' ? 'you' : 'me');
      for (const [base, suffix] of [
        ['This game, ' + beat, ' hands down.'], ['This game, ' + beat, ', hands down.'],
        ['This game ' + beat, ' fair and square.'], [beat + ' this game', ' fair and square.'],
        [beat, ' hands down this game.'], [beat, ', fair and square, this game.'],
        ['This game, ' + beat, ' without breaking a sweat.'],
        ['This game, ' + actor + ' won', ' in spite of the attack.'],
        [actor + ' won', ' despite the attack this game.'],
      ]) {
        const text = base + suffix;
        const ok = actor === winner;
        const { checks } = scrubText(text, ctx);
        assert.deepEqual(checks.map(c => [text.slice(...locate(text, c)), c.ok]), [[base, ok]], text);
        mateCases.push([text, ok ? text : '']);
        drawCases.push([text, '']);
      }
      const mixed = 'This game, ' + actor + ' drew attention to the center, but this game ' + actor;
      const drew = mixed + ' drew in spite of the attack.';
      const won = mixed + ' won despite the attack.';
      mateCases.push([drew, ''], [won, actor === winner ? won : '']);
      drawCases.push([drew, drew], [won, '']);
    }
    await surfaces(t, wins[0], [], 'review', mateCases);
    await surfaces(t, draw, [], 'review', drawCases);
  });

  test(label + 'a streak and reward cannot authorize a second winner or method', async t => {
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const streak = (side === 'w' ? 'My' : 'Your') + ' winning streak';
    const goal = ', and one more win and ' + winner + ' get the prize, but ';
    const beat = player => 'this game ' + player + ' beat ' + (player === 'I' ? 'you' : 'me');
    const others = prior(wins.slice(0, -1));
    const ctx = lineContext(wins[5], { kind: 'review', ply: 4 }, { others });
    const cases = [];
    for (const suffix of [' hands down.', ', fair and square.', ' hands down by mate.']) {
      const input = lead + goal + beat(winner) + suffix;
      const expected = streak + ' continues' + goal + beat(winner) + suffix;
      const { shown } = assignChecks([expected], scrubText(input, ctx));
      assert.deepEqual(shown[0].map(c => expected.slice(...locate(expected, c))), [streak, beat(winner)]);
      cases.push([input, expected], [lead + goal + beat(loser) + suffix, '']);
    }
    cases.push([lead + goal + beat(winner) + ' hands down by resignation.', '']);
    await surfaces(t, wins[5], others, 'review', cases);
  });

  test(label + 'only complete result predicates and verified methods receive evidence', async t => {
    const draw = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const ctx = lineContext(wins[0], { kind: 'review', ply: 4 }, { others: [] });
    const result = 'this game ' + loser + ' lost';
    const mixed = 'This game ' + winner + ' lost control of the center, but ' + result + ' despite the attack.';
    const { shown } = assignChecks([mixed], scrubText(mixed, ctx));
    assert.deepEqual(shown[0].map(c => mixed.slice(...locate(mixed, c))), [result]);
    const mate = loser + ' lost by mate this game.';
    const repetition = winner + ' drew by repetition this game.';
    const dateFirst = 'This game, ' + winner + ' drew because of threefold repetition.';
    await surfaces(t, wins[0], [], 'review', [[mixed, mixed], [mate, mate], [mate.replace('mate', 'resignation'), ''],
      [mixed.replace('but ' + result, 'but this game ' + winner + ' lost'), ''], [repetition, ''], [dateFirst, '']]);
    await surfaces(t, draw, [], 'review', [[mate, ''], [repetition, repetition], [dateFirst, dateFirst],
      [repetition.replace('repetition', 'mate'), '']]);
  });

  test(label + 'draw predicates survive explanations and stay separate from draw offers', async t => {
    const draw = { ...game(1, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const goal = 'One more win and ' + winner + ' get the prize.';
    const suffix = 'this game was a draw because of repetition.';
    const drawCases = [], mateCases = [];
    for (const ending of [' by repetition.', ' because of repetition.', ' due to threefold repetition.',
      ' despite the attack.', ', despite the attack.', ' too.', ', too!', '.']) {
      const text = 'This game was a draw' + ending;
      drawCases.push([text, text]);
      mateCases.push([text, '']);
    }
    const offer = 'This game was a draw offer.';
    drawCases.push([offer, offer, true], ['This game was a draw by stalemate.', '']);
    const material = 'This game ' + winner + ' lost no material.';
    mateCases.push([material, material, true], [offer, offer, true], [lead + ', but ' + suffix, ''],
      [lead + ', and one more win and ' + winner + ' get the prize, but ' + suffix, ''],
      [winner + ' won this game by stalemate.', '']);
    const split = lead + '. ' + goal + ' This game was a draw despite the attack.';
    const kept = (side === 'w' ? 'My' : 'Your') + ' winning streak continues. ' + goal;
    const others = prior(wins.slice(0, -1));
    const ctx = lineContext(wins[5], { kind: 'review', ply: 4 }, { others });
    const { shown, withheld } = assignChecks(splitSentences(kept), scrubText(split, ctx));
    assert.deepEqual(shown.map(cs => cs.map(c => c.ok)), [[true], []]);
    assert.deepEqual(withheld.flat().map(c => [c.token, c.ok]), [['This game was a draw', false]]);
    mateCases.push([split, kept]);
    await surfaces(t, draw, [], 'review', drawCases);
    await surfaces(t, wins[5], others, 'review', mateCases);
  });

  test(label + 'singular score receipts require both the result count and the stated denominator', async t => {
    const reversed = { ...game(1, wins[0].aiColor, 'f3 e5 g4 Qh4#'), termination: 'checkmate' };
    const draw = { ...game(2, side, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), result: '1/2-1/2', termination: 'threefold repetition' };
    const others = prior([reversed, draw, ...wins.slice(2, 4)]);
    const ctx = lineContext(wins[4], { kind: 'review', ply: 4 }, { others });
    const cases = [];
    for (const [actor, unit] of [[loser, 'win'], [winner, 'loss'], ['we', 'draw']]) {
      for (const denominator of ['in five games', 'out of five games', 'across five games']) {
        const token = 'one ' + unit + ' ' + denominator;
        const text = actor + ' have ' + token + ', and no draw offers.';
        const { shown } = assignChecks([text], scrubText(text, ctx));
        assert.deepEqual(shown[0].map(c => text.slice(...locate(text, c))), [token]);
        cases.push([text, text], [text.replace('five', 'four'), '']);
      }
    }
    const goal = 'One more win and ' + winner + ' win the match, but ';
    const actual = goal + loser + ' have one win out of five.';
    const owner = side === 'w' ? 'you' : 'me';
    const lateOwner = 'One win across five games for ' + owner + '.';
    cases.push([lateOwner, lateOwner], ['One win across five games for ' + (side === 'w' ? 'me' : 'you') + '.', ''],
      [actual, actual], [goal + winner + ' have one win out of five.', ''],
      ['Five games, one draw out of four.', ''], ['One draw out of five and one draw offer.', 'One draw out of five and one draw offer.']);
    await surfaces(t, wins[4], others, 'review', cases);
    await surfaces(t, wins[5], prior([reversed, draw, ...wins.slice(2, 5)]), 'review', [
      ['One draw out of six games.', ''], [loser + ' have one win across six games.', ''],
    ]);
  });

  test(label + 'date-first and subject-first results check the winner and method after a rewrite', async t => {
    const rec = wins.at(-1), others = prior(wins.slice(0, -1));
    const ctx = lineContext(rec, { kind: 'review', ply: 4 }, { others });
    const lead = side === 'w' ? 'Six for six' : "You're six for six";
    const replacement = (side === 'w' ? 'My' : 'Your') + ' winning streak continues';
    const pairs = [];
    for (const claim of [winner + ' won this game by checkmate', 'this game ' + winner + ' won by checkmate']) {
      const input = lead + ', and ' + claim + '.', expected = replacement + ', and ' + claim + '.';
      const { shown } = assignChecks([expected], scrubText(input, ctx));
      assert.ok(shown[0].some(c => c.ok && expected.slice(...locate(expected, c)) === claim));
      pairs.push([input, expected], [input.replace(winner + ' won', loser + ' won'), ''], [input.replace('checkmate', 'resignation'), '']);
    }
    await surfaces(t, rec, others, 'review', pairs);
  });

  test(label + 'answers remember when a same-ply resignation was known across storage and reload', async t => {
    const oldWindow = globalThis.window, values = new Map();
    globalThis.window = { localStorage: { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) } };
    t.after(() => { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow; });
    let answer;
    t.mock.method(deps, 'llmStream', async (_, opts, { onText }) => { onText(answer); return { text: answer, meta: {} }; });
    const others = prior(wins);
    const entries = r => r.transcript.filter(e => e.kind === 'answer');
    for (const aiResigned of [true, false]) {
      values.clear();
      const rec = { ...game(7, side, 'e4 e5'), status: 'active', termination: null, result: null, objectives: [] };
      const result = (aiResigned ? 'You' : 'I') + ' won this game.';
      const games = new Map(others.map(g => [g.id, g]));
      const parts = [];
      await runWithContext({ games, saved: new Set() }, async () => {
        const g = new Game(rec);
        const ask = () => g.ask('What happened?', e => { if (e.type === 'speech_part') parts.push(e.text); });
        answer = result;
        await ask();
        Object.assign(g.rec, { status: 'over', termination: aiResigned ? 'resignation (AI)' : 'resignation',
          result: (aiResigned ? side : rec.aiColor) === 'w' ? '1-0' : '0-1' });
        await ask();
      });
      assert.deepEqual(parts, [result]);
      browserStore.put(games.get(rec.id));
      const lite = JSON.parse(JSON.stringify(browserStore.forRequest(browserStore.get(rec.id), 'turn')));
      assert.deepEqual(entries(lite).map(e => e.resultKnown), [false, true]);
      browserStore.put(lite);
      const saved = browserStore.get(rec.id);
      const snapshot = structuredClone(entries(saved));
      assert.deepEqual(snapshot.map(e => e.text), ['', result]);
      for (let pass = 0; pass < 2; pass++) {
        delete saved.verifiedWith;
        reverifyRecord(saved, { others });
        assert.deepEqual(entries(saved), snapshot);
      }
      // Recheck unverified text too, so a previously withheld sentence
      // cannot mask a result leaking into the earlier answer.
      for (const legacy of [null, 'marked', 'unknown']) {
        const copy = structuredClone(saved);
        for (const e of entries(copy)) {
          e.text = result;
          e.verification = {};
          delete e.withheld;
          if (legacy) delete e.resultKnown;
        }
        if (legacy === 'marked') copy.transcript.splice(2, 0, { kind: 'gameover', speaker: 'ai', ply: 2, text: 'Well played.' });
        delete copy.verifiedWith;
        reverifyRecord(copy, { others });
        if (legacy === 'unknown') {
          assert.deepEqual(entries(copy).map(e => e.text), ['', '']);
          continue;
        }
        assert.deepEqual(entries(copy).map(e => e.text), ['', result]);
        const check = entries(copy)[1].verification.checks.find(c => c.kind === 'which game');
        assert.equal(result.slice(...locate(result, check)), result.slice(0, -1));
      }
    }
  });
}

for (const side of ['w', 'b']) for (const format of ['full', 'compact']) {
  const label = 'callback totals ' + side + ' ' + format + ': ';
  const other = side === 'w' ? 'b' : 'w';
  const prior = (...gs) => format === 'compact' ? gs.map(compact) : gs;
  const win = (i, color) => ({ ...game(i, color, color === 'w' ? 'f3 e5 g4 Qh4#' : 'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#'),
    termination: 'checkmate', result: color === 'w' ? '0-1' : '1-0' });

  test(label + 'checks each past clause after a goal or a verified replacement', async t => {
    const wins = Array.from({ length: 6 }, (_, i) => win(i + 1, i % 2 ? side : other));
    const current = wins.pop();
    const cases = [];
    for (const [lead, kept] of [['One more win and I make it seven', 'One more win and I make it seven'],
      ['Six straight wins', 'My winning streak continues']]) {
      const suffix = ', but you won zero games.';
      cases.push([lead + suffix, kept + suffix], [lead + ', but you won two games.', ''],
        [lead + ', but I won six games.', ''], [lead + ', but last game you easily beat me.', '']);
    }
    await surfaces(t, current, prior(...wins), 'review', cases);
    const two = 'One more win and I make it seven, but you won two games.';
    const humanWins = [win(1, side), win(2, other)].map(g => ({
      ...game(g.num, g.aiColor, g.moves.map(m => m.san).join(' ')), result: g.result, termination: 'checkmate',
    }));
    await surfaces(t, win(8, side), prior(...humanWins, ...[3, 4, 5, 6, 7].map(i => win(i, other))), 'review', [[two, two]]);
  });

  test(label + 'binds the winner, date and method despite intervening modifiers', async t => {
    const last = { ...game(1, other, 'e4 e5'), result: other === 'w' ? '0-1' : '1-0' };
    const current = win(2, side);
    const text = 'Last game I easily beat you by resignation.';
    const tail = 'I really beat you by checkmate this game.';
    const split = 'Two wins for me, one by resignation and one by checkmate.';
    await surfaces(t, current, prior(last), 'review', [[text, text], [tail, tail], [split, split],
      [text.replace('I easily beat you', 'you just beat me'), ''], [text.replace('resignation', 'checkmate'), ''],
      [tail.replace('this', 'last'), ''], [split.replace('checkmate', 'resignation'), '']]);
    const resigned = 'Last game you resigned.';
    paired(lineContext(current, { kind: 'review' }, { others: prior(last) }), [resigned], ['Last game I resigned.']);
    paired(lineContext(current, { kind: 'review' }, { others: prior(win(1, other)) }), [], [resigned, 'I resigned last game.']);
    delete last.termination;
    await surfaces(t, current, prior(last), 'review', [[text, ''], [tail, tail]]);
  });

  test(label + 'distinguishes a method split from an aggregate draw total', async t => {
    const repeat = (n, color) => ({ ...game(n, color, 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'),
      result: '1/2-1/2', termination: 'threefold repetition' });
    const stale = { ...game(2, side, 'd4 d6 Qd2 e5 a4 e4 Qf4 f5 h3 Be7 Qh2 Be6 Ra3 c5 Rg3 Qa5+ Nd2 Bh4 f3 Bb3 d5 e3 c4 f4'),
      result: '1/2-1/2', termination: 'stalemate' };
    const split = 'Two draws, one by repetition and one by stalemate.';
    const both = 'Two draws, both by repetition.';
    const verb = 'We drew both games by repetition.';
    for (const rec of [stale, repeat(2, side)]) {
      await surfaces(t, rec, prior(repeat(1, other)), 'review', [[split, rec === stale ? split : ''],
        [verb, rec === stale ? '' : verb], [both, rec === stale ? '' : both], ['Two draws, both by stalemate.', '']]);
    }
  });

  test(label + 'uses the tenth human move in each game, even if the opponent castled', async t => {
    const score = color => color === 'w'
      ? 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 Nc3 O-O a3 a6 h3 h6 b3 b6 Bb2 Bb7 Qe2'
      : 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 O-O d6 a3 a6 h3 h6 b3 b6 Bb2 Bb7 Qe2 Qe7';
    const earlier = [1, 2, 3, 4].map(i => game(i, i % 2 ? side : other, score(i % 2 ? side : other)));
    const current = game(5, side, score(side));
    const text = "Move ten, and I'm collecting on my opening bet: fifth game running, king still uncastled.";
    for (const kind of ['reaction', 'review']) await surfaces(t, current, prior(...earlier), kind,
      [[text, text], [text.replace('fifth', 'fourth'), ''], [text.replace('fifth', 'sixth'), ''], [text.replace('king', 'my king'), '']]);
    const opening = lineContext(current, { kind: side === 'b' ? 'move' : 'reaction', ply: 1 }, { others: prior(...earlier) });
    paired(opening, ['Four games, zero castles by move ten.'], ['Five games, zero castles by move ten.']);
    earlier[2] = game(3, side, score(other) + (side === 'b' ? ' Qe7' : ''));
    const fraction = "Three of our four games, you've hit move ten with your king still uncastled.";
    const together = 'Four games together, and in all four your king reached move ten without castling.';
    const castles = 'Four games, one castle by move ten.';
    const intro = lineContext(current, { kind: 'intro', ply: 0 }, { others: prior(...earlier) });
    paired(intro, [fraction, castles], [together, castles.replace('one castle', 'zero castles'), fraction.replace('Three', 'Two')]);
    const two = text.replace('fifth', 'second');
    await surfaces(t, current, prior(...earlier), 'review', [[text, ''], [two, two]]);
  });

  test(label + 'replays each graded threat and counts only verified defenses', async t => {
    const threat = (n, color, stops) => {
      const white = color === 'w';
      const g = game(n, color, (white ? 'e4 d5 ' : 'd4 e5 a3 ') + (stops ? white ? 'e5' : 'e4' : white ? 'a3' : 'a6'));
      const m = g.humanMoves.at(-1);
      m.aiThreatBefore = { san: white ? 'dxe4' : 'dxe5' };
      m.tags = [{ tag: 'parried_threat', detail: m.label + ' dealt with my threat of ' + m.aiThreatBefore.san }];
      return g;
    };
    const all = 'You stopped every serious threat across our games.';
    const most = 'Across our games you parried most of my serious threats.';
    const exact = 'You parried two of three serious threats across our games.';
    const passive = 'Two of three serious ones parried across our games.';
    const first = threat(1, other, true), last = threat(3, side, true);
    for (const stops of [true, false]) {
      const middle = threat(2, side, stops);
      await surfaces(t, last, prior(first, middle), 'review', [[most, most], [all, stops ? all : ''],
        [exact, stops ? '' : exact], [passive, stops ? '' : passive], [passive.replace('Two of three', '29 of 34'), '']]);
    }
    const forms = ['defused most', 'dealt with most', 'parried a majority', 'stopped more than half']
      .map(action => 'You ' + action + ' of my serious threats.');
    for (const wins of [0, 2, 3]) {
      const scores = [1, 2, 3, 4].map(n => threat(n, n % 2 ? other : side, n <= wins));
      const ctx = lineContext(scores.pop(), { kind: 'review', ply: side === 'w' ? 3 : 4 }, { others: prior(...scores) });
      paired(ctx, wins > 2 ? forms : [], wins > 2 ? forms.map(s => s.replace('You ', 'I ')) : forms);
    }
    delete first.humanMoves.at(-1).aiThreatBefore;
    delete first.humanMoves.at(-1).tags[0].detail;
    const lower = 'You stopped at least two serious threats across our games.';
    const upper = 'You stopped at most two serious threats across our games.';
    await surfaces(t, last, prior(first, threat(2, other, true)), 'review',
      [[most, most], [all, ''], [exact, ''], [lower, lower], [upper, '']]);
  });
}

for (const side of ['w', 'b']) test('gameover stream and reload use resignation only after emission ' + side, async t => {
  let text;
  t.mock.method(deps, 'llmStream', async (_, opts, { onText }) => { onText(text); return { text, meta: {} }; });
  for (const ai of [false, true]) {
    const rec = { ...game(1, side, 'e4 e5 Nf3'), status: 'active', result: null, termination: null };
    const good = (ai ? 'You' : 'I') + ' won this game by resignation.';
    text = good + ' ' + good.replace('resignation', 'checkmate');
    const parts = [];
    await runWithContext({ games: new Map(), saved: new Set() }, async () => {
      const g = new Game(rec);
      t.mock.method(g, 'review', async () => {});
      const emit = e => { if (e.type === 'speech_part') parts.push(e.text); };
      if (ai) await g.aiResign(emit);
      else await g.playResign(emit);
    });
    assert.equal(parts.join(' '), good);
    const before = lineContext(rec, { kind: side === 'w' ? 'reaction' : 'move', ply: 3 });
    assert.equal(scrubText(good, before).text, '');
    delete rec.verifiedWith;
    reverifyRecord(rec);
    assert.equal(rec.transcript.at(-1).text, good);
  }
});

for (const side of ['w', 'b']) {
  const late = 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 d6 Nc3 Nf6 a3 a6 h3 h6 b3 b6 Bb2 Bb7 Qe2 Qe7 O-O' + (side === 'b' ? ' O-O' : '');
  test('turn ten versus the present after a late castle ' + side, async t => {
    const current = game(2, side, late);
    const prior = game(1, side, late);
    const line = 'second game running, your king still uncastled.';
    const dated = 'Move ten, ' + line;
    for (const earlier of [prior, compact(prior)]) {
      const others = [earlier];
      const atTen = lineContext(current, { kind: 'reaction', ply: side === 'w' ? 19 : 20 }, { others });
      paired(atTen, [line, dated], ['Move eleven, ' + line]);
      const queen = side === 'w' ? 'Qe2' : 'Qe7';
      const now = 'On move ten you played ' + queen + ', and now, ' + line;
      const suffix = line.slice(0, -1) + ' at move ten.';
      const present = 'second game running, your king is still uncastled';
      const action = ', on move ten you played ' + queen + ' instead.';
      const trailing = present + ' at move ten.';
      await surfaces(t, current, others, 'reaction', [
        ['Now, ' + present + action, ''], [present + action, ''],
        [line.slice(0, -1) + action, ''], [trailing, trailing],
        ['At move ten, ' + present + '.', 'At move ten, ' + present + '.'],
        [present + ' at move eleven.', ''],
        ['On move ten, ' + present + ', even now.', ''],
        [present + ' at move ten, before you castled.', present + ' at move ten, before you castled.'],
      ]);
      await surfaces(t, current, others, 'reaction', [[line, ''], ['Move eleven, ' + line, ''], [dated, dated],
        [suffix, suffix], [now, ''], ['Move ten came and went, and now, ' + line, '']]);
      paired(lineContext(current, { kind: 'review', ply: current.moves.length }, { others }), [dated, suffix],
        [now, 'You played ' + queen + ' on move ten, and ' + line, suffix.replace('ten', 'eleven')]);
    }
  });

  test('tally owners follow the seat in each game ' + side, () => {
    const other = side === 'w' ? 'b' : 'w';
    const score = color => color === 'w'
      ? 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 Nc3 O-O a3 a6 h3 h6 b3 b6 Bb2 Bb7 Qe2 Qe7'
      : 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 O-O d6 a3 a6 h3 h6 b3 b6 Bb2 Bb7 Qe2 Qe7';
    const prior = [game(1, side, score(side)), game(2, other, score(other)), game(3, side, late),
      game(4, other, late), game(5, side, late)];
    const current = game(6, side, late);
    for (const others of [prior, prior.map(compact)]) {
      const intro = lineContext(current, { kind: 'intro', ply: 0 }, { others });
      const zero = 'Five games, zero castles by move ten';
      const two = 'Five games, two castles by move ten';
      paired(intro, [zero + '.', zero + ' for you.', two + ' for me.', 'For me, ' + two + '.'],
        [two + ' for you.', zero + ' for me.', 'For me, ' + zero + '.']);
      paired(intro, [two + ' on my side.', 'On my side, ' + two + '.', zero + ' on your side.'],
        [zero + ' on my side.', 'On my side, ' + zero + '.', two + ' on your side.', 'For me, ' + zero + ' for you.']);
    }
  });

  test('browser history keeps empty grades and never transfers a defense to the AI ' + side, async t => {
    const storage = new Map();
    globalThis.localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k), key: i => [...storage.keys()][i], get length() { return storage.size; } };
    t.after(() => { delete globalThis.localStorage; });
    const store = await import('../public/js/store.js');
    const prior = game(1, side, side === 'w' ? 'e4 d5 e5' : 'd4 e5 a3 e4');
    const h = prior.humanMoves.at(-1);
    h.tags = [{ tag: 'parried_threat', detail: h.label + ' dealt with my threat of ' + (side === 'w' ? 'dxe4' : 'dxe5') }];
    const rec = game(2, side, 'e4 e5');
    const wire = () => JSON.parse(JSON.stringify(store.history(rec.id)));
    const majority = "Across our games you've parried most of the serious threats I've made.";
    for (const saved of [prior, compact(prior)]) {
      store.put(saved);
      const others = wire();
      assert.deepEqual(others[0].humanMoves[0].tags, []);
      await surfaces(t, rec, others, 'review', [[majority, majority], ['I very easily parried one serious threat.', '']]);
      const ctx = lineContext(rec, { kind: 'review', ply: 2 }, { others });
      const count = 'parried one serious threat';
      const coordinated = 'You watched me closely and ' + count + '.';
      const inverted = 'Only once have you ' + count + '.';
      await surfaces(t, rec, others, 'review', [[coordinated, coordinated], [inverted, inverted],
        ['I watched you closely and ' + count + '.', ''], ['Not once have you ' + count + '.', '']]);
      for (const text of [coordinated, inverted]) {
        const check = scrubText(text, ctx).checks.find(c => c.kind === 'count');
        assert.equal(text.slice(...check.span), count);
        assert.equal(check.token, count);
      }
      paired(ctx, ['You saw me coming and', 'You attacked me first and then',
        'You kept me busy and', 'You first spotted and then',
        'I watched you closely but you', 'I never said you', 'I never said that you spotted and',
        'Only once have you spotted and', "You've already spotted and"]
        .map(s => s + ' answered one serious threat.'),
        ['I saw you coming and', 'I attacked you first and then', 'You watched me closely but I',
          'I kept you busy and', 'I first spotted and then', 'Never in any of our games have you',
          'You never said I', 'You never said that I spotted and', 'Never once have you',
          'Never have you', 'Not once have you spotted and', 'You have never spotted and',
          "You haven't spotted and", 'You never spotted and', 'Someone watched you closely and',
          'I caught you pinned and', 'You watched but someone reacted and']
          .map(s => s + ' answered one serious threat.'));
      paired(ctx, ['Across our games you watched me closely and parried most of the serious threats.'],
        ['Across our games I watched you closely and parried most of the serious threats.',
          'Across our games never have you parried most of the serious threats.']);
      // The observer cannot supply evidence for the embedded defender.
      for (const report of ['saw that', 'said']) {
        for (const predicate of ['both spotted', 'quickly read the position', 'understood the plan']) {
          const response = ' ' + predicate + ' and ' + count + '.';
          paired(ctx, ['I ' + report + ' you' + response, 'You ' + report + ' you' + response],
            ['You ' + report + ' I' + response, 'I ' + report + ' I' + response]);
        }
      }
      const nested = 'I saw that you both spotted and parried most of the serious threats.';
      await surfaces(t, rec, others, 'review', [[nested, nested],
        ['You saw that I both spotted and parried most of the serious threats.', '']]);
      paired(ctx, ['You read my plan and', 'I never said you read the position and',
        'You said I read the position but you', 'I waited, but you both noticed and',
        'I saw that you spotted that fork and', 'I saw you pinned my knight and',
        'You saw me trapped and'].map(prefix => prefix + ' ' + count + '.'),
        ['I read your plan and', 'I said you never read the position and',
          'I said you read the position but I', 'You waited, but I both noticed and',
          'You said Voss read the plan and', 'You saw the opponent read the plan and',
          'I saw you pinned and', 'I saw you trapped by the rook and', 'You said that someone spotted and', 'You said that I could see it and',
          'You saw that they both spotted and', 'You said I might spot it and', 'I said you might spot it and']
          .map(prefix => prefix + ' ' + count + '.'));
      // Neither a reporting subject nor its recipient is the defender.
      const response = lead => lead + ' ' + count + '.';
      for (const report of ['told me', 'assured him', 'explained to us', 'informed them']) {
        for (const marker of ['', ' that']) {
          const lead = 'You ' + report + marker;
          paired(ctx, [lead + ' you read the plan and', lead + ' Voss read it but you'].map(response),
            [lead + ' Voss read the plan and', lead + ' someone else both spotted and',
              lead + ' I read the plan and', lead + ' you never spotted and'].map(response));
        }
      }
      paired(ctx, ['I told her you read the plan and', 'I never told him that you noticed and',
        'You saw my knight and', 'You saw my pinned knight and', 'You noticed the discovered attack and',
        'You saw a forced move and', 'You saw my badly trapped rook and',
        'You showed me the pinned knight and', 'You told the coach you read the plan and'].map(response),
        ['I told her Voss read the plan and', 'You told me the other player spotted it and',
          'You saw my knight was pinned and', 'I saw your pinned knight and',
          'You never saw the discovered attack and', 'You saw my pinned knight but I'].map(response));
      // Omitting “that” cannot turn a third party's action into the
      // observer's object. A later explicit subject starts a new claim.
      for (const report of ['said', 'told me', 'explained to him']) {
        for (const marker of ['', ' that']) {
          const prefix = 'You ' + report + marker + ' ';
          paired(ctx, ['you fought back and', 'the other player withdrew but you']
            .map(s => response(prefix + s)),
            ['your opponent fought back and', 'the other player withdrew and',
              'a rival slept and', 'someone else won and', 'Voss retreated and',
              'your opponent fought back but I', 'you never fought back and']
              .map(s => response(prefix + s)));
        }
      }
      for (const topic of ['told me about the pin', 'warned me about the fork',
        'warned her of the threat', 'explained the plan to me',
        'showed me the bishop on the long diagonal', 'showed me the bishop on c4']) {
        paired(ctx, [response('You ' + topic + ' and')],
          [response('I ' + topic + ' and'), response('You never ' + topic + ' and')]);
      }
      for (const marker of ['', ' that']) {
        for (const action of ['spotted', 'read the plan', 'fought back']) {
          const report = actor => response('You knew' + marker + ' it was ' + actor + ' who ' + action + ' and');
          paired(ctx, [report('you'), response('I noticed' + marker + ' it was you who ' + action + ' and')],
            ['me', 'Voss', 'your opponent', 'someone else', 'not you', 'you and I'].map(report));
        }
      }
      paired(ctx, ['You saw it and', 'You saw it coming and', 'You saw the king and', 'You saw it was me who read it but you',
        'I never said it was you who spotted and', 'It was you who'].map(response),
        ['You saw it was you who never spotted and', 'You saw it was you who read it but I',
          'You saw it fall apart when Voss fought back and', 'You saw it was my turn and',
          'You saw the hanging knight was lost and', 'You knew it was me who'].map(response));
      for (const object of ['the hanging knight', 'a mating threat', 'the obvious threat',
        'my badly pinned bishop', 'the dangerous fork on c4']) {
        paired(ctx, [response('You noticed ' + object + ' and')],
          [response('I noticed ' + object + ' and'), response('You never noticed ' + object + ' and')]);
      }
      // The focused actor, not the object of a shared verb, parried.
      for (const marker of ['', ' that']) {
        for (const state of ['pinned', 'busy']) {
          const prefix = 'You knew' + marker + ' it was ';
          const shared = actor => response(prefix + actor + ' who kept you ' + state + ' and');
          paired(ctx, [response(prefix + 'you who kept me ' + state + ' and'),
            response(prefix + 'me who kept you ' + state + ' but you')],
            ['me', 'Voss', 'your opponent', 'someone else', 'you and I', 'not you'].map(shared));
        }
      }
      paired(ctx, ['You saw it immediately and', 'You saw it coming early and',
        'You noticed it right away and', 'You saw the threat in time and',
        'It was you, not me, who left me trapped and', 'You knew it was me who left you trapped but you spotted and',
        'I knew it was you who kept me busy and caught me pinned and'].map(response),
        ['I saw it immediately and', 'You never saw it coming early and',
          'You saw it happened immediately and', 'You noticed it was Voss who read the plan and',
          'It was me, not you, who kept you busy and', 'You knew it was you who left me trapped but I spotted and',
          'It was you who never kept me busy and', 'You saw it was Voss who left you trapped and',
          'It was your opponent who had you cornered and', 'I kept you busy and left you trapped and',
          'It was me who spotted it and had you cornered and'].map(response));
      // A finite embedded predicate binds its own subject, including
      // after verbs outside the reporting vocabulary and without “that”.
      for (const report of ['assumed', 'believed', 'insisted', 'reckoned', 'suspected']) {
        for (const marker of ['', ' that']) {
          const lead = actor => 'It was ' + actor + ' who ' + report + marker + ' ';
          paired(ctx, [lead('me') + 'you both spotted and', lead('me') + 'you had already read the plan and',
            lead('you') + 'I fought back but you', 'I ' + report + marker + ' you quickly fought back and'].map(response),
            [lead('you') + 'I both spotted and', lead('you') + 'I had already read the plan and',
              lead('me') + 'you fought back but I', lead('you') + 'you never spotted and',
              lead('you') + 'Voss both spotted and', lead('you') + 'someone else fought back and',
              lead('you') + 'I and you both spotted and', lead('you') + 'Voss and you both spotted and'].map(response));
        }
      }
      for (const pause of ['', ',']) {
        paired(ctx, ['When I attacked your king' + pause + ' you', 'After I moved' + pause + ' you both spotted and'].map(response),
          ['When you attacked my king' + pause + ' I', 'After you moved' + pause + ' I both spotted and'].map(response));
      }
      paired(ctx, ['It was you who kept me pinned and', 'It was you who left me rattled and',
        'I guessed you pinned my knight and'].map(response),
        ['It was me who kept you pinned and', 'It was me who left you rattled and',
          'It was you who assumed someone else might spot it and'].map(response));
      // Result states stay with the object, even inside a relative
      // clause. An embedded action can take its own direct object.
      for (const [verb, state] of [['got', 'boxed in'], ['found', 'outnumbered'],
        ['found', 'stranded'], ['caught', 'badly pinned by the rook'], ['left', 'completely rattled']]) {
        const object = verb + ' you ' + state;
        const inverse = verb + ' me ' + state;
        paired(ctx, ['You ' + inverse + ' and', 'I ' + object + ' but you',
          'It was you who ' + inverse + ' and'].map(response),
          ['I ' + object + ' and', 'You ' + inverse + ' but I', 'You never ' + inverse + ' and',
            ...['me', 'someone else', 'not you', 'Voss and you'].map(actor =>
              'You knew it was ' + actor + ' who ' + object + ' and')].map(response));
      }
      for (const marker of ['', ' that']) {
        paired(ctx, ['I knew' + marker + ' you boxed in my king and',
          'I found' + marker + ' you both spotted and'].map(response),
          ['You knew' + marker + ' I boxed in your king and',
            'You found' + marker + ' someone boxed in my king and'].map(response));
      }
      // A modifier after the object does not change the embedded
      // subject. The same applies to an action without an object.
      for (const marker of ['', ' that']) {
        const saw = 'I saw' + marker + ' you ';
        const inverse = 'You saw' + marker + ' I ';
        paired(ctx, ['advanced your pawn', 'advanced your pawn one square', 'pushed your pawn past mine',
          'pinned my knight twice', 'played well', 'counterattacked on the queenside']
          .map(action => response(saw + action + ' and')),
          ['advanced my pawn one square', 'pushed my pawn past yours', 'pinned your knight twice',
            'played well', 'counterattacked on the queenside'].map(action => response(inverse + action + ' and')));
        paired(ctx, [inverse + 'advanced my pawn one square but you',
          'I never saw' + marker + ' you advanced your pawn one square and'].map(response),
          [saw + 'advanced your pawn one square but I', saw + 'never advanced your pawn one square and',
            'You saw' + marker + ' someone else counterattacked on the queenside and'].map(response));
      }
      paired(ctx, ['You noticed me held out of play and', 'I noticed you held the file twice and',
        'I noticed you held out of play but you'].map(response),
        ['I noticed you held out of play and', 'Someone noticed you held out of play and',
          'You noticed I held the file twice and'].map(response));
      for (const state of ['pushed to the brink', 'attacked from all sides', 'pushed back into the corner',
        'pushed to the brink by the rook']) {
        paired(ctx, ['You saw me ' + state + ' and', 'I noticed you ' + state + ' but you'].map(response),
          ['I saw you ' + state + ' and', 'I never saw you ' + state + ' and',
            'You never saw me ' + state + ' and', 'You spotted me ' + state + ' but I'].map(response));
      }
      paired(ctx, ['I saw you pushed my pawn back and', 'I saw that you pushed my pawn back and',
        'You saw him pushed against the wall and'].map(response),
        ['You saw me pushed your pawn back and', 'You saw that I pushed your pawn back and',
          'Someone saw you pushed to the brink and'].map(response));
      for (const state of ['trapped near safety', 'trapped one square from safety',
        'pinned two squares from the king', 'isolated a file away from the rook',
        'blocked three ranks behind the pawn by the bishop']) {
        paired(ctx, ['You saw me ' + state + ' and', 'I found you ' + state + ' but you'].map(response),
          ['I saw you ', 'I never saw you ', 'Someone noticed you ', 'We spotted you ',
            'You never saw me '].map(lead => response(lead + state + ' and')));
      }
      for (const marker of ['', ' that']) {
        paired(ctx, ['moved one square', 'advanced two steps', 'pinned my knight twice',
          'advanced your pawn one square'].map(action => response('I saw' + marker + ' you ' + action + ' and')),
          ['moved one square', 'advanced my pawn one square']
            .map(action => response('You saw' + marker + ' I ' + action + ' and')));
      }
      for (const marker of ['', ' that']) {
        const saw = 'I saw' + marker + ' you ';
        const inverse = 'You saw' + marker + ' I ';
        paired(ctx, ['occupied a square in the center', 'controlled two squares with the pawn',
          'considered a move', 'selected one quiet move', 'claimed one central square', 'blocked a file', 'moved a square']
          .map(action => response(saw + action + ' and')),
          ['occupied a square in the center', 'controlled two squares', 'considered a move']
            .map(action => response(inverse + action + ' and')));
        paired(ctx, [response(inverse + 'occupied a square but you'),
          response('I never saw' + marker + ' you considered a move and')],
          [response(saw + 'never occupied a square and'), response(saw + 'considered one move but I'),
            saw + 'occupied a square and parried two serious threats.']);
      }
      paired(ctx, [response('You saw me trapped a square from safety and')],
        [response('I saw you trapped a square from safety and')]);
      for (const state of ['immobilized one square in front of the pawn',
        'immobilized one square in front of the pawn by the rook',
        'moved one square to the left by the rook',
        'paralyzed by the bishop two squares behind the pawn', 'restrained a file to the left of the king']) {
        paired(ctx, ['You saw me ' + state + ' and', 'I noticed you ' + state + ' but you'].map(response),
          ['I saw you ' + state + ' and', 'You never saw me ' + state + ' and',
            'I never spotted you ' + state + ' and', 'Someone saw you ' + state + ' and',
            'You saw me ' + state + ' but I'].map(response));
      }
      for (const marker of ['', ' that']) {
        paired(ctx, ['controlled a square in front of the pawn', 'moved one square forward',
          'immobilized my rook'].map(action => response('I saw' + marker + ' you ' + action + ' and')),
          ['controlled a square in front of the pawn', 'immobilized your rook']
            .map(action => response('You saw' + marker + ' I ' + action + ' and')));
      }
      // Moving an agent across a measured offset must not reassign the
      // coordinated defense. “Both” can quantify the pieces, too.
      for (const verb of ['attacked', 'protected']) {
        for (const [offset, agent] of [['one square away', 'by the rook'],
          ['two squares away from the king', 'by both rooks at once'],
          ['one square in front of the pawn', 'by the bishop alone']]) {
          for (const order of [offset + ' ' + agent, agent + ' ' + offset]) {
            const state = verb + ' ' + order;
            paired(ctx, ['You saw me ' + state + ' and', 'I saw you ' + state + ' but you'].map(response),
              ['I saw you ' + state + ' and', 'You saw me ' + state + ' but I',
                'You saw me ' + state + ' and never', 'You never saw me ' + state + ' and'].map(response));
          }
        }
        for (const marker of ['', ' that']) {
          const actions = ['my rook', 'two squares with the pawn by mine',
            'a square by moving the rook', 'a square near the pawn by the king'];
          paired(ctx, actions.map(obj => response('I saw' + marker + ' you ' + verb + ' ' + obj + ' and')),
            actions.map(obj => response('You saw' + marker + ' I ' + verb + ' ' + obj + ' and')));
        }
      }
      const defended = response('You saw me attacked one square away by your rook and');
      const unsupported = response('I saw you attacked one square away by my rook and');
      await surfaces(t, rec, others, 'review', [[defended, defended], [unsupported, '']]);
      for (const text of [defended, unsupported]) {
        const proofs = scrubText(text, ctx).checks.filter(c => c.kind === 'count');
        assert.equal(proofs.length, 1);
        assert.equal(text.slice(...proofs[0].span), count);
        assert.equal(proofs[0].ok, text === defended);
      }
      // The noun after “by” can vary without changing what the
      // preposition modifies. Compare a located target with an offset.
      for (const pieces of ['my rook', 'my two rooks', 'one of my rooks', 'both my active bishops',
        'each of my two remaining knights']) {
        const target = 'a square near the pawn by ' + pieces;
        const nested = 'I saw you vacated ' + target;
        const offset = 'one square away by ' + pieces;
        const line = lead => lead + ' ' + count + ' yourself.';
        paired(ctx, [line(nested + ' and'), response(nested + ' and'),
          line('I saw that you controlled ' + target + ' and'),
          line('I saw you attacked ' + target + ' and'),
          line('I saw you protected one square beside the bishop by ' + pieces + ' and'),
          line('You saw me attacked ' + offset.replace('my ', 'your ') + ' and'),
          line('I saw you attacked ' + offset + ' but you')],
          [line('I saw you attacked ' + offset + ' and'),
            response('I saw you attacked by ' + pieces + ' one square away and'),
            response('You saw I vacated ' + target + ' and'), response(nested + ' and never'),
            nested + ' and ' + count + ' myself.', nested + ' but I ' + count + ' myself.']);
      }
      const locatedTarget = 'I saw you vacated a square near the pawn by my two rooks and '
        + count + ' yourself.';
      await surfaces(t, rec, others, 'review', [[locatedTarget, locatedTarget]]);
      const targetChecks = scrubText(locatedTarget, ctx).checks;
      assert.equal(targetChecks.length, 1);
      assert.equal(locatedTarget.slice(...targetChecks[0].span), count);
      assert.equal(targetChecks[0].ok, true);
      // “Own” can modify the location of a defense. Read through the
      // modifiers to its noun, then check any independent defender cue.
      const locatedCount = 'You ' + count + ' on my own newly opened file.';
      const missing = lineContext(rec, { kind: 'review', ply: 2 }, { others: [] });
      for (const place of ['opened file', 'newly opened file', 'weakly defended back rank',
        'recently weakened flank', 'very poorly protected queenside', 'heavily guarded diagonal',
        'recently established forward camp']) {
        for (const possessor of ['my', 'your']) {
          const location = ' on ' + possessor + ' own ' + place;
          const active = 'You ' + count + location;
          const passive = 'One serious threat was parried by you' + location;
          paired(ctx, [active + '.', passive + '.', active + ' yourself.',
            active + ' all on your own.', active + ' while I defended on my own.'],
          [active + ' myself.', passive + ' on my own.', 'I ' + count + location + '.',
            'You parried two serious threats' + location + '.', 'One serious threat was parried by me' + location + '.']);
        }
      }
      const conflicting = 'You ' + count + ' on my own yesterday.';
      paired(ctx, ['You ' + count + ' on your own yesterday.', 'You ' + count + ' all on your own under pressure.'],
        [conflicting, 'You ' + count + ' all on my own under pressure.',
          'You ' + count + ' on my own quickly, then I opened the file.',
          'You ' + count + ' on my own quietly while I defended the back rank.',
          'You ' + count + ' on your own on my own.']);
      assert.equal(scrubText(locatedCount, missing).checks.find(c => c.kind === 'count').ok, false);
      await surfaces(t, rec, others, 'review', [[locatedCount, locatedCount], [conflicting, '']]);
      for (const text of [locatedCount, conflicting]) {
        const checks = scrubText(text, ctx).checks;
        assert.equal(checks.length, 1);
        assert.deepEqual(checks[0].span, [4, 30]);
        assert.equal(checks[0].ok, text === locatedCount);
      }
      // A time adjunct cannot turn a solo cue into a possessed move
      // or establish a missing passive agent. Keep the receipt local.
      const passiveCount = 'One serious threat was parried';
      // Possession of the location or turn group says nothing about who
      // defended. A duration after that noun must leave the count alone.
      for (const place of ['back rank', 'home rank', 'newly opened rook file', 'two central files',
        'first two moves', 'last 3 turns', 'sparsely guarded escape squares']) {
        for (const owner of ['my', 'your', 'my own', 'your own']) {
          const where = ' on ' + owner + ' ' + place;
          for (const time of ['', ' only two moves ago']) {
            const text = 'You ' + count + where + time + '.';
            const checks = scrubText(text, ctx).checks;
            assert.equal(checks.length, 1, text);
            assert.equal(checks[0].ok, true, text);
            assert.deepEqual(checks[0].span, [4, 30], text);
          }
          paired(ctx, ['I noticed that you ' + count + where + '.', passiveCount + ' by you' + where + '.'],
            [passiveCount + ' by me' + where + '.', passiveCount + where + ' all on your own.',
              'You ' + count + where + ' all on my own only two moves ago.']);
          assert.equal(scrubText(passiveCount + where + '.', missing).checks[0].ok, false);
        }
      }
      paired(ctx, ['You ' + count + ' on my own home rank while I played on my own.'],
        ['You ' + count + ' all on my own two moves ago on the back rank.',
          'You ' + count + ' on my own before you opened my rook file.',
          'You ' + count + ' on my own near the home rank.']);
      // An ordinal owns the entire group. For bare counts, distinguish
      // a time clause or reduced passive from a spatial complement.
      for (const place of ['first two ranks', 'two files', 'two central files']) {
        for (const tail of ['just after the exchange', 'right after the exchange', 'right before I castled',
          'from the very start', 'from the end of the game', 'from the end of the game on the board',
          'from the start of the rook endgame', 'from the beginning of the pawn ending',
          'from the end of the queen trade', 'from the start of the pawn storm',
          'from the start of the rook and pawn ending', 'from the start of the promotion race', 'from the very start of the minor piece ending',
          'from move one', 'left unguarded', 'left open only two moves ago']) {
          const where = ' on my own ' + place + ' ' + tail + '.';
          for (const [lead, ok] of [['You ' + count, true], [passiveCount + ' by you', true],
            ['I ' + count, false], ['You never ' + count, false], [passiveCount + ' by me', false]]) {
            const checks = scrubText(lead + where, ctx).checks;
            assert.equal(checks.length, 1, lead + where);
            assert.equal(checks[0].ok, ok, lead + where);
            if (lead.startsWith('You parried')) assert.deepEqual(checks[0].span, [4, 30]);
          }
        }
      }
      paired(ctx, ['You ' + count + ' on my own two files from the start of the pawn storm two moves ago.',
        passiveCount + ' by you on my own two files from the start of the queen trade all on your own.'],
        ['You ' + count + ' all on my own two squares from the end of the rook file two moves ago.',
          'You ' + count + ' on my own two files from the start of the queen trade all on my own.',
          passiveCount + ' on my own two files from the start of the queen trade all on your own.']);
      paired(ctx, ['You ' + count + ' on your own first two ranks right after the exchange.',
        'You ' + count + ' on my own first two ranks from my king.'],
      ['You ' + count + ' on my own first two ranks all on my own.',
        passiveCount + ' on my own first two ranks all on your own.']);
      for (const suffix of ['', ' a moment ago', ' almost two moves ago', ' right then']) {
        const distance = ' just one square from the far end of the board' + suffix + '.';
        const files = ' on my own two files from the beginning of the rook and pawn ';
        paired(ctx, ['You ' + count + ' all on your own' + distance,
          passiveCount + ' by you' + files + 'ending' + suffix + '.'],
        ['You ' + count + ' all on my own' + distance,
          passiveCount + ' by you all on my own' + distance,
          passiveCount + ' all on your own' + distance,
          'You ' + count + files + 'file' + suffix + '.']);
      }
      // An offset can follow a solo cue with or without a comma.
      // It neither supplies a passive agent nor changes who defended.
      for (const distance of ['two files to the left', 'two files left of my king',
        'two squares from your rook', 'two files from the edge of the board',
        'just two squares from the near end of the chess board', 'two squares from promotion',
        'just two squares from the far end of the board', 'one square from the end of my open file',
        'two squares from the beginning of the rook file', 'one square from the end of my pawn file',
        'two squares from the opposite end of the long diagonal', 'two squares from the end of your home rank',
        'two squares away', 'just one square away', 'two files over',
        'three squares to the left', 'one rank further back', '2 ranks higher', 'near e4']) {
        for (const join of [' ', ', ']) {
          for (const lead of [' on ', ' all on ']) {
            const tail = ' own' + join + distance + ' only two moves ago.';
            const mine = lead + 'my' + tail, yours = lead + 'your' + tail;
            for (const [phrase, ok] of [
              ['You ' + count + mine, false], ['You ' + count + yours, true],
              ['I noticed that you ' + count + mine, false], ['I ' + count + yours, false],
              [passiveCount + mine, false], [passiveCount + yours, false],
              [passiveCount + ' by you' + yours, true], [passiveCount + ' by you' + mine, false],
            ]) {
              const checks = scrubText(phrase, ctx).checks;
              assert.equal(checks.length, 1, phrase);
              assert.equal(checks[0].ok, ok, phrase);
              assert.equal(phrase.slice(...checks[0].span).toLowerCase(),
                phrase.startsWith(passiveCount) ? passiveCount.toLowerCase() : count, phrase);
            }
          }
        }
      }
      paired(ctx, [passiveCount + ' two squares away.',
        'You ' + count + ' on my own home rank two squares away.',
        'You ' + count + ' on my own two central files behind the rook.'],
      ['You ' + count + ' on my own home rank all on my own two squares away.',
        passiveCount + ' on your own two files over on my home rank.']);
      const targetLead = 'I saw you vacated a square near the pawn by both my rooks';
      for (const time of ['', ' only two moves ago', ', only two moves ago', ' exactly 2 moves earlier',
        ' only one move before I resigned', ' 3 turns after you castled', ' just before I resigned']) {
        const human = ' all on your own' + time + '.';
        const speaker = ' all on my own' + time + '.';
        paired(ctx, ['You ' + count + human, passiveCount + ' by you' + human,
          targetLead + ' and ' + count + human, 'I watched closely but you ' + count + human,
          'You ' + count + ' on my own newly opened file' + time + '.'],
        ['You ' + count + speaker, passiveCount + ' by you' + speaker,
          passiveCount + speaker, passiveCount + human, targetLead + ' and ' + count + speaker,
          'You watched closely but I ' + count + human, 'You never ' + count + human]);
      }
      paired(ctx, ['second move', 'twenty first move', '3rd turn', 'previous move']
        .map(turn => 'You ' + count + ' on my own ' + turn + '.'),
        ['You ' + count + ' on my own only 2 moves ago on your newly opened file.',
          'You ' + count + ' on my own newly opened file all on my own two moves ago.']);
      // The separate exclusivity claim fails without erasing the count evidence.
      const onlyMove = scrubText('You ' + count + ' on my own only legal move.', ctx);
      assert.equal(onlyMove.checks.find(c => c.kind === 'count').ok, true);
      assert.equal(onlyMove.checks.find(c => c.token === 'only legal move').ok, false);
      const timedDefense = passiveCount + ' all on my own only two moves ago.';
      const timedPlayer = 'You ' + count + ' all on your own only two moves ago.';
      await surfaces(t, rec, others, 'review', [[timedDefense, ''], [timedPlayer, timedPlayer]]);
      for (const text of [timedDefense, timedPlayer]) {
        const checks = scrubText(text, ctx).checks;
        assert.equal(checks.length, 1);
        assert.deepEqual(checks[0].span, text === timedDefense ? [0, 30] : [4, 30]);
        assert.equal(checks[0].ok, text === timedPlayer);
      }
      // Moving the agent across the offset leaves the observer in
      // charge of the parry. Explicit cues constrain that reading.
      for (const pieces of ['my rook', 'both my rooks', 'one of my rooks']) {
        for (const offset of ['two squares to your right', 'one square away']) {
          for (const tail of [offset + ' by ' + pieces, 'by ' + pieces + ' ' + offset]) {
            const observer = 'I saw you attacked ' + tail;
            const player = 'You saw me attacked ' + tail.replace('my ', 'your ').replace('your right', 'my right');
            for (const all of ['', 'all ']) {
              const own = (lead, who) => lead + ' ' + count + ' ' + all + 'on ' + who + ' own.';
              paired(ctx, [own(player + ' and', 'your'), own(observer + ' but you', 'your')],
                [response(observer + ' and'), own(observer + ' and', 'my'),
                  own(player + ' and', 'my'), own(player + ' and never', 'your'),
                  own(player + ' but I', 'your')]);
            }
          }
        }
      }
      paired(ctx, ['You ' + count + ' on my own back rank.', 'I played on my own but you ' + count + '.',
        'You ' + count + ' while I played on my own.', 'You, all on your own, ' + count + '.',
        'I saw you vacated a square near the pawn by both my rooks and ' + count + ' on your own.'],
        ['You ' + count + ' all on my own.', 'You ' + count + ' on my own and I attacked.',
          'On my own, you ' + count + '.', 'You ' + count + ' on your own myself.',
          'You ' + count + ' by yourself on my own.', 'You on my own ' + count + '.',
          'I saw you vacated a square near the pawn by both my rooks and ' + count + ' on my own.']);
      const solo = 'I saw you attacked two squares to your right by both my rooks and ' + count + ' on my own.';
      const soloInverse = 'You saw me attacked two squares to my right by both your rooks and ' + count + ' on your own.';
      await surfaces(t, rec, others, 'review', [[solo, ''], [soloInverse, soloInverse]]);
      for (const text of [solo, soloInverse]) {
        const [proof] = scrubText(text, ctx).checks;
        assert.equal(text.slice(...proof.span), count);
        assert.equal(proof.ok, text === soloInverse);
      }
      // Agent substitutions and word order leave the coordinated
      // defender unchanged. A reflexive must agree with that defender.
      for (const agent of ['my two rooks', 'both my rooks', 'both of my rooks', 'one of my rooks',
        'my remaining rook', 'my two bishops', 'my only remaining rook', 'my active rook',
        'the enemy queen', 'the two rooks', 'each of my rooks', 'either of my two remaining bishops']) {
        for (const order of ['one square away by ' + agent, 'by ' + agent + ' one square away']) {
          const seen = 'You saw me attacked ' + order.replace('my ', 'your ');
          const seeing = 'I saw you attacked ' + order;
          const line = (lead, suffix) => lead + ' ' + count + suffix + '.';
          paired(ctx, [response(seen + ' and'), line(seen + ' and', ' yourself'),
            line(seeing + ' but you', ' yourself')],
            [response(seeing + ' and'), line(seeing + ' and', ' myself'),
              line(seeing + ' and', ' yourself'), line(seen + ' and', ' myself'),
              line(seen + ' but I', ' yourself'), line(seen + ' and never', ' yourself')]);
        }
      }
      paired(ctx, [response('You yourself'), response('I saw it myself but you')],
        [response('You myself'), 'You ' + count + ' myself.', 'You ' + count + ' by myself.']);
      const plural = 'You saw me attacked one square away by your two rooks and ' + count + ' yourself.';
      const deniedPlural = 'I saw you attacked one square away by my two rooks and ' + count + ' myself.';
      await surfaces(t, rec, others, 'review', [[plural, plural], [deniedPlural, '']]);
      for (const text of [plural, deniedPlural]) {
        const checks = scrubText(text, ctx).checks;
        assert.equal(checks.length, 1);
        assert.equal(text.slice(...checks[0].span), count);
        assert.equal(checks[0].ok, text === plural);
      }
      // The same participle can describe a person or an action on
      // a target. A manner or a nested location supplies no agent.
      for (const action of ['vacated a square in the center by mistake',
        'occupied one square in the center by accident',
        'controlled a square behind the pawn by my king',
        'attacked a square on the diagonal by mistake',
        'protected one square next to the pawn by my king',
        'attacked the square by moving the knight']) {
        for (const marker of ['', ' that']) {
          const human = 'I saw' + marker + ' you ' + action;
          const speaker = 'You saw' + marker + ' I ' + action;
          paired(ctx, [response(human + ' and'), response(speaker + ' but you'),
            human + ' and ' + count + ' yourself.'],
            [response(speaker + ' and'), response(human + ' and never'),
              human + ' but I ' + count + ' myself.']);
        }
      }
      for (const verb of ['attacked', 'protected']) {
        for (const where of ['behind the pawn', 'near the pawn', 'next to the pawn']) {
          const state = 'You saw me ' + verb + ' one square ' + where + ' by your rook';
          paired(ctx, [response(state + ' and')], [response(state + ' but I')]);
        }
      }
      const mistake = 'I saw you vacated a square in the center by mistake and ' + count + ' yourself.';
      await surfaces(t, rec, others, 'review', [[mistake, mistake]]);
      const receipts = scrubText(mistake, ctx).checks;
      assert.equal(receipts.length, 1);
      assert.equal(mistake.slice(...receipts[0].span), count);
      assert.equal(receipts[0].ok, true);
      const targets = ['vacated a square in the center', 'vacated one central square',
        'picked a move', 'prepared a quiet move', 'discovered one move',
        'controlled a square with the pawn by mine', 'occupied a square near the pawn by the king',
        'controlled one square by advancing the pawn'];
      for (const marker of ['', ' that']) {
        const saw = 'I saw' + marker + ' you ';
        const inverse = 'You noticed' + marker + ' I ';
        paired(ctx, targets.map(action => response(saw + action + ' and')),
          targets.map(action => response(inverse + action + ' and')));
        paired(ctx, [response(inverse + 'picked a move but you'),
          response('I never saw' + marker + ' you vacated a square and')],
          [response(saw + 'never vacated a square and'),
            response(saw + 'controlled a square with the pawn by mine but I'),
            saw + 'picked a move and parried two serious threats.']);
      }
      for (const action of [targets[0], targets[5]]) {
        const text = response('I saw you ' + action + ' and');
        await surfaces(t, rec, others, 'review', [[text, text]]);
        const proof = scrubText(text, ctx).checks.filter(c => c.kind === 'count');
        assert.equal(proof.length, 1);
        assert.equal(text.slice(...proof[0].span), count);
        assert.equal(proof[0].ok, true);
      }
      const seen = response('You saw me immobilized one square in front of your pawn by your rook and');
      const seeing = response('I saw you immobilized one square in front of my pawn by my rook and');
      await surfaces(t, rec, others, 'review', [[seen, seen], [seeing, '']]);
      for (const line of [seen, seeing]) {
        const proof = scrubText(line, ctx).checks.find(c => c.kind === 'count');
        assert.equal(line.slice(...proof.span), count);
        assert.equal(proof.ok, line === seen);
      }
      const occupied = response('I saw you occupied a square in the center and');
      await surfaces(t, rec, others, 'review', [[occupied, occupied]]);
      const objectCheck = scrubText(occupied, ctx).checks.find(c => c.kind === 'count');
      assert.equal(occupied.slice(...objectCheck.span), count);
      assert.equal(objectCheck.ok, true);
      const measuredState = response('You saw me trapped one square from safety and');
      await surfaces(t, rec, others, 'review', [[measuredState, measuredState],
        [response('I saw you trapped one square from safety and'), '']]);
      const observedState = response('You saw me pushed to the brink and');
      const observer = response('I saw you pushed to the brink and');
      await surfaces(t, rec, others, 'review', [[observedState, observedState], [observer, '']]);
      for (const line of [observedState, observer]) {
        const receipt = scrubText(line, ctx).checks.find(c => c.kind === 'count');
        assert.equal(line.slice(...receipt.span), count);
        assert.equal(receipt.ok, line === observedState);
      }
      const advanced = response('I saw you advanced your pawn one square and');
      const reversed = response('You saw I advanced my pawn one square and');
      await surfaces(t, rec, others, 'review', [[advanced, advanced], [reversed, '']]);
      const actionCheck = scrubText(advanced, ctx).checks.find(c => c.kind === 'count');
      assert.equal(advanced.slice(...actionCheck.span), count);
      assert.equal(actionCheck.ok, true);

      // A location can also modify the state of a person being observed.
      for (const observer of ['saw', 'spotted', 'noticed']) {
        for (const state of ['pinned', 'pinned in place', 'badly trapped in the open',
          'boxed in by the rook', 'completely pinned on the far wing', 'stranded far beyond the pawn chain']) {
          const player = observer + ' me ' + state;
          const voss = observer + ' you ' + state;
          paired(ctx, ['You ' + player + ' and', 'I ' + voss + ' but you',
            'It was you who ' + player + ' and'].map(response),
            ['I ' + voss + ' and', 'You never ' + player + ' and', 'You ' + player + ' but I',
              'It was someone else who ' + voss + ' and'].map(response));
        }
        for (const marker of ['', ' that']) {
          const lead = observer + marker;
          paired(ctx, ['I ' + lead + ' you pinned my knight and',
            'I ' + lead + ' you boxed in my king and'].map(response),
            ['You ' + lead + ' I pinned your knight and', 'You ' + lead + ' I boxed in your king and',
              'I ' + lead + ' you never pinned my knight and'].map(response));
        }
      }
      paired(ctx, [response('You saw me pinned by the dark-squared bishop and')],
        ['You saw me pinned by the and', 'You spotted me pinned when someone attacked and',
          'I saw you pinned when someone attacked and'].map(response));
      const located = response('I saw you pinned in place and');
      const observed = response('You spotted me pinned and');
      await surfaces(t, rec, others, 'review', [[located, ''], [observed, observed]]);
      for (const sentence of [located, observed]) {
        const check = scrubText(sentence, ctx).checks.find(c => c.kind === 'count');
        assert.equal(sentence.slice(...check.span), count);
        assert.equal(check.ok, sentence === observed);
      }
      const boxed = response('I got you boxed in and');
      const boxInverse = response('You got me boxed in and');
      await surfaces(t, rec, others, 'review', [[boxed, ''], [boxInverse, boxInverse]]);
      for (const sentence of [boxed, boxInverse]) {
        const check = scrubText(sentence, ctx).checks.find(c => c.kind === 'count');
        assert.equal(sentence.slice(...check.span), count);
        assert.equal(check.ok, sentence === boxInverse);
      }
      const bound = response('It was you who assumed I both spotted and');
      const inverse = response('It was me who assumed you both spotted and');
      await surfaces(t, rec, others, 'review', [[bound, ''], [inverse, inverse]]);
      const focused = response('You knew it was me who kept you pinned and');
      const timely = response('You saw it coming early and');
      await surfaces(t, rec, others, 'review', [[focused, ''], [timely, timely]]);
      const receipt = scrubText(timely, ctx).checks.find(c => c.kind === 'count');
      assert.equal(timely.slice(...receipt.span), count);
      const cleft = response('You knew it was you who spotted and');
      await surfaces(t, rec, others, 'review', [[cleft, cleft], [cleft.replace('was you', 'was me'), '']]);
      const about = response('You told me about the pin and');
      const opponent = 'You said your opponent fought back and parried most of the serious threats.';
      await surfaces(t, rec, others, 'review', [[about, about], [opponent, ''],
        [opponent.replace('said', 'said that'), '']]);
      const object = response('You saw my pinned knight and');
      const report = 'You told me that you read the plan and parried most of the serious threats.';
      await surfaces(t, rec, others, 'review', [[object, object], [report, report],
        [report.replace('that you', 'that someone else'), ''], [report.replace('that you', 'Voss'), '']]);
      const method = 'You ' + count + ' by advancing your pawn.';
      const embedded = 'I saw that you ' + count + '.';
      const agent = 'One serious threat was parried this time by you.';
      await surfaces(t, rec, others, 'review', [[method, method], [embedded, embedded],
        ['You saw that I ' + count + '.', ''], [agent, agent], [agent.replace('by you', 'by me'), '']]);
      for (const suffix of ['by advancing your pawn', 'by yourself', 'on your own']) {
        const text = 'You ' + count + ' ' + suffix + '.';
        const check = scrubText(text, ctx).checks.find(c => c.kind === 'count');
        assert.equal(check.token, count);
        assert.equal(text.slice(...check.span), count);
      }
      paired(ctx, ['I know you', 'I never said that you', 'You and I noticed it, but you',
        'I saw you and you', 'You noticed it and then easily', 'I know you spotted and']
        .map(s => s + ' ' + count + '.'),
        ['You know I', 'You never said that I', 'You and I noticed it, but I',
          'I saw you and', 'You noticed it but never', 'You know I spotted and', 'Someone']
          .map(s => s + ' ' + count + '.'));
      paired(ctx, ['One serious threat was parried in the opening by you for me.',
        'One serious threat was parried for me this time by you.', 'You parried one serious threat by yourself.'],
        ['One serious threat was parried in the opening by me for you.',
          'One serious threat was parried for you this time by me.',
          'One serious threat was parried by you and Voss.', 'I parried one serious threat by advancing my pawn.']);
      const human = "You've now parried one serious threat.";
      const shared = "You've spotted and parried one serious threat.";
      const passive = 'One serious threat was parried for me by you.';
      await surfaces(t, rec, others, 'review', [
        [shared, shared], ["I've spotted and parried one serious threat.", ''],
        [passive, passive], ['One serious threat was parried for you by me.', ''],
      ]);
      paired(ctx, ['You saw my idea and easily parried one serious threat.',
        'I saw your idea and you easily parried one serious threat.',
        'You saw me and then parried one serious threat.',
        'You parried one serious threat for me.', 'One serious threat was parried by you for me.'],
        ['I saw your idea and easily parried one serious threat.',
          'You saw my idea and I easily parried one serious threat.',
          'I saw you and then parried one serious threat.',
          'I parried one serious threat for you.', 'One serious threat was parried by me for you.',
          'One serious threat was parried by you and me.', 'One serious threat was parried by someone.',
          'One serious threat was parried for you.', 'You and I parried one serious threat.']);
      await surfaces(t, rec, others, 'review', [[human, human], ["I've now parried one serious threat.", ''],
        ["I've already parried one serious threat.", '']]);
      paired(ctx, ["You've already parried one serious threat.", "One serious threat you've now parried."],
        ["One serious threat I've now parried.", 'One serious threat was easily parried by me.',
          'I, too, parried one serious threat.', 'I somehow parried one serious threat.']);
      paired(ctx, ['You easily parried one serious threat.', 'One serious threat was parried by you.'],
        ['I easily parried one serious threat.', 'One serious threat was parried by me.', 'I have also parried most of the serious threats.']);
    }
    for (const tags of [undefined, null, {}, [null], [{}]]) {
      const broken = structuredClone(prior);
      broken.humanMoves[0].tags = tags;
      store.put(broken);
      const others = wire();
      assert.equal(others[0].humanMoves[0].tags, undefined);
      paired(lineContext(rec, { kind: 'review', ply: 2 }, { others }), [], [majority]);
    }
  });
}

test('end speech reads prior records only for a callback and captures the result at emission', async () => {
  const { endPast } = await import('../server/callbacks.js');
  const rec = game(2, 'w', 'e4 e5');
  const ctx = lineContext(rec, { kind: 'gameover', ply: 2 });
  let reads = 0;
  ctx.past = endPast(rec, () => {
    reads++;
    return [compact(game(1, 'w', 'e4 e5'))];
  });
  const result = 'I won this game by resignation.';
  const past = 'I won last game by resignation.';
  assert.equal(scrubText('Good game. ' + result, ctx).text, 'Good game. ' + result);
  assert.equal(reads, 0);
  assert.equal(scrubText(past + ' Two wins for me.', ctx).text, past + ' Two wins for me.');
  assert.equal(reads, 1);
  rec.status = 'active';
  const before = lineContext(rec, { kind: 'move', ply: 2 });
  rec.status = 'over';
  assert.equal(scrubText(result, before).text, '');
});

test('one review shares verified scores and defenses without carrying evidence to a new pass', async t => {
  const prior = game(1, 'w', 'e4 d5 e5');
  const current = game(2, 'w', 'e4 e5');
  const tag = { tag: 'parried_threat', detail: '2.e5 dealt with my threat of dxe4' };
  prior.humanMoves.at(-1).tags = [tag];
  const ctx = lineContext(current, { kind: 'review', ply: 2 }, { others: [prior] });
  const majority = 'You parried most of my serious threats.';
  const review = { headline: majority, summary: majority, strengths: [{ text: 'Two wins for me.' }] };
  const moves = t.mock.method(Chess.prototype, 'move');
  checkReview(review, ctx);
  assert.equal(review.headline, majority);
  assert.equal(review.summary, majority);
  assert.equal(review.strengths[0].text, 'Two wins for me.');
  assert.equal(moves.mock.calls.filter(c => c.arguments[0] === 'd5').length, 1);
  tag.detail = '2.e5 dealt with my threat of Qh4';
  assert.equal(scrubText(majority, ctx).text, '');
  tag.detail = '2.e5 dealt with my threat of dxe4';
  assert.equal(scrubText(majority, ctx).text, majority);
  prior.humanColor = 'b';
  assert.equal(scrubText(majority, ctx).text, '');
  prior.humanColor = 'w';
  prior.moves.at(-1).ply = 9;
  assert.equal(scrubText(majority, ctx).text, '');
});

for (const color of ['w', 'b']) test('immediate result survives a pruned history without certifying the series ' + color, async t => {
  const rec = { ...game(6, color === 'w' ? 'b' : 'w', 'e4 e5'), result: color === 'w' ? '1-0' : '0-1' };
  const fourth = game(4, 'w', 'e4 e5');
  const fifth = { ...game(5, color, 'f3 e5 g4 Qh4#'), termination: 'checkmate' };
  const win = color === 'w' ? 'I beat you' : 'you beat me';
  const lose = color === 'w' ? 'you beat me' : 'I beat you';
  const plain = 'Last game ' + win + ' by checkmate.';
  const modified = plain.replace('beat', 'easily beat');
  for (const pack of [g => structuredClone(g), compact]) {
    const others = [fourth, fifth].map(pack);
    await surfaces(t, rec, others, 'intro', [[plain, plain], [modified, modified],
      [plain.replace(win, lose), ''], [modified.replace('checkmate', 'resignation'), ''], ['Two games, two wins for me.', '']]);
    // Imported numbers survive reordering and clocks that disagree.
    const later = { ...fifth, createdAt: '2027-01-01' };
    paired(lineContext(rec, { kind: 'intro', ply: 0 }, { others: [later, fourth].map(pack) }),
      [plain, modified], ['Two games, two wins for me.']);
    for (const bad of [[fourth], [fourth, fifth, { ...fifth, id: 'duplicate' }],
      [fourth, fifth, { ...later, id: 'laterDuplicate' }],
      [fourth, { ...fifth, result: '1-0' }], [fourth, { ...fifth, status: 'active' }]]) {
      paired(lineContext(rec, { kind: 'intro', ply: 0 }, { others: bad.map(pack) }), [], [plain, modified]);
    }
  }
});

for (const format of ['full', 'compact']) {
  const context = (current, ...prior) => lineContext(current, { kind: 'review', ply: current.moves.length },
    { others: format === 'compact' ? prior.map(compact) : prior });

  test(format + ' distinguishes pawn identity from capture geometry and checks the victim', () => {
    const score = 'e4 d5 a3 d4 Nc3 dxc3';
    const prior = game(1, 'w', score);
    const same = 'Last game the same pawn on c3 took your knight.';
    const pattern = 'Last game 3.Nc3 lost a knight to that same dxc3 capture.';
    paired(context(game(2, 'w', score), prior), [same, pattern], [pattern.replace('knight', 'rook')]);
    const other = context(game(2, 'w', 'e4 c5 d4 cxd4 Nc3 dxc3'), prior);
    paired(other, [pattern], [same, pattern.replace('dxc3', 'bxc3')]);
    const drift = context(game(2, 'w', score), game(1, 'w', 'd4 a6 Bh6 gxh6 Nf3 a5 Ng5 hxg5'));
    const file = 'Last game your knight landed on g5 in front of my g-pawn and I took it with hxg5.';
    paired(drift, [file], [file.replace('g-pawn', 'h-pawn')]);
  });

  test(format + ' dates the two seats separately and requires both named games', async () => {
    const current = game(3, 'w', 'e4 c5 a4');
    const old = game(2, 'b', 'e4 c5 a4 a5');
    const claim = 'a4 on move two, like your 2...a5 last game.';
    paired(context(current, old), [claim], [claim.replace('two', 'one')]);
    paired(context(current, game(2, 'w', 'e4 c5 a4 a5')), [], [claim]);
    const { scrubText } = await import('../server/verify.js');
    const echo = 'Game 1 and game 2 called.';
    for (const move of ['a4', 'b4']) {
      const ctx = context(current, game(1, 'w', 'd4 c5 ' + move), game(2, 'w', 'd4 d5 a4'));
      assert.equal(scrubText('2.a4 again? ' + echo, ctx).text.includes(echo), move === 'a4');
      assert.equal(scrubText(echo, ctx).text, '');
    }
  });

  test(format + ' attaches two different pawn captures to the repeated knight trip', async () => {
    const prior = game(1, 'b', 'e4 Nc6 a3 Nb4 axb4');
    const now = game(2, 'b', 'd4 Nc6 c3 Nb4');
    const { scrubText } = await import('../server/verify.js');
    const lead = 'Nb4, the exact square from last game, where I took it with 3.axb4.';
    const next = 'Different pawn this time, same free knight, because my c3 pawn attacks it.';
    const ctx = context(now, prior);
    assert.match(scrubText(lead + ' ' + next, ctx).text, /same knight target/);
    assert.equal(scrubText(lead + ' ' + next.replace('c3', 'a3'), ctx).text, lead);
    assert.equal(scrubText(next, ctx).text, '');
    const hop = 'The same knight hop to b4 cost you a piece last game.';
    const taken = 'Last game a knight of yours died on b4, with my a-pawn doing the honors.';
    paired(context(game(2, 'b', 'd4 Nc6 c3 Nb4 cxb4'), prior), [hop, taken],
      [hop.replace('b4', 'd4'), taken.replace('a-pawn', 'c-pawn')]);
  });
}

for (const format of ['compact', 'full']) {
  const records = (...gs) => format === 'compact' ? gs.map(compact) : gs;
  test(format + ' counts exposed victims once and requires an actual capture of each', () => {
    const bishop = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const knight = game(2, 'b', 'e4 Nc6 a3 Nb4 axb4');
    knight.humanMoves[1].tags = [{ tag: 'hung_piece', detail: '2...Nb4 left the knight on b4 en prise' }];
    knight.humanMoves[1].cpLoss = 350;
    const intro = (...games) => lineContext(game(3, 'w', 'e4'), { kind: 'intro', ply: 0 }, { others: records(...games) });
    const claim = "In every one of our two games you've left a piece hanging, a knight and a bishop, and I took every single one.";
    paired(intro(bishop, knight), [claim], [claim.replace('knight', 'rook'), claim.replace('a bishop', 'two bishops'),
      claim.replace('I took', 'you took'), claim.replace('every single one', 'none of them'),
      claim.replace('every single one', 'only one')]);
    const escaped = game(1, 'w', 'd4 h6 Bg5 a6 Bf4', 'Bg5');
    const quantity = words => claim.replace('I took every single one', words);
    const both = ['I took all two', 'I captured both of them', 'I took exactly two', 'I only took two',
      'I took only two', 'I took two of them', 'I took all of them'];
    const single = ['I only took one', 'I took only one', 'I took every one but one', 'I took every one except one',
      'I took all but one', 'I captured exactly one'];
    both.push('I took two out of two', 'I took two in total', 'I took two, one per game',
      'I took every single one, too', 'I took every one of the two', 'I managed to take just two');
    single.push('I captured one out of two', 'I took every one, except for one', 'I managed to take just one');
    paired(intro(bishop, knight), both.map(quantity), single.map(quantity));
    const wrong = ['I took two out of three', 'I took two out of one', 'I took two, two per game',
      'I took two of the three', 'I took all two except one', 'I took two and you lost one'];
    paired(intro(bishop, knight), [quantity('I took two and you lost two')], wrong.map(quantity));
    paired(intro(escaped, knight), [], ['I took one out of one', 'I took one, one per game'].map(quantity));
    paired(intro(escaped, knight), single.map(quantity), [claim, ...both.map(quantity)]);
    const four = 'In every one of our four games you left a piece hanging, two knights and two bishops, and I took all four.';
    const fourGames = lineContext(game(5, 'w', 'e4'), { kind: 'intro', ply: 0 }, { others: records(bishop, knight,
      { ...bishop, num: 3, id: 'game3', createdAt: new Date(3000).toISOString() },
      { ...knight, num: 4, id: 'game4', createdAt: new Date(4000).toISOString() }) });
    const took = words => four.replace('all four', words);
    paired(fourGames, ['four out of four', 'four in total', 'four, one per game', 'every single one, too',
      'every single one in those four games'].map(took),
      ['three out of four', 'four out of five', 'four, two per game', 'every one but one', 'every single one in those three games'].map(took));
    paired(fourGames, [four, four.replace('took all four', 'captured all four of them'), four.replace('all', 'exactly')],
      [four.replace('all four', 'all three'), four.replace('took all four', 'only took one')]);
    paired(intro(knight), [], [claim]);
  });
  test(format + ' distinguishes moving into capture from ignoring an existing attack', () => {
    const now = game(2, 'w', 'e4 e5 Nf3');
    const ctx = score => ({ ...lineContext(now, { kind: 'review', ply: 3 }, { others: records(game(1, 'w', score)) }),
      previous: 'You ignored the attack.' });
    const claim = 'This is the same leak that cost you the bishop on g5 last game.';
    assert.equal(verifyText(claim, ctx('d4 h6 Bg5 hxg5')).ok, false);
    assert.equal(verifyText(claim, ctx('d4 a6 Bg5 h6 a3 hxg5')).ok, true);
    paired(ctx('e4 e5 Ke2'), [], ['Your king walking into tactics is a repeat from earlier games.']);
  });
  test(format + ' rechecks a repeated capture across streamed speech and linked fields', async t => {
    const line = 'e4 d5 a3 d4 Nc3 dxc3';
    const s = 'Last game 3.Nc3 lost a knight to that same dxc3 capture.';
    await surfaces(t, game(2, 'w', line), records(game(1, 'w', line)), 'review',
      [[s, s], [s.replace('knight', 'bishop'), '']]);
  });
}

for (const format of ['compact', 'full']) {
  const earlier = (...gs) => format === 'compact' ? gs.map(compact) : gs;
  test(format + ' checks color and turn on both sides of a castling comparison', () => {
    const current = game(2, 'w', 'd4 d5 Kd2');
    const old = game(1, 'b', 'd4 d5 e4 Kd7');
    const ctx = lineContext(current, { kind: 'reaction', ply: 3 }, { others: earlier(old) });
    const claim = 'Last game 2...Kd7 gave up castling too, same move number, opposite color.';
    paired(ctx, [claim], [claim.replace('opposite', 'same')]);
    const later = lineContext(game(2, 'w', 'd4 d5 e4 e5 Kd2'), { kind: 'reaction', ply: 5 }, { others: earlier(old) });
    paired(later, [], [claim]);
  });

  test(format + ' distinguishes a last capture from a dated pawn departure', () => {
    const ctx = lineContext(game(2, 'w', 'e4 c5 d4 cxd4 Nc3 dxc3'), { kind: 'move', ply: 6 },
      { others: earlier(game(1, 'w', 'e4 e5')) });
    const s = 'That pawn left c7 on move one, and it just took a knight on c3.';
    assert.equal(verifyText(s, ctx).ok, true);
    for (const bad of [s.replace('c7', 'd7'), s.replace('one', 'two'), s.replace('knight', 'rook')]) {
      assert.equal(verifyText(bad, ctx).ok, false);
    }
  });

  test(format + ' elided streaks need a result and cannot count a future reply', async () => {
    const { scrubText } = await import('../server/verify.js');
    const win = n => ({ ...game(n, 'w', 'f3 e5 g4 Qh4#'), termination: 'checkmate' });
    const ctx = ply => lineContext(win(6), { kind: ply === 4 ? 'review' : 'reaction', ply },
      { others: earlier(...[1, 2, 3, 4, 5].map(win)) });
    const claim = "That's three straight games ending in checkmate you let in.";
    assert.equal(scrubText(claim, ctx(3)).text, 'The last two games ended in checkmate.');
    assert.equal(scrubText(claim, ctx(4)).text, claim);
    assert.equal(scrubText('Six straight.', ctx(3)).text, '');
    assert.equal(scrubText('Six straight.', ctx(4)).text, 'My winning streak continues.');
    assert.equal(scrubText('Seven straight.', ctx(4)).text, '');
  });
}

test('the final date qualifies the historical example, not the two current victims', () => {
  const past = game(1, 'w', 'e4 d5 Bb5+ c6 Ba6 bxa6', 'Ba6');
  const now = game(2, 'w', 'e4 h6 Nf3 d5 Ng5 hxg5 Qh5 Rxh5');
  const move = now.humanMoves[2];
  move.tags = [{ tag: 'hung_piece', detail: '3.Ng5 left the knight on g5 en prise' }];
  move.cpLoss = 350;
  const claim = "Your knight on g5 and your queen on h5 were both captured, and leaving pieces en prise is a pattern in every game we've played, including the bishop on a6 last game.";
  for (const record of [past, compact(past)]) {
    const ctx = lineContext(now, { kind: 'review', ply: 8 }, { others: [record] });
    paired(ctx, [claim], [claim.replace('h5', 'h4'), claim.replace('a6', 'b5')]);
    const stale = structuredClone(record);
    stale.humanMoves.at(-1).uci = 'f1a6';
    paired(lineContext(now, { kind: 'review', ply: 8 }, { others: [stale] }), [], [claim]);
    assert.equal(verifyText(claim, ctx).ok, true);
  }
});

for (const format of ['compact', 'full']) {
  const ctx = (now, past) => lineContext(now, { kind: 'review', ply: now.moves.length },
    { others: [format === 'compact' ? compact(past) : past] });
  test(format + ' early repeats and home pieces follow the human through seat changes', () => {
    const now = game(2, 'b', 'e4 Nf6 e5 Ng8');
    const old = game(1, 'w', 'Nf3 e5 Ng5');
    const claim = 'Moving the same piece twice while others sit at home is a recurring theme.';
    const check = 'Your knight on b8 and bishop on c8 still haven\'t moved, an old story by move two.';
    paired(ctx(now, old), [claim], ['Never ' + claim, 'My habit of ' + claim, claim.replace('twice', 'three times')]);
    const state = 'Your knight and bishop stayed home, and you reached move two uncastled yet again.';
    const development = line => verifyText(line, ctx(now, game(1, 'w', 'e4 e5 d4 d5'))).checked.find(c => c.kind === 'development');
    assert.ok(development(state).ok);
    assert.ok(!development(state.replace('Your', 'My')).ok);
    assert.ok(!development(state.replace('you reached', 'I reached')).ok);
    assert.ok(!development(state.replace('uncastled', 'castled')).ok);
    assert.ok(verifyText(check, ctx(now, old)).ok);
    assert.ok(!verifyText(check.replace('b8', 'g8'), ctx(now, old)).ok);
    assert.ok(!verifyText(claim, ctx(now, game(1, 'w', 'e4 e5 Bc4'))).ok);
  });

  test(format + ' the two ignored attacks must precede the two cited king moves', () => {
    const now = game(2, 'w', 'd4 a6 Bg5 h6 Kd2 hxg5');
    const old = game(1, 'w', 'd4 a6 Bg5 h6 Kd2 hxg5');
    const previous = '3.Kd2 let 3...hxg5 take your bishop, and last game 3.Kd2 let me play hxg5.';
    const line = 'Both times a king move ignored what I was threatening.';
    assert.ok(verifyText(line, { ...ctx(now, old), previous }).ok);
    assert.ok(!verifyText(line, { ...ctx(now, old), previous: previous.replace('play hxg5', 'play hxg4') }).ok);
    assert.ok(!verifyText(line, ctx(now, old)).ok);
  });
}

for (const format of ['compact', 'full']) {
  const ctx = (now, ...past) => lineContext(now, { kind: 'review', ply: now.moves.length },
    { others: format === 'compact' ? past.map(compact) : past });

  test(format + ' a dated knight comparison checks the mover, polarity and home count', () => {
    const pos = ctx(game(2, 'w', 'd4 d5 Nf3 e6 Ng5'), game(1, 'w', 'e4 e5 Nf3 d6 Ng5'));
    const line = 'Last game you played this exact knight hop to g5 with three minor pieces still at home.';
    paired(pos, [line, line.replace('you played', 'White played')], [line.replace('you played', 'Black played'),
      line.replace('you played', 'I played'), line.replace('played', 'never played'),
      line.replace('three', 'two'), line.replace('to g5', 'to h4')]);
    const actor = name => line.replace('you played', name);
    paired(pos, ['on your third move you played', 'on your 3rd move you played'].map(actor),
      ['on your fifth move you played', 'on my third move you played'].map(actor));
    paired(pos, ['White also played', 'Black never played', 'you played as White', 'on move three you played'].map(actor),
      ['Black also played', 'your opponent played', 'you played as Black', 'on move four you played', 'White never played'].map(actor));
    assert.ok(verifyText(line, pos).checked.some(c => c.token.includes('you played') && c.token.includes('at home')));
  });

  test(format + ' a repeated loss binds both owners and the dated pawn', () => {
    const pos = ctx(game(2, 'b', 'd4 Nc6 c3 Nb4 cxb4'), game(1, 'b', 'e4 Nc6 a3 Nb4 axb4'));
    const loss = 'The same knight hop to b4 cost you a piece last game.';
    const taken = 'Last game a knight of yours died on b4, with my a-pawn doing the honors.';
    const source = who => taken.replace('my a-pawn', who);
    paired(pos, ['my pawn from a3', 'my a-file pawn', 'my a-pawn, not my c-pawn,'].map(source),
      ['my pawn from c3', 'my c-file pawn', 'my c-pawn, not my a-pawn,'].map(source));
    const by = piece => loss.replace('a piece', 'a piece to ' + piece);
    paired(pos, [by('my pawn'), by('my a-pawn'), loss.replace('cost you', 'did not cost me')],
      [by('my rook'), by('your pawn'), by('my bishop'), by('my c-pawn')]);
    paired(pos, [loss, taken, loss.replace('a piece', 'your knight')], [loss.replace('a piece', 'my knight'),
      loss.replace('you', 'me'), loss.replace('cost', 'never cost'),
      taken.replace('yours', 'mine'), taken.replace('my a-', 'your a-'), taken.replace('a-pawn', 'c-pawn')]);
  });

  test(format + ' projected capture checks the legal suffix and polarity', () => {
    const prior = game(1, 'w', 'e4 d5 a3 d4 Nc3 dxc3');
    const offer = 'My d4 pawn takes it without check, same dxc3 as last game.';
    const pos = ctx(game(2, 'w', 'e4 c5 d4 cxd4 Nc3'), prior);
    paired(pos, [offer], [offer.replace('without', 'with'), offer.replace('same', 'not the same')]);
    const check = ctx(game(2, 'w', 'e4 c5 d4 cxd4 Nc3 a6 Kd2'), prior);
    const effect = value => offer.replace('without check', value);
    const neither = ['without check or mate', 'without giving check or mate', 'with neither check nor mate',
      'without checking or mating you'].map(effect);
    const onlyCheck = ['with check but not mate', 'giving check but no mate',
      'with check without giving mate', 'giving check without mate', 'with check without mating you',
      'with check, without mating you', 'with check but without giving mate',
      'without giving mate with check'].map(effect);
    const mates = ['with check and mate', 'and checkmates you'].map(effect);
    const mate = ctx(game(2, 'w', 'Nc3', undefined, '2r4k/8/8/8/3p4/3PP3/2PKP3/1NRQB3 w - - 0 1'), prior);
    paired(mate, mates, [...neither, ...onlyCheck]);
    paired(check, onlyCheck, [...neither, ...mates]);
    paired(pos, neither, [...onlyCheck, ...mates]);
    const quiet = ctx(game(2, 'w', 'e4 c5 d4 cxd4 Nc3 a6 Nf3'), prior);
    paired(quiet, neither, [...onlyCheck, ...mates]);
    paired(ctx(game(2, 'w', 'e4 c5 d4 cxd4 Nc3 a6 Kd2')), [], onlyCheck);
    paired(check, [effect('with check, not mate'), effect('with check but without mate')],
      [effect('without checking you'), effect('with mate'), effect('and gives no check')]);
    paired(pos, [effect('without checking you'), effect('without giving mate')],
      [effect('with mate'), effect('and checks you')]);
    paired(check, [offer.replace('without', 'with')], [offer, offer.replace('without', 'without giving'),
      offer.replace('without', 'with no')]);
  });

  test(format + ' a castling rook keeps its identity through a later capture', () => {
    const past = game(1, 'w', 'O-O-O Nf2 Nc5 Nxd1', undefined, '6k1/8/8/8/N7/7n/8/R3K3 w Q - 0 1');
    past.humanMoves[1].tags = [{ tag: 'hung_piece', detail: '2.Nc5 left the rook on d1 en prise' }];
    past.humanMoves[1].cpLoss = 350;
    const pos = ctx(game(2, 'w', 'd4 h6 Bg5 hxg5', 'Bg5'), past);
    const line = 'Leaving pieces en prise is a pattern in every game, including the rook on d1 last game taken by my knight.';
    const by = phrase => line.replace('taken by my knight', phrase);
    paired(pos, ['captured by my knight', 'that I took with my knight', 'which my knight took'].map(by),
      ['captured by my bishop', 'that I took with my bishop', 'which my bishop took',
        'that my bishop captured', 'which was never captured'].map(by));
    paired(pos, [line], [line.replace('my knight', 'my bishop'), line.replace('taken by my knight', 'that I never took')]);
  });

  test(format + ' the dated example and the universal quantifier are separate claims', () => {
    const past = game(2, 'w', 'e4 d5 Bb5+ c6 Ba6 bxa6', 'Ba6');
    const old = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const pos = ctx(game(3, 'w', 'd4 h6 Bg5 hxg5', 'Bg5'), old, past);
    const line = 'Leaving pieces en prise is a pattern in every game, including the bishop on a6 last game.';
    const extra = suffix => line.slice(0, -1) + ' ' + suffix + '.';
    paired(pos, [extra('taken by my pawn'), extra('on move three'), extra('that I took')],
      [extra('taken by your pawn'), extra('taken by my rook'), extra('on move two'), extra('that I never took')]);
    paired(pos, [line, line.replace('a6 last game', 'g5 two games ago')],
      [line.replace('last game', 'two games ago'), line.replace('every game', 'no game')]);
  });
}

for (const format of ['compact', 'full']) {
  const records = games => format === 'compact' ? games.map(compact) : games;

  test(format + ' defense rates and dated majorities use their own denominator', () => {
    const context = wins => {
      const games = Array.from({ length: 4 }, (_, i) => {
        const stopped = i < wins;
        const g = game(i + 1, 'w', stopped ? 'e4 d5 e5' : 'e4 d5 a3 dxe4');
        const move = g.humanMoves[1];
        move.tags = [{ tag: stopped ? 'parried_threat' : 'missed_threat', detail: move.label + ' dealt with my threat of dxe4' }];
        return g;
      });
      return lineContext(game(5, 'b', 'e4 e5'), { kind: 'review', ply: 2 }, { others: records(games) });
    };
    const rates = ['You thwarted most of my threats.', 'You handled the bulk of my threats.',
      'You fended off most of my threats.', 'You parried over half of my direct threats.',
      'More often than not, you stopped my threats.', 'You handled most of my serious threats.', 'You stopped the majority of my serious threats.',
      'You managed to parry most of my serious threats.', 'Most of my serious threats were successfully parried by you.',
      'You usually spot my threats.', 'You routinely stopped my serious threats.', "You've done this before too: when you see the threat, you usually parry it."];
    const zero = 'You never parried my serious threats.';
    paired(context(0), [zero], rates);
    paired(context(3), ['You parried most of my serious threats as White.'],
      ['You parried most of my serious threats as Black.', 'You never parry my direct threats.',
        'You usually parry my threats in game 1 but you always parry my threats in game 4.']);
    const linked = "That's a strength you've shown across our games, not a one-off.";
    for (const previous of ['', 'Good game.', 'The clock stopped.']) {
      assert.ok(!verifyText(linked, { ...context(3), previous }).ok);
    }
    paired(context(3), [...rates, 'You parried most of my serious threats two games ago.'],
      [zero, 'You parried most of my serious threats last game.', 'I usually parry your serious threats.']);
  });

  test(format + ' a future streak goal depends on a live run and the current seat', () => {
    const games = Array.from({ length: 5 }, (_, i) => ({
      ...game(i + 1, 'w', 'f3 e5 g4 Qh4#'), termination: 'checkmate',
    }));
    const intro = () => lineContext(game(6, 'b', 'e4 e5'), { kind: 'intro', ply: 0 }, { others: records(games) });
    const goal = "I've got White and a streak I fully intend to stretch to six.";
    paired(intro(), [goal], [goal.replace('White', 'Black'), goal.replace('six', 'five')]);
    games.pop();
    paired(intro(), [], [goal]);
  });
}

function defenseGame() {
  // Moving the king ends check, but does not save the queen. Each
  // subsequent pawn move really does remove the indicated capture.
  const g = game(1, 'b', 'e5 Ke6 exd6 a4 a3 h4', undefined, '8/4k3/3q4/p6p/1P2P1P1/8/P7/4K3 w - - 0 1');
  for (const [i, san] of ['exd6+', 'bxa5', 'gxh5'].entries()) {
    g.humanMoves[i].tags = [{ tag: 'parried_threat', detail: 'dealt with my threat of ' + san }];
  }
  return g;
}

for (const format of ['full', 'compact']) {
  const ctx = g => lineContext(game(2, 'w', 'e4'), { kind: 'review', ply: 1 },
    { others: [format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g] });
  test(format + ' mixed callbacks use the unique field link for the present predicate', () => {
    const g = defenseGame(), current = game(2, 'w', 'e4 Nf6 e5 Nd5');
    const others = [format === 'compact' ? compact(g) : g];
    const review = lineContext(current, { kind: 'review', ply: 4 }, { others });
    const link = { ply: 2, label: '1...Nf6', fenBefore: current.moves[1].fenBefore };
    const lead = 'Last game, you parried both threats after move one, and you also stopped the first threat with a4';
    for (const [end, atLink] of [['f6 is empty here', false], ['f6 is occupied here', true],
      ['my knight is on f6 now', true], ['my knight is on d5 now', false]]) {
      const text = lead + ', but ' + end + '.';
      const item = { summary: text, strengths: [{ text, refs: [link] }] };
      checkReview(item, review);
      assert.equal(item.summary, atLink ? '' : text);
      assert.equal(item.strengths[0]?.text || '', atLink ? text : '');
      const linked = verifyText(text, { ...review, reviewLinks: [link] });
      assert.equal(linked.ok, atLink);
      assert.ok(linked.checked.some(c => c.ok && c.record?.ply === 4 && c.record.game === 1));
      assert.ok(linked.checked.some(c => c.ply === 2 && c.ok === atLink && c.span[0] === text.indexOf(end)));
    }
    // A discourse subject, a stale link or a coincident ply from a
    // different score cannot supply a current-board link.
    for (const reviewLinks of [undefined, [link, { ply: 1 }], [{ ply: 9 }],
      [{ ...link, game: 1 }], [{ ...link, label: '1...e5' }], [{ ...link, fenBefore: g.startFen }]]) {
      const v = verifyText(lead + ', but f6 is empty here.', { ...review, reviewTurn: review.history[1], reviewLinks });
      assert.ok(v.checked.some(c => c.ply === 4 && c.kind === 'consequence' && c.ok), JSON.stringify(v.checked));
    }
  });
  test(format + ' historical square evidence follows a unique replay and its own seats', () => {
    const g = game(1, 'b', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6');
    const c = ctx(g);
    for (const [san, ply, from, to, piece] of [['1...c5', 2, 'c7', 'c5', 'pawn'],
      ['2...Nc6', 4, 'b8', 'c6', 'knight'], ['Nc6', 4, 'b8', 'c6', 'knight']]) {
      const lead = 'Last game, after ' + san + ', ';
      const yes = to + ' is occupied by your ' + piece;
      const text = lead + yes + ', while ' + from + ' is empty.';
      paired(c, [text, lead + to + ' is not empty.', lead + yes + ', but right now ' + to + ' is empty.'],
        [lead + to + ' is empty.', lead + from + ' is occupied.', lead + to + ' is occupied by my ' + piece + '.',
          lead + yes + ', but right now ' + to + ' is occupied.']);
      const proofs = verifyText(text, c).checked.filter(x => x.kind === 'consequence');
      assert.deepEqual(proofs.map(x => text.slice(...x.span)), [yes, from + ' is empty']);
      for (const check of proofs) {
        assert.equal(check.record.game, 1);
        assert.equal(check.record.ply, ply);
        assert.equal(check.ply, undefined);
      }
    }
    const twice = ctx(game(1, 'b', 'e4 Nc6 Nf3 Nb8 d4 Nc6'));
    for (const state of ['empty', 'occupied']) {
      const text = 'Last game, after Nc6, c6 is ' + state + '.';
      paired(twice, [], [text]);
      paired(ctx(game(1, 'b', 'e4 e5')), [], [text]);
    }
  });
  test(format + ' coordinated square claims share a proposed board until a switch', () => {
    const g = defenseGame();
    for (const [opening, push, from] of [['e4', 'e5', 'e7'], ['e4 c5', 'd4', 'd2']]) {
      const current = game(2, from === 'e7' ? 'w' : 'b', opening);
      const c = lineContext(current, { kind: 'review', ply: current.moves.length },
        { others: [format === 'compact' ? compact(g) : g] });
      const origin = current.moves.at(-1).fenAfter;
      const fen = new Chess(origin).move(push).after;
      const to = push + ' is occupied by my pawn';
      const vacated = from + ' is empty', duplicate = from + ' is occupied by my pawn';
      for (const lead of ['After ', 'Last game, you parried both threats after move one, but after ']) {
        const start = lead + push + ', ';
        for (const join of [' and ', ', and ', ', but ', ', ', ' while ', ', while ', ' whereas ', ', whereas ', ', and meanwhile ']) {
          const text = start + to + join + vacated + '.';
          const v = verifyText(text, c);
          assert.equal(v.ok, true, text);
          const checks = v.checked.filter(x => x.variation);
          assert.deepEqual(checks.map(x => text.slice(...x.span)),
            [(lead === 'After ' ? 'After ' : 'after ') + push + ', ' + to, vacated]);
          for (const check of checks) {
            assert.deepEqual(check.variation, { origin, moves: [push], fen });
            assert.equal(check.ply, undefined);
          }
          paired(c, [text, start + vacated + join + to + '.'],
            [start + to + join + duplicate + '.', start + duplicate + join + to + '.']);
        }
        paired(c, [start + to + ', while ' + from + ' is not occupied and e4 is occupied.'],
          [start + to + ', whereas ' + from + ' is not empty.', start + to + ', while ' + vacated + ' and e4 is empty.',
            start + to + ', but after another move, ' + vacated + '.']);
        paired(c, [start + to + ' and ' + from + ' is not occupied.',
          start + to + ', but right now ' + duplicate + '.'],
        [start + to + ' and ' + from + ' is not empty.',
          start + to + ', but right now ' + vacated + '.']);
      }
    }
    paired(ctx(g), ['After e5, e5 is occupied, but after c5, e5 is empty.'],
      ['After e5, e5 is occupied, but after c5, e5 is occupied.']);
  });
  test(format + ' a present cue resets every preceding board and carries through the next fact', () => {
    const g = game(1, 'b', 'e4 c5 Nf3 Nc6');
    const c = ctx(g);
    for (const cue of ['right now', 'right now,', 'here,', 'in the current position', 'at the moment,', 'currently,']) {
      for (const start of ['After 1...c5, c5 is occupied by my pawn', 'Last game, after 1...c5, c5 is occupied by your pawn']) {
        const lead = start + ', but ' + cue + ' ';
        const text = lead + 'c7 is occupied by my pawn while c5 is empty.';
        paired(c, [text], [lead + 'c7 is empty.', lead + 'c7 is occupied by your pawn.',
          lead + 'c7 is occupied and c5 is occupied.']);
        const claims = verifyText(text, c).checked.filter(x => x.kind === 'consequence' && !x.origin);
        const [first, ...rest] = claims;
        assert.ok(first.variation || first.record?.ply === 2);
        assert.deepEqual(rest.map(x => x.ply), [1, 1]);
        assert.ok(rest.every(x => !x.record && !x.variation && text.slice(...x.span) === x.token));
      }
    }
    const rec = game(2, 'w', 'e4 Nf6 e5 Nd5');
    const review = lineContext(rec, { kind: 'review', ply: 4 }, { others: [] });
    const link = { ply: 2, label: '1...Nf6' };
    for (const cue of ['right now', 'right now,', 'in the current position']) {
      const lead = 'After 1...Nf6, f6 is occupied, but ' + cue + ' f6 is ';
      for (const [links, ply, state, wrong] of [[[], 4, 'empty', 'occupied'], [[link], 2, 'occupied', 'empty']]) {
        const context = { ...review, reviewLinks: links };
        const v = verifyText(lead + state + '.', context);
        assert.ok(v.ok);
        assert.deepEqual(v.checked.filter(x => x.kind === 'consequence').map(x => x.ply), [2, ply]);
        assert.equal(verifyText(lead + wrong + '.', context).ok, false);
      }
    }
  });
  test(format + ' a conditional alternative starts again from the field board', () => {
    const c = ctx(defenseGame());
    const origin = c.history.at(-1).fenAfter;
    const start = 'Last game, you parried both threats after move one, but after 1...e5, e5 is occupied, but ';
    paired(c, ['Last game, you parried both threats after move one, but e7 is occupied.'],
      ['Last game, you parried both threats after move one, but e7 is empty.']);
    for (const choice of ['if I play 1...c5 instead, ', 'if I play c5 instead, ', 'if Black instead plays c5, ']) {
      const lead = start + choice;
      const text = lead + 'c7 is empty while c5 is occupied by my pawn and e7 is occupied.';
      paired(c, [text, lead + 'e7 is not empty.', lead + 'c7 is empty, but if I play e6 instead, c7 is occupied and e6 is occupied.',
        lead + 'c5 is occupied. Right now c5 is empty.'],
        [lead + 'c5 is empty.', lead + 'c7 is occupied.', lead + 'e7 is empty.',
          lead + 'c5 is occupied by your pawn.', lead + 'c7 is empty, but if I play e6 instead, c7 is empty.']);
      const checks = verifyText(text, c).checked.filter(x => x.variation);
      assert.deepEqual(checks.map(x => x.variation.moves), [['e5'], ['c5'], ['c5'], ['c5']]);
      for (const claim of checks.slice(1)) {
        assert.equal(claim.ply, undefined);
        assert.equal(text.slice(...claim.span), claim.token);
        assert.deepEqual(claim.variation, { origin, moves: ['c5'], fen: new Chess(origin).move('c5').after });
      }
    }
    const score = game(2, 'w', 'e4 e5 Nf3 Nc6');
    const review = lineContext(score, { kind: 'review', ply: 4 }, { others: [] });
    const link = { ply: 1, label: '1.e4' };
    for (const move of ['c5', '1...c5']) {
      const claim = 'If I play ' + move + ' instead, c5 is occupied and c7 is empty.';
      const linked = verifyText(claim, { ...review, reviewLinks: [link] });
      assert.ok(linked.ok, JSON.stringify(linked.checked));
      assert.deepEqual(linked.checked.filter(x => x.variation).map(x => x.variation.origin), [origin, origin]);
      assert.equal(verifyText(claim, review).ok, false);
    }
    for (const choice of ['if you play c5', 'if I play 2...c5', 'if I play 1.c5', 'if I play c4', 'if I play something else']) {
      for (const state of ['empty', 'occupied']) paired(c, [], [start + choice + ' instead, e7 is ' + state + '.']);
    }
  });
  test(format + ' a time modifier on the play verb keeps the consequent on the proposed board', () => {
    const g = defenseGame();
    const others = [format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g];
    for (const [score, actor, number, first, move, source] of [
      ['e4', 'I', '1...', 'e5', 'e6', 'e7'], ['e4 c5', 'you', '2.', 'd4', 'd3', 'd2'],
    ]) {
      const current = game(2, 'w', score);
      const c = lineContext(current, { kind: 'review', ply: current.moves.length }, { others });
      const origin = c.history.at(-1).fenAfter;
      const replay = new Chess(origin);
      const push = replay.move(move);
      const prior = 'Last game, you parried both threats after move one, but after ' + number + first + ', ' + first + ' is occupied, but ';
      for (const condition of [actor + ' play ' + number + move + ' now, ', actor + ' play ' + move + ' right now, then ',
        actor + ' now play ' + move + ', ', actor + ' play ' + move + ' here ', actor + ' play ' + move + ' now instead, ']) {
        const lead = prior + 'if ' + condition;
        const facts = [source, move, first].map(s => s + ' is ' + (replay.get(s) ? 'occupied' : 'empty'));
        const text = lead + facts.join(' and ') + '.';
        const result = verifyText(text, c);
        assert.ok(result.ok, text + JSON.stringify(result.checked));
        const assertions = result.checked.filter(x => x.variation);
        assert.deepEqual(assertions.map(x => x.variation.moves), [[first], [move], [move], [move]]);
        for (const proof of assertions.slice(1)) {
          assert.equal(proof.ply, undefined);
          assert.equal(text.slice(...proof.span), proof.token);
          assert.deepEqual(proof.variation, { origin, moves: [push.san], fen: replay.fen() });
        }
        for (const fact of facts) {
          const inverse = fact.replace(/occupied|empty/, x => x === 'empty' ? 'occupied' : 'empty');
          assert.equal(verifyText(text.replace(fact, inverse), c).ok, false, inverse);
        }
      }
      const lead = 'If ' + actor + ' play ' + move + ' now, ';
      const responder = actor === 'I' ? 'you' : 'I';
      const reply = actor === 'I' ? 'd4' : 'e5';
      const from = actor === 'I' ? 'd2' : 'e7';
      const owner = actor === 'I' ? 'your' : 'my';
      const response = replay.move(reply);
      const facts = from + ' is empty and ' + reply + ' is occupied by ' + owner + ' pawn.';
      const count = 'Last game, you parried both threats after move one, but ';
      for (const prefix of ['', count, prior, lead + move + ' is occupied, but ']) {
        const line = prefix + lead + responder + ' can reply with ' + reply + ' and ';
        const text = line + facts;
        const result = verifyText(text, c);
        assert.ok(result.ok, text + JSON.stringify(result.checked));
        for (const square of [from, reply]) {
          const claim = result.checked.find(x => x.token.startsWith(square + ' is '));
          assert.equal(claim.ply, undefined);
          assert.deepEqual(claim.variation, { origin, moves: [move, reply], fen: response.after });
          assert.equal(text.slice(...claim.span), claim.token);
        }
        const action = line.lastIndexOf(move);
        assert.ok(result.checked.some(x => x.origin === origin && x.span[0] === action && x.span[1] === action + move.length));
        const offset = line.lastIndexOf(reply);
        for (const index of [action, offset]) {
          assert.equal(result.checked.filter(x => x.origin && x.span[0] === index).length, 1);
        }
        assert.ok(result.checked.some(x => x.origin === push.after && x.span[0] === offset && x.span[1] === offset + reply.length));
        for (const bad of [reply + ' is empty.', from + ' is occupied.']) {
          assert.equal(verifyText(line + bad, c).ok, false, line + bad);
        }
      }
      for (const bad of [actor + ' can push ' + reply, responder + ' can try ' + reply,
        responder + ' can play 9.' + reply, responder + ' can play ' + reply + '+']) {
        for (const state of ['empty', 'occupied']) {
          const text = lead + bad + ' and ' + reply + ' is ' + state + '.';
          const result = verifyText(text, c);
          assert.equal(result.ok, false, text);
          assert.ok(result.checked.some(x => x.token === reply + ' is ' + state && !x.ok && !x.variation && !x.ply));
        }
      }
      const start = lead + source + ' is empty, but ';
      for (const verb of ['can push', 'can play', 'then push', 'can push the pawn to', 'can go',
        'can follow with', 'can counter with', 'can reply with', 'can respond with', 'can answer with']) {
        const line = start + responder + ' ' + verb + ' ' + reply + ' and ';
        const text = line + facts;
        const result = verifyText(text, c);
        assert.ok(result.ok, text + JSON.stringify(result.checked));
        const checks = result.checked.filter(x => x.variation);
        assert.deepEqual(checks.map(x => x.variation.moves), [[move], [move, reply], [move, reply]]);
        assert.equal(checks[0].variation.fen, push.after);
        for (const claim of checks.slice(1)) {
          assert.equal(claim.ply, undefined);
          assert.equal(text.slice(...claim.span), claim.token);
          assert.deepEqual(claim.variation, { origin, moves: [move, reply], fen: response.after });
        }
        assert.equal(verifyText(line + reply + ' is empty after that move.', c).ok, false);
        assert.equal(verifyText(line + from + ' is occupied.', c).ok, false);
      }
      const numbered = (actor === 'I' ? '2.' : '2...') + reply;
      const withCount = prior + start + responder + ' can play ' + numbered + ' and ';
      paired(c, [withCount + facts, withCount + reply + ' is occupied, but right now, ' + reply + ' is empty.'],
        [withCount + reply + ' is empty.', withCount + reply + ' is occupied by the knight.']);
      for (const bad of [actor + ' can push ' + reply, responder + ' can push a1',
        responder + ' can try ' + reply, responder + ' can play 9.' + reply, responder + ' can advance a pawn']) {
        for (const state of ['empty', 'occupied']) {
          const result = verifyText(start + bad + ' and ' + reply + ' is ' + state + '.', c);
          assert.equal(result.ok, false, bad);
          assert.ok(result.checked.some(x => x.variation?.fen === push.after && x.ok));
          assert.ok(result.checked.some(x => x.token === reply + ' is ' + state && !x.ok && !x.variation));
        }
      }
      for (const state of ['empty', 'occupied']) {
        assert.equal(verifyText('If ' + responder + ' play ' + move + ' now, ' + source + ' is ' + state + '.', c).ok, false);
      }
      paired(c, [lead + source + ' is empty, but right now, ' + source + ' is occupied.'],
        [lead + source + ' is occupied.', lead + move + ' is empty.', lead + source + ' is empty, but right now, ' + source + ' is empty.']);
      for (const state of ['empty', 'occupied']) {
        const unknown = 'if ' + actor + ' play something else now, ' + source + ' is ' + state + '.';
        paired(c, [], [unknown, prior + unknown]);
      }
    }
  });
  test(format + ' numbered conditional options share a turn but a reply advances it', () => {
    const g = defenseGame();
    const prior = format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g;
    for (const [score, actor, turn, first, source, choice, answerTurn, answer] of [
      ['e4', 'I', '1...', 'e6', 'e7', 'c5', '2.', 'd4'],
      ['e4 c5', 'you', '2.', 'd3', 'd2', 'c4', '2...', 'c4'],
    ]) {
      const gameNow = game(2, 'w', score);
      const origin = gameNow.moves.at(-1).fenAfter;
      const afterFirst = new Chess(origin).move(first).after;
      const option = new Chess(origin).move(choice);
      const reply = new Chess(afterFirst).move(answer);
      const opponent = actor === 'I' ? 'you' : 'I';
      if (choice === answer) assert.deepEqual([option.from, reply.from], ['c2', 'c5']);
      for (const others of [[], [prior]]) {
        const ctx = lineContext(gameNow, { kind: 'review', ply: gameNow.moves.length }, { others });
        const prefix = others.length ? 'Last game, you parried both threats after move one, but ' : '';
        const start = prefix + 'if ' + actor + ' play ' + turn + first + ', ' + source + ' is empty';
        function check(join, who, move, state, expected) {
          const lead = start + join + 'if ' + who + ' play ';
          const fact = source + ' is ' + state;
          const text = lead + move + ', ' + fact + '.';
          const v = verifyText(text, ctx);
          const at = v.checked.filter(c => c.span?.[0] === lead.length);
          assert.equal(at.length, 1, text + JSON.stringify(v.checked));
          assert.deepEqual(at[0].span, [lead.length, lead.length + move.length]);
          assert.equal(at[0].ok, !!expected, text);
          const assertion = v.checked.find(c => c.token === fact && c.span[0] > lead.length);
          assert.deepEqual(assertion.variation, expected, text);
          assert.equal(assertion.ply, undefined);
          const trueFact = !!expected && !!new Chess(expected.fen).get(source) === (state === 'occupied');
          assert.equal(assertion.ok, trueFact, text);
          assert.equal(v.ok, trueFact, text);
          if (expected) assert.equal(at[0].origin, expected.moves.length === 1 ? origin : afterFirst);
          if (prefix) assert.ok(v.checked.some(c => c.token === 'parried both threats' && c.ok));
        }
        // The black pawn can also reach c4 after d3. Test the actual
        // source squares in addition to the identical destination.
        if (choice === answer) {
          for (const [play, cleared, retained] of [['you play 2.c4', 'c2', 'c5'], ['I play 2...c4', 'c5', 'c2']]) {
            const line = start + '; if ' + play + ', ' + cleared + ' is empty and ' + retained + ' is occupied.';
            assert.ok(verifyText(line, ctx).ok, line);
            for (const state of ['empty', 'occupied']) {
              assert.equal(verifyText(line.replace('is ' + state, 'is not ' + state), ctx).ok, false);
            }
          }
        }
        for (const date of [answerTurn, '9.']) {
          const line = prefix + 'if ' + actor + ' play ' + first + ' now, ' + opponent + ' can play ' +
            date + answer + ', but right now ' + source + ' is occupied.';
          const v = verifyText(line, ctx);
          assert.equal(v.ok, date === answerTurn, line);
          assert.deepEqual(v.checked.filter(c => c.token === first).map(c => c.origin), [origin]);
          assert.deepEqual(v.checked.filter(c => c.token === date + answer).map(c => c.ok), [date === answerTurn]);
        }
        const pair = start + ', then if ' + opponent + ' play ' + answerTurn + answer + ', ' + answer + ' is occupied';
        for (const join of [', and if ', ', then if ']) {
          const line = pair + join + actor + ' play ' + turn + first + ', ' + source + ' is empty.';
          const v = verifyText(line, ctx);
          assert.equal(v.ok, false, line);
          assert.deepEqual(v.checked.filter(c => c.token === turn + first).map(c => c.ok), [true, false]);
        }
        for (const state of ['occupied', 'empty']) {
          for (const join of ['; ', ', and ', ', by contrast, ', ', whereas ', ', then back on the actual board, ']) {
            check(join, actor, turn + choice, state, { origin, moves: [choice], fen: option.after });
          }
          for (const join of ['; ', ', then ']) {
            check(join, opponent, answerTurn + answer, state, { origin, moves: [first, answer], fen: reply.after });
          }
          check(', then ', actor, turn + choice, state);
          check('; ', opponent, turn + choice, state);
          check('; ', actor, answerTurn + answer, state);
          check('; ', actor, turn + 'a1', state);
        }
      }
    }
  });
  test(format + ' a fresh conditional after a reply starts at the field board', () => {
    const g = defenseGame();
    const others = [format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g];
    for (const [score, actor, move, reply, choice, source] of [
      ['e4', 'I', 'e6', 'd4', 'c5', 'e7'], ['e4 c5', 'you', 'd3', 'e5', 'c4', 'd2'],
    ]) {
      const r = game(2, 'w', score);
      const ctx = lineContext(r, { kind: 'review', ply: r.moves.length }, { others });
      const origin = r.moves.at(-1).fenAfter;
      const branch = new Chess(origin);
      branch.move(move);
      const answered = branch.move(reply).after;
      assert.ok(branch.move(choice));
      assert.equal(branch.get(source), undefined);
      const fresh = new Chess(origin).move(choice).after;
      const responder = actor === 'I' ? 'you' : 'I';
      const line = 'if ' + actor + ' play ' + move + ' now, ' + responder + ' can play ' + reply +
        ' and ' + reply + ' is occupied';
      for (const prefix of ['', 'Last game, you parried both threats after move one, but ']) {
        for (const modifier of [' now', ' instead', ' right now', '']) {
          const start = prefix + line + ', but if ' + actor + ' play ' + choice + modifier + ', ';
          const text = start + choice + ' is occupied and ' + source + ' is occupied.';
          const v = verifyText(text, ctx);
          assert.ok(v.ok, text + JSON.stringify(v.checked));
          const alternative = { origin, moves: [choice], fen: fresh };
          assert.deepEqual(v.checked.filter(x => x.variation).map(x => x.variation),
            [{ origin, moves: [move, reply], fen: answered }, alternative, alternative]);
          assert.equal(verifyText(start + source + ' is empty.', ctx).ok, false);
          assert.equal(verifyText(start + choice + ' is empty.', ctx).ok, false);
        }
        for (const state of ['empty', 'occupied']) {
          assert.equal(verifyText(prefix + line + ', and then ' + actor + ' can push ' + choice +
            ' and ' + choice + ' is ' + state + '.', ctx).ok, false);
        }
      }
    }
  });
  test(format + ' a sequential conditional cannot restart a completed line', () => {
    const g = defenseGame();
    const others = [format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g];
    for (const [score, actor, first, reply, next, source, replySource] of [
      ['e4', 'I', 'e6', 'd4', 'c5', 'e7', 'd2'], ['e4 c5', 'you', 'd3', 'e5', 'c4', 'd2', 'e7'],
    ]) {
      const r = game(2, 'w', score);
      const ctx = lineContext(r, { kind: 'review', ply: r.moves.length }, { others });
      const origin = r.moves.at(-1).fenAfter;
      const board = new Chess(origin);
      const boardAfterFirst = board.move(first).after;
      const answered = board.move(reply).after;
      board.move(next);
      assert.ok(!board.get(source) && !board.get(replySource));
      const respondent = actor === 'I' ? 'you' : 'I';
      const lead = 'if ' + actor + ' play ' + first + ' now, ';
      const line = lead + respondent + ' can reply with ' + reply + ' and ' + reply + ' is occupied, ';
      const tally = 'Last game, you parried both threats after move one, but ';
      for (const prefix of ['', tally]) {
        const start = prefix + line;
        for (const join of ['and then if ', 'then if ', 'after that reply, if ', 'only then, if ',
          'at that point, if ', 'in that line, if ', 'and then ', 'and if ']) {
          for (const state of ['empty', 'occupied']) {
            const text = start + join + actor + ' play ' + next + ' now, ' + next + ' is occupied and ' + source + ' is ' + state + '.';
            const v = verifyText(text, ctx);
            assert.equal(v.ok, false, text);
            const third = text.indexOf(next, start.length);
            assert.ok(!v.checked.some(x => x.span?.[0] === third && x.ok), text);
            if (prefix) assert.ok(v.checked.some(x => x.token === 'parried both threats' && x.ok));
            assert.deepEqual(v.checked.find(x => x.token === reply + ' is occupied').variation,
              { origin, moves: [first, reply], fen: answered });
            for (const token of [next + ' is occupied', source + ' is ' + state]) {
              const claim = v.checked.find(x => x.token === token);
              assert.ok(!claim.ok && !claim.ply && !claim.variation, text);
              assert.equal(text.slice(...claim.span), token);
            }
          }
        }
        const noSquare = prefix + lead + respondent + ' can reply with ' + reply;
        for (const state of ['empty', 'occupied']) {
          assert.equal(verifyText(noSquare + ' and then if ' + actor + ' play ' + next + ', ' +
            source + ' is ' + state + '.', ctx).ok, false);
        }
        for (const prior of [noSquare, start.trimEnd().slice(0, -1)]) {
          for (const join of ['as an alternative', 'as another option', 'in a different line',
            'then back on the actual board', 'from there, but alternatively',
            'back in the starting position', 'whereas']) {
            const choice = prior + '; ' + join + ', if ' + actor + ' play ' + next + ', ';
            const v = verifyText(choice + next + ' is occupied and ' + source + ' is occupied.', ctx);
            assert.ok(v.ok, choice);
            assert.deepEqual(v.checked.filter(x => x.token === source + ' is occupied').map(x => x.variation),
              [{ origin, moves: [next], fen: new Chess(origin).move(next).after }]);
            assert.equal(verifyText(choice + source + ' is empty.', ctx).ok, false);
          }
          for (const join of ['and then', 'and in that position', 'from there', 'but then', 'and']) {
            for (const move of [first, next]) {
              const text = prior + ', ' + join + ', if ' + actor + ' play ' + move + ', ' + source + ' is empty.';
              const startAt = text.lastIndexOf(move);
              const v = verifyText(text, ctx);
              assert.equal(v.ok, false, text);
              assert.deepEqual(v.checked.filter(x => x.span[0] === text.indexOf(first)).map(x => x.origin), [origin]);
              assert.deepEqual(v.checked.filter(x => x.token === reply).map(x => x.origin), [boardAfterFirst]);
              assert.deepEqual(v.checked.filter(x => x.span[0] === startAt).map(x => x.ok), [false], text);
              const fact = v.checked.find(x => x.token === source + ' is empty');
              assert.ok(!fact.ok && !fact.variation && !fact.ply, text);
            }
          }
        }
        const follow = actor === 'I' ? 'Nf3' : 'Nc6';
        const pair = actor + ' play ' + next + ', ' + respondent + ' can reply with ' + follow +
          ' and ' + follow.slice(1) + ' is occupied.';
        assert.equal(verifyText(start + 'and then if ' + pair, ctx).ok, false);
        assert.equal(verifyText(start + 'but if ' + pair, ctx).ok, true);
        const conditionalReply = verifyText(prefix + lead + 'and then if ' + respondent + ' play ' +
          reply + ', ' + replySource + ' is empty.', ctx);
        assert.deepEqual(conditionalReply.checked.find(x => x.token === replySource + ' is empty').variation,
          { origin, moves: [first, reply], fen: answered });
        for (const action of [actor + ' play ' + first, respondent + ' play ' + next, actor + ' play a1']) {
          assert.equal(verifyText(start + 'then if ' + action + ', ' + replySource + ' is occupied.', ctx).ok, false);
        }
        for (const join of ['but if ', 'or if ', 'back on the actual board, if ']) {
          const v = verifyText(start + join + actor + ' play ' + next + ', ' + source + ' is occupied.', ctx);
          assert.ok(v.ok);
          assert.deepEqual(v.checked.find(x => x.token === source + ' is occupied').variation,
            { origin, moves: [next], fen: new Chess(origin).move(next).after });
        }
        const reset = verifyText(start + 'but right now ' + replySource + ' is occupied.', ctx);
        assert.ok(reset.ok && reset.checked.some(x => x.ply === r.moves.length && !x.variation));
      }
    }
  });
  test(format + ' a present placement after a reply uses the field board and still requires both moves', () => {
    const g = defenseGame();
    const others = [format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g];
    for (const [score, actor, move, reply, from] of [['e4', 'I', 'e6', 'd4', 'd2'], ['e4 c5', 'you', 'd3', 'e5', 'e7']]) {
      const r = game(2, 'w', score);
      const ply = r.moves.length, responder = actor === 'I' ? 'you' : 'I';
      const ctx = lineContext(r, { kind: 'review', ply }, { others });
      const origin = r.moves.at(-1).fenAfter, board = new Chess(origin);
      const push = board.move(move);
      board.move(reply);
      const lead = 'if ' + actor + ' play ' + move + ' now, ' + responder + ' can reply with ' + reply;
      for (const prefix of ['', 'Last game, you parried both threats after move one, but ']) {
        for (const between of ['', ' and ' + reply + ' is occupied']) {
          for (const [cue, tail] of [['right now ', ''], ['right now, ', ''], ['on the actual board ', ''],
            ['', ' right now'], ['', ', right now'], ['', ' on the current board']]) {
            const start = prefix + lead + between + ', but ' + cue;
            const text = start + from + ' is occupied' + tail + ' and ' + reply + ' is empty.';
            const v = verifyText(text, ctx);
            assert.ok(v.ok, text);
            for (const [san, fen] of [[move, origin], [reply, push.after]]) {
              const at = text.indexOf(san, prefix.length);
              const moves = v.checked.filter(x => x.token === san && x.origin);
              assert.deepEqual(moves.map(x => [x.origin, x.span]), [[fen, [at, at + san.length]]], text);
            }
            const facts = v.checked.filter(x => / is (empty|occupied)/.test(x.token));
            assert.equal(facts.length, between ? 3 : 2);
            if (between) assert.deepEqual(facts[0].variation, { origin, moves: [move, reply], fen: board.fen() });
            for (const x of facts.slice(-2)) {
              assert.equal(x.ply, ply);
              assert.equal(x.variation, undefined);
              assert.equal(text.slice(...x.span), x.token);
            }
            assert.equal(verifyText(start + from + ' is empty' + tail + '.', ctx).ok, false);
            assert.equal(verifyText(start + reply + ' is occupied' + tail + '.', ctx).ok, false);
          }
        }
      }
      const extended = game(2, 'w', score + (actor === 'I' ? ' e5 d4' : ' e5 d6'));
      const review = lineContext(extended, { kind: 'review', ply: extended.moves.length }, { others });
      const link = { ply, label: r.moves.at(-1).label };
      const original = { ...review, reviewTurn: review.history.at(ply - 1), reviewLinks: [link] };
      const mixed = lead + ', but right now ' + reply + ' is empty.';
      const v = verifyText(mixed, original);
      assert.ok(v.ok, mixed + JSON.stringify(v.checked));
      const claim = v.checked.find(x => x.token === 'right now ' + reply + ' is empty');
      assert.equal(claim.ply, ply);
      assert.equal(claim.variation, undefined);
      assert.equal(verifyText(mixed, review).ok, false);
      assert.equal(verifyText(mixed.replace('empty', 'occupied'), original).ok, false);
      for (const bad of [lead.replace(responder + ' can', actor + ' can'), lead + '+',
        lead.replace(reply, '9.' + reply), lead.replace(reply, 'a1')]) {
        assert.equal(verifyText(bad + ', but right now ' + reply + ' is empty.', ctx).ok, false, bad);
      }
    }
  });
  test(format + ' explanations and emphasis retain the established square position', () => {
    const c = ctx(defenseGame());
    const prefix = 'Last game you played 2...a4, but if I play e6 instead, e7 is empty';
    const origin = c.history.at(-1).fenAfter;
    const fen = new Chess(origin).move('e6').after;
    for (const join of [', which means ', ' and clearly ', ', and thus ', ', so in particular ',
      ', and as you can see, ', ', which confirms that ', ', therefore, obviously, ']) {
      const text = prefix + join + 'e6 is occupied.';
      const result = verifyText(text, c);
      assert.ok(result.ok, text + JSON.stringify(result.checked));
      assert.ok(result.checked.some(x => x.record?.ply === 4));
      const facts = result.checked.filter(x => x.variation);
      assert.equal(facts.length, 2);
      for (const fact of facts) {
        assert.deepEqual(fact.variation, { origin, moves: ['e6'], fen });
        assert.equal(text.slice(...fact.span), fact.token);
      }
      assert.equal(verifyText(prefix + join + 'e6 is empty.', c).ok, false);
    }
    for (const join of [', and previously ', ', so after another move ', ', and in game three ']) {
      for (const state of ['empty', 'occupied']) {
        assert.equal(verifyText(prefix + join + 'e6 is ' + state + '.', c).ok, false, join + state);
      }
    }
    const reset = prefix + ', which means e6 is occupied, but right now, e6 is ';
    paired(c, [reset + 'empty.'], [reset + 'occupied.']);
  });
  test(format + ' a dated square claim uses that occurrence or a legal next turn', () => {
    const g = defenseGame(), others = [format === 'compact' ? compact(g) : g];
    const rec = game(2, 'w', 'e4 e5 Nf3 Nf6 Ng5 Nc6 Nf3 Na5 Ng5');
    const c = lineContext(rec, { kind: 'review', ply: 9 }, { others });
    for (const [move, ply, square, state] of [['3.Ng5', 5, 'a5', 'empty'], ['5.Ng5', 9, 'a5', 'occupied'],
      ['4.Nf3', 7, 'c6', 'occupied'], ['3.Ng5', 5, 'g5', 'occupied'], ['3.Ng5', 5, 'f3', 'empty']]) {
      const lead = 'Last game, you parried both threats after move one, but after ' + move + ', ';
      const yes = lead + square + ' is ' + state + '.';
      const no = lead + square + ' is ' + (state === 'empty' ? 'occupied' : 'empty') + '.';
      paired(c, [yes], [no]);
      const proof = verifyText(yes, c).checked.find(x => x.kind === 'consequence');
      assert.equal(proof.ply, ply);
      assert.equal(proof.variation, undefined);
      assert.equal(yes.slice(...proof.span), yes.slice(lead.indexOf('after ' + move), -1));
    }
    for (const [move, ply, state, wrong] of [['3.Ng5', 5, 'empty', 'occupied'], ['5.Ng5', 9, 'occupied', 'empty']]) {
      for (const join of [', while ', ' whereas ', ', yet ']) {
        const start = 'Last game, you parried both threats after move one, but after ' + move + ', g5 is occupied' + join;
        const linked = { ...c, reviewLinks: [{ ply: ply === 5 ? 9 : 5 }] };
        const text = start + 'a5 is ' + state + '.';
        paired(linked, [text], [start + 'a5 is ' + wrong + '.']);
        const checks = verifyText(text, linked).checked.filter(x => x.kind === 'consequence');
        assert.deepEqual(checks.map(x => x.ply), [ply, ply]);
        assert.equal(text.slice(...checks[1].span), 'a5 is ' + state);
      }
    }
    const sentence = 'After 3.Ng5, g5 is occupied and f3 is empty.';
    paired(c, [sentence], ['After 3.Ng5, g5 is occupied and f3 is occupied.', 'After 3...Ng5, f3 is empty.']);
    const item = { summary: 'Last game, you played 2...a4. ' + sentence };
    checkReview(item, c);
    assert.equal(item.summary, 'Last game, you played 2...a4. ' + sentence);
    for (const history of [c.history.filter(h => h.ply !== 5), c.history.map(h => h.ply === 5 ? { ...h, fenAfter: null } : h)]) {
      for (const state of ['empty', 'occupied']) assert.equal(verifyText('After 3.Ng5, g5 is ' + state + '.', { ...c, history }).ok, false);
    }
    const short = ctx(g);
    paired(short, ['After 1.e4, e4 is occupied.', 'After 1...e5, e5 is occupied and e7 is empty.'],
      ['After 1.e4, e4 is empty.', 'After 1...e5, e5 is empty.', 'After 1.e5, e5 is occupied.',
        'After 2...e5, e5 is occupied.', 'After 1...e3, e3 is empty.']);
  });
  test(format + ' after a proposal the square proof uses the legal continuation only', () => {
    const g = defenseGame(), c = ctx(g);
    for (const lead of ['', 'Last game, you played 2...a4, but ',
      'Last game, you parried both threats after move one, but ',
      'Last game, you parried both threats after move one, and you also stopped the first threat with a4, but ']) {
      const after = lead + (lead ? 'after ' : 'After ');
      paired(c, [after + 'e5, e5 is occupied by my pawn.', after + 'e5, e7 is empty.',
        after + 'e5, e5 is not empty.', lead + 'e5 is empty now.'],
      [after + 'e5, e5 is empty.', after + 'e5, e7 is occupied.', after + 'e5, e5 is occupied by your pawn.',
        after + 'e5, e7 is not empty.', after + 'e3, e3 is empty.', after + 'e3, e3 is occupied.', lead + 'e5 is occupied now.']);
      const text = after + 'e5, e5 is occupied.';
      const proof = verifyText(text, c).checked.find(x => x.variation);
      const board = new Chess(c.history[0].fenAfter);
      const move = board.move('e5');
      assert.deepEqual(proof?.variation, { origin: move.before, moves: ['e5'], fen: move.after });
      assert.equal(proof.ply, undefined);
      assert.deepEqual(proof.span, [lead.length, text.length - 1]);
    }
    paired(c, ['After e5, e5 is occupied, but e5 is empty now.'],
      ['After e5, e5 is occupied, but e5 is occupied now.', 'After e5+, e5 is occupied.',
        'Last game, you parried both threats after move two, but after e5, e7 is empty.']);
    const current = game(2, 'b', 'e4 c5');
    const review = lineContext(current, { kind: 'review', ply: 2 }, { others: [format === 'compact' ? compact(g) : g] });
    paired(review, ['After d4, d4 is occupied by my pawn.', 'After d4, d2 is empty.'],
      ['After d4, d4 is empty.', 'After d4, d2 is occupied.', 'After d4, d4 is occupied by your pawn.']);
    const text = 'Last game, you parried both threats after move one, but after e5, e7 is empty.';
    const item = { summary: text, strengths: [{ text, refs: [{ ply: 1, label: '1.e4' }] }] };
    checkReview(item, review);
    assert.equal(item.summary, '');
    assert.equal(item.strengths[0]?.text, text);
  });
  test(format + ' present occupancy includes modifiers, owner and polarity after a dated stop', () => {
    const c = ctx(defenseGame());
    const lead = 'Last game, you parried both threats after move one, and you also stopped the first threat with a4, but ';
    for (const [yes, no] of [
      ['a4 is empty', 'a4 is occupied'],
      ['a4 is still empty', 'a4 is still occupied'],
      ['a4 is now empty', 'a4 is now occupied'],
      ['now a4 is empty', 'now a4 is occupied'],
      ['a4 is still empty now', 'a4 is still occupied now'],
      ['a4 is empty right now', 'a4 is occupied right now'],
      ['a4 remains empty here', 'a4 remains occupied here'],
      ['a4 is not occupied now', 'a4 is not empty now'],
      ["a7 isn't empty now", "a7 isn't occupied now"],
      ['a7 is occupied by my pawn now', 'a4 is occupied by my pawn now'],
      ['a7 is now occupied by my pawn', 'a7 is now occupied by your pawn'],
      ['a7 is not occupied by my rook here', 'a7 is not occupied by my pawn here'],
      ['a7 is occupied by my pawn here', 'a7 is occupied by my bishop here'],
    ]) {
      for (const tail of [yes, no]) {
        const v = verifyText(lead + tail + '.', c);
        assert.equal(v.ok, tail === yes, tail + JSON.stringify(v.checked));
        assert.ok(v.checked.some(x => x.record?.ply === 4 && x.ok));
        const check = v.checked.find(x => x.span?.[0] === lead.length);
        assert.deepEqual([check?.ok, check?.ply, check?.token, check?.span?.[1]],
          [tail === yes, 1, tail, lead.length + tail.length], tail);
      }
    }
    paired(c, ['Last game, you parried both threats after move one, but a7 is occupied by my pawn now.'],
      ['Last game, you parried both threats after move one, but a7 is occupied by your pawn now.']);
    paired(c, [lead + 'my pawn is now on a7.', lead + 'my pawn is not on a4 now.'],
      [lead + 'my pawn is now on a4.', lead + 'my pawn is not on a7 now.']);
  });
  test(format + ' a live predicate has its own board after a historical reply', () => {
    const c = ctx(defenseGame());
    const lead = 'Last game, you parried both threats after move one, and you also stopped the first threat with a4, ';
    paired(c, ['but a5 is legal here.', 'but a4 is empty now.', 'and now a4 is empty.', 'but my pawn is on a7 now.'].map(s => lead + s),
      ['but a4 is legal here.', 'but a7 is empty now.', 'and now a4 is occupied.', 'but my pawn is on a4 now.',
        'and the second with a4, but a5 is legal here.', 'and also, but a5 is legal here.'].map(s => lead + s));
    const text = lead + 'but a4 is empty now.';
    const checks = verifyText(text, c).checked;
    assert.ok(checks.some(x => x.ok && x.span?.[0] === text.indexOf('a4') && x.record?.ply === 4), JSON.stringify(checks));
    assert.ok(checks.some(x => x.ok && x.span?.[0] === text.lastIndexOf('a4') && x.ply === 1));
  });
  test(format + ' coordinated counts inherit only the game across modifiers', () => {
    const older = defenseGame(), last = defenseGame();
    Object.assign(last, { num: 2, id: 'game2', createdAt: new Date(2000).toISOString() });
    last.humanMoves[2].tags = [];
    const current = () => lineContext(game(3, 'w', 'e4'), { kind: 'review', ply: 1 },
      { others: [older, last].map(g => format === 'compact' ? compact(g) : g) });
    const lead = 'Last game, you parried one threat on move two, and you did well, but you also stopped the first threat with a4, ';
    for (const adverb of ['', 'also ', 'still ']) {
      const claim = lead + 'and you ' + adverb + 'stopped one on move ';
      const check = () => paired(current(), [claim + '2.'], [claim + '3.', claim + '1.']);
      check();
      paired(current(), [claim + '3 in game one.'], [claim + '3 in game two.', lead + 'and I also stopped one on move 2.']);
      const tags = older.humanMoves.map(m => m.tags);
      older.humanMoves.forEach(m => { m.tags = []; });
      check();
      older.humanMoves.forEach((m, i) => { m.tags = tags[i]; });
    }
  });
  test(format + ' named defense turns select only their members, unlike inclusive ranges', () => {
    const g = defenseGame();
    const on = (count, turns) => ['Last game, you parried ' + count + ' threats ' + turns + '.',
      'Last game, ' + turns + ', you parried ' + count + ' threats.'];
    paired(ctx(g), [
      ...on('1 of 2', 'on moves 1 and 3'), ...on('1 of 2', 'on move three and move one'),
      ...on('2 of 3', 'on moves 1, 2, and 3'), ...on('both', 'on moves 2 and 3'), ...on('2 of 3', 'between moves 1 and 3'),
      ...on('2 of 3', 'from move 1 through move 3'), ...on('2 of 3', 'during moves 1–3'),
    ], [
      ...on('both', 'on moves 1 and 3'), ...on('2 of 3', 'on moves 1 and 3'),
      ...on('1 of 2', 'from move one to move three'), ...on('2 of 3', 'before your first move'),
      ...on('2 of 3', 'playing White'),
    ]);
    g.humanMoves[0].tags = [];
    g.humanMoves[2].tags = [];
    paired(ctx(g), on('1 of 1', 'from move 1 through move 3'), [
      ...on('1 of 1', 'on moves 1 and 3'), ...on('2 of 3', 'on moves 1, 2, and 3'), ...on('both', 'on moves 2 and 3'),
      'Last game, you did not parry any threats on moves 1 and 3.',
    ]);
    g.humanMoves[0].tagsUnknown = true;
    paired(ctx(g), [], on('1 of 1', 'on moves 1 and 2'));
  });

  test(format + ' each named example must be a stop in the selected defense window', () => {
    const g = defenseGame();
    const rate = 'you parried both threats';
    const cite = examples => [
      'Last game, ' + rate + ' after move one, including ' + examples + '.',
      'Last game, ' + rate + ', including ' + examples + ', after move one.',
      'Last game, after move one, ' + rate + ', including ' + examples + '.',
    ];
    paired(ctx(g), [
      ...cite('bxa5'), ...cite('gxh5'), ...cite('bxa5 and gxh5'),
      ...cite('gxh5, bxa5'), ...cite('bxa5, and gxh5'),
      'Last game, you parried one threat on move two as Black, including bxa5.',
    ], [
      ...cite('Qh4#'), ...cite('exd6+'), ...cite('bxa5 and Qh4#'),
      ...cite('bxa5, exd6+'), ...cite('Qh4# and gxh5'), ...cite('bxa5, and Qh4#'),
      'Last game, you parried one threat on move two, including gxh5.',
      'Last game, you parried one threat as White, including bxa5, on move two.',
      'Last game, you parried 2 of 3 threats including bxa5 and exd6+.',
      'Last game, you parried 2 of 3 threats including bxa5, including Qh4#.',
    ]);
    g.humanMoves[1].tagsUnknown = true;
    paired(ctx(g), [], cite('bxa5 and gxh5'));
  });

  test(format + ' coordinated threat examples require a complete list of distinct stops', () => {
    const g = defenseGame();
    const lead = 'Last game, you parried both threats after move one, including ';
    const line = tail => lead + tail + '.';
    const joins = [' and also ', ' and then ', ' as well as ', ', plus ', ' and, later, '];
    paired(ctx(g), joins.map(join => line('bxa5' + join + 'gxh5')), [
      ...joins.map(join => line('bxa5' + join + 'Qh4#')),
      line('bxa5 and the other one'), line('bxa5 and also exd6+'), line('bxa5 and bxa5'),
      line('bxa5 and'), line('gxh5 and then bxa5'),
    ]);
    const separate = (a, b) => 'Last game, you parried one threat on move two, including ' + a +
      ', and you parried one threat on move three, including ' + b + '.';
    paired(ctx(g), [separate('bxa5', 'gxh5')], [separate('gxh5', 'bxa5'), separate('bxa5', 'Qh4#')]);
  });

  test(format + ' a cited threat belongs to the attacker and the cited turn', () => {
    const g = defenseGame();
    const rate = 'Last game, you parried both threats';
    const cite = words => [rate + ' after move one, including ' + words + '.',
      rate + ', including ' + words + ', after move one.'];
    paired(ctx(g), [
      ...cite('my bxa5 and gxh5'), ...cite('both bxa5 and gxh5'), ...cite('the threat of bxa5'),
      ...cite('bxa5 and the threat of gxh5'), ...cite('gxh5 and also my bxa5'),
    ], [
      ...cite('your bxa5 and gxh5'), ...cite('my bxa5 and your gxh5'), ...cite('both bxa5'),
      ...cite('my bxa5 and Qh4#'), ...cite('bxa5 and the threat of exd6+'),
      ...cite('my 3.bxa5 and 2.gxh5'), ...cite('my 2...bxa5 and 3...gxh5'),
    ]);
    g.humanMoves[1].tagsUnknown = true;
    paired(ctx(g), [], cite('my bxa5 and gxh5'));
  });

  test(format + ' distributive explanations name actual defensive moves, not extra turns', () => {
    const g = defenseGame();
    const cite = words => 'Last game, you parried both threats after move one, ' + words + '.';
    const good = [
      'one with a4 and one with h4', 'first with a4 and then with h4',
      'one by playing a4 and the other by playing h4', 'one with your h4 and one with your a4',
      'one on move two and another on move three',
    ].map(cite);
    paired(ctx(g), good, [
      'one with a4 and one with Kg6', 'one by playing Ke6 and the other by playing h4',
      'one with a4 and another with a4', 'one with bxa5 and one with gxh5',
      'first with h4 and then with a4', 'one with my a4 and one with my h4',
      'one on move two and one on move two', 'one on move one and one on move three',
      'one with a4 and one with that other move',
    ].map(cite));
    g.humanMoves[2].tagsUnknown = true;
    paired(ctx(g), [], good);
  });

  test(format + ' ordinal replies and dates identify the same stops as their named threats', () => {
    const g = defenseGame();
    const claim = tail => 'Last game, you parried both threats after move one, ' + tail + '.';
    const named = 'including my bxa5 and gxh5, ';
    const reversed = 'including gxh5 and bxa5, ';
    const yes = [
      named + 'the first with a4 and the other with h4',
      reversed + 'the first with h4 and the second with a4',
      reversed + 'the second with a4',
      named + 'one with h4 and the other with a4',
      named + 'the first on move two and the second on move three',
      'including bxa5 and then gxh5, the first with 2...a4 and the other with 3...h4',
      'the first with a4 and the second with h4', 'one with h4 and the first with a4',
      'one on move two with a4 and another on move three with h4',
    ].map(claim);
    paired(ctx(g), yes, [
      named + 'the first with h4 and the other with a4',
      named + 'the first with h4', reversed + 'the first with a4',
      named + 'the first on move three and the other on move two',
      'including bxa5 and then gxh5, the first with h4 and the other with a4',
      named + 'the first with 2.a4', named + 'the first with 3...a4',
      named + 'the first with a4 and the first with h4',
      'the first with h4', 'one with a4 and the first with h4',
      'one on move two with h4 and another on move three with a4',
    ].map(claim));
    g.humanMoves[1].tagsUnknown = true;
    paired(ctx(g), [], yes);
  });

  test(format + ' outer window and seat survive a distributive explanation', () => {
    const claim = tail => 'Last game, you parried both threats, ' + tail + '.';
    const replies = 'one with a4 and one with h4';
    paired(ctx(defenseGame()), [
      replies + ', after move one', replies + ', as Black, after move one',
      replies + ', in that order, after move one',
      'one with a4 on move two and one with h4 on move three, after move one',
      'first with a4 and then with h4, after move one',
      'one by playing a4 and the other by playing h4, after move one',
      'one on move two and another on move three, after move one',
      'as Black, ' + replies + ', on moves two and three',
    ].map(claim), [
      replies + ', after move two', replies + ', as White, after move one',
      'one with h4 and one with a4, in that order, after move one',
      'one with a4 on move three and one with h4 on move two, after move one',
      'first with h4 and then with a4, after move one',
      'one with a4 and one with Ke6, after move one',
      replies + ', on moves one and two',
    ].map(claim));
  });

  test(format + ' a finite clause can follow a complete list but cannot complete a dangling join', () => {
    const claim = end => 'Last game, you parried both threats after move one, including bxa5 and gxh5' + end + '.';
    paired(ctx(defenseGame()), [
      ', but the game went on', ', and that was impressive', ', which impressed me',
      ', and you parried one threat on move two, including bxa5',
      ', and you parried one on move two, including bxa5',
    ].map(claim), [
      ' and then', ' and also Qh4#', ', plus Qh4#', ' and the threat of Qh4#',
      ', and you parried one threat on move two, including gxh5',
      ', and you parried one on move two, including gxh5',
    ].map(claim));
  });

  test(format + ' finite ordinal clauses retain the named threat and its reply', () => {
    const g = defenseGame();
    const claim = s => 'Last game, you parried both threats after move one, ' + s + '.';
    const list = 'including my bxa5 and gxh5, ';
    const reverse = 'including gxh5 and bxa5, ';
    const yes = [
      list + 'the first was with a4 and the second was with h4',
      list + 'the first with a4 and the other was with your h4',
      list + 'the first was stopped by 2...a4 and the second was stopped by 3...h4',
      list + 'the second was on move three', list + 'the second came on move three',
      list + 'the first came on move two with a4 and the other was with h4',
      reverse + 'the first was with h4 and the second was with a4',
      reverse + 'the second was with a4 and then the first was with h4',
      list + 'one was with h4 and the other was with a4',
      list + 'the first was with a4, but the game went on',
      list + 'which was impressive', 'the first was with a4 and the other was with h4',
    ].map(claim);
    paired(ctx(g), yes, [
      list + 'the first was with h4 and the second was with a4',
      list + 'the first with a4 and the second was with a4',
      list + 'the first was stopped by 2.a4', list + 'the second came on move two',
      list + 'the first came on move three with a4', list + 'the second was on move two',
      list + 'the second was with my h4', list + 'the other was with h4',
      reverse + 'the first was with a4', reverse + 'the first was with h4 and then the other was with a4',
      list + 'and the third was Qh4#', list + 'and the last was with Qh4#',
      list + 'the second was with', list + 'the second was not with h4',
      list + 'the first was with h4, but the game went on',
      'the third was with a4', 'the first was with h4 and the second was with a4',
    ].map(claim));
    g.humanMoves[2].tagsUnknown = true;
    paired(ctx(g), [], yes);
  });

  test(format + ' optional one preserves the ordinal of a stopped threat', () => {
    const context = ctx(defenseGame());
    const cite = detail => 'Last game, you parried both threats after move one, ' + detail + '.';
    const named = 'including bxa5 and gxh5, ';
    const reversed = 'including gxh5 and bxa5, ';
    for (const noun of ['', ' one']) {
      const first = 'the first' + noun, second = 'the second' + noun, third = 'the third' + noun;
      paired(context, [
        first + ' came on move two', second + ' was on move three',
        second + ' was stopped by your h4', first + ' was with a4',
        named + second + ' came on move three', reversed + second + ' came on move two',
        reversed + first + ' was with h4 and the other' + noun + ' was with a4',
        named + first + ' was with a4 and then ' + second + ' was with h4',
        second + ' was with h4 on move three, but the game went on',
      ].map(cite), [
        first + ' came on move three', second + ' was on move two',
        second + ' was stopped by your a4', second + ' was stopped by my h4',
        first + ' was with h4', third + ' was with h4', third + ' came on move two',
        named + second + ' came on move two', reversed + second + ' came on move three',
        reversed + first + ' was with h4 and then ' + second + ' was with a4',
        named + first + ' was with a4 and the other' + noun + ' was with a4',
        second + ' was with h4 on move two, but the game went on',
      ].map(cite));
    }
    paired(context, ['one came on move two', 'one came on move three', 'one was with h4 and one was with a4'].map(cite),
      ['one came on move four', 'the 3rd one was with a4', 'the last one was with h4'].map(cite));
  });

  test(format + ' coordinated defenses retain their list and date each response separately', () => {
    const g = defenseGame(), context = ctx(g);
    const lead = 'Last game, you parried both threats after move one, ';
    const named = 'including bxa5 and gxh5, ', reverse = 'including gxh5 and bxa5, ';
    for (const noun of ['', ' one']) {
      const first = 'the first' + noun + ' was with ', second = 'the second' + noun;
      const a = lead + named + first + 'a4, ', b = lead + reverse + first + 'h4, ';
      const stopped = 'you stopped ' + second + ' with ';
      const dated = 'and you parried ' + second + ' on move ';
      paired(context, [
        a + 'and ' + stopped + 'your h4.', b + 'and ' + stopped + 'a4.',
        lead + first + 'a4, but you stopped the other' + noun + ' with h4.',
        a + 'and then ' + stopped + 'h4.', a + 'and you did well.',
        a + 'and you then stopped ' + second + ' with h4.',
        a + 'and you parried one on move three.', a + 'and ' + second + ' was stopped by h4.',
      ], [
        a + 'and ' + stopped + 'a4.', b + 'and ' + stopped + 'h4.',
        a + 'but ' + stopped + 'my h4.', a + 'and I stopped ' + second + ' with h4.',
        b + 'and then ' + stopped + 'a4.', a + 'and you stopped the third' + noun + ' with h4.',
        b + 'and you then stopped ' + second + ' with a4.',
        a + 'and you parried one on move four.', lead + reverse + 'and ' + stopped + 'h4.',
      ]);
      for (const [prefix, turn] of [[a, 3], [b, 2]]) for (const n of [2, 3, 4]) {
        const text = prefix + dated + n + '.';
        const checks = verifyText(text, context).checked;
        for (const kind of ['count', 'earlier position']) {
          const check = checks.find(c => c.kind === kind);
          assert.equal(check?.ok, n === turn, text + ' ' + kind);
          assert.equal(text.slice(...check.span), kind === 'count' ? 'parried both threats' : 'on move ' + n);
        }
      }
    }
    g.humanMoves[2].tagsUnknown = true;
    paired(ctx(g), [], [lead + named + 'the first was with a4, and you stopped the second with h4.']);
  });

  test(format + ' a resumed historical defense needs its own distinct witness across an aside', () => {
    const g = game(1, 'b', 'e5 Ke6 exd6 a4 a3 Nf6', undefined, '8/4k3/3q4/p6n/1P2P1P1/8/P7/4K3 w - - 0 1');
    for (const [i, san] of ['exd6+', 'bxa5', 'gxh5'].entries()) {
      g.humanMoves[i].tags = [{ tag: 'parried_threat', detail: 'dealt with my threat of ' + san }];
    }
    const context = ctx(g);
    const lead = 'Last game, you parried both threats after move one, ';
    const reversed = lead + 'including gxh5 and bxa5, the first one was with Nf6, ';
    const normal = lead + 'including bxa5 and gxh5, the first one was with a4, ';
    for (const aside of ['', 'and you did well, ', 'and you hesitated, ']) {
      const second = aside + 'but you stopped the second one with ';
      const other = aside + 'but you stopped the other one with ';
      const passive = aside + 'but the second threat was stopped by ';
      paired(context, [
        lead + second + 'Nf6.', normal + other + 'your Nf6.', reversed + other + 'a4.',
        normal + passive + 'Nf6.', reversed + passive + 'a4.',
      ], [
        lead + aside + 'but you stopped the third one with Nf6.',
        reversed + other + 'Nf6.', normal + other + 'a4.', normal + second + 'my Nf6.',
        normal + passive + 'a4.', reversed + passive + 'Nf6.',
        reversed + second + 'Nf6.', lead + second + 'Nf3.',
      ]);
      for (const [prefix, ok] of [[normal, true], [reversed, false]]) {
        const text = prefix + second + 'Nf6.';
        const at = text.lastIndexOf('Nf6');
        const checks = verifyText(text, context).checked;
        const move = checks.find(c => c.kind === 'which game' && c.span[0] === at);
        assert.equal(checks.find(c => c.kind === 'count').ok, ok);
        assert.equal(!!move?.ok, ok);
        if (ok) {
          assert.deepEqual(move.span, [at, at + 3]);
          assert.equal(move.record.ply, 6);
        }
      }
    }
    paired(context, [normal + 'and you did well.', lead + 'and you parried one on move two.'],
      [lead + 'and you parried one on move four.']);
    g.humanMoves[2].tagsUnknown = true;
    const missing = normal + 'and you did well, but you stopped the other one with Nf6.';
    paired(ctx(g), [], [missing]);
    assert.ok(!verifyText(missing, ctx(g)).checked.some(c => c.kind === 'which game' && c.ok));
  });

  test(format + ' modified defenses must each use a distinct stop in the cited game', () => {
    const g = game(1, 'b', 'e5 Ke6 exd6 a4 a3 Nf6', undefined, '8/4k3/3q4/p6n/1P2P1P1/8/P7/4K3 w - - 0 1');
    for (const [i, san] of ['exd6+', 'bxa5', 'gxh5'].entries()) {
      g.humanMoves[i].tags = [{ tag: 'parried_threat', detail: 'dealt with my threat of ' + san }];
    }
    const context = ctx(g);
    const lead = 'Last game, you parried both threats after move one, ';
    const normal = lead + 'including bxa5 and gxh5, the first one was with a4, ';
    const reversed = lead + 'including gxh5 and bxa5, the first one was with Nf6, ';
    for (const noun of ['one', 'threat']) {
      const second = 'and you did well, but you also stopped the second ' + noun + ' with ';
      const first = lead + second + 'Nf6, and you ';
      paired(context, [
        normal + second + 'Nf6.', reversed + second + 'a4.',
        normal + second + 'Nf6 in game one.', reversed + second + 'a4 last game.',
        first + 'also stopped the first with a4.', first + 'stopped another on move two.',
        first + 'also stopped one with a4.', first + 'quickly stopped another threat with a4.',
        normal + 'and you then stopped another with Nf6.', normal + 'and you later stopped the second with Nf6.',
        first + 'stopped one on move three.',
      ], [
        reversed + second + 'Nf6.', normal + second + 'a4.',
        normal + second + 'Nf6 in game two.', reversed + second + 'a4 this game.',
        first + 'later stopped the first with a4.', first + 'then stopped another on move two.',
        first + 'also stopped one with Nf6.', first + 'quickly stopped another threat with Nf6.',
        first + 'stopped another on move three.', first + 'stopped another on move four.',
        first + 'still stopped the third on move four.', first + 'also stopped the first with Nf3.',
        first + 'also stopped the first with my a4.', normal + 'and I also stopped the second with Nf6.',
      ]);
      const line = first + 'also stopped the first with a4.';
      for (const [san, ply] of [['Nf6', 6], ['a4', 4]]) {
        const check = verifyText(line, context).checked.find(c => c.token === san && c.ok);
        assert.equal(check?.record?.ply, ply);
        assert.deepEqual(check.span, [line.indexOf(san), line.indexOf(san) + san.length]);
      }
      const duplicate = first + 'also stopped the first ' + noun + ' with Nf6.';
      const checks = verifyText(duplicate, context).checked;
      assert.ok(checks.some(c => c.kind === 'count' && !c.ok));
      assert.ok(!checks.some(c => c.ok && c.span?.[0] === duplicate.lastIndexOf('Nf6')));
    }
    const after = lead + 'and you did well, but you stopped the second threat with Nf6';
    paired(context, [after + ' last game.', after + ' in game one.', after + ' in game 1 as Black.'],
      [after + ' this game.', after + ' in game two.', after + ' in game six.',
        after + ' in game one as White.', after + ' last game in game two.']);
    g.humanMoves[2].tagsUnknown = true;
    paired(ctx(g), [], [after + ' in game one.', normal + 'and you also stopped another with Nf6.']);
  });

  test(format + ' the indexed threat names the same event as the indexed one', () => {
    const context = ctx(defenseGame());
    const lead = 'Last game, you parried both threats after move one, ';
    for (const list of ['', 'including bxa5 and gxh5, ', 'including gxh5 and bxa5, ']) {
      const [a, b, n] = list.startsWith('including g') ? ['h4', 'a4', 2] : ['a4', 'h4', 3];
      const first = lead + list + 'the first threat was with ' + a + ', ';
      for (const noun of ['one', 'threat']) {
        const reply = first + 'and you stopped the second ' + noun;
        paired(context, [
          reply + ' with your ' + b + '.', reply + ' on move ' + n + '.',
          first + 'and you took your time, but you stopped the other ' + noun + ' with ' + b + '.',
        ], [
          reply + ' with ' + a + '.', reply + ' on move ' + (5 - n) + '.',
          reply + ' with my ' + b + '.', first + 'but you stopped the third ' + noun + ' with ' + b + '.',
        ]);
      }
    }
  });

  test(format + ' dated piece replies use their own SAN instead of a previous pawn square', () => {
    const g = game(1, 'b', 'e5 Ke6 exd6 a4 a3 Nf6', undefined, '8/4k3/3q4/p6n/1P2P1P1/8/P7/4K3 w - - 0 1');
    for (const [i, san] of ['exd6+', 'bxa5', 'gxh5'].entries()) {
      g.humanMoves[i].tags = [{ tag: 'parried_threat', detail: 'dealt with my threat of ' + san }];
    }
    const lead = 'Last game, you parried both threats after move one, ';
    const contrast = lead + 'the first one was with a4, but you stopped the other one with ';
    paired(ctx(g), [contrast + 'Nf6.'], [contrast + 'a4.', contrast + 'my Nf6.', contrast + 'Nf6 on move two.']);
    const dated = lead + 'one with a4 and the other with Nf6 on move ';
    const context = ctx(g);
    for (const [n, ok] of [[2, false], [3, true]]) {
      const text = dated + n + '.';
      const checks = verifyText(text, context).checked;
      for (const kind of ['count', 'earlier position']) {
        const check = checks.find(c => c.kind === kind);
        assert.equal(check?.ok, ok, kind + ' ' + text);
        assert.equal(text.slice(...check.span), kind === 'count' ? 'parried both threats' : 'on move ' + n);
      }
    }
    paired(context, [dated + '3.', lead + 'the first with a4 and the second was on move three.'],
      [dated + '2.', lead + 'the first with a4 and the second was on move two.']);
  });

  const claim = n => 'Last game, you parried ' + n + ' serious threats.';
  test(format + ' a played capture of the threatened queen still counts after check disappears', () => {
    paired(ctx(defenseGame()), [claim('most of my'), claim('2 of 3')], [claim('all of my'), claim('3 of 3'), claim('2 of 2')]);
  });
}

test('an explicit check defense and the underlying capture have different evidence', async () => {
  const { boardEvidence, threatOutcome } = await import('../server/verify-consequences.js');
  const [, turn, reply] = defenseGame().moves;
  const verdict = (effect, named, san = 'exd6+') => threatOutcome(boardEvidence(), turn, san, 'w', effect, [], reply, named);
  assert.equal(verdict(null, true).ok, true);
  assert.equal(verdict(null, true, 'exd6').counterexample, true);
  assert.equal(verdict('check').ok, true);
  assert.equal(verdict(null).counterexample, true);
});

for (const format of ['full', 'compact']) {
  test(format + ' incomplete defense grades cannot silently reduce the denominator', () => {
    const past = defenseGame();
    const ctx = () => lineContext(game(2, 'w', 'e4'), { kind: 'review', ply: 1 },
      { others: [format === 'compact' ? JSON.parse(JSON.stringify(compact(past))) : past] });
    const row = past.humanMoves[0];
    const all = 'Last game, you parried 2 of 2 serious threats.';
    const none = 'Last game, you never parried my direct threats.';
    for (const tags of [undefined, null, [{}]]) {
      row.tags = tags;
      paired(ctx(), [], [all, none]);
    }
    row.tags = [];
    row.tagsUnknown = true;
    paired(ctx(), [], [all, none]);
    delete row.tagsUnknown;
    paired(ctx(), [all], [none]);
  });
}

test('a denied defense needs the reply on its own cited board', () => {
  const summary = (moves, claim) => {
    const g = game(1, 'w', moves);
    const review = { summary: claim };
    checkReview(review, lineContext(g, { kind: 'review', ply: g.moves.length }, { others: [] }));
    return review.summary;
  };
  // The pawn was on e4 before the exchange. Qxd5 only became
  // available after exd5, and was then actually played.
  const allowed = '2.exd5 allowed 2...Qxd5.';
  assert.equal(summary('e4 d5 exd5 Qxd5', allowed), allowed);
  assert.equal(summary('e4 d5 exd5 Qxd5', allowed.replace('Qxd5', 'Qxd5+')), '');
  assert.equal(summary('e4 d5 exd5 Qxd5', allowed.replace('allowed', 'never stopped')), '');
  assert.equal(summary('e4 d5 exd5 Qxd5', '2.exd5 allowed Qxd5 by White.'), '');
  assert.equal(summary('e4 d5 exd5 Qxd5', '2.exd5 allowed Qxd5, taking your rook.'), '');
  for (const suffix of [' by Black', ', taking your pawn']) {
    const line = '2.exd5 allowed Qxd5' + suffix + '.';
    assert.equal(summary('e4 d5 exd5 Qxd5', line), line);
  }
  for (const verb of ['never stopped', 'allowed', 'did not stop', 'failed to stop']) {
    const claim = '2.a3 ' + verb + ' dxe4.';
    assert.equal(summary('e4 d5 a3 dxe4', claim), claim);
    assert.equal(summary('e4 d5 e5', claim.replace('a3', 'e5')), '');
    assert.equal(summary('e4 d5 a3 dxe4', claim.replace('dxe4', 'dxe3')), '');
  }
});

test('compaction cannot shorten a score by dropping a final ungraded turn', () => {
  const past = game(1, 'w', 'e4 d5 e5 c5 a3');
  past.humanMoves[1].tags = [{ tag: 'parried_threat', detail: '2.e5 dealt with my threat of dxe4' }];
  const ctx = prior => lineContext(game(2, 'b', 'e4 e5'), { kind: 'review', ply: 2 }, { others: [prior] });
  const wire = prior => JSON.parse(JSON.stringify(compact(prior)));
  const yes = 'Last game, you parried one of one threats.';
  const no = 'Last game, you never parry my threats.';
  const missing = wire(past);
  missing.humanMoves.pop();
  past.humanMoves.pop();
  for (const prior of [past, missing, wire(past), wire(missing)]) paired(ctx(prior), [], [yes, no]);
  past.moves.pop();
  paired(ctx(wire(past)), [yes], [no]);
});

for (const format of ['full', 'compact']) {
  test(format + ' seat, owner and interval constrain the same defense opportunities', () => {
    const g = defenseGame();
    const ctx = () => lineContext(game(2, 'w', 'e4'), { kind: 'review', ply: 1 },
      { others: [format === 'compact' ? JSON.parse(JSON.stringify(compact(g))) : g] });
    const claim = words => 'Last game, ' + words + '.';
    const two = 'you parried 2 of 3 serious threats';
    paired(ctx(), [
      two, 'as Black, ' + two, two + ' as Black', two + ' before move four',
      'you parried both threats in moves 2-3', 'you did not parry all my threats',
      'as Black, you parried most of my threats', 'you parried all my threats after move one',
      'you parried one of two threats before move three', 'you did not parry any threats on move one',
      'you parried both threats from move two through move three', two + ', including bxa5',
    ].map(claim), [
      'as White, ' + two, two + ' as White', 'as White, you parried most of my threats',
      'you parried 2 of 3 of your serious threats', two + ' before move one', two + ' before move three',
      'before move two, ' + two, two + ' after move one', two + ', including exd6+',
      two + ' and never missed one', two + ' and I parried all three', 'you parried both threats in moves 1-2',
      'you did not parry any threats', 'you never parry my threats before move one',
    ].map(claim));
    g.humanMoves[0].tagsUnknown = true;
    paired(ctx(), [], [two, 'you did not parry any threats on move one', 'you never parry my threats'].map(claim));
  });
}

for (const format of ['full', 'compact']) {
  const ctx = (now, ...games) => lineContext(now, { kind: 'reaction', ply: now.moves.length },
    { others: format === 'compact' ? games.map(compact) : games });

  test(format + ' a past placement follows its seat across a color change', () => {
    const first = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const now = game(2, 'b', 'h3 d5 a3 Bg4', 'Bg4');
    const c = ctx(now, first);
    const line = 'Game one, your bishop sat hanging on g5; tonight it\'s g4.';
    const past = 'Last game your bishop sat hanging on g5 too.';
    paired(c, [line, past], [line.replace('g5', 'f4'), line.replace('g4', 'f5'),
      past.replace('your', 'my'), past.replace('bishop', 'queen')]);
    paired(ctx(now, game(1, 'w', 'd4 d5 Bg5')), [], [past]);
  });

  test(format + ' an exact opening compares the move and the individual journeys on both boards', () => {
    const moves = 'e4 e5 Nf3 h6 Ng5';
    const c = ctx(game(2, 'w', moves), game(1, 'w', moves));
    const line = 'Last game you played this exact 3.Ng5 too, knight hopping twice while b1 and c1 sit at home.';
    paired(c, [line], [line.replace('twice', 'thrice'), line.replace('b1', 'g1'), line.replace('you', 'I')]);
    const push = 'a5, the exact same second move you tried last game.';
    const black = game(2, 'b', 'e4 e5 d4 a5');
    paired(ctx(black, game(1, 'b', 'd4 d5 e4 a5')), [push], [push.replace('second', 'first'), push.replace('you', 'I')]);
    paired(ctx(black, game(1, 'w', 'd4 d5 e4 a5')), [], [push]);
    const repeat = 'Bg4 straight into my h3 pawn, the exact square you parked that bishop on last game.';
    const pos = game(2, 'b', 'h3 d5 a3 Bg4');
    paired(ctx(pos, game(1, 'b', 'e4 d5 h3 Bg4')), [repeat], [repeat.replace('h3', 'a3'), repeat.replace('my', 'your')]);
  });
}

for (const format of ['full', 'compact']) test(format + ' a named current capturer does not own the earlier victim', () => {
  const prior = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
  const now = game(2, 'w', 'd4 d5 Bg5 Qd6 Bf4 Qxf4');
  const c = lineContext(now, { kind: 'review', ply: 6 }, { others: [format === 'full' ? prior : compact(prior)] });
  const text = 'This happened last game too: 2.Bg5 went the same way.';
  const previous = '3.Bf4 put the bishop where my queen just took it.';
  assert.equal(verifyText(text, { ...c, previous }).ok, true);
  for (const wrong of ['your queen', 'my rook']) {
    assert.equal(verifyText(text, { ...c, previous: previous.replace('my queen', wrong) }).ok, false);
  }
});

for (const format of ['full', 'compact']) {
  const ctx = (now, ...games) => lineContext(now, { kind: 'reaction', ply: now.moves.length },
    { others: format === 'compact' ? games.map(compact) : games });

  test(format + ' count offers once, distinguish escape, and date both endpoints', () => {
    const first = game(1, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const second = game(2, 'w', 'e4 d5 Bb5+ c6 Ba6 bxa6', 'Ba6');
    const current = game(3, 'b', 'h3 d5 a3 Bg4', 'Bg4');
    const c = ctx(current, first, second);
    const line = 'Hanging pieces have appeared in every game, from the bishop on g5 two games ago to the bishop on a6 last game.';
    const count = 'Three bishops now gifted across three games, after a6 last game and g5 two games ago.';
    const offer = count.replace('gifted', 'offered');
    assert.equal(verifyText(count, c).ok, false);
    assert.equal(scrubText(count, c).text, offer);
    paired(c, [line, offer], [line.replace('g5', 'b5'), line.replace('bishop', 'rook'),
      line.replace('two games ago', 'last game'), offer.replace('Three', 'Two'), offer.replace('three games', 'two games')]);
    const escaped = ctx(game(3, 'b', 'h3 d5 a3 Bg4 a4 Bf5', 'Bg4'), first, second);
    assert.equal(verifyText(count, escaped).ok, false);
    assert.equal(verifyText(offer, escaped).ok, true);
    paired(ctx(current, second), [], [line, offer]);
  });

  test(format + ' an insufficient pawn defender still guards the landing square', () => {
    const first = game(1, 'w', 'e4 e5 Nf3 h6 h4 a6 Ng5 hxg5');
    const c = ctx(game(2, 'b', 'e4 c5'), first);
    const line = "Last game's 4.Ng5, where that knight was defended by your h4 pawn.";
    paired(c, [line], [line.replace('your', 'my'), line.replace('h4', 'a2'),
      line.replace('defended by your h4 pawn', 'undefended')]);
  });

  test(format + ' rook file and castling loss have different witnesses', () => {
    const score = (n, rook) => game(n, 'w', 'Ke2', undefined, 'k' + (rook ? '3r3' : '2r4') + '/8/8/8/8/4P3/8/4K2R w K - 0 1');
    const now = score(2, true);
    const line = "Straight onto my rook's file, castling gone, the same trick as 1.Ke2 in game one.";
    const c = ctx(now, score(1, false));
    assert.equal(verifyText(line, c).ok, false);
    assert.equal(scrubText(line, c).text, line.replace('trick', 'loss of castling rights'));
    assert.equal(scrubText(line, ctx(now, score(1, true))).text, line);
    assert.equal(scrubText(line, ctx(score(2, false), score(1, true))).text, '');
  });
}

for (const format of ['full', 'compact']) {
  function context(now, ...games) {
    return lineContext(now, { kind: 'reaction', ply: now.moves.length },
      { others: format === 'compact' ? games.map(compact) : games });
  }
  test(format + ' openings count only the named turn for the human in each game', () => {
    const opening = 'd4 d5 a4';
    const first = game(1, 'w', opening);
    const now = game(3, 'w', opening);
    const line = 'Third game with 2.a4.';
    const list = 'You chose 2.a4 in game one and game two.';
    paired(context(now, first, game(2, 'w', opening)), [line, list], [line.replace('Third', 'Second')]);
    paired(context(now, first, game(2, 'b', opening + ' a5')), [], [line, list]);
    paired(context(now, first), [], [line, list]);
  });
  test(format + ' a scoreboard and the recent finishing methods need independent evidence', () => {
    const first = game(1, 'w', 'e4 e5');
    const last = { ...game(2, 'w', 'f3 e5 g4 Qh4#'), termination: 'checkmate' };
    const c = lineContext(game(3, 'w', 'a4'), { kind: 'intro', ply: 0 },
      { others: format === 'compact' ? [first, last].map(compact) : [first, last] });
    const line = 'The scoreboard reads two for me, zero for you.';
    paired(c, [line, 'Last time I got to finish it with checkmate.'], [
      line.replace('two', 'one'), line.replace('zero', 'one'), 'The last two ending in checkmate.']);
  });
  test(format + ' distinguish the current piece from the earlier piece in a single comparison', () => {
    const c = context(game(2, 'w', 'Nf3 d5 Ng5'), game(1, 'w', 'Nc3 d5'));
    const line = 'From the g5 knight tonight to the c3 knight last game.';
    const r = verifyText(line, c);
    assert.equal(r.ok, true);
    assert.ok(r.checked.some(check => check.token === 'the g5 knight' && check.ply === 3));
    assert.equal(verifyText(line.replace('g5', 'c3'), c).ok, false);
    assert.equal(verifyText(line.replace('c3', 'g5'), c).ok, false);
  });
}

for (const format of ['full', 'compact']) test(format + ' pawn citations reuse a comparison replay only within the pass', async () => {
  const { withResults } = await import('../server/verify-comparisons.js');
  const g = game(1, 'w', 'e4 d5 exd5 c6 dxc6');
  const ctx = lineContext(game(2, 'b', 'a4'), { kind: 'reaction', ply: 1 },
    { others: [format === 'full' ? g : compact(g)] });
  const earlier = ctx.past.callbacks.games[0];
  const pass = withResults(ctx);
  const score = pass.replay.game(earlier);
  let calls = 0;
  const replay = { ...pass.replay, game(record) {
    calls++;
    assert.equal(record, earlier);
    return pass.replay.game(record);
  } };
  const line = 'Last game you played 3.dxc6.';
  const result = verifyText(line, { ...pass, replay });
  assert.ok(result.checked.some(c => c.record?.origin === 'e2'));
  assert.ok(calls > 0);
  assert.equal(pass.replay.game(earlier), score);
  earlier.rec.humanMoves[0].san = 'a3';
  assert.equal(withResults(ctx).replay.game(earlier), null);
});

for (const format of ['full', 'compact']) test(format + ' both seats, eventual captures and the first preboard are separate evidence', () => {
  function context(now, previous) {
    return lineContext(now, { kind: 'reaction', ply: now.moves.length },
      { others: [format === 'full' ? previous : compact(previous)] });
  }
  const prior = game(1, 'b', 'e4 e5 d4 Ke7');
  const seats = 'Last game 2...Ke7 gave up castling too, same move number, both as Black.';
  const here = context(game(2, 'b', 'd4 d5 e4 Kd7'), prior);
  paired(here, [seats], [seats.replace('Black', 'White')]);
  paired(context(game(2, 'w', 'e4 e5 Ke2'), prior), [seats.replace('both as Black', 'opposite color')], [seats]);
  const opening = 'Last game I played 1.e4.';
  paired(here, [opening], [opening.replace('I', 'you'), opening.replace('e4', 'a4')]);
  if (format === 'compact') {
    assert.ok(verifyText(opening, here).checked.some(x => x.record?.inferred && x.record.from === 'e2'));
    delete here.past.callbacks.games[0].rec.humanMoves[0].fenBefore;
    assert.equal(verifyText(opening, here).ok, false);
  }
  const capture = 'Last game I eventually bagged your bishop on g4.';
  const now = game(2, 'w', 'e4');
  const immediate = capture.replace('eventually', 'immediately');
  paired(context(now, game(1, 'b', 'h3 d5 a3 Bg4 hxg4', 'Bg4')), [immediate], [capture]);
  paired(context(now, game(1, 'b', 'h3 d5 a3 Bg4 a4 a5 hxg4', 'Bg4')), [capture], [
    immediate, capture.replace('your', 'my')]);
  paired(context(now, game(1, 'b', 'h3 d5 a3 Bg4 a4 Bf5')), [], [capture]);
});

test('a legacy move window witnesses a placement only while its own row replays', () => {
  const old = compact(game(1, 'w', 'd4 h6 Bg5 hxg5 e4 e5'));
  delete old.scorePlies;
  old.humanMoves.shift();
  const read = () => lineContext(game(2, 'b', 'd4'), { kind: 'intro', ply: 0 }, { others: [old] });
  const line = 'Last game your bishop was hanging on g5.';
  assert.ok(verifyText(line, read()).checked.some(c => c.ok && c.witnesses?.[0].ply === 3));
  old.humanMoves[0].fenBefore = new Chess().fen();
  assert.equal(verifyText(line, read()).ok, false);
});

for (const fmt of ['full', 'compact']) test(fmt + ' hanging comparisons use the linked board and reject disputed scores', () => {
  const first = game(1, 'w', 'd4 h6 Bg5 hxg5');
  const now = game(2, 'b', 'h3 d5 a3 Bg4 hxg4');
  const context = (...prior) => lineContext(now, { kind: 'review', ply: 5 },
    { others: fmt === 'compact' ? prior.map(compact) : prior });
  const link = { ply: 4, label: '2...Bg4' };
  const ctx = context(first);
  const linked = (text, refs) => {
    const item = { text, refs };
    checkReview({ strengths: [item] }, ctx);
    return item.text;
  };
  const lead = 'Game one, your bishop stood en prise on g5; ';
  for (const cue of ["now it's ", "tonight it's ", 'this time it is ', "tonight it's your bishop on "]) {
    const text = lead + cue + 'g4.';
    const verdict = verifyText(text, { ...ctx, reviewLinks: [link] });
    assert.ok(verdict.ok, JSON.stringify(verdict.checked));
    const proof = verdict.checked.find(c => c.witnesses);
    assert.deepEqual(proof.span, [0, text.length]);
    assert.deepEqual(proof.witnesses.map(w => w.ply), [3, 4]);
    assert.equal(linked(text, [link]), text);
    for (const refs of [[], [link, { ply: 5 }], [{ ...link, label: '2...Bh3' }], [{ ...link, id: 'foreign' }], [{ ...link, fenAfter: 'stale' }]]) {
      assert.equal(linked(text, refs), '');
    }
    const conflict = { text, ply: 4, refs: [{ ply: 3 }] };
    checkReview({ strengths: [conflict] }, ctx);
    assert.equal(conflict.text, '');
    for (const bad of ['f4.', 'g4 and g2.', 'my rook on g4.', 'my bishop on g4.']) {
      assert.equal(linked(lead + cue + bad, [link]), '');
    }
    const other = { ...game(1, 'w', 'd4 d5 Bg5'), id: 'conflict' };
    for (const prior of [[other], [first, other], [other, first]]) {
      assert.equal(verifyText(text, { ...context(...prior), reviewLinks: [link] }).ok, false);
    }
  }
});

for (const fmt of ['full', 'compact']) test(fmt + ' a lesson retains advice when its count or analogy loses evidence', async () => {
  const { checkedLesson } = await import('../server/verify-lessons.js');
  for (const [tail, altered] of [
    ['Second time a piece was left hanging.', 'First time a piece was left hanging.'],
    ['Repeat of 2.Bg5 last game.', 'Repeat of 2.Bf4 last game.'],
    ['A repeat from last game: watch the diagonals.', 'A repeat from last game: watch the diagonals.'],
  ]) for (const prior of [true, false]) {
    const g = game(2, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
    const old = game(1, 'w', prior ? 'd4 h6 Bg5 hxg5' : 'e4 e5', 'Bg5');
    const others = [fmt === 'compact' ? compact(old) : old];
    const advice = 'Watch pawns: Check attacks.';
    const text = advice + ' ' + tail;
    const entry = { kind: 'lesson', speaker: 'system', ply: 4, text };
    const live = checkedLesson({ ...entry }, g, others);
    assert.equal(live.verification.checks[0].ok, prior, text);
    assert.equal(live.text.includes(tail), prior);
    assert.ok(live.text.startsWith(advice));
    g.transcript = [entry];
    reverifyRecord(g, { others });
    assert.equal(entry.text, live.text);
    assert.deepEqual(entry.verification, live.verification);
    if (prior && tail.startsWith('A repeat')) {
      assert.deepEqual(live.verification.checks[0].witnesses.map(w => w.reply), ['hxg5', 'hxg5']);
      const different = game(1, 'w', 'e4 d5 exd5');
      assert.equal(checkedLesson({ ...entry }, g, [fmt === 'full' ? different : compact(different)]).text.includes(tail), false);
    }
    if (prior && altered !== tail) {
      assert.equal(checkedLesson({ ...entry, text: advice + ' ' + altered }, g, others).text, advice);
    }
  }
});

for (const format of ['full', 'compact']) test(format + ' an unbeaten run, a perfect record and a seat need separate support', () => {
  const current = game(4, 'w', 'a4 h6');
  const games = [1, 2, 3].map(n => game(n, 'w', 'e4 e5'));
  const verdict = s => verifyText(s, lineContext(current, { kind: 'intro', ply: 0 },
    { others: format === 'compact' ? games.map(compact) : games })).ok;
  const seat = "I've got Black again, the streak is mine to lose.";
  assert.ok(verdict(seat));
  assert.ok(!verdict(seat.replace('Black', 'White')));
  assert.ok(verdict('That perfect record looks good.'));
  assert.ok(!verdict('Your perfect record looks good.'));
  Object.assign(games[0], { result: '1-0', termination: 'resignation (AI)' });
  assert.ok(!verdict('My perfect record looks good.'));
  assert.ok(verdict(seat));
  games.pop();
  assert.ok(!verdict(seat));
});

for (const format of ['full', 'compact']) test(format + ' passive capture timing follows the cited mover', () => {
  const current = game(2, 'w', 'e4 e5');
  for (const [line, delayed] of [['hxg5', false], ['a5 a4 hxg5', true], ['a5 Bf4', false]]) {
    const prior = game(1, 'w', 'd4 h6 Bg5 ' + line, 'Bg5');
    const ctx = lineContext(current, { kind: 'intro', ply: 0 }, { others: [format === 'full' ? prior : compact(prior)] });
    const text = 'Last game 2.Bg5 was eventually taken.';
    const result = verifyText(text, ctx);
    assert.equal(result.ok, delayed, JSON.stringify(result.checked));
    assert.ok(result.checked.some(c => c.token === 'was eventually taken' && c.ok === delayed));
    assert.equal(verifyText(text.replace('eventually ', ''), ctx).ok, line.includes('hxg5'));
  }
});

for (const fmt of ['full', 'compact']) test(fmt + ' a list of offered pieces binds the last type to this move', () => {
  const bishop = n => game(n, 'w', 'd4 h6 Bg5 hxg5', 'Bg5');
  const knight = game(3, 'w', 'Nf3 e5 Ng5 Qxg5', 'Ng5');
  const current = game(4, 'w', 'e4 e5 Qh5 g6 Qxg6', 'Qxg6');
  for (const [g, type] of [[knight, 'knight'], [current, 'queen']]) {
    const tag = g.humanMoves.at(-1).tags[0];
    tag.detail = tag.detail.replace('bishop', type);
  }
  const prior = [bishop(1), bishop(2), knight];
  const at = ply => lineContext(current, { kind: ply ? 'reaction' : 'intro', ply },
    { others: fmt === 'full' ? prior : prior.map(compact) });
  const text = 'Bishops, a knight, and now the queen joins the club.';
  const claim = 'Your bishops are the most generous donors.';
  for (const [ctx, yes, no] of [[at(0), claim, claim.replace('bishops', 'knights')],
    [at(5), text, text.replace('queen', 'rook')]]) {
    const v = verifyText(yes, ctx);
    assert.ok(v.ok && v.checked.some(c => c.witnesses?.length >= 3), JSON.stringify(v.checked));
    assert.equal(verifyText(no, ctx).ok, false);
  }
  prior[2] = bishop(3);
  assert.equal(verifyText(text, at(5)).ok, false);
});

for (const fmt of ['full', 'compact']) test(fmt + ' a dated exposure and an advised comparison share no board', () => {
  const old = game(1, 'w', 'd4 h6 Bg5 hxg5');
  const live = game(2, 'b', 'h3 d5 a3 Bg4');
  const ctx = lineContext(live, { kind: 'reaction', ply: 4 }, { others: [fmt === 'full' ? old : compact(old)] });
  const claim = "your bishop was hanging on g5; now it's your bishop on g4";
  const advice = ', so mind the diagonal.';
  for (const lead of ['On move two in game one', 'In game 1 on move 2', 'As White in game one',
    'Last game after 2.Bg5', 'In game one, after 2.Bg5']) {
    const assertion = lead + ', ' + claim;
    const text = assertion + advice;
    const v = verifyText(text, ctx);
    assert.ok(v.ok, text + JSON.stringify(v.checked));
    const c = v.checked.find(c => c.witnesses);
    assert.deepEqual(c.span, [0, assertion.length]);
    assert.deepEqual(c.witnesses.map(w => [w.game, w.human, w.ply]), [[1, 'w', 3], [2, 'b', 4]]);
    assert.deepEqual(c.witnesses.map(w => [w.square, w.reply]), [['g5', 'hxg5'], ['g4', 'hxg4']]);
    assert.equal(reverifyLine({ text }, ctx)?.text ?? text, text);
  }
  for (const lead of ['On move one in game one', 'In game one on move 1', 'As Black in game one',
    'As White in game one as Black', 'In game one, after 1.d4', 'Last game after 2.Bh6',
    'On move one in game one after 2.Bg5']) {
    const v = verifyText(lead + ', ' + claim + advice, ctx);
    assert.equal(v.ok, false, lead);
    assert.ok(!v.checked.some(c => c.ok && c.witnesses), lead);
  }
  const safe = game(1, 'w', 'd4 d5 Bg5');
  const safeCtx = lineContext(live, { kind: 'reaction', ply: 4 }, { others: [fmt === 'full' ? safe : compact(safe)] });
  const denied = 'On move two last game your bishop was not hanging on g5.';
  paired(safeCtx, [denied], [denied.replace('not ', ''), denied.replace('two', 'one')]);
  const line = 'Last game ' + claim;
  const plain = "Last game it was the bishop on g5, this time it's g4";
  const named = "Last game it was the bishop on g5, now it's the bishop.";
  const aside = 'Quite the gamble: last game your bishop sat hanging on g5 too.';
  const reminder = '; before a capture, check what the move threatens.';
  paired(ctx, [plain + advice, line + advice, named, aside, plain + reminder], [
    plain.replace('g4', 'h3') + reminder, plain + reminder.slice(0, -1) + ' on a4.',
    aside.replace('Quite the gamble', 'As Black'), named.replace('the bishop.', 'the queen.'),
    ...['was not hanging', "wasn't hanging", 'never hung', 'was never hanging'].map(s =>
      line.replace('was hanging', s) + advice),
    line.replace('your bishop', 'my bishop') + advice, line.replace('g4', 'f4') + advice,
    line + ', so mind the diagonal and your queen is on e4.',
    plain.replace('g4', 'd5') + advice, plain.replace('g5', 'h6') + advice,
  ]);
});

for (const fmt of ['full', 'compact']) test(fmt + ' concrete comparisons bind coordinated and implicit endpoints', () => {
  const old = game(1, 'w', 'd4 h6 Bg5 hxg5');
  const current = game(2, 'b', 'h3 d5 a3 Bg4 hxg4');
  const opts = { others: [fmt === 'compact' ? compact(old) : old] };
  const ctx = lineContext(current, { kind: 'reaction', ply: 4 }, opts);
  const end = lineContext(current, { kind: 'review', ply: 5 }, opts);
  const linked = { ...end, reviewLinks: [{ ply: 4, label: '2...Bg4' }] };
  const plain = 'Last game it was the bishop on g5, ';
  const dated = 'Back in game one on move two, your bishop was left hanging on g5, ';
  for (const assertion of [plain + "tonight it's g4", plain + "and tonight it's on g4",
    plain + "but now it's your bishop", plain + "tonight it's the black bishop",
    plain + "tonight it's your black bishop on g4", plain + "this time it's the bishop on g4",
    dated + "tonight it's your bishop on g4", plain + "tonight it's the bishop, gift-wrapped"]) {
    const text = assertion + '; count the attackers.';
    for (const field of [ctx, linked]) {
      const v = verifyText(text, field);
      assert.ok(v.ok, text + JSON.stringify(v.checked));
      const check = v.checked.find(c => c.witnesses);
      assert.deepEqual(check.span, [0, assertion.length]);
      assert.deepEqual(check.witnesses.map(w => [w.game, w.ply, w.square]), [[1, 3, 'g5'], [2, 4, 'g4']]);
    }
    assert.equal(verifyText(text, end).ok, false);
  }
  for (const suffix of ["and tonight it's on h4", "but tonight it's g5", "now it's your rook",
    "tonight it's my bishop", "tonight it's the white bishop", "tonight it's your white bishop on g4",
    "tonight it's not g4", "tonight it's g4 and the queen on b2",
    "tonight it's g4; count the attackers and your queen is on h4"]) {
    for (const field of [ctx, linked]) assert.equal(verifyText(plain + suffix + '.', field).ok, false, suffix);
  }
  paired(ctx, [dated + "now it's g4."], [dated.replace('two', 'one') + "now it's g4."]);
});

for (const fmt of ['full', 'compact']) test(fmt + ' advice does not establish the stated opening', () => {
  const old = game(1, 'w', 'e4 c5');
  const current = game(2, 'b', 'c4 e5');
  const ctx = lineContext(current, { kind: 'move', ply: 1 }, { others: [fmt === 'full' ? old : compact(old)] });
  const advice = ', but this time develop your knights.';
  const v = verifyText('c4' + advice, ctx);
  assert.ok(v.ok);
  const c = v.checked.find(x => x.kind === 'opening');
  assert.deepEqual(c.span, [0, 2]);
  assert.deepEqual(c.witnesses.map(w => [w.game, w.ply, w.san]), [[2, 1, 'c4']]);
  assert.equal(verifyText('e4' + advice, ctx).ok, false);
  assert.equal(reverifyLine({ text: 'e4' + advice }, ctx)?.text, 'This time develop your knights.');
});

for (const fmt of ['full', 'compact']) test(fmt + ' an imperative does not date the preceding move', () => {
  const prior = game(1, 'b', 'a4 e5');
  const others = [fmt === 'full' ? prior : compact(prior)];
  for (const [human, kind, san, ply] of [
    ['w', 'reaction', 'b4 e6 a4 d5', 3], ['b', 'move', 'b4 e6 a4 d5', 3],
    ['b', 'reaction', 'b4 e6 a4 d5', 4], ['w', 'move', 'b4 e6 a4 d5', 4],
  ]) {
    const g = game(2, human, ply === 4 ? san + ' h3' : san);
    const live = lineContext(g, { kind, ply }, { others });
    const end = lineContext(g, { kind: 'review', ply: g.moves.length }, { others });
    const turn = g.moves[ply - 1], ref = { ply, label: turn.label };
    const linked = { ...end, reviewLinks: [ref] };
    for (const command of ['watch the center', 'check the file', 'develop your knights', 'get those rooks out']) {
      const tail = ', and this time ' + command + '.';
      const text = turn.san + tail, wrong = 'b4' + tail;
      for (const ctx of [live, linked]) {
        const verdict = verifyText(text, ctx);
        assert.ok(verdict.ok, text);
        const c = verdict.checked.find(c => c.witnesses);
        assert.deepEqual(c.span, [0, 2]);
        assert.deepEqual(c.witnesses.map(w => [w.game, w.ply, w.human, w.san]), [[2, ply, human, turn.san]]);
        assert.equal(verifyText(wrong, ctx).ok, false);
      }
      const advice = 'This time ' + command + '.';
      assert.equal(reverifyLine({ text: wrong }, live)?.text, advice);
      for (const refs of [[ref], [], [ref, { ply: 1 }], [{ ...ref, label: '1.b4' }],
        [{ ...ref, fenAfter: 'stale' }], [{ ...ref, game: 1 }]]) {
        const item = { text, refs };
        const review = { summary: text, strengths: [item] };
        checkReview(review, end);
        assert.equal(item.text, refs[0] === ref && refs.length === 1 ? text : advice);
        assert.equal(review.summary, advice);
      }
      const first = verifyText('1.b4' + tail, end);
      assert.ok(first.ok);
      assert.equal(first.checked.find(c => c.witnesses).witnesses[0].ply, 1);
      assert.equal(verifyText('1.a4' + tail, end).ok, false);
    }
  }
});

for (const fmt of ['full', 'compact']) test(fmt + ' counting advice asserts no number or extra placement', () => {
  const white = 'd4 h6 Bg5 hxg5', black = 'h3 d5 a3 Bg4 hxg4';
  for (const color of ['w', 'b']) {
    const w = color === 'w';
    const past = game(1, w ? 'b' : 'w', w ? black : white);
    const g = game(2, color, w ? white : black);
    const ply = g.moves.length - 1, opts = { others: [fmt === 'full' ? past : compact(past)] };
    const live = lineContext(g, { kind: 'reaction', ply }, opts);
    const end = lineContext(g, { kind: 'review', ply: ply + 1 }, opts);
    const ref = { ply, label: g.moves[ply - 1].label };
    const lead = 'Last game it was the bishop on ' + (w ? 'g4' : 'g5') + ", and now it's ";
    const claim = lead + (w ? 'g5' : 'g4');
    for (const tail of ['; count the attackers.', '; count the defenders.', ', so check your defenders.']) {
      const text = claim + tail;
      for (const ctx of [live, { ...end, reviewLinks: [ref] }]) {
        const v = verifyText(text, ctx);
        assert.ok(v.ok, text + JSON.stringify(v.checked));
        const c = v.checked.find(c => c.witnesses);
        assert.deepEqual(c.span, [0, claim.length]);
        assert.deepEqual(c.witnesses.map(m => m.ply), [w ? 4 : 3, ply]);
        for (const bad of [lead + 'h5' + tail, lead + 'h4' + tail, text.slice(0, -1) + ' and my rook sits on f3.']) {
          assert.equal(verifyText(bad, ctx).ok, false, bad);
        }
      }
      for (const refs of [[ref], [], [{ ...ref, label: '1.e4' }], [ref, { ply: 1 }]]) {
        const item = { text, refs };
        checkReview({ strengths: [item] }, end);
        assert.equal(item.text, refs.length === 1 && refs[0] === ref ? text : '');
      }
    }
  }
});

for (const format of ['full', 'compact']) test(format + ' dated reply modifiers follow the action across word orders', () => {
  for (const human of ['w', 'b']) {
    const rec = game(2, human, 'd4 e5 dxe5 Nc6');
    const prior = game(1, 'w', 'd4 c5');
    const others = [format === 'full' ? prior : compact(prior)];
    const start = Date.parse('2026-01-01T00:00:00Z');
    rec.moves.slice(0, 2).forEach((m, i) => { m.at = new Date(start + i * 1000).toISOString(); });
    const ctx = lineContext(rec, { kind: 'review', ply: 4 }, { others });
    const actor = human === 'b' ? 'you' : 'I';
    function check(previous, san, expected, elapsed) {
      const answer = san + ', and this time watch the file.';
      const result = verifyText(answer, { ...ctx, previous });
      const message = previous + ' ' + san;
      assert.equal(result.ok, !!expected, message);
      assert.deepEqual(result.checked.filter(c => c.ok).map(c => [
        c.witnesses?.[0]?.game, c.witnesses?.[0]?.ply, c.token, c.span, c.interval?.elapsedMs,
      ]), expected ? [[...expected, san, [0, san.length], elapsed]] : [], message);
    }
    for (const relation of ['in reply', 'in response', 'in return']) {
      const front = relation[0].toUpperCase() + relation.slice(1);
      for (const [who, date, san, wrong, expected] of [
        [actor, 'on move one', 'e5', 'c5', [2, 2]],
        ['White', 'on move two', 'dxe5', 'c4', [2, 3]],
        ['Black', 'on move two', 'Nc6', 'Nf6', [2, 4]],
        ['Black', 'in game one on move one', 'c5', 'e5', [1, 2]],
        ['Black', 'on move one of game one', 'c5', 'e5', [1, 2]],
        ['Black', 'on move one of game two', 'e5', 'c5', [2, 2]],
        ['White', 'on move one', 'd4', 'e4', null],
      ]) {
        const action = 'what did ' + who + ' play';
        for (const question of [
          front + ', ' + action + ' ' + date,
          'what did ' + who + ', ' + relation + ', play ' + date,
          date + ', ' + relation + ', ' + action,
          action + ' ' + relation + ' ' + date,
          action + ' ' + date + ' ' + relation,
        ]) {
          check(question + '?', san, expected);
          check(question + '?', wrong, null);
        }
      }
      const q = front + ', what did Black play on move one';
      check(q + ' after d4 within 1s?', 'e5', [2, 2], 1000);
      for (const suffix of [' after e4', ' under 1s', ' within 1s from game creation', ' as White',
        ' illegally', ' with check', ' on move two', ' in response']) check(q + suffix + '?', 'e5', null);
      check(front + ' with check, what did Black play on move one?', 'e5', null);
      check(front + ', what did Black illegally play on move one?', 'e5', null);
    }
    check('What did White play on move one?', 'd4', [2, 1]);
    check('In reply to d4, what did Black play on move one?', 'e5', [2, 2]);
    check('In reply to e4, what did Black play on move one?', 'e5', null);
    check('In reply, what did Black play in game three on move one?', 'e5', null);
    const incomplete = lineContext(game(2, human, 'd4'), { kind: 'review', ply: 1 }, { others });
    const absent = verifyText('e5, and this time watch the file.', {
      ...incomplete, previous: 'In reply, what did Black play on move one?',
    });
    assert.equal(absent.ok, false);
    assert.ok(!absent.checked.some(c => c.ok));
    const saved = reverifyLine({ text: 'In response, what did Black play on move one? c5, and this time watch the file.' }, ctx);
    assert.equal(saved.text, 'In response, what did Black play on move one? This time watch the file.');
  }
});

test('dated reply checks a capture or piece move once on its recorded turn', () => {
  for (const human of ['w', 'b']) {
    const rec = game(1, human, 'd4 e5 dxe5 Nc6');
    const ctx = lineContext(rec, { kind: 'review', ply: 4 });
    for (const [actor, answer, ply] of [['White', 'dxe5', 3], ['Black', 'Nc6', 4]]) {
      const previous = 'What did ' + actor + ' play in reply on move two?';
      for (const san of [answer, 'Nf3', 'exd4']) {
        const text = san + ', and this time watch the file.';
        const v = verifyText(text, { ...ctx, previous });
        assert.equal(v.ok, san === answer, previous + ' ' + san);
        assert.deepEqual(v.checked.filter(c => c.ok).map(c => [c.span, c.witnesses?.[0]?.ply]),
          san === answer ? [[[0, san.length], ply]] : []);
        const line = reverifyLine({ text: previous + ' ' + text }, ctx);
        assert.equal(line.text, previous + ' ' + (san === answer ? text : 'This time watch the file.'));
      }
    }
  }
});

for (const fmt of ['full', 'compact']) {
  for (const kind of ['conditions', 'interval', 'aside', 'qualifiers', 'bounds', 'polarity', 'origin', 'predicate', 'next', 'recollection', 'fronted premise', 'action qualifiers', 'supplied reply object', 'dated reply']) test(fmt + ' reply question ' + kind, () => {
    for (const human of ['w', 'b']) {
      const rec = game(2, human, 'b4 e6 a4 d5');
      const old = game(1, 'b', 'h4 c5');
      const others = [fmt === 'full' ? old : compact(old)];
      const ctx = () => lineContext(rec, { kind: 'review', ply: 4 }, { others });
      const actor = human === 'w' ? 'I' : 'you';
      function check(question, ok, elapsed, retainQuestion = true, operator) {
        const answer = 'e6, and this time watch the file.';
        const v = verifyText(answer, { ...ctx(), previous: question });
        assert.equal(v.ok, ok, question);
        const yes = v.checked.filter(c => c.ok);
        assert.equal(yes.length, Number(ok), question);
        if (ok) {
          assert.deepEqual(yes[0].span, [0, 2]);
          assert.deepEqual(yes[0].witnesses.map(w => [w.game, w.ply, w.san]), [[2, 2, 'e6']]);
          assert.equal(yes[0].interval?.elapsedMs, elapsed);
          if (elapsed !== undefined) {
            assert.equal(!!yes[0].interval.strict, operator ? operator.length === 1 : /under|less than/.test(question));
          }
        }
        const line = reverifyLine({ text: question + ' ' + answer }, ctx());
        assert.equal(line.text, (retainQuestion ? question + ' ' : '') + (ok ? answer : 'This time watch the file.'), question);
        const positive = line.verification.checks.filter(c => c.ok && c.token === 'e6');
        assert.equal(positive.length, Number(ok), question);
        if (ok && operator) {
          const start = Date.parse(rec.moves[0].at);
          const expected = { start, end: start + elapsed, elapsedMs: elapsed, limitMs: 1000, operator,
            ...(operator.length === 1 && { strict: true }) };
          assert.deepEqual(yes[0].interval, expected);
          assert.deepEqual(positive[0].interval, expected);
        }
      }
      const stem = 'What did ' + actor + ' play ';
      if (kind === 'aside') {
        check(stem + 'on move one, after all?', true);
        check('After all, ' + stem + 'after b4 on move one?', true);
        check(stem + 'after h4 on move one, after all?', false);
        check(stem + 'after b4 on move one, after h4?', false);
        continue;
      }
      if (kind === 'qualifiers') {
        for (const ref of ['in game two', 'in this game']) {
          for (const date of [ref + ' on move one', 'on move one ' + ref]) {
            check(stem + 'after b4 ' + date + '?', true);
            check(stem + 'after h4 ' + date + '?', false);
            check(stem + 'instead of e6 after b4 ' + date + '?', false);
          }
          check(stem + 'after b4 ' + ref + ' on move two?', false);
        }
        check(stem + 'after b4 in game one on move one?', false);
        check(stem + 'after b4 in game two on move one in game one?', false);
        continue;
      }
      if (['next', 'recollection', 'fronted premise', 'action qualifiers', 'supplied reply object', 'dated reply'].includes(kind)) {
        const start = Date.parse('2026-01-01T00:00:00Z');
        rec.moves[0].at = new Date(start).toISOString();
        rec.moves[1].at = new Date(start + 1000).toISOString();
        const reply = 'What did ' + actor + ' reply with ';
        if (kind === 'dated reply') {
          function dated(previous, san, expected) {
            const v = verifyText(san + ', and this time watch the file.', { ...ctx(), previous });
            assert.equal(v.ok, !!expected, previous);
            assert.deepEqual(v.checked.filter(c => c.ok).map(c =>
              [c.witnesses[0].game, c.witnesses[0].ply, c.witnesses[0].san, c.interval]),
            expected ? [[...expected, san, undefined]] : [], previous);
          }
          for (const relation of ['in reply', 'in response', 'in return']) {
            check(stem + relation + ' on move one?', true);
            check(stem + 'on move one ' + relation + '?', true);
            check('On move one, ' + stem + relation + ' in game two?', true);
            check(stem + relation + ' on move one after b4?', true);
            check(stem + relation + ' on move one after h4?', false);
            check(stem + 'on move one ' + relation + ' on move two?', false);
            check(stem + 'on move one ' + relation + ' illegally?', false);
            check(stem + relation + ' on move one within 1s?', true, 1000, true, '<=');
            check(stem + 'on move one ' + relation + ' under 1s?', false);
            check(stem + relation + ' on move one within 1s from game creation?', false);
            const white = 'What did White play on move one';
            dated(white + '?', 'b4', [2, 1]);
            dated(white + ' ' + relation + '?', 'b4');
            dated('What did White play ' + relation + ' on move two?', 'a4', [2, 3]);
            dated('What did Black play ' + relation + ' on move two?', 'd5', [2, 4]);
            const past = 'In game one, what did Black play ' + relation + ' on move one?';
            dated(past, 'c5', [1, 2]);
            dated(past, 'e6');
          }
          check(reply + 'on move one?', true);
          check(reply + 'on move one with check?', false);
          dated('What did White reply with on move one?', 'b4');
          continue;
        }
        if (kind === 'supplied reply object') {
          const ask = 'What did ' + actor + ' ';
          rec.moves[2].at = new Date(start + 2000).toISOString();
          check('After b4, what did Black play in reply to h4?', false);
          for (const relation of ['in reply', 'in response', 'in return']) {
            const front = 'After b4, what did ' + actor + ' play ' + relation;
            check(front + '?', true);
            check(stem + relation + ' after b4?', true);
            check(stem + 'after b4 ' + relation + '?', true);
            check('After b4, what did ' + actor + ' legally play next ' + relation + ' within 1s?', true, 1000, true, '<=');
            check(ask + 'actually play ' + relation + ' next after b4 within 1s, if you recall?', true, 1000, true, '<=');
            check(front + ' under 1s?', false);
            check(stem + relation + '?', false);
            check(front + ' on move two?', false);
            check(front + ' within 1s from game creation?', false);
            check(front.replace('play', 'illegally play') + '?', false);
            check(front.replace(actor + ' play', 'White play') + '?', false);
            check(front.replace('b4', 'h4') + '?', false);
            for (const extra of [' to h4', ' after h4', ' with check', ' instantly', ' in reply']) {
              check(front + extra + '?', false);
            }
            const previous = 'After e6, what did White play ' + relation + ' within 1s?';
            const white = verifyText('a4, and this time watch the file.', { ...ctx(), previous });
            assert.equal(white.ok, true, previous);
            assert.equal(white.checked.find(c => c.ok).witnesses[0].ply, 3);
            const wrong = verifyText('c5, and this time watch the file.', { ...ctx(), previous: front + '?' });
            assert.equal(wrong.ok, false);
            assert.ok(!wrong.checked.some(c => c.ok));
          }
          continue;
        }
        if (kind === 'action qualifiers') {
          for (const [word, ok] of [['illegally', false], ['legally', true], ['actually', true],
            ['instantly', false], ['deliberately', false], ['reluctantly', false]]) {
            const ask = 'What did ' + actor + ' ';
            for (const action of [word + ' play', 'play ' + word, word + ' play next', 'play next ' + word]) {
              for (const phrase of [ask + action + ' after b4', 'After b4, ' + ask + action]) {
                check(phrase + ' within 1s, if you recall?', ok, 1000, true, '<=');
              }
            }
            check(ask + word + ' play after b4?', ok);
            check(ask + 'play ' + word + ' after b4?', ok);
            check(ask + word + ' play next, if you recall, after b4 within 1s?', ok, 1000, true, '<=');
          }
          for (const phrase of ['White legally play', actor + ' actually illegally play', actor + ' legally play illegally']) {
            check('What did ' + phrase + ' after b4 within 1s?', false);
          }
          rec.moves[2].at = new Date(start + 2000).toISOString();
          for (const [word, answer, supported] of [['legally', 'a4', true], ['illegally', 'a4', false],
            ['legally', 'a3', false], ['automatically', 'a4', false]]) {
            const previous = 'After e6, what did White ' + word + ' play next within 1s?';
            const result = verifyText(answer + ', and this time watch the file.', { ...ctx(), previous });
            assert.equal(result.ok, supported, previous);
            assert.deepEqual(result.checked.filter(c => c.ok).map(c => c.witnesses[0].ply), supported ? [3] : []);
          }
          check(stem + 'legally after a3 within 1s?', false);
          check(stem + 'legally after b4 under 1s?', false);
          check(stem + 'legally after b4 within 1s from game creation?', false);
          continue;
        }
        const questions = {
          next: [stem + 'next after b4 within 1s', reply + 'next within 1s after b4',
            stem + 'after b4 on the next turn within 1s', 'What did ' + actor + ' next play after b4 within 1s'],
          recollection: [stem + 'after b4 within 1s, if you recall',
            reply + 'within 1s after b4, as I remember', stem + 'next after b4 within 1s, if I recall correctly', 'If you recall, ' + stem + 'after b4 within 1s'],
          'fronted premise': ['After b4, ' + stem + 'next within 1s',
            'After b4, ' + reply + 'next within 1s, if you recall'],
        };
        for (const phrase of questions[kind]) {
          check(phrase + '?', true, 1000, true, '<=');
          check(phrase.replace('within', 'under') + '?', false);
          check(phrase.replace('b4', 'a3') + '?', false);
          check(phrase + ', measured from game creation?', false);
        }
        for (const extra of ['if you recall from game creation', 'if you recall, on the clock',
          'if you recall, after h4', 'next week', 'if you recall, in under 1 second']) {
          check(stem + 'next after b4 within 1s, ' + extra + '?', false);
        }
        continue;
      }
      if (kind === 'origin' || kind === 'predicate') {
        const start = Date.parse('2026-01-01T00:00:00Z');
        rec.createdAt = new Date(start - 500).toISOString();
        rec.moves[0].at = new Date(start).toISOString();
        rec.moves[1].at = new Date(start + 900).toISOString();
        const q = 'What did ' + actor + ' reply with ';
        if (kind === 'predicate') {
          for (const form of [q + 'in under 1s after b4', q + 'after b4 in under 1s',
            'In under 1s, ' + q + 'after b4', q + 'after b4, after all, under 1s',
            q + 'after all, in under 1s after b4', q + 'in under 1s, after 1.b4 on move one',
            stem + 'after b4 as Black under 1s', stem + 'after b4 under 1s as Black']) {
            check(form + '?', true, 900, true, '<');
            check(form.replace('1s', '900ms') + '?', false);
          }
          for (const bad of ['roughly under 1s after b4', 'under 1s after h4',
            'under 1s after b4 as White', 'under 1s after b4, unless I am wrong about the clock']) {
            check(q + bad + '?', false);
          }
        } else {
          const reply = stem + 'after b4, at most 1s';
          for (const origin of ['measured from game creation', 'timed from when the game was created',
            'from the start of the game', 'counting from the first move and from game creation',
            'measured from my clock', 'measured from the last move']) {
            check(reply + ', ' + origin + '?', false);
            check(origin + ', ' + reply + '?', false);
          }
          check(reply + ', measured from the first move?', true, 900, true, '<=');
          check('Timed from the first move, ' + reply + '?', true, 900, true, '<=');
          check(reply + ', measured from the first move, from the first move?', false);
          check(stem + 'after b4, more than 1s, measured from game creation?', false);
          rec.moves[2].at = new Date(start + 1500).toISOString();
          rec.moves[3].at = new Date(start + 1900).toISOString();
          const later = q + 'within 1s after a4';
          const answer = 'd5, and this time watch the file.';
          const adjacent = verifyText(answer, { ...ctx(), previous: later + '?' });
          assert.equal(adjacent.ok, true);
          assert.equal(adjacent.checked[0].interval.start, start + 1500);
          const different = verifyText(answer, { ...ctx(), previous: later + ', measured from the first move?' });
          assert.equal(different.ok, false);
          assert.ok(!different.checked.some(c => c.ok));
        }
        continue;
      }
      if (kind === 'polarity') {
        const start = Date.parse('2026-01-01T00:00:00Z');
        rec.moves[0].at = new Date(start).toISOString();
        const q = stem + 'after b4 on the next turn, ';
        for (const ms of [999, 1000, 1001]) {
          rec.moves[1].at = new Date(start + ms).toISOString();
          for (const [operator, ok, forms] of [
            ['>=', ms >= 1000, ['in no less than one second', 'at least 1s', 'not less than 1000 ms', 'not under 1000ms']],
            ['<=', ms <= 1000, ['in no more than 1000 milliseconds', 'at most 1 sec', 'within 1000ms', 'not over 1 second']],
            ['<', ms < 1000, ['in less than 1s', 'under 1000 msec']],
            ['>', ms > 1000, ['more than 1 second', 'over 1000 ms']],
          ]) {
            for (const form of forms) check(q + form + '?', ok, ms, true, operator);
          }
          check(stem + 'instead of c5 at most 1s after b4?', ms <= 1000, ms, true, '<=');
          check('No less than 1s, ' + stem + 'after b4?', ms >= 1000, ms, true, '>=');
        }
        for (const invalid of ['almost under 2s', 'not quite less than ten seconds', 'not within 10s', 'within 1s, or more',
          'having spent less than ten seconds', 'under 10s remaining', 'at least 1s, within 10s',
          'no less than 1s on the clock', 'over 1s of thinking', 'roughly, within ten seconds']) {
          check(q + invalid + '?', false);
        }
        continue;
      }
      if (kind === 'bounds') {
        const q = stem + 'after b4 on the next turn, ';
        check(q + 'in under 1 sec?', false);
        const start = Date.parse('2026-01-01T00:00:00Z');
        rec.moves[0].at = new Date(start).toISOString();
        for (const ms of [1001, 1000, 999]) {
          rec.moves[1].at = new Date(start + ms).toISOString();
          for (const unit of ['one second', '1 sec', '1s', '1000 ms']) {
            check(q + 'in under ' + unit + '?', ms < 1000, ms);
            check(q + 'within ' + unit + '?', ms <= 1000, ms);
          }
          check('In less than 10s, ' + stem + 'after b4?', true, ms);
        }
        for (const invalid of ['in under a tick', 'in 1s', 'in 1second', 'in about 1 sec', 'after 1s',
          'within 2s of thinking', 'within 2s on the clock', 'within 2s, in under 1s']) {
          check(q + invalid + '?', false);
        }
        delete rec.moves[0].at;
        check(q + 'in under 10s?', false);
        check(stem + 'after b4?', true);
        continue;
      }
      if (kind === 'conditions') {
        for (const cue of ['instead of', 'rather than']) {
          const q = 'What did ' + actor + ' play ' + cue + ' ';
          for (const date of ['after b4 on move one', 'on move one after b4', 'after 1.b4']) {
            check(q + 'd5 ' + date + '?', true);
            check(q + '1...d5 ' + date + '?', true);
            check(q + 'e6 ' + date + '?', false);
          }
          check(q + 'd5 after 1...b4?', false, undefined, false);
          check('What did White play ' + cue + ' d5 after b4 on move one?', false);
          for (const suffix of ['d5 after h4', 'd5 on move one after h4', 'd5 after b4 on move two',
            'd5 after b4 on move one on move two', 'a2 after b4', 'd5 after b4 in game one',
            'd5 after b4 after h4', "d5 after Black's b4"]) {
            check(q + suffix + '?', false);
          }
        }
        continue;
      }
      const q = 'What did Black play in response to b4 on the next turn';
      check(q + '?', true);
      check(q + ', within one second?', false);
      rec.moves[0].at = '2026-01-01T00:00:01.000Z';
      rec.moves[1].at = '2026-01-01T00:00:02.001Z';
      check(q + ', within one second?', false);
      check(q + ', within ten seconds?', true, 1001);
      check('Within 10 seconds, what did Black play after b4?', true, 1001);
      check('What did Black play rather than d5 within ten seconds after b4?', true, 1001);
      check(q + ', within ten seconds of thinking?', false);
      check(q + ', within one second, within ten seconds?', false);
      check(q + ', within a minute?', false);
      rec.moves[1].at = '2026-01-01T00:00:02.000Z';
      check(q + ', within one second?', true, 1000);
      const saved = rec.moves[0].fenAfter;
      rec.moves[0].fenAfter = rec.moves[1].fenAfter;
      check(q + ', within ten seconds?', false);
      rec.moves[0].fenAfter = saved;
      for (const at of ['invalid', '2026-01-01T00:00:00.999Z', undefined]) {
        rec.moves[1].at = at;
        check(q + ', within one second?', false);
        check(q + '?', true);
      }
    }
  });
}

for (const fmt of ['full', 'compact']) {
  for (const kind of ['chronology', 'exclusion']) test(fmt + ' reply question ' + kind, () => {
    for (const human of ['w', 'b']) {
      const old = game(1, 'w', 'b4 d5 a4');
      const others = [fmt === 'full' ? old : compact(old)];
      const at = ply => lineContext(game(2, human, 'b4 e6 a4 d5'), { kind: 'review', ply }, { others });
      const stale = { ...at(4), reviewLinks: [{ ply: 3, fenAfter: 'stale' }] };
      const tail = ', and this time watch the file.';
      const advice = 'This time watch the file.';
      const actor = human === 'w' ? 'I' : 'you';
      const check = (q, token, ply, ctx = stale, num = 2) => {
        const answer = token + tail;
        const result = verifyText(answer, { ...ctx, previous: q });
        assert.equal(result.ok, !!ply, q + ' ' + token);
        const yes = result.checked.filter(c => c.ok);
        assert.equal(yes.length, Number(!!ply), q);
        if (!ply) return;
        assert.deepEqual(yes[0].span, [0, token.length]);
        assert.deepEqual(yes[0].witnesses.map(w => [w.game, w.ply, w.san]),
          [[num, ply, token.split('.').at(-1)]]);
      };
      if (kind === 'chronology') {
        for (const time of ['on the next turn', 'on the very next move']) {
          for (const action of ['answer', 'reply to', 'respond to']) {
            const q = 'Which opening move did ' + actor + ' ' + action + ' ' + time + '?';
            check(q, 'b4', 1);
            check(q, 'e6', 0);
            check(q, 'b4', 0, at(1));
          }
          const q = 'What did Black play in response to b4 ' + time + '?';
          check(q, 'e6', 2);
          check(q, 'b4', 0);
          check('What did White play ' + time + ' in reply to 1...e6?', 'a4', 3);
          check('What did Black play in reply to b4 ' + time + ' on move two?', 'd5', 0);
        }
        continue;
      }
      for (const cue of ['instead of', 'rather than']) {
        check('What did Black play ' + cue + ' 1...d5?', 'e6', 2);
        check('What did Black play ' + cue + ' 1...e6?', 'e6', 0);
        check('What did Black play ' + cue + ' d5 in response to b4?', 'e6', 0, at(1));
        check('What did Black play ' + cue + ' e6 in response to b4 on move two?', 'd5', 0);
        check('What did Black play ' + cue + ' e6 in response to h4?', 'd5', 0);
        check('In response to b4, what did Black play ' + cue + ' d5 on move one?', 'e6', 2);
        for (const named of ['b4', '1.b4']) {
          for (const alt of ['e6', '1...e6', 'd5', '1...d5']) {
            const actual = alt.endsWith('e6');
            const q = 'What did Black play ' + cue + ' ' + alt + ' in response to ' + named + '?';
            check(q, 'e6', actual ? 0 : 2);
            check('What did ' + actor + ' play in reply to ' + named + ' ' + cue + ' ' + alt + ' on the next turn?',
              '1...e6', actual ? 0 : 2);
            const line = reverifyLine({ text: q + ' e6' + tail }, stale);
            assert.equal(line.text, q + ' ' + (actual ? advice : 'e6' + tail), q);
            const raw = verifyText(q + ' e6' + tail, stale);
            assert.equal(raw.ok, !actual, q);
            const answer = raw.checked.filter(c => c.ok && c.span?.[0] > q.length);
            assert.equal(answer.length, Number(!actual), q);
            if (!actual) assert.deepEqual(answer[0].span, [q.length + 1, q.length + 3]);
            const receipts = line.verification.checks.filter(c => c.ok);
            assert.deepEqual(receipts.map(c => c.witnesses?.[0].ply),
              [...(named === 'b4' ? [] : [1]), ...(actual ? [] : [2])], q);
          }
        }
        check('What did White play ' + cue + ' a4 on move two?', 'a4', 0);
        check('What did White play ' + cue + ' h4 on move two?', 'a4', 3);
        check('What did Black play ' + cue + ' e6 in reply to b4 in game one?', 'd5', 2, stale, 1);
        for (const alt of ['that', '1.d5', '2...d5', 'h2', 'd5 or e6']) {
          check('What did Black play ' + cue + ' ' + alt + ' in response to b4?', 'e6', 0);
        }
      }
    }
  });
}

for (const fmt of ['full', 'compact']) test(fmt + ' a retained question selects the turn and player for move advice', () => {
  for (const human of ['w', 'b']) {
    const prior = game(1, 'w', 'h4 d5 b4');
    const others = [fmt === 'full' ? prior : compact(prior)];
    const g = game(2, human, 'b4 e6 a4 d5');
    const live = lineContext(g, { kind: human === 'w' ? 'reaction' : 'move', ply: 3 }, { others });
    const end = lineContext(g, { kind: 'review', ply: 4 }, { others });
    const ref = { ply: 3, label: '2.a4' };
    const first = 'What was the first move of this game?';
    const latest = 'What did White just play?';
    const tail = ', and this time check the file.';
    const advice = 'This time check the file.';
    for (const [question, token, ply, num = 2] of [
      [first, 'b4', 1], [first, 'a4', 0], [first, '2.a4', 0], [first, '1.b4', 1],
      [latest, 'a4', 3], [latest, 'b4', 0], [latest, '1.b4', 0],
      ['What did Black just play?', 'a4', 0],
      ['What did White open with?', 'b4', 1], ['What was Black’s first move?', 'b4', 0],
      ['What was Black’s first move?', 'e6', 2], ['What was my first move?', 'b4', human === 'b' ? 1 : 0],
      ['What did you play on move one?', 'e6', human === 'b' ? 2 : 0],
      ['What did I play on move one?', 'b4', human === 'b' ? 1 : 0],
      ['What was the first move of game one?', 'h4', 1, 1],
      ['What was the first move of game one?', 'b4', 0], ['What was the first move of game nine?', 'b4', 0],
      ...['if you recall', 'if I may ask', 'can you remember', 'as I understand it', 'as you recall', 'as you know'].flatMap(aside => [
        [`What was the first move of this game, ${aside}?`, 'b4', 1],
        [`What was the first move of this game, ${aside}?`, 'e6', 0],
        [`What did White open with, ${aside}?`, 'b4', 1],
        [`What did Black open with, ${aside}?`, 'e6', 2],
        [`What was Black's first move, ${aside}?`, '1...e6', 2],
        [`What was the first move, ${aside}?`, '1...e6', 0],
        [`What did White just play, ${aside}?`, 'a4', 3],
        [`What was my first move, ${aside}?`, 'e6', human === 'w' ? 2 : 0],
        [`What was your first move, ${aside}?`, 'e6', human === 'b' ? 2 : 0],
      ]),
      ...['Black’s', 'White’s', 'my', 'your'].flatMap(owner => {
        const black = owner === 'Black’s' || owner === (human === 'b' ? 'your' : 'my');
        return ['', 'very ', 'absolute '].flatMap(modifier => {
          const q = `What was ${owner} ${modifier}first move, as you remember it?`;
          return [[q, 'b4', black ? 0 : 1], [q, 'e6', black ? 2 : 0]];
        });
      }),
      ...['your', 'my', 'Black’s', 'White’s'].flatMap(owner => {
        const black = owner === 'Black’s' || owner === (human === 'b' ? 'your' : 'my');
        return [
          [`What was listed on ${owner} score sheet as the first move of this game?`, false],
          [`What was ${owner} recollection of the first move?`, false],
          [`What did ${owner} notes say was the first move?`, false],
          [`What was ${owner} very first move on my scoresheet?`, black],
          [`What was ${owner} record of Black’s first move?`, true],
        ].flatMap(([q, reply]) => [[q, 'b4', reply ? 0 : 1], [q, 'e6', reply ? 2 : 0]]);
      }),
      ...['my opponent', 'your opponent', 'Black', 'White', 'Pat'].flatMap(player => {
        const black = player === 'Black' || player === (human === 'b' ? 'my opponent' : 'your opponent');
        return [
          `What was ${player}’s choice of opening move?`,
          `What was ${player}’s very first move?`,
          `What did ${player} choose on move one?`,
          `What was the opening move that ${player} chose?`,
          `What was the first move which ${player} actually made?`,
          `What was the first move ${player} picked?`,
          `What was the opening move selected by ${player}?`,
        ].flatMap(q => [[q, 'b4', black || player === 'Pat' ? 0 : 1], [q, 'e6', black ? 2 : 0]]);
      }),
      ...['Black', 'White', 'my opponent', 'your opponent', 'Pat'].flatMap(actor => {
        const black = actor === 'Black' || actor === (human === 'b' ? 'my opponent' : 'your opponent');
        const played = actor === 'Pat' ? 0 : black ? 2 : 1;
        // White's first turn has no predecessor. An answer also needs a
        // recorded reply, even when the candidate has the right date.
        return [
          ['chose', played], ['chose to play', played], ['chose not to play', 0],
          ['decided to avoid', 0], ['did not play', 0], ['chose to consider', 0],
          ['chose to answer', black ? 1 : 0], ['chose to defend against', black ? 1 : 0],
          ['replied to', black ? 1 : 0], ['replied with', black ? 2 : 0],
          ['chose to reply', 0],
        ].flatMap(([verb, expected]) => {
          const q = `What was the opening move that ${actor} ${verb}?`;
          return [[q, 'b4', expected === 1 ? 1 : 0], [q, 'e6', expected === 2 ? 2 : 0]];
        });
      }),
      ['What did Black choose not to play on move one?', 'e6', 0],
      ['What was the opening move Black chose not to play?', '1...e6', 0],
      ['What did Black reply with?', 'a4', 0],
      ['Which opening move did Black choose to answer?', 'b4', 1],
      ['Which opening move did Black choose to answer with?', 'e6', 2],
      ['What did Black avoid on move one?', 'e6', 0],
      ['What was the opening move Black chose to answer or play?', 'b4', 0],
      ['What was the opening move that Pat wanted to answer?', 'b4', 0],
      ['Which move did White just answer?', 'e6', 2],
      ['Which move did White just reply with?', 'a4', 3],
      ['What did Black choose to answer on move one?', 'b4', 1],
      ['What did Black reply with on move one?', 'e6', 2],
      ['Which move did White reply to on move two?', '1...e6', 2],
      ['Which move did White reply with on move two?', 'a4', 3],
      ['What was the first move Black played in reply to?', 'b4', 1],
      ...['Black', human === 'b' ? 'you' : 'I', human === 'b' ? 'my opponent' : 'your opponent'].flatMap(actor =>
        ['in reply to', 'in response to'].flatMap(relation => [
          [`What was the opening move that ${actor} played ${relation}?`, 'b4', 1],
          [`What was the opening move that ${actor} played ${relation} b4?`, 'b4', 0],
          [`What did ${actor} play ${relation} b4 on move one?`, 'e6', 2],
          [`What did ${actor} play ${relation} h4 on move one?`, 'e6', 0],
          [`What did ${actor} play ${relation} h4 on move one?`, 'b4', 0],
          [`${relation} 1.b4, what did ${actor} play on move one?`, '1...e6', 2],
          [`${relation} h4, what did ${actor} play on move one?`, '1...e6', 0],
        ])),
      ['What did Black play in response to White’s 1.b4?', 'e6', 2],
      ['What did Black play in response to Black’s b4 on move one?', 'e6', 0],
      ['What did Black play in response to b4 or h4 on move one?', 'e6', 0],
      ['What did Black play in response to that on move one?', 'b4', 0],
      ['In response to b4, or h4, what did Black play on move one?', 'e6', 0],
      ['What did Black play in response to b4 on move one in game one?', 'd5', 0],
      ['What did your opponent play in response to your 1.h4 in game one?', 'd5', 2, 1],
      ['What did White play in response to 1...e6 on move two?', 'a4', 3],
      ['What did White play in response to 1...e6 on move two?', 'e6', 0],
      ['What did White just play in response to e6?', 'a4', 3],
      ['What did White just play in response to b4?', 'a4', 0],
      ['What did Black reply to b4 with on move one?', 'e6', 2],
      ['What did Black reply with to h4 on move one?', 'e6', 0],
      ['What was Black’s response to 1.b4?', 'e6', 2],
      ['What was Black’s response to h4?', 'e6', 0],
      ['What did Pat play in reply to b4 on move one?', 'e6', 0],
      ['What did Black play as White in reply to b4 on move one?', 'e6', 0],
      ['What was the first move Black replied to b4 with?', 'e6', 2],
      ['What was White’s opening move that Black answered?', 'b4', 1],
      ['What was Black’s opening move that Black answered?', 'b4', 0],
      ['What was the opening move that Black chose to answer as White?', 'b4', 0],
      ['What was the opening move that Black chose to answer?', '1...e6', 0],
      ['What was the first move your opponent answered in game one?', 'h4', 1, 1],
      ['What was the first move my opponent answered in game one?', 'h4', 0, 1],
      ['What was my opponent’s choice of opening move in game one?', 'h4', 1, 1],
      ['What was the first move that your opponent chose in game one?', 'd5', 2, 1],
      ['What was White’s first move that Black chose?', 'b4', 0],
      ['What was my opponent’s first move as Black?', 'e6', human === 'b' ? 2 : 0],
      ['What was listed on my opponent’s score sheet as the opening move?', 'b4', 1],
      ['What was the opening move decided on by Black?', 'e6', 2],
      ['What was the first move that Black chose?', '1.b4', 0],
      ...['White’s', 'Black’s', 'my', 'your', 'their', 'Pat’s', 'your opponent’s'].flatMap(owner => {
        const unknown = owner === 'Pat’s' || owner === 'their';
        const black = owner === 'Black’s' || (owner === 'your' ? human === 'b'
          : (owner === 'my' || owner === 'your opponent’s') && human === 'w');
        return ['choice of opening move', 'choice for the first move', 'selection for the opening move',
          'pick as a first move', 'very first choice of move on move one'].flatMap(phrase => {
          const q = `What was ${owner} ${phrase}?`;
          return [[q, 'b4', unknown || black ? 0 : 1], [q, 'e6', black ? 2 : 0]];
        });
      }),
      ['What was Black’s choice of opening move in game one?', 'd5', 2, 1],
      ['What was your selection for the first move in game one?', 'h4', 1, 1],
      ['What was my choice of opening move in game one?', 'h4', 0],
      ['What was Black’s recollection of the first move?', 'b4', 1],
      ['What was listed in Black’s notes as the opening move?', 'e6', 0],
      ['What was your record of Black’s choice of opening move?', 'e6', 2],
      ['What was Black’s choice for the first move as White?', 'b4', 0],
      ['What was Black’s choice of White’s opening move?', 'b4', 0],
      ['What was the choice by Pat for the opening move?', 'b4', 0],
      ['What was the first move chosen by Pat?', 'b4', 0],
      ['What was the first move selected by the player with Black?', 'e6', 2],
      ['What was White’s selection for the opening move?', '1...e6', 0],
      ['What was Black’s choice of opening move on move two?', 'e6', 0],
      ...['White', 'Black', 'I', 'you', 'Pat'].flatMap(player => {
        const black = player === 'Black' || player === (human === 'b' ? 'you' : 'I');
        return [
          `What did ${player} choose on move one?`,
          `What move did ${player} make on move one?`,
          `What did ${player} choose as an opening move?`,
          `What did ${player} select as the first move, as you recall?`,
          `What did ${player} play on move one?`,
        ].flatMap(q => [[q, 'b4', black || player === 'Pat' ? 0 : 1], [q, 'e6', black ? 2 : 0]]);
      }),
      ...['White', 'Black'].flatMap(color =>
        [`by the player with ${color}`, `for the ${color} pieces`, `by the ${color} player`].flatMap(agent => [
          [`What was the first move ${agent}?`, 'b4', color === 'White' ? 1 : 0],
          [`What was the first move ${agent}?`, 'e6', color === 'Black' ? 2 : 0],
        ])),
      ['What was the first move by the player with Pat?', 'b4', 0],
      ['What was White’s first move for the Black pieces?', 'b4', 0],
      ['What was your answer to White’s first move?', 'b4', 0],
      ['What was the first move for this game?', 'b4', 1],
      ...['for', 'by', 'as'].flatMap(prep => [
        [`What was the first move ${prep} Black?`, 'e6', 2],
        [`What was the first move ${prep} Black?`, 'b4', 0],
      ]),
      ['What was the first move for you?', 'e6', human === 'b' ? 2 : 0],
      ['What was your very first move as Black?', 'e6', human === 'b' ? 2 : 0],
      ['What was your very first move in game one?', 'h4', 1, 1],
      ['What was Black’s very first move, if I may ask?', '1.b4', 0],
      ['What was Black’s very first move, if you recall?', '1...e6', 2],
      ['What was White’s very last move?', 'a4', 3],
      ['What was Black’s very last move?', 'a4', 0],
      ["What was the game's very first move, for example?", 'b4', 1],
      ['For Black, what was the very first move?', 'e6', 2],
      ['What was the first move made by Black?', 'e6', 2],
      ['What was their very first move?', 'b4', 0],
      ['What was Pat’s very first move?', 'b4', 0],
      ['What did Pat open with?', 'b4', 0],
      ['What did your opponent open with?', 'e6', human === 'w' ? 2 : 0],
      ['What was the first move by Pat?', 'b4', 0],
      ['What did Black actually open with, if you recall?', 'e6', 2],
      ['What was the first move after the opening?', 'b4', 0],
      ['What was the first move you made, if I may ask?', 'e6', human === 'b' ? 2 : 0],
      ['What did you play on move one last game, if I may ask?', 'h4', 1, 1],
      ['What was the first move by Black in game one, if you recall?', 'd5', 2, 1],
      ['What was the first move of game one in this game?', 'b4', 0],
      ['What did White play on move one, on move two?', 'b4', 0],
      ['What was Black’s first move as White?', 'e6', 0],
      ['Ready?', 'a4', 3],
    ]) {
      const answer = token + tail;
      for (const ctx of [live, { ...end, reviewLinks: [ref] }]) {
        const result = verifyText(answer, { ...ctx, previous: question });
        assert.equal(result.ok, !!ply, question + ' ' + answer);
        if (!ply && question.includes('chose')) assert.ok(!result.checked.some(c => c.ok), question);
        if (ply) {
          const proof = result.checked.find(c => c.witnesses);
          assert.deepEqual(proof.span, [0, token.length]);
          assert.deepEqual(proof.witnesses.map(w => [w.game, w.ply, w.san]), [[num, ply, token.split('.').at(-1)]]);
        }
      }
      if (num === 2 && !question.includes('game one') && !question.includes('nine')) {
        const line = reverifyLine({ text: question + ' ' + answer }, live);
        assert.equal(line.text, question + ' ' + (ply ? answer : advice));
      }
    }
    // Even if the question is cut for impossible notation, a real
    // current move cannot become the answer in its place.
    for (const premise of ['1...b4', '2.b4']) {
      const q = 'What did Black play in response to ' + premise + ' on move one?';
      for (const token of ['e6', 'a4']) {
        const raw = verifyText(token + tail, { ...live, previous: q });
        assert.ok(!raw.ok && !raw.checked.some(c => c.ok));
        const line = reverifyLine({ text: q + ' ' + token + tail }, live);
        assert.equal(line.text, advice);
        assert.ok(!line.verification.checks.some(c => c.ok));
        const review = { summary: q + ' ' + token + tail, strengths: [{ text: q + ' ' + token + tail, refs: [ref] }] };
        checkReview(review, end);
        assert.ok(!review.strengths[0].text.includes(token + tail));
        assert.ok(!review.summary.includes(token + tail));
      }
    }
    const stale = { ...end, reviewLinks: [{ ...ref, fenAfter: 'stale' }] };
    const q = 'In response to 1.b4, what did Black play on move one?';
    const supplied = verifyText(q + ' e6' + tail, stale);
    assert.deepEqual(supplied.checked.filter(c => c.witnesses).map(c =>
      [c.token, c.span, c.witnesses[0].ply]), [['1.b4', [15, 19], 1], ['e6', [q.length + 1, q.length + 3], 2]]);
    const latestReply = verifyText('a4' + tail, { ...stale, previous: 'What did White just play in response to e6?' });
    assert.ok(!latestReply.ok && !latestReply.checked.some(c => c.ok));
    const question = 'What was the opening move that Black chose to answer?';
    const pending = lineContext(game(2, human, 'b4'), { kind: 'review', ply: 1 }, { others });
    for (const context of [pending, end]) {
      const review = { summary: question + ' b4' + tail, strengths: [
        { text: question + ' b4' + tail, refs: [{ ...ref, fenAfter: 'stale' }] },
      ] };
      checkReview(review, context);
      const expected = question + ' ' + (context === pending ? advice : 'b4' + tail);
      assert.equal(review.summary, expected);
      assert.equal(review.strengths[0].text, expected);
    }
    const text = first + ' b4' + tail;
    const review = { headline: first, summary: text, strengths: [
      { text: 'b4' + tail, refs: [ref] }, { text, refs: [ref] },
      ...[[ref, { ply: 1 }], [{ ...ref, fenAfter: 'stale' }]].map(refs => ({ text: latest + ' a4' + tail, refs })),
    ] };
    checkReview(review, end);
    assert.equal(review.summary, text);
    assert.deepEqual(review.strengths.map(s => s.text), [advice, text, latest + ' ' + advice, latest + ' ' + advice]);
    for (const gap of ['Ready?', latest, 'Keep looking.', 'Did you like the first move?']) {
      const line = first + ' ' + gap + ' a4' + tail;
      assert.equal(reverifyLine({ text: line }, live).text, line);
    }
    const cut = reverifyLine({ text: first + ' Notation 78.Qxa8#. a4' + tail }, live);
    assert.equal(cut.text, first + ' a4' + tail);
    assert.equal(reverifyLine(cut, live), null);
    assert.equal(verifyText('b4' + tail, { ...live, previous: first, history: [] }).ok, false);
    const proof = verifyText(text, live).checked.find(c => c.witnesses);
    assert.deepEqual(proof.span, [first.length + 1, first.length + 3]);
    assert.equal(proof.witnesses[0].ply, 1);
  }
});

for (const store of [x => x, compact]) {
  test('order binds the two recorded events and their actors in the same game', () => {
    const prior = store(game(1, 'w', 'e4 a6 Bc4 e6'));
    const g = game(2, 'b', 'c4 Nf6 d4');
    const ctx = lineContext(g, { kind: 'reaction', ply: 2 }, { others: [prior] });
    for (const [left, right, before] of [
      ['you played 2.Bc4', 'I played 1...a6', false],
      ['I played 1...a6', 'you played 2.Bc4', true],
    ]) {
      for (const word of ['before', 'after']) {
        const text = 'Last game ' + left + ' ' + word + ' ' + right + '.';
        assert.equal(verifyText(text, ctx).ok, before === (word === 'before'), text);
      }
    }
    for (const word of ['after', 'before']) {
      const line = 'What did Black play on move one ' + word + ' c4? Nf6, and this time watch the center.';
      assert.equal(reverifyLine({ text: line }, ctx).text.includes('Nf6'), word === 'after');
    }
  });

  test('a win by resignation is not a checkmate and a game ordinal is not a piece count', () => {
    const prev = Array.from({ length: 5 }, (_, i) => store(game(i + 1, 'w', i ? 'd4 d5' : 'f3 e5 g4 Qh4#')));
    prev[0].termination = 'checkmate';
    const ctx = lineContext(game(6, 'w', 'e4'), { kind: 'intro', ply: 0 }, { others: prev });
    for (const count of ['one', 'two']) {
      const intro = 'Five games, five wins for me, and ' + count + ' of those I finished with checkmate.';
      assert.equal(verifyText(intro, ctx).ok, count === 'one');
      assert.ok(reverifyLine({ text: intro }, ctx).text.includes('five wins'));
    }
    assert.ok(verifyText('Make me work for number six.', ctx).ok);
    assert.ok(!verifyText('Make me work for number seven.', ctx).ok);
  });

  test('same numbered move needs the same player, date and action', () => {
    const g = game(2, 'w', 'd4 d5 Nc3');
    for (const [moves, side, match] of [['e4 e5 Nc3', 'w', true], ['Nc3 e5 e4', 'w', false], ['e4 e5 Nc3', 'b', false]]) {
      const ctx = lineContext(g, { kind: 'reaction', ply: 3 }, { others: [store(game(1, side, moves))] });
      assert.equal(verifyText('Nc3, the same second move as last game.', ctx).ok, match);
    }
  });
}

for (const store of [x => x, compact]) {
  test('cross-color pawn moves, offers and losses use both boards', () => {
    const past = game(1, 'w', 'a4 e5 Nc3 d5 Nb5 a6');
    const g = game(2, 'b', 'e4 a5');
    const ctx = lineContext(g, { kind: 'reaction', ply: 2 }, { others: [store(past)] });
    for (const [draft, expected] of [
      ['You played a4 as White last game, now a5 as Black.', true],
      ['I played a4 as White last game, now a5 as Black.', false],
      ['You played b4 as White last game, now a5 as Black.', false],
      ['You played a4 as Black last game, now a5 as White.', false],
      ['1...a5 shows up every game.', false],
      ['1...a5 shows up every game you play as Black.', true],
    ]) assert.equal(verifyText(draft, ctx).ok, expected, draft);
    const rec = game(2, 'w', 'e4 e5 Nf3 a6 Nxe5');
    const prior = game(1, 'w', 'e4 d5 Nf3 d4 Ne5');
    const position = lineContext(rec, { kind: 'reaction', ply: 5 }, { others: [store(prior)] });
    assert.ok(!verifyText('Knights landing where a pawn can take them have shown up in every game.', position).ok);
  });

  test('an uncastled run ends at a short game, including when the seats change', () => {
    const score = 'a3 a6 b3 b6 c3 c6 d3 d6 e3 e6 f3 f6 g3 g6 h3 h6 a4 a5 b4 b5';
    const rec = game(3, 'w', score);
    const others = [game(1, 'w', 'a4 a5'), game(2, 'b', score)].map(store);
    const ctx = lineContext(rec, { kind: 'review', ply: 20 }, { others });
    for (const ordinal of ['second', 'third']) {
      const raw = 'You reached move ten uncastled for the ' + ordinal + ' game running.';
      const v = verifyText(raw, ctx);
      assert.equal(v.ok, ordinal === 'second', JSON.stringify(v.checked));
      if (v.ok) assert.deepEqual(v.checked.find(c => c.witnesses?.length === 2).witnesses.map(w => w.ply), [19, 20]);
    }
  });

  test('exposure on landing is not necessarily a loss', () => {
    const line = 'e4 c6 Nc3 d5 Nb5 e5';
    const g = game(2, 'w', line + ' Nc7+');
    const ctx = lineContext(g, { kind: 'review', ply: 7 }, { others: [store(game(1, 'w', line))] });
    for (const [word, truth] of [['have shown up', true], ['have cost you', false]]) {
      const v = verifyText('Knights landing where a pawn can take them ' + word + ' in every game.', ctx);
      assert.equal(v.ok, truth, JSON.stringify(v.checked));
    }
  });
}

test('a universal defense needs each game, and a count inside advice is not a past event', () => {
  const old = game(1, 'w', 'e4 e5 Nf3');
  const g = game(2, 'b', 'e4 c5');
  for (const prior of [old, compact(old)]) {
    const ctx = lineContext(g, { kind: 'reaction', ply: 2 }, { others: [prior] });
    assert.equal(verifyText("Missing my threats shows up in every one of our games.", ctx).ok, false);
    assert.equal(verifyText('Last game you played 2.Nf3; before you move a piece twice, ask why.', ctx).ok, true);
    assert.equal(verifyText('Last game you played 2.Nf3; you hung a bishop twice.', ctx).ok, false);
  }
});

test('a run counts consecutive games through this turn, or an explicit earlier window', () => {
  const line = 'a3 a6 b3 b6 c3 c6 d3 d6 e3 e6 f3 f6 g3 g6 h3 h6 a4 a5 b4 b5';
  for (const store of [g => g, compact]) {
    const ctx = lineContext(game(3, 'w', line), { kind: 'review', ply: 20 },
      { others: [game(1, 'w', 'a3'), game(2, 'b', line)].map(store) });
    assert.equal(verifyText('You reached move ten uncastled for the second game running in earlier games.', ctx).ok, false);
    const now = game(3, 'w', 'e4 d5 Nc3');
    for (const [score, ok] of [['e4 e5 Nc3', true], ['d4 d5 Nf3', false]]) {
      const reaction = lineContext(now, { kind: 'reaction', ply: 3 },
        { others: [game(1, 'w', 'a3'), game(2, 'w', score)].map(store) });
      assert.equal(verifyText('That knight jumps to c3 for the second game running.', reaction).ok, ok);
    }
    const empty = lineContext(game(1, 'w', 'e4 d5 Nc3'), { kind: 'reaction', ply: 3 }, { others: [] });
    assert.equal(verifyText('Nc3, the same second move as last game.', empty).ok, false);
  }
});

test('recurring defenses require real opportunities and outcomes in different games', () => {
  function make(n, stopped) {
    const g = game(n, 'w', 'e4 d5 ' + (stopped ? 'e5 c5' : 'a3 dxe4'));
    const h = g.humanMoves[1];
    h.tags = [stopped ? { tag: 'parried_threat', detail: h.label + ' dealt with my threat of dxe4' }
      : { tag: 'missed_threat', detail: 'I was threatening dxe4; it still works' }];
    return g;
  }
  for (const store of [g => g, compact]) for (const a of [true, false]) for (const b of [true, false]) {
    const ctx = lineContext(make(2, b), { kind: 'review', ply: 4 }, { others: [store(make(1, a))] });
    assert.equal(verifyText("You've parried threats across our games.", ctx).ok, a && b);
    assert.equal(verifyText("Missing my threats shows up in every one of our games.", ctx).ok, !a && !b);
    assert.equal(verifyText("Never missing my threats shows up in every one of our games.", ctx).ok, false);
  }
});

test('the same kind of exposure can involve different pieces and attackers', () => {
  const prior = game(1, 'w', 'e4 c6 Bb5');
  const g = game(2, 'b', 'c4 e6 d3 Nf6 h3 Ne4');
  for (const old of [prior, compact(prior)]) {
    const ctx = lineContext(g, { kind: 'reaction', ply: 6 }, { others: [old] });
    for (const [square, truth] of [['b5', true], ['a5', false]]) {
      const s = 'Your knight moved to e4, where my d3 pawn can take it, the same way your bishop moved to ' + square + ' last game.';
      const v = verifyText(s, ctx);
      assert.equal(v.ok, truth, JSON.stringify(v.checked));
      assert.ok(!verifyText(s.replace('my d3', 'your d3'), ctx).ok);
    }
  }
});

test('home-piece majorities use complete dated boards, not just a game count', () => {
  const home = 'e4 e5 Nf3 Nc6', away = 'e4 e5 Bc4 Nc6';
  for (const store of [g => g, compact]) for (const second of [home, away]) {
    const others = [home, second, away].map((line, i) => store(game(i + 1, 'w', line)));
    const ctx = lineContext(game(4, 'b', 'd4'), { kind: 'intro', ply: 0 }, { others });
    for (const word of ['more', 'less']) {
      const s = "In all three of our games you've hit move two with your king in the center, and your bishops at home " + word + ' often than not.';
      const v = verifyText(s, ctx);
      assert.equal(v.ok, (word === 'more') === (second === home), JSON.stringify(v.checked));
    }
  }
});

test('count a repeated journey in each game rather than counting the dated SAN', () => {
  const old = game(1, 'b', 'e4 Nc6 d4 Nb4');
  for (const prior of [old, compact(old)]) {
    const g = game(2, 'w', 'Nf3 d5 Ng5');
    const ctx = lineContext(g, { kind: 'reaction', ply: 3 }, { others: [prior] });
    for (const n of ['two', 'three']) {
      const s = 'Just like 2...Nb4 last game, one piece out twice while ' + n + ' sit at home.';
      const v = verifyText(s, ctx);
      assert.equal(v.ok, n === 'three', JSON.stringify(v.checked));
      assert.ok(!v.checked.some(c => c.ok && c.token === 'twice'));
    }
  }
});

test('a thematic fork can have different targets and a different attacking square', () => {
  const old = game(1, 'w', 'Ke1 Nc2+', undefined, '7k/8/8/8/1Q6/4n3/8/3K4 w - - 0 1');
  const now = game(2, 'w', 'Ke1 Nf3+', undefined, 'k7/8/8/8/3n3Q/8/8/3K4 w - - 0 1');
  for (const prior of [old, compact(old)]) {
    const ctx = lineContext(now, { kind: 'review', ply: 2 }, { others: [prior] });
    const s = 'The 1.Ke1 fork is a carbon copy of 1.Ke1 in game 1.';
    assert.equal(verifyText(s, ctx).ok, false);
    assert.ok(verifyText(s.replace('is a carbon copy of', 'echoes'), ctx).ok);
    assert.ok(!verifyText(s.replace('is a carbon copy of 1.', 'echoes 2.'), ctx).ok);
  }
});

test('a later analogy cannot date the current capture or supply check', () => {
  const past = game(1, 'w', 'e4 c6 Bb5 cxb5');
  const now = game(2, 'w', 'd4 a6 Bg5 h6 Bh4 g5 Bg3 h5 Bf4 gxf4');
  for (const old of [past, compact(past)]) {
    const ctx = lineContext(now, { kind: 'review', ply: 10 }, { others: [old] });
    const sentence = '5.Bf4 handed me the bishop, and that is the same pattern as the bishop on b5 last game.';
    const v = verifyText(sentence, ctx);
    assert.ok(v.ok, JSON.stringify(v.checked));
    assert.ok(v.checked.some(c => c.token === 'handed me the bishop' && c.via === 'game record'));
    assert.ok(!verifyText(sentence.replace('bishop,', 'bishop with check,'), ctx).ok);
    assert.ok(!verifyText(sentence.replace('b5 last', 'b4 last'), ctx).ok);
  }
});

for (const store of [x => x, compact]) {
  test('castling loss windows follow the named player and each recorded seat', () => {
    const claim = 'given up castling in each of the last two games';
    for (const side of ['w', 'b']) {
      const context = (prior, moves = 'd4 d5 Kd2') => lineContext(game(4, side, moves),
        { kind: 'reaction', ply: 3 }, { others: prior.map(store) });
      const recent = game(3, side, 'e4 e5 Ke2');
      const ctx = context([game(1, side, 'e4 e5'), recent]);
      for (const subject of ["I've", "You've"]) {
        const actor = (subject === "You've") === (side === 'w');
        for (const [prefix, suffix, white] of [['', '', true], ['As White, ', '', true],
          ['As Black, ', '', false], ['', ' as Black', false], ['', ' as White', true]]) {
          const text = prefix + subject + ' now ' + claim + suffix + '.';
          const proof = verifyText(text, ctx);
          assert.equal(proof.ok, actor && white, text);
          const line = reverifyLine({ text }, ctx);
          assert.equal(!!line.text, actor && white, text);
          if (!proof.ok) continue;
          const check = proof.checked.find(c => c.witnesses?.length === 2);
          assert.equal(text.slice(...check.span), text.slice(0, -1));
          assert.deepEqual(check.witnesses.map(w => w.game), [4, 3]);
        }
      }
      const text = (side === 'w' ? "You've" : "I've") + ' now ' + claim + '.';
      for (const prior of [[game(2, side, 'e4 e5 Ke2')], [game(3, side, 'e4 e5 Nf3')],
        [game(3, side === 'w' ? 'b' : 'w', 'e4 e5 Ke2')]]) assert.equal(verifyText(text, context(prior)).ok, false);
    }
  });

  test('recurring pawn moves bind both the subject and the color before narrowing', () => {
    const prior = store(game(1, 'w', 'e4 c5'));
    const ctx = lineContext(game(2, 'b', 'e4 a6'), { kind: 'reaction', ply: 2 }, { others: [prior] });
    for (const owner of ['I', 'you']) for (const san of ['a6', 'c5']) {
      const text = '1...' + san + ' appears every game ' + owner + ' play as Black.';
      const ok = (owner === 'I') === (san === 'c5');
      assert.equal(verifyText(text, ctx).ok, ok, text);
      assert.equal(reverifyLine({ text }, ctx).text || '', ok ? text : '', text);
    }
  });

  test('introductory clauses leave real before and after constraints in place', () => {
    const ctx = lineContext(game(1, 'w', 'd4 Nf6'), { kind: 'reaction', ply: 2 });
    for (const prefix of ['Before we continue, ', 'Before I forget, ', 'Before you leave, in reply, ']) {
      for (const suffix of ['', ' after d4', ' before d4', ' after c4']) {
        const text = prefix + 'what did Black play on move one' + suffix + '? Nf6, and this time watch the file.';
        const line = reverifyLine({ text }, ctx);
        assert.equal(line.text.includes('Nf6'), !suffix || suffix === ' after d4', text);
        assert.match(line.text, /watch the file/);
      }
    }
  });

  test('a mate subset is checked independently and cut with its modifiers', () => {
    const prev = Array.from({ length: 3 }, (_, i) => store(game(i + 1, 'w', i ? 'f3 e5 g4 Qh4#' : 'e4 e5')));
    for (const g of prev.slice(1)) g.termination = 'checkmate';
    const ctx = lineContext(game(4, 'w', 'd4'), { kind: 'intro', ply: 0 }, { others: prev });
    const head = 'Three games, three wins for me';
    for (const count of ['two', 'three']) for (const tail of ['of those I won by mate', 'of them were checkmates']) {
      const text = head + ', but just ' + count + ' ' + tail + '.';
      assert.equal(verifyText(text, ctx).ok, count === 'two', text);
      assert.equal(reverifyLine({ text }, ctx).text, count === 'two' ? text : head + '.', text);
    }
  });
}

test('upgrades retain the score without a dangling modifier or competing owners', () => {
  const others = [game(1, 'w', 'e4 e5'), game(2, 'w', 'd4 d5')];
  const g = game(3, 'b', 'd4 c5');
  const intro = lineContext(g, { kind: 'intro', ply: 0 }, { others });
  for (const ending of [', and only.', ' and just one of them was a checkmate.']) {
    assert.equal(reverifyLine({ text: 'Two games, two wins for me' + ending }, intro).text, 'Two games, two wins for me.');
  }
  const ctx = lineContext(g, { kind: 'reaction', ply: 2 }, { others });
  const text = '1...c5 appears every game you play as Black I play as Black.';
  assert.equal(verifyText(text, ctx).ok, false);
  assert.ok(!reverifyLine({ text }, ctx).text);
});

for (const store of [x => x, compact]) {
  test('trailing conversation does not supply an event or erase a real order constraint', () => {
    const ctx = lineContext(game(1, 'b', 'e4 c6 Nf3'), { kind: 'reaction', ply: 3 });
    for (const [condition, ok] of [['', true], [' after e4', true], [' before e4', false], [' after d4', false]]) {
      const text = 'What did Black play on move one' + condition + ', before we move on? c6, and this time watch the file.';
      assert.equal(reverifyLine({ text }, ctx).text.includes('c6'), ok, text);
    }
  });

  test('possessive move objects obey the same event order and seat', () => {
    const prior = store(game(1, 'w', 'c4 e5 Nc3'));
    const ctx = lineContext(game(2, 'b', 'e4 c6'), { kind: 'reaction', ply: 2 }, { others: [prior] });
    for (const [owner, order, ok] of [['my', 'before', false], ['my', 'after', true], ['your', 'after', false]]) {
      const text = 'Last game you played 2.Nc3 ' + order + ' ' + owner + ' 1...e5.';
      assert.equal(verifyText(text, ctx).ok, ok, text);
    }
  });
}

for (const store of [x => x, compact]) {
  for (const earlier of [true, false]) test('dated move order locates the named event separately from a reply ' + earlier, () => {
    const score = game(earlier ? 1 : 2, 'b', 'c4 d5 cxd5 Nf6');
    const other = game(earlier ? 2 : 1, 'w', 'c4 e6 Nc3 a6');
    const ctx = lineContext(earlier ? other : score, { kind: 'review', ply: 4 }, { others: [store(earlier ? score : other)] });
    const ask = earlier ? 'Last game, what' : 'What';
    for (const [condition, ply] of [
      ['before cxd5', 3], ['before 2.cxd5', 3], ['before White played 2.cxd5', 3],
      ['immediately before 2.cxd5', 3], ['before Nf6', 4], ['before 2...Nf6', 4],
      ["before Black's 2...Nf6", 4], ['before Black played 2...Nf6', 4],
      ['immediately before Nf6'], ['right before 2...Nf6'], ['before 3.cxd5'],
      ['before Black played 2.cxd5'], ['before c4'], ['before 1.c4'], ['after 1.c4', 1],
      ['after 2.cxd5'], ['before 2...a6'], ['before 2.cxd5 in another game'],
    ]) {
      const question = ask + ' did Black play on move one ' + condition + '?';
      const text = question + ' d5, and this time watch the file.';
      const line = reverifyLine({ text }, ctx);
      assert.equal(line.text.includes('d5, and'), !!ply, text);
      assert.match(line.text, /watch the file/);
      const yes = line.verification.checks.filter(c => c.ok && c.token === 'd5');
      assert.equal(yes.length, Number(!!ply), text);
      if (!ply) continue;
      assert.equal(line.text, text);
      assert.deepEqual(yes[0].span, [0, 2]);
      assert.deepEqual(yes[0].witnesses.map(w => [w.game, w.ply, w.from, w.to]), [[score.num, 2, 'd7', 'd5']]);
      if (condition.includes('.')) {
        const event = line.verification.checks.find(c => c.ok && c.token.includes('.'));
        assert.equal(question.slice(...event.span), event.token);
        assert.deepEqual(event.witnesses.map(w => [w.game, w.ply]), [[score.num, ply]]);
      }
    }
    for (const [relation, ok] of [['after 1.c4', true], ['immediately after 1.c4', false],
      ['in response to 1.c4', false], ['after 2.cxd5', true], ['in reply to 2.cxd5', true]]) {
      const text = ask + ' did Black play on move two ' + relation + '? Nf6, and this time watch the file.';
      assert.equal(reverifyLine({ text }, ctx).text.includes('Nf6, and'), ok, text);
    }
  });
}

for (const store of [x => x, compact]) {
  test('a date can disambiguate repeated events without borrowing a later game', () => {
    const prior = store(game(1, 'w', 'd4 c6 Nf3 Nf6 Ng1 Ng8 Nf3'));
    const ctx = lineContext(game(2, 'b', 'd4 c5 Nf3'), { kind: 'review', ply: 3 }, { others: [prior] });
    for (const [question, ok] of [
      ['Last game, what did Black play on move one before Nf3?', false],
      ['Last game, what did Black play on move one before 4.Nf3?', true],
      ['Last game, what did Black play on move one immediately before 2.Nf3?', true],
      ['Last game, what did Black play on move one immediately before 4.Nf3?', false],
      ['Last game, what did Black play on move one, before 4.Nf3?', true],
      ['Before 4.Nf3, what did Black play on move one in game one?', true],
      ['Before 4.Nf3, what did Black play on move one in game two?', false],
      ['Last game, what did Black play on move one before 2...Nf3?', false],
      ['Last game, what did Black play on move one before 3.Nf3?', false],
    ]) {
      const text = question + ' c6, and this time watch the center.';
      const line = reverifyLine({ text }, ctx);
      assert.equal(line.text.includes('c6, and'), ok, text);
      if (ok) assert.equal(line.text, text);
    }
  });
}

for (const store of [x => x, compact]) {
  test('complete assertions include the mate comparison and its winner', () => {
    const games = ['e4 c5', 'f3 e5 g4 Qh4#', 'f4 e6 g4 Qh4#'].map((moves, i) =>
      store({ ...game(i + 1, 'w', moves), termination: i ? 'checkmate' : 'resignation' }));
    const context = () => lineContext(game(4, 'b', 'c4'), { kind: 'intro', ply: 0 }, { others: games });
    const head = 'Three games, three wins for me';
    const ctx = context();
    for (const [amount, ok] of [['fewer than two', false], ['more than two', false], ['not two', false],
      ['exactly two', true], ['at most two', true], ['at least one', true], ['not fewer than two', true],
      ['no more than one', false], ['more than one', true], ['not more than two', true]]) {
      for (const tail of ['of those I won by mate', 'of them were checkmates']) {
        const clause = amount + ' ' + tail, text = head + ', and ' + clause + '.';
        const proof = verifyText(text, ctx);
        assert.equal(proof.ok, ok, text);
        assert.equal(reverifyLine({ text }, ctx).text, ok ? text : head + '.', text);
        const subset = proof.checked.find(c => c.token.includes('of th'));
        assert.equal(text.slice(...subset.span), clause);
        assert.equal(subset.ok, ok);
      }
    }
    const text = head + ', and two of them were checkmates for you.';
    assert.equal(reverifyLine({ text }, ctx).text, head + '.');
    games[1].result = null;
    assert.equal(verifyText(head + ', and at least one of them was a checkmate.', context()).ok, false);
  });

  test('complete assertions keep relative subjects and seat modifiers', () => {
    for (const side of ['w', 'b']) {
      const ctx = lineContext(game(2, side, 'e4 a6 Ke2'), { kind: 'reaction', ply: 3 },
        { others: [store(game(1, side === 'w' ? 'b' : 'w', 'd4 c5 Kd2'))] });
      for (const owner of ['I', 'you']) for (const join of ['that', 'where', 'in which']) {
        const text = '1...a6 appears every game ' + join + ' ' + owner + ' play with the black pieces.';
        assert.equal(reverifyLine({ text }, ctx).text || '', (owner === 'you') === (side === 'b') ? text : '', text);
      }
      const same = lineContext(game(2, side, 'e4 a6 Ke2'), { kind: 'reaction', ply: 3 },
        { others: [store(game(1, side, 'd4 c5 Kd2'))] });
      const claim = (side === 'w' ? "You've" : "I've") + ' given up castling in each of the last two games';
      for (const color of ['White', 'Black']) for (const text of ['With ' + color + ', ' + claim,
        claim + ' with the ' + color + ' pieces', claim + ' playing ' + color]) {
        const proof = verifyText(text + '.', same);
        assert.equal(proof.ok, color === 'White', text);
        assert.equal(proof.checked.find(c => c.kind === 'count')?.token, text);
      }
    }
  });

  test('complete assertions distinguish later board events from conversational asides', async () => {
    const { checkReview } = await import('../server/verify-review.js');
    for (const last of ['Qa4+', 'Nf3']) {
      const g = game(1, 'b', 'c4 d5 cxd5 Nf6 ' + last);
      const ctx = lineContext(game(2, 'w', 'e4 e5'), { kind: 'review', ply: 2 }, { others: [store(g)] });
      for (const [action, ok] of [['I forget', true], ['we go on', true], ['I gave check', last === 'Qa4+'],
        ['White gave check on move three', last === 'Qa4+'], ['you gave check', false],
        ['I took your bishop', false], ['I castled', false], ['I won material', false]]) {
        const text = 'Last game, what did Black play on move two after 1.c4, before ' + action + '? Nf6, and this time watch the file.';
        const line = reverifyLine({ text }, ctx);
        assert.equal(line.text.includes('Nf6'), ok, text);
        assert.match(line.text, /watch the file/);
        if (ok && action.includes('check')) {
          const c = verifyText(text, ctx).checked.find(c => c.token === 'Nf6');
          assert.deepEqual(c.witnesses.map(w => [w.game, w.ply]), [[1, 4], [1, 5]]);
          const review = { keyMoments: [{ ply: 4, comment: text.slice(11) }] };
          checkReview(review, lineContext(g, { kind: 'review', ply: 5 }));
          assert.doesNotMatch(review.keyMoments[0]?.comment || '', /Nf6/);
        }
      }
      for (const phrase of ['the move 2...Nf6', '2...Nf6 was played', 'the move 3...Nf6']) {
        const text = 'Last game, what did Black play on move one before ' + phrase + '? d5, and this time watch the file.';
        assert.equal(reverifyLine({ text }, ctx).text.includes('d5'), !phrase.includes('3...'), text);
      }
    }
  });
}

test('upgrade keeps one supported relative clause only when both subjects and seats agree', () => {
  for (const store of [x => x, compact]) {
    const ctx = lineContext(game(2, 'b', 'e4 c6'), { kind: 'reaction', ply: 2 },
      { others: [store(game(1, 'w', 'e4 d5'))] });
    const prefix = '1...c6 appears every game ';
    for (const tail of ['that you play as Black', 'that I play as Black', 'that you play as White']) {
      const text = prefix + 'you play as Black ' + tail + '.';
      assert.equal(reverifyLine({ text }, ctx).text || '', tail === 'that you play as Black' ? prefix + tail + '.' : '');
    }
  }
});

for (const store of [x => x, compact]) {
  test('scoped outcomes keep their own streak, method, winner and denominator', () => {
    function intro(all) {
      const others = ['w', 'b', 'w', 'w'].map((side, i) => store(!all && i === 2
        ? game(i + 1, side, 'e4 c5')
        : { ...game(i + 1, side, 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
      return lineContext(game(5, 'b', 'c4'), { kind: 'intro', ply: 0 }, { others });
    }
    for (const [head, all, cases] of [
      ['Two straight wins for me', false, [['more than one'], ['at most one', [4]], ['exactly one', [4]]]],
      ['Two straight losses for you', false, [['more than one'], ['exactly one', [4]]]],
      ['Four games, three wins for me', true, [['all three', [4, 3, 1]], ['not all three']]],
      ['Four games, three losses for you', true, [['all three', [4, 3, 1]], ['not all three']]],
      ['One win for me by resignation', false, [['one'], ['at most one', []]]],
      ['I won two straight games', false, [['more than one'], ['exactly one', [4]]]],
    ]) {
      const ctx = intro(all);
      for (const [amount, ids] of cases) {
        const clause = amount + ' of them ' + (amount.endsWith('one') ? 'was a checkmate' : 'were checkmates');
        const text = head + ', and ' + clause + '.';
        const verdict = verifyText(text, ctx);
        assert.equal(verdict.ok, !!ids, text);
        const check = verdict.checked.find(c => c.token === clause);
        assert.equal(check.ok, !!ids);
        assert.deepEqual(check.witnesses?.map(w => w.game), ids);
        assert.equal(reverifyLine({ text }, ctx).text, ids ? text : head + '.', text);
      }
    }
    const ctx = intro(false), head = 'Two straight losses for you';
    const truePart = head + ', and one of them I won by mate';
    for (const text of [head + ' — more than one of them was a checkmate.',
      head + ', and one of them you won by mate.', truePart + ', but two of them were checkmates.']) {
      assert.equal(verifyText(text, ctx).ok, false, text);
      assert.equal(reverifyLine({ text: text + ' Protect your king.' }, ctx).text,
        (text.startsWith(truePart) ? truePart : head) + '. Protect your king.', text);
    }
  });

  test('scoped outcomes keep a single recurring subject across saved rewrites', () => {
    const ctx = lineContext(game(2, 'b', 'e4 c6'), { kind: 'reaction', ply: 2 },
      { others: [store(game(1, 'w', 'e4 d5'))] });
    const head = '1...c6 appears every game';
    for (const join of [', whenever ', ', but only when ']) for (const actor of ['I', 'you']) {
      const tail = join + actor + ' play Black';
      for (const prefix of [head, head + ' you play as Black']) {
        const line = reverifyLine({ text: prefix + tail + '.' }, ctx);
        assert.equal(line.text || '', actor === 'you' ? head + tail + '.' : '');
        const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
        assert.equal(proof?.token, actor === 'you' ? head + tail : undefined);
      }
    }
  });

  test('scoped outcomes prove the full castling seat before narrowing the window', () => {
    const ctx = lineContext(game(3, 'w', 'e4 c6 Ke2'), { kind: 'reaction', ply: 3 },
      { others: [store(game(1, 'b', 'e4 d5')), store(game(2, 'w', 'd4 e5 Kd2'))] });
    const head = "you've now given up castling for the second time in two games";
    for (const seat of ['Black', 'White']) for (const text of ['As the ' + seat + ' player, ' + head,
      head + ', always with ' + seat, head + ', every time with ' + seat]) {
      const line = reverifyLine({ text: text + '.' }, ctx);
      const expected = text.replace('for the second time in', 'in each of the last');
      assert.equal(line.text || '', seat === 'White' ? expected + '.' : '', text);
      const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
      assert.equal(proof?.token, seat === 'White' ? expected : undefined);
    }
  });
}

test('linked questions require visible anchors, answers and checks at the cited board', async () => {
  const { checkReview } = await import('../server/verify-review.js');
  for (const last of ['Qxd7+', 'Nf3']) {
    const g = game(1, 'b', 'd4 e5 dxe5 Nc6 ' + last);
    const ctx = lineContext(g, { kind: 'review', ply: 5 });
    for (const phrase of ['', ' after 2...Nc6', ' after the move 2...Nc6', ' after 2...Nc6 was played',
      ' after Nc6']) {
      const text = 'What did White play on move three' + phrase + '? ' + last + ', and this time watch the file.';
      const review = { summary: text, keyMoments: [3, 4, 5].map(ply => ({ ply, comment: text })) };
      checkReview(review, ctx);
      assert.equal(review.summary, text);
      for (const { ply, comment } of review.keyMoments) {
        assert.equal(comment.includes(last), ply === 5, text);
        assert.match(comment, /watch the file/);
        if (ply === 3) assert.doesNotMatch(comment, /Nc6/);
      }
    }
    const text = 'What did Black play on move two after 1.d4, before I gave check? Nc6, and this time watch the file.';
    const review = { keyMoments: [4, 5].map(ply => ({ ply, comment: text })) };
    checkReview(review, ctx);
    assert.deepEqual(review.keyMoments.map(m => m.comment),
      ['This time watch the file.', last === 'Qxd7+' ? text : 'This time watch the file.']);
  }
});

test('linked questions require the same cutoff for standalone SAN and all linked fields', async () => {
  const { checkReview } = await import('../server/verify-review.js');
  for (const last of ['Nf3', 'Qxd7+']) {
    const g = game(1, 'b', 'd4 e5 dxe5 Nc6 ' + last);
    const ctx = lineContext(g, { kind: 'review', ply: 5 });
    for (const phrase of ['after Nc6', 'after the move 2...Nc6', 'after 2...Nc6 was played']) {
      const text = 'What did White play ' + phrase + '? ' + last + '.';
      for (const ply of [3, 4, 5]) {
        const refs = [{ ply }];
        const raw = verifyText(text, { ...ctx, reviewLinks: refs });
        assert.equal(raw.ok, ply === 5, text);
        assert.ok(!raw.checked.some(c => c.ok && c.token === last && ply < 5));
        assert.ok(!raw.checked.some(c => c.ok && c.token.includes('Nc6') && ply < 4));
        const review = { summary: text, strengths: [{ text, refs }], keyMoments: [{ ply, comment: text }],
          improvements: [{ focus: text, why: text, habit: text, refs }] };
        checkReview(review, ctx);
        assert.equal(review.summary, text);
        const { focus, why, habit } = review.improvements[0];
        for (const field of [review.strengths[0].text, review.keyMoments[0].comment, focus, why, habit]) {
          assert.equal(field, ply === 5 ? text : '', text);
        }
      }
    }
  }
});

for (const store of [x => x, compact]) {
  test('successive predicates each need a receipt from their selected results', async () => {
    const { checkReview } = await import('../server/verify-review.js');
    const others = ['w', 'b', 'w', 'w'].map((side, i) => store(i === 2 ? game(3, side, 'e4 c5')
      : { ...game(i + 1, side, 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
    const ctx = lineContext(game(5, 'w', 'c4'), { kind: 'intro', ply: 0 }, { others });
    for (const score of ['Two straight wins for me', 'Two straight losses for you']) {
      const lead = score + ', exactly one of them was a checkmate';
      for (const [tail, ids] of [
        [', and both of them were resignations'], [' — all of them were checkmates'],
        ['; neither of them ended in mate'], [', both of them came by resignation'], [', but both ended by resignation'],
        [', and one of them was a resignation for you'], [', yet both of them were wins for you'],
        [', and one of them was a resignation', [3]], [' — not all of them were checkmates', [4]],
        ['; not both of them ended in resignation', [3]],
        [', and one win for you, all of them were checkmates', [2]],
      ]) {
        const text = lead + tail + '. Protect your king.';
        const expected = ids ? text : lead + '. Protect your king.';
        const line = reverifyLine({ text }, ctx);
        assert.equal(line.text, expected, text);
        assert.equal(verifyText(text, ctx).ok, !!ids, text);
        const counts = line.verification.checks.filter(c => c.ok && c.kind === 'count');
        const last = counts.sort((a, b) => a.span[0] - b.span[0]).at(-1);
        assert.deepEqual(last.witnesses.map(w => w.game), ids || [4], text);
        assert.equal(expected.slice(...last.span), last.token);
        const r = { summary: text, headline: text, strengths: [{ text }], improvements: [{ focus: text, why: text, habit: text }] };
        checkReview(r, ctx);
        for (const field of [r.summary, r.headline, r.strengths[0].text, ...Object.values(r.improvements[0])]) {
          assert.equal(field, expected, text);
        }
      }
    }
    const prefix = 'Two wins for me by mate, ';
    for (const clause of ['both of them were checkmates', 'all of them ended in mate', 'neither of them ended in resignation']) {
      const text = prefix + clause + '.';
      assert.equal(reverifyLine({ text }, ctx).text, text);
      assert.ok(verifyText(text, ctx).checked.some(c => c.ok && c.token === clause), text);
    }
  });

  test('successive predicates resolve the loser and the other win within the streak', () => {
    for (const resigned of [3, 4]) {
      const others = ['w', 'b', 'w', 'w'].map((side, i) => store(i + 1 === resigned ? game(i + 1, side, 'e4 c5')
        : { ...game(i + 1, side, 'f3 e5 g4 Qh4#'), termination: 'checkmate' }));
      const ctx = lineContext(game(5, 'w', 'c4'), { kind: 'intro', ply: 0 }, { others });
      const score = 'Two straight wins for me', mate = 7 - resigned;
      for (const [first, tail, ids] of [
        ['one of them was a resignation', ' and so was the other', [resigned]],
        ['one of them was a checkmate', ' and the other was also a checkmate', [mate]],
        ['one of them was a resignation', ' and the other was a checkmate', [resigned, mate]],
        ['one of them was a resignation', ', one of them was a checkmate', [resigned, mate]],
        ['one of them you lost by resignation', '', [resigned]],
        ['', 'one of them I lost by resignation', []],
        ['', 'both wins were resignations', []],
        ['', 'both wins were checkmates', []],
      ]) {
        const text = score + ', ' + first + tail + '. Protect your king.';
        const line = reverifyLine({ text }, ctx);
        const expected = score + (first ? ', ' + first : '') + (ids.length === 2 ? tail : '') + '. Protect your king.';
        assert.equal(line.text, expected, text);
        const checks = line.verification.checks.filter(c => c.ok && c.witnesses);
        assert.deepEqual(checks.flatMap(c => c.witnesses.map(w => w.game)), ids, text);
        for (const c of checks) assert.equal(expected.slice(...c.span), c.token);
      }
      for (const text of ['One resignation.', 'Both resignations.', 'Two checkmates.']) {
        assert.ok(!verifyText(text, ctx).checked.some(c => c.ok && c.witnesses));
      }
    }
  });

  test('SAN answers stay bounded after an unrelated sentence without leaving dependent fragments', async () => {
    const { checkReview } = await import('../server/verify-review.js');
    for (const san of ['Nf3', 'Qxd7+']) {
      const g = game(2, 'b', 'd4 e5 dxe5 Nc6 ' + san);
      const ctx = lineContext(g, { kind: 'review', ply: 5 }, { others: [store(game(1, 'w', 'e4 e5'))] });
      for (const fragment of ['Was my move.', 'I gave check.']) {
        const comment = 'Keep calm. ' + fragment;
        const review = { keyMoments: [4, 5].map(ply => ({ ply, comment })) };
        checkReview(review, ctx);
        assert.equal(review.keyMoments[0].comment, 'Keep calm.');
        assert.equal(review.keyMoments[1].comment, fragment.startsWith('I') && san.endsWith('+') ? comment : 'Keep calm.');
      }
      const question = 'What did White play on move three after the move 2...Nc6? ';
      for (const lead of ['', 'Keep calm. ']) for (const ask of ['', question]) {
        for (const [suffix, advice] of [[' was my move.', ''], [', and I gave check.', ''], [', and watch the file.', 'Watch the file.']]) {
          const text = lead + ask + san + suffix;
          const review = { keyMoments: [4, 5].map(ply => ({ ply, comment: text })) };
          for (let pass = 0; pass < 2; pass++) {
            checkReview(review, ctx);
            assert.equal(review.keyMoments[0].comment, (lead + advice).trim(), text);
            const atFive = review.keyMoments[1].comment;
            assert.ok(atFive.includes(san), text);
            assert.equal(atFive.includes('I gave check'), suffix.includes('gave check') && san.endsWith('+'));
          }
        }
      }
    }
  });

  test('series scope preserves independently dated squares and linked threat descriptions', async () => {
    const { checkReview } = await import('../server/verify-review.js');
    const g = game(2, 'w', 'e4 c6 Ke2');
    const ctx = lineContext(g, { kind: 'reaction', ply: 3 }, { others: [store(game(1, 'w', 'e4 c5 Ke2'))] });
    const core = "You've now given up castling in each of the last two games";
    const text = core + ', same square as 2.Ke2 last game.';
    const line = reverifyLine({ text }, ctx);
    assert.equal(line.text, text);
    assert.equal(line.verification.checks.find(c => c.kind === 'count').token, core);
    assert.equal(reverifyLine({ text: text.replace('2.Ke2', '2.Kd2') }, ctx).text, '');

    const rec = game(1, 'b', 'd4 e5 dxe5 Nc6 Nf3');
    rec.humanMoves.at(-1).aiThreatBefore = { san: 'Nf3', real: true };
    const comment = 'Nf3 was already threatened, and it still worked afterwards.';
    const review = { keyMoments: [{ ply: 4, comment }] };
    checkReview(review, lineContext(rec, { kind: 'review', ply: 5 }));
    assert.equal(review.keyMoments[0].comment, comment);
  });

  test('series scope checks named dates against the actual seats and rolling window', () => {
    const others = [store(game(1, 'b', 'e4 c6')), store(game(2, 'w', 'd4 e5 Kd2'))];
    const ctx = lineContext(game(3, 'b', 'e4 c6'), { kind: 'reaction', ply: 2 }, { others });
    const head = '1...c6 appears every game you play as Black';
    for (const [tail, ok] of [['without exception', true], ['including game one', true], ['including game two', false]]) {
      const text = head + ', ' + tail + '.';
      const line = reverifyLine({ text }, ctx);
      assert.equal(line.text, ok ? text : '', text);
      const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
      if (ok) {
        assert.equal(proof.token, text.slice(0, -1));
        assert.deepEqual(proof.witnesses.map(w => w.game), [3, 1]);
      } else assert.equal(proof, undefined);
    }
    const rolling = lineContext(game(3, 'w', 'e4 c6 Ke2'), { kind: 'reaction', ply: 3 }, { others });
    for (const date of ['one', 'two']) {
      const text = 'Including game ' + date + ", you've now given up castling in each of the last two games.";
      const line = reverifyLine({ text }, rolling);
      assert.equal(line.text, date === 'two' ? text : '', text);
    }
  });

  test('series scope proves the board half on every date for either actor', () => {
    for (const side of ['w', 'b']) {
      const actor = side === 'b' ? 'you' : 'I';
      const owner = side === 'b' ? 'your' : 'my';
      const g = game(4, side, 'c4 c5 g3 h5');
      const others = [game(1, side, 'e4 e5 d4 h5'), game(2, g.aiColor, 'e4 e6 d4 d5'),
        game(3, side, 'e4 e5 d4 h5')].map(store);
      const core = '2...h5 shows up every game ' + actor + ' play as Black';
      for (const whose of ['your', 'my', 'our']) for (const place of ['turn', 'side', 'side of the board', 'half of the board']) {
        const text = 'On ' + whose + ' ' + place + ', ' + core + '.';
        const entry = { kind: 'reaction', ply: 4, text, speaker: 'ai', verification: {} };
        const record = { ...g, transcript: [entry], verifiedWith: 'obsolete' };
        reverifyRecord(record, { others });
        const line = record.transcript[0];
        assert.equal(line.text, whose === owner ? text : '', text);
        const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
        assert.equal(proof?.token, whose === owner ? text.slice(0, -1) : undefined);
        if (proof) assert.deepEqual(proof.witnesses.map(w => [w.game, w.ply, w.to]), [[4, 4, 'h5'], [3, 4, 'h5'], [1, 4, 'h5']]);
      }
    }
    // The same player can push beyond the halfway line.
    const ctx = lineContext(game(1, 'b', 'e4 h5 d4 h4'), { kind: 'reaction', ply: 4 });
    const crossed = 'On your side of the board, 2...h4 appears every game you play as Black.';
    assert.equal(reverifyLine({ text: crossed }, ctx).text, '');
  });

  test('series scope separates observation and advice from the actor and window', () => {
    const g = game(3, 'w', 'e4 c6 Ke2 d5 Nf3');
    const others = [store(game(1, 'b', 'e4 d5')), store(game(2, 'w', 'd4 e5 Kd2'))];
    const core = "you've now given up castling for the second time in two games, always with White";
    const rolling = core.replace('for the second time in', 'in each of the last');
    for (const ply of [3, 5]) {
      const ctx = lineContext(g, { kind: 'reaction', ply }, { others });
      for (const prefix of ['On your side of the board, ', 'I notice ', 'As you can see, ', 'I can see that ']) {
        for (const advice of [', so protect your king.', ', so keep your king safe.', ', and now protect your king.']) {
          const text = prefix + core + advice;
          const line = reverifyLine({ text }, ctx);
          const keep = ply === 3;
          assert.equal(line.text, keep ? prefix + rolling + advice : advice.replace(/^, (so |and )?(.)/, (_, join, c) => c.toUpperCase()), text);
          const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
          assert.equal(proof?.token, keep ? (prefix.startsWith('On ') ? prefix : '') + rolling : undefined);
          if (proof) {
            assert.equal(line.text.slice(...proof.span), proof.token);
            assert.deepEqual(proof.witnesses.map(w => [w.game, w.to]), [[3, 'e2'], [2, 'd2']]);
          }
        }
      }
      for (const lead of ['On my side of the board, ', 'On our side, ', 'Including game one, ', 'As Black, I notice ']) {
        assert.equal(reverifyLine({ text: lead + core + ', so protect your king.' }, ctx).text, 'Protect your king.');
      }
      const embedded = 'I notice ' + core + ', and remember that you played Black in both games.';
      assert.equal(reverifyLine({ text: embedded }, ctx).text, ply === 3 ? 'I notice ' + rolling + '.' : '');
    }
  });

  test('series scope binds immediate rights loss and the entire game window', () => {
    const g = game(3, 'w', 'e4 c6 Ke2 d5 Nf3');
    const others = [store(game(1, 'b', 'e4 d5')), store(game(2, 'w', 'd4 e5 Kd2'))];
    for (const ply of [3, 5]) for (const when of ['just', 'now']) {
      const ctx = lineContext(g, { kind: 'reaction', ply }, { others });
      const head = "you've " + when + ' given up castling for the second time in two games';
      for (const qualifier of ['', 'including game one', 'on our side', 'on my turn', 'on your turn', 'always with Black']) {
        for (const claim of qualifier ? [qualifier + ', ' + head, head + ', ' + qualifier] : [head]) {
          const line = reverifyLine({ text: claim + '. Protect your king.' }, ctx);
          const ok = ply === 3 && (!qualifier || qualifier === 'on your turn');
          const expected = claim.replace('for the second time in', 'in each of the last');
          assert.equal(line.text, (ok ? expected + '. ' : '') + 'Protect your king.', claim);
          const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
          assert.equal(proof?.token, ok ? expected : undefined, claim);
          if (ok) assert.deepEqual(proof.witnesses.map(w => w.ply), [3, 3]);
        }
      }
    }
  });

  test('series scope binds both lead and tail turn owners before adding a seat', () => {
    for (const side of ['b', 'w']) {
      const ctx = lineContext(game(2, side, 'e4 c6'), { kind: 'reaction', ply: 2 },
        { others: [store(game(1, side === 'b' ? 'w' : 'b', 'e4 d5'))] });
      const head = '1...c6 appears every game';
      for (const turn of ['on my turn', 'on your turn']) for (const claim of [turn + ', ' + head, head + ', ' + turn]) {
        const line = reverifyLine({ text: claim + '. Watch the file.' }, ctx);
        const expected = claim.replace(head, head + (side === 'b' ? ' you' : ' I') + ' play as Black');
        const ok = (turn === 'on your turn') === (side === 'b');
        assert.equal(line.text, (ok ? expected + '. ' : '') + 'Watch the file.', claim);
        const proof = line.verification.checks.find(c => c.ok && c.kind === 'count');
        assert.equal(proof?.token, ok ? expected : undefined);
        if (ok) assert.deepEqual(proof.witnesses.map(w => w.game), [2]);
      }
    }
  });

  test('SAN answers stay with the question across punctuation and arbitrary advice', async () => {
    const { checkReview } = await import('../server/verify-review.js');
    for (const san of ['Nf3', 'Qxd7+']) for (const prior of [false, true]) {
      const a = game(1, 'b', 'd4 e5 dxe5 Nc6 ' + san);
      const g = prior ? game(2, 'b', 'e4 c5 d4 cxd4 c3') : a;
      const ctx = lineContext(g, { kind: 'review', ply: 5 }, { others: prior ? [store(a)] : [] });
      for (const [suffix, advice] of [[', and watch the file.', 'Watch the file.'], [' — guard your king!', 'Guard your king!'],
        [', of course.', ''], [', and this time protect your king.', 'This time protect your king.']]) {
        const text = (prior ? 'Last game, what' : 'What') + ' did White play on move three after the move 2...Nc6? ' +
          (suffix.includes('guard') ? '3.' : '') + san + suffix;
        for (const refs of [[{ ply: 3 }], [{ ply: 4 }], [{ ply: 5 }], [{ ply: 4, id: 'stale' }],
          [{ ply: 4 }, { ply: 4 }], [{ ply: 3 }, { ply: 4 }]]) {
          const held = !prior && refs.length === 1 && !refs[0].id && refs[0].ply < 5;
          const r = { summary: text, headline: text, strengths: [{ text, refs }],
            improvements: [{ focus: text, why: text, habit: text, refs }] };
          checkReview(r, ctx);
          assert.equal(r.summary, text);
          assert.equal(r.headline, text);
          for (const field of [r.strengths[0].text, ...Object.values(r.improvements[0]).slice(0, 3)]) {
            assert.equal(field, held ? advice : text, text + JSON.stringify(refs));
          }
          const v = verifyText(text, { ...ctx, reviewLinks: refs });
          assert.equal(v.ok, !held, text);
          assert.ok(!held || !v.checked.some(c => c.ok && c.token.includes(san)));
        }
      }
    }
  });
}

test('SAN answers stay distinct from recommendations and a change of advice preserves opening proof', async () => {
  const { checkReview } = await import('../server/verify-review.js');
  const rec = game(1, 'b', 'e4 c5 d4 h5 Nf3 Nf6');
  const review = { keyMoments: [{ ply: 4, comment: 'Nf6 was the move.' }, { ply: 4, comment: 'Nf6 was my move.' }] };
  checkReview(review, lineContext(rec, { kind: 'review', ply: 6 }));
  assert.deepEqual(review.keyMoments.map(m => m.comment), ['Nf6 was the move.', '']);
  const ctx = lineContext(rec, { kind: 'move', ply: 1 });
  const text = 'e4, and this time get those bishops out.';
  const line = reverifyLine({ text }, ctx);
  assert.equal(line.text, text);
  const check = line.verification.checks.find(c => c.kind === 'opening');
  assert.deepEqual(check?.span, [0, 2]);
  assert.deepEqual(check.witnesses.map(w => [w.game, w.ply]), [[1, 1]]);
  assert.equal(reverifyLine({ text: text.replace('e4', 'a4') }, ctx).text, 'This time get those bishops out.');
});

test('upgrades bound already detached SAN answers to the linked board', async () => {
  const { checkReview } = await import('../server/verify-review.js');
  for (const san of ['Nf3', 'Qxd7+']) {
    const g = game(1, 'b', 'd4 e5 dxe5 Nc6 ' + san);
    const ctx = lineContext(g, { kind: 'review', ply: 5 });
    for (const token of [san, '3.' + san]) {
      const text = token + ', and watch the file.';
      const review = { summary: text, keyMoments: [3, 4, 5].map(ply => ({ ply, comment: text })) };
      checkReview(review, ctx);
      assert.equal(review.summary, text);
      assert.deepEqual(review.keyMoments.map(m => m.comment), ['Watch the file.', 'Watch the file.', text]);
      for (const ply of [3, 4]) {
        const v = verifyText(text, { ...ctx, reviewLinks: [{ ply }] });
        assert.equal(v.ok, false);
        assert.ok(!v.checked.some(c => c.ok && c.token.includes(san)));
      }
    }
  }
});

test('a recent window has its own proof beside a larger score', () => {
  for (const store of [x => x, compact]) {
    const others = ['e4 c5', 'f3 e5 g4 Qh4#', 'f4 e6 g4 Qh4#'].map((moves, i) =>
      store({ ...game(i + 1, 'w', moves), termination: i ? 'checkmate' : 'resignation' }));
    const ctx = lineContext(game(4, 'w', 'c4'), { kind: 'intro', ply: 0 }, { others });
    for (const amount of ['one', 'two', 'three']) {
      const tail = 'last ' + amount + ' ended in checkmate';
      const text = 'Three wins for me, and the ' + tail + '.';
      const v = verifyText(text, ctx);
      assert.equal(v.ok, amount !== 'three');
      assert.equal(v.checked.find(c => c.token === tail)?.ok, amount !== 'three');
      if (v.ok) assert.equal(reverifyLine({ text }, ctx).text, text);
    }
  }
});

test('a saved question cut does not erase an independently visible terminal answer', () => {
  const ctx = lineContext(game(1, 'b', 'd4 e5 dxe5 Nc6 Qxd7+'), { kind: 'review', ply: 5 });
  const sentence = 'What did White play on move three after the move 2...Nc6?';
  const text = 'Qxd7+, and watch the file.';
  const verification = { removed: [{ sentence, bad: ['2...Nc6'] }], unchecked: [],
    checks: [{ token: '2...Nc6', ok: false, removedIndex: 0 }, { token: 'Qxd7+', ok: true, shownIndex: 0 }] };
  for (const ply of [4, 5, undefined]) {
    const saved = reverifyLine({ text, verification }, { ...ctx, reviewLinks: ply && [{ ply }] });
    assert.equal(saved?.text ?? text, ply === 4 ? 'Watch the file.' : text);
  }
});

test('a failed capture premise still withholds its dependent reply on replay', async () => {
  const { checkReview } = await import('../server/verify-review.js');
  const ctx = lineContext(game(1, 'b', 'd4 e5 dxe5 Nc6 Qxd7+ Bxd7'), { kind: 'review', ply: 6 });
  const question = 'What did Black play on move two after 1.d4, before I took your pawn?';
  const answer = 'Nc6, and this time watch the file.';
  const text = question + ' ' + answer;
  const review = { summary: text, keyMoments: [{ ply: 6, comment: text }] };
  checkReview(review, ctx);
  assert.equal(review.summary, 'This time watch the file.');
  assert.equal(review.keyMoments[0].comment, review.summary);
  assert.equal(reverifyLine({ text }, ctx).text, review.summary);
});

test('a number beside a method needs a result antecedent to be a subset', async () => {
  const { mentionsResults } = await import('../server/verify-comparisons.js');
  assert.equal(mentionsResults('Try four mate-in-two puzzles.'), false);
  assert.equal(mentionsResults('I won this one with mate on move ten.'), false);
  assert.equal(mentionsResults('Two wins for me, both by mate.'), true);
  assert.equal(mentionsResults('One of them was a resignation.'), true);
});
