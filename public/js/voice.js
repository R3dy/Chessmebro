// Browser text-to-speech for the rival: a sentence queue that can be interrupted,
// muted and replayed, drops commentary that went stale, and reports when audio starts.
const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;

const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const SAN_RE = /\b(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])[+#]?|[a-h][1-8][+#])/g;

function sanToWords(san) {
  if (san.startsWith('O-O-O')) return `castles long${san.endsWith('#') ? ', mate' : san.endsWith('+') ? ', check' : ''}`;
  if (san.startsWith('O-O')) return `castles${san.endsWith('#') ? ', mate' : san.endsWith('+') ? ', check' : ''}`;
  let s = san;
  let suffix = '';
  if (s.endsWith('#')) { suffix = ', mate'; s = s.slice(0, -1); } else if (s.endsWith('+')) { suffix = ', check'; s = s.slice(0, -1); }
  let promo = '';
  const pm = s.match(/=([QRBN])$/);
  if (pm) { promo = `, promoting to a ${PIECE[pm[1]]}`; s = s.slice(0, -2); }
  let piece = '';
  if (PIECE[s[0]]) { piece = PIECE[s[0]] + ' '; s = s.slice(1); }
  const dest = s.slice(-2);
  let pre = s.slice(0, -2);
  const takes = pre.includes('x');
  pre = pre.replace('x', '');
  const from = pre ? `${pre.split('').join(' ')} ` : '';
  return `${piece}${from}${takes ? 'takes ' : ''}${dest}${promo}${suffix}`.replace(/\s+/g, ' ').trim();
}

export function toSpeech(text) {
  return String(text)
    .replace(/\b\d+\.(\.\.)?\s?(?=(O-O|[KQRBN]|[a-h]))/g, '')
    .replace(SAN_RE, (m) => sanToWords(m))
    .replace(/(^|[\s(])\+(\d+(?:\.\d+)?)/g, '$1plus $2')
    .replace(/(^|[\s(])[-−](\d+(?:\.\d+)?)/g, '$1minus $2')
    .replace(/[*_#`]/g, '');
}

export class Voice {
  constructor({ onSpeaking = () => {}, onFirstAudio = () => {}, onUnavailable = () => {} } = {}) {
    this.onSpeaking = onSpeaking;
    this.onFirstAudio = onFirstAudio;
    this.onUnavailable = onUnavailable;
    this.queue = [];
    this.current = null;
    this.gen = 0;
    this.muted = localStorage.getItem('outplayed.muted') === '1';
    this.rate = Number(localStorage.getItem('outplayed.rate') || 1.05);
    this.voice = null;
    this.voices = [];
    this.staleBefore = -1;
    this.started = new Set();
    this.available = !!synth;
  }

  init(select) {
    if (!synth) { this.available = false; this.onUnavailable('This browser has no speech synthesis. Voss will be text-only.'); return; }
    const load = () => {
      const all = synth.getVoices();
      this.voices = all.filter((v) => /^en/i.test(v.lang));
      if (!this.voices.length) this.voices = all;
      select.innerHTML = '';
      for (const v of this.voices) {
        const o = document.createElement('option');
        o.value = v.name; o.textContent = `${v.name} (${v.lang})`;
        select.appendChild(o);
      }
      const saved = localStorage.getItem('outplayed.voice');
      const pref = this.voices.find((v) => v.name === saved)
        || this.voices.find((v) => /Daniel|Google UK English Male|Arthur|Aaron|Guy|Ryan|Christopher|Alex/i.test(v.name))
        || this.voices.find((v) => /male/i.test(v.name) && !/female/i.test(v.name))
        || this.voices[0];
      this.voice = pref || null;
      if (pref) select.value = pref.name;
      this.available = this.voices.length > 0;
    };
    load();
    synth.addEventListener?.('voiceschanged', load);
    select.addEventListener('change', () => {
      this.voice = this.voices.find((v) => v.name === select.value) || null;
      localStorage.setItem('outplayed.voice', select.value);
      this.say('Fine. This is how I sound now.', { force: true });
    });
    setTimeout(() => { if (!synth.getVoices().length) { this.available = false; this.onUnavailable('No speech voices are installed in this browser, so Voss is text-only here (transcript still updates live).'); } }, 1500);
  }

  setRate(r) { this.rate = Number(r) || 1.05; localStorage.setItem('outplayed.rate', String(this.rate)); }

  setMuted(m) {
    this.muted = m;
    localStorage.setItem('outplayed.muted', m ? '1' : '0');
    if (m) this.stop();
  }

  // A sentence of a live line. ply lets us drop lines that the game has moved past.
  enqueue({ id, ply = 0, kind, text }) {
    if (!synth || this.muted || !this.available || !text) return;
    if (ply < this.staleBefore && !['answer', 'review', 'gameover', 'resign'].includes(kind)) return;
    this.queue.push({ id, ply, kind, text });
    this.pump();
  }

  say(text, { force = false } = {}) {
    if (!synth || (!force && this.muted)) return;
    this.queue.push({ id: `say_${Date.now()}`, ply: Infinity, kind: 'replay', text });
    this.pump();
  }

  replay(text) { this.stop(); this.say(text, { force: true }); }

  // The player moved: anything about earlier positions is stale. Cut it.
  dropStale(ply) {
    this.staleBefore = ply;
    this.queue = this.queue.filter((q) => q.ply >= ply);
    if (this.current && this.current.ply < ply && this.current.kind !== 'answer') this.interruptCurrent();
  }

  interruptCurrent() {
    this.gen++;
    this.current = null;
    synth.cancel();
    this.onSpeaking(false);
    setTimeout(() => this.pump(), 0);
  }

  stop() {
    this.queue = [];
    if (!synth) return;
    this.gen++;
    this.current = null;
    synth.cancel();
    this.onSpeaking(false);
  }

  pump() {
    if (!synth || this.current || !this.queue.length) return;
    const item = this.queue.shift();
    const gen = this.gen;
    const u = new SpeechSynthesisUtterance(toSpeech(item.text));
    if (this.voice) u.voice = this.voice;
    u.rate = this.rate;
    u.pitch = 0.95;
    this.current = item;
    item.utterance = u; // keep a reference (Chrome can GC utterances mid-speech)
    u.onstart = () => {
      if (gen !== this.gen) return;
      this.onSpeaking(true);
      if (!this.started.has(item.id)) { this.started.add(item.id); this.onFirstAudio(item, performance.now()); }
    };
    const done = () => {
      if (gen !== this.gen) return;
      this.current = null;
      if (!this.queue.length) this.onSpeaking(false);
      this.pump();
    };
    u.onend = done;
    u.onerror = done;
    synth.speak(u);
  }
}
