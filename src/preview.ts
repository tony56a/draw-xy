/** Phosphor-style simulation of the device looping the current point list. */
import { DAC_MAX, type BeamPoint } from './vectorize.ts';

export function startPreview(
  canvas: HTMLCanvasElement,
  get: () => { points: BeamPoint[]; rate: number; blanking: boolean },
) {
  const g = canvas.getContext('2d')!;
  let index = 0, last = performance.now();
  const px = (v: number) => (v / DAC_MAX) * canvas.width;
  const py = (v: number) => canvas.height - (v / DAC_MAX) * canvas.height;

  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const { points, rate, blanking } = get();
    g.fillStyle = `rgba(22, 19, 43, ${1 - Math.exp(-dt / 0.035)})`; // persistence decay
    g.fillRect(0, 0, canvas.width, canvas.height);
    if (points.length) {
      // Never draw more than two full loops per animation frame.
      const count = Math.min(Math.ceil(rate * dt), points.length * 2);
      index %= points.length;
      const lit = new Path2D(), dim = new Path2D();
      for (let i = 0; i < count; i++) {
        const a = points[index];
        index = (index + 1) % points.length;
        const b = points[index];
        const path = b.blank ? dim : lit;
        path.moveTo(px(a.x), py(a.y));
        path.lineTo(px(b.x) + 0.01, py(b.y));
      }
      g.lineWidth = 2;
      g.lineCap = 'round';
      g.strokeStyle = '#8ff5c8';
      g.stroke(lit);
      if (!blanking) { // no Z input: travel moves show up faintly
        g.strokeStyle = 'rgba(143, 245, 200, 0.22)';
        g.stroke(dim);
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
