import { getJson, postJson } from './api.js';

const $ = (id) => document.getElementById(id);
let current = null;

function paint(s) {
  current = s;
  const sel = $('provider');
  if (!sel.options.length) {
    for (const [k, p] of Object.entries(s.providers)) {
      const o = document.createElement('option');
      o.value = k; o.textContent = p.label;
      sel.appendChild(o);
    }
  }
  sel.value = s.provider;
  $('endpoint').value = s.endpoint || '';
  $('model').value = s.model || '';
  $('fastModel').value = s.fastModel || '';
  $('effort').value = s.effort || 'low';
  $('fastEffort').value = s.fastEffort || 'low';
  $('engineMs').value = s.engineMs;
  $('refusalFallback').checked = !!s.refusalFallback;
  $('apiKey').value = '';
  paintProvider();
}

function paintProvider() {
  const s = current;
  const prov = $('provider').value;
  const p = s.providers[prov];
  const cli = prov === 'claude-cli';
  $('endpoint-field').hidden = cli;
  $('key-field').hidden = cli;
  $('endpoint').placeholder = p.defaultEndpoint || '';
  $('provider-hint').textContent = cli
    ? 'Development option: runs the locally installed `claude` command with its own login. No key needed here.'
    : prov === 'anthropic' ? 'Native Messages API with structured outputs and streaming.' : 'Any OpenAI-compatible /chat/completions endpoint.';
  const list = $('model-list');
  list.innerHTML = (s.modelSuggestions[prov] || []).map((m) => `<option value="${m}">`).join('');
  if (prov === s.provider) {
    $('key-status').textContent = s.hasKey
      ? `A key is configured (${s.keySource === 'settings' ? 'saved here' : `from ${s.keySource.replace('env:', 'environment variable ')}`}, ending ${s.keyHint}). Leave the field empty to keep it.`
      : `No key configured${p.envKey ? ` (you can also set ${p.envKey} on the server)` : ''}.`;
  } else $('key-status').textContent = 'Save to switch provider.';
}

async function save(extra = {}) {
  const body = {
    provider: $('provider').value,
    endpoint: $('endpoint').value.trim(),
    model: $('model').value.trim(),
    fastModel: $('fastModel').value.trim(),
    effort: $('effort').value,
    fastEffort: $('fastEffort').value,
    engineMs: Number($('engineMs').value),
    refusalFallback: $('refusalFallback').checked,
    ...extra,
  };
  const k = $('apiKey').value.trim();
  if (k) body.apiKey = k;
  const s = await postJson('/api/settings', body);
  paint(s);
  $('saved').textContent = 'Saved ✓';
  setTimeout(() => { $('saved').textContent = ''; }, 2500);
  return s;
}

function showResult(ok, text) {
  const r = $('result');
  r.className = `result ${ok ? 'ok' : 'bad'}`;
  r.textContent = text;
}

$('provider').addEventListener('change', paintProvider);
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await save(); } catch (err) { showResult(false, err.message); }
});
$('clear-key').addEventListener('click', async () => {
  try { await save({ clearKey: true }); showResult(true, 'Saved key removed.'); } catch (err) { showResult(false, err.message); }
});
$('test').addEventListener('click', async () => {
  showResult(true, 'Saving and testing…');
  try {
    await save();
    const r = await postJson('/api/settings/test', {});
    if (r.ok) showResult(true, `Connected to ${r.meta?.model || 'the model'} in ${(r.wallMs / 1000).toFixed(2)} s (first token ${((r.meta?.ttftMs || 0) / 1000).toFixed(2)} s). It said: "${(r.reply || '').slice(0, 160)}"`);
    else showResult(false, `Failed: ${r.error}`);
  } catch (err) { showResult(false, err.message); }
});

getJson('/api/settings').then(paint).catch((e) => showResult(false, e.message));
