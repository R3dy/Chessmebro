// Real pages, link previews (#51) and the 404 page. Shared by routes.test.js (local server) and
// routes-stateless.test.js (Vercel mode); each sets the environment before this module loads the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OUTPLAYED_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-routes-'));
delete process.env.OUTPLAYED_PUBLIC_URL;
delete process.env.OUTPLAYED_ACCESS_CODE;
const { app } = await import('../server/app.js');
const { STATELESS } = await import('../server/runtime.js');
const { buildOrigin, absolutePreviewUrls } = await import('../server/public-url.js');

let server, base;
before(async () => {
  server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test(`real app routes still answer 200 (${STATELESS ? 'stateless' : 'local'})`, async () => {
  for (const p of ['/', '/index.html', '/settings.html', '/landing/', '/landing/index.html', '/vision/', '/css/app.css', '/js/app.js', '/landing/img/og.png', '/api/meta', '/api/settings']) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
  }
  assert.equal((await (await fetch(`${base}/api/meta`)).json()).stateless, STATELESS);
});

test('unknown paths get a 404 page with a link back to the game', async () => {
  for (const p of ['/definitely-not-a-page', '/foo/bar.png', '/landing/nope', '/game/123']) {
    const res = await fetch(base + p);
    assert.equal(res.status, 404, p);
    assert.match(res.headers.get('content-type'), /text\/html/, p);
    const html = await res.text();
    assert.match(html, /<a class="btn pri" href="\/">Play Voss<\/a>/, p);
  }
  const api = await fetch(`${base}/api/nope`);
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'Not found' });
  assert.equal((await fetch(`${base}/nope`, { method: 'POST' })).status, 404);
});

test('landing link previews use absolute URLs from the request host (#51)', async () => {
  const html = await (await fetch(`${base}/landing/`, { headers: { 'x-forwarded-host': 'chess.example', 'x-forwarded-proto': 'https' } })).text();
  assert.match(html, /<meta property="og:image" content="https:\/\/chess\.example\/landing\/img\/og\.png">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/chess\.example\/landing\/">/);
  assert.match(html, /<meta name="twitter:image" content="https:\/\/chess\.example\/landing\/img\/og\.png">/);
  assert.doesNotMatch(html, /content="\/landing\//);
});

test('OUTPLAYED_PUBLIC_URL wins over the request host for link previews', async () => {
  process.env.OUTPLAYED_PUBLIC_URL = 'https://play.example/';
  try {
    const html = await (await fetch(`${base}/landing/`)).text();
    assert.match(html, /<meta property="og:image" content="https:\/\/play\.example\/landing\/img\/og\.png">/);
  } finally { delete process.env.OUTPLAYED_PUBLIC_URL; }
});

test('the Vercel build picks a public origin for the static landing page', () => {
  assert.equal(buildOrigin({ OUTPLAYED_PUBLIC_URL: 'https://a.example/' }), 'https://a.example');
  assert.equal(buildOrigin({ VERCEL_PROJECT_PRODUCTION_URL: 'chessmebro.vercel.app', VERCEL_URL: 'x-123.vercel.app' }), 'https://chessmebro.vercel.app');
  assert.equal(buildOrigin({ VERCEL_URL: 'x-123.vercel.app' }), 'https://x-123.vercel.app');
  assert.equal(buildOrigin({}), '');
  const src = fs.readFileSync(new URL('../public/landing/index.html', import.meta.url), 'utf8');
  const out = absolutePreviewUrls(src, 'https://chessmebro.vercel.app');
  assert.match(out, /og:image" content="https:\/\/chessmebro\.vercel\.app\/landing\/img\/og\.png"/);
  assert.equal(absolutePreviewUrls(out, 'https://other.example'), out, 'already absolute URLs are left alone');
  assert.equal(absolutePreviewUrls(src, ''), src);
});
