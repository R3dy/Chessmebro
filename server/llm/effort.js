// How the Effort setting reaches each provider (issue #61).
//
// Settings hold auto|low|medium|high|xhigh|max per role. On top of that, spoken lines that need no planning
// (reactions, the intro, game over, resigning) run with reasoning off when the role's effort is "low": internally
// 'none'. Each provider turns that into the closest thing its models accept:
// - Anthropic Messages API: output_config.effort "low" (the lowest level), plus thinking off where the model allows it
//   (Opus 5.5, Sonnet 5.5's "disabled", Fable and Mythos cannot turn thinking off; Sonnet 5.5 uses "between_tools").
// - OpenRouter: the `reasoning` parameter. Claude models take effort low..max ("none" is rejected), so off is
//   `{ enabled: false }` where the model can disable thinking and `{ effort: 'low', exclude: true }` elsewhere (the
//   reasoning text is not sent back). Measured on Opus 5.5 (issue #88): `enabled: false`, effort "none" and
//   reasoning.max_tokens 0 are all rejected ("Reasoning is mandatory"); effort "minimal" and reasoning.max_tokens 1 are
//   accepted but think as long as "low" (266-344 tokens). What does stop it is asking: AT_ONCE below, added to the
//   system prompt of every call that runs with reasoning off, took the two prompts that had thought for 274-344 tokens
//   to 0 reasoning tokens and a first token in about 1 s.
// - Other OpenAI-compatible endpoints: `reasoning_effort` (low/medium/high/xhigh, "minimal" for off).
// Endpoints that reject the parameter are retried with the next option down (see reasoningOptions).

// Spoken lines whose content is already decided by the verified facts given in the prompt.
export const NO_REASONING_KINDS = new Set(['reaction', 'intro', 'gameover', 'resign']);

// Added to the system prompt when a spoken line runs with reasoning off, on every provider: models that always think
// (Opus 5.5) otherwise reason for a few hundred tokens first, 4-5 s before the first word.
export const AT_ONCE = '\n\nThis is a live spoken line: reply at once with the final line. Do not think it over first; every fact you need is in the prompt.';

export function effortFor(kind, effort) {
  return effort === 'low' && NO_REASONING_KINDS.has(kind) ? 'none' : effort;
}

// Claude models that always think: their thinking cannot be disabled, only lowered with effort.
const ALWAYS_THINKS = /(?:opus|sonnet)-5[.-]5|fable|mythos/i;
const SONNET_55 = /sonnet-5[.-]5/i;
export const canDisableThinking = (model) => !ALWAYS_THINKS.test(model || '');

// Anthropic Messages API: { effort, thinking } for an app effort ('none' = reasoning off). Either may be undefined.
export function anthropicEffort(model, effort) {
  if (!effort || effort === 'auto') return {};
  if (effort !== 'none') return { effort };
  if (SONNET_55.test(model || '')) return { effort: 'low', thinking: { type: 'between_tools' } };
  return canDisableThinking(model) ? { effort: 'low', thinking: { type: 'disabled' } } : { effort: 'low' };
}

const isClaude = (model) => /^anthropic\/|(^|\/)claude-/i.test(model || '');

// OpenAI-compatible request fields for an app effort, best first; the last entry is always {} (send nothing).
export function reasoningOptions(cfg, effort) {
  if (!effort || effort === 'auto') return [{}];
  if (cfg.provider === 'openrouter') {
    if (isClaude(cfg.model)) {
      if (effort === 'none') return [...(canDisableThinking(cfg.model) ? [{ reasoning: { enabled: false } }] : []), { reasoning: { effort: 'low', exclude: true } }, { reasoning: { effort: 'low' } }, {}];
      return [{ reasoning: { effort } }, {}];
    }
    if (effort === 'none') return [{ reasoning: { effort: 'none' } }, { reasoning: { effort: 'minimal' } }, {}];
    return [{ reasoning: { effort } }, {}];
  }
  if (effort === 'none') return [{ reasoning_effort: 'minimal' }, {}];
  return [{ reasoning_effort: effort === 'max' ? 'xhigh' : effort }, {}];
}
