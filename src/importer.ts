/** Trace a photo or picture into strokes that fit the point budget. */
import { adapt, createState, trace } from './trace.ts';
import { vectorize, type Stroke } from './vectorize.ts';

export async function traceImage(file: File, budget: number): Promise<Stroke[]> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const a = img.naturalWidth / img.naturalHeight || 1;
    const res = 256;
    const w = a >= 1 ? res : Math.max(16, Math.round(res * a));
    const h = a >= 1 ? Math.max(16, Math.round(res / a)) : res;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (px[j] * 54 + px[j + 1] * 183 + px[j + 2] * 19) >> 8;

    // Still image: iterate the detail control until the result sits near the budget.
    const st = createState(w, h, budget);
    const opts = { blur: 1, smoothing: 0, minLength: 6, maxStrokes: 800 };
    let strokes: Stroke[] = [];
    for (let i = 0; i < 10; i++) {
      strokes = trace(gray, st, opts).strokes;
      const n = vectorize(strokes, { maxPoints: 4096 }).points.length;
      if (Math.abs(n - budget) / budget < 0.15 || (n < budget && i > 3)) break;
      adapt(st, n, budget);
    }
    return strokes;
  } finally {
    URL.revokeObjectURL(url);
  }
}
