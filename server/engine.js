// Embedded Stockfish (WASM, runs locally in a Node child process; no remote engine service).
// Provides candidate moves, objective evaluations and tactical verification.
import { spawn } from 'node:child_process';
import { STATELESS } from './runtime.js';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const BIN = path.join(path.dirname(require.resolve('stockfish/package.json')), 'bin');

export const MATE_CP = 10000;
export function scoreCp(s) {
  if (!s) return 0;
  if (s.mate != null) return s.mate > 0 ? MATE_CP - s.mate * 10 : -MATE_CP - s.mate * 10;
  return s.cp;
}
// Lichess-style winning chances in [-1, 1]
export function winChances(cp) {
  const c = Math.max(-1000, Math.min(1000, cp));
  return 2 / (1 + Math.exp(-0.00368208 * c)) - 1;
}
export function fmtScore(s, perspectiveSign = 1) {
  if (!s) return '?';
  if (s.mate != null) {
    const m = s.mate * perspectiveSign;
    return m > 0 ? `mate in ${m}` : `getting mated in ${-m}`;
  }
  const v = (s.cp * perspectiveSign) / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

export class UciEngine {
  constructor({ name, file, threads = 1, hash = 64 }) {
    Object.assign(this, { name, file, threads, hash });
    this.queue = [];
    this.current = null;
    this.buf = '';
    this.ready = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [path.join(BIN, this.file)], { stdio: 'pipe' });
      this.proc = p;
      let phase = 'uci';
      p.on('error', reject);
      p.on('exit', (code) => {
        console.error(`[engine:${this.name}] exited (${code}); will restart on next use`);
        const cur = this.current;
        this.current = null; this.ready = null;
        if (cur) cur.resolve(cur.result());
        for (const j of this.queue.splice(0)) j.resolve(null);
      });
      p.stderr.on('data', () => {});
      p.stdout.on('data', (d) => {
        this.buf += d;
        let i;
        while ((i = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, i).trim();
          this.buf = this.buf.slice(i + 1);
          if (phase === 'uci' && line === 'uciok') {
            phase = 'ready';
            this.send(`setoption name Threads value ${this.threads}`);
            this.send(`setoption name Hash value ${this.hash}`);
            this.send('isready');
          } else if (phase === 'ready' && line === 'readyok') {
            phase = 'run';
            resolve();
          } else if (phase === 'run') this.onLine(line);
        }
      });
      this.send('uci');
    });
    return this.ready;
  }

  send(cmd) { this.proc?.stdin.write(cmd + '\n'); }

  onLine(line) {
    const job = this.current;
    if (!job) return;
    // a node-budget search stopped at its floor keeps the lines it stopped on (the engine may print more before it stops)
    if (line.startsWith('info') && job.floor?.byNodes && job.floor.stopped) return;
    if (line.startsWith('info') && line.includes(' pv ')) {
      if (/ (lowerbound|upperbound) /.test(line)) return;
      const g = (re) => { const m = line.match(re); return m ? m[1] : null; };
      const depth = Number(g(/ depth (\d+)/));
      const k = Number(g(/ multipv (\d+)/) || 1);
      const cp = g(/ score cp (-?\d+)/), mate = g(/ score mate (-?\d+)/);
      const pv = line.split(' pv ')[1].trim().split(/\s+/);
      job.lines.set(k, { multipv: k, depth, score: { cp: cp != null ? Number(cp) : null, mate: mate != null ? Number(mate) : null }, pv,
        nodes: Number(g(/ nodes (\d+)/) || 0) });
      const last = k === (job.opts.multipv || 1);
      if (job.floor?.byNodes) {
        // node budget (tests): the floor is met once this iteration reached minDepth with the movetime's nodes spent
        if (last && depth >= job.opts.minDepth && job.lines.get(k).nodes >= job.floor.nodes) this.finish(job);
      } else if (job.floor && last && job.floor.timeUp && depth >= job.opts.minDepth) this.finish(job);
    } else if (line.startsWith('bestmove')) {
      const best = line.split(/\s+/)[1];
      job.bestmove = best === '(none)' ? null : best;
      if (job.floor) for (const t of job.floor.timers) clearTimeout(t);
      this.current = null;
      job.resolve(job.result());
      this.pump();
    }
  }

  // A depth-floored search has reached its floor after its movetime: stop it (once).
  finish(job) {
    if (this.current !== job || job.floor.stopped) return;
    job.floor.stopped = true;
    this.send('stop');
  }

  // opts: { movetime, depth, nodes, multipv, searchmoves: [uci], minDepth, maxTime }
  // minDepth (with movetime): a depth floor. The search runs for movetime and then on until every line has reached
  // minDepth, but never past maxTime. On a slow or busy CPU a plain movetime search ends shallower, and a short search's
  // verdict can change with depth; the floor makes it the same search everywhere the cap allows.
  analyze(fen, opts = {}) {
    let resolveFn;
    const promise = new Promise((r) => { resolveFn = r; });
    const job = {
      fen, opts, lines: new Map(), bestmove: null, started: 0,
      resolve: (v) => resolveFn(v),
      result: () => {
        const lines = [...job.lines.values()].sort((a, b) => a.multipv - b.multipv);
        return { fen, lines, bestmove: job.bestmove || lines[0]?.pv[0] || null, depth: lines[0]?.depth || 0,
          timeMs: Date.now() - job.started, engine: this.name };
      },
    };
    promise.stop = () => {
      if (this.current === job) this.send('stop');
      else {
        const i = this.queue.indexOf(job);
        if (i >= 0) { this.queue.splice(i, 1); job.resolve(null); }
      }
    };
    promise.job = job;
    this.queue.push(job);
    this.start().then(() => this.pump());
    return promise;
  }

  pump() {
    if (this.current || !this.queue.length || !this.proc) return;
    const job = this.queue.shift();
    this.current = job;
    job.started = Date.now();
    const o = job.opts;
    this.send(`setoption name MultiPV value ${o.multipv || 1}`);
    this.send(`position fen ${job.fen}`);
    let go = 'go';
    const n = (ms) => Math.max(1, Math.round(ms * NODES_PER_MS));
    if (NODES_PER_MS && o.minDepth && o.movetime) {
      job.floor = { byNodes: true, nodes: n(o.movetime), stopped: false, timers: [] };
      go += ` nodes ${n(Math.max(o.movetime, o.maxTime || o.movetime * 3))}`;
    } else if (NODES_PER_MS && !o.depth) {
      go += ` nodes ${o.nodes ? Math.min(o.nodes, n(o.movetime || 1000)) : n(o.movetime || 1000)}`;
    } else if (o.minDepth && o.movetime) {
      // no engine limit: this object stops the search (finish) once the time is up and the floor reached, or at maxTime
      const floor = { timeUp: false, stopped: false, timers: [] };
      job.floor = floor;
      const atDepth = () => { const want = o.multipv || 1; const l = job.lines.get(want); return l && l.depth >= o.minDepth; };
      floor.timers.push(setTimeout(() => { floor.timeUp = true; if (atDepth()) this.finish(job); }, o.movetime));
      floor.timers.push(setTimeout(() => this.finish(job), Math.max(o.movetime, o.maxTime || o.movetime * 3)));
      go += ' infinite';
    } else {
      if (o.depth) go += ` depth ${o.depth}`;
      if (o.nodes) go += ` nodes ${o.nodes}`;
      if (o.movetime) go += ` movetime ${o.movetime}`;
      if (!o.depth && !o.nodes && !o.movetime) go += ' movetime 1000';
    }
    if (o.searchmoves?.length) go += ` searchmoves ${o.searchmoves.join(' ')}`;
    this.send(go);
  }

  stopAll() {
    for (const j of this.queue.splice(0)) j.resolve(null);
    if (this.current) this.send('stop');
  }
}

// Locally: Stockfish 19 with its full network (99 MB, ~4 s to load) on several threads.
// Tests (issue #90): OUTPLAYED_ENGINE_NODES_PER_MS turns every time limit (movetime, a depth floor's movetime and maxTime)
// into a node budget at that rate, so a search does the same work however busy the machine is, and a single-threaded
// engine gives the same verdict in every run. Never set in the app.
const NODES_PER_MS = Number(process.env.OUTPLAYED_ENGINE_NODES_PER_MS) || 0;

// Serverless (one vCPU, cold starts, 250 MB bundle limit): the lite network (1.8 MB, loads in ~0.5 s, single thread).
// The files used on Vercel must also be listed under includeFiles in vercel.json.
const cpus = os.availableParallelism?.() || os.cpus().length;
const threads = Number(process.env.OUTPLAYED_ENGINE_THREADS) || (STATELESS ? 1 : Math.max(1, Math.min(4, cpus - 1)));
export const engines = {
  main: new UciEngine({ name: 'main', file: process.env.OUTPLAYED_ENGINE_FILE || (STATELESS ? 'stockfish-19-lite-single.js' : 'stockfish-19.js'), threads, hash: STATELESS ? 64 : 128 }),
  helper: new UciEngine({ name: 'helper', file: process.env.OUTPLAYED_HELPER_ENGINE_FILE || (STATELESS ? 'stockfish-19-lite-single.js' : 'stockfish-19-single.js'), threads: 1, hash: 32 }),
};

export async function warmEngines() {
  await Promise.all([engines.main.start(), engines.helper.start()]);
}
