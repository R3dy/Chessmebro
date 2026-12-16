// Local development provider: runs the logged-in Claude Code CLI headlessly (`claude -p`).
// Useful where Claude Code is authenticated but no API key is available. Tools are disabled
// and the app's own system prompt replaces Claude Code's.
//
// Speed and cost (measured, see playtest/perf.mjs):
// - JSON is asked for in the system prompt and streamed as plain text in ONE model turn. The CLI's own
//   --json-schema mode returns the record through a tool call and then needs a second turn, which re-sends and
//   cache-writes the whole first turn and adds a round trip (and its schema retries could take 20 s).
// - Cache writes use the 5-minute TTL (CLAUDE_CODE_PROMPT_CACHE_TTL), not the CLI's default 1 hour: every
//   prompt here is new per turn, so a 1-hour write (2x input price) is never read back.
// - The prompt goes in as a stream-json user message. With a game log (cachePrefix), the log is content blocks with
//   a cache breakpoint on the last one (5-minute TTL, like the CLI's own breakpoints here), so each call reads the
//   log from the cache and writes only the new plies and the per-move part.
// - prepare() starts the process before the prompt is ready (during the engine search); the CLI's start-up
//   (0.5-3 s) then overlaps the search, and the request goes out the moment the prompt is written.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { userBlocks } from './blocks.js';

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-cli-'));

function systemFile(system) {
  const h = crypto.createHash('sha1').update(system).digest('hex').slice(0, 16);
  const f = path.join(workDir, `sys-${h}.txt`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, system);
  return f;
}

// The schema goes into the (cached) system prompt; the model writes the properties in schema order, which the
// game relies on to act on the move and the plan while the rest is still streaming.
export function jsonSystem(system, schema) {
  return `${system}

OUTPUT FORMAT: reply with exactly one JSON object and nothing else (no prose, no code fences). It must validate against this JSON Schema, with the properties written in the order the schema lists them:
${JSON.stringify(schema)}`;
}

function argsFor(cfg, req) {
  const system = req.schema ? jsonSystem(req.system, req.schema) : req.system;
  const args = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
    '--system-prompt-file', systemFile(system), '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--no-session-persistence', '--disable-slash-commands', '--input-format', 'stream-json', '--model', cfg.model];
  // 'none' (spoken lines at low effort, see effort.js) is the CLI's lowest level
  if (req.effort && req.effort !== 'auto') args.push('--effort', req.effort === 'none' ? 'low' : req.effort);
  return args;
}

function start(args) {
  const bin = process.env.OUTPLAYED_CLAUDE_BIN || 'claude';
  const env = { ...process.env, CLAUDE_CODE_PROMPT_CACHE_TTL: process.env.CLAUDE_CODE_PROMPT_CACHE_TTL || '5m' };
  const p = spawn(bin, args, { cwd: workDir, stdio: ['pipe', 'pipe', 'pipe'], env });
  const st = { p, bin, lines: [], onLine: null, closed: null, error: null, stderr: '' };
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (st.onLine) st.onLine(line); else st.lines.push(line);
    }
  });
  p.stderr.on('data', (d) => { st.stderr += d; });
  st.closed = new Promise((resolve) => {
    p.on('error', (e) => { st.error = e; resolve(-1); });
    p.on('close', (code) => resolve(code));
  });
  return st;
}

// Start a CLI process for a call whose prompt is not ready yet. Returns a handle for complete(); an unused handle
// must be released with cancel() (no request is sent until the prompt is written, so nothing is billed).
export function prepare(cfg, req) {
  const args = argsFor(cfg, req);
  const st = start(args);
  return { key: JSON.stringify(args), st, cancel: () => { if (!st.used) st.p.kill('SIGTERM'); } };
}

export async function complete(cfg, req, { onText, signal, prepared } = {}) {
  const args = argsFor(cfg, req);
  let st;
  if (prepared && prepared.key === JSON.stringify(args) && !prepared.st.used && prepared.st.p.exitCode == null && !prepared.st.error) {
    st = prepared.st;
  } else {
    prepared?.cancel();
    st = start(args);
  }
  st.used = true;
  const t0 = Date.now();
  let ttft = null;
  return new Promise((resolve, reject) => {
    let text = '', result = null;
    const onAbort = () => { st.p.kill('SIGTERM'); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const onLine = (line) => {
      let j;
      try { j = JSON.parse(line); } catch { return; }
      if (j.type === 'stream_event') {
        const d2 = j.event?.delta;
        if (d2?.type === 'text_delta' && d2.text) {
          if (ttft == null) ttft = Date.now() - t0;
          text += d2.text;
          onText?.(d2.text);
        }
      } else if (j.type === 'result') result = j;
    };
    for (const l of st.lines.splice(0)) onLine(l);
    st.onLine = onLine;
    st.closed.then((code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (st.error) return reject(new Error(`Could not start Claude Code CLI (${st.bin}): ${st.error.message}`));
      if (!result || result.is_error) return reject(new Error(`Claude CLI failed (${code}): ${(result?.result || st.stderr || '').slice(0, 300)}`));
      const u = result.usage || {};
      resolve({
        text: text || result.result || '',
        meta: { provider: 'claude-cli', model: answeringModel(result.modelUsage, cfg.model), ttftMs: ttft, totalMs: Date.now() - t0,
          apiMs: result.duration_api_ms, turns: result.num_turns, inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens,
          cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens, timeToRequestMs: result.time_to_request_ms, costUsd: result.total_cost_usd, prewarmed: st === prepared?.st },
      });
    });
    st.p.stdin.end(userMessage(req.prompt, req.cachePrefix));
  });
}

// One stream-json user message: the game log as cached blocks when there is one, otherwise the prompt as one block.
export function userMessage(prompt, cachePrefix) {
  const content = userBlocks(prompt, cachePrefix) || [{ type: 'text', text: prompt }];
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}

// modelUsage lists every model the CLI used, including its own small internal calls (often listed first),
// so the first key is not the model that answered. Prefer the configured model when the CLI reports it,
// otherwise the entry that produced the most output.
export function answeringModel(usage, configured) {
  const entries = Object.entries(usage || {});
  if (!entries.length) return configured;
  if (configured && usage[configured]) return configured;
  const hit = configured && entries.find(([k]) => k.includes(configured)); // aliases such as "opus"
  if (hit) return hit[0];
  return entries.reduce((a, b) => ((b[1]?.outputTokens || 0) > (a[1]?.outputTokens || 0) ? b : a))[0];
}
