import { getJson, postJson, LS_SETTINGS } from './api.js';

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
  const note = $('storage-note');
  if (s.storage === 'server') note.innerHTML = 'Your key is stored only on this server (<code>data/settings.json</code>, owner-readable) and is never sent back to the browser.';
  else if (s.storage === 'browser') note.innerHTML = 'This deployment reads its defaults from environment variables. Settings you save here apply to this browser only: the server encrypts them (including any key) and this browser keeps only the encrypted copy.';
  else note.innerHTML = 'This deployment takes its settings from environment variables (<code>ANTHROPIC_API_KEY</code>, <code>OUTPLAYED_MODEL</code>, …). To save settings from this page, set <code>OUTPLAYED_SECRET</code> on the server.';
  const readOnly = !s.storage;
  for (const el of $('form').querySelectorAll('input, select')) el.disabled = readOnly;
  $('form').querySelector('button[type=submit]').hidden = readOnly;
  $('clear-key').hidden = readOnly;
  $('openrouter-signin').disabled = readOnly;
  $('use-defaults').hidden = !s.personal;
  paintProvider();
}

function paintProvider() {
  const s = current;
  const prov = $('provider').value;
  const p = s.providers[prov];
  const cli = prov === 'claude-cli';
  $('openrouter-field').hidden = prov !== 'openrouter';
  $('endpoint-field').hidden = cli;
  $('key-field').hidden = cli;
  $('endpoint').placeholder = p.defaultEndpoint || '';
  $('provider-hint').textContent = cli
    ? 'Development option: runs the locally installed `claude` command with its own login. No key needed here.'
    : prov === 'anthropic' ? 'Native Messages API with structured outputs and streaming.'
    : prov === 'openrouter' ? 'Sign in with your OpenRouter account, or paste an OpenRouter key. Uses its OpenAI-compatible API.'
    : 'Any OpenAI-compatible /chat/completions endpoint.';
  const list = $('model-list');
  list.innerHTML = (s.modelSuggestions[prov] || []).map((m) => `<option value="${m}">`).join('');
  if (prov === s.provider) {
    $('key-status').textContent = s.hasKey
      ? `A key is configured (${s.keyVia === 'openrouter-oauth' ? 'from OpenRouter sign-in, ' : ''}${{ settings: 'saved here', browser: 'saved encrypted in this browser' }[s.keySource] || `from ${s.keySource.replace('env:', 'environment variable ')}`}, ending ${s.keyHint}). Leave the field empty to keep it.`
      : s.envKeyUnused ? `The server's ${p.envKey} is only sent to ${p.defaultEndpoint}; enter a key for this endpoint.`
      : s.endpoint && s.endpoint.replace(/\/+$/, '') !== p.defaultEndpoint ? 'No key configured for this endpoint.'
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
  if (s.token) localStorage.setItem(LS_SETTINGS, s.token);
  paint(s);
  $('saved').textContent = s.keyCleared ? 'Saved ✓ (the key for the previous endpoint was removed)' : 'Saved ✓';
  setTimeout(() => { $('saved').textContent = ''; }, 2500);
  return s;
}

function showResult(ok, text) {
  const r = $('result');
  r.className = `result ${ok ? 'ok' : 'bad'}`;
  r.textContent = text;
}

$('provider').addEventListener('change', () => {
  // OpenRouter names models "vendor/model"; offer its name for a bare Anthropic id
  if ($('provider').value === 'openrouter' && !$('model').value.includes('/')) $('model').value = current.modelSuggestions.openrouter?.[0] || '';
  paintProvider();
});
$('openrouter-signin').addEventListener('click', async () => {
  showResult(true, 'Opening OpenRouter…');
  try {
    const { url } = await postJson('/api/auth/openrouter/start', {});
    location.assign(url);
  } catch (err) { showResult(false, err.message); }
});

// back from OpenRouter's sign-in page
const OR_ERRORS = {
  denied: 'OpenRouter sign-in was cancelled.',
  expired: 'The OpenRouter sign-in expired or was already used. Please try again.',
  state: 'The OpenRouter sign-in could not be verified. Please start it again from this page.',
  exchange: 'OpenRouter did not issue a key. Please try again.',
  save: 'Signed in, but the key could not be saved on this server.',
};
const back = new URLSearchParams(location.search);
if (back.has('openrouter')) {
  if (back.get('openrouter') === 'connected') {
    showResult(true, 'Signed in with OpenRouter. Your key is saved. ');
    const go = document.createElement('a');
    go.href = '/?play=w'; go.className = 'btn primary'; go.textContent = 'Play Voss now';
    go.style.cssText = 'margin-top:8px;min-height:44px';
    $('result').append(document.createElement('br'), go);
  }
  else showResult(false, OR_ERRORS[back.get('reason')] || 'OpenRouter sign-in failed.');
  history.replaceState(null, '', location.pathname);
}
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await save(); } catch (err) { showResult(false, err.message); }
});
$('clear-key').addEventListener('click', async () => {
  try { await save({ clearKey: true }); showResult(true, 'Saved key removed.'); } catch (err) { showResult(false, err.message); }
});
$('use-defaults').addEventListener('click', async () => {
  localStorage.removeItem(LS_SETTINGS);
  try { paint(await getJson('/api/settings')); showResult(true, 'Using the deployment\'s settings.'); } catch (err) { showResult(false, err.message); }
});
$('test').addEventListener('click', async () => {
  showResult(true, current?.storage ? 'Saving and testing…' : 'Testing…');
  try {
    if (current?.storage) await save();
    const r = await postJson('/api/settings/test', {});
    if (r.ok) showResult(true, `Connected to ${r.meta?.model || 'the model'} in ${(r.wallMs / 1000).toFixed(2)} s (first token ${((r.meta?.ttftMs || 0) / 1000).toFixed(2)} s). It said: "${(r.reply || '').slice(0, 160)}"`);
    else showResult(false, `Failed: ${r.error}`);
  } catch (err) { showResult(false, err.message); }
});

getJson('/api/settings').then(paint).catch((e) => showResult(false, e.message));
