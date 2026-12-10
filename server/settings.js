// Inference + gameplay settings. Credentials live only on the server (data/settings.json,
// mode 0600) or in environment variables; the browser only ever sees whether a key is set.
import { paths, readJson, writeJson } from './store.js';

export const PROVIDERS = {
  anthropic: { label: 'Anthropic Messages API', defaultEndpoint: 'https://api.anthropic.com', envKey: 'ANTHROPIC_API_KEY' },
  openai: { label: 'OpenAI-compatible (chat/completions)', defaultEndpoint: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY' },
  'claude-cli': { label: 'Local Claude Code CLI (dev; uses your `claude` login)', defaultEndpoint: '', envKey: null },
};

export const MODEL_SUGGESTIONS = {
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
  openai: [],
  'claude-cli': ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
};

const DEFAULTS = {
  provider: process.env.OUTPLAYED_PROVIDER || 'anthropic',
  endpoint: process.env.OUTPLAYED_ENDPOINT || '',
  apiKey: '',
  model: process.env.OUTPLAYED_MODEL || 'claude-opus-5-5',
  fastModel: process.env.OUTPLAYED_FAST_MODEL || '',
  effort: process.env.OUTPLAYED_EFFORT || 'low',
  fastEffort: 'low',
  engineMs: Number(process.env.OUTPLAYED_ENGINE_MS || 1400),
  refusalFallback: true,
};

let cache = null;
export function getSettings() {
  if (!cache) cache = { ...DEFAULTS, ...readJson(paths.settings, {}) };
  return cache;
}

export function resolvedKey(s = getSettings()) {
  if (s.apiKey) return { key: s.apiKey, source: 'settings' };
  const envName = PROVIDERS[s.provider]?.envKey;
  if (envName && process.env[envName]) return { key: process.env[envName], source: `env:${envName}` };
  return { key: '', source: 'none' };
}

export function resolvedEndpoint(s = getSettings()) {
  // With no endpoint set, the Anthropic SDK honours ANTHROPIC_BASE_URL; show what it will really use.
  const envDefault = s.provider === 'anthropic' ? process.env.ANTHROPIC_BASE_URL : '';
  return (s.endpoint || envDefault || PROVIDERS[s.provider]?.defaultEndpoint || '').replace(/\/+$/, '');
}

export function isConfigured(s = getSettings()) {
  if (s.provider === 'claude-cli') return true;
  return !!resolvedKey(s).key && !!s.model;
}

export function publicSettings() {
  const s = getSettings();
  const k = resolvedKey(s);
  return {
    provider: s.provider, endpoint: s.endpoint, endpointResolved: resolvedEndpoint(s), model: s.model, fastModel: s.fastModel,
    effort: s.effort, fastEffort: s.fastEffort, engineMs: s.engineMs, refusalFallback: s.refusalFallback,
    hasKey: !!k.key, keySource: k.source, keyHint: k.key ? `…${k.key.slice(-4)}` : '',
    configured: isConfigured(s), providers: PROVIDERS, modelSuggestions: MODEL_SUGGESTIONS,
  };
}

const EFFORTS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
export function saveSettings(patch) {
  const s = { ...getSettings() };
  if (patch.provider && PROVIDERS[patch.provider]) s.provider = patch.provider;
  if (typeof patch.endpoint === 'string') {
    const e = patch.endpoint.trim();
    if (e && !/^https?:\/\/[^\s]+$/i.test(e)) throw new Error('Endpoint must be an http(s) URL');
    s.endpoint = e;
  }
  if (typeof patch.model === 'string' && patch.model.trim()) s.model = patch.model.trim();
  if (typeof patch.fastModel === 'string') s.fastModel = patch.fastModel.trim();
  if (EFFORTS.includes(patch.effort)) s.effort = patch.effort;
  if (EFFORTS.includes(patch.fastEffort)) s.fastEffort = patch.fastEffort;
  if (patch.engineMs != null) s.engineMs = Math.max(300, Math.min(10000, Number(patch.engineMs) || 1400));
  if (typeof patch.refusalFallback === 'boolean') s.refusalFallback = patch.refusalFallback;
  if (patch.clearKey) s.apiKey = '';
  if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) s.apiKey = patch.apiKey.trim();
  writeJson(paths.settings, s, 0o600);
  cache = s;
  return publicSettings();
}
