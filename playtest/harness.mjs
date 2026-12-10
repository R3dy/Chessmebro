// Scripted "human" for playtests: picks moves by policy using its own Stockfish instance.
import { UciEngine, scoreCp } from '../server/engine.js';
import { Chess } from 'chess.js';
import fs from 'node:fs';
import { move, waitSettled, transcript, state } from './ui.mjs';

export const eng = new UciEngine({ name: 'tester', file: 'stockfish-19-single.js', threads: 1, hash: 32 });
const V = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

export async function ranked(fen, multipv = 8, movetime = 500) {
  const r = await eng.analyze(fen, { multipv, movetime });
  const c = new Chess(fen);
  return r.lines.map((l) => {
    const mv = c.moves({ verbose: true }).find((m) => m.from + m.to + (m.promotion || '') === l.pv[0]);
    return { san: mv?.san, uci: l.pv[0], cp: scoreCp(l.score), mv };
  }).filter((x) => x.san);
}

// A move that leaves a piece (>=3) en prise and loses material per the engine.
export async function findBlunder(fen) {
  const c = new Chess(fen);
  const me = c.turn(), opp = me === 'w' ? 'b' : 'w';
  const best = (await ranked(fen, 1, 300))[0];
  const cands = [];
  for (const m of c.moves({ verbose: true })) {
    if (m.captured || V[m.piece] < 3 || m.piece === 'k') continue;
    const c2 = new Chess(fen); c2.move(m);
    if (c2.isAttacked(m.to, opp)) cands.push(m);
  }
  for (const m of cands.sort(() => Math.random() - 0.5).slice(0, 6)) {
    const r = await eng.analyze(fen, { multipv: 1, movetime: 250, searchmoves: [m.from + m.to] });
    const cp = scoreCp(r.lines[0].score);
    if (best.cp - cp >= 250 && cp > -2000) return { san: m.san, cp, loss: best.cp - cp };
  }
  return null;
}

export async function findQuiet(fen, maxLoss = 40) {
  const rk = await ranked(fen, 12, 700);
  const best = rk[0];
  const isBreak = (x) => x.mv.piece === 'p' && 'cdef'.includes(x.mv.to[0]) && ['4', '5'].includes(x.mv.to[1]);
  const q = rk.filter((x) => x !== best && !x.mv.captured && !x.san.includes('+') && !x.san.startsWith('O') && !isBreak(x) && best.cp - x.cp <= maxLoss);
  return q.find((x) => ['h3', 'a3', 'h6', 'a6', 'c3', 'c6', 'Kh1', 'Kh8'].includes(x.san)) || q.find((x) => x.mv.piece !== 'p') || q[0] || best;
}

export async function findSurprise(fen, predicted, maxLoss = 80) {
  const rk = await ranked(fen, 10, 600);
  const best = rk[0];
  const norm = (s) => s.replace(/[+#]/g, '');
  const P = new Set(predicted.map(norm));
  return rk.find((x) => !P.has(norm(x.san)) && best.cp - x.cp <= maxLoss) || null;
}

export async function aiIntent(page) {
  return page.evaluate(() => window.__outplayed.decisions.at(-1)?.intent || null);
}

// Play one human move and collect everything that happened in response.
export async function step(page, san, policy, log) {
  const pre = await page.evaluate(() => ({ n: window.__outplayed.transcript?.length, tr: document.querySelectorAll('#transcript .msg').length }));
  const intent = await aiIntent(page);
  const t0 = Date.now();
  await move(page, san);
  await waitSettled(page);
  const wall = Date.now() - t0;
  const info = await page.evaluate((trBefore) => {
    const S = window.__outplayed;
    const h = Object.values(S.humanMoves).at(-1);
    const d = S.decisions.at(-1);
    const msgs = [...document.querySelectorAll('#transcript .msg')].slice(trBefore).map((m) => `[${m.querySelector('.meta')?.innerText.replace(/\s+/g, ' ').trim()}] ${m.querySelector('.text')?.innerText || m.innerText}`);
    return {
      human: h && { label: h.label, cls: h.classification, cpLoss: h.cpLoss, best: h.bestSan, tags: h.tags.map((t) => `${t.tag}: ${t.detail}`), prediction: h.prediction?.status, sig: h.significance, tendency: h.tendency },
      ai: d && d.ply > (h?.ply || 0) ? { label: d.label, engineBest: d.engineBest, deviated: d.deviatedFromEngine, eval: d.evalCp, rationale: d.rationale, issues: d.issues,
        objectives: d.intent.objectives, predictions: d.intent.predictions, lesson: d.lesson, assessment: d.assessment } : null,
      msgs, latency: S.latency.at(-1), client: S.pending, status: S.game.status,
    };
  }, pre.tr);
  const rec = { policy, san, wallMs: wall, intentBefore: intent && { likely: intent.predictions.likely.map((x) => x.move), hope: intent.predictions.hope.map((x) => x.move), worry: intent.predictions.worry.map((x) => x.move), engine: intent.engineExpectedReply }, ...info };
  log.push(rec);
  console.log(`\n=== [${policy}] ${info.human?.label} → ${info.human?.cls} (loss ${info.human?.cpLoss}, best ${info.human?.best}) pred=${info.human?.prediction} sig=${info.human?.sig?.level} | AI ${info.ai?.label} ${info.ai?.deviated ? '(deviated from ' + info.ai.engineBest + ')' : ''} | ${(wall / 1000).toFixed(1)}s`);
  if (info.human?.tags?.length) console.log('  tags:', info.human.tags.join(' | '));
  if (info.human?.tendency?.length) console.log('  tendency:', JSON.stringify(info.human.tendency.map((t) => t.instances.map((i) => i.where))));
  for (const m of info.msgs) console.log('  ' + m);
  if (info.ai?.issues?.length) console.log('  ISSUES:', info.ai.issues.join(' | '));
  if (info.ai) console.log('  objectives:', info.ai.objectives.map((o) => `${o.id} ${o.text}`).join(' | '), ' predictions:', JSON.stringify({ l: info.ai.predictions.likely.map((x) => x.move), h: info.ai.predictions.hope.map((x) => x.move), w: info.ai.predictions.worry.map((x) => x.move) }));
  return rec;
}

export function save(name, data) { fs.mkdirSync(new URL('./out', import.meta.url), { recursive: true }); fs.writeFileSync(new URL(`./out/${name}.json`, import.meta.url), JSON.stringify(data, null, 1)); }
