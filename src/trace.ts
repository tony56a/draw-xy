/**
 * Raster to strokes. Canny-style: blur, Sobel, non-max suppression, hysteresis,
 * then link the thin edge pixels into polylines.
 *
 * The high threshold is not fixed. It is picked as a percentile of the edge
 * strengths so that about `state.fit` edge pixels survive, and `adapt()` steers
 * `fit` from the sample count the last frame produced. That keeps every frame
 * near the point budget whatever the content, and the detail changes smoothly.
 */
import { simplify, type Stroke, type Vec } from './vectorize.ts';

export interface TraceOptions {
  blur: number;      // 0..3 smoothing passes
  smoothing: number; // 0..0.9, temporal average of edge strength
  minLength: number; // drop strokes shorter than this many pixels
  maxStrokes: number;
}

export interface TraceState {
  w: number; h: number;
  a: Float32Array; b: Float32Array;
  mag: Float32Array; prev: Float32Array; hasPrev: boolean;
  dir: Uint8Array; nms: Float32Array;
  edge: Uint8Array; seen: Uint8Array; stack: Int32Array;
  hist: Uint32Array;
  fit: number; // target number of edge pixels
}

export interface TraceResult { strokes: Stroke[]; edgePx: number; threshold: number }

const FLOOR = 12; // weakest gradient (0..255 per pixel) ever treated as an edge
const DX = [-1, 1, 0, 0, -1, 1, -1, 1];
const DY = [0, 0, -1, 1, -1, -1, 1, 1];

export function createState(w: number, h: number, budget: number): TraceState {
  const n = w * h;
  return {
    w, h,
    a: new Float32Array(n), b: new Float32Array(n),
    mag: new Float32Array(n), prev: new Float32Array(n), hasPrev: false,
    dir: new Uint8Array(n), nms: new Float32Array(n),
    edge: new Uint8Array(n), seen: new Uint8Array(n), stack: new Int32Array(n),
    hist: new Uint32Array(256),
    fit: budget * 1.2,
  };
}

/** Steer the detail so the next frame lands near the sample budget. */
export function adapt(st: TraceState, points: number, budget: number) {
  const ratio = budget / Math.max(1, points);
  if (ratio < 0.95) st.fit *= Math.max(0.6, ratio);
  else if (ratio > 1.15) st.fit *= Math.min(1.15, ratio * 0.95);
  st.fit = Math.min(st.w * st.h * 0.25, Math.max(40, st.fit));
}

function blur5(src: Float32Array, dst: Float32Array, tmp: Float32Array, w: number, h: number) {
  const K = [1, 4, 6, 4, 1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += K[k + 2] * src[y * w + Math.min(w - 1, Math.max(0, x + k))];
      tmp[y * w + x] = s / 16;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += K[k + 2] * tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x];
      dst[y * w + x] = s / 16;
    }
  }
}

export function trace(gray: Uint8Array | Uint8ClampedArray, st: TraceState, o: TraceOptions): TraceResult {
  const { w, h, a, b, mag, dir, nms, edge, seen, stack, hist } = st;
  const n = w * h;
  for (let i = 0; i < n; i++) a[i] = gray[i];
  for (let p = 0; p < o.blur; p++) { blur5(a, b, mag, w, h); a.set(b); }

  // Sobel gradient and quantized direction (0 horizontal, 1 "\", 2 vertical, 3 "/").
  mag.fill(0);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = (a[i - w + 1] + 2 * a[i + 1] + a[i + w + 1] - a[i - w - 1] - 2 * a[i - 1] - a[i + w - 1]) / 4;
      const gy = (a[i + w - 1] + 2 * a[i + w] + a[i + w + 1] - a[i - w - 1] - 2 * a[i - w] - a[i - w + 1]) / 4;
      mag[i] = Math.hypot(gx, gy);
      const ax = Math.abs(gx), ay = Math.abs(gy);
      dir[i] = ay <= ax * 0.4142 ? 0 : ay >= ax * 2.4142 ? 2 : gx * gy > 0 ? 1 : 3;
    }
  }
  if (o.smoothing > 0 && st.hasPrev) {
    const s = o.smoothing;
    for (let i = 0; i < n; i++) mag[i] = s * st.prev[i] + (1 - s) * mag[i];
  }
  st.prev.set(mag);
  st.hasPrev = true;

  // Non-max suppression, then a histogram of what survives.
  nms.fill(0);
  let maxMag = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, m = mag[i];
      if (m < FLOOR * 0.5) continue;
      const d = dir[i];
      const o1 = d === 0 ? 1 : d === 2 ? w : d === 1 ? w + 1 : 1 - w;
      if (m >= mag[i - o1] && m > mag[i + o1]) {
        nms[i] = m;
        if (m > maxMag) maxMag = m;
      }
    }
  }
  hist.fill(0);
  const scale = maxMag > 0 ? 255 / maxMag : 0;
  for (let i = 0; i < n; i++) if (nms[i] > 0) hist[Math.min(255, (nms[i] * scale) | 0)]++;
  let acc = 0, bin = 255;
  for (; bin >= 0; bin--) { acc += hist[bin]; if (acc >= st.fit) break; }
  const high = Math.max(FLOOR, scale > 0 && bin >= 0 ? bin / scale : 0);
  const low = Math.max(FLOOR * 0.5, high * 0.45);

  // Hysteresis: keep weak edges only when they connect to a strong one.
  edge.fill(0);
  let sp = 0, edgePx = 0;
  for (let i = 0; i < n; i++) if (nms[i] >= high) { edge[i] = 1; stack[sp++] = i; edgePx++; }
  const off = DX.map((dx, k) => dx + DY[k] * w);
  while (sp > 0) {
    const i = stack[--sp];
    for (let k = 0; k < 8; k++) {
      const j = i + off[k];
      if (!edge[j] && nms[j] >= low) { edge[j] = 1; stack[sp++] = j; edgePx++; }
    }
  }

  // Link edge pixels into polylines. Edge pixels are never on the border, so
  // every neighbour index is in range.
  seen.fill(0);
  const adj = (p: number, q: number) =>
    Math.abs((p % w) - (q % w)) <= 1 && Math.abs(((p / w) | 0) - ((q / w) | 0)) <= 1;
  const walk = (start: number): number[] => {
    const path: number[] = [];
    for (let k = 0; k < 8; k++) {
      const j = start + off[k];
      if (edge[j] && seen[j]) { path.push(j); break; } // join the stroke we branched from
    }
    path.push(start);
    seen[start] = 1;
    let cur = start, pdx = 0, pdy = 0;
    for (;;) {
      let best = -1, bestK = 0, bestScore = -Infinity;
      for (let k = 0; k < 8; k++) {
        const j = cur + off[k];
        if (!edge[j] || seen[j]) continue;
        const len = Math.hypot(DX[k], DY[k]);
        let score = pdx || pdy ? (DX[k] * pdx + DY[k] * pdy) / (len * Math.hypot(pdx, pdy)) : 0;
        if (k < 4) score += 0.01;
        if (score > bestScore) { bestScore = score; best = j; bestK = k; }
      }
      if (best < 0) break;
      // Corner pixels touching both cur and best would only make stubs.
      for (let k = 0; k < 8; k++) {
        const j = cur + off[k];
        if (j !== best && edge[j] && !seen[j] && adj(j, best)) seen[j] = 1;
      }
      seen[best] = 1;
      path.push(best);
      pdx = DX[bestK]; pdy = DY[bestK];
      cur = best;
    }
    if (path.length > 8 && adj(cur, path[0])) path.push(path[0]);
    return path;
  };

  interface Raw { pts: Vec[]; sum: number; cnt: number; closed: boolean }
  const raws: Raw[] = [];
  const collect = (path: number[]) => {
    if (path.length < 2) return;
    let sum = 0;
    for (const i of path) sum += nms[i];
    const closed = path.length > 8 && path[0] === path[path.length - 1];
    raws.push({ pts: path.map(i => ({ x: (i % w) + 0.5, y: ((i / w) | 0) + 0.5 })), sum, cnt: path.length, closed });
  };
  const degree = (i: number) => {
    let d = 0;
    for (let k = 0; k < 8; k++) d += edge[i + off[k]];
    return d;
  };
  for (let i = 0; i < n; i++) if (edge[i] && !seen[i] && degree(i) <= 1) collect(walk(i));
  for (let i = 0; i < n; i++) if (edge[i] && !seen[i]) collect(walk(i));

  // Non-max suppression breaks edges at sharp corners, leaving gaps of a few
  // pixels. Bridge them, because every extra stroke costs a blanked jump.
  raws.sort((p, q) => q.cnt - p.cnt);
  if (raws.length > 1500) raws.length = 1500;
  const gap = Math.max(3, Math.max(w, h) / 64), gap2 = gap * gap;
  const d2 = (p: Vec, q: Vec) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
  const alive = new Uint8Array(raws.length).fill(1);
  for (let i = 0; i < raws.length; i++) {
    if (!alive[i]) continue;
    const r = raws[i];
    for (let again = true; again && !r.closed;) {
      again = false;
      for (const atTail of [true, false]) {
        const e = atTail ? r.pts[r.pts.length - 1] : r.pts[0];
        let bj = -1, bHead = false, bd = gap2;
        for (let j = 0; j < raws.length; j++) {
          if (j === i || !alive[j]) continue;
          const q = raws[j].pts;
          const dh = d2(e, q[0]), dt = d2(e, q[q.length - 1]);
          if (dh <= bd) { bd = dh; bj = j; bHead = true; }
          if (dt < bd) { bd = dt; bj = j; bHead = false; }
        }
        if (bj >= 0) {
          const o2 = raws[bj];
          // Orient the other stroke so its near end meets ours.
          const add = atTail === bHead ? o2.pts : o2.pts.slice().reverse();
          r.pts = atTail ? r.pts.concat(add) : add.concat(r.pts);
          r.sum += o2.sum; r.cnt += o2.cnt;
          alive[bj] = 0;
          again = true;
        } else if (atTail && r.pts.length > 8 && d2(e, r.pts[0]) <= gap2) {
          r.pts.push(r.pts[0]);
          r.closed = true;
        }
      }
    }
  }

  const found: { pts: Vec[]; score: number }[] = [];
  raws.forEach((r, i) => {
    if (!alive[i]) return;
    const pts = simplify(r.pts, 0.7);
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
    if (len >= o.minLength && pts.length >= 2) found.push({ pts, score: len * (r.sum / r.cnt) });
  });

  found.sort((p, q) => q.score - p.score);
  const s = 2 / Math.max(w, h);
  const strokes = found.slice(0, o.maxStrokes).map(f =>
    f.pts.map(p => ({ x: (p.x - w / 2) * s, y: -(p.y - h / 2) * s })));
  return { strokes, edgePx, threshold: high };
}
