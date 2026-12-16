// OpenAI-compatible /chat/completions provider (for any gateway or self-hosted endpoint).
import { userBlocks } from './blocks.js';
import { reasoningOptions } from './effort.js';

let jsonSchemaUnsupported = new Set();
// reasoning fields an endpoint rejected for a model ("url|model|json"): later calls start at the next option
const reasoningRejected = new Set();
export function resetReasoningRejected() { reasoningRejected.clear(); }

async function* sseLines(res) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
}

// Anthropic models behind OpenRouter only cache with an explicit breakpoint. Mark the static system prompt (the
// per-turn user message is new every time, so caching it would only add write cost).
export function systemContent(cfg, system) {
  if (cfg.provider === 'openrouter' && /^anthropic\//.test(cfg.model || '')) return [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
  return system;
}

// The same for the user message: the game log is cached up to its last block (see userBlocks).
export function userContent(cfg, prompt, cachePrefix) {
  if (cfg.provider === 'openrouter' && /^anthropic\//.test(cfg.model || '')) return userBlocks(prompt, cachePrefix) || prompt;
  return prompt;
}

export async function complete(cfg, req, { onText, signal } = {}) {
  const t0 = Date.now();
  let ttft = null;
  const url = `${cfg.endpoint.replace(/\/+$/, '')}/chat/completions`;
  const strictOk = !jsonSchemaUnsupported.has(url);
  const user = req.schema && !strictOk
    ? `${req.prompt}\n\nRespond with a single JSON object matching this JSON schema (no prose, no code fences):\n${JSON.stringify(req.schema)}`
    : req.prompt;
  const body = {
    model: cfg.model,
    messages: [{ role: 'system', content: systemContent(cfg, req.system) }, { role: 'user', content: user === req.prompt ? userContent(cfg, user, req.cachePrefix) : user }],
    max_tokens: req.maxTokens || 4000,
    stream: true,
  };
  if (req.schema) body.response_format = strictOk
    ? { type: 'json_schema', json_schema: { name: 'outplayed_output', schema: req.schema, strict: true } }
    : { type: 'json_object' };
  // the Effort setting (issue #61): without it OpenRouter's Claude models reason at their default before answering
  const rkey = (o) => `${url}|${cfg.model}|${JSON.stringify(o)}`;
  const options = reasoningOptions(cfg, req.effort);
  const reasoning = options.find((o) => !reasoningRejected.has(rkey(o))) || {};
  Object.assign(body, reasoning);
  const res = await fetch(url, {
    method: 'POST', signal,
    headers: { ...(cfg.headers || {}), 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 400 && req.schema && strictOk && /response_format|json_schema/i.test(errText)) {
      jsonSchemaUnsupported.add(url);
      return complete(cfg, req, { onText, signal });
    }
    if (res.status === 400 && Object.keys(reasoning).length && /reasoning|thinking|effort/i.test(errText)) {
      reasoningRejected.add(rkey(reasoning));
      return complete(cfg, req, { onText, signal });
    }
    throw new Error(`Endpoint returned ${res.status}: ${errText.slice(0, 300)}`);
  }
  let text = '';
  let usage = null;
  let model = cfg.model, finish = null;
  for await (const data of sseLines(res)) {
    if (data === '[DONE]') break;
    let j;
    try { j = JSON.parse(data); } catch { continue; }
    if (j.usage) usage = j.usage;
    if (j.model) model = j.model;
    if (j.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason;
    const d = j.choices?.[0]?.delta?.content;
    if (d) {
      if (ttft == null) ttft = Date.now() - t0;
      text += d;
      onText?.(d);
    }
  }
  return {
    text,
    meta: { provider: cfg.provider || 'openai', model, ttftMs: ttft, totalMs: Date.now() - t0, inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens,
      cacheRead: usage?.prompt_tokens_details?.cached_tokens, cacheWrite: usage?.prompt_tokens_details?.cache_write_tokens, costUsd: usage?.cost,
      reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens, reasoning: reasoning.reasoning || reasoning.reasoning_effort,
      ...(finish === 'length' ? { truncated: true } : {}) },
  };
}
