/** Drawing tools. Every shape is stored as a polyline in normalized coords. */
import { CAP_HEIGHT, GLYPHS, LINE_ADVANCE, SPACE } from './font.ts';
import type { Stroke, Vec } from './vectorize.ts';

export type Tool = 'pen' | 'line' | 'rect' | 'ellipse' | 'text' | 'erase';

/**
 * Lay out text as strokes. `at` is the top-left of the first line and `cap` the
 * cap height, both in normalized coordinates (+y up). Newlines start a new line.
 */
export function textStrokes(text: string, at: Vec, cap: number): Stroke[] {
  const k = cap / (CAP_HEIGHT - 1);
  const out: Stroke[] = [];
  text.split('\n').forEach((line, row) => {
    let x = 0;
    for (const ch of line) {
      if (ch === ' ') { x += SPACE; continue; }
      const [advance, strokes] = GLYPHS[ch] ?? GLYPHS['?'];
      for (const flat of strokes) {
        const s: Stroke = [];
        for (let i = 0; i < flat.length; i += 2) {
          s.push({ x: at.x + (x + flat[i]) * k, y: at.y - (flat[i + 1] - 1 + row * LINE_ADVANCE) * k });
        }
        out.push(s);
      }
      x += advance;
    }
  });
  return out;
}

export function shape(tool: Tool, a: Vec, b: Vec): Stroke {
  if (tool === 'rect') return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a];
  if (tool === 'ellipse') {
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
    return Array.from({ length: 97 }, (_, i) => {
      const t = (i / 96) * Math.PI * 2;
      return { x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) };
    });
  }
  return [a, b];
}

function segmentDistance(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

export class Sketch {
  strokes: Stroke[] = [];
  private live: Stroke[] | null = null;
  private anchor: Vec | null = null;
  private undoStack: Stroke[][] = [];
  private redoStack: Stroke[][] = [];
  private before: Stroke[] = [];
  tool: Tool = 'pen';
  eraseRadius = 0.08; // wide enough for a fingertip
  text = '';
  textCap = 0.2; // cap height in normalized units

  get visible(): Stroke[] { return this.live ? [...this.strokes, ...this.live] : this.strokes; }

  private build(p: Vec): Stroke[] | null {
    if (this.tool === 'text') return this.text ? textStrokes(this.text, p, this.textCap) : null;
    if (this.tool === 'pen') return [[p]];
    return [shape(this.tool, this.anchor!, p)];
  }

  down(p: Vec) {
    this.before = this.strokes;
    this.anchor = p;
    if (this.tool === 'erase') this.erase(p);
    else this.live = this.build(p);
  }

  move(p: Vec) {
    if (!this.anchor) return;
    if (this.tool === 'erase') this.erase(p);
    else if (this.tool === 'pen') this.live![0].push(p);
    else this.live = this.build(p);
  }

  up() {
    if (!this.anchor) return;
    if (this.live) this.strokes = [...this.strokes, ...this.live];
    if (this.strokes !== this.before) {
      this.undoStack.push(this.before);
      this.redoStack = [];
    }
    this.live = this.anchor = null;
  }

  private erase(p: Vec) {
    const next = this.strokes.filter(s => !s.some((q, i) => segmentDistance(p, q, s[i + 1] ?? q) < this.eraseRadius));
    if (next.length !== this.strokes.length) this.strokes = next;
  }

  /** Add several strokes as one undoable step (used by image import). */
  add(strokes: Stroke[]) {
    if (!strokes.length) return;
    this.undoStack.push(this.strokes);
    this.redoStack = [];
    this.strokes = [...this.strokes, ...strokes];
  }

  undo() { this.swap(this.undoStack, this.redoStack); }
  redo() { this.swap(this.redoStack, this.undoStack); }

  clear() {
    if (!this.strokes.length) return;
    this.undoStack.push(this.strokes);
    this.redoStack = [];
    this.strokes = [];
  }

  private swap(from: Stroke[][], to: Stroke[][]) {
    const state = from.pop();
    if (!state || this.anchor) return;
    to.push(this.strokes);
    this.strokes = state;
  }
}
