// Inference + gameplay settings.
// Local: saved by the settings page to data/settings.json (mode 0600), or taken from environment variables.
// Stateless (Vercel): environment variables are the deployment's defaults. If OUTPLAYED_SECRET is set, the settings
// page can also save personal overrides, which come back to the browser encrypted (AES-256-GCM with a key derived
// from that secret) and are sent with each request; the browser never holds a readable API key.
// In every mode a key from the environment is only ever sent to the endpoint the environment configured.
import crypto from 'node:crypto';
import { paths, readJson, writeJson } from './store.js';
import { STATELESS, requestContext } from './runtime.js';

const ALL_PROVIDERS = {
  anthropic: { label: 'Anthropic Messages API', defaultEndpoint: 'https://api.anthropic.com', envKey: 'ANTHROPIC_API_KEY' },
  openai: { label: 'OpenAI-compatible (chat/completions)', defaultEndpoint: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY' },
  openrouter: { label: 'OpenRouter (sign in, or paste a key)', defaultEndpoint: 'https://openrouter.ai/api/v1', envKey: 'OPENROUTER_API_KEY' },
  'claude-cli': { label: 'Local Claude Code CLI (dev; uses your `claude` login)', defaultEndpoint: '', envKey: null },
};
// the CLI provider needs a `claude` binary on the server, which Vercel does not have
export const PROVIDERS = process.env.VERCEL ? { anthropic: ALL_PROVIDERS.anthropic, openai: ALL_PROVIDERS.openai, openrouter: ALL_PROVIDERS.openrouter } : ALL_PROVIDERS;

export const MODEL_SUGGESTIONS = {
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
  openai: [],
  openrouter: ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5', 'anthropic/claude-fable-5.2'],
  'claude-cli': ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
};

const envProvider = PROVIDERS[process.env.OUTPLAYED_PROVIDER] ? process.env.OUTPLAYED_PROVIDER : 'anthropic';
// OpenRouter names models "vendor/model"; this is the default when switching to it from a bare Anthropic model id
export const OPENROUTER_DEFAULT_MODEL = 'anthropic/claude-opus-5.5';
const DEFAULTS = {
  provider: envProvider,
  endpoint: (process.env.OUTPLAYED_ENDPOINT || '').trim(),
  apiKey: '',
  keyVia: '', // 'openrouter-oauth' when the key came from "Sign in with OpenRouter"
  model: process.env.OUTPLAYED_MODEL || (envProvider === 'openrouter' ? OPENROUTER_DEFAULT_MODEL : 'claude-opus-5-5'),
  fastModel: process.env.OUTPLAYED_FAST_MODEL || '',
  effort: process.env.OUTPLAYED_EFFORT || 'low',
  fastEffort: process.env.OUTPLAYED_FAST_EFFORT || 'low',
  engineMs: Number(process.env.OUTPLAYED_ENGINE_MS || 1400),
  refusalFallback: process.env.OUTPLAYED_REFUSAL_FALLBACK !== '0',
};
const EDITABLE = ['provider', 'endpoint', 'apiKey', 'keyVia', 'model', 'fastModel', 'effort', 'fastEffort', 'engineMs', 'refusalFallback'];

// ---- sealed per-browser settings (stateless mode) ----
const SECRET = process.env.OUTPLAYED_SECRET || '';
const SEAL_KEY = SECRET ? crypto.createHash('sha256').update(`outplayed-settings:${SECRET}`).digest() : null;

export const canSeal = () => !!SEAL_KEY;
export function seal(obj, key = SEAL_KEY) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
}
export function unseal(token, key = SEAL_KEY) {
  if (!key || typeof token !== 'string' || !token.startsWith('v1.') || token.length > 8000) return null;
  try {
    const raw = Buffer.from(token.slice(3), 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    const obj = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}
export const sealSettings = (obj) => seal(obj);
export function unsealSettings(token) {
  const obj = unseal(token);
  return obj ? Object.fromEntries(EDITABLE.filter((k) => k in obj).map((k) => [k, obj[k]])) : null;
}

let cache = null;
export function getSettings() {
  if (STATELESS) {
    const s = { ...DEFAULTS, ...(requestContext()?.settings || {}) };
    if (!PROVIDERS[s.provider]) s.provider = DEFAULTS.provider;
    return s;
  }
  if (!cache) cache = { ...DEFAULTS, ...readJson(paths.settings, {}) };
  return cache;
}

const trimUrl = (u) => (u || '').trim().replace(/\/+$/, '');
// Endpoints the server's own (environment) key may be sent to: the provider's official one, or one set by environment.
function trustedForEnvKey(s) {
  const e = trimUrl(s.endpoint);
  if (!e) return true;
  const ok = [PROVIDERS[s.provider]?.defaultEndpoint, process.env.OUTPLAYED_ENDPOINT, s.provider === 'anthropic' ? process.env.ANTHROPIC_BASE_URL : ''];
  return ok.some((x) => x && trimUrl(x) === e);
}

export function resolvedKey(s = getSettings()) {
  if (s.apiKey) return { key: s.apiKey, source: STATELESS ? 'browser' : 'settings' };
  const envName = PROVIDERS[s.provider]?.envKey;
  if (envName && process.env[envName] && trustedForEnvKey(s)) return { key: process.env[envName], source: `env:${envName}` };
  return { key: '', source: 'none' };
}

export function resolvedEndpoint(s = getSettings()) {
  // With no endpoint set, the Anthropic SDK honours ANTHROPIC_BASE_URL; show what it will really use.
  const envDefault = s.provider === 'anthropic' ? process.env.ANTHROPIC_BASE_URL : '';
  return trimUrl(s.endpoint || envDefault || PROVIDERS[s.provider]?.defaultEndpoint || '');
}

export function isConfigured(s = getSettings()) {
  if (s.provider === 'claude-cli') return true;
  return !!resolvedKey(s).key && !!s.model;
}

export function publicSettings() {
  const s = getSettings();
  const k = resolvedKey(s);
  const envKeyUnused = !k.key && !!process.env[PROVIDERS[s.provider]?.envKey] && !trustedForEnvKey(s);
  return {
    provider: s.provider, endpoint: s.endpoint, endpointResolved: resolvedEndpoint(s), model: s.model, fastModel: s.fastModel,
    effort: s.effort, fastEffort: s.fastEffort, engineMs: s.engineMs, refusalFallback: s.refusalFallback,
    hasKey: !!k.key, keySource: k.source, keyVia: k.source === 'settings' || k.source === 'browser' ? s.keyVia || '' : '', keyHint: k.key ? `…${k.key.slice(-4)}` : '', envKeyUnused,
    configured: isConfigured(s), providers: PROVIDERS, modelSuggestions: MODEL_SUGGESTIONS,
    // where saved settings go: 'server' (data/settings.json), 'browser' (sealed token), or null (environment only)
    storage: !STATELESS ? 'server' : SEAL_KEY ? 'browser' : null,
    personal: STATELESS && !!requestContext()?.settings,
  };
}

const EFFORTS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
// `via` is set only by the server itself (the OpenRouter sign-in), never from the settings form.
export function saveSettings(patch, { via = '' } = {}) {
  if (STATELESS && !SEAL_KEY) {
    throw new Error('This deployment takes its settings from environment variables. Set OUTPLAYED_SECRET on the server to allow saving personal settings from this page.');
  }
  const s = { ...getSettings() };
  const before = { provider: s.provider, endpoint: trimUrl(s.endpoint), hadKey: !!s.apiKey };
  if (patch.provider && PROVIDERS[patch.provider]) s.provider = patch.provider;
  if (typeof patch.endpoint === 'string') {
    const e = patch.endpoint.trim();
    if (e && !/^https?:\/\/[^\s]+$/i.test(e)) throw new Error('Endpoint must be an http(s) URL');
    s.endpoint = e;
  }
  if (typeof patch.model === 'string' && patch.model.trim()) s.model = patch.model.trim().slice(0, 200);
  if (typeof patch.fastModel === 'string') s.fastModel = patch.fastModel.trim().slice(0, 200);
  if (EFFORTS.includes(patch.effort)) s.effort = patch.effort;
  if (EFFORTS.includes(patch.fastEffort)) s.fastEffort = patch.fastEffort;
  if (patch.engineMs != null) s.engineMs = Math.max(300, Math.min(10000, Number(patch.engineMs) || 1400));
  if (typeof patch.refusalFallback === 'boolean') s.refusalFallback = patch.refusalFallback;
  // a saved key belongs to the endpoint it was entered for: moving to another endpoint or provider forgets it
  const moved = s.provider !== before.provider || trimUrl(s.endpoint) !== before.endpoint;
  if (patch.clearKey || moved) { s.apiKey = ''; s.keyVia = ''; }
  if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) { s.apiKey = patch.apiKey.trim().slice(0, 1000); s.keyVia = via; }

  const keyCleared = moved && before.hadKey && !s.apiKey;
  if (STATELESS) {
    const own = Object.fromEntries(EDITABLE.map((k) => [k, s[k]]));
    const c = requestContext();
    if (c) c.settings = own;
    return { ...publicSettings(), token: sealSettings(own), keyCleared };
  }
  writeJson(paths.settings, s, 0o600);
  cache = s;
  return { ...publicSettings(), keyCleared };
}
