// Pure HTML renderers for the inspector, the post-game review and the scouting report.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CLASS_LABEL = { brilliant: 'Brilliant', great: 'Great move', best: 'Best', good: 'Good', okay: 'Okay', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };
const pawns = (cp, mate) => (mate != null && mate !== 0 ? `#${mate}` : `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(2)}`);
const ms = (v) => (v == null ? '—' : `${(v / 1000).toFixed(2)} s`);
const kv = (rows) => `<div class="kv">${rows.filter(Boolean).map(([k, v]) => `<div class="k">${esc(k)}</div><div>${v}</div>`).join('')}</div>`;
const ul = (items) => (items?.length ? `<ul class="tight">${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<p class="note">none</p>');
const pill = (text, cls = '') => `<span class="pill ${cls}">${esc(text)}</span>`;
const arrow = (fen, san, brush = 'paleBlue') => `data-arrow="${esc(`${fen}|${san}|${brush}`)}"`;

// Squares named in free text ("pressure on f7", "Nd4 jump") so the board can ring them.
export const squaresIn = (text) => [...new Set(String(text ?? '').match(/(?<![a-h1-8])[a-h][1-8](?![0-9])/g) || [])];
const orient = (S) => (S?.game?.humanColor === 'b' ? 'black' : 'white');
const legend = (items) => `<div class="legend">${items.filter(Boolean).map(([b, t]) => `<span><i class="sw ${b}"></i>${esc(t)}</span>`).join('')}</div>`;
// An annotated board: arrows and rings are drawn permanently (mounted by teachboard.js), so nothing needs hover.
export function teachBoard({ fen, orientation, arrows = [], circles = [], last, caption = '', keys = [], tone = '' }) {
  if (!fen) return '';
  const spec = { fen, orientation, arrows: arrows.filter((a) => a?.san), circles, last };
  return `<figure class="teach-board ${tone}"><div class="tb" data-board="${esc(JSON.stringify(spec))}"></div>
  <figcaption>${keys.length ? legend(keys) : ''}${caption}</figcaption></figure>`;
}
const ring = (text, brush = 'yellow', skip = []) => squaresIn(text).filter((sq) => !skip.includes(sq)).map((sq) => ({ sq, brush }));

const STATUS_PILL = {
  expected: ['as expected', 'info'], hoped: ['the reply I hoped for', 'ok'], concerned: ['the reply I worried about', 'warn'],
  surprise: ['not predicted', 'bad'], none: ['no prediction', ''],
};

export function renderInspector(tab, S, ply) {
  const d = S.decisions.find((x) => x.ply === ply);
  if (tab === 'latency') return latencyTab(S);
  if (tab === 'player') return '<p class="note"><span class="spinner"></span>Loading the player model…</p>';
  if (!d) {
    if (tab === 'theirmove') {
      const last = Object.values(S.humanMoves).at(-1);
      return last ? humanMoveTab(last, S) : '<p class="note">No moves analysed yet.</p>';
    }
    return '<p class="note">No decision recorded yet. Make a move (or let Voss open) and his full decision record will appear here.</p>';
  }
  if (tab === 'decision') return decisionTab(d, S);
  if (tab === 'intent') return intentTab(d, S);
  if (tab === 'theirmove') {
    const h = S.humanMoves[d.ply - 1];
    return h ? humanMoveTab(h, S) : '<p class="note">This decision was not a reply to one of your moves (game start or custom position).</p>';
  }
  if (tab === 'position') return positionTab(d);
  if (tab === 'verify') return verifyTab(d, S);
  return '';
}

function decisionTab(d, S) {
  const a = d.assessment;
  const m = d.llmMeta;
  const prev = S.humanMoves?.[d.ply - 1];
  const others = d.candidates.filter((c) => c.san !== d.san && c.playable && c.san !== d.engineBest).slice(0, 3);
  const deviated = d.deviatedFromEngine && d.engineBest && d.engineBest !== d.san;
  const rings = ring(d.rationale, 'yellow');
  const moveBoard = teachBoard({
    fen: d.fenBefore, orientation: orient(S), last: prev?.uci ? { uci: prev.uci } : undefined,
    arrows: [...others.map((c) => ({ san: c.san, brush: 'paleBlue' })), deviated ? { san: d.engineBest, brush: 'blue' } : null, { san: d.san, brush: 'green' }],
    circles: rings,
    keys: [['green', `played ${d.san}`], deviated ? ['blue', `engine #1 ${d.engineBest}`] : null, others.length ? ['paleBlue', 'also considered'] : null,
      rings.length ? ['yellow', 'squares in his rationale'] : null, prev ? ['violet', `your last move ${prev.san}`] : null],
    caption: `<p><b>Why ${esc(d.san)}?</b> ${esc(d.rationale)}</p>`,
  });
  // Records written before issue #25's cost pass carry the LLM's assessment, key characteristics and candidate notes.
  const llmNotes = d.candidates.some((c) => c.llm);
  const cands = d.candidates.map((c) => `<tr class="${c.san === d.san ? 'chosen' : ''}" ${arrow(d.fenBefore, c.san, c.san === d.san ? 'green' : 'paleBlue')}>
    <td><b>${esc(c.san)}</b>${c.san === d.engineBest ? ' <span class="pill info">engine #1</span>' : ''}${c.san === d.san ? ' <span class="pill ok">played</span>' : ''}</td>
    <td class="mono">${pawns(c.cp, c.mate)}</td>
    <td>${c.playable ? pill('playable', 'ok') : pill(c.why || 'rejected', 'bad')}</td>
    ${llmNotes ? `<td>${c.llm ? `${esc(c.llm.strategic)}<br><span class="note">${esc(c.llm.tactical)}</span>` : '<span class="note">not discussed</span>'}</td>` : ''}
    <td class="mono">${esc(c.line)}${c.notes?.length ? `<div class="note">${c.notes.map(esc).join('; ')}</div>` : ''}</td></tr>`).join('');
  return `
  <h4>The move</h4>
  ${kv([
    ['Played', `<b>${esc(d.label)}</b> ${!d.deviatedFromEngine ? pill('engine #1', 'info')
      : d.candidates.some((c) => c.san === d.engineBest && c.unseen) ? pill(`missed engine #1 ${d.engineBest}`, 'warn')
      : pill(`chose over engine #1 ${d.engineBest}`, 'warn')}`],
    d.strength ? ['Playing strength', esc({ club: 'Club', master: 'Master', gm: 'Grandmaster', engine: 'Engine' }[d.strength] || d.strength)] : null,
    ['Eval after (Voss POV)', `<span class="mono">${pawns(d.evalCp, d.evalMate)}</span> at depth ${d.engineDepth}`],
    ['Rationale', esc(d.rationale)],
    d.error ? ['LLM error', `<span class="pill bad">${esc(d.error)}</span>`] : null,
  ])}
  ${moveBoard}
  ${a ? `<h4>Assessment (method steps 1–6)</h4>
  ${kv([
    ['What changed', esc(a.what_changed)], ['Expected?', esc(a.expected)], ['Their idea', esc(a.their_idea)],
    ['Idea sound?', `${pill(a.idea_sound)} ${esc(a.soundness_reason)}`], ['Opportunities / weaknesses', esc(a.opportunities_and_weaknesses)],
    ['Plan impact', `${pill(a.plan_impact)} ${esc(a.plan_impact_reason)}`],
  ])}` : ''}
  ${d.keyCharacteristics?.length ? `<h4>Key characteristics (step 7)</h4>${ul(d.keyCharacteristics.map(esc))}` : ''}
  <h4>Candidates (steps 8–10)</h4>
  <table class="cands"><tr><th>Move</th><th>Eval</th><th>Status</th>${llmNotes ? '<th>LLM: strategic / tactical</th>' : ''}<th>Verified line</th></tr>${cands}</table>
  ${d.llmCandidatesOutsideList?.length ? `<p class="note">LLM also mentioned (not engine-verified, ignored): ${d.llmCandidatesOutsideList.map(esc).join(', ')}</p>` : ''}
  <h4>Teaching opportunity (step 12)</h4>
  ${d.lesson?.teach ? kv([['Concept', esc(d.lesson.concept)], ['Category', pill(d.lesson.category)], ['Takeaway', esc(d.lesson.takeaway)]]) : '<p class="note">No lesson this move (most moves do not deserve one).</p>'}
  <h4>Spoken commentary (after fact-check)</h4><p>${esc(d.commentary) || '<span class="note">silent</span>'}</p>
  <h4>LLM call</h4>
  ${m ? kv([['Provider / model', esc(`${m.provider} · ${m.model}`)], ['Time to first token', ms(m.ttftMs)], ['Total', ms(m.totalMs)],
    ['Tokens', `${m.inputTokens ?? '?'} in · ${m.outputTokens ?? '?'} out${m.cacheRead ? ` · ${m.cacheRead} cached` : ''}`]]) : '<p class="note">none</p>'}
  <h4>Validation issues</h4>${ul((d.issues || []).map(esc))}`;
}

function intentTab(d, S) {
  const i = d.intent;
  const p = i.predictions;
  const list = (arr, brush) => (arr?.length ? arr.map((x) => `<span ${arrow(i.fenAfter, x.move, brush)}><b>${esc(x.move)}</b> <span class="note">${esc(x.why)}</span></span>`).join('<br>') : '<span class="note">—</span>');
  const reply = S.humanMoves[d.ply + 1];
  let outcome = '<p class="note">You have not replied yet. These predictions are already saved on the server; your reply will be scored against them.</p>';
  if (reply) {
    const st = STATUS_PILL[reply.prediction?.status] || STATUS_PILL.none;
    outcome = kv([['You played', `<b>${esc(reply.label)}</b> ${pill(st[0], st[1])}`], ['Graded', `${esc(CLASS_LABEL[reply.classification])} (${reply.cpLoss} cp)`]]);
  }
  const objs = (S.objectives || []).map((o) => `<div class="obj"><b>${esc(o.id)}</b> ${pill(o.status, o.status === 'achieved' ? 'ok' : o.status === 'abandoned' ? 'bad' : 'info')} ${esc(o.text)}
    <div class="hist">${o.history.map((h) => `${esc(h.label)}: ${esc(h.status)}${h.note ? ` — ${esc(h.note)}` : ''}`).join('<br>')}</div>
    ${o.linkedMoves?.length ? `<div class="hist">moves that served it: ${o.linkedMoves.map(esc).join(', ')}</div>` : ''}</div>`).join('');
  const base = { fen: i.fenAfter, orientation: orient(S), last: d.fenBefore ? { fen: d.fenBefore, san: d.san } : undefined };
  const spot = (x, brush, title, tone, verdict) => teachBoard({
    ...base, tone, arrows: [{ san: x.move, brush }], circles: ring(x.why, 'yellow'),
    keys: [[brush, `${title} ${x.move}`], squaresIn(x.why).length ? ['yellow', 'squares that matter'] : null, ['violet', `his move ${d.san}`]],
    caption: `<p><b class="tb-move ${tone}">${esc(x.move)}</b> ${esc(x.why)}</p>${engineNote(x, tone)}${verdict(x)}`,
  });
  const engineNote = (x, tone) => {
    const e = x.engine;
    if (!e) return chk ? '' : '<p class="note">Engine check pending…</p>';
    if (tone === 'hope') return `<p class="note">Engine check: costs you ${(e.loss / 100).toFixed(2)} pawns. <span class="mono">${esc(e.line)}</span></p>`;
    return `<p class="note">Engine check: ${e.best ? 'your best reply' : `within ${(e.loss / 100).toFixed(2)} pawns of your best reply`}. <span class="mono">${esc(e.line)}</span></p>`;
  };
  const chk = i.predictionCheck;
  const dropped = (chk?.rejected || []).map((x) => `${x.kind === 'worry' ? 'Worried about' : 'Hoped for'} <b>${esc(x.move)}</b> (“${esc(x.why)}”): the engine rates it ${(x.loss / 100).toFixed(2)} pawns worse than your best reply, so ${x.kind === 'worry' ? 'it was never a real danger to him' : 'it is not actually a mistake'}.`);
  const worryVerdict = (x) => (!reply ? '<p class="note">Your move. Can you see what he is afraid of?</p>'
    : reply.san === x.move ? `<p>${pill('you found it', 'ok')} You played the move he feared.</p>`
      : `<p>${pill(`you played ${reply.san}`, 'warn')} The move he feared was ${esc(x.move)}. Look at the board: why does it hurt him?</p>`);
  const hopeVerdict = (x) => (!reply ? '<p class="note">This is the reply he wants. Don\'t give it to him.</p>'
    : reply.san === x.move ? `<p>${pill('you fell for it', 'bad')} This was exactly what he hoped you would play.</p>`
      : `<p>${pill('avoided', 'ok')} You did not give him this one.</p>`);
  const worries = (p.worry || []).map((x) => spot(x, 'red', 'feared', 'worry', worryVerdict)).join('');
  const hopes = (p.hope || []).map((x) => spot(x, 'green', 'hoped', 'hope', hopeVerdict)).join('');
  const overview = teachBoard({
    ...base,
    arrows: [...(p.likely || []).map((x) => ({ san: x.move, brush: 'paleBlue' })), i.engineExpectedReply ? { san: i.engineExpectedReply, brush: 'grey' } : null,
      ...(p.hope || []).map((x) => ({ san: x.move, brush: 'green' })), ...(p.worry || []).map((x) => ({ san: x.move, brush: 'red' })),
      reply ? { san: reply.san, brush: 'yellow' } : null],
    keys: [p.likely?.length ? ['paleBlue', 'likely'] : null, i.engineExpectedReply ? ['grey', 'engine expects'] : null, p.hope?.length ? ['green', 'hoped for'] : null,
      p.worry?.length ? ['red', 'worried about'] : null, reply ? ['yellow', `you played ${reply.san}`] : null],
  });
  return `
  <h4>Recorded before your reply</h4>
  ${kv([['Recorded at', esc(new Date(i.recordedAt).toLocaleTimeString())], ['After', `<b>${esc(i.label)}</b>`]])}
  <h4>The move he hopes you won't play</h4>
  ${worries || '<p class="note">Voss recorded no reply he was worried about.</p>'}
  ${hopes ? `<h4>The reply he is hoping for</h4>${hopes}` : ''}
  ${dropped.length ? `<h4>Predictions the engine threw out</h4>${ul(dropped)}` : ''}
  <h4>Predictions</h4>
  ${overview}
  ${kv([['Likely', list(p.likely, 'paleBlue')], ['Hoped for', list(p.hope, 'green')], ['Worried about', list(p.worry, 'red')],
    ['Engine expects', i.engineExpectedReply ? `<span ${arrow(i.fenAfter, i.engineExpectedReply, 'paleGrey')}>${esc(i.engineExpectedReply)}</span>` : '—'],
    ['Opportunities developing', ul((p.developing || []).map(esc))], ['Plan invalidated if', ul((p.invalidated_if || []).map(esc))]])}
  <h4>What actually happened</h4>${outcome}
  <h4>Objectives (whole game)</h4>${objs || '<p class="note">none yet</p>'}`;
}

function humanMoveTab(h, S) {
  const st = STATUS_PILL[h.prediction?.status] || STATUS_PILL.none;
  const o = orient(S);
  const vossPrev = (S?.decisions || []).find((x) => x.ply === h.ply - 1);
  const good = ['brilliant', 'great', 'best', 'good'].includes(h.classification);
  const moveBoard = teachBoard({
    fen: h.fenBefore, orientation: o, last: vossPrev ? { fen: vossPrev.fenBefore, san: vossPrev.san } : undefined,
    arrows: [h.isBest ? null : { san: h.bestSan, brush: 'green' }, { san: h.san, brush: h.isBest ? 'green' : good ? 'blue' : 'yellow' }],
    keys: [[h.isBest ? 'green' : good ? 'blue' : 'yellow', `you played ${h.san}`], h.isBest ? null : ['green', `engine preferred ${h.bestSan}`], vossPrev ? ['violet', `his move ${vossPrev.san}`] : null],
    caption: `<p><span class="pill cls-${h.classification}">${esc(CLASS_LABEL[h.classification])}</span> ${h.isBest ? 'You found the engine\'s top move.' : `${h.cpLoss} cp worse than ${esc(h.bestSan)}: <span class="mono">${esc(h.bestLine)}</span>`}</p>`,
  });
  const flipped = h.fenAfter?.replace(/ [wb] /, (m) => (m === ' w ' ? ' b ' : ' w '));
  const ideaBoard = h.humanThreat ? teachBoard({
    fen: h.fenAfter, orientation: o, last: h.uci ? { uci: h.uci } : undefined,
    arrows: [{ fen: flipped, san: h.humanThreat.san, brush: 'blue' }],
    keys: [['blue', `your follow-up ${h.humanThreat.san}`], ['violet', `your move ${h.san}`]],
    caption: `<p><span class="mono">${esc(h.humanThreat.line)}</span> <span class="note">gain if allowed: ${h.humanThreat.gain} cp</span></p>`,
  }) : '';
  const replyBoard = h.aiReply ? teachBoard({
    fen: h.fenAfter, orientation: o, last: h.uci ? { uci: h.uci } : undefined, tone: 'worry',
    arrows: [{ san: h.aiReply.san, brush: 'red' }], circles: h.aiReply.captureSquare ? [{ sq: h.aiReply.captureSquare, brush: 'red' }] : [],
    keys: [['red', `his best reply ${h.aiReply.san}`], ['violet', `your move ${h.san}`]],
    caption: `<p class="mono">${esc(h.aiReply.line)}</p>${h.aiReply.notes?.length ? ul(h.aiReply.notes.map(esc)) : ""}`,
  }) : '';
  return `
  <h4>Your move ${esc(h.label)}</h4>
  ${moveBoard}
  ${kv([
    ['Classification', `<span class="pill cls-${h.classification}">${esc(CLASS_LABEL[h.classification])}</span>`],
    ['Centipawn loss', `${h.cpLoss} cp · win-chance loss ${(h.wcLoss * 100).toFixed(1)}%`],
    ['Engine preferred', h.isBest ? 'this move' : `<span ${arrow(h.fenBefore, h.bestSan, 'green')}><b>${esc(h.bestSan)}</b></span> <span class="mono">${esc(h.bestLine)}</span>`],
    ['Eval (your POV)', `best ${pawns(h.bestCpHuman)} · played ${pawns(h.playedCpHuman)} · ponder depth ${h.ponderDepth}`],
    ['vs Voss\'s prediction', pill(st[0], st[1])],
    ['Significance', `${pill(h.significance.level)} ${esc(h.significance.why.join(', '))}`],
  ])}
  <h4>Evidence tags (feed the player model)</h4>
  ${h.tags?.length ? h.tags.map((t) => `<div>${pill(t.label || t.tag, t.polarity > 0 ? 'ok' : 'bad')} ${esc(t.detail)}</div>`).join('') : '<p class="note">no tags</p>'}
  ${h.tendency?.length ? `<h4>Matches earlier tendencies</h4>${ul(h.tendency.map((t) => `${esc(t.label)} ×${t.priorCount} before: ${t.instances.map((x) => `${esc(x.id)} (${esc(x.where)})`).join('; ')}`))}` : ''}
  <h4>Board facts about the move</h4>${ul((h.facts || []).map(esc))}
  <h4>What changed</h4>${ul((h.changes || []).map(esc))}
  <h4>Your idea (null-move probe: what would you play again?)</h4>
  ${ideaBoard || '<p class="note">n/a</p>'}
  <h4>Voss's best reply (engine)</h4>
  ${replyBoard || '<p class="note">n/a</p>'}
  ${h.aiThreatBefore ? `<h4>Voss's threat before your move</h4><p class="mono">${esc(h.aiThreatBefore.line)} <span class="note">(${h.aiThreatBefore.gain} cp)</span></p>` : ''}`;
}

function positionTab(d) {
  return `
  <h4>Board facts before Voss's move ${esc(d.label)} (computed, fed to the LLM)</h4>${ul((d.featureSummary || []).map(esc))}
  <h4>What Voss threatens after the move (null-move probe)</h4>
  ${d.threat?.check ? `<p>${esc(d.threat.sentence)}</p>` : d.threat ? `<p class="mono">${esc(d.threat.line)} <span class="note">(gain ${d.threat.gain} cp if ignored)</span></p>` : '<p class="note">pending / none</p>'}`;
}

function verifyTab(d, S) {
  const checks = (d.verification || []).filter(c => c.removedIndex == null || !c.ok);
  const removed = [];
  for (const el of S.transcript || []) for (const r of el.verification?.removed || []) removed.push(r);
  return `
  <h4>Move references in Voss's commentary for ${esc(d.label)}</h4>
  ${checks.length ? `<table class="cands"><tr><th>Token</th><th>Result</th><th>Verified via</th></tr>${checks.map((c) => `<tr><td class="mono">${esc(c.token)}</td><td>${c.ok ? pill('ok', 'ok') : pill('unverified', 'bad')}</td><td>${esc(c.via || '—')}</td></tr>`).join('')}</table>` : '<p class="note">No move tokens or material claims in this commentary.</p>'}
  <h4>Decision validation</h4>${ul((d.issues || []).map(esc))}
  <h4>How verification works</h4>
  <ul class="tight"><li>The LLM may only <b>play</b> an engine-verified candidate inside the playable tolerance; otherwise the engine's best is played and the deviation is logged.</li>
  <li>Predicted replies must be legal in the position after the move; illegal ones are dropped before the intent is saved.</li>
  <li>Every spoken sentence is checked before it is voiced: each move it mentions must be legal in a relevant position, appear in an engine-verified line, or exist in the game history with the right move number. Failing sentences are withheld.</li></ul>
  <h4>Sentences withheld this game (loaded transcript)</h4>${ul(removed.map((r) => `“${esc(r.sentence)}” — ${esc(r.bad.join(', '))}`))}`;
}

function latencyTab(S) {
  const rows = (S.latency || []).map((l) => {
    const c = S.clientLat[l.ply] || {};
    return `<tr><td>${l.ply}</td><td>${ms(l.analysisMs)}</td><td>${ms(l.reactionFirstSentenceMs)}</td><td>${ms(c.firstAudio)}</td><td>${ms(l.engineMainMs)}</td><td>${ms(l.deliberationMs)}</td><td>${ms(l.aiMoveMs)}${l.moveRevealedBy === 'stream' ? ' <span class="note">(streamed)</span>' : ''}</td><td>${ms(l.intentMs)}</td></tr>`;
  }).join('');
  return `<h4>Per move (measured from your move reaching the server; first audio measured in the browser)</h4>
  <table class="cands"><tr><th>Ply</th><th>Verdict</th><th>First words</th><th>First audio</th><th>Deep search</th><th>LLM deliberation</th><th>Voss's move</th><th>Plan recorded</th></tr>${rows || '<tr><td colspan="8" class="note">no moves yet</td></tr>'}</table>
  <p class="note">Verdict = engine-graded classification. First words = first fact-checked sentence of the spoken reaction (silent moves have none). Voss's move appears as soon as his streamed decision names a verified candidate; the board unlocks once his predictions and objectives are saved. The board stays interactive throughout, and you can premove while Voss thinks.</p>`;
}

export function renderProfile(p) {
  if (!p.gamesCount) return '<p class="note">No recorded games yet.</p>';
  const tags = p.tags.map((t) => `<tr><td>${pill(t.label, t.polarity > 0 ? 'ok' : 'bad')}</td><td>${esc(t.category.replace(/_/g, ' '))}</td><td>${t.count}</td><td>${t.games}</td><td>${pill(t.pattern, t.pattern === 'recurring' ? 'bad' : t.pattern === 'emerging' ? 'warn' : '')}</td>
    <td class="note">${t.examples.slice(0, 2).map((e) => `${esc(e.id)}: ${esc(e.detail)}`).join('<br>')}</td></tr>`).join('');
  const phases = Object.entries(p.phaseStats).map(([k, s]) => `<div class="stat"><b>${s.avgCpLoss} cp</b>${esc(k)}: avg loss over ${s.moves} moves · ${s.blunders} blunders · ${s.mistakes} mistakes</div>`).join('');
  return `
  <h4>Evidence base</h4>${kv([['Games', p.gamesCount], ['Your moves analysed', p.humanMoves], ['Serious threats', `parried ${p.threats.parried}, missed ${p.threats.missed}`]])}
  <h4>By phase</h4><div class="stat-grid">${phases}</div>
  <h4>Evidence by tag (pattern: recurring = 3+ times across 2+ games, emerging = 2+, else isolated)</h4>
  <table class="cands"><tr><th>Tag</th><th>Category</th><th>Count</th><th>Games</th><th>Pattern</th><th>Examples</th></tr>${tags || '<tr><td colspan="6" class="note">none</td></tr>'}</table>
  <h4>Lessons taught → what happened next</h4>
  ${ul(p.followUps.map((f) => `<b>${esc(f.concept)}</b> (${esc(f.category)}, ${esc(f.taughtIn)}): related mistakes ${f.mistakesBefore} in ${f.movesBefore} moves before → ${f.mistakesAfter} in ${f.movesAfter} moves after`))}`;
}

export function renderReview(r, S) {
  if (r.error) return `<p class="note">The review could not be generated: ${esc(r.error)}</p>`;
  const ref = (refs) => (refs?.length ? `<div class="ev">${refs.map((x) => `<span>${esc(x.label)}</span>`).join('')}</div>` : '');
  return `
  <p class="summary"><b>${esc(r.headline)}</b></p><p class="summary">${esc(r.summary)}</p>
  <div class="rep-sec"><h3>Key moments</h3>${(r.keyMoments || []).map((k) => `<div class="rep-item"><b>${esc(k.label)}</b> — ${esc(k.comment)}</div>`).join('') || '<p class="note">none</p>'}</div>
  <div class="rep-sec"><h3>What you did well</h3>${(r.strengths || []).map((s) => `<div class="rep-item">${esc(s.text)}${ref(s.refs)}</div>`).join('') || '<p class="note">none recorded</p>'}</div>
  <div class="rep-sec"><h3>Work on this next</h3>${(r.improvements || []).map((s) => `<div class="rep-item"><b>${esc(s.focus)}</b><div>${esc(s.why)}</div><div style="margin-top:6px"><span class="pill ok">habit / drill</span> ${esc(s.habit)}</div>${ref(s.refs)}</div>`).join('') || '<p class="note">none</p>'}</div>
  ${r.droppedRefs?.length ? `<p class="note">Dropped ${r.droppedRefs.length} reference(s) to plies that do not exist.</p>` : ''}`;
}

export function renderReport(r) {
  const ev = (list) => (list?.length ? `<div class="ev">${list.map((e) => `<span title="${esc(e.detail)}">${esc(e.id)} · game ${e.game} ${esc(e.label)}</span>`).join('')}</div>` : '');
  const st = r.stats || {};
  const phases = Object.entries(st.phaseStats || {}).map(([k, s]) => `<div class="stat"><b>${s.avgCpLoss} cp</b>${esc(k)}: avg loss, ${s.moves} moves</div>`).join('');
  return `
  <p class="note">Based on ${r.gamesCount} game(s), ${r.humanMoves} of your moves. Generated ${esc(new Date(r.generatedAt).toLocaleString())}.</p>
  <p class="summary">${esc(r.summary)}</p>
  <p class="note">${esc(r.confidenceNote)}</p>
  <div class="rep-sec"><h3>Strengths</h3>${(r.strengths || []).map((s) => `<div class="rep-item">${esc(s.text)}${ev(s.evidence)}</div>`).join('') || '<p class="note">none supported by evidence yet</p>'}</div>
  <div class="rep-sec"><h3>Weaknesses</h3>${(r.weaknesses || []).map((s) => `<div class="rep-item">${pill(s.pattern, s.pattern === 'recurring' ? 'bad' : s.pattern === 'emerging' ? 'warn' : '')} ${esc(s.text)}${ev(s.evidence)}</div>`).join('') || '<p class="note">none supported by evidence yet</p>'}</div>
  <div class="rep-sec"><h3>Focus next</h3>${(r.focus || []).map((f) => `<div class="rep-item"><b>${esc(f.area)}</b> — ${esc(f.why)}<div style="margin-top:6px"><span class="pill ok">drill</span> ${esc(f.drill)}</div></div>`).join('')}</div>
  <div class="rep-sec"><h3>Are the lessons sticking?</h3>${(r.conceptApplication || []).map((c) => `<div class="rep-item"><b>${esc(c.concept)}</b> ${pill(c.status.replace(/_/g, ' '), c.status === 'applying' ? 'ok' : c.status === 'inconsistent' ? 'warn' : '')} ${esc(c.text)}${ev(c.evidence)}</div>`).join('') || '<p class="note">no lessons taught yet</p>'}</div>
  <div class="rep-sec"><h3>The numbers behind it</h3><div class="stat-grid">${phases}<div class="stat"><b>${st.threats?.parried ?? 0} / ${(st.threats?.parried ?? 0) + (st.threats?.missed ?? 0)}</b>serious threats parried</div></div></div>
  ${r.dropped?.length ? `<p class="note">Removed for lack of evidence: ${r.dropped.map(esc).join('; ')}</p>` : ''}`;
}
