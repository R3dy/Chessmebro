// "Sign in with OpenRouter" (OAuth PKCE): start URL, state/cookie checks, key exchange, and where the key ends up.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OUTPLAYED_STATELESS = '1';
process.env.OUTPLAYED_SECRET = 'unit-test-secret';
process.env.OPENROUTER_API_KEY = 'env-openrouter-key';
delete process.env.OUTPLAYED_PROVIDER;
delete process.env.OUTPLAYED_ENDPOINT;
delete process.env.OUTPLAYED_PUBLIC_URL;

const { default: express } = await import('express');
const { runWithContext } = await import('../server/runtime.js');
const S = await import('../server/settings.js');
const O = await import('../server/oauth.js');

const KEY = 'sk-or-v1-user-key-abcd';
const calls = [];
const fakeFetch = async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body) });
  return { ok: true, status: 200, json: async () => ({ key: KEY }) };
};

// a small app with the same routes as server/app.js, using the fake OpenRouter
const app = express();
app.get('/api/auth/openrouter/callback', O.makeCallback({ fetchImpl: fakeFetch }));
app.post('/api/auth/openrouter/start', (req, res) => {
  const settings = S.unsealSettings(req.get('x-outplayed-settings'));
  runWithContext({ games: new Map(), saved: new Set(), settings }, () => O.startOpenRouter(req, res));
});
const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

async function start(headers = {}) {
  const r = await fetch(`${base}/api/auth/openrouter/start`, { method: 'POST', headers });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return { url: new URL((await r.json()).url), cookie, setCookie: r.headers.get('set-cookie') };
}
const callback = (qs, cookie) => fetch(`${base}/api/auth/openrouter/callback?${qs}`, { headers: cookie ? { cookie } : {}, redirect: 'manual' });

test('start: S256 challenge, state and callback in the URL; verifier only in an HttpOnly cookie', async () => {
  const { url, setCookie } = await start();
  assert.equal(url.origin + url.pathname, 'https://openrouter.ai/auth');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('code_challenge'), /^[\w-]{43}$/);
  assert.ok(url.searchParams.get('state'));
  assert.equal(url.searchParams.get('callback_url'), `${base}/api/auth/openrouter/callback`);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\/api\/auth\/openrouter/);
});

test('callback rejects a wrong state, a missing cookie and a denial without calling OpenRouter', async () => {
  const { url, cookie } = await start();
  const state = url.searchParams.get('state');
  calls.length = 0;
  let r = await callback(`code=c1&state=wrong`, cookie);
  assert.equal(r.headers.get('location'), '/settings.html?openrouter=error&reason=state');
  r = await callback(`code=c1&state=${state}`, '');
  assert.equal(r.headers.get('location'), '/settings.html?openrouter=error&reason=expired');
  r = await callback(`state=${state}`, cookie);
  assert.equal(r.headers.get('location'), '/settings.html?openrouter=error&reason=denied');
  assert.equal(calls.length, 0);
});

test('callback exchanges code + verifier and saves the key sealed, keeping other personal settings', async () => {
  const mine = S.sealSettings({ provider: 'anthropic', model: 'claude-sonnet-5-5', fastModel: 'claude-haiku-5-5', effort: 'medium' });
  const { url, cookie } = await start({ 'x-outplayed-settings': mine });
  calls.length = 0;
  const r = await callback(`code=the-code&state=${url.searchParams.get('state')}`, cookie);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const html = await r.text();
  assert.ok(!html.includes(KEY), 'the readable key must not reach the browser');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/auth/keys');
  assert.equal(calls[0].body.code, 'the-code');
  assert.equal(calls[0].body.code_challenge_method, 'S256');
  assert.equal(O.challengeFor(calls[0].body.code_verifier), url.searchParams.get('code_challenge'));

  const token = html.match(/"(v1\.[\w-]+)"/)[1];
  const s = S.unsealSettings(token);
  assert.equal(s.provider, 'openrouter');
  assert.equal(s.apiKey, KEY);
  assert.equal(s.keyVia, 'openrouter-oauth');
  assert.equal(s.model, 'anthropic/claude-opus-5.5'); // bare Anthropic id swapped for the OpenRouter name
  assert.equal(s.fastModel, '');
  assert.equal(s.effort, 'medium');
  runWithContext({ games: new Map(), saved: new Set(), settings: s }, () => {
    const p = S.publicSettings();
    assert.equal(p.endpointResolved, 'https://openrouter.ai/api/v1');
    assert.equal(p.keyVia, 'openrouter-oauth');
    assert.ok(!JSON.stringify(p).includes(KEY));
  });

  // the cookie is single-use: replaying the callback fails
  const again = await callback(`code=the-code&state=${url.searchParams.get('state')}`, '');
  assert.equal(again.headers.get('location'), '/settings.html?openrouter=error&reason=expired');
});

test('a failed exchange reports the status but never the code or verifier', async () => {
  await assert.rejects(O.exchangeCode('secret-code', 'secret-verifier', async () => ({ ok: false, status: 403 })),
    (e) => e.reason === 'expired' && /HTTP 403/.test(e.message) && !/secret/.test(e.message));
});

test('OPENROUTER_API_KEY is used for the OpenRouter endpoint only', () => {
  const ctx = (settings) => ({ games: new Map(), saved: new Set(), settings });
  runWithContext(ctx({ provider: 'openrouter' }), () => assert.equal(S.resolvedKey().key, 'env-openrouter-key'));
  runWithContext(ctx({ provider: 'openrouter', endpoint: 'https://elsewhere.example/v1' }), () => assert.equal(S.resolvedKey().key, ''));
  // switching away from an OAuth key forgets it and its origin
  runWithContext(ctx({ provider: 'openrouter', apiKey: KEY, keyVia: 'openrouter-oauth' }), () => {
    const out = S.saveSettings({ provider: 'openai' });
    const s = S.unsealSettings(out.token);
    assert.equal(s.apiKey, '');
    assert.equal(s.keyVia, '');
  });
});
