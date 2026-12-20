import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { compact } from '../public/js/store.js';
import { lineContext } from '../server/saved-lines.js';
import { scrubText } from '../server/verify.js';

function score(num, humanColor, line, startFen) {
  const board = new Chess(startFen);
  const rec = { num, id: 'g' + num, createdAt: new Date(num * 1000).toISOString(), startFen: board.fen(),
    humanColor, aiColor: humanColor === 'w' ? 'b' : 'w', status: 'over', termination: 'resignation', result: '0-1',
    moves: [], humanMoves: [], decisions: [], transcript: [], evals: [], gameTags: [] };
  for (const san of line.split(' ')) {
    const m = board.move(san), ply = rec.moves.length + 1;
    const label = Math.ceil(ply / 2) + (m.color === 'w' ? '.' : '...') + san;
    const row = { ply, san, label, color: m.color, uci: m.lan, fenBefore: m.before, fenAfter: m.after };
    rec.moves.push(row);
    if (m.color === humanColor) rec.humanMoves.push({ ...row, tags: [], cpLoss: 0 });
  }
  return rec;
}

function prior() {
  const g = score(1, 'w', 'e4 d5 a3 h6 a4 dxe4');
  for (const h of g.humanMoves.slice(1)) {
    h.cpLoss = 110;
    h.tags.push({ tag: 'dropped_pawn', detail: h.label + ' dropped the pawn on e4 to dxe4' });
  }
  return g;
}

const claim = "the second pawn you've handed me across two games.";
function check(g, ply, others, text, ok, shown = ok) {
  const ctx = lineContext(g, { kind: 'reaction', ply }, { others });
  const v = scrubText(text, ctx);
  const token = text.includes('sixth pawn') ? 'sixth pawn' : text.match(/the \w+ pawn/g).at(-1), start = text.lastIndexOf(token);
  assert.equal(v.text, shown ? text : "", text);
  assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
    [[token, [start, start + token.length], ok]], text);
}

for (const format of [g => g, compact]) for (const side of ['w', 'b']) {
  test(`pawn gifts follow distinct origins and each game's human seat, ${format.name || 'full'} ${side}`, () => {
    const g = side === 'w' ? score(2, side, 'e4 d5 a3 dxe4') : score(2, side, 'd4 e5 h3 a6 dxe5');
    const h = g.humanMoves.at(-1);
    h.bestCpHuman = 0;
    h.playedCpHuman = -100;
    const p = prior(), games = [format(p)];
    for (const tags of [[], [{ tag: 'endgame_error' }]]) {
      h.tags = tags;
      check(g, h.ply, games, claim, true);
    }
    for (const wrong of ['third', 'fourth', 'fifth', 'sixth']) check(g, h.ply, games, claim.replace('second', wrong), false);
    for (const wrong of ["I've handed you", "you've handed you", "I've captured"]) {
      check(g, h.ply, games, claim.replace("you've handed me", wrong), false);
    }
    check(g, h.ply, games, claim.replace('two games', 'three games'), false);
    check(g, h.ply, [], claim, false);
    check(g, h.ply + 1, games, claim.replace("you've handed me", "I've captured"), true);
    p.humanMoves[1].tags[0].detail = '2.a3 dropped the pawn on d4 to exd4';
    check(g, h.ply, [format(p)], claim, false);
  });
}

test('the named king must be able to take now, even if a rook can take another pawn', () => {
  const fen = '8/2bPk3/K3P3/8/8/6r1/6P1/8 w - - 0 1';
  const text = "My king is standing right next to it, and that's " + claim;
  for (const line of ['Ka7', 'Ka7 Bd8 Ka8 Rb3', 'd8=N', 'd8=N Bxd8 Ka7 Kxe6']) {
    const g = score(2, 'w', line, fen);
    // The tally has its own witness, but the king is next to both d7 and e6.
    check(g, 1, [prior()], text, line.startsWith('Ka7'), false);
    check(g, 1, [prior()], text.replace('next to it', 'next to your e6 pawn'), line.startsWith('Ka7'));
  }
});

function twoDrops() {
  const p = score(1, 'w', 'e4 d5 a3 dxe4 f4 e5 h3 exf4');
  for (const [i, offer] of [[1, 'e4 to dxe4'], [3, 'f4 to exf4']]) {
    const h = p.humanMoves[i];
    h.cpLoss = 130;
    h.tags = [{ tag: 'dropped_pawn', detail: h.label + ' dropped the pawn on ' + offer }];
  }
  return p;
}

for (const side of ['w', 'b']) {
  test('pawn ordinal polarity requires complete grades through the browser as ' + side, async t => {
    const store = await import('../public/js/store.js');
    const storage = new Map();
    globalThis.localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k), key: i => [...storage.keys()][i], get length() { return storage.size; } };
    t.after(() => { delete globalThis.localStorage; });
    const wire = p => {
      storage.clear();
      store.put(p);
      return JSON.parse(JSON.stringify(store.history('g2')));
    };
    const g = side === 'w' ? score(2, side, 'e4 d5 a3') : score(2, side, 'd4 e5 h3 a6');
    const h = g.humanMoves.at(-1);
    h.bestCpHuman = 0;
    h.playedCpHuman = -120;
    const third = claim.replace('second', 'third');
    const testLine = (games, text, ok) => check(g, h.ply, games, text, ok);
    for (const p of [twoDrops(), compact(twoDrops())]) {
      const intact = wire(p);
      for (const neg of ["That's not ", "That isn't ", "That wasn’t ", 'That is not actually ']) {
        testLine(intact, neg + third, false);
        testLine(intact, neg + claim, true);
      }
      testLine(intact, "I didn't hesitate, and that's " + third, true);
      testLine(intact, "That's not " + claim.replace("you've handed me", "I've handed you"), false);
      testLine([p, { ...p, id: 'clone' }], third, false);
      for (const tags of [undefined, null, {}, [null], [{}], [{ tag: 'unknown' }]]) {
        const broken = structuredClone(p);
        broken.humanMoves[1].tags = tags;
        for (const games of [[broken], wire(broken)]) {
          testLine(games, claim, false);
          testLine(games, "That's not " + third, false);
        }
      }
      p.humanMoves[1].tags = [];
      const empty = wire(p);
      assert.deepEqual(empty[0].humanMoves[1].tags, []);
      testLine(empty, claim, true);
      testLine(empty, third, false);
    }
    const recent = compact(twoDrops());
    delete recent.humanMoves[0].tags;
    testLine(wire(recent), third, false);
    const legacy = compact(twoDrops());
    delete legacy.explicitTags;
    delete legacy.humanMoves[0].tags;
    testLine(wire(legacy), third, true);
    legacy.humanMoves[0].tags = null;
    testLine(wire(legacy), third, false);
    legacy.humanMoves[0].tags = [];
    delete legacy.humanMoves[1].tags;
    testLine(wire(legacy), claim, false);
    testLine(wire(legacy), "That isn't " + third, false);
    testLine([], "That isn't " + claim, false);
  });
}

test('pawn ordinal binds both a nominated attacker and its target', () => {
  const g = score(2, 'w', 'Ka7', '8/2bPk3/K3P3/8/8/6r1/6P1/8 w - - 0 1');
  for (const [attacker, square] of [['king', 'e6'], ['rook', 'g2']]) {
    for (const target of ['e6', 'g2']) {
      const name = 'My ' + attacker + ' is standing right next to your ' + target + ' pawn, and ';
      check(g, 1, [prior()], name + "that's " + claim, target === square);
      check(g, 1, [prior()], name + "that isn't " + claim.replace('second', 'third'), target === square);
    }
  }
});

for (const side of ['w', 'b']) {
  const [fen, step, promote, king, rook] = side === 'w'
    ? ['8/2bPk3/K3P3/8/8/6r1/6P1/8 w - - 0 1', 'Ka7', 'd8=N', 'e6', 'g2']
    : ['8/6p1/6R1/8/8/k3p3/2BpK3/8 b - - 0 1', 'Ka2', 'd1=N', 'e3', 'g7'];
  test('a separate pawn observation keeps its own board verdict as ' + side, () => {
    const source = side === 'w' ? 'g3' : 'g6';
    const later = side === 'w' ? ' Bxd8 Ka7 Kxe6' : ' Bxd1 Ka2 Kxe3';
    for (const line of [step, promote, promote + later]) {
      const g = score(2, side, line, fen);
      for (const tags of [[], [{ tag: 'endgame_error' }]]) for (const p of [prior(), compact(prior())]) {
        g.humanMoves[0].tags = tags;
        const ctx = lineContext(g, { kind: 'reaction', ply: 1 }, { others: [p] });
        for (const offer of [
          `My rook on ${source} can take your ${rook} pawn instead of your ${king} pawn`,
          `My rook can take another pawn instead of ${king}`,
        ]) for (const observation of [
          'sits undefended', 'goes undefended', 'still lies unguarded', 'remains undefended',
          'just hangs', 'already hangs', 'simply hangs', 'still hangs',
        ]) {
          for (const ending of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
            const text = `${offer}, but your ${king} pawn ${observation}, and ${ending}`;
            const v = scrubText(text, ctx);
            const token = text.match(/the (second|third) pawn/)[0], at = text.indexOf(token);
            const counts = v.checks.filter(c => c.kind === 'count');
            assert.deepEqual(counts.map(c => [c.token, c.span, c.ok]), [[token, [at, at + token.length], true]], text);
            if (offer.includes(source) && ending.startsWith("that's")) {
              if (observation === 'just hangs') assert.deepEqual(counts[0].span, [101, 116]);
              if (observation === 'already hangs') assert.deepEqual(counts[0].span, [104, 119]);
            }
            assert.deepEqual(v.checks.filter(c => c.token.includes(king)).map(c => c.ok), [line === step], text);
            assert.equal(v.text === text, line === step, text);
          }
        }
      }
    }
  });

  test('a participle describes the replacement while a finite predicate starts a clause as ' + side, () => {
    const later = side === 'w' ? ' Bxd8 Ka7 Kxe6' : ' Bxd1 Ka2 Kxe3';
    for (const line of [step, promote, promote + later]) {
      const g = score(2, side, line, fen);
      for (const [name, p] of [['the one on ', prior()], ['your ', compact(prior())]]) {
        const ctx = lineContext(g, { kind: 'reaction', ply: 1 }, { others: [p] });
        for (const ending of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
          function verify(lead, ok) {
            const text = lead + ', and ' + ending;
            const v = scrubText(text, ctx);
            const token = text.match(/the (second|third) pawn/)[0], at = text.indexOf(token);
            assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
              [[token, [at, at + token.length], ok]], text);
            return v;
          }
          for (const sq of ['d4', rook]) {
            const target = name + sq + (name === 'your ' ? ' pawn' : '');
            for (const description of ['left hanging by your last move', 'just left hanging', 'still left completely hanging', 'left en prise']) {
              verify(`My rook can take a pawn, not the one on ${king} but ${target} ${description}`, sq === rook);
            }
          }
          const lead = `My rook can take your ${rook} pawn instead of ${king}, but your ${king} pawn `;
          verify(lead + 'is left hanging', true);
          for (const idiom of ['hangs on by a thread', 'just hangs on by a thread', 'still hangs in the balance']) {
            const v = verify(lead + idiom, true);
            assert.deepEqual(v.checks.map(c => c.kind), ['count']);
            assert.ok(v.text);
          }
        }
      }
    }
  });

  test('a reason or condition preserves the replacement target as ' + side, () => {
    const later = side === 'w' ? ' Bxd8 Ka7 Kxe6' : ' Bxd1 Ka2 Kxe3';
    const [source, empty] = side === 'w' ? ['g3', 'h3'] : ['g6', 'h6'];
    const contrast = `My rook can take a pawn, not the one on ${king} but `;
    for (const line of [step, promote, promote + later]) {
      const g = score(2, side, line, fen);
      const leads = [
        ['thanks to your last move', 'the one on '],
        ['regardless of your reply', 'your '],
        ['unless you stop me', ''],
        ['unless my king moves', 'one on '],
        ['because you let me', 'one on '],
        ['seconds later', 'the pawn on '],
        ['perhaps', ''],
      ].flatMap(([tail, prefix]) => {
        const target = sq => contrast + prefix + sq + (prefix === 'your ' ? ' pawn ' : ' ') + tail;
        return [[target('d4'), false], [target(rook), true], [contrast + 'that one ' + tail, false]];
      });
      leads.push(
        [contrast + 'a different pawn thanks to your last move', false],
        [`My rook there on ${source} can take your ${rook} pawn`, true],
        [`My rook there on ${empty} can take your ${rook} pawn`, false],
      );
      for (const [lead, ok] of leads) for (const p of [prior(), compact(prior())]) {
        check(g, 1, [p], lead + ", and that's " + claim, ok);
        check(g, 1, [p], lead + ", and that isn't " + claim.replace('second', 'third'), ok);
      }
    }
  });

  test('file, rank and square must identify the same capturing rook as ' + side, () => {
    const [source, blocked, rank] = side === 'w' ? ['g3', 'g6', 'third'] : ['g6', 'g3', 'sixth'];
    const two = side === 'w' ? fen.replace('K3P3', 'K3P1r1') : fen.replace('k3p3', 'k3p1R1');
    for (const position of [fen, two]) {
      const g = score(2, side, step, position);
      const board = new Chess(g.moves[0].fenAfter);
      assert.deepEqual(board.moves({ verbose: true }).filter(m => m.to === rook && m.captured === 'p').map(m => m.from), [source]);
      if (position === two) assert.equal(board.get(blocked).type, 'r');
      const ctx = lineContext(g, { kind: 'reaction', ply: 1 }, { others: [prior()] });
      for (const sq of [blocked, source]) {
        for (const lead of [
          `g-file rook at ${sq}`, `rook on the g-file at ${sq}`, `rook at ${sq} on the g-file`,
          `g-file rook on ${sq}`, `rook on the ${rank} rank from ${sq}`, `${rank}-rank rook at ${sq}`,
          `rook at ${sq} from rank ${source[1]}`, `rook on the g-file currently at ${sq}`,
        ]) {
          for (const verb of ['can', `cannot take your ${king} pawn but it can`]) {
            for (const free of ['', ' for free']) for (const sign of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
              const text = `My ${lead} ${verb} take your ${rook} pawn${free}, and ${sign}`;
              const token = text.match(/the (second|third) pawn/)[0], start = text.indexOf(token);
              const v = scrubText(text, ctx);
              assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
                [[token, [start, start + token.length], sq === source]], text);
              assert.equal(v.text === text, sq === source && (!free || !v.checks.some(c => !c.ok)), text);
            }
          }
        }
      }
    }
  });

  test('location modifiers preserve the source of a pawn offer as ' + side, () => {
    const [from, empty] = side === 'w' ? ['g3', 'h3'] : ['g6', 'h6'];
    const later = side === 'w' ? ' Bxd8 Ka7 Kxe6' : ' Bxd1 Ka2 Kxe3';
    // An h-file rook can be present without being able to take the pawn.
    for (const position of [fen, fen.replace(/6([rR])1/, '6$1$1')]) {
      const g = score(2, side, step, position);
      for (const p of [prior(), compact(prior())]) {
        const ctx = lineContext(g, { kind: 'reaction', ply: 1 }, { others: [p] });
        for (const file of ['g', 'h']) for (const subject of [
          `${file}-file rook`, `${file} file rook`, `rook on the ${file}-file`,
          `${file}-file rook on ${from}`, `${from} rook on the ${file}-file`,
          `${file}-file rook cannot take your ${king} pawn but it`,
        ]) {
          for (const free of ['', ' for free']) for (const sign of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
            const text = `My ${subject} can take your ${rook} pawn${free}, and ${sign}`;
            const token = text.match(/the (second|third) pawn/)[0], at = text.indexOf(token);
            const v = scrubText(text, ctx);
            assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
              [[token, [at, at + token.length], file === 'g']], text);
            if (!free) assert.equal(v.text === text, file === 'g', text);
          }
        }
      }
    }
    for (const line of [step, promote, promote + later]) {
      const g = score(2, side, line, fen);
      for (const p of [prior(), compact(prior())]) {
        const ctx = lineContext(g, { kind: 'reaction', ply: 1 }, { others: [p] });
        const longer = ['sitting right there', 'standing over there', 'quietly waiting', 'waiting there'];
        for (const location of ['over there', 'right there', 'still sitting', 'now standing', ...longer]) {
          const observations = longer.includes(location)
            ? ['', 'just hangs', 'already hangs', 'just hangs on by a thread'] : [''];
          for (const sq of [empty, from]) for (const observation of observations) {
            const extra = observation ? ` instead of your ${king} pawn, but your ${king} pawn ${observation}` : '';
            for (const sign of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
              const text = `My rook ${location} on ${sq} can take your ${rook} pawn${extra}, and ${sign}`;
              const v = scrubText(text, ctx);
              const token = text.match(/the (second|third) pawn/)[0], at = text.indexOf(token);
              assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
                [[token, [at, at + token.length], sq === from]], text);
              const literal = observation.endsWith('hangs');
              assert.deepEqual(v.checks.filter(c => c.token.includes(king)).map(c => c.ok),
                literal ? [line === step] : [], text);
              assert.equal(v.text === text, sq === from && (!literal || line === step), text);
            }
          }
        }
        const other = side === 'w' ? 'd4' : 'd5';
        for (const sq of [from, empty]) {
          for (const wording of ['can', 'is ready to', 'is on hand to', `threatening ${rook} can`,
            `with its sights on ${rook} can`, `bearing down on ${rook} can`,
            `threatening ${rook} cannot take your ${king} pawn but it can`]) {
            for (const sign of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
              const text = `My rook on ${sq} ${wording} take your ${rook} pawn, and ${sign}`;
              const v = scrubText(text, ctx);
              const token = text.match(/the (second|third) pawn/)[0], at = text.indexOf(token);
              assert.deepEqual(v.checks.filter(c => c.kind === 'count').map(c => [c.token, c.span, c.ok]),
                [[token, [at, at + token.length], sq === from]], text);
              assert.equal(v.text === text, sq === from, text);
            }
          }
          for (const target of [rook, other]) {
            check(g, 1, [p], `My rook on ${sq} is on hand to take not ${king} but ${target}, and that's ${claim}`,
              sq === from && target === rook);
          }
        }
        const [rank, wrong] = side === 'w' ? ['third', 'sixth'] : ['sixth', 'third'];
        for (const [source, ok] of [
          ['on the h-file', false], ['on the g-file', true], ['from the h file', false], ['from the g file', true],
          [`on the ${rank} rank`, true], [`on the ${wrong} rank`, false],
          [`on rank ${from[1]}`, true], [`on the ${side === 'w' ? '6th' : '3rd'} rank`, false],
          ['on that square', false], ['on the other square', false], ['from either square', false],
          [`on ${from} on that square`, false], [`on ${from} on ${empty}`, false],
          [`on ${from} or ${empty}`, false], [`on ${from} from ${empty}`, false],
          [`on ${from} with its sights on ${rook} from the other square`, false],
          [`on the g-file with its sights on ${rook}`, true], ['on the h-file bearing down on ' + rook, false],
        ]) {
          for (const verb of ['can', `cannot take your ${king} pawn but can`]) {
            for (const sign of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
              check(g, 1, [p], `My rook ${source} ${verb} take your ${rook} pawn, and ${sign}`, ok);
            }
          }
        }
        for (const [source, ok] of [['the other square', false], ['the h-file', false], [from, true], [empty, false]]) {
          for (const sign of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
            check(g, 1, [p], `My rook can take your ${rook} pawn from ${source}, and ${sign}`, ok);
          }
        }
      }
    }
  });

  test('a pawn offer needs one immediate move with the stated origin and target as ' + side, () => {
    const [r, k, wrongR, wrongK] = side === 'w' ? ['g3', 'e7', 'h3', 'f7'] : ['g6', 'e2', 'h6', 'f2'];
    const later = side === 'w' ? ' Bxd8 Ka7 Kxe6' : ' Bxd1 Ka2 Kxe3';
    for (const line of [step, promote, promote + later]) {
      const g = score(2, side, line, fen);
      const leads = [
        [`My king on ${k} can take your ${king} pawn`, line === step],
        [`My king on ${wrongK} can take your ${king} pawn`, false],
        [`My rook on ${k} can take your ${rook} pawn`, false],
        [`My king on ${r} can take your ${rook} pawn`, false],
        [`My rook on ${wrongR} cannot take ${king} but it can take ${rook}`, false],
        [`My rook on ${r} cannot take ${king} but it can take ${rook}`, true],
        ...[r, wrongR].flatMap(from => [
          [`My rook on ${from} can take your ${rook} pawn`, from === r],
          [`My rook on ${from} can take a pawn, not the one on ${king} but the one on ${rook}`, from === r],
        ]),
        ...['one', 'the one'].flatMap(noun => [
          [`My rook can take a pawn, not ${king} but ${noun} on ${rook}`, true],
          [`My rook can take not ${king} but ${noun} on d4`, false],
          [`My rook can take a pawn, not ${king} but ${noun} on d4 this turn`, false],
          [`My rook can take a pawn, not ${king} but ${noun} on ${rook} or d4`, false],
        ]),
        [`My rook can take a pawn, not ${king} but the other one`, false],
        [`My rook can take a pawn, not ${king} but a different pawn`, false],
        // After promotion the new knight guards the pawn independently.
        ...(line === step ? ['is undefended', 'remains undefended',
          'just hangs', 'already hangs', 'simply hangs', 'still hangs', 'also looks weak'].map(predicate =>
          [`My rook can take another pawn instead of ${king}, but your ${king} pawn ${predicate}`, true]) : []),
      ];
      for (const [lead, ok] of leads) for (const p of [prior(), compact(prior())]) {
        check(g, 1, [p], lead + ", and that's " + claim, ok);
        check(g, 1, [p], lead + ", and that isn't " + claim.replace('second', 'third'), ok);
      }
    }
  });

  test('a contrast specifies the pawn even after a generic object as ' + side, () => {
    const multiple = side === 'w' ? '8/4k3/K3P1r1/8/8/8/6P1/8 w - - 0 1' : '8/6p1/8/8/8/k3p1R1/4K3/8 b - - 0 1';
    for (const [board, move] of [[fen, step], [fen, promote], [multiple, step]]) {
      const g = score(2, side, move, board);
      const canKing = move === step;
      const leads = [
        ...['', 'a pawn, '].flatMap(object => [
          [`My rook can take ${object}not the one on ${king} but the one on d4`, false],
          [`My rook can take ${object}not the one on ${king} but the one on ${rook}`, true],
          [`My king can take ${object}not ${rook} but d4`, false],
          [`My king can take ${object}not ${rook} but ${king}`, canKing],
          [`My rook can take ${object}not your ${king} pawn but your d4 pawn right now`, false],
          [`My rook can take ${object}not your ${king} pawn but your ${rook} pawn right now`, true],
          [`My rook can take ${object}not ${king} but that one`, false],
        ]),
        [`My rook can take the other pawn, not d4 but ${king}`, board === multiple],
        [`My rook can take a pawn, not ${king} but ${king}`, false],
        [`My rook can take a pawn, not ${king} but either d4 or ${rook}`, false],
        [`My rook can take a pawn, not ${king} but only for now`, true],
        [`My rook can take a pawn, not ${king} but your d4 pawn is safe`, true],
        [`My rook can take a pawn, not ${king} but only for one turn`, true],
        [`My rook can take a pawn, not ${king} but it won't last`, true],
        [`My rook can take a pawn, not ${king} but my king can take ${rook}`, false],
      ];
      for (const [lead, ok] of leads) for (const p of [prior(), compact(prior())]) {
        check(g, 1, [p], lead + ", and that's " + claim, ok);
        check(g, 1, [p], lead + ", and that isn't " + claim.replace('second', 'third'), ok);
      }
    }
  });

  test('only the asserted capture can witness a pawn ordinal as ' + side, () => {
    const kingOffer = 'my king can take your ' + king + ' pawn';
    const rookOffer = 'my rook can take the pawn on ' + rook;
    for (const move of [step, promote]) {
      const g = score(2, side, move, fen);
      const kingWins = move === step;
      for (const [lead, ok] of [
        ...[king, rook, 'd4'].flatMap(square => {
          const kingCan = square === king && kingWins, rookCan = square === rook;
          const one = 'the one on ' + square;
          return [
            ['My king can take ' + one, kingCan],
            ['My king can take ' + one + ' instead of retreating', kingCan],
            ['Instead of retreating, my rook can take ' + one, rookCan],
            ['My rook can take ' + one, rookCan],
            ['My king can capture your pawn on ' + square, kingCan],
            ['My rook can take not ' + king + ' but ' + one + ' right now', rookCan],
            ['My king can take not ' + rook + ' but ' + one, kingCan],
            ['My rook can take another pawn instead of ' + one + ', but only for now', !rookCan],
            ['My king can take the other pawn rather than ' + one + ', but only just', kingWins && !kingCan],
          ];
        }),
        ['My rook can take another pawn instead of your ' + king + ' pawn, but only for now', true],
        ['My rook can take another pawn instead of your ' + king + ' pawn, but only because you let it', true],
        ['Instead of your ' + king + ' pawn, my rook can take another pawn, but only with care', true],
        ['My rook can take another pawn instead of your ' + king + ' pawn, but your d4 pawn is safe', true],
        ['My rook can take another pawn instead of your ' + rook + ' pawn, but only just', false],
        ['Instead of retreating, my rook can take that one', false],
        ['My rook can take not ' + king + ' but only that one', false],
        ['My king can take not ' + rook + ' but only the one on ' + king, kingWins],
        ['Instead of retreating, ' + kingOffer, kingWins],
        ['Rather than retreat, ' + rookOffer, true],
        ['Instead of retreating, my king can take your ' + rook + ' pawn', false],
        ['Rather than wait, my rook can take on ' + king, false],
        [kingOffer + ' rather than retreat', kingWins],
        [rookOffer + ', instead of waiting', true],
        ['Instead of that one, ' + rookOffer, false],
        [kingOffer + ' rather than that one', false],
        ['Rather than take your ' + king + ' pawn, ' + kingOffer, false],
        ['Rather than take your ' + king + ' pawn, ' + rookOffer, true],
        ['My rook can take another pawn, just not your ' + rook + ' pawn', false],
        ['My rook can take another pawn, definitely not the one on ' + king, true],
        ['My king can take another pawn, certainly not the one on ' + king, false],
        ['My king can take another pawn, just not your ' + rook + ' pawn', kingWins],
        [rookOffer + ', but not with my rook', false],
        ['My rook can take not your ' + king + ' pawn but your d4 pawn right now', false],
        ['My rook can take not your ' + king + ' pawn but your ' + rook + ' pawn right now', true],
        ['My king can take not ' + rook + ' but the one on ' + king + ' immediately', kingWins],
        ['My king can take not ' + rook + ' but d4 for free', false],
        ['My rook can take not ' + king + ' but that one right now', false],
        ['My rook can take not ' + king + ' but ' + rook + ' or d4', false],
        ["My king can take another pawn instead of your " + king + " pawn", false],
        ["My king can take another pawn instead of your " + rook + " pawn", kingWins],
        ["My king can take the other pawn rather than " + king, false],
        ["My king can take the other pawn rather than " + rook, kingWins],
        ["My rook can take another pawn instead of your " + rook + " pawn", false],
        ["My rook can take another pawn instead of your " + king + " pawn", true],
        ["My rook can take it, but not " + rook, false],
        ["My rook can take it, but not " + king, true],
        ["My rook can take it instead of your pawn on " + rook, false],
        ["My rook can take it instead of your pawn on " + king, true],
        ["My king can take not your " + king + " pawn but your " + rook + " pawn", false],
        ["My king can take not your " + rook + " pawn but your " + king + " pawn", kingWins],
        ["My rook can take not " + king + " but " + rook, true],
        ["My rook can take not " + king + " but d4", false],
        ["My rook can take another pawn instead of that one", false],
        ["Rather than your " + rook + " pawn, " + rookOffer, false],
        [rookOffer + ", but not by my rook", false],
        [rookOffer + ", but not by my king", true],
        [rookOffer + " rather than " + rook, false],
        ["My king cannot take " + rook + " but my rook can take another pawn instead of " + king, true],
        ["My king cannot take " + king + " but can take " + rook, false],
        ["My king cannot take " + king + " but it can take " + rook, false],
        ["My king cannot take " + king + " but my rook can take " + rook, true],
        ["My king can take " + king + " instead of " + rook, kingWins],
        ["My king can take " + rook + " rather than " + king, false],
        ["My king can't take your " + king + " pawn but can take your " + rook + " pawn", false],
        ["My king cannot take your " + king + " pawn, but it can take your " + rook + " pawn", false],
        ["My king cannot take your " + king + " pawn, but " + rookOffer, true],
        ["My rook cannot take your " + king + " pawn but it can take your " + rook + " pawn", true],
        ["My rook cannot take your " + rook + " pawn but can take your " + king + " pawn", false],
        ["My king cannot take your " + rook + " pawn but can take your " + king + " pawn", kingWins],
        ["My king or my rook cannot take your " + king + " pawn but it can take your " + rook + " pawn", false],
        [kingOffer + " because it isn't defended", kingWins],
        ["Because it isn't defended, " + rookOffer, true],
        ["My king cannot take your " + rook + " pawn because it isn't defended", false],
        [kingOffer + " instead of your " + rook + " pawn", kingWins],
        ["Rather than your " + king + " pawn, " + rookOffer, true],
        ["My rook, not my king, can take your " + rook + " pawn", true],
        ["My king, not my rook, can take your " + rook + " pawn", false],
        ["My king cannot take your " + king + " pawn but someone can take your " + rook + " pawn", false],
        ["My king rather than my rook can take your " + rook + " pawn", false],
        ["My rook instead of my king can take your " + rook + " pawn", true],
        ["Your " + king + " pawn can be taken by my king rather than by my rook", kingWins],
        ["Your " + king + " pawn can be taken by my rook rather than by my king", false],
        ["I didn't say " + rookOffer + ', I said ' + kingOffer, kingWins],
        ["I didn't say " + kingOffer + ', I said ' + rookOffer, true],
        ["My king can't take your " + rook + ' pawn, but ' + kingOffer, kingWins],
        ["I didn't say my rook can take it, I said " + kingOffer, kingWins],
        ['Forget the pawn on ' + rook + ', your ' + king + ' pawn can be taken by my king', kingWins],
        ['Your pawn on ' + king + ' is still there, but my king can take your ' + rook + ' pawn', false],
        ["I didn't say my king can take it, I said my rook can take the pawn on " + king, false],
        ['My rook can take the pawn on ' + rook + ', not your ' + king + ' pawn', true],
        ['My rook cannot take the pawn on ' + rook, false],
        [rookOffer + ', but my king cannot take your ' + king + ' pawn', false],
        ['My rook can take my ' + rook + ' pawn', false],
        ['My king can take your ' + king + ' pawn and ' + rookOffer, false],
        ['My king or my rook can take the pawn on ' + rook, false],
        ['My rook can take your ' + king + ' pawn or the pawn on ' + rook, false],
        ["I didn't say " + kingOffer + ', I said my rook can take it', false],
      ]) {
        for (const p of [prior(), compact(prior())]) {
          check(g, 1, [p], lead + ", and that's " + claim, ok);
          check(g, 1, [p], lead + ", and that isn't " + claim.replace('second', 'third'), ok);
        }
      }
    }
  });
}

test('an excluded attacker cannot erase a different legal capture of the same pawn', () => {
  for (const [rank, valid] of [['K3P2r', true], ['K3P3', false]]) {
    const g = score(2, 'w', 'Ka7', '8/4k3/' + rank + '/8/8/8/8/8 w - - 0 1');
    for (const p of [prior(), compact(prior())]) {
      const ctx = lineContext(g, { kind: 'reaction', ply: 1 }, { others: [p] });
      for (const [agent, ok] of [['king', valid], ['rook', true], ['king on e7', valid], ['king on f7', true]]) {
        for (const ending of ["that's " + claim, "that isn't " + claim.replace('second', 'third')]) {
          const text = "Your e6 pawn can be taken, but not by my " + agent + ", and " + ending;
          const checks = scrubText(text, ctx).checks.filter(c => c.kind === 'count');
          assert.deepEqual(checks.map(c => c.ok), [ok], text);
        }
      }
    }
  }
});

for (const [human, fen, step, rank, wrong, square, target, otherPawn] of [
  ['w', '8/2bPk3/K3P1r1/8/8/6r1/6P1/8 w - - 0 1', 'Ka7', 'third', 'sixth', 'g3', 'g2', 'e6'],
  ['b', '8/6p1/6R1/8/8/k3p1R1/2BpK3/8 b - - 0 1', 'Ka2', 'sixth', 'third', 'g6', 'g7', 'e3'],
]) {
  test('the same located rook must satisfy the price and the independent ordinal as ' + human, () => {
    const rec = score(2, human, step, fen);
    for (const others of [[], [prior()], [compact(prior())]]) {
      const ctx = lineContext(rec, { kind: 'reaction', ply: 1 }, { others });
      for (const price of ['', ' for free']) {
        const text = 'My rook at ' + square + ', aiming at ' + target + ', can take your ' + target +
          ' pawn' + price + ", and that's " + claim;
        const v = scrubText(text, ctx);
        assert.equal(v.text === text, !!others.length);
        const capture = v.checks.find(c => c.kind === (price ? 'free material' : 'legal capture'));
        assert.equal(capture?.ok, true);
        assert.equal(text.slice(...capture.span), capture.token);
        assert.equal(v.checks.some(c => c.kind === 'count' && c.ok), !!others.length);
      }
    }
    for (const others of [[prior()], [compact(prior())]]) {
      const ctx = lineContext(rec, { kind: 'reaction', ply: 1 }, { others });
      for (const [actor, ok] of [
        [rank + '-rank rook', true], [wrong + '-rank rook', false],
        ['g-file rook on the ' + rank + ' rank', true],
        ['rook at ' + square + ' on the ' + wrong + ' rank', false],
        ['rook on the g-file at ' + square, true],
        ['rook down on ' + square, true], ['rook down on ' + square.replace('g', 'h'), false],
        ['rook on ' + square + ', for example,', true],
        ['rook at ' + square + ', aiming at ' + target + ',', true],
        ['rook at ' + square + ' rather than my king', true],
        ['king rather than my rook at ' + square, false],
      ]) for (const shared of ['', 'cannot take your ' + otherPawn + ' pawn but it ']) {
        const lead = 'My ' + actor + ' ' + shared + 'can take your ' + target + ' pawn for free';
        for (const suffix of ['.', ", and that's " + claim]) {
          const text = lead + suffix, v = scrubText(text, ctx);
          assert.equal(v.text === text, ok, text);
          const material = v.checks.find(c => c.kind === 'free material');
          assert.equal(material?.ok, ok, text);
          assert.equal(text.slice(...material.span), 'pawn for free');
          if (suffix !== '.') assert.equal(v.checks.find(c => c.kind === 'count')?.ok, ok, text);
        }
      }
    }
  });
}
