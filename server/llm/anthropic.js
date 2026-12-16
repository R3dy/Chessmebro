// Anthropic Messages API provider (official SDK). Endpoint, key and model are configurable.
import Anthropic from '@anthropic-ai/sdk';
import { userBlocks } from './blocks.js';
import { anthropicEffort } from './effort.js';

const FALLBACK_MODELS = /^claude-(opus-5|opus-5-5|sonnet-5-5|fable-5)/;
let fallbackUnsupported = false;

function makeClient(cfg) {
  return new Anthropic({ apiKey: cfg.apiKey || undefined, baseURL: cfg.endpoint || undefined, maxRetries: 1, timeout: 120_000 });
}

export function buildParams(cfg, { system, prompt, cachePrefix, schema, maxTokens, effort, keepThinking }) {
  const output_config = {};
  const e = anthropicEffort(cfg.model, effort);
  if (e.effort) output_config.effort = e.effort;
  if (schema) output_config.format = { type: 'json_schema', schema };
  const params = {
    model: cfg.model,
    max_tokens: maxTokens || 4000,
    // static persona + task instructions first, so the prefix is cacheable across turns
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    // then the game log, cached up to its last block; the per-move part after it is new every turn
    messages: [{ role: 'user', content: userBlocks(prompt, cachePrefix) || prompt }],
  };
  if (Object.keys(output_config).length) params.output_config = output_config;
  if (e.thinking && !keepThinking) params.thinking = e.thinking;
  return params;
}

function useFallbacks(cfg) {
  const base = cfg.endpoint || process.env.ANTHROPIC_BASE_URL || '';
  const official = !base || /^https:\/\/api\.anthropic\.com/.test(base);
  return cfg.refusalFallback && official && !fallbackUnsupported && FALLBACK_MODELS.test(cfg.model);
}

export async function complete(cfg, req, { onText, signal } = {}) {
  const client = makeClient(cfg);
  const t0 = Date.now();
  let ttft = null;
  const run = async (withFallback) => {
    const params = buildParams(cfg, req);
    let stream;
    if (withFallback) {
      // Server-side refusal fallback: if a safety classifier declines, the API re-runs on a fallback model.
      stream = client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal });
    } else {
      stream = client.messages.stream(params, { signal });
    }
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
        if (ttft == null) ttft = Date.now() - t0;
        onText?.(ev.delta.text);
      }
    }
    return stream.finalMessage();
  };
  let msg;
  try {
    msg = await run(useFallbacks(cfg));
  } catch (err) {
    // An endpoint/proxy that rejects the beta parameters: retry once without them.
    if (err instanceof Anthropic.BadRequestError && useFallbacks(cfg) && /fallback|beta/i.test(err.message)) {
      fallbackUnsupported = true;
      msg = await run(false);
    } else if (err instanceof Anthropic.BadRequestError && /thinking/i.test(err.message) && req.effort === 'none' && !req.keepThinking) {
      // a model that cannot turn thinking off: keep the low effort, drop the thinking setting
      return complete(cfg, { ...req, keepThinking: true }, { onText, signal });
    } else if (err instanceof Anthropic.BadRequestError && /effort/i.test(err.message) && req.effort && req.effort !== 'auto') {
      msg = await complete(cfg, { ...req, effort: 'auto' }, { onText, signal });
      return msg;
    } else throw err;
  }
  if (msg.stop_reason === 'refusal') throw new Error(`Model refused (${msg.stop_details?.category || 'unspecified'})`);
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (msg.stop_reason === 'max_tokens' && req.schema) throw new Error('Response truncated (max_tokens)');
  return {
    text,
    meta: {
      provider: 'anthropic', model: msg.model, ttftMs: ttft, totalMs: Date.now() - t0,
      inputTokens: msg.usage?.input_tokens, outputTokens: msg.usage?.output_tokens,
      cacheRead: msg.usage?.cache_read_input_tokens, cacheWrite: msg.usage?.cache_creation_input_tokens,
      ...(msg.stop_reason === 'max_tokens' ? { truncated: true } : {}),
    },
  };
}
