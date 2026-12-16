// Provider-agnostic LLM access. role 'deep' = decisions/reviews, 'fast' = live reactions & answers.
import { getSettings, resolvedEndpoint, resolvedKey, isConfigured } from '../settings.js';
import * as anthropic from './anthropic.js';
import * as openai from './openai.js';
import * as claudeCli from './claudeCli.js';

// OpenRouter speaks the OpenAI-compatible /chat/completions API
const impl = { anthropic, openai, openrouter: openai, 'claude-cli': claudeCli };

function cfgFor(role) {
  const s = getSettings();
  const model = role === 'fast' ? (s.fastModel || s.model) : s.model;
  const effort = role === 'fast' ? s.fastEffort : s.effort;
  return { provider: s.provider, endpoint: s.provider === 'anthropic' && !s.endpoint ? '' : resolvedEndpoint(s), apiKey: resolvedKey(s).key,
    model, effort, refusalFallback: s.refusalFallback,
    // OpenRouter's optional app attribution header
    headers: s.provider === 'openrouter' ? { 'X-Title': 'OUTPLAYED' } : undefined };
}

export class LlmNotConfigured extends Error {}

function extractJson(text) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('Model did not return JSON');
}

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../store.js';
let debugN = 0;
function dumpPrompt(role, req) {
  if (!process.env.OUTPLAYED_DEBUG_PROMPTS) return;
  try {
    const dir = path.join(DATA_DIR, 'debug');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${String(++debugN).padStart(4, '0')}-${role}.json`), JSON.stringify(req, null, 1));
  } catch (e) { console.warn('[debug] could not write prompt dump:', e.message); } // e.g. a read-only serverless disk
}

// Optional per-call log for latency/cost measurement (OUTPLAYED_LLM_LOG=path): one JSON line per call, by kind.
function logCall(role, req, r, err, t0) {
  const file = process.env.OUTPLAYED_LLM_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify({ at: new Date(t0).toISOString(), kind: req.kind || role, role, promptChars: (req.prompt || '').length,
      systemChars: (req.system || '').length, wallMs: Date.now() - t0, error: err?.message, ...(r?.meta || {}) }) + '\n');
  } catch (e) { console.warn('[llm log]', e.message); }
}

async function call(role, req, opts) {
  dumpPrompt(role, req);
  if (!isConfigured()) throw new LlmNotConfigured('No inference provider configured — open Settings.');
  const cfg = cfgFor(role);
  const p = impl[cfg.provider];
  if (!p) throw new Error(`Unknown provider ${cfg.provider}`);
  const t0 = Date.now();
  try {
    const r = await p.complete(cfg, { ...req, effort: req.effort || cfg.effort }, opts);
    logCall(role, req, r, null, t0);
    return r;
  } catch (e) { logCall(role, req, null, e, t0); throw e; }
}

// onPartial(accumulatedJsonText) lets callers act on fields as soon as they stream in.
export async function llmJson(role, { system, prompt, schema, maxTokens, effort, kind }, { signal, onPartial } = {}) {
  let acc = '';
  const onText = onPartial ? (d) => { acc += d; try { onPartial(acc); } catch (e) { console.error('[onPartial]', e); } } : undefined;
  const r = await call(role, { system, prompt, schema, maxTokens, effort, kind }, { signal, onText });
  return { data: extractJson(r.text), meta: r.meta };
}

export async function llmStream(role, { system, prompt, maxTokens, effort, kind }, { signal, onText } = {}) {
  return call(role, { system, prompt, maxTokens, effort, kind }, { signal, onText });
}

export async function testConnection() {
  const t0 = Date.now();
  const r = await call('deep', {
    system: 'You are a connectivity check for a chess app. Reply with one short sentence.',
    prompt: 'In one sentence, name the strongest first move for White in chess according to opening theory and why.',
    maxTokens: 300, effort: 'low',
  }, {});
  return { ok: true, reply: r.text.trim().slice(0, 300), meta: r.meta, wallMs: Date.now() - t0 };
}
