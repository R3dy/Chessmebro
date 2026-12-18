// The browser's game store (public/js/store.js) under a fake localStorage with a quota.
// #56: at the quota the newest game dropped out of the index, and after a restart the whole history was empty.
// Arbiter 8586496: game numbers were positions in the request, so the player's first game read as "game 97".
import { test } from 'node:test';
import assert from 'node:assert/strict';

class QuotaError extends Error { constructor() { super('QuotaExceededError'); this.name = 'QuotaExceededError'; } }
class FakeStorage {
  constructor(quota = 5_242_880) { this.m = new Map(); this.quota = quota; this.failKey = null; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
  used() { let n = 0; for (const [k, v] of this.m) n += k.length + v.length; return n; }
  setItem(k, v) {
    v = String(v);
    if (this.failKey === k) { this.failKey = null; throw new Error('crash'); }
    const prev = this.m.has(k) ? k.length + this.m.get(k).length : 0;
    if (this.used() - prev + k.length + v.length > this.quota) throw new QuotaError();
    this.m.set(k, v);
  }
}
globalThis.window = { localStorage: new FakeStorage() };
const store = await import('../public/js/store.js');

const iso = (d) => new Date(Date.UTC(2026, 11, 1) + d * 60_000).toISOString();
// A finished game of about `kb` KB: 30 player moves, a few tagged, padded decisions like a real record.
function game(id, minute, { kb = 300, tagged = [6, 13] } = {}) {
  const moves = [], humanMoves = [], decisions = [], transcript = [];
  for (let n = 1; n <= 30; n++) {
    const hp = 2 * n - 1;
    moves.push({ ply: hp, san: 'a3', uci: 'a2a3', label: `${n}.a3`, color: 'w', by: 'human', fenBefore: 'x', fenAfter: 'y' });
    moves.push({ ply: hp + 1, san: 'a6', uci: 'a7a6', label: `${n}...a6`, color: 'b', by: 'ai', fenBefore: 'y', fenAfter: 'x' });
    const tags = tagged.includes(n) ? [{ tag: 'hung_piece', polarity: -1, label: 'Left a piece en prise', detail: `${n}.Bb5 left the bishop on b5 en prise; best reply a6 wins it` }] : [];
    humanMoves.push({ ply: hp, at: iso(minute), label: `${n}.Bb5`, san: 'Bb5', bestSan: 'Nf3', cpLoss: tags.length ? 300 : 10, tags, fenBefore: 'f'.repeat(50), phase: 'opening', classification: tags.length ? 'blunder' : 'good', featuresAfter: 'z'.repeat(400) });
    decisions.push({ ply: hp + 1, at: iso(minute), label: `${n}...a6`, san: 'a6', candidates: [{ san: 'a6', line: 'q'.repeat(Math.max(0, kb * 1000 / 30 - 900)) }], featureSummary: ['w'.repeat(300)], intent: { predictions: {} }, lesson: n === 7 ? { teach: true, category: 'tactics', concept: 'look' } : null });
    transcript.push({ id: `t_${id}_${n}`, at: iso(minute), speaker: 'ai', kind: 'move', ply: hp + 1, text: 'Hm.', verification: { checks: [{ token: 'a6', ok: true }] }, meta: { ms: 1 } });
  }
  return { id, createdAt: iso(minute), startFen: 'start', humanColor: 'w', aiColor: 'b', status: 'over', result: '0-1', moves, humanMoves, decisions, transcript, objectives: [], evals: [], aiThreats: [], gameTags: [], latency: [{ ply: 1, receivedAt: 1 }], rev: 3 };
}
const fresh = (quota) => { globalThis.window.localStorage = new FakeStorage(quota); store.recover(); return globalThis.window.localStorage; };
const indexOf = () => JSON.parse(globalThis.window.localStorage.getItem('outplayed.games'));

test('games are numbered in the order played, and keep their number', () => {
  fresh();
  for (let i = 1; i <= 4; i++) {
    const num = store.nextNum();
    assert.equal(num, i);
    store.put({ ...game(`g_ours${i}`, 1000 + i), num });
  }
  // an empty game (started, no move) takes no number
  store.put({ ...game('g_empty', 1010), humanMoves: [], num: store.nextNum() });
  assert.equal(store.nextNum(), 5);
  assert.deepEqual(store.history().map((g) => [g.id, g.num]).filter(([id]) => id.startsWith('g_ours')), [['g_ours1', 1], ['g_ours2', 2], ['g_ours3', 3], ['g_ours4', 4]]);
});

test('seeded history: the first game is still game 1 when only the last 100 are sent', async () => {
  fresh();
  for (let i = 1; i <= 4; i++) store.put({ ...game(`g_ours${i}`, 2000 + i, { kb: 20 }), num: store.nextNum() });
  // 110 older games put afterwards (Arbiter's seed: dated a day earlier)
  for (let i = 0; i < 110; i++) store.put(game(`g_seed${i}`, i, { kb: 8 }));
  const h = store.history();
  assert.equal(h.length, 100);
  assert.equal(h.find((g) => g.id === 'g_ours1')?.num, 1);
  // the server numbers by the browser's numbers, not by position in the request
  const { gameNumbers } = await import('../server/game-numbers.js');
  const nums = gameNumbers(h);
  assert.equal(nums.get('g_ours1'), 1);
  assert.equal(nums.get('g_ours4'), 4);
  assert.equal(new Set(nums.values()).size, nums.size, 'no two games share a number');
});

// #68 (Arbiter 8409103): importing a record that carried its own `num: 2` gave games 1, 2, 3, 2
test('a record that carries a number another game already has gets the next free one', async () => {
  fresh();
  for (let i = 1; i <= 3; i++) store.put({ ...game(`g_imp${i}`, 4000 + i, { kb: 5 }), num: store.nextNum() });
  store.put({ ...game('g_imp4', 4004, { kb: 5 }), num: 2 });
  assert.deepEqual(indexOf().map((x) => x.num), [1, 2, 3, 4]);
  assert.equal(store.get('g_imp4').num, 4);
  assert.equal(store.get('g_imp2').num, 2);
  assert.equal(store.nextNum(), 5);
  // the same game saved again keeps its number
  store.put({ ...store.get('g_imp2'), rev: 9 });
  assert.equal(store.get('g_imp2').num, 2);
  // and the server never gives two games one number, whatever the records carry
  const { gameNumbers } = await import('../server/game-numbers.js');
  const recs = [1, 2, 3, 4].map((i) => ({ id: `r${i}`, createdAt: iso(i), num: [1, 2, 3, 2][i - 1], humanMoves: [{ ply: 1 }] }));
  assert.deepEqual([...gameNumbers(recs).entries()], [['r1', 1], ['r2', 2], ['r3', 3], ['r4', 4]]);
});

test('games stored before numbering get numbers in the order played', () => {
  const ls = fresh();
  for (let i = 1; i <= 3; i++) ls.setItem(`outplayed.game.g_old${i}`, JSON.stringify(game(`g_old${i}`, 3000 + i, { kb: 5 })));
  ls.setItem('outplayed.games', JSON.stringify([1, 2, 3].map((i) => ({ id: `g_old${i}`, createdAt: iso(3000 + i), status: 'over', compact: false }))));
  store.recover();
  assert.deepEqual(indexOf().map((x) => x.num), [1, 2, 3]);
  assert.equal(store.get('g_old2').num, 2);
  assert.equal(store.nextNum(), 4);
});

test('#56: at the quota the newest game is stored and indexed; the oldest go first', () => {
  // a quota below our budget (a browser with less room), so writes really fail
  const ls = fresh(1_200_000);
  const ids = [];
  for (let i = 0; i < 60; i++) {
    const id = `g_q${String(i).padStart(3, '0')}`;
    ids.push(id);
    store.put({ ...game(id, 4000 + i, { kb: 150 }), num: store.nextNum() });
    const ix = indexOf();
    assert.equal(ix.at(-1).id, id, `game ${i} is indexed`);
    assert.ok(store.get(id), `game ${i} is stored`);
    for (const x of ix) assert.ok(ls.getItem(`outplayed.game.${x.id}`), `index entry ${x.id} has its game`);
  }
  const kept = indexOf().map((x) => x.id);
  // what is kept is the newest run of games, so only the oldest were dropped
  assert.deepEqual(kept, ids.slice(ids.length - kept.length));
  assert.ok(kept.length >= 20, `kept ${kept.length}`);
  // a restart finds every kept game
  store.recover();
  assert.deepEqual(indexOf().map((x) => x.id), kept);
});

test('our keys stay under the budget, so a save never meets the browser quota', () => {
  const ls = fresh(5_242_880);
  for (let i = 0; i < 40; i++) store.put({ ...game(`g_b${i}`, 5000 + i, { kb: 300 }), num: store.nextNum() });
  assert.ok(ls.used() <= store.BUDGET + 50_000, `used ${ls.used()}`);
  assert.equal(indexOf().at(-1).id, 'g_b39');
  assert.ok(store.get('g_b39').decisions[0].candidates.length, 'the newest game is kept whole');
});

test('recovery from a write cut short: orphan games are re-indexed, missing ones dropped, a broken index rebuilt', () => {
  const ls = fresh();
  store.put({ ...game('g_r1', 6001, { kb: 10 }), num: store.nextNum() });
  // the game write happens, then the index write fails (crash between the two)
  ls.failKey = 'outplayed.games';
  assert.throws(() => store.put({ ...game('g_r2', 6002, { kb: 10 }), num: store.nextNum() }));
  assert.ok(ls.getItem('outplayed.game.g_r2'), 'the game itself was written');
  store.recover();
  assert.deepEqual(indexOf().map((x) => x.id), ['g_r1', 'g_r2']);
  assert.equal(indexOf()[1].num, 2);
  // an index entry whose game is gone
  ls.removeItem('outplayed.game.g_r1');
  store.recover();
  assert.deepEqual(indexOf().map((x) => x.id), ['g_r2']);
  // an unreadable index
  ls.setItem('outplayed.games', '[{"id":"g_r2"');
  store.recover();
  assert.deepEqual(indexOf().map((x) => x.id), ['g_r2']);
  assert.equal(store.history().length, 1);
});

test('a request carries a trimmed copy of the game, and the server\'s answer gets the rest back', () => {
  fresh();
  const rec = { ...game('g_t1', 7000, { kb: 300 }), num: 1, verifiedWith: 'v1' };
  store.put(rec);
  const full = JSON.stringify(store.get('g_t1')).length;
  const turn = store.forRequest(store.get('g_t1'), 'turn', 'v1');
  const check = store.forRequest(store.get('g_t1'), 'check', 'v1');
  assert.ok(JSON.stringify(turn).length < full / 4, `turn ${JSON.stringify(turn).length} of ${full}`);
  assert.ok(JSON.stringify(check).length < full / 10, `check ${JSON.stringify(check).length} of ${full}`);
  assert.equal(turn.decisions.at(-1).candidates.length, 1, 'the last decisions are whole');
  assert.equal(turn.decisions[0].candidates, undefined);
  // another verifier re-checks saved lines and needs the whole record
  assert.equal(store.forRequest(store.get('g_t1'), 'turn', 'v2').lite, undefined);
  // the server answers with its updated copy of the trimmed record: one more move, one more line, one more latency
  const back = structuredClone(turn);
  back.rev = rec.rev + 1;
  back.moves.push({ ply: 61, san: 'h3', uci: 'h2h3', label: '31.h3', color: 'w', by: 'human' });
  back.transcript.push({ id: 't_new', at: iso(7001), speaker: 'ai', kind: 'reaction', ply: 61, text: 'New.', verification: { checks: [] } });
  back.latency.push({ ply: 61, receivedAt: 2 });
  store.put(back);
  const got = store.get('g_t1');
  assert.equal(got.lite, undefined);
  assert.equal(got.moves.length, 61);
  assert.equal(got.decisions[0].candidates.length, 1, 'trimmed candidates are back');
  assert.ok(got.humanMoves[0].featuresAfter, 'trimmed analysis is back');
  assert.ok(got.transcript[0].verification && got.transcript[0].meta, 'line receipts are back');
  assert.ok(got.transcript.at(-1).verification, 'the new line keeps the server\'s receipt');
  assert.deepEqual(got.latency.map((l) => l.ply), [1, 61]);
});

test('history sent per request is slim but keeps the evidence and Voss\'s replies', () => {
  fresh();
  store.put({ ...game('g_h1', 8001, { kb: 300 }), num: 1 });
  store.put({ ...game('g_h2', 8002, { kb: 300 }), num: 2 });
  const [h] = store.history('g_h2');
  const tagged = h.humanMoves.find((m) => m.tags?.length);
  const plain = h.humanMoves.find((m) => !m.tags?.length);
  assert.equal(tagged.fenBefore.length, 50);
  assert.deepEqual(tagged.reply, { san: 'a6', uci: 'a7a6', label: '6...a6' });
  assert.equal(plain.fenBefore, undefined);
  assert.ok(plain.label && plain.san && plain.phase && plain.classification);
  assert.ok(JSON.stringify(h).length < 8000, `${JSON.stringify(h).length}`);
});

// #72: an untagged move that cost a hung piece's worth keeps its position, so the server can tag a piece it left en
// prise in a game stored before the fix (game 5's 11.Bh6 in Arbiter's d86be23 run: 559 cp, no tag)
test('history keeps the position of an untagged move that cost a piece', () => {
  fresh();
  const g = game('g_h3', 8003, { kb: 300 });
  g.humanMoves[1] = { ...g.humanMoves[1], tags: [], cpLoss: 559, classification: 'blunder' };
  store.put({ ...g, num: 1 });
  store.put({ ...game('g_h4', 8004, { kb: 300 }), num: 2 });
  const [h] = store.history('g_h4');
  assert.equal(h.humanMoves[1].fenBefore.length, 50);
  assert.equal(h.humanMoves.filter((m) => !m.tags?.length && m.fenBefore).length, 1, 'cheap untagged moves stay slim');
});

test('recheck history carries only cited untagged grades with their boards, tie inputs and duplicate order', () => {
  for (const compact of [false, true]) {
    fresh();
    const old = game('g_rank1', 8101, { tagged: [] });
    const now = game('g_rank2', 8102);
    now.transcript = [{ text: 'Last game 1.Bb5 was not the best move.' }];
    now.review = { summary: 'Last game 2. Bb5 was the first choice.' };
    const [first, second] = old.humanMoves;
    Object.assign(first, { cpLoss: 23, bestSan: 'a3' });
    Object.assign(second, { refined: true, bestCpHuman: -31, playedCpHuman: -35, cpLoss: 4 });
    old.humanMoves.push({ ...first, bestSan: 'Bb5' }, { ...first, bestSan: undefined });
    store.put(compact ? store.compact(old) : old);
    store.put(now);
    const [prior] = JSON.parse(JSON.stringify(store.history(now.id)));
    const duplicates = prior.humanMoves.filter(m => m.ply === 1);
    assert.deepEqual(duplicates.map(m => m.bestSan), ['a3', 'Bb5', undefined]);
    assert.ok(duplicates.every(m => m.fenBefore === first.fenBefore));
    const tied = prior.humanMoves[1];
    assert.equal(tied.refined, true);
    assert.equal(tied.bestCpHuman, -31);
    assert.equal(tied.playedCpHuman, -35);
    assert.equal(tied.bestSan, 'Nf3');
    assert.equal(tied.fenBefore, second.fenBefore);
    assert.equal(prior.humanMoves[2].fenBefore, undefined);
    assert.equal(prior.humanMoves[2].bestSan, undefined);
    assert.equal(store.history()[0].humanMoves[0].bestSan, undefined);
  }
});

test('repeated compaction and browser history preserve missing tie inputs on tagged and quiet moves', () => {
  for (const tags of [[], [{ tag: 'development' }]]) {
    for (const grade of [{}, { refined: true, bestCpHuman: -83, playedCpHuman: -88 }, { refined: false }]) {
      fresh();
      const old = game('g_old', 9000);
      const now = game('g_now', 9001);
      now.review = { summary: 'Last game 1.Bb5 was not the best move.' };
      const first = old.humanMoves[0];
      old.humanMoves = [{ ply: 1, label: '1.Bb5', san: 'Bb5', fenBefore: first.fenBefore, tags,
        cpLoss: 5, bestSan: 'Nf3', ...grade }];
      store.put(store.compact(JSON.parse(JSON.stringify(store.compact(old)))));
      store.put(now);
      const [prior] = JSON.parse(JSON.stringify(store.history(now.id)));
      const [row] = prior.humanMoves;
      assert.equal(row.bestSan, 'Nf3');
      assert.equal(row.cpLoss, 5);
      for (const key of ['refined', 'bestCpHuman', 'playedCpHuman', 'isBest']) {
        assert.equal(Object.hasOwn(row, key), Object.hasOwn(grade, key));
        assert.equal(row[key], grade[key]);
      }
    }
  }
});
