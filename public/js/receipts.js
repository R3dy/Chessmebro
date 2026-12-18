// Player-facing receipts (VISION v1 line 6, gap 2.7): tap any sentence Voss says to see what the fact-checker tested.
// Everything here is read from records the server already keeps (each spoken line's verification checks and
// withheld sentences, the decision's candidate lines, the analysis of your move, the FACTS lines Voss was given).
// The verdicts are the server's; this file only finds the evidence again so it can be shown. Nothing is marked as
// checked unless a server check says so.
import { Chess } from '/vendor/chess.js/chess.js';
import { esc } from './views.js';
import { repairCaptureReceipts, norm, claimKind, assignChecks, tally, notChecked, serverUnchecked } from './receipt-checks.js';

export { splitSentences, tally } from './receipt-checks.js';

const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAMES = { p: 'pawns', n: 'knights', b: 'bishops', r: 'rooks', q: 'queens' };

const KIND_LABEL = { legality: 'Move legality', prediction: 'Prediction', consequence: 'Consequence', move: 'Move', material: 'Material', relation: 'Attack / defence / check', record: 'Game record', best: 'Best move', evaluation: 'Evaluation', callback: 'Earlier games' };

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
  return { positions, lines, facts, fens };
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

const MOVE_PREFIX = /^(\d+)\.(\.\.)?\s*/;
const moveName = token => norm(token.replace(MOVE_PREFIX, ''));

// A numbered proposal also has its own history or line check. Its date
// must agree with the reply board, even if that SAN was played again.
function replyFits(fen, token, san) {
  const date = token.match(MOVE_PREFIX);
  if (date) {
    const [, turn, , , , number] = fen.split(' ');
    if (Number(number) !== Number(date[1]) || turn !== (date[2] ? 'b' : 'w')) return false;
  }
  return legalIn(fen, san);
}

// The verifier omits a separate SAN check for a bare proposal, but keeps
// both checks for a longer phrase like "shut down my Qe4". Reserve exact
// spans before assigning unspanned move names in speech order.
function moveReferences(sentence, checks, moves, ctx, S, R) {
  const refs = new Map();
  const replies = checks.filter(c => c.ok && c.kind === 'consequence' &&
    /^(?:legal reply |reply no longer (?:mates|checks))/.test(c.via));
  const unavailable = { kind: 'consequence', text: 'The saved evidence does not identify a reliable position for this reply.' };
  for (const c of replies) refs.set(c, unavailable);

  if (!replies.length && R.kind !== 'reaction') return refs;
  bindMoveChecks(sentence, checks, moves, replies);
  for (const { token, start, end, check, ambiguous, replies: candidates } of moves) {
    const san = moveName(token);
    if (ambiguous || candidates.length) {
      const [reply] = candidates;
      const fen = ctx.fens[reply?.ply];
      if (ambiguous || candidates.length !== 1 || !Number.isInteger(reply.ply) || reply.ply < 1 || reply.ply > R.ply ||
          !fen || !replyFits(fen, token, san)) {
        if (check) refs.set(check, { text: unavailable.text, via: 'move name' });
        continue;
      }
      const side = new Chess(fen).turn() === 'w' ? 'White' : 'Black';
      const position = esc(posName(S, reply.ply));
      const text = `${side} can play this reply in ${position}.`;
      refs.set(reply, { kind: 'consequence', board: { fen, san },
        text: check ? `Checked in ${position}, with ${side} to move.` : text });
      if (check) refs.set(check, { via: 'legal reply', text });
    } else if (check?.via === 'legal' && !check.origin && R.kind === 'reaction' &&
        (/^\s+(?:(?:check)?mate\s+)?(?:looms|is coming|is threatened|is the threat)\b/i.test(sentence.slice(end)) ||
         /\b(?:threatens?|threatening|threat of)\s+$/i.test(sentence.slice(0, start)))) {
      refs.set(check, { text: 'The move name was checked, but the saved position cannot confirm this threat.' });
      const threat = S.humanMoves?.[R.ply]?.humanThreat;
      if (!threat || norm(threat.san) !== san || !ctx.fens[R.ply]) continue;
      // Mirror the engine's hypothetical pass. Never pass out of check
      // or let an en passant right survive the skipped turn.
      const after = new Chess(ctx.fens[R.ply]);
      if (after.inCheck() || after.isGameOver()) continue;
      const parts = after.fen().split(' ');
      parts[1] = after.turn() === 'w' ? 'b' : 'w';
      parts[3] = '-';
      const fen = parts.join(' ');
      if (!legalIn(fen, san)) continue;
      const side = parts[1] === 'w' ? 'White' : 'Black';
      refs.set(check, { via: 'legal move', board: { fen, san },
        text: `Threat illustration in ${esc(posName(S, R.ply))}, assuming a pass so ${side} can move again. The move-name check does not verify mate.` });
    }
  }
  return refs;
}

function bindMoveChecks(sentence, checks, moves, replies) {
  for (const m of moves) {
    const scoped = checks.filter(c => c.span?.[0] === m.start && c.span[1] === m.end && c.token === m.token);
    m.reserved = scoped.length > 0;
    m.replies = scoped.filter(c => replies.includes(c));
  }
  for (const c of checks) {
    if (!c.ok || c.span || MOVE_PREFIX.test(c.token)) continue;
    if (!['legal', 'history', 'line', 'piece stands there', 'earlier game record'].includes(c.via)) continue;
    const m = moves.find(x => !x.reserved && !x.check && x.token === c.token);
    if (m) m.check = c;
  }

  // Only literal, unambiguous phrases can supply a turn. Fuzzy matching
  // by square could silently attach a conflicting check to later history.
  const phrases = replies.filter(c => !c.span && c.token && /\s/.test(c.token));
  for (const token of new Set(phrases.map(c => c.token))) {
    const group = phrases.filter(c => c.token === token);
    const starts = [];
    for (let i = sentence.indexOf(token); i >= 0; i = sentence.indexOf(token, i + token.length)) starts.push(i);
    const ambiguous = starts.length !== group.length;
    starts.forEach((start, i) => {
      const inside = moves.filter(m => m.start >= start && m.end <= start + token.length);
      if (inside.length !== 1 || inside[0].reserved) return;
      if (ambiguous) inside[0].ambiguous = true;
      else inside[0].replies.push(group[i]);
    });
  }
}

// Where the evidence for one check can be found again in the browser's records.
function evidence(c, ctx, S, R) {
  const kind = claimKind(c);
  const san = moveName(String(c.token));
  if (kind === 'legality') {
    const source = c.checkedFrom || c.deniedFrom;
    const side = source.split(' ')[1] === 'w' ? 'White' : 'Black';
    const where = c.after ? 'after the proposed ' + c.after
      : 'in ' + (ctx.positions.find(p => p.fen === source)?.name || 'the stated position');
    if (c.destinationPiece) {
      if (c.why) return 'It is ' + side + '’s turn on move ' + esc(source.split(' ')[5]) + ' ' + esc(where) + '.';
      const routes = c.routes.map(m => esc(m.san) + (c.source ? '' : ' from ' + esc(m.from))).join(', ');
      return side + (c.legal ? ' can' : ' cannot') + ' move a ' + esc(c.destinationPiece) +
        (c.source ? ' from ' + esc(c.source) : c.origins && !c.legal ? ' from ' + c.origins.map(esc).join(' or ') : '') + ' to ' + esc(c.token) + ' ' + esc(where) + (routes ? ' (' + routes + ')' : '') + '.';
    }
    if (c.legalCount != null) {
      return side + ' has ' + c.legalCount + (c.legalCount === 1 ? ' legal move ' : ' legal moves ') +
        esc(where) + (c.legal ? ', including ' : ', excluding ') + esc(c.token) + '.';
    }
    return side + (c.ok ? ' cannot play ' : ' can play ') + esc(c.token) + ' ' + esc(where) + '.';
  }
  if (kind === 'prediction') {
    if (!c.ok) return 'This move did not match a legal worry recorded for that turn.';
    return 'Voss recorded this move as a worry in ' + esc(posName(S, c.ply - 1)) + '.';
  }
  if (!c.ok) {
    if (c.kind === 'current move') return 'No matching move at this turn in the current game.';
    if (kind === 'callback') return 'Does not match the record of your earlier games.';
    return kind === 'move' ? `Not legal in ${ctx.positions.map((p) => p.name).join(' or ')}, not in any engine line he was given, and not a move played in this game.`
      : kind === 'material' ? `Does not match the material on the board in ${ctx.positions.map((p) => p.name).join(' or ')}.`
        : `The board in ${ctx.positions.map((p) => p.name).join(' or ')} does not show that.`;
  }
  if (c.record) {
    const describe = m => {
      const origin = m.origin ? ` (pawn from ${esc(m.origin)})` : '';
      const capture = m.captured ? `, taking a ${esc(m.captured)}` : '';
      return `${esc(m.label)} (ply ${esc(m.ply)}), ${esc(m.from)} to ${esc(m.to)}${origin}${capture}`;
    };
    const r = c.record;
    const when = r.ago === 1 ? 'last game' : esc(r.ago) + ' games ago';
    return `Game ${esc(r.game)} (${when}). ${describe(r)}.${r.reply ? ' The reply was ' + describe(r.reply) + '.' : ''}`;
  }
  if (c.kind === 'earlier location') return 'The piece stood on that square in the earlier game.';
  if (kind === 'callback') return `Matches the record of your earlier games${c.via ? ` (${esc(c.via)})` : ''}.`;
  if (c.origin && c.insteadOf) {
    return { text: `A legal alternative in this game before ${esc(c.insteadOf)}.`, board: { fen: c.origin, san } };
  }
  if (c.via === 'legal') {
    if (c.origin && c.after) return { text: `A legal reply after the proposed ${esc(c.after)}.`, board: { fen: c.origin, san } };
    const p = c.origin ? ctx.positions.find(x => x.fen === c.origin) : ctx.positions.find(x => legalIn(x.fen, san));
    if (c.origin && !p) return { text: 'A legal move in the stated variation.', board: { fen: c.origin, san } };
    return p ? { text: `A legal move in ${p.name}.`, board: { fen: p.fen, san } } : 'A legal move in the position he was talking about.';
  }
  if (c.via === 'line') {
    const l = ctx.lines.find((x) => sansOf(x.line).includes(san));
    return l ? `Appears in an engine line. ${esc(l.name)}: <span class="mono">${esc(l.line)}</span>` : 'Appears in an engine line he was given (that line is not kept in this browser).';
  }
  if (c.via === 'history') {
    // a numbered token ("10.e5", "17...Bd7") is checked against that exact move number and colour; a bare one
    // ("e5") against any move with that name, so list every such move rather than guess which he meant
    const label = MOVE_PREFIX.test(c.token) && norm(c.token.replace(/\s/g, ''));
    const ms = S.moves.filter(x => label ? norm(x.label) === label : norm(x.san) === san);
    return ms.length ? `A move played in this game: ${ms.map((m) => `<b>${esc(m.label)}</b>`).join(', ')}.` : 'A move played in this game.';
  }
  if (c.via === 'earlier game record') return 'A move from the recorded evidence of your earlier games (the scouting notes).';
  if (c.via === 'piece stands there') return `Names where a piece already stands in ${ctx.positions.map((p) => p.name).join(' or ')}.`;
  if (c.via === 'material on the board') {
    if (c.variation) {
      const { moves, fen } = c.variation;
      return `Material after ${esc(moves.join(' '))}: ${esc(material(fen).text)}.`;
    }
    const p = ctx.positions.at(-1);
    return p ? `Matches the material on the board in ${p.name}: ${esc(material(p.fen).text)}.` : 'Matches the material on the board.';
  }
  if (c.via === 'engine verdict') return bestEvidence(c, S, R);
  if (c.via === 'engine evaluation') {
    return 'Matches the engine\'s evaluation of the position. The rule: “winning” needs at least +1.5 for that side, “better” +0.4, “losing” −1.5, “lost” −3, and “equal” or “level” within ±0.8.';
  }
  if (c.via === 'game record') return 'Matches the record of this game.';
  if (['defenders on the board', 'pin on the board', 'pawns on the board'].includes(c.via)) return `Holds on the board in ${ctx.positions.map((p) => p.name).join(' or ')}.`;
  if (c.via === 'attacks on the board') {
    const sq = squares(c.token);
    const f = ctx.facts.filter((x) => sq.some((s) => x.includes(s))).slice(0, 3);
    return `Holds on the board in ${ctx.positions.map((p) => p.name).join(' or ')}.${f.length ? ` FACTS he was given: ${f.map((x) => `<span class="fact">${esc(x)}</span>`).join(' ')}` : ''}`;
  }
  return 'Passed the check.';
}

// A best / only / top-move claim was checked by the server against the engine's ranking (server/verify-engine.js).
// Show the engine's choice for the move the claim is about, when this browser has it.
function bestEvidence(c, S, R) {
  const san = norm(String(c.token).split(':')[0]);
  const rule = 'Moves the engine rates within 0.1 pawns of its top choice also count as best; “only move” also needs a clear gap to the next move.';
  const h = R.kind === 'reaction' ? S.humanMoves?.[R.ply] : null;
  if (h && norm(h.san) === san) {
    return `The engine's verdict on <b>${esc(h.label)}</b>: ${h.isBest ? 'its top choice.' : `its top choice was <b>${esc(h.bestSan)}</b>.`} ${rule}`;
  }
  const d = S.decisions?.find((x) => x.ply === R.ply) || S.decisions?.find((x) => x.candidates?.some((k) => norm(k.san) === san));
  const cand = d?.candidates?.find((k) => norm(k.san) === san);
  if (d && cand) return `The engine's ranking for <b>${esc(d.label)}</b>: ${norm(d.engineBest) === san ? `${esc(cand.san)} was its top choice.` : `its top choice was <b>${esc(d.engineBest)}</b>.`} ${rule}`;
  return `Checked against the engine's ranking of the moves in that position. ${rule}`;
}

const VIA_LABEL = {
  legal: 'legal move', line: 'engine line', history: 'played this game', 'earlier game record': 'earlier games',
  'piece stands there': 'piece is there', 'material on the board': 'board material', 'attacks on the board': 'board attacks',
  'engine verdict': 'engine ranking', 'engine evaluation': 'engine evaluation', 'game record': 'game record',
  'defenders on the board': 'board defenders', 'pin on the board': 'board pin', 'pawns on the board': 'board pawns',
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
    return `${head}<div class="rc-verdict part">Being checked</div>
      <p>Move names, material counts, attack, defence or check statements, and best-move or winning / losing claims the checker can pin down are checked before a sentence is shown. Everything else is his own words. The detailed receipt arrives when he finishes this line.</p>`;
  }
  if (!R.verification) {
    return `${head}<div class="rc-verdict none">No check record</div><p>No verification record was saved for this line, so nothing in it can be shown as checked.</p>`;
  }
  const ctx = contextFor(S, R.kind, R.ply);
  const { shown } = assignChecks(R.sentences, R.verification);
  const checks = shown[idx] || [];
  // Answer move names can also refer to alternatives at the last decision.
  // Keep that board out of evidence for present-tense claims.
  const decision = R.kind === 'answer' && S.decisions?.findLast(d => d.ply <= R.ply);
  const moveCtx = decision?.fenBefore ? { ...ctx, positions: [...ctx.positions,
    { fen: decision.fenBefore, name: posName(S, decision.ply - 1) }] } : ctx;
  const failed = checks.filter((c) => !c.ok);
  // what was NOT checked: clauses that sound like claims, and move-like words the checker did not test
  const tested = new Set(checks.map((c) => moveName(String(c.token).split(':')[0])));
  const moves = [...sentence.matchAll(/(?<![\w.])(?:\d+\.(?:\.\.)?\s?)?(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?)[+#]?(?![\w])/g)]
    .map(({ 0: token, index: start }) => ({ token, start, end: start + token.length }));
  const skipped = [...new Set(moves.map(m => m.token)
    .filter((t) => !tested.has(moveName(t))))];
  // the server's own unchecked list merged with the clause detection, so the receipt never disagrees with the verifier
  const unchecked = notChecked(sentence, checks, serverUnchecked(R.verification, sentence, idx));
  const what = (n, kind) => kind === 'recorded worry' && n > 1 ? n + ' recorded worries' : `${n} ${kind}${n > 1 ? 's' : ''}`;
  const refs = moveReferences(sentence, checks, moves, moveCtx, S, R);
  const displayKind = c => refs.get(c)?.kind || claimKind(c);
  const counts = Object.entries(checks.reduce((m, c) => { const k = displayKind(c); m[k] = (m[k] || 0) + 1; return m; }, {}))
    .map(([k, n]) => what(n, { legality: 'legality check', prediction: 'recorded worry', consequence: 'consequence', move: 'move name', material: 'material count', relation: 'attack / defence statement', record: 'game-record claim', best: 'best-move claim', evaluation: 'evaluation', callback: 'earlier-game claim' }[k])).join(', ');
  // The headline never calls a sentence verified or passed as a whole: it says what was checked and that the rest was not.
  let verdict;
  if (failed.length) verdict = `<div class="rc-verdict bad">✕ ${what(failed.length, 'claim')} failed the check</div>`;
  else if (!checks.length) verdict = `<div class="rc-verdict none">Not checked</div>
    <p>${unchecked.length ? 'The checker found nothing it can test in this sentence. The claims below are his own words.' : 'The checker found nothing it can test in this sentence.'} None of it is verified.</p>`;
  else verdict = `<div class="rc-verdict part">Checked: ${esc(counts)} · the rest is not checked</div>
    <p>${unchecked.length ? 'Only the items under “Checked” were tested. The claims under “Not checked” are his own words: nobody verified them.' : 'Only the items under “Checked” were tested. The rest of the sentence is his own words and was not verified.'}</p>`;
  const reply = checks.find(c => c.ok && c.after && c.origin);
  const illustration = reply ? evidence(reply, moveCtx, S, R) : [...refs.values()].find(ref => ref.board);
  let board = illustration ? boardSpec(illustration.board) : '';
  const rows = checks.map((c) => {
    const context = claimKind(c) === 'move' ? moveCtx : ctx;
    const ev = refs.get(c) || evidence(c, context, S, R);
    let text = typeof ev === 'string' ? ev : ev.text;
    if (c.ok && displayKind(c) === 'move') text += ' <span class="note">This only shows the move exists; what he says about it is not checked.</span>';
    if (!board && typeof ev === 'object' && ev.board) board = boardSpec(ev.board);
    return `<li class="rc-claim"><div class="rc-line"><span class="pill ${c.ok ? 'ok' : 'bad'}">${c.ok ? '✓ checked' : '✕ failed'}</span>
      <span class="rc-kind">${KIND_LABEL[displayKind(c)]}</span> <b class="mono">${esc(c.token)}</b>${c.via ? ` <span class="note">via ${esc(ev.via || VIA_LABEL[c.via] || c.via)}</span>` : ''}</div>
      <div class="rc-ev">${text}</div></li>`;
  }).join('');
  const usesBoard = checks.some((c) => !refs.has(c) && !c.origin && !c.deniedFrom && !c.checkedFrom && (!c.ok || ['legal', 'piece stands there', 'material on the board', 'attacks on the board'].includes(c.via)));
  const boards = checks.some(c => claimKind(c) === 'move') ? moveCtx.positions : ctx.positions;
  const positions = usesBoard ? `<p class="note">Positions it was checked against: ${boards.map((p) => esc(p.name)).join('; ')}.</p>` : '';
  const notCheckedList = unchecked.length || skipped.length ? `<h4 class="rc-h nc">Not checked</h4><ul class="rc-unchecked">
    ${unchecked.map((u) => `<li>“${esc(u.text)}”${u.kinds.length || u.whys.length ? ` <span class="note">${esc([...u.kinds, ...u.whys].join(' · '))}</span>` : ''}</li>`).join('')}
    ${skipped.length ? `<li>${skipped.map((t) => `<span class="mono">${esc(t)}</span>`).join(', ')} <span class="note">(named, but not tested as a move)</span></li>` : ''}</ul>` : '';
  const checkedList = rows ? `<h4 class="rc-h ck">Checked</h4><ul class="rc-claims">${rows}</ul>` : '';
  const removed = repairCaptureReceipts(R.verification).removed || [];
  const wh = removed.length ? `<h4>Withheld from this line (${removed.length})</h4><ul class="tight">${removed.map((r) => `<li>“${esc(r.sentence)}” <span class="note">failed: ${esc((r.bad || []).join(', '))}</span></li>`).join('')}</ul>
    <p class="note">Withheld sentences were never shown or spoken.</p>` : '';
  return `${head}${verdict}${checkedList}${positions}${notCheckedList}${board}${wh}`;
}

export function withheldHtml(receipts, S) {
  const t = tally(receipts);
  const items = [];
  for (const R of receipts.values()) for (const r of repairCaptureReceipts(R.verification)?.removed || []) {
    items.push(`<li>“${esc(r.sentence)}” <span class="note">${esc(R.kindName)}${R.label ? ` · ${esc(R.label)}` : ''} · failed: ${esc((r.bad || []).join(', '))}</span></li>`);
  }
  return `<div class="rc-verdict ${t.withheldClaims ? 'bad' : 'part'}">${t.withheldClaims} claim${t.withheldClaims === 1 ? '' : 's'} withheld · ${t.checked} check${t.checked === 1 ? '' : 's'} passed</div>
    <p>Before a sentence is shown or spoken, every move it names must be legal in a relevant position, appear in an engine line, have been played in this game, or appear in the record of your earlier games; every material, attack, defence or check claim must match the board; a best-move or winning / losing claim must match the engine when the checker can tell which move or side it is about. A sentence with a claim that fails is withheld: you never see or hear it. Anything else he says (plans, threats he describes, claims the checker cannot pin down) is not checked; each sentence's receipt lists what was and was not.</p>
    ${items.length ? `<h4>Withheld sentences</h4><ul class="tight">${items.join('')}</ul>` : '<p class="note">Nothing has been withheld this game.</p>'}`;
}
