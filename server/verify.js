// Fact-checking of generated speech: every move token must be legal somewhere relevant,
// appear in a verified line, or exist in the game history (with the right move number).
import { Chess } from 'chess.js';
import { extractSanTokens } from './chess/motifs.js';

const norm = (s) => (s || '').replace(/[+#!?]/g, '');

export function buildHistory(rec) {
  return rec.moves.map((m) => ({ label: m.label, san: norm(m.san), num: Number(m.label.match(/^(\d+)/)[1]), color: m.color }));
}

export function verifyText(text, { fens = [], lines = [], history = [] }) {
  const legal = new Set();
  for (const f of fens) {
    try { for (const m of new Chess(f).moves()) legal.add(norm(m)); } catch {}
  }
  const inLines = new Set(lines.flat().map(norm));
  const hist = new Set(history.map((h) => h.san));
  const checked = [], bad = [];
  for (const t of extractSanTokens(text)) {
    const san = norm(t.token);
    if (t.numbered) {
      const m = t.raw.match(/^(\d+)\.(\.\.)?/);
      const num = Number(m[1]), color = m[2] ? 'b' : 'w';
      const inHist = history.some((h) => h.num === num && h.color === color && h.san === san);
      // numbered references may also point into a verified future line (e.g. "after 15.Nd5 Qxd5")
      const inLine = inLines.has(san);
      checked.push({ token: t.raw, ok: inHist || inLine, via: inHist ? 'history' : inLine ? 'line' : null });
      if (!inHist && !inLine) bad.push(t.raw);
      continue;
    }
    if (t.bareSquare) continue; // "the f7 square" is not a move claim
    const ok = legal.has(san) || inLines.has(san) || hist.has(san);
    checked.push({ token: t.token, ok, via: legal.has(san) ? 'legal' : inLines.has(san) ? 'line' : hist.has(san) ? 'history' : null });
    if (!ok) bad.push(t.token);
  }
  return { checked, bad, ok: bad.length === 0 };
}

// Split into sentences without breaking "12...Rd8" or "1.e4".
export function splitSentences(text) {
  const out = [];
  let buf = '';
  const re = /([.!?…]+["')\]]?)(\s+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    const piece = text.slice(last, end);
    // don't split after a move number like "12." or "12..."
    if (/\b\d+\.{1,3}$/.test(piece)) continue;
    buf += piece;
    out.push(buf.trim()); buf = '';
    last = end + m[2].length;
  }
  const rest = text.slice(last).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// Remove sentences that contain unverifiable move claims.
export function scrubText(text, ctx) {
  const kept = [], removed = [], checks = [];
  for (const s of splitSentences(text)) {
    const v = verifyText(s, ctx);
    checks.push(...v.checked);
    if (v.ok) kept.push(s); else removed.push({ sentence: s, bad: v.bad });
  }
  return { text: kept.join(' '), removed, checks };
}
