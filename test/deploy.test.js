// Stateless (serverless) mode: request-scoped storage, sealed per-browser settings, key/endpoint binding,
// and the browser-side game store that holds games for a stateless server.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OUTPLAYED_STATELESS = '1';
process.env.OUTPLAYED_SECRET = 'unit-test-secret';
process.env.ANTHROPIC_API_KEY = 'env-anthropic-key';
delete process.env.OUTPLAYED_ENDPOINT;
delete process.env.ANTHROPIC_BASE_URL;
delete process.env.OUTPLAYED_PROVIDER;

const { runWithContext } = await import('../server/runtime.js');
const S = await import('../server/settings.js');
const store = await import('../server/store.js');

const ctx = (settings = null) => ({ games: new Map(), saved: new Set(), settings });

test('sealed settings round-trip, hide the key, and reject tampering', () => {
  const token = S.sealSettings({ provider: 'openai', apiKey: 'sk-secret-1234', model: 'm', junk: 'dropped' });
  assert.ok(!token.includes('sk-secret'));
  assert.deepEqual(S.unsealSettings(token), { provider: 'openai', apiKey: 'sk-secret-1234', model: 'm' });
  const flipped = token.slice(0, -3) + (token.endsWith('A') ? 'BBB' : 'AAA');
  assert.equal(S.unsealSettings(flipped), null);
  assert.equal(S.unsealSettings('garbage'), null);
});

test('the server key is only sent to the endpoint it was configured for', () => {
  runWithContext(ctx(), () => assert.equal(S.resolvedKey().key, 'env-anthropic-key'));
  runWithContext(ctx({ endpoint: 'https://api.anthropic.com/' }), () => assert.equal(S.resolvedKey().key, 'env-anthropic-key'));
  runWithContext(ctx({ endpoint: 'https://attacker.example/v1' }), () => {
    assert.equal(S.resolvedKey().key, '');
    assert.equal(S.publicSettings().envKeyUnused, true);
  });
  runWithContext(ctx({ endpoint: 'https://gateway.example', apiKey: 'own-key' }), () => assert.equal(S.resolvedKey().key, 'own-key'));
});

test('saving settings returns a token; moving to another endpoint forgets the saved key', () => {
  const c = ctx();
  runWithContext(c, () => {
    const a = S.saveSettings({ provider: 'openai', endpoint: 'https://one.example/v1', apiKey: 'k-one' });
    assert.ok(a.token && a.hasKey && a.keySource === 'browser');
    const b = S.saveSettings({ endpoint: 'https://two.example/v1' });
    assert.equal(b.hasKey, false);
    assert.equal(b.keyCleared, true);
    assert.equal(S.unsealSettings(b.token).apiKey, '');
  });
});

test('stateless store keeps games in the request context and bumps rev on every save', () => {
  const c = ctx();
  runWithContext(c, () => {
    const rec = { id: 'g_1', createdAt: '2026-01-02', humanMoves: [] };
    store.saveGame(rec);
    store.saveGame(rec);
    assert.equal(rec.rev, 2);
    assert.ok(c.saved.has('g_1'));
    c.games.set('g_0', { id: 'g_0', createdAt: '2026-01-01', humanMoves: [] });
    assert.deepEqual(store.listGames().map((g) => g.id), ['g_0', 'g_1']);
    assert.equal(store.loadGame('g_1'), rec);
    assert.equal(store.loadReport(), null);
  });
  assert.throws(() => store.saveGame({ id: 'g_2', createdAt: 'x', humanMoves: [] }), /request context/);
});

// ---- browser store (public/js/store.js) with an in-memory localStorage ----
const mem = new Map();
globalThis.window = { localStorage: {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
} };
const B = await import('../public/js/store.js');

const game = (id, createdAt, extra = {}) => ({ id, createdAt, status: 'active', startFen: 'x', moves: [], decisions: [], humanMoves: [{ ply: 1, san: 'e4', tags: [{ tag: 'x' }], fenBefore: 'f', at: createdAt }], transcript: [], rev: 1, ...extra });

test('browser store: newer rev wins, but transcript lines from either copy survive', () => {
  B.put(game('g_a', '2026-01-01', { rev: 3, moves: [1, 2], transcript: [{ id: 't1', at: '1' }, { id: 't2', at: '2' }] }));
  // an answer to a question that was asked while the move was being processed (older base, lower rev)
  const merged = B.put(game('g_a', '2026-01-01', { rev: 2, moves: [1], transcript: [{ id: 't1', at: '1' }, { id: 't3', at: '3' }] }));
  assert.equal(merged.rev, 3);
  assert.equal(merged.moves.length, 2);
  assert.deepEqual(merged.transcript.map((t) => t.id), ['t1', 't2', 't3']);
});

test('browser store: older games are compacted to what the profile needs', () => {
  for (let i = 0; i < 7; i++) B.put(game(`g_${i}`, `2026-02-0${i + 1}`, { status: 'over', decisions: [{ ply: 2, at: 'a', lesson: { teach: true }, candidates: [1, 2, 3] }] }));
  const hist = B.history();
  assert.equal(hist.length, 8);
  const oldest = B.get('g_a');
  assert.equal(oldest.compact, true);
  assert.equal(oldest.humanMoves[0].san, 'e4');
  assert.equal(B.get('g_6').compact, undefined); // newest stays whole
  assert.ok(hist.every((g) => g.humanMoves.length === 1 && !('candidates' in (g.decisions[0] || {}))));
});

test('claude-cli: the recorded model is the one that answered, not the CLI helper listed first (issue #18)', async () => {
  const { answeringModel } = await import('../server/llm/claudeCli.js');
  // modelUsage from a real CLI result, in its original key order
  const usage = { 'claude-haiku-5-5': { inputTokens: 1303, outputTokens: 18 }, 'claude-opus-5-5': { inputTokens: 2, outputTokens: 80 } };
  assert.equal(answeringModel(usage, 'claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(answeringModel(usage, 'opus'), 'claude-opus-5-5'); // CLI alias
  assert.equal(answeringModel(usage, 'claude-sonnet-5-5'), 'claude-opus-5-5'); // not reported: most output wins
  assert.equal(answeringModel(undefined, 'claude-opus-5-5'), 'claude-opus-5-5');
});
