// The one landing page (VISION.md v1 line 9): /landing/ sells only what v1 builds, links to the game, says a model
// must be connected first, and /launch/ (the closed PR #15 page) redirects to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/landing/index.html', import.meta.url), 'utf8');
const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');

test('landing page claims nothing v1 does not build', () => {
  for (const re of [/\bduels?\b/i, /\breels?\b/i, /daily read/i, /\bthe climb\b/i, /\belo\b/i, /\brating/i, /\$\d/, /\bprice|pricing|subscri/i,
    /app store|google play|download the app/i, /\baccount(s)? (sync|sign[- ]?up)/i, /\brivals\b/i, /every word/i]) {
    assert.doesNotMatch(text, re, `landing page mentions ${re}`);
  }
});

test('landing page gets a visitor into a game and says a model must be connected first', () => {
  assert.match(html, /class="btn pri" href="\/\?play=w"/);
  assert.match(text, /Sign in with OpenRouter/);
  assert.match(text, /no shared key/);
  assert.match(html, /\/api\/auth\/openrouter\/start/);
});

test('/launch redirects to /landing/ on Vercel and locally', async () => {
  const v = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  for (const src of ['/launch', '/launch/(.*)']) {
    assert.ok(v.redirects.some((r) => r.source === src && r.destination === '/landing/'), `vercel.json redirects ${src}`);
  }
  const { app } = await import('../server/app.js');
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    for (const p of ['/launch', '/launch/', '/launch/index.html']) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { redirect: 'manual' });
      assert.equal(res.status, 302, p);
      assert.equal(res.headers.get('location'), '/landing/', p);
    }
  } finally { server.close(); }
});
