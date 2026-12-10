// Fetch helpers. Game actions stream newline-delimited JSON events.
// Every request carries the optional access code and the sealed personal settings token, if this browser has them.
// On a stateless server, game requests also carry the browser's copy of the game (see store.js), and the server
// streams the updated record back as a `sync` event.
const LS_ACCESS = 'outplayed.access';
export const LS_SETTINGS = 'outplayed.settingsToken';

let hooks = { context: null, onSync: null };
export function setStatelessHooks(h) { hooks = { ...hooks, ...h }; }

function headers(json) {
  const h = json ? { 'Content-Type': 'application/json' } : {};
  const a = localStorage.getItem(LS_ACCESS);
  if (a) h['x-outplayed-access'] = a;
  const t = localStorage.getItem(LS_SETTINGS);
  if (t) h['x-outplayed-settings'] = t;
  return h;
}

function withContext(url, body) {
  const ctx = hooks.context?.(url);
  return ctx ? { ...(body || {}), ctx } : (body || {});
}

async function request(url, { method = 'GET', body, signal } = {}, retried = false) {
  const res = await fetch(url, {
    method, signal, headers: headers(method !== 'GET'),
    body: method === 'GET' ? undefined : JSON.stringify(withContext(url, body)),
  });
  if (res.status === 401 && !retried) {
    const data = await res.clone().json().catch(() => ({}));
    if (data.needAccess) {
      const code = window.prompt('This OUTPLAYED server needs an access code:');
      if (code) {
        localStorage.setItem(LS_ACCESS, code.trim());
        return request(url, { method, body, signal }, true);
      }
    }
  }
  return res;
}

export async function streamEvents(url, body, onEvent, { signal } = {}) {
  const res = await request(url, { method: 'POST', body, signal });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const flush = (line) => {
    line = line.trim();
    if (!line) return;
    let ev;
    try { ev = JSON.parse(line); } catch (e) { console.warn('bad event line', line); return; }
    if (ev.type === 'ping') return;
    if (ev.type === 'sync') { try { hooks.onSync?.(ev.game); } catch (e) { console.error('could not store game', e); } return; }
    try { onEvent(ev); } catch (e) { console.error('event handler failed', ev, e); }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { flush(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  flush(buf);
}

export async function getJson(url) {
  const r = await request(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

export async function postJson(url, body) {
  const r = await request(url, { method: 'POST', body });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
