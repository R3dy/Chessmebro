// Static, annotated mini boards for the inspector. views.js writes a JSON spec into data-board;
// mountTeachBoards turns each into a view-only chessground with its arrows and circles always drawn,
// so the annotations work on phones (no hover needed).
import { Chessground } from '/vendor/chessground/chessground.js';
import { Chess } from '/vendor/chess.js/chess.js';

// Bright colours that read on the slate board; keep in sync with .sw.* swatches in app.css.
export const BRUSHES = {
  green: { key: 'tg', color: '#22c55e', opacity: 0.9, lineWidth: 12 },
  red: { key: 'tr', color: '#f43f5e', opacity: 0.95, lineWidth: 13 },
  blue: { key: 'tb', color: '#38bdf8', opacity: 0.9, lineWidth: 11 },
  yellow: { key: 'ty', color: '#facc15', opacity: 0.95, lineWidth: 11 },
  violet: { key: 'tv', color: '#a78bfa', opacity: 0.9, lineWidth: 11 },
  grey: { key: 'tgr', color: '#e2e8f0', opacity: 0.55, lineWidth: 9 },
  paleBlue: { key: 'tpb', color: '#38bdf8', opacity: 0.6, lineWidth: 9 },
  // the Read's colours (threat / fear / plan / you), same as the live board
  threat: { key: 'trt', color: '#ff5c7a', opacity: 0.95, lineWidth: 12 },
  fear: { key: 'trf', color: '#41d99b', opacity: 0.95, lineWidth: 12 },
  plan: { key: 'trp', color: '#ffb547', opacity: 0.9, lineWidth: 11 },
  you: { key: 'try', color: '#70a7ff', opacity: 0.95, lineWidth: 12 },
};

function resolve(fen, san) {
  try {
    const m = new Chess(fen).move(san);
    return m ? { from: m.from, to: m.to } : null;
  } catch { return null; }
}

function lastMove(last) {
  if (!last) return undefined;
  if (last.uci) return [last.uci.slice(0, 2), last.uci.slice(2, 4)];
  const m = resolve(last.fen, last.san);
  return m ? [m.from, m.to] : undefined;
}

export function shapesFor(spec) {
  const shapes = [];
  for (const a of spec.arrows || []) {
    const m = resolve(a.fen || spec.fen, a.san);
    if (m) shapes.push({ orig: m.from, dest: m.to, brush: a.brush || 'blue' });
  }
  for (const c of spec.circles || []) shapes.push({ orig: c.sq, brush: c.brush || 'yellow' });
  return shapes;
}

export function mountTeachBoards(root, mounted = []) {
  for (const cg of mounted.splice(0)) { try { cg.destroy(); } catch {} }
  for (const el of root.querySelectorAll('[data-board]')) {
    let spec;
    try { spec = JSON.parse(el.dataset.board); } catch { continue; }
    const cg = Chessground(el, {
      fen: spec.fen,
      orientation: spec.orientation || 'white',
      viewOnly: true,
      coordinates: true,
      animation: { enabled: false },
      lastMove: lastMove(spec.last),
      highlight: { lastMove: true, check: true },
      drawable: { enabled: false, visible: true, brushes: BRUSHES, autoShapes: shapesFor(spec) },
    });
    mounted.push(cg);
  }
  return mounted;
}
