/** Canvas-independent geometry: strokes in, DAC-space beam points out. */

export interface Vec { x: number; y: number }
/** A polyline in normalized coordinates, [-1, 1] on both axes, +y up. */
export type Stroke = Vec[];
/** One DAC sample. `blank` means the beam is travelling, not drawing. */
export interface BeamPoint { x: number; y: number; blank: boolean }

export interface Options {
  step: number;        // max distance between samples, in DAC counts
  simplify: number;    // Douglas-Peucker tolerance, in DAC counts
  cornerDwell: number; // extra samples at stroke ends and sharp corners
  blankDwell: number;  // settle samples after each blanked jump
  maxPoints: number;   // device display-list capacity
  optimize: boolean;   // reorder strokes to shorten blanked travel
}

export const DAC_MAX = 4095;

export const defaults: Options = {
  step: 24, simplify: 3, cornerDwell: 3, blankDwell: 4, maxPoints: 4096, optimize: true,
};

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

const toDac = (p: Vec): Vec => ({
  x: Math.min(DAC_MAX, Math.max(0, ((p.x + 1) / 2) * DAC_MAX)),
  y: Math.min(DAC_MAX, Math.max(0, ((p.y + 1) / 2) * DAC_MAX)),
});

/** Clip a polyline to the [-1, 1] square, splitting it where it leaves and re-enters. */
export function clip(stroke: Vec[]): Vec[][] {
  const out: Vec[][] = [];
  let cur: Vec[] = [];
  const flush = () => { if (cur.length) out.push(cur); cur = []; };
  const inside = (p: Vec) => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1;
  if (stroke.length === 1) return inside(stroke[0]) ? [stroke] : [];
  for (let i = 1; i < stroke.length; i++) {
    const a = stroke[i - 1], b = stroke[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    let t0 = 0, t1 = 1;
    // Liang-Barsky against the four edges.
    for (const [p, q] of [[-dx, a.x + 1], [dx, 1 - a.x], [-dy, a.y + 1], [dy, 1 - a.y]]) {
      if (p === 0) { if (q < 0) t1 = -1; continue; }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    }
    if (t0 > t1) { flush(); continue; }
    const from = t0 === 0 ? a : { x: a.x + dx * t0, y: a.y + dy * t0 };
    const to = t1 === 1 ? b : { x: a.x + dx * t1, y: a.y + dy * t1 };
    if (!cur.length || t0 > 0) { flush(); cur.push(from); }
    cur.push(to);
    if (t1 < 1) flush();
  }
  flush();
  return out;
}

export function simplify(pts: Vec[], tol: number): Vec[] {
  if (pts.length < 3 || tol <= 0) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const p = pts[a], q = pts[b];
    const dx = q.x - p.x, dy = q.y - p.y;
    const len2 = dx * dx + dy * dy;
    let worst = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      // Distance to the segment (not the infinite line), so closed shapes survive.
      const t = len2 ? Math.max(0, Math.min(1, ((pts[i].x - p.x) * dx + (pts[i].y - p.y) * dy) / len2)) : 0;
      const d = Math.hypot(pts[i].x - p.x - t * dx, pts[i].y - p.y - t * dy);
      if (d > worst) { worst = d; idx = i; }
    }
    if (worst > tol) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Greedy nearest-neighbour ordering; strokes may be traversed backwards. */
export function order(strokes: Vec[][]): Vec[][] {
  const left = strokes.slice();
  const out: Vec[][] = [];
  let at: Vec | undefined;
  while (left.length) {
    let best = 0, reverse = false, bestD = Infinity;
    if (at) {
      left.forEach((s, i) => {
        const head = dist(at!, s[0]), tail = dist(at!, s[s.length - 1]);
        if (head < bestD) { bestD = head; best = i; reverse = false; }
        if (tail < bestD) { bestD = tail; best = i; reverse = true; }
      });
    }
    const [s] = left.splice(best, 1);
    const next = reverse ? s.slice().reverse() : s;
    out.push(next);
    at = next[next.length - 1];
  }
  return out;
}

function isSharp(a: Vec, b: Vec, c: Vec): boolean {
  const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
  const n = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return n > 0 && (ux * vx + uy * vy) / n < Math.SQRT1_2; // turn > 45 degrees
}

function emit(paths: Vec[][], o: Options, step: number): BeamPoint[] {
  const out: BeamPoint[] = [];
  const push = (p: Vec, blank: boolean, n = 1) => {
    for (let i = 0; i < n; i++) out.push({ x: Math.round(p.x), y: Math.round(p.y), blank });
  };
  for (const path of paths) {
    // Jump to the start with the beam off, then let the analog front end settle.
    push(path[0], true, 1 + o.blankDwell);
    push(path[0], false, 1 + o.cornerDwell);
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const n = Math.max(1, Math.ceil(dist(a, b) / step));
      for (let k = 1; k <= n; k++) {
        push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }, false);
      }
      const last = i === path.length - 1;
      if (last || isSharp(a, b, path[i + 1])) push(b, false, o.cornerDwell);
    }
  }
  return out;
}

export interface Result { points: BeamPoint[]; step: number; truncated: boolean }

/** Full pipeline. Coarsens the sample step if the frame would overflow the device. */
export function vectorize(strokes: Stroke[], opts: Partial<Options> = {}): Result {
  const o = { ...defaults, ...opts };
  let paths = strokes.filter(s => s.length).flatMap(clip).map(s => simplify(s.map(toDac), o.simplify));
  if (o.optimize) paths = order(paths);
  let step = Math.max(1, o.step);
  let points = emit(paths, o, step);
  while (points.length > o.maxPoints && step < DAC_MAX) {
    step = Math.ceil(step * 1.25);
    points = emit(paths, o, step);
  }
  const truncated = points.length > o.maxPoints;
  if (truncated) points = points.slice(0, o.maxPoints);
  return { points, step, truncated };
}
