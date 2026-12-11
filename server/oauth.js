// "Sign in with OpenRouter": OpenRouter's OAuth PKCE flow (https://openrouter.ai/docs/use-cases/oauth-pkce).
//  1. POST /api/auth/openrouter/start makes a code_verifier, keeps it in a short-lived encrypted HttpOnly cookie,
//     and returns the openrouter.ai/auth URL (with the S256 code_challenge) for the browser to open.
//  2. OpenRouter sends the user back to GET /api/auth/openrouter/callback?code=…&state=…. The server checks the
//     state against the cookie, swaps code + code_verifier for the user's API key at /api/v1/auth/keys, and saves
//     it like a key typed into the settings page: data/settings.json (0600) locally, or the sealed browser token
//     on a stateless deployment. The key is never logged and never sent back to the browser in readable form.
import crypto from 'node:crypto';
import { STATELESS, runWithContext } from './runtime.js';
import { getSettings, saveSettings, seal, unseal, canSeal, OPENROUTER_DEFAULT_MODEL } from './settings.js';

export const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_KEYS_URL = 'https://openrouter.ai/api/v1/auth/keys';
const COOKIE = 'outplayed_openrouter_pkce';
const COOKIE_PATH = '/api/auth/openrouter';
const TTL_MS = 10 * 60 * 1000; // OpenRouter's codes also expire after 10 minutes

// Locally (one long-lived process) a random key is enough to seal the cookie; stateless mode needs OUTPLAYED_SECRET.
const LOCAL_KEY = crypto.randomBytes(32);
const cookieKey = () => (STATELESS ? undefined : LOCAL_KEY); // undefined = the settings seal key

const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const challengeFor = (verifier) => b64url(crypto.createHash('sha256').update(verifier).digest());

function publicOrigin(req) {
  const fixed = (process.env.OUTPLAYED_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (fixed) return fixed;
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  return `${proto === 'https' ? 'https' : 'http'}://${req.get('x-forwarded-host')?.split(',')[0].trim() || req.get('host')}`;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function setCookie(res, value, { secure, maxAge }) {
  res.append('Set-Cookie', [`${COOKIE}=${encodeURIComponent(value)}`, `Path=${COOKIE_PATH}`, `Max-Age=${maxAge}`,
    'HttpOnly', 'SameSite=Lax', secure ? 'Secure' : ''].filter(Boolean).join('; '));
}

// Switching to OpenRouter from a bare Anthropic model id ("claude-opus-5-5") picks the OpenRouter name for it.
function modelPatch(s) {
  const p = {};
  if (!String(s.model || '').includes('/')) p.model = OPENROUTER_DEFAULT_MODEL;
  if (s.fastModel && !s.fastModel.includes('/')) p.fastModel = '';
  return p;
}

export function startOpenRouter(req, res) {
  if (STATELESS && !canSeal()) {
    return res.status(400).json({ error: 'This deployment takes its settings from environment variables. Set OUTPLAYED_SECRET on the server to allow signing in with OpenRouter.' });
  }
  const verifier = b64url(crypto.randomBytes(48)); // 64 chars, within RFC 7636's 43-128
  const state = b64url(crypto.randomBytes(24));
  const origin = publicOrigin(req);
  const payload = { v: verifier, st: state, exp: Date.now() + TTL_MS };
  // stateless: the callback is a plain navigation without the settings header, so carry this browser's current
  // personal settings (model, effort, …) along in the same encrypted cookie
  if (STATELESS) payload.base = getSettings();
  setCookie(res, seal(payload, cookieKey()), { secure: origin.startsWith('https:'), maxAge: TTL_MS / 1000 });
  const url = new URL(OPENROUTER_AUTH_URL);
  url.searchParams.set('callback_url', `${origin}${COOKIE_PATH}/callback`);
  url.searchParams.set('code_challenge', challengeFor(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('key_label', 'OUTPLAYED');
  res.set('Cache-Control', 'no-store').json({ url: url.toString() });
}

export async function exchangeCode(code, verifier, fetchImpl = fetch) {
  const r = await fetchImpl(OPENROUTER_KEYS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  });
  if (!r.ok) throw Object.assign(new Error(`OpenRouter key exchange failed (HTTP ${r.status})`), { reason: r.status === 403 ? 'expired' : 'exchange' });
  const j = await r.json().catch(() => null);
  if (!j || typeof j.key !== 'string' || !j.key.trim()) throw Object.assign(new Error('OpenRouter returned no key'), { reason: 'exchange' });
  return j.key.trim();
}

const sameText = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

function finish(res, { token, error } = {}) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  const dest = error ? `/settings.html?openrouter=error&reason=${encodeURIComponent(error)}` : '/settings.html?openrouter=connected';
  if (!token) return res.redirect(303, dest);
  // stateless: hand the sealed settings token to this browser's localStorage, then go to the settings page.
  // The token is AES-GCM ciphertext (base64url), so it holds no readable key.
  const js = `localStorage.setItem('outplayed.settingsToken', ${JSON.stringify(token)});location.replace(${JSON.stringify(dest)});`;
  res.type('html').send(`<!DOCTYPE html><meta charset="utf-8"><title>Signing in…</title><p>Signing in…</p><script>${js}</script>`);
}

export function makeCallback({ fetchImpl } = {}) {
  return async function openRouterCallback(req, res) {
    const secure = publicOrigin(req).startsWith('https:');
    const saved = unseal(readCookie(req, COOKIE), cookieKey());
    setCookie(res, '', { secure, maxAge: 0 }); // one use only
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!saved || !saved.v || Date.now() > saved.exp) return finish(res, { error: 'expired' });
    if (!state || !sameText(state, saved.st)) return finish(res, { error: 'state' });
    if (!code) return finish(res, { error: 'denied' });
    let key;
    try { key = await exchangeCode(code, saved.v, fetchImpl); } catch (e) {
      console.warn('[openrouter]', e.message); // status only; never the code, verifier or key
      return finish(res, { error: e.reason || 'exchange' });
    }
    const save = () => {
      const s = getSettings();
      return saveSettings({ provider: 'openrouter', endpoint: '', apiKey: key, ...modelPatch(s) }, { via: 'openrouter-oauth' });
    };
    try {
      if (!STATELESS) { save(); return finish(res); }
      const base = saved.base && typeof saved.base === 'object' ? saved.base : null;
      const out = runWithContext({ games: new Map(), saved: new Set(), settings: base }, save);
      return finish(res, { token: out.token });
    } catch (e) {
      console.warn('[openrouter] could not save the key:', e.message);
      return finish(res, { error: 'save' });
    }
  };
}
