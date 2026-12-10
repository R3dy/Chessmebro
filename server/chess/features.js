// Deterministic positional & tactical feature extraction. These are the "board facts"
// that the LLM reasons over; every statement produced here is computed, not generated.
import { Chess } from 'chess.js';
import * as B from './board.js';

const { VALUES, NAMES, sqName, fileOf, rankOf, other } = B;
const FILES = 'abcdefgh';
const MINOR_START = { w: { n: ['b1', 'g1'], b: ['c1', 'f1'] }, b: { n: ['b8', 'g8'], b: ['c8', 'f8'] } };
const C = B.COLOR_NAME;

export function computeFeatures(fen) {
  const pos = B.parseFen(fen);
  const { board } = pos;
  const f = { fen, turn: pos.turn, fullmove: pos.fullmove };
  f.material = material(board);
  f.pawns = { w: pawnStructure(board, 'w'), b: pawnStructure(board, 'b') };
  f.files = fileStatus(board);
  f.undeveloped = { w: undeveloped(board, 'w'), b: undeveloped(board, 'b') };
  f.phase = phaseOf(f, pos.fullmove);
  f.king = { w: kingSafety(board, 'w', pos, f), b: kingSafety(board, 'b', pos, f) };
  f.activity = { w: activity(board, 'w', f), b: activity(board, 'b', f) };
  f.center = centerControl(board);
  f.tactics = tactics(fen, board, pos);
  return f;
}

function material(board) {
  const counts = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  const bishopColors = { w: new Set(), b: new Set() };
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.t === 'k') continue;
    counts[p.c][p.t]++;
    if (p.t === 'b') bishopColors[p.c].add(B.isLight(i) ? 'light' : 'dark');
  }
  const pts = (c) => Object.entries(counts[c]).reduce((s, [t, n]) => s + VALUES[t] * n, 0);
  const npm = (c) => pts(c) - counts[c].p;
  const m = { counts, points: { w: pts('w'), b: pts('b') }, npm: { w: npm('w'), b: npm('b') } };
  m.diff = m.points.w - m.points.b;
  const imb = [];
  const minors = (c) => counts[c].n + counts[c].b;
  for (const c of ['w', 'b']) {
    const o = other(c);
    if (counts[c].b >= 2 && bishopColors[c].size === 2 && counts[o].b < 2) imb.push(`${C[c]} has the bishop pair`);
    if (counts[c].r - counts[o].r === 1 && minors(o) - minors(c) === 1) imb.push(`${C[c]} has rook vs minor piece (the exchange)`);
    if (counts[c].q - counts[o].q === 1 && counts[o].r - counts[c].r >= 1) imb.push(`${C[c]} has the queen against rook(s)+pieces`);
    if (minors(c) - minors(o) === 1 && counts[c].r === counts[o].r && counts[o].p - counts[c].p >= 2) imb.push(`${C[c]} has an extra piece against ${counts[o].p - counts[c].p} pawns`);
  }
  if (counts.w.b === 1 && counts.b.b === 1 && bishopColors.w.size === 1 && bishopColors.b.size === 1 && [...bishopColors.w][0] !== [...bishopColors.b][0]) {
    imb.push('opposite-colored bishops');
  }
  m.imbalances = imb;
  return m;
}

function undeveloped(board, c) {
  const out = [];
  for (const t of ['n', 'b']) for (const s of MINOR_START[c][t]) {
    const p = board[B.idx(s)];
    if (p && p.c === c && p.t === t) out.push(`${B.LETTER[t]}${s}`);
  }
  return out;
}

function phaseOf(f, fullmove) {
  const npmTotal = f.material.npm.w + f.material.npm.b;
  const queens = f.material.counts.w.q + f.material.counts.b.q;
  if (npmTotal <= 26 || (queens === 0 && npmTotal <= 32)) return 'endgame';
  const undev = f.undeveloped.w.length + f.undeveloped.b.length;
  if (fullmove <= 8 || (fullmove <= 14 && undev >= 3)) return 'opening';
  return 'middlegame';
}

function pawnStructure(board, c) {
  const o = other(c);
  const dir = c === 'w' ? 1 : -1;
  const mine = [], theirs = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (p && p.t === 'p') (p.c === c ? mine : theirs).push(i);
  }
  const filesMine = Array.from({ length: 8 }, () => []);
  for (const i of mine) filesMine[fileOf(i)].push(rankOf(i));
  const ahead = (r1, r2) => (c === 'w' ? r2 > r1 : r2 < r1);
  const isolated = [], doubled = [], passed = [], backward = [];
  for (const i of mine) {
    const f = fileOf(i), r = rankOf(i);
    const adj = [f - 1, f + 1].filter((x) => x >= 0 && x < 8);
    const iso = adj.every((x) => filesMine[x].length === 0);
    if (iso) isolated.push(sqName(i));
    const isPassed = !theirs.some((j) => Math.abs(fileOf(j) - f) <= 1 && ahead(r, rankOf(j)));
    if (isPassed) {
      const protectedBy = B.attackersOf(board, i, c).filter((s) => board[s].t === 'p');
      const toGo = c === 'w' ? 7 - r : r;
      passed.push({ square: sqName(i), protected: protectedBy.length > 0, toPromote: toGo });
    }
    if (!iso && !isPassed) {
      const supportable = adj.some((x) => filesMine[x].some((rr) => !ahead(r, rr)));
      const stop = (r + dir) * 8 + f;
      const stopAttackedByPawn = stop >= 0 && stop < 64 && B.attackersOf(board, stop, o).some((s) => board[s].t === 'p');
      if (!supportable && stopAttackedByPawn) backward.push(sqName(i));
    }
  }
  for (let f = 0; f < 8; f++) if (filesMine[f].length >= 2) doubled.push(FILES[f]);
  let islands = 0, inIsland = false;
  for (let f = 0; f < 8; f++) {
    if (filesMine[f].length && !inIsland) { islands++; inIsland = true; }
    if (!filesMine[f].length) inIsland = false;
  }
  // majorities (queenside a-d / kingside e-h)
  const qs = mine.filter((i) => fileOf(i) <= 3).length, ks = mine.length - qs;
  const tq = theirs.filter((i) => fileOf(i) <= 3).length, tk = theirs.length - tq;
  const majorities = [];
  if (qs > tq) majorities.push('queenside');
  if (ks > tk) majorities.push('kingside');
  // outposts: squares in enemy half defended by own pawn, unreachable by enemy pawns
  const outposts = [];
  for (let r = 0; r < 8; r++) for (let f = 1; f < 7; f++) {
    const rel = c === 'w' ? r : 7 - r;
    if (rel < 3 || rel > 5) continue;
    const i = r * 8 + f;
    if (board[i] && board[i].t === 'p') continue;
    const defended = B.attackersOf(board, i, c).some((s) => board[s].t === 'p');
    if (!defended) continue;
    const challengeable = theirs.some((j) => Math.abs(fileOf(j) - f) === 1 && ahead(r, rankOf(j)));
    if (challengeable) continue;
    const occ = board[i] && board[i].c === c && ['n', 'b'].includes(board[i].t) ? `${B.LETTER[board[i].t]}` : null;
    outposts.push({ square: sqName(i), occupiedBy: occ, central: f >= 2 && f <= 5 });
  }
  outposts.sort((a, b) => (b.central - a.central) || (!!b.occupiedBy - !!a.occupiedBy));
  return { count: mine.length, isolated, doubled, passed, backward, islands, majorities, outposts: outposts.slice(0, 4) };
}

function fileStatus(board) {
  const open = [], semiW = [], semiB = [];
  for (let f = 0; f < 8; f++) {
    let w = 0, b = 0;
    for (let r = 0; r < 8; r++) {
      const p = board[r * 8 + f];
      if (p && p.t === 'p') p.c === 'w' ? w++ : b++;
    }
    if (!w && !b) open.push(FILES[f]);
    else if (!w) semiW.push(FILES[f]); // semi-open for White (only black pawns)
    else if (!b) semiB.push(FILES[f]);
  }
  return { open, semiOpen: { w: semiW, b: semiB } };
}

function kingSafety(board, c, pos, f) {
  const o = other(c);
  const k = B.kingSquare(board, c);
  if (k < 0) return null;
  const kf = fileOf(k), kr = rankOf(k);
  const home = c === 'w' ? 0 : 7, dir = c === 'w' ? 1 : -1;
  const castledSide = kr === home && kf >= 6 ? 'kingside' : kr === home && kf <= 2 ? 'queenside' : null;
  const rights = (c === 'w' ? pos.castling.replace(/[kq]/g, '') : pos.castling.replace(/[KQ]/g, '')).replace('-', '');
  const shieldFiles = [kf - 1, kf, kf + 1].filter((x) => x >= 0 && x < 8);
  let shield = 0; const missing = [];
  for (const x of shieldFiles) {
    const has = [1, 2].some((d) => {
      const r = kr + d * dir;
      const p = r >= 0 && r < 8 ? board[r * 8 + x] : null;
      return p && p.t === 'p' && p.c === c;
    });
    if (has) shield++; else missing.push(FILES[x]);
  }
  const openNear = shieldFiles.map((x) => FILES[x]).filter((fl) => f.files.open.includes(fl) || f.files.semiOpen[c].includes(fl));
  const zone = new Set();
  for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 2; dr++) {
    const nf = kf + df, nr = kr + dr * dir;
    if (B.onBoard(nf, nr)) zone.add(nr * 8 + nf);
  }
  const weights = { q: 4, r: 3, b: 2, n: 2, p: 1, k: 0 };
  const attackers = new Set();
  let pressure = 0;
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.c !== o) continue;
    const hits = B.attacksFrom(board, i).filter((j) => zone.has(j)).length;
    if (hits) { attackers.add(i); pressure += weights[p.t] * Math.min(hits, 3); }
  }
  const inCenter = !castledSide && (kf >= 2 && kf <= 5) && f.phase !== 'endgame';
  return {
    square: sqName(k), castled: castledSide, castlingRights: rights || 'none', shieldPawns: shield, shieldMissing: missing,
    openFilesNear: openNear, attackers: [...attackers].map((i) => B.describePiece(board, i)), pressure, inCenter,
  };
}

function activity(board, c, f) {
  const o = other(c);
  const oppPawnAtt = new Set();
  for (let i = 0; i < 64; i++) if (board[i] && board[i].c === o && board[i].t === 'p') B.attacksFrom(board, i).forEach((j) => oppPawnAtt.add(j));
  const pieces = [];
  let total = 0;
  const rooks = [];
  const seventh = c === 'w' ? 6 : 1;
  const notes = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || p.c !== c || p.t === 'p' || p.t === 'k') continue;
    const att = B.attacksFrom(board, i);
    const mob = att.filter((j) => !(board[j] && board[j].c === c) && !oppPawnAtt.has(j)).length;
    total += mob;
    const label = B.describePiece(board, i);
    pieces.push({ piece: label, mobility: mob });
    if (p.t === 'r') {
      rooks.push(i);
      const fl = FILES[fileOf(i)];
      if (f.files.open.includes(fl)) notes.push(`${label} on the open ${fl}-file`);
      else if (f.files.semiOpen[c].includes(fl)) notes.push(`${label} on the semi-open ${fl}-file`);
      if (rankOf(i) === seventh) notes.push(`${label} on the 7th rank`);
    }
    if (p.t === 'n' && (fileOf(i) === 0 || fileOf(i) === 7)) notes.push(`${label} on the rim`);
    if (p.t === 'b') {
      const light = B.isLight(i);
      let same = 0, centralFixed = 0;
      for (let j = 0; j < 64; j++) {
        const q = board[j];
        if (q && q.c === c && q.t === 'p' && B.isLight(j) === light) {
          same++;
          const fwd = j + (c === 'w' ? 8 : -8);
          if ([2, 3, 4, 5].includes(fileOf(j)) && board[fwd]) centralFixed++;
        }
      }
      if (same >= 5 && centralFixed >= 2) notes.push(`${label} is a bad bishop (${same} own pawns on its color, ${centralFixed} central ones fixed)`);
    }
    const isStart = (MINOR_START[c][p.t] || []).includes(sqName(i));
    if (mob <= 1 && !isStart && f.phase !== 'opening') notes.push(`${label} is restricted (${mob} safe square${mob === 1 ? '' : 's'})`);
  }
  if (rooks.length === 2 && B.attacksFrom(board, rooks[0]).includes(rooks[1])) notes.push('rooks are connected');
  for (const op of f.pawns[c].outposts) if (op.occupiedBy) notes.push(`${op.occupiedBy}${op.square} sits on an outpost`);
  return { mobility: total, pieces, notes };
}

function centerControl(board) {
  const out = { w: 0, b: 0 };
  for (const s of ['d4', 'e4', 'd5', 'e5']) {
    const i = B.idx(s);
    out.w += B.attackersOf(board, i, 'w').length + (board[i] && board[i].c === 'w' && board[i].t === 'p' ? 1 : 0);
    out.b += B.attackersOf(board, i, 'b').length + (board[i] && board[i].c === 'b' && board[i].t === 'p' ? 1 : 0);
  }
  return out;
}

// Legal-move aware tactical scan for the side to move, plus a null-move scan for the
// opponent's standing threats.
function tactics(fen, board, pos) {
  const out = { forSideToMove: scanSide(fen), threatsAgainstSideToMove: null };
  out.hanging = { w: B.hangingPieces(board, 'w'), b: B.hangingPieces(board, 'b') };
  out.pins = { w: B.pinsAgainst(board, 'w'), b: B.pinsAgainst(board, 'b') };
  out.backRank = { w: backRankWeak(board, 'w'), b: backRankWeak(board, 'b') };
  const nf = B.nullMoveFen(fen);
  if (nf) out.threatsAgainstSideToMove = scanSide(nf);
  out.inCheck = !nf;
  return out;
}

export function scanSide(fen) {
  let chess;
  try { chess = new Chess(fen); } catch { return null; }
  const pos = B.parseFen(fen);
  const me = pos.turn, opp = other(me);
  const moves = chess.moves({ verbose: true });
  const mates = [], checks = [], winningCaptures = [], forks = [];
  for (const m of moves) {
    if (m.san.endsWith('#')) mates.push(m.san);
    else if (m.san.endsWith('+')) checks.push(m.san);
    const after = B.parseFen(m.after);
    const to = B.idx(m.to);
    const moverVal = VALUES[m.promotion || m.piece];
    const lost = B.see(after.board, to, opp); // what the opponent wins back on that square
    if (m.captured) {
      const net = VALUES[m.captured] - Math.max(0, lost);
      if (net >= 1) winningCaptures.push({ san: m.san, net });
    }
    const targets = B.attacksFrom(after.board, to).filter((j) => after.board[j] && after.board[j].c === opp)
      .map((j) => ({ i: j, p: after.board[j], defended: B.attackersOf(after.board, j, opp).length > 0 }))
      .filter((t) => t.p.t === 'k' || VALUES[t.p.t] > moverVal || !t.defended);
    if (targets.length >= 2 && lost <= 0) {
      if (targets.some((t) => t.p.t !== 'k' && VALUES[t.p.t] >= 3)) {
        forks.push({ san: m.san, targets: targets.map((t) => `${B.LETTER[t.p.t] || ''}${sqName(t.i)}`) });
      }
    }
  }
  winningCaptures.sort((a, b) => b.net - a.net);
  return { side: me, legalMoves: moves.length, mates, checks: checks.slice(0, 8), winningCaptures: winningCaptures.slice(0, 5), forks: forks.slice(0, 5) };
}

function backRankWeak(board, c) {
  const k = B.kingSquare(board, c);
  if (k < 0) return false;
  const home = c === 'w' ? 0 : 7;
  if (rankOf(k) !== home) return false;
  const o = other(c);
  const hasHeavy = board.some((p) => p && p.c === o && (p.t === 'r' || p.t === 'q'));
  if (!hasHeavy) return false;
  const dir = c === 'w' ? 1 : -1;
  for (let df = -1; df <= 1; df++) {
    const nf = fileOf(k) + df, nr = home + dir;
    if (!B.onBoard(nf, nr)) continue;
    const j = nr * 8 + nf;
    if (!board[j] && !B.attackersOf(board, j, o).length) return false; // has luft
  }
  return true;
}

// ---------- Natural-language summary ("salient facts") ----------
export function summarizeFeatures(f) {
  const lines = [];
  const m = f.material;
  const matTxt = m.diff === 0 ? `Material is level (${m.points.w}-${m.points.b})` :
    `${m.diff > 0 ? 'White' : 'Black'} is up ${Math.abs(m.diff)} point${Math.abs(m.diff) === 1 ? '' : 's'} of material (${m.points.w}-${m.points.b})`;
  lines.push(`${matTxt}. Phase: ${f.phase}.${m.imbalances.length ? ' Imbalances: ' + m.imbalances.join('; ') + '.' : ''}`);
  for (const c of ['w', 'b']) {
    const k = f.king[c];
    if (!k) continue;
    const bits = [];
    bits.push(k.castled ? `castled ${k.castled} (${k.square})` : `king on ${k.square}, not castled (rights: ${k.castlingRights})`);
    if (k.shieldMissing.length && k.castled) bits.push(`pawn shield missing on ${k.shieldMissing.join(',')}-file`);
    if (k.openFilesNear.length) bits.push(`open/semi-open files near king: ${k.openFilesNear.join(',')}`);
    if (k.pressure >= 6) bits.push(`under pressure from ${k.attackers.join(', ')}`);
    if (k.inCenter && f.phase === 'middlegame') bits.push('king still in the center');
    lines.push(`${C[c]} king safety: ${bits.join('; ')}.`);
  }
  for (const c of ['w', 'b']) {
    const p = f.pawns[c];
    const bits = [];
    if (p.passed.length) bits.push('passed ' + p.passed.map((x) => `${x.square}${x.protected ? ' (protected)' : ''}`).join(', '));
    if (p.isolated.length) bits.push('isolated ' + p.isolated.join(', '));
    if (p.doubled.length) bits.push('doubled on ' + p.doubled.join(', ') + '-file');
    if (p.backward.length) bits.push('backward ' + p.backward.join(', '));
    if (p.islands >= 3) bits.push(`${p.islands} pawn islands`);
    if (p.majorities.length) bits.push(`${p.majorities.join(' & ')} majority`);
    const ops = p.outposts.filter((o) => !o.occupiedBy && o.central).map((o) => o.square);
    if (ops.length) bits.push(`potential outposts ${ops.join(', ')}`);
    if (bits.length) lines.push(`${C[c]} pawns: ${bits.join('; ')}.`);
  }
  if (f.files.open.length) lines.push(`Open files: ${f.files.open.join(', ')}.`);
  for (const c of ['w', 'b']) {
    const a = f.activity[c];
    const undev = f.undeveloped[c];
    const bits = [`mobility ${a.mobility}`];
    if (undev.length && f.fullmove >= 4) bits.push(`undeveloped: ${undev.join(', ')}`);
    bits.push(...a.notes);
    lines.push(`${C[c]} pieces: ${bits.join('; ')}.`);
  }
  lines.push(`Center control (attacks+pawns on d4/e4/d5/e5): White ${f.center.w}, Black ${f.center.b}.`);
  const t = f.tactics;
  for (const c of ['w', 'b']) {
    if (t.hanging[c].length) lines.push(`${C[c]} pieces en prise (static exchange): ${t.hanging[c].map((h) => `${B.LETTER[h.piece] || ''}${h.square} (loses ~${h.seeGain})`).join(', ')}.`);
    for (const pin of t.pins[c]) lines.push(`Pin: ${C[c]} ${NAMES[pin.pinnedPiece]} on ${pin.pinned} is ${pin.absolute ? 'absolutely ' : ''}pinned to the ${NAMES[pin.toPiece]} on ${pin.to} by the ${NAMES[pin.pinnerPiece]} on ${pin.pinner}.`);
    if (t.backRank[c]) lines.push(`${C[c]} has a back-rank weakness (no luft).`);
  }
  const s = t.forSideToMove;
  if (s) {
    const who = C[s.side];
    if (s.mates.length) lines.push(`${who} (to move) has mate in one: ${s.mates.join(', ')}.`);
    if (s.winningCaptures.length) lines.push(`${who} (to move) static winning captures: ${s.winningCaptures.map((w) => `${w.san} (+${w.net})`).join(', ')}.`);
    if (s.forks.length) lines.push(`${who} (to move) fork ideas: ${s.forks.map((x) => `${x.san} hits ${x.targets.join('+')}`).join('; ')}.`);
  }
  const th = t.threatsAgainstSideToMove;
  if (th) {
    const who = C[th.side];
    if (th.mates.length) lines.push(`THREAT: if it were ${who}'s move, ${who} would mate with ${th.mates.join(', ')}.`);
    if (th.winningCaptures.length) lines.push(`Standing threats by ${who} (if given a free move): ${th.winningCaptures.map((w) => `${w.san} (+${w.net})`).join(', ')}.`);
    if (th.forks.length) lines.push(`${who} fork threats: ${th.forks.map((x) => `${x.san} hits ${x.targets.join('+')}`).join('; ')}.`);
  }
  if (t.inCheck) lines.push(`${C[f.turn]} is in check.`);
  return lines;
}
