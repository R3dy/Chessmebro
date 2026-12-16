// Scouting report: LLM interpretation over computed evidence; every claim must cite real evidence ids.
import { buildProfile, reportInput, topPieces } from './profile.js';
import { llmJson } from './llm/index.js';
import { SYSTEM, REPORT_SCHEMA } from './persona.js';
import { loadReport, saveReport } from './store.js';

export function cachedReport() { return loadReport(); }

export async function generateReport() {
  const profile = buildProfile();
  if (!profile.gamesCount) return { empty: true, message: 'Play at least one game first.' };
  const prompt = [
    reportInput(profile),
    '',
    profile.gamesCount < 2 ? 'NOTE: only one game recorded. Treat everything as preliminary; do not call anything a tendency unless the records label it recurring.' : '',
    'Cite evidence ids exactly as written above (e.g. G2-31-hung_piece). Lesson follow-ups can be cited by lesson id (e.g. L1-14).',
  ].join('\n');
  const out = await llmJson('deep', { system: SYSTEM.report, prompt, schema: REPORT_SCHEMA, maxTokens: 6000 });
  const ev = new Map(profile.evidence.map((e) => [e.id, e]));
  const lessonIds = new Set(profile.lessons.map((l) => l.id));
  const dropped = [];
  const resolve = (ids) => (ids || []).map((id) => {
    if (ev.has(id)) { const e = ev.get(id); return { id, game: e.game, label: e.label, detail: e.detail, fen: e.fen, san: e.san, best: e.best, tag: e.tagLabel, polarity: e.polarity }; }
    if (lessonIds.has(id)) { const l = profile.lessons.find((x) => x.id === id); return { id, game: l.game, label: `lesson (ply ${l.ply})`, detail: `${l.concept}: ${l.takeaway}`, lesson: true }; }
    dropped.push(id); return null;
  }).filter(Boolean);
  const v = out.data;
  const keepSupported = (arr, key = 'evidence') => (arr || []).map((x) => ({ ...x, [key]: resolve(x[key]) })).filter((x) => {
    if (x[key].length) return true;
    dropped.push(`claim without valid evidence: "${(x.text || '').slice(0, 80)}"`);
    return false;
  });
  const report = {
    generatedAt: new Date().toISOString(), gamesCount: profile.gamesCount, humanMoves: profile.humanMoves,
    summary: v.summary, confidenceNote: v.confidence_note,
    strengths: keepSupported(v.strengths), weaknesses: keepSupported(v.weaknesses), focus: v.focus || [],
    conceptApplication: (v.concept_application || []).map((x) => ({ ...x, evidence: resolve(x.evidence) })),
    stats: { phaseStats: profile.phaseStats, threats: profile.threats, tags: profile.tags.map(({ examples, ...t }) => t), followUps: profile.followUps },
    dropped, meta: out.meta,
  };
  fixEmphasis(report, profile);
  saveReport(report);
  return report;
}

// "Usually", "most often", "especially", "the usual victim" about which piece was left en prise must name the piece
// the counts say (Arbiter, 6c04da2: "especially the queen" and "the queen was the usual victim" with 17 bishops and
// 7 queens). A wrong piece is replaced by the right one, and the change is listed in `dropped`.
const P = '(queen|rook|bishop|knight|pawn)';
const EMPHASIS = [
  new RegExp(`\\b((?:especially|particularly|mostly|mainly|usually|above\\s+all|most\\s+often)\\s+(?:the\\s+|your\\s+|a\\s+)?)${P}(s?)\\b(?!\\s+moves?\\b)`, 'gi'),
  new RegExp(`\\b((?:the\\s+|your\\s+)?)${P}(s?)(?=\\s+(?:was|were|is|are|has\\s+been|have\\s+been)\\s+(?:the\\s+)?(?:usual|most\\s+common|main|favou?rite|biggest|regular)\\s+(?:victim|casualty|target)s?\\b)`, 'gi'),
  new RegExp(`\\b((?:the\\s+)?(?:usual|most\\s+common|main)\\s+(?:victim|casualty)\\s+(?:was|is|has\\s+been)\\s+(?:the\\s+|your\\s+)?)${P}(s?)\\b`, 'gi'),
  new RegExp(`\\b()${P}(s?)(?=,?\\s+(?:most\\s+of\\s+all|most\\s+often|above\\s+all)\\b)`, 'gi'),
];
const HUNG = /\b(?:hang\w*|hung|en\s+prise|taken|captured|victim|casualt\w*|blunder\w*|gift\w*|landing|left\s+(?:pieces|it|them)|can\s+(?:simply\s+|just\s+)?be\s+(?:taken|captured))\b/i;
export function fixEmphasis(report, profile) {
  const top = topPieces(profile, 'hung_piece');
  if (!top.length) return report;
  const counts = profile.tags.find((t) => t.tag === 'hung_piece').byPiece.map(([p, n]) => `${p} ${n}`).join(', ');
  const fix = (text) => String(text || '').split(/(?<=[.!?])\s+/).map((sent) => {
    if (!HUNG.test(sent)) return sent;
    let out = sent;
    for (const re of EMPHASIS) out = out.replace(re, (all, lead, piece, pl) => {
      if (top.includes(piece.toLowerCase())) return all;
      const right = top[0];
      report.dropped.push(`emphasis corrected from the counts: "${piece}" → "${right}" (pieces left en prise: ${counts})`);
      return `${lead}${piece[0] === piece[0].toUpperCase() ? right[0].toUpperCase() + right.slice(1) : right}${pl}`;
    });
    return out;
  }).join(' ');
  report.summary = fix(report.summary);
  report.confidenceNote = fix(report.confidenceNote);
  for (const x of [...report.strengths, ...report.weaknesses, ...report.conceptApplication]) x.text = fix(x.text);
  for (const f of report.focus) { f.area = fix(f.area); f.why = fix(f.why); f.drill = fix(f.drill); }
  return report;
}
