// Player-facing receipts (VISION v1 line 6, gap 2.7): tap any sentence Voss says to see what the fact-checker tested.
// Everything here is read from records the server already keeps (each spoken line's verification checks and
// withheld sentences, the decision's candidate lines, the analysis of your move, the FACTS lines Voss was given).
// The verdicts are the server's; this file only finds the evidence again so it can be shown. Nothing is marked as
// checked unless a server check says so.
import { Chess } from '/vendor/chess.js/chess.js';
import { esc } from './views.js';
import { norm, claimKind, assignChecks, tally } from './receipt-checks.js';

export { splitSentences, tally } from './receipt-checks.js';

const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAMES = { p: 'pawns', n: 'knights', b: 'bishops', r: 'rooks', q: 'queens' };

const KIND_LABEL = { move: 'Move', material: 'Material', relation: 'Attack / defence / check' };

// ---------------- positions and lines behind a line of speech ----------------
// fen after each ply (index 0 = start position), replayed from the moves the browser has.
export function fensByPly(S) {
  const c = new Chess(S.game?.startFen || undefined);
  const fens = [c.fen()];
  for (const m of S.moves) {
    try { c.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] }); } catch { break; }
    fens.push(c.fen());
  }
  return fens;
}

const label = (S, ply) => S.moves.find((m) => m.ply === ply)?.label;
const posName = (S, ply) => (ply <= 0 ? 'the starting position' : `the position after ${label(S, ply) || `ply ${ply}`}`);

// Mirrors the context each kind of line is checked against on the server (Game.speak callers in server/game.js).
export function contextFor(S, kind, ply) {
  const fens = fensByPly(S);
  const at = (p) => (fens[Math.max(0, Math.min(p, fens.length - 1))]);
  const positions = [], lines = [], facts = [];
  if ((kind === 'reaction' || kind === 'move') && ply > 0) {
    positions.push({ fen: at(ply - 1), name: posName(S, ply - 1) }, { fen: at(ply), name: posName(S, ply) });
  } else positions.push({ fen: at(kind === 'intro' ? 0 : ply ?? fens.length - 1), name: posName(S, kind === 'intro' ? 0 : ply ?? fens.length - 1) });
  if (kind === 'reaction') {
    const h = S.humanMoves?.[ply];
    if (h?.aiReply?.line) lines.push({ line: h.aiReply.line, name: `Engine: his best reply to ${h.san}` });
    if (h?.bestLine) lines.push({ line: h.bestLine, name: `Engine: your best move here was ${h.bestSan}` });
    if (h?.humanThreat?.line) lines.push({ line: h.humanThreat.line, name: 'Engine: your follow-up if he ignored it' });
    for (const f of h?.facts || []) facts.push(f);
  }
  if (kind === 'move') {
    const d = S.decisions?.find((x) => x.ply === ply);
    for (const c of d?.candidates || []) if (c.line) lines.push({ line: c.line, name: `Engine line for candidate ${c.san}` });
    const h = S.humanMoves?.[ply - 1];
    if (h?.aiReply?.line) lines.push({ line: h.aiReply.line, name: `Engine: best reply to ${h.san}` });
    for (const f of d?.featureSummary || []) facts.push(f);
  }
  return { positions, lines, facts };
}

const sansOf = (line) => String(line || '').split(/\s+/).map((t) => norm(t.replace(/^\d+\.(\.\.)?/, ''))).filter(Boolean);
function legalIn(fen, san) {
  try { return new Chess(fen).moves().some((m) => norm(m) === norm(san)); } catch { return false; }
}
function material(fen) {
  const counts = { w: {}, b: {} }, pts = { w: 0, b: 0 };
  try {
    for (const row of new Chess(fen).board()) for (const sq of row) if (sq && sq.type !== 'k') {
      counts[sq.color][sq.type] = (counts[sq.color][sq.type] || 0) + 1; pts[sq.color] += VALUES[sq.type];
    }
  } catch {}
  const side = (c) => ['q', 'r', 'b', 'n', 'p'].filter((t) => counts[c][t]).map((t) => `${counts[c][t]} ${NAMES[t]}`).join(', ');
  return { pts, text: `White ${pts.w} (${side('w')}) · Black ${pts.b} (${side('b')})` };
}
const squares = (t) => [...new Set(String(t).match(/[a-h][1-8]/g) || [])];

// Where the evidence for one check can be found again in the browser's records.
function evidence(c, ctx, S) {
  const kind = claimKind(c);
  const san = norm(String(c.token).replace(/^\d+\.(\.\.)?/, ''));
  if (!c.ok) {
    return kind === 'move' ? `Not legal in ${ctx.positions.map((p) => p.name).join(' or ')}, not in any engine line he was given, and not a move played in this game.`
      : kind === 'material' ? `Does not match the material on the board in ${ctx.positions.map((p) => p.name).join(' or ')}.`
        : `The board in ${ctx.positions.map((p) => p.name).join(' or ')} does not show that.`;
  }
  if (c.via === 'legal') {
    const p = ctx.positions.find((x) => legalIn(x.fen, san));
    return p ? { text: `A legal move in ${p.name}.`, board: { fen: p.fen, san } } : 'A legal move in the position he was talking about.';
  }
  if (c.via === 'line') {
    const l = ctx.lines.find((x) => sansOf(x.line).includes(san));
    return l ? `Appears in an engine line. ${esc(l.name)}: <span class="mono">${esc(l.line)}</span>` : 'Appears in an engine line he was given (that line is not kept in this browser).';
  }
  if (c.via === 'history') {
    const m = S.moves.find((x) => norm(x.san) === san || norm(x.label) === norm(c.token));
    return m ? `A move played in this game: <b>${esc(m.label)}</b>.` : 'A move played in this game.';
  }
  if (c.via === 'earlier game record') return 'A move from the recorded evidence of your earlier games (the scouting notes).';
  if (c.via === 'piece stands there') return `Names where a piece already stands in ${ctx.positions.map((p) => p.name).join(' or ')}.`;
  if (c.via === 'material on the board') {
    const p = ctx.positions.at(-1);
    return p ? `Matches the material on the board in ${p.name}: ${esc(material(p.fen).text)}.` : 'Matches the material on the board.';
  }
  if (c.via === 'attacks on the board') {
    const sq = squares(c.token);
    const f = ctx.facts.filter((x) => sq.some((s) => x.includes(s))).slice(0, 3);
    return `Holds on the board in ${ctx.positions.map((p) => p.name).join(' or ')}.${f.length ? ` FACTS he was given: ${f.map((x) => `<span class="fact">${esc(x)}</span>`).join(' ')}` : ''}`;
  }
  return 'Passed the check.';
}

const VIA_LABEL = {
  legal: 'legal move', line: 'engine line', history: 'played this game', 'earlier game record': 'earlier games',
  'piece stands there': 'piece is there', 'material on the board': 'board material', 'attacks on the board': 'board attacks',
};

// ---------------- rendering ----------------
export function receiptHtml(R, idx, S, boardSpec) {
  const sentence = R.sentences[idx] ?? '';
  const head = `<p class="rc-quote">“${esc(sentence)}”</p>
    <p class="note">${esc(R.kindName)}${R.label ? ` · ${esc(R.label)}` : ''}</p>`;
  if (R.lesson) {
    return `${head}<div class="rc-verdict none">Not fact-checked</div>
      <p>Lessons are general advice he writes alongside his move. They are not run through the move, material and attack checks, so treat them as his opinion.</p>`;
  }
  if (R.live) {
    return `${head}<div class="rc-verdict ok">Checked before it appeared</div>
      <p>Every sentence is fact-checked before it is shown. The detailed receipt arrives when he finishes this line.</p>`;
  }
  if (!R.verification) {
    return `${head}<div class="rc-verdict none">No check record</div><p>No verification record was saved for this line, so nothing in it can be shown as checked.</p>`;
  }
  const ctx = contextFor(S, R.kind, R.ply);
  const { shown } = assignChecks(R.sentences, R.verification);
  const checks = shown[idx] || [];
  let verdict;
  if (!checks.length) {
    verdict = `<div class="rc-verdict none">Nothing to check</div>
      <p>The checker found no move, material, attack, defence or check claim to test in this sentence, so nothing in it was verified. Treat it as his opinion.</p>`;
  } else {
    const allOk = checks.every((c) => c.ok);
    verdict = `<div class="rc-verdict ${allOk ? 'ok' : 'bad'}">${allOk ? `✓ ${checks.length} claim${checks.length > 1 ? 's' : ''} checked, all passed` : '✕ A claim failed'}</div>`;
  }
  let board = '';
  const rows = checks.map((c) => {
    const ev = evidence(c, ctx, S);
    const text = typeof ev === 'string' ? ev : ev.text;
    if (!board && typeof ev === 'object' && ev.board) board = boardSpec(ev.board);
    return `<li class="rc-claim"><div class="rc-line"><span class="pill ${c.ok ? 'ok' : 'bad'}">${c.ok ? 'passed' : 'failed'}</span>
      <span class="rc-kind">${KIND_LABEL[claimKind(c)]}</span> <b class="mono">${esc(c.token)}</b>${c.via ? ` <span class="note">via ${esc(VIA_LABEL[c.via] || c.via)}</span>` : ''}</div>
      <div class="rc-ev">${text}</div></li>`;
  }).join('');
  const usesBoard = checks.some((c) => !c.ok || ['legal', 'piece stands there', 'material on the board', 'attacks on the board'].includes(c.via));
  const positions = usesBoard ? `<p class="note">Positions it was checked against: ${ctx.positions.map((p) => esc(p.name)).join('; ')}.</p>` : '';
  // words that look like moves or squares but were not tested (e.g. "d4" read as the name of a square)
  const tested = new Set(checks.map((c) => norm(String(c.token).replace(/^\d+\.(\.\.)?/, ''))));
  const skipped = [...new Set((sentence.match(/(?<![\w.])(?:\d+\.(?:\.\.)?)?(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?)[+#]?(?![\w])/g) || [])
    .filter((t) => !tested.has(norm(t.replace(/^\d+\.(\.\.)?/, '')))))];
  const notTested = skipped.length ? `<p class="note">Also in this sentence, not tested as a move: ${skipped.map((t) => `<span class="mono">${esc(t)}</span>`).join(', ')} (the checker did not treat it as a move claim).</p>` : '';
  const removed = R.verification.removed || [];
  const wh = removed.length ? `<h4>Withheld from this line (${removed.length})</h4><ul class="tight">${removed.map((r) => `<li>“${esc(r.sentence)}” <span class="note">failed: ${esc((r.bad || []).join(', '))}</span></li>`).join('')}</ul>
    <p class="note">Withheld sentences were never shown or spoken.</p>` : '';
  return `${head}${verdict}${rows ? `<ul class="rc-claims">${rows}</ul>` : ''}${notTested}${board}${positions}${wh}`;
}

export function withheldHtml(receipts, S) {
  const t = tally(receipts);
  const items = [];
  for (const R of receipts.values()) for (const r of R.verification?.removed || []) {
    items.push(`<li>“${esc(r.sentence)}” <span class="note">${esc(R.kindName)}${R.label ? ` · ${esc(R.label)}` : ''} · failed: ${esc((r.bad || []).join(', '))}</span></li>`);
  }
  return `<div class="rc-verdict ${t.withheldClaims ? 'bad' : 'ok'}">${t.withheldClaims} claim${t.withheldClaims === 1 ? '' : 's'} withheld · ${t.checked} passed</div>
    <p>Before a sentence is shown or spoken, every move it names must be legal in a relevant position, appear in an engine line, have been played in this game, or appear in the record of your earlier games; every material, attack, defence or check claim must match the board. A sentence with a claim that fails is withheld: you never see or hear it.</p>
    ${items.length ? `<h4>Withheld sentences</h4><ul class="tight">${items.join('')}</ul>` : '<p class="note">Nothing has been withheld this game.</p>'}`;
}
