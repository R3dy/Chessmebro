// Provider-agnostic LLM access. role 'deep' = decisions/reviews, 'fast' = live reactions & answers.
import { getSettings, resolvedEndpoint, resolvedKey, isConfigured } from '../settings.js';
import * as anthropic from './anthropic.js';
import * as openai from './openai.js';
import * as claudeCli from './claudeCli.js';
import { effortFor, AT_ONCE } from './effort.js';
export { userBlocks } from './blocks.js';

// OpenRouter speaks the OpenAI-compatible /chat/completions API
const impl = { anthropic, openai, openrouter: openai, 'claude-cli': claudeCli };

// With no fast model set, spoken lines (reactions, intro, Q&A, game-over, resign) use the main model. A Sonnet
// default was tried after PR #26 and reverted: its short reactions were blander and it stated more false board
// relations (issue #25). OUTPLAYED_FAST_MODEL or the settings page still pick a different model.
export function fastModelFor(s) { return s.fastModel || s.model; }

function cfgFor(role) {
  const s = getSettings();
  const model = role === 'fast' ? fastModelFor(s) : s.model;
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
  if (a >= 0 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {
      const fixed = closeBeforeTopKeys(t.slice(a));
      if (fixed !== t.slice(a)) try { return JSON.parse(fixed); } catch {}
      throw e;
    }
  }
  throw new Error('Model did not return JSON');
}

// The deliberation record sometimes leaves "predictions" unclosed and writes "commentary" inside it (2 of 60 turns
// in the issue #25 runs); the plan then failed to parse. When one of these top-level-only keys appears nested,
// close the open objects and arrays in front of it. Returns the text unchanged when nothing needed closing.
const TOP_ONLY = /^"(commentary|lesson)"\s*:/;
export function closeBeforeTopKeys(text) {
  const stack = [];
  let out = '', inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      if (stack.length > 1 && TOP_ONLY.test(text.slice(i, i + 20)) && /,\s*$/.test(out)) {
        out = out.replace(/,\s*$/, '');
        while (stack.length > 1) out += stack.pop() === '{' ? '}' : ']';
        out += ',';
      }
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
    out += ch;
  }
  return out;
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
    const effort = effortFor(req.kind, req.effort || cfg.effort);
    const system = effort === 'none' && req.system ? req.system + AT_ONCE : req.system;
    const r = await p.complete(cfg, { ...req, system, effort }, opts);
    logCall(role, req, r, null, t0);
    return r;
  } catch (e) { logCall(role, req, null, e, t0); throw e; }
}

// Start a provider's call before its prompt is ready (only the CLI provider has start-up work to hide).
// Pass the handle to llmJson/llmStream as `prepared`; release an unused one with handle.cancel().
export function llmPrepare(role, { system, schema, effort }) {
  try {
    if (!isConfigured()) return null;
    const cfg = cfgFor(role);
    const p = impl[cfg.provider];
    return p?.prepare ? p.prepare(cfg, { system, schema, effort: effort || cfg.effort }) : null;
  } catch (e) { console.warn('[llm prepare]', e.message); return null; }
}

// Minimal JSON Schema check (object/array/string/boolean/integer, required, enum) for providers that return
// JSON as plain text. A record that does not fit is an error, so the caller's fallback runs.
export function schemaErrors(schema, v, at = '$') {
  if (!schema) return [];
  if (schema.enum && !schema.enum.includes(v)) return [`${at} not one of ${schema.enum.join('|')}`];
  switch (schema.type) {
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return [`${at} is not an object`];
      const errs = (schema.required || []).filter((k) => !(k in v)).map((k) => `${at}.${k} missing`);
      for (const [k, sub] of Object.entries(schema.properties || {})) if (k in v) errs.push(...schemaErrors(sub, v[k], `${at}.${k}`));
      return errs;
    }
    case 'array': return Array.isArray(v) ? v.flatMap((x, i) => schemaErrors(schema.items, x, `${at}[${i}]`)) : [`${at} is not an array`];
    case 'string': return typeof v === 'string' ? [] : [`${at} is not a string`];
    case 'boolean': return typeof v === 'boolean' ? [] : [`${at} is not a boolean`];
    case 'integer': return Number.isInteger(v) ? [] : [`${at} is not an integer`];
    default: return [];
  }
}

// onPartial(accumulatedJsonText) lets callers act on fields as soon as they stream in.
export async function llmJson(role, { system, prompt, cachePrefix, schema, maxTokens, effort, kind }, { signal, onPartial, prepared } = {}) {
  let acc = '';
  const onText = onPartial ? (d) => { acc += d; try { onPartial(acc); } catch (e) { console.error('[onPartial]', e); } } : undefined;
  const r = await call(role, { system, prompt, cachePrefix, schema, maxTokens, effort, kind }, { signal, onText, prepared });
  try {
    const data = extractJson(r.text);
    const errs = schemaErrors(schema, data);
    if (errs.length) throw new Error(`Model JSON does not match the schema: ${errs.slice(0, 3).join('; ')}`);
    return { data, meta: r.meta };
  } catch (e) {
    // The caller may already have used the streamed prefix (the deliberation saves its plan mid-stream).
    if (process.env.OUTPLAYED_LLM_LOG) try { fs.appendFileSync(process.env.OUTPLAYED_LLM_LOG, JSON.stringify({ kind: `${kind || role}-json-error`, error: e.message, raw: r.text }) + '\n'); } catch {}
    throw Object.assign(e, { meta: r.meta });
  }
}

export async function llmStream(role, { system, prompt, cachePrefix, maxTokens, effort, kind }, { signal, onText, prepared } = {}) {
  return call(role, { system, prompt, cachePrefix, maxTokens, effort, kind }, { signal, onText, prepared });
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
