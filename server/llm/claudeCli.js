// Local development provider: runs the logged-in Claude Code CLI headlessly (`claude -p`).
// Useful where Claude Code is authenticated but no API key is available. Tools are disabled
// and the app's own system prompt replaces Claude Code's.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outplayed-cli-'));

function systemFile(system) {
  const h = crypto.createHash('sha1').update(system).digest('hex').slice(0, 16);
  const f = path.join(workDir, `sys-${h}.txt`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, system);
  return f;
}

export async function complete(cfg, req, { onText, signal } = {}) {
  const t0 = Date.now();
  let ttft = null;
  const args = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
    '--system-prompt-file', systemFile(req.system), '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--no-session-persistence', '--disable-slash-commands', '--model', cfg.model];
  if (req.effort && req.effort !== 'auto') args.push('--effort', req.effort);
  if (req.schema) args.push('--json-schema', JSON.stringify(req.schema));
  const bin = process.env.OUTPLAYED_CLAUDE_BIN || 'claude';
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: workDir, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', text = '', result = null, stderr = '';
    const schemaRetries = [];
    const onAbort = () => { p.kill('SIGTERM'); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    p.stderr.on('data', (d) => { stderr += d; });
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let j;
        try { j = JSON.parse(line); } catch { continue; }
        if (j.type === 'stream_event') {
          const d2 = j.event?.delta;
          if (d2 && (d2.type === 'text_delta' || d2.type === 'input_json_delta')) {
            if (ttft == null && (d2.text || d2.partial_json)) ttft = Date.now() - t0;
            if (d2.type === 'text_delta' && !req.schema) { text += d2.text; onText?.(d2.text); }
            else if (req.schema && (d2.partial_json || d2.text)) onText?.(d2.partial_json || d2.text); // streamed JSON (for early parsing)
          }
        } else if (j.type === 'result') result = j;
        else if (j.type === 'user') {
          // a rejected structured output (schema validation) makes the CLI ask the model again
          const tr = (j.message?.content || []).find((c) => c.type === 'tool_result' && c.is_error);
          if (tr) schemaRetries.push(String(typeof tr.content === 'string' ? tr.content : JSON.stringify(tr.content)).slice(0, 300));
        }
      }
    });
    p.on('error', (e) => reject(new Error(`Could not start Claude Code CLI (${bin}): ${e.message}`)));
    p.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (!result || result.is_error) return reject(new Error(`Claude CLI failed (${code}): ${(result?.result || stderr || '').slice(0, 300)}`));
      const out = req.schema ? JSON.stringify(result.structured_output ?? safeParse(result.result)) : (text || result.result || '');
      const u = result.usage || {};
      resolve({
        text: out,
        meta: { provider: 'claude-cli', model: answeringModel(result.modelUsage, cfg.model), ttftMs: ttft, totalMs: Date.now() - t0,
          apiMs: result.duration_api_ms, turns: result.num_turns, schemaRetries: schemaRetries.length ? schemaRetries : undefined, inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens,
          cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens, timeToRequestMs: result.time_to_request_ms, costUsd: result.total_cost_usd },
      });
    });
    p.stdin.end(req.prompt);
  });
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

function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
