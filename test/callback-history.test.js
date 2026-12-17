// #93 and the earlier-game cases from #83. Replay legal moves, including the
// untagged replies that used to disappear from browser history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from 'chess.js';
import { assignChecks, locate } from '../public/js/receipt-checks.js';
import { compact, history } from '../public/js/store.js';

process.env.OUTPLAYED_STATELESS = '1';
const { runWithContext } = await import('../server/runtime.js');
const { Game, deps } = await import('../server/game.js');
const { callbackFacts, callbacksText } = await import('../server/callbacks.js');
const { lineContext, reverifyLine } = await import('../server/saved-lines.js');
const { verifyText } = await import('../server/verify.js');
const { buildProfile } = await import('../server/profile.js');

function game(num, sans, hangs = {}, fen, humanColor = 'w') {
  const c = new Chess(fen);
  const g = { id: 'g' + num, num, createdAt: new Date(num * 1000).toISOString(), humanColor, aiColor: humanColor === 'w' ? 'b' : 'w',
    status: 'over', result: '0-1', termination: 'resignation', startFen: c.fen(), moves: [], humanMoves: [] };
  for (const san of sans.split(' ').filter(Boolean)) {
    const m = c.move(san);
    const ply = c.history().length + 2 * (Number(g.startFen.split(' ')[5]) - 1);
    const label = Math.ceil(ply / 2) + (m.color === 'w' ? '.' : '...') + m.san;
    const move = { ply, label, san: m.san, uci: m.lan, color: m.color, fenBefore: m.before, fenAfter: m.after };
    g.moves.push(move);
    if (m.color !== humanColor) continue;
    const tags = hangs[label] ? [{ tag: 'hung_piece', detail: label + ' left the ' + hangs[label] + ' wins it' }] : [];
    g.humanMoves.push({ ply, label, san: m.san, fenBefore: m.before, tags, cpLoss: tags.length ? 350 : 0 });
  }
  return g;
}

function browser(...games) {
  const data = { 'outplayed.games': JSON.stringify(games.map(({ id, num }) => ({ id, num }))) };
  for (const g of games) data['outplayed.game.' + g.id] = JSON.stringify(g.compact ? g : compact(g));
  globalThis.window = { localStorage: { getItem: (k) => data[k] } };
  try { return history(); } finally { delete globalThis.window; }
}

function context(others, rec = game(20, ''), ply = 0) {
  return lineContext(rec, { kind: ply ? 'reaction' : 'intro', ply }, { others, profileText: 'history' });
}
function expect(ctx, yes, no) {
  for (const sentence of [...yes, ...no]) {
    const v = verifyText(sentence, ctx);
    assert.equal(v.ok, yes.includes(sentence), sentence + ' ' + JSON.stringify(v.checked));
    assert.ok(v.checked.length, sentence);
  }
}

const delayed = game(11, 'd4 Nf6 h4 c6 Nf3 d5 Ng5 h6 Nf3 Qb6 c4 Bf5 e3 e6 Ng5 Bb4+ Nc3 hxg5 h5 Nbd7 cxd5 cxd5 Bd2 O-O f3 Rac8 Be2 a6 g4 Be4 fxe4 Bxc3 bxc3 Nxe4 Bd3 Nxc3 Qf3 Qb2 Rc1 Nf6 h6 Nce4 Rd1 gxh6',
  { '8.Ng5': 'knight on g5 en prise; best reply hxg5' });
const ne4 = game(6, 'e4 e5 h4 d5 exd5 Nd7 Nf3 Ngf6 Nc3 Bc5 Ne4 Nxe4', { '6.Ne4': 'knight on e4 en prise; best reply Nxe4' });
const h5 = game(9, 'e4 c5 h4 Nc6 Nf3 e5 Nh2 Nf6 Nc3 Be7 h5 d5 Ba6 bxa6 h6 d4');
const walk = 'Last game I let your knight on g5 walk away; that bishop won’t get the same charity.';
const intro = "Game twelve, and I'm still thinking about 8.Ng5 last game, a knight just sitting there for the taking, and I got so excited about 8...Bb4+ that I let it walk.";
const immediate = "Last game I didn't take your knight on g5 right away.";
const later = 'Last game I eventually took your knight on g5 with 9...hxg5.';

test('delayed capture is explicit in source evidence and checked on reload', () => {
  const rec = game(12, 'd4 e5 e3 d5 h4 Nc6 Nf3 Nf6 Bc4');
  for (const others of [[delayed], browser(delayed)]) {
    const ctx = context(others, rec);
    assert.match(callbacksText(ctx.past.callbacks), /8\.\.\.Bb4\+ first, then took it with 9\.\.\.hxg5/);
    assert.match(buildProfile(null, others).evidence[0].detail, /9\.\.\.hxg5/);
    expect(ctx, [immediate, later, 'Last game I did not take your knight on g5 immediately.'],
      [intro, walk, 'Last game I spared your knight on g5.', 'Last game your knight on g5 got away.', 'Last game I never took your knight on g5.', 'Last game I immediately took your knight on g5.']);
    for (const [text, ply] of [[intro, 0], [walk, 9]]) assert.equal(reverifyLine({ text }, context(others, rec, ply)).withheld, true);
  }
});

test('a missing reply is unknown, a retreat is an escape, an immediate capture is neither', () => {
  const old = compact(delayed);
  delete old.humanMoves[8].reply;
  const ctx = context(browser(old));
  assert.match(callbacksText(ctx.past.callbacks), /later outcome unknown/);
  expect(ctx, [immediate], [walk, later]);
  const escape = game(5, 'e4 e5 h4 Nf6 Nf3 Nxe4 d3 Nc5 Nxe5 Qe7 Qe2 Nc6 Nc4 b6 Bh6 d5 h5 Bb7 Be3 dxc4',
    { '8.Bh6': 'bishop on h6 en prise; best reply gxh6' });
  expect(context(browser(escape)), ['Last game I spared your bishop on h6.', 'Last game I let your bishop on h6 escape.'],
    ['Last game I ate your bishop on h6.', 'Last game I let my bishop on h6 escape.']);
  expect(context(browser(ne4)), ['Last game your knight walked onto e4 and I ate it; today it’s c3’s turn.'],
    ['Last game I did not take your knight on e4 right away.', 'Last game your knight walked onto f4 and I ate it.']);
});

test('repeat counts use moves, with the same live and saved cutoff, and require the stated home pieces', () => {
  const sentence = "Still, that's the fourth time across our games you've moved the same piece twice, with both bishops napping on c1 and f1.";
  const trueLine = sentence.replace('fourth', 'third');
  const others = browser(ne4);
  const ctx = context(others, h5, 11);
  const live = { ...h5, humanMoves: h5.humanMoves.slice(0, 5), moves: h5.moves.slice(0, 11) };
  const facts = callbackFacts(others, live, { ply: 11, san: 'h5', label: '6.h5' });
  assert.deepEqual(facts.repeats, ctx.past.callbacks.repeats);
  assert.deepEqual(facts.repeats.instances.map((m) => m.label), ['6.Ne4', '4.Nh2', '6.h5']);
  assert.match(callbacksText(facts), /both of their bishops home: three times/);
  expect(ctx, [trueLine, "That's the third time across our games you've moved the same piece again with both bishops at home."],
    [sentence, trueLine.replace('c1 and f1', 'c8 and f8'), trueLine.replace('both bishops', 'both my bishops'), trueLine.replace('piece', 'knight')]);
  const broken = compact(ne4);
  delete broken.humanMoves[5].uci;
  delete broken.humanMoves[5].fenBefore;
  const unknown = context([broken], h5, 11);
  expect(unknown, [], [trueLine, trueLine.replace('third', 'second')]);
  assert.match(callbacksText(unknown.past.callbacks), /both of their bishops home: give no number/);
  const many = context(browser(...[1, 2, 3, 4].map((num) => ({ ...ne4, id: 'g' + num, num }))), h5, 11);
  assert.match(callbacksText(many.past.callbacks), /both of their bishops home: give no number/);
  expect(many, [], [trueLine.replace('third', 'sixth')]);
});

test('the castling rook, timing, and actual capture matter even when recaptured', () => {
  const g = game(4, 'O-O-O b5 Bb3 b4 Na4 Nxe4 Bxb4 a5 Bd6 Nf2 Nc5 Nxd1 Rxd1',
    { '17.Nc5': 'rook on d1 en prise; Nxd1' }, 'r1bbk2r/pp4p1/2p2n2/4pp1p/2B1PP2/2N5/PPPB2PP/R3K2R w KQkq - 1 12');
  const s = 'Last game you finally castled with 12.O-O-O and then gave me your rook on d1 five moves later, so today let’s try castling early and keeping all your pieces on the board.';
  expect(context(browser(g)), [s], [s.replace('five', 'four'), s.replace('d1', 'h1'), s.replace('your rook', 'a free rook')]);
  const swap = game(4, 'O-O-O Nf2 Rd2 a5 Rhd1 Nxd1', {}, '4k3/p7/8/8/4n3/8/8/R3K2R w Q - 0 12');
  expect(context(browser(swap)), [], [s.replace('five', 'two')]);
});

test('earlier square, capture and same-knight comparisons read the named game', () => {
  const bishop = game(3, 'Bh6 gxh6', { '7.Bh6': 'bishop on h6 en prise; best reply Nxh6' }, 'r1b1kbnr/p1qp1ppp/1p2p3/n1pP2B1/4P3/2N2N2/PPP2PPP/R2QKB1R w KQkq - 2 7');
  const cur = game(5, 'e4 e5 h4 Nf6 Nf3 Nxe4 d3 Nc5 Nxe5 Qe7 Qe2 Nc6 Nc4 b6 Bh6');
  const s = 'Bh6, the exact square that cost you a bishop two games ago when I took it with gxh6, and nothing has changed: my g7 pawn takes it, and nothing of yours can take back.';
  expect(context(browser(bishop, game(4, 'e4 e5')), cur, 15), [s], [s.replace('two games ago', 'last game'), s.replace('gxh6', 'Nxh6')]);
  const d4 = game(10, 'Nd4 Qxd4', { '6.Nd4': 'knight on d4 en prise; best reply exd4' }, 'rnb1kb1r/ppp1nppp/3q4/4p3/7P/2N2N2/PP1PPPP1/R1BQKB1R w KQkq - 2 6');
  const games = browser(h5, d4);
  expect(context(games, delayed, 15), ['Last game it was d4, tonight g5.'], ['Last game it was d5, tonight g5.', 'Last game it was d4, tonight h5.']);
  const hop = 'Your knight lunges at f7 and h7, but both are covered, and it’s the same knight hopping twice while Bc1 and Bf1 nap at home, just like 4.Nh2 two games ago.';
  expect(context(games, delayed, 7), [hop], [hop.replace('4.Nh2', '3.Nf3'), hop.replace('two games ago', 'last game')]);
});

test('both named games, relative dates, resignations and repeats require support', () => {
  const a = game(1, 'e4 e5 h4');
  const b = game(2, 'd4 d5 h4');
  const current = game(3, 'd4 d5 h4');
  const ctx = context(browser(a, b), current, 3);
  expect(ctx, ['Same 2.h4 as games one and two.', 'Ah, 2.h4, reheated from two games ago.'],
    ['Same 2.h4 as games one and three.', 'Ah, 2.h4, reheated from three games ago.']);
  const i = context(browser(a, b));
  const results = ['Two games, two resignations.', 'The last two in a row ended the same way, with you resigning.'];
  expect(i, results, ['Two games, three resignations.', 'Three games, three resignations.']);
  expect(context(browser(a, { ...b, result: '1-0' })), [], results);
  const double = context(browser(ne4, { ...ne4, num: 7, id: 'g7' }));
  expect(double, ["A piece hanging on move six is a pattern I've cashed in on."], ["A piece hanging on move five is a pattern I've cashed in on."]);
});

test('the player can be Black, and home squares belong to the player in that game', () => {
  const black = game(1, 'e4 e5 h4 h5 Nf3 Nf6 Ng5 Ng4', {}, undefined, 'b');
  const other = { ...black, num: 2, id: 'g2' };
  const ctx = context(browser(black), other, 8);
  const s = "That's the second time across our games you've moved the same knight twice with both bishops on c8 and f8.";
  expect(ctx, [s], [s.replace('c8 and f8', 'c1 and f1'), s.replace("you've", "I've"), s.replace('knight', 'pawn')]);
});

for (const [format, records] of [['full', (...games) => structuredClone(games)], ['browser', browser]]) {
  test(format + ': advice about repeating a move does not assert a historical count', () => {
    const ctx = context(records(game(1, 'e4 e5 Nf3 Nc6')));
    for (const advice of ['Before moving a knight twice, check your other pieces.',
      'Your center is fine, but before moving a piece twice, count the sleeping pieces.']) {
      const v = verifyText(advice, ctx);
      assert.equal(v.ok, true);
      assert.ok(!v.checked.some(c => c.token === 'twice'));
    }
    expect(ctx, [], ['Last game you moved a knight twice.', 'You moved a piece twice last game.']);
  });

  test(format + ': individual moves include the first move, repeat events exclude it', () => {
    const knight = game(1, 'e4 e5 Nf3 Nc6 Ng5 h6 Nf3 Nf6 Ng5');
    const ctx = context(records(knight));
    const moves = 'Last game you moved the same knight four times with both bishops home.';
    const events = 'Three times across our games you moved the same piece twice with both bishops home.';
    expect(ctx, [moves, events], [moves.replace('four', 'three'), moves.replace('four times', 'twice'), events.replace('Three', 'Four')]);
    const pair = game(1, 'e4 e5 Nf3 Nc6 Nc3 Nf6 Ng5 d6 Nd5');
    expect(context(records(pair)), [moves.replace('four times', 'twice')], [moves]);
  });

  test(format + ': repeated moves and local scope survive an unrelated history gap', () => {
    const current = game(4, 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5 Nc3 d6 Bg5 a6 Bh4');
    const bishop = 'You moved the same bishop again.';
    expect(context([], current, 13), [bishop], [bishop.replace('bishop', 'knight')]);
    const old = compact(ne4);
    delete old.humanMoves[2].uci;
    delete old.humanMoves[2].fenBefore;
    const local = "That's the second time this game you've moved the same piece twice with both bishops home.";
    expect(context(records(old), h5, 11), [local], [local.replace('second', 'third'), local.replace('this game', 'across our games')]);
    const total = local.replace('this game', 'across our games').replace('second', 'third');
    expect(context(records(ne4), h5, 11), [total], [total.replace('home', 'already developed')]);
    const developed = game(8, 'e4 e5 d4 d6 Bc4 Nc6 Bg5 Nf6 Bh4 Be7 Bg3');
    expect(context(records(developed)), ['Last game you moved the same bishop three times with both bishops developed.'],
      ['Last game you moved the same bishop three times with both bishops home.']);
  });

  test(format + ': recorded exchanges identify the captured piece and the capturer separately', () => {
    const exchange = game(1, 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
    const s = 'Last game I took your bishop on c6 with 4...dxc6.';
    expect(context(records(exchange)), [s, s.replace('4...dxc6', 'my pawn'),
      'Last game after 4.Bxc6 I took your bishop on c6 with my pawn.',
      'Last game my pawn took your bishop on c6.', 'Last game you took my knight on c6 with your bishop.'],
      [s.replace('bishop', 'knight'), s.replace('4...dxc6', 'my knight'), s.replace('your', 'my'),
        'Last game my knight took your bishop on c6.', 'Last game you took my bishop on c6 with your pawn.']);
    const n = 'Last game I took your knight on e4 with my knight.';
    expect(context(records(ne4)), [n], [n.replace('my knight', 'your knight'), n.replace('my knight', 'my bishop')]);
    const legacy = compact(exchange);
    delete legacy.humanMoves[3].reply;
    expect(context(records(legacy)), [], [s.replace('4...dxc6', 'my pawn')]);
    const delay = 'Last game I took your knight on g5 one move later.';
    expect(context(records(delayed)), [delay, delay.replace('one move', '1 move')], [delay.replace('one move', 'two moves')]);
  });

  test(format + ': move ownership and resignation actors come from the named games', () => {
    const a = game(1, 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
    const b = game(2, 'd4 d5');
    expect(context(records(a)), ['My 1...e5 from last game was fine.', 'Last game I played 1...e5.', 'Last game you played 1.e4.'],
      ['Your 1...e5 from last game was fine.', 'Last game you played 1...e5.', 'Last game I played 1.e4.']);
    const byYou = 'Two games, two resignations by you.';
    const byMe = 'Two games, two resignations by me.';
    const one = 'Two games, one resignation.';
    expect(context(records(a, b)), [byYou], [byMe, one]);
    expect(context(records({ ...a, result: '1-0' }, { ...b, result: '1-0' })), [byMe], [byYou, one]);
    expect(context(records(a, { ...b, termination: 'checkmate' })), [one], [byMe, byYou]);
    expect(context(records(a, { ...b, termination: undefined })), [], [one, byYou]);
  });
}

test('earlier placement is specific to the named game, ply and owner', () => {
  const { games } = JSON.parse(readFileSync(new URL('./fixtures/stateless-8409103-games.json', import.meta.url)));
  const line = 'In game five after 2.h4 your pawn is still on e4.';
  const full = game(5, 'e4 e5 h4 d5 d3 Nc6');
  for (const prior of [games.slice(0, 5), [full], browser(full)]) {
    const ctx = context(prior, games[5]);
    expect(ctx, [line, 'In game five after 2...d5 my pawn was on d5.'],
      [line.replace('e4', 'd5'), line.replace('your', 'my'), 'In game five before 2.h4 your pawn was on h4.']);
  }
  const old = compact(full);
  delete old.humanMoves[0].reply;
  delete old.humanMoves[1].fenBefore;
  expect(context(browser(old), games[5]), [], [line]);
});

// Stream through the real intro context, then recheck the original sentence as
// a saved line. Both paths must have evidence for every individual assertion.
async function checkSpeech(t, prior, yes, no, current = game(20, '')) {
  await runWithContext({ games: new Map(prior.map((g) => [g.id, g])), saved: new Set() }, async () => {
    const g = new Game({ ...current, status: 'active', moves: [], humanMoves: [], transcript: [] });
    const intro = g.introSpeech();
    const ctx = context(prior, current);
    let text;
    const stub = t.mock.method(deps, 'llmStream', async (role, opts, { onText }) => {
      onText(text);
      return { text, meta: {} };
    });
    for (text of [...yes, ...no]) {
      const show = yes.includes(text);
      const parts = [];
      const result = await g.speak({ ...intro, ply: 0, emit(e) { if (e.type === 'speech_part') parts.push(e.text); } });
      assert.equal(parts.join(' '), show ? text : '', text);
      assert.equal(result.text, show ? text : '', text);
      const saved = reverifyLine({ text }, ctx);
      assert.equal(saved.text, result.text, text);
      for (const v of [saved.verification, result.entry.verification]) {
        const evidence = v.checks.filter((c) => ['count', 'earlier position'].includes(c.kind));
        assert.ok(evidence.length, text);
        const receipts = assignChecks(show ? [text] : [], v);
        const assigned = (show ? receipts.shown : receipts.withheld)[0];
        for (const claim of evidence) {
          assert.ok(assigned.includes(claim), text);
          assert.deepEqual(locate(text, claim), claim.span, text);
          if (claim.kind === 'count' && text.includes('with both bishops')) {
            assert.ok(claim.token.endsWith(text.slice(text.indexOf('with both bishops'), -1)), text);
          }
          if (claim.kind === 'earlier position' && /\btook\b/.test(claim.token)) {
            if (/earlier (I|you) played/.test(text)) assert.ok(!claim.token.includes('3...a6'), text);
            else if (text.includes('immediately took your bishop on c6')) {
              const move = /\d+\.{1,3}\w+/.exec(text.split(/ in reply to | following /)[0]);
              if (move) assert.ok(claim.token.endsWith(move[0]), text);
            }
            for (const tag of text.matchAll(/\bon move \w+|\bwith (?:\d+\.\.\.)?[a-h]x?[a-h]?[1-8]/g)) {
              assert.ok(claim.token.includes(tag[0]), text);
            }
          }
        }
        const role = /(?:in reply to|in response to|following|earlier (?:I|you) played)[: ]+[^.,]*\d+\.{1,3}\w+/.exec(text);
        if (role) {
          const check = evidence.find((c) => c.token === role[0]);
          assert.equal(check?.ok, show, text);
          assert.ok(!evidence.find((c) => c.token.includes('took')).token.includes(role[0]), text);
        }
        assert.equal(evidence.every((c) => c.ok), show, text);
        if (text.includes(' and my pawn') || text.includes(' and after ')) {
          assert.deepEqual(evidence.map((c) => c.ok), [true, show], text);
        }
      }
    }
    stub.mock.restore();
  });
}

for (const [format, prior] of [['full', (g) => [g]], ['compact', (g) => browser(g)]]) {
  test(format + ': count conditions distinguish home squares from the back rank', async (t) => {
    const home = game(1, 'e4 e5 Nf3 Nc6 Ng5 h6 Nf3 Nf6 Ng5');
    const line = 'Last game you moved the same knight four times with both bishops ';
    await checkSpeech(t, prior(home), [line + 'home.', line + 'on the back rank.'],
      [line + 'off the back rank.', line + 'away from home.', line + 'already developed.', line + 'pinned.']);
    const away = game(1, 'e4 e5 d4 d6 Bc4 Nc6 Bg5 Nf6 Nf3 Be7 Nh4');
    const twice = line.replace('four times', 'twice');
    await checkSpeech(t, prior(away), [twice + 'off the back rank.', twice + 'away from home.'], [twice + 'at home.']);
    // One bishop returned to d1, which is on the back rank but isn't its home square.
    const back = game(1, 'e4 e5 d4 d6 Bc4 Nc6 Bg5 Nf6 Qd2 Be7 Be2 O-O Bd1 a6 Nf3 b6 Nh4');
    await checkSpeech(t, prior(back), [twice + 'away from home.', twice + 'on d1 and g5.'], [twice + 'home.', twice + 'off the back rank.']);
  });

  test(format + ': every qualifier describes the same pair of bishops', async (t) => {
    const home = game(1, 'e4 e5 Nf3 Nc6 Ng5 h6 Nf3 Nf6 Ng5');
    const line = 'Last game you moved the same knight four times with both bishops ';
    await checkSpeech(t, prior(home), [line + 'napping on c1 and f1.', line + 'on the back rank and at home.'],
      [line + 'napping on d2 and g5.', line + 'napping on c1 and g5.', line + 'napping on b1 and g1.',
        line + 'on the back rank and pinned.', line + 'home and pinned.', line + 'on c1 and f1 and pinned.']);
    const back = game(1, 'e4 e5 d4 d6 Bc4 Nc6 Bg5 Nf6 Qd2 Be7 Be2 O-O Bd1 a6 Nf3 b6 Nh4');
    const twice = line.replace('four times', 'twice');
    await checkSpeech(t, prior(back), [twice + 'still on d1 and g5.', twice + 'away from home on d1 and g5.'],
      [twice + 'napping on d1 and g5.', twice + 'still on d1 and g6.', twice + 'still on d1 and g5 and pinned.']);
  });

  test(format + ': the SAN, move number and actor must all identify the same capture', async (t) => {
    const trade = game(1, 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
    const line = 'Last game I immediately took your bishop on c6 with ';
    const numbered = 'Last game on move four I immediately took your bishop on c6 with my pawn.';
    await checkSpeech(t, prior(trade), [line + '4...dxc6.', line + 'dxc6.', line + 'my pawn, dxc6.',
      numbered, numbered.replace('on move four', 'by move five'), numbered.replace('my pawn', '4...dxc6')],
      [line + '3...a6.', line + 'a6.', line + 'my pawn, a6.', line + 'my pawn, 3...a6.',
        numbered.replace('on move four', 'by move three'), line + '2...Nc6.', line + '4.Bxc6.', numbered.replace('four', 'three'),
        numbered.replace('my pawn', '3...a6'), numbered.replace('my pawn', '4...dxc6').replace('four', 'three')]);
    const timed = 'Last game on move nine my pawn eventually took your knight on g5 with 9...hxg5.';
    await checkSpeech(t, prior(delayed), [timed, later.replace('g5 with', 'g5 on move nine with')],
      [timed.replace('nine', 'eight'), timed.replace('9...hxg5', '8...Bb4+'), later.replace('g5 with', 'g5 on move eight with')]);
  });

  test(format + ': capture receipts bind the introduced move but leave unrelated clauses alone', async (t) => {
    const trade = game(1, 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
    const line = 'Last game I immediately took your bishop on c6 ';
    const variants = (san) => ['with ', 'using ', 'by playing ', 'with the move ', 'with my ', 'with my pawn: ',
      'with my pawn, ', 'with my pawn — ', 'with my pawn ('].map((prefix) =>
      line + prefix + san + (prefix.endsWith('(') ? ').' : '.'));
    await checkSpeech(t, prior(trade), [...variants('4...dxc6'),
      line + 'with my pawn: earlier I played 3...a6.', line + 'with my pawn; earlier I played: 3...a6.'],
      [...variants('3...a6'), line + 'with your 4...dxc6.']);
  });

  test(format + ': a reply, its capture and a previous move have distinct owners and plies', async (t) => {
    for (const color of ['w', 'b']) {
      const trade = game(1, 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6', {}, undefined, color);
      const [actor, own, other] = color === 'w' ? ['I', 'my', 'your'] : ['you', 'your', 'my'];
      const line = `Last game ${actor} immediately took ${other} bishop on c6`;
      const yes = [], no = [];
      for (const intro of [' move: ', ' move ', ' previous move: ', ' ']) {
        const reply = `${line} in reply to ${other}${intro}4.Bxc6.`;
        yes.push(reply, reply.replace(' in reply', ` with ${own} 4...dxc6 in reply`));
        no.push(reply.replace('4.Bxc6', '4...dxc6'), reply.replace('4.Bxc6', '3.Bb5'),
          reply.replace('to ' + other, 'to ' + own), reply.replace(' in reply', ` with ${other} 4...dxc6 in reply`));
      }
      for (const sep of [': ', ' ']) {
        const previous = `${line} with ${own} pawn, following ${own} previous move${sep}3...a6.`;
        yes.push(previous);
        no.push(previous.replace(own + ' previous', other + ' previous'), previous.replace('3...a6', '2...Nc6'),
          previous.replace('3...a6', '4...dxc6'));
      }
      const earlier = `${line} with ${own} pawn: earlier ${actor} played 2...Nc6.`;
      yes.push(earlier);
      no.push(earlier.replace('2...Nc6', '3.Bb5'), earlier.replace('2...Nc6', '4...dxc6'));
      const tail = `${line} in reply to ${other} move: 4.Bxc6 with ${own} move: 4...dxc6.`;
      yes.push(tail);
      no.push(tail.replace('4...dxc6', '3...a6'), tail.replace('to ' + other, 'to their'),
        tail.replace('with ' + own, 'with their'));
      const plain = `${line} in reply to ${other} Bxc6.`;
      yes.push(plain);
      no.push(plain.replace('Bxc6', 'dxc6'), plain.replace('to ' + other, 'to ' + own));
      await checkSpeech(t, prior(trade), yes, no);
    }
  });

  test(format + ': the reply can be White and cannot rely on a missing Black move', async (t) => {
    const trade = game(1, 'e4 d5 exd5');
    const reply = 'Last game you immediately took my pawn on d5 with your 2.exd5 in response to my move: 1...d5.';
    await checkSpeech(t, prior(trade), [reply], [reply.replace('my move', 'your move'), reply.replace('1...d5', '2.exd5')]);
    const missing = structuredClone(prior(trade));
    if (missing[0].compact) delete missing[0].humanMoves[0].reply;
    else missing[0].moves.splice(1, 1);
    await checkSpeech(t, missing, [], [reply]);
  });

  test(format + ': verify the named capturer and whether the reply was immediate', async (t) => {
    const trade = game(1, 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
    const recapture = 'Last game I immediately took your bishop on c6 with my pawn.';
    await checkSpeech(t, prior(trade), [recapture], [recapture.replace('pawn', 'knight'), recapture.replace('immediately', 'eventually')]);
    const pawn = 'Last game my pawn eventually took your knight on g5.';
    const knight = 'Last game my knight immediately took your knight on e4.';
    await checkSpeech(t, prior(delayed), [pawn], [pawn.replace('pawn', 'bishop'), pawn.replace('eventually', 'immediately')]);
    await checkSpeech(t, prior(ne4), [knight], [knight.replace('my knight', 'my bishop')]);
    const missing = structuredClone(prior(trade));
    if (missing[0].compact) delete missing[0].humanMoves[3].reply;
    else missing[0].moves.pop();
    await checkSpeech(t, missing, ['Last game after 4.Bxc6 your bishop was on c6.'], [recapture]);
  });

  test(format + ': each placement uses the position at its own time reference', async (t) => {
    const g = game(5, 'e4 e5 h4 d5 d3 Nc6');
    const start = 'In game five after 2.h4 your pawn is still on e4';
    const sitting = 'In game five after 2.h4 your pawn was still sitting on e4.';
    await checkSpeech(t, prior(g), [sitting, start + ' and my pawn was on d7.', start + ' and after 2...d5 my pawn was on d5.'],
      [sitting.replace('e4', 'd5'), start + ' and my pawn was on d5.', start + ' and after 2...d5 my pawn was on d7.']);
  });
}

test('legacy placement evidence is valid only up to the missing move', async (t) => {
  const { games } = JSON.parse(readFileSync(new URL('./fixtures/stateless-8409103-games.json', import.meta.url)));
  const prior = games.slice(0, 5);
  const sitting = 'In game five after 2.h4 your pawn was still sitting on e4.';
  const compound = 'In game five after 2.h4 your pawn is still on e4 and my pawn was on d5.';
  await checkSpeech(t, prior, [sitting, compound.replace('d5', 'd7')], [sitting.replace('e4', 'd5'), compound], games[5]);
  delete prior[4].humanMoves[1].fenBefore;
  await checkSpeech(t, browser(...prior), [], [sitting, sitting.replace('e4', 'd5')], games[5]);
  const old = compact(delayed);
  delete old.humanMoves[8].reply;
  await checkSpeech(t, browser(old), [immediate], ['Last game my pawn eventually took your knight on g5.', walk]);
});
