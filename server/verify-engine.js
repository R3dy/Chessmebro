// Engine-verdict claims (issue #34): "Re1 check ... it's the best move on the board", "your best move was Nd2",
// "the engine's top choice", and evaluation claims ("I'm winning", "you're lost", "it's equal").
// They are checked against the engine data the caller puts in the verify context:
//   engine: {
//     positions: [{ fen, top: [san], played: san|null, only: true|false|null }],  // `top`: the engine's best move(s)
//     evalVoss: cp|null,        // engine evaluation of the position now, from Voss's side
//     subject: san|null,        // the move a "best move" claim with no move named is about (the move just played)
//     subjectOwner: 'your'|'my' // whose move that is, from Voss's side
//   }
// A claim whose move or side cannot be pinned down is not checked; it is listed as unchecked instead.
import { Chess } from 'chess.js';
import { assertedRank } from './verify-choices.js';
import { NW } from './numwords.js';
import { extractSanTokens } from './chess/motifs.js';

const norm = (s) => String(s || '').replace(/[+#!?]/g, '');

// Engine verdicts for the verify context. From Voss's candidate list (one search: moves within 10 cp of the top count
// as best) ...
export function enginePosFromCands(fen, cands, played) {
  if (!fen || !cands?.length) return null;
  const sorted = [...cands].filter((c) => typeof c.cp === 'number').sort((a, b) => b.cp - a.cp);
  if (!sorted.length) return null;
  const top = sorted.filter((c) => c.cp >= sorted[0].cp - 10).map((c) => c.san);
  return { fen, top, played: played || null, only: sorted.length > 1 ? sorted[0].cp - sorted[1].cp >= 100 : null };
}
// ... and from the analysis of the player's move: the engine's top choice, plus the move played when it is the top
// choice or ties with it (within 10 cp) in the final grade: the deep re-grade, or two equal mate scores. A grade
// from before the re-grade is never enough (19.Re1+, issue #34; 22.Nc4, 27.Qe2, 17.f4, 32.Rb1 at c64b42f, 33-55 cp).
export function enginePosFromHuman(a) {
  if (!a?.fenBefore || !a.bestSan) return null;
  const bothMate = a.bestCpHuman <= -9000 && a.playedCpHuman <= -9000;
  // Loss is capped in lost positions. A displayed zero cannot turn a
  // newly allowed forced mate into a tie with a non-mate alternative.
  const allowedMate = a.bestCpHuman > -9000 && a.playedCpHuman <= -9000;
  const tie = !allowedMate && a.cpLoss <= 10 && (a.refined || bothMate);
  return { fen: a.fenBefore, top: [a.bestSan, ...((a.isBest || tie) && norm(a.san) !== norm(a.bestSan) ? [a.san] : [])], played: a.san,
    only: typeof a.onlyMoveGap === 'number' ? a.onlyMoveGap >= 0.1 : null };
}

// Older compact saves retain the leader and the capped loss but omit
// the re-grade and mate inputs. In that case absence from the top list
// cannot establish a negative best-move claim. First choice is independent.
export function recordedRank(g, exact) {
  if (!g?.fenBefore || typeof g.bestSan !== 'string' || !legalIn(g.fenBefore, g.bestSan)) return null;
  const leader = norm(g.bestSan);
  const first = leader === norm(g.san);
  if (exact || first) return { leader, matches: first };
  if (g.isBest === true) return { leader, matches: true };
  if (!Number.isFinite(g.cpLoss) || g.cpLoss < 0 || g.cpLoss > 3000) return null;
  if (g.cpLoss > 10) return { leader, matches: false };
  if (!Number.isFinite(g.bestCpHuman) || !Number.isFinite(g.playedCpHuman)) return null;
  // A forced mate against the mover resolves the tie rule even when
  // refinement wasn't recorded. Otherwise require an explicit grade.
  if (g.playedCpHuman > -9000 && typeof g.refined !== 'boolean') return null;
  return { leader, matches: enginePosFromHuman(g).top.length > 1 };
}

// "the best move", "your strongest reply", "the engine's top choice", "Best move,"
const BEST_RE = /\b(?:(?:the|your|my|his|their|its|a|our)\s+)?(?:(?:very|single|clear|objectively|engine's|computer's|stockfish's)\s+)*(?:(best|strongest|top|first[- ]choice)\s+(?:engine\s+)?(?:move|choice|reply|response|option|answer|try|defen[cs]e)\b(?!s)|(engine[- ](?:best|approved|top|perfect))\b|(?<=engine's\s+)(choice|pick|favou?rite|move)\b)/gi;
const SKIP_BEFORE = /\b(?:if|whether|find|look(?:ing)?\s+for|search(?:ing)?\s+for|what(?:'s|\s+is|\s+was)?|which|try(?:ing)?\s+to|need(?:ed|s)?\s+to|hunt(?:ing)?\s+for)\s+(?:\S+\s+){0,2}$/i;
const NEG_BEFORE = /(?:\bnot|n't|\bnever|\bhardly|\bfar\s+from)\s+(?:\S+\s+){0,2}$/i;

function legalIn(fen, san) {
  try { return new Chess(fen).moves().some((m) => norm(m) === norm(san)); } catch { return false; }
}

function bestClaims(text, engine, covered) {
  const out = [], unchecked = [];
  // moves named in the sentence, with where they are (pawn moves look like squares: kept only if legal somewhere)
  let from = 0;
  const tokens = extractSanTokens(text).map((t) => { const at = text.indexOf(t.raw, from); from = at + t.raw.length; return { ...t, at }; })
    .filter((t) => !t.bareSquare || engine.positions.some((p) => legalIn(p.fen, t.token)));
  for (const m of text.matchAll(BEST_RE)) {
    if (covered(m)) continue;
    const lead = text.slice(0, m.index);
    if (SKIP_BEFORE.test(lead) || !assertedRank(text, m.index)) { unchecked.push({ text: m[0], kind: 'best move', why: 'not an assertion' }); continue; }
    // the move the claim is about: "best move was Nd2" / "best move: Nd2"; "it's / that's the best move" and a
    // sentence that opens with "Best move," are about the move just played; otherwise a move named earlier
    const after = /^\s*(?:(?:was|is|would\s+(?:have\s+)?been|here\s+(?:was|is))\s+|[:,—–-]\s*)(?:\d+\.(?:\.\.)?)?([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?|O-O(?:-O)?)[+#]?\b/.exec(text.slice(m.index + m[0].length));
    const before = tokens.filter((t) => t.at >= 0 && t.at < m.index).at(-1);
    const pronoun = /\b(?:it|that|this)(?:'s|\s+is|\s+was)\s+(?:also\s+|really\s+|actually\s+|easily\s+|not\s+|even\s+)?$|\bcall(?:s|ed|ing)?\s+it\s+$|\b(?:found|finding|played|playing)\s+$/i.test(lead);
    const opens = /^\s*$|[:;—–]\s*$/.test(lead);
    // the move just played is the subject only when the possessive fits it ("your best move" in a reaction is the
    // player's move; "my best move" there is not)
    const owner = /^(my|our|your|his|their)\b/i.exec(m[0])?.[1]?.toLowerCase();
    // A stated preference is independent of the ordered engine list.
    if (owner && /\btop choice$/i.test(m[0])) {
      unchecked.push({ text: m[0], kind: 'best move', why: 'personal preference' });
      continue;
    }
    const subject = engine.subject && (!owner || owner === engine.subjectOwner) ? engine.subject : null;
    let san = after?.[1] || ((pronoun || opens) && subject) || before?.token || (!tokens.length && subject) || null;
    if (!san) { unchecked.push({ text: m[0], kind: 'best move', why: 'no move named' }); continue; }
    const exact = /\b(?:top|first[- ]choice)\b/i.test(m[0]);
    // The fallback also runs without history. A numbered nomination
    // still fixes the active color and fullmove number in the FEN.
    const named = after ? tokens.find(t => t.at >= m.index + m[0].length) :
      (pronoun || opens) && subject ? null : before;
    const date = named?.numbered && /^(\d+)\.(\.\.)?/.exec(named.raw);
    const where = engine.positions.filter(p => {
      if (date) {
        const [, color, , , , number] = p.fen.split(' ');
        if (color !== (date[2] ? 'b' : 'w') || +number !== +date[1]) return false;
      }
      return (exact || p.top?.length) && legalIn(p.fen, san);
    });
    if (!where.length || !where.some(p => p.top?.[0])) { unchecked.push({ text: `${san} … ${m[0]}`, kind: 'best move', why: 'no engine verdict for that position' }); continue; }
    const neg = NEG_BEFORE.test(lead.slice(-30));
    // A near tie may count as best but never establishes first place.
    // The dated checker owns exact positions. Without one, don't borrow
    // first place from another board where the same option was legal.
    if (exact && where.length !== 1) {
      unchecked.push({ text: m[0], kind: 'best move', why: 'ambiguous ranking position' });
      continue;
    }
    const isBest = exact ? norm(where[0].top[0]) === norm(san)
      : where.some((p) => p.top.some((t) => norm(t) === norm(san)));
    const ok = neg ? !isBest : isBest;
    out.push({ token: `${san}: ${neg ? 'not ' : ''}${m[0].trim()}`.replace(/\s+/g, ' '), ok, via: ok ? 'engine verdict' : null, span: [m.index, m.index + m[0].length] });
  }
  return { out, unchecked };
}

// ---- evaluation claims ------------------------------------------------------------------------
const SIDE = "(i|i'm|i\\s+am|we|we're|you|you're|you\\s+are|white|black)";
const EVAL_RE = new RegExp(`\\b${SIDE}(?:'s|\\s+is|\\s+are|\\s+am)?\\s+((?:not\\s+|still\\s+|now\\s+|clearly\\s+|completely\\s+|totally\\s+|just\\s+|already\\s+|so\\s+|basically\\s+|objectively\\s+|the\\s+one\\s+)*)(winning|losing|lost|better|worse)\\b(?!\\s+(?:a|an|the|my|your|his|that|this|material|on|by|move|moves|piece|pieces|pawn|pawns|exchange|trade|game|games|it|one|line|plan|square))`, 'gi');
// A counted loss describes material, not an evaluation of the position.
const COUNTED_PIECES = new RegExp('^\\s+' + NW + '\\s+(?:knight|rook|bishop|queen|pawn|piece)s?\\b', 'i');
const EQUAL_RE = /\b(?:it's|it\s+is|this\s+is|that's|the\s+position(?:'s|\s+is|\s+feels|\s+looks)|we're|we\s+are|things\s+are|everything's|everything\s+is)\s+((?:not\s+|still\s+|now\s+|dead\s+|basically\s+|roughly\s+|about\s+|completely\s+|just\s+)*)(equal|level|even)\b(?!\s+(?:if|though|when|more|less|worse|better))/gi;
// "Still losing." / "Best move, still lost though." / "Still winning.": no subject; in Voss's mouth winning is him,
// losing / lost is the player
const BARE_RE = /(?:^|[,;:—–]\s*|\band\s+)(?:still|now|clearly|completely|just)\s+(winning|losing|lost)\b(?!\s+(?:a|an|the|my|your|his|its|that|this|material|on|by|some|any))/gi;
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
const LEVEL_BY_RE = /\b(level|equal|even|equality)\b[^.;:]{0,20}?\b(?:by|at|on|around|after)\s+move\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/gi;
const HYPO = /\b(?:if|when|whenever|once|unless|until|while|even\s+if|as\s+if|like)\s+(?:\S+\s+){0,2}$/i;

function evalClaims(text, engine, voss) {
  const out = [], unchecked = [];
  const cp = engine.evalVoss;
  const sideCp = (w) => {
    const s = w.toLowerCase();
    if (/^(i|i'm|i\s+am|we|we're)$/.test(s)) return cp;
    if (/^you/.test(s)) return -cp;
    if (!voss) return null;
    return (s === 'white') === (voss === 'w') ? cp : -cp;
  };
  for (const m of text.matchAll(EVAL_RE)) {
    if (HYPO.test(text.slice(0, m.index)) || COUNTED_PIECES.test(text.slice(m.index + m[0].length))) continue;
    if (cp == null) { unchecked.push({ text: m[0], kind: 'evaluation', why: 'no engine evaluation in context' }); continue; }
    const v = sideCp(m[1]);
    if (v == null) { unchecked.push({ text: m[0], kind: 'evaluation', why: 'side unclear' }); continue; }
    const word = m[3].toLowerCase(), neg = /\bnot\b/i.test(m[2]);
    const holds = { winning: v >= 150, better: v >= 40, losing: v <= -150, lost: v <= -300, worse: v <= -40 }[word];
    const ok = neg ? !holds : holds;
    out.push({ token: m[0].trim(), ok, via: ok ? 'engine evaluation' : null, span: [m.index, m.index + m[0].length] });
  }
  for (const m of text.matchAll(BARE_RE)) {
    if (HYPO.test(text.slice(0, m.index)) || COUNTED_PIECES.test(text.slice(m.index + m[0].length))) continue;
    if (cp == null) { unchecked.push({ text: m[0].replace(/^[,;:—–\s]+/, ''), kind: 'evaluation', why: 'no engine evaluation in context' }); continue; }
    const word = m[1].toLowerCase();
    const holds = word === 'winning' ? cp >= 150 : word === 'losing' ? -cp <= -150 : -cp <= -300;
    out.push({ token: m[0].replace(/^[,;:—–\s]+/, '').trim(), ok: holds, via: holds ? 'engine evaluation' : null, span: [m.index, m.index + m[0].length] });
  }
  for (const m of text.matchAll(EQUAL_RE)) {
    if (HYPO.test(text.slice(0, m.index))) continue;
    if (cp == null) { unchecked.push({ text: m[0], kind: 'evaluation', why: 'no engine evaluation in context' }); continue; }
    const holds = Math.abs(cp) <= 80, neg = /\bnot\b/i.test(m[1]);
    const ok = neg ? !holds : holds;
    out.push({ token: m[0].trim(), ok, via: ok ? 'engine evaluation' : null, span: [m.index, m.index + m[0].length] });
  }
  // "you dragged it back to level by move twelve": the evaluation at that move, from the recorded trajectory
  for (const m of text.matchAll(LEVEL_BY_RE)) {
    const n = WORDNUM[m[2].toLowerCase()] ?? Number(m[2]);
    const at = (engine.evals || []).filter((e) => e.label && Number(e.label.match(/^(\d+)/)?.[1]) === n);
    if (!at.length) { unchecked.push({ text: m[0], kind: 'evaluation', why: 'no evaluation recorded for that move' }); continue; }
    const ok = at.some((e) => Math.abs(e.cpVoss) <= 80);
    out.push({ token: m[0].trim(), ok, via: ok ? 'engine evaluation' : null, span: [m.index, m.index + m[0].length] });
  }
  return { out, unchecked };
}

export function verifyEngineClaims(sentence, { engine = null, voss = null, checks = [] } = {}) {
  // An exact rank already checked on the cited turn takes precedence
  // over this broader search, which also permits near ties.
  const covered = m => checks.some(c => c.kind === 'consequence' && c.span &&
    c.span[0] >= m.index && c.span[1] === m.index + m[0].length);
  const text = String(sentence).replace(/[’]/g, "'");
  const checked = [], bad = [], unchecked = [];
  if (!engine) {
    for (const m of text.matchAll(BEST_RE)) if (!covered(m)) unchecked.push({ text: m[0], kind: 'best move', why: 'no engine verdict in context' });
    for (const m of [...text.matchAll(EVAL_RE), ...text.matchAll(EQUAL_RE), ...text.matchAll(BARE_RE)]) unchecked.push({ text: m[0].trim(), kind: 'evaluation', why: 'no engine evaluation in context' });
    return { checked, bad, unchecked };
  }
  engine = { ...engine, positions: (engine.positions || []).filter(Boolean) };
  const b = bestClaims(text, engine, covered), e = evalClaims(text, engine, voss);
  for (const r of [...b.out, ...e.out]) { checked.push(r); if (!r.ok) bad.push(r.token); }
  unchecked.push(...b.unchecked, ...e.unchecked);
  return { checked, bad, unchecked };
}
