import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildHistory } from '../server/verify.js';
import { consequenceChecks } from '../server/verify-consequences.js';

function play(score, fen) {
  const board = new Chess(fen);
  return buildHistory({ moves: score.split(' ').map((san, i) => {
    const m = board.move(san);
    return { san, ply: i + 1, label: Math.ceil((i + 1) / 2) + (i % 2 ? '...' : '.') + san,
      uci: m.lan, color: m.color, fenBefore: m.before, fenAfter: m.after };
  }) });
}

function expect(text, ctx, ok) {
  for (const written of [false, true]) {
    const checks = consequenceChecks(text, { ...ctx, subject: ctx.history.at(-1), written });
    assert.ok(checks.length, text);
    assert.equal(checks.every(c => c.ok), ok, JSON.stringify(checks));
  }
}

test('a swing needs both adjacent scores, and each cited lead needs its own score', () => {
  const history = play('e4 e5 Nf3 Nc6');
  for (const voss of ['w', 'b']) {
    const swing = 'After 1...e5 the evaluation flipped from me being better to you being completely winning.';
    for (const first of [90, -90, null]) {
      const engine = { evals: [first, -400, 0, -55].map((cpVoss, i) => ({ ply: i + 1, cpVoss })) };
      expect(swing, { history, engine, voss }, first === 90);
      expect('After 1...e5 you were close to four pawns up in evaluation.', { history, engine, voss }, true);
      expect('After 1...e5 and 2...Nc6 you were close to four pawns up in evaluation.', { history, engine, voss }, false);
    }
  }
});

function at(fen, voss = 'w') {
  return { voss, history: [{ ply: 1, fenAfter: fen, color: voss }] };
}

test('king and relative pins are distinct from the availability of a capture', () => {
  const king = at('4k3/4p3/8/8/8/4R3/8/K7 w - - 0 1');
  const rook = at('5rk1/4p3/8/8/1B6/4R3/8/K7 w - - 0 1');
  const empty = at('6k1/4p3/8/8/1B6/4R3/8/K7 w - - 0 1');
  expect('e7 is pinned to the king.', king, true);
  expect('e7 is pinned to the king.', rook, false);
  expect('e7 is pinned to the rook and hanging.', rook, true);
  expect('e7 is pinned and hanging.', empty, false);
  expect('e7 is pinned to the rook.', empty, false);
  expect('e7 is hanging.', empty, true);
  expect('e7 is hanging.', at('6k1/4p3/8/8/8/8/8/K7 w - - 0 1'), false);
});

test('castling flags change when the king moves, not on check', () => {
  const history = play('e4 e5 Ke2');
  expect('Your king just lost its castling rights.', { history, voss: 'b' }, true);
  expect('Your king just lost its castling rights.', { history: history.slice(0, 2), voss: 'b' }, false);
});

test('a passed pawn can be neither doubled nor on the square it guards', () => {
  const ctx = at('6k1/8/8/3P4/8/8/8/K7 w - - 0 1');
  expect('My d5 pawn is passed.', ctx, true);
  expect('My d5 pawn is doubled.', ctx, false);
  expect('My d5 pawn occupies e6.', ctx, false);
});

test('two rooks cannot pool their captures under a singular subject', () => {
  const fen = '4k3/8/8/8/p6p/8/p6p/R3K2R w - - 0 1';
  const ctx = { history: play('Rxa2 Kd7 Rxa4 Kc6 Rxh2', fen), voss: 'w' };
  expect('That rook of mine ate a2 and a4.', ctx, true);
  expect('That rook of mine ate a2, a4 and h2.', ctx, false);
  expect('My rook on a4 started on a1.', ctx, true);
  expect('My rook on a4 started on h1.', ctx, false);
  expect('My rook took your bishop on h2.', ctx, false);
  expect('My rook took your pawn on h2.', ctx, true);
});

test('a recapturing pawn does not survive a further queen capture', () => {
  const ctx = at('r2qk2r/7p/8/p7/1b6/2Q5/8/1R2K3 w - - 0 1', 'b');
  const claim = 'Trade on b4 if you like; I am left a full exchange up with a fresh a-pawn.';
  expect(claim, ctx, false);
  expect(claim.replace('a-pawn', 'h-pawn'), ctx, true);
});

test('a unique graded defence differs from the only legal move', () => {
  const history = play('e4 e5'), h = history[1];
  const engine = { positions: [{ fen: h.fenBefore, top: ['e5'], played: 'e5', only: true }] };
  Object.assign(h, { bestCpHuman: 5, playedCpHuman: 5, onlyMoveGap: 0.4 });
  const ctx = { history, engine, voss: 'w' };
  expect('You found the only good move with 1...e5.', ctx, true);
  expect('1...e5 was the only legal move.', ctx, false);
  expect('Only good move you had.', ctx, false);
  h.bestCpHuman = h.playedCpHuman = -20;
  expect('1...e5 was the only good move.', ctx, false);
  h.bestCpHuman = h.playedCpHuman = 450;
  expect('You found the only good move with 1...e5.', ctx, false);
  h.onlyMoveGap = 0;
  expect('You found the only good move with 1...e5.', ctx, false);
});

test('retreat direction and prior visits have different witnesses', () => {
  const history = play('e4 d5 Nf3 d4 Ne5 d3 Nxd3');
  expect('My knight steps back to d3.', { history, voss: 'w' }, true);
  expect('My knight returned to d3.', { history, voss: 'w' }, false);
});

test('a still-legal reply, a defender and an immediate victim use the named turn', () => {
  const history = play('e4 e5 Nf3');
  const ctx = { history, voss: 'b' };
  expect('After Nf3 I can still play Nc6.', ctx, true);
  expect('After Nf3 I can no longer play Nc6.', ctx, false);
  expect('Your e4 pawn had no defenders before Nf3.', ctx, true);
  expect('Your e4 pawn had one defender before Nf3.', ctx, false);
  expect('2.Nf3 immediately won a queen.', ctx, false);
});

test('explicit movement and board damage are distinct', () => {
  const ctx = at('3k4/8/8/8/1B6/8/8/3K4 w - - 0 1');
  expect('My bishop attacks d6 from b4.', ctx, true);
  expect('My bishop attacks d6 from a3.', ctx, false);
  expect('My bishop can still take your rook.', ctx, false);
});

test('opposing bishop can take the long diagonal before the proposed arrival', () => {
  const s = "My bishop wants the long diagonal, and it's getting there first.";
  const fen = '4kb2/8/8/8/8/8/8/4KB2 b - - 0 1';
  expect(s, at(fen, 'w'), false);
  assert.ok(consequenceChecks(s, at(fen, 'b')).every(c => c.ok));
});

test('a dismissed runner has legal clearance only with the supporting king nearby', () => {
  const s = 'Your central pawns are the danger here, not the a-pawn.';
  const ctx = at('4k3/p7/K7/8/P3P3/8/8/8 w - - 0 1', 'b');
  expect(s, ctx, false);
  assert.ok(consequenceChecks(s, at('4k3/p7/K7/8/P3P3/8/8/8 b - - 0 1', 'b')).every(c => c.ok));
});

test('a denial needs both evaluations and a recorded transition', () => {
  const history = play('e4 e5');
  for (const voss of ['w', 'b']) for (const cp of [[80, -300], [-80, -300], [null, -300], [80, null]]) {
    const engine = { evals: cp.map((cpVoss, i) => ({ ply: i + 1, cpVoss })) };
    const statement = 'after 1...e5 the evaluation flipped from me being better to you being winning.';
    for (const prefix of ['', 'It is false that ', "It's false that ", 'It’s not true that ']) {
      const text = prefix + statement;
      const ctx = { history, voss, engine };
      expect(text, ctx, cp.every(Number.isFinite) && (cp[0] > 0) !== !!prefix);
      if (prefix) assert.equal(consequenceChecks(text, ctx)[0].span[0], 0);
    }
    expect(statement.replace('flipped', 'didn’t flip'), { history, voss, engine }, cp[0] < 0);
  }
});

test('capture lists check sequence, scope and the independently attributed move', () => {
  const history = play('Rxa2 Kd7 Rxa4 Kc6 Rxh2', '4k3/8/8/8/p6p/8/p6p/R3K2R w - - 0 1');
  for (const voss of ['w', 'b']) {
    const ctx = { history, voss };
    const claim = (voss === 'w' ? 'my' : 'your') + ' rook took a2 and a4';
    expect(claim + ' in that order.', ctx, true);
    expect(claim.replace('a2 and a4', 'a4, then a2'), ctx, false);
    expect(claim + ' in reverse order.', ctx, false);
    for (const pre of ['It is false that ', "It's false that ", 'It isn’t true that ']) {
      expect(pre + claim, ctx, false);
      expect(pre + claim.replace('a4', 'h2'), ctx, true);
      expect(pre + claim, { history: history.slice(1), voss }, false);
      expect(pre + claim, { history: [], voss }, false);
    }
    expect('Honestly, 1...Kd7 was played by White.', ctx, false);
    expect('Honestly, 1...Kd7 was played by Black.', ctx, true);
    expect('Honestly, 1...Kd7 was checkmate.', ctx, false);
  }
});

test('pin ownership, target and date survive a conflicting link', () => {
  const history = play('Bb4 Ra6', 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1');
  for (const voss of ['w', 'b']) {
    const ctx = { history, voss, linked: history[0] };
    for (const [owner, ok] of [['my', voss === 'b'], ['your', voss === 'w'], ['Black’s', true], ["White's", false]]) {
      const s = 'After 1...Ra6, e7 is pinned to ' + owner + ' rook on f8 and hanging.';
      expect(s, ctx, ok);
      const proof = consequenceChecks(s, ctx);
      assert.deepEqual(proof.map(c => [c.ply, c.ok]), [[2, ok], [2, true]]);
      for (const c of proof) assert.equal(s.slice(...c.span), c.token);
    }
    expect('At ply 2, e7 is pinned to the rook on b8.', ctx, false);
    expect('At ply 2, e7 is pinned to the queen on f8.', ctx, false);
    expect('At ply 3, e7 is pinned to the rook.', ctx, false);
    expect("It's false that e7 is pinned and hanging.", ctx, false);
  }
});

test('a dated source or legal reply overrides the enclosing board', () => {
  const history = play('e4 d5 Bb5+ c6');
  const ctx = { history, voss: 'w', linked: history.at(-1) };
  for (const prefix of ['After 1...d5, ', 'At ply 2, ']) {
    expect(prefix + 'my bishop attacks b5 from f1.', ctx, true);
    expect(prefix + 'I can play Bb5+ right now.', ctx, true);
    expect(prefix + 'Neither queen can play Qh5 right now.', ctx, false);
  }
  expect('At ply 4, my bishop attacks b5 from f1.', ctx, false);
  expect('At ply 4, I can play Bb5+ right now.', ctx, false);
  const unlinked = { history, voss: 'w', written: true };
  assert.equal(consequenceChecks('My bishop attacks b5 from f1 and my bishop attacks a4 from b5.', unlinked).some(c => !c.ok), true);
  assert.equal(consequenceChecks('I can play Bb5+ right now.', unlinked).some(c => !c.ok), true);
});

test('a proposed trade must start with the named legal capture and actor', () => {
  const ctx = at('r2qk2r/7p/8/p7/1b6/2Q5/8/1R2K3 w - - 0 1', 'b');
  for (const move of ['Rxb4', 'Qxb4', 'Bxb4']) {
    const line = "If you play " + move + " and we trade on b4, I'm left a full exchange up with an h-pawn.";
    expect(line, ctx, move !== 'Bxb4');
    expect(line.replace('you play', 'I play'), ctx, false);
    expect(line.replace('an h-pawn', 'a fresh a-pawn'), ctx, false);
  }
});

test('a denial on either side of a date covers only its own pin predicate', () => {
  const history = play('Kc2 Ra5 Bb4 Ra6', 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1');
  for (const voss of ['w', 'b']) {
    const ctx = { history, voss, linked: history[3] };
    for (const [date, pinned] of [['after 1...Ra5', false], ['after 2...Ra6', true], ['at ply 2', false]]) {
      for (const denial of ["It's false that", 'It is not true that', 'It isn’t true that']) {
        for (const lead of [denial + ' ' + date + ',', date + ', ' + denial]) {
          const text = lead + ' e7 is pinned and hanging.';
          expect(text, ctx, !pinned);
          const receipt = consequenceChecks(text, ctx).find(c => c.token.includes('pinned'));
          assert.deepEqual(receipt.span, [text.indexOf(denial), text.length - 1]);
        }
      }
      for (const verb of ["isn't", 'isn’t', 'is not']) expect(date + ', e7 ' + verb + ' pinned.', ctx, !pinned);
      expect(date + ', e7 is hanging.', ctx, true);
      expect("It's false that " + date + ', e7 is hanging.', ctx, false);
    }
    expect("It's false that after 1...Ra5, e7 is pinned, but after 2...Ra6, e7 is pinned and hanging.", ctx, true);
    expect("After 1...Ra5, e7 is hanging, but it's false that after 2...Ra6, e7 is pinned.", ctx, false);
    expect("After 2...Ra6, White's pawn on e7 is pinned.", ctx, false);
    expect('After 2...Ra6, Black’s e7 pawn is pinned.', ctx, true);
  }
});

test('a persistent pin requires a verified transition even under denial', () => {
  const moves = play('Kc2 Ra5 Bb4 Ra6', 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1');
  for (const voss of ['w', 'b']) {
    for (const [change, supported] of [
      [() => {}, true],
      [h => delete h[3].fenBefore, true],
      [h => delete h[3].fenAfter, false],
      [h => { delete h[3].fenBefore; h.splice(2, 1); }, false],
      [h => { h[2].fenAfter = h[1].fenAfter; }, false],
      [h => { h[3].uci = 'a5a7'; }, false],
      [h => { h[3].san = 'Ra7'; }, false],
      [h => { h[3].recordedSan = 'Ra6#'; }, false],
      [h => h.unshift(h[2]), false],
    ]) {
      const history = structuredClone(moves);
      change(history);
      const ctx = { history, voss, linked: history.at(-1) };
      for (const date of ['', 'after 2...Ra6, ']) {
        expect(date + 'e7 is still pinned.', ctx, supported);
        expect("It's false that " + date + 'e7 is still pinned.', ctx, false);
      }
      if (ctx.linked.fenAfter) {
        const checks = consequenceChecks('e7 is still pinned and hanging.', ctx);
        assert.ok(checks.some(c => c.token === 'hanging' && c.ok));
      }
    }
    expect('It is false that after 2.Bb4, e7 is still pinned.', { history: moves, voss }, true);
  }
});

test('pin duration applies to the inner state before an outer denial', () => {
  const history = play('Kc2 Ra5 Bb4 Ra6 Bc3', 'r4rk1/4p3/8/8/8/2B1R3/8/1K6 w - - 0 1');
  for (const [ply, prior, now] of [[2, false, false], [3, false, true], [4, true, true], [5, true, false]]) {
    for (const [verb, truth] of [
      ['is pinned', now], ['is not pinned', !now], ["isn't pinned", !now],
      ['is still pinned', prior && now], ['is still not pinned', !prior && !now],
      ['is not still pinned', !(prior && now)], ['isn’t still pinned', !(prior && now)],
      ['is no longer pinned', prior && !now],
    ]) {
      for (const denial of ['', "It's false that "]) {
        const text = denial + 'at ply ' + ply + ', your e7 pawn ' + verb + '.';
        const ctx = { history, voss: 'w' };
        expect(text, ctx, truth !== !!denial);
        const [proof] = consequenceChecks(text, ctx);
        assert.deepEqual(proof.span, [denial ? 0 : text.indexOf('your'), text.length - 1]);
        if (/still|no longer/.test(verb)) {
          const broken = structuredClone(history);
          broken[ply - 1].uci = 'h1h8';
          expect(text, { ...ctx, history: broken }, false);
        }
      }
    }
  }
});
