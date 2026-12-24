/** The drawing survives a reload (Android discards background tabs), plus a starter sketch. */
import { shape, textStrokes } from './draw.ts';
import type { Stroke } from './vectorize.ts';

const KEY = 'xy-draw:strokes:v1';

export function loadStrokes(): Stroke[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    return (JSON.parse(raw) as number[][]).map(flat => {
      const s: Stroke = [];
      for (let i = 0; i + 1 < flat.length; i += 2) s.push({ x: flat[i], y: flat[i + 1] });
      return s;
    });
  } catch { return null; }
}

export function saveStrokes(strokes: Stroke[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(strokes.map(s => s.flatMap(p => [+p.x.toFixed(4), +p.y.toFixed(4)]))));
  } catch { /* private mode or quota */ }
}

/** A small example so the first screen shows what the tool does. */
export function seed(): Stroke[] {
  const mouth: Stroke = Array.from({ length: 25 }, (_, i) => {
    const a = ((200 + (140 * i) / 24) * Math.PI) / 180;
    return { x: 0.32 * Math.cos(a), y: -0.12 + 0.32 * Math.sin(a) };
  });
  return [
    shape('ellipse', { x: -0.5, y: -0.6 }, { x: 0.5, y: 0.4 }),
    shape('ellipse', { x: -0.27, y: 0.0 }, { x: -0.13, y: 0.14 }),
    shape('ellipse', { x: 0.13, y: 0.0 }, { x: 0.27, y: 0.14 }),
    mouth,
    ...textStrokes('HELLO SCOPE', { x: -0.78, y: 0.88 }, 0.14),
  ];
}
