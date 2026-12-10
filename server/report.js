// Scouting report: LLM interpretation over computed evidence; every claim must cite real evidence ids.
import { buildProfile, reportInput } from './profile.js';
import { llmJson } from './llm/index.js';
import { SYSTEM, REPORT_SCHEMA } from './persona.js';
import { paths, readJson, writeJson } from './store.js';

export function cachedReport() { return readJson(paths.report, null); }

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
  writeJson(paths.report, report);
  return report;
}
