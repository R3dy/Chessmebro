// vercel.json's route table, simulated the way Vercel applies it: redirects, then files in the output directory
// (a directory serves its index.html), then rewrites in order, then whatever Vercel appends. Because package.json
// depends on express, Vercel applies its Express preset even with "framework": null, and that preset appends
// { src: "/(.*)", dest: "/" }: every path without a file would get index.html with a 200. The last rewrite sends
// those paths to the function instead, where Express answers with the 404 page (routes.shared.js tests that part).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const v = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const out = path.join(root, v.outputDirectory);

// The sources used here are literal paths with an optional (.*) wildcard.
const re = (source) => new RegExp(`^${source.split('(.*)').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`);
const isFile = (p) => {
  const f = path.join(out, decodeURIComponent(p));
  if (!f.startsWith(out)) return false;
  try {
    const s = fs.statSync(f);
    return s.isFile() || (s.isDirectory() && p.endsWith('/') && fs.existsSync(path.join(f, 'index.html')));
  } catch { return false; }
};
const PRESET_FALLBACK = '/'; // what Vercel's Express preset appends after our rewrites

function route(p) {
  for (const r of v.redirects) if (re(r.source).test(p)) return { redirect: r.destination, status: r.permanent ? 308 : 307 };
  if (isFile(p)) return { file: p };
  for (const r of v.rewrites) if (re(r.source).test(p)) return { fn: r.destination };
  return { fallback: PRESET_FALLBACK };
}

test('the regex helper matches Vercel sources the way the config means them', () => {
  assert.ok(re('/api/(.*)').test('/api/game/new'));
  assert.ok(!re('/api/(.*)').test('/apix'));
  assert.ok(re('/(.*)').test('/'));
  assert.ok(re('/launch/(.*)').test('/launch/x'));
});

test('real pages and assets are served as files', () => {
  for (const p of ['/', '/index.html', '/settings.html', '/landing/', '/landing/index.html', '/landing/img/og.png', '/vision/', '/css/app.css', '/js/app.js', '/404.html']) {
    assert.deepEqual(route(p), { file: p }, p);
  }
});

test('redirects still win over everything', () => {
  assert.deepEqual(route('/landing'), { redirect: '/landing/', status: 308 });
  for (const p of ['/launch', '/launch/anything']) assert.deepEqual(route(p), { redirect: '/landing/', status: 307 }, p);
  assert.deepEqual(route('/vision'), { redirect: '/vision/', status: 307 });
});

test('every /api route reaches the function', () => {
  for (const p of ['/api', '/api/meta', '/api/game/new', '/api/auth/openrouter/callback', '/api/nope']) assert.deepEqual(route(p), { fn: '/api' }, p);
});

test('unknown paths reach the function (which answers 404), never the preset fallback to index.html', () => {
  for (const p of ['/nope-xyz', '/definitely-not-a-page', '/foo/bar.png', '/landing/nope', '/game/123', '/vision/nope']) {
    assert.deepEqual(route(p), { fn: '/api' }, p);
  }
  const last = v.rewrites.at(-1);
  assert.deepEqual(last, { source: '/(.*)', destination: '/api' }, 'the catch-all must be the last rewrite');
});
