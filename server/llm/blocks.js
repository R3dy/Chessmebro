// The user message as content blocks: `cachePrefix` (the game log, one block per ply) and then the rest of the prompt,
// with a cache breakpoint after the last prefix block. Each turn's prefix extends the previous turn's, so the provider
// finds the previous breakpoint among the earlier block boundaries and reads it from the cache. Returns null when
// there is no usable prefix (the caller then sends the prompt as one string).
export function userBlocks(prompt, cachePrefix) {
  if (!cachePrefix?.length) return null;
  const head = cachePrefix.join('');
  if (!prompt.startsWith(head) || head.length === prompt.length) return null;
  const blocks = cachePrefix.filter((t) => t).map((text) => ({ type: 'text', text }));
  blocks[blocks.length - 1].cache_control = { type: 'ephemeral' };
  blocks.push({ type: 'text', text: prompt.slice(head.length) });
  return blocks;
}
