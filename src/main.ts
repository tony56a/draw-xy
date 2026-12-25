import './style.css';
import { Sketch, type Tool } from './draw.ts';
import { traceImage } from './importer.ts';
import { startPreview } from './preview.ts';
import { framePacket, MSG, packet } from './protocol.ts';
import { loadStrokes, saveStrokes } from './store.ts';
import { grantedPort, LatestWins, onPortPlugged, openSerial, serialSupported, type SerialPortLike, type Transport } from './transport.ts';
import { defaults, vectorize, type Result, type Vec } from './vectorize.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const num = (id: string) => Number(input(id).value);
const app = $('app');
const pad = $<HTMLCanvasElement>('pad');
const g = pad.getContext('2d')!;
const sketch = new Sketch();
sketch.strokes = loadStrokes() ?? [];

let frame: Result = { points: [], step: defaults.step, truncated: false };
let link: { transport: Transport; queue: LatestWins } | null = null;
let autoConnect = true; // reconnect on plug-in until the user disconnects by hand
let seq = 0;
let scheduled = false;
let saveTimer = 0;

const rate = () => num('rate');
const note = (text: string, err = false) => { $('note').textContent = text; $('note').classList.toggle('err', err); };

/** Centered square viewport for the drawing, preserving its aspect ratio. */
function padView() {
  const r = pad.getBoundingClientRect();
  const left = r.left + pad.clientLeft, top = r.top + pad.clientTop;
  const w = pad.clientWidth, h = pad.clientHeight;
  const size = Math.min(w, h);
  return { left: left + (w - size) / 2, top: top + (h - size) / 2, size };
}

function render() {
  g.clearRect(0, 0, pad.width, pad.height);
  const size = Math.min(pad.width, pad.height);
  const ox = (pad.width - size) / 2, oy = (pad.height - size) / 2;
  const s = Math.max(1, size / 800);
  g.strokeStyle = '#2b2752';
  g.lineWidth = s;
  g.beginPath();
  for (let i = 1; i < 8; i++) {
    const v = (i * size) / 8;
    g.moveTo(ox + v, oy); g.lineTo(ox + v, oy + size);
    g.moveTo(ox, oy + v); g.lineTo(ox + size, oy + v);
  }
  g.stroke();
  g.strokeRect(ox + s / 2, oy + s / 2, size - s, size - s);
  g.strokeStyle = '#f1e9ff';
  g.lineWidth = 4 * s;
  g.lineJoin = g.lineCap = 'round';
  for (const st of sketch.visible) {
    g.beginPath();
    for (const p of st) g.lineTo(ox + ((p.x + 1) / 2) * size, oy + ((1 - p.y) / 2) * size);
    if (st.length === 1) g.lineTo(ox + ((st[0].x + 1) / 2) * size + 0.1, oy + ((1 - st[0].y) / 2) * size);
    g.stroke();
  }
}

function fitPad() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = Math.max(1, Math.round(pad.clientWidth * dpr));
  const h = Math.max(1, Math.round(pad.clientHeight * dpr));
  if (pad.width !== w || pad.height !== h) {
    pad.width = w;
    pad.height = h;
    render();
  }
}
new ResizeObserver(fitPad).observe(pad);
addEventListener('resize', fitPad);
fitPad();

function send() {
  if (!link) return;
  const { points } = frame, r = rate();
  void link.queue.send(() => (points.length ? framePacket(seq++, points, r) : packet(MSG.CLEAR, seq++)));
}

/** Coalesce pointer events into one vectorize + send per animation frame. */
function update() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    frame = vectorize(sketch.visible, {
      step: num('step'), cornerDwell: num('dwell'), optimize: input('optimize').checked,
    });
    render();
    const n = frame.points.length;
    $('stats').textContent = n
      ? `${n} pts, ${(rate() / n).toFixed(0)} Hz refresh, ${(n * 4 + 12).toLocaleString()} B/frame` +
        (frame.truncated ? ', TRUNCATED: too many strokes' : '')
      : 'Nothing drawn yet';
    send();
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => saveStrokes(sketch.strokes), 400);
  });
}

// ---- Drawing with touch, pen or mouse
function toNorm(e: PointerEvent): Vec {
  const v = padView();
  const clamp = (n: number) => Math.max(-1, Math.min(1, n));
  const p = { x: clamp(((e.clientX - v.left) / v.size) * 2 - 1), y: clamp(1 - ((e.clientY - v.top) / v.size) * 2) };
  // A finger covers what it is placing, so text sits above it.
  if (sketch.tool === 'text' && e.pointerType !== 'mouse') p.y = Math.min(1, p.y + 0.16);
  return p;
}

let active: number | null = null;
let lastPen = -Infinity; // time of the last stylus touch, for palm rejection
pad.addEventListener('pointerdown', e => {
  const v = padView();
  if (e.clientX < v.left || e.clientX > v.left + v.size || e.clientY < v.top || e.clientY > v.top + v.size) return;
  if (e.pointerType === 'pen') lastPen = performance.now();
  else if (e.pointerType === 'touch' && performance.now() - lastPen < 3000) return; // palm while using a stylus
  if (active !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
  active = e.pointerId;
  pad.setPointerCapture(e.pointerId);
  note('');
  sketch.down(toNorm(e));
  update();
});
pad.addEventListener('pointermove', e => {
  if (e.pointerId !== active) return;
  const events = e.getCoalescedEvents?.() ?? [];
  for (const ev of events.length ? events : [e]) sketch.move(toNorm(ev));
  update();
});
for (const type of ['pointerup', 'pointercancel'] as const) {
  pad.addEventListener(type, e => {
    if (e.pointerId !== active) return;
    active = null;
    sketch.up();
    update();
  });
}
pad.addEventListener('contextmenu', e => e.preventDefault()); // long press must not open a menu

// ---- Tools
const dock = $('dock');
const dockToggle = $('toggle-dock');
function setDock(open: boolean) {
  dock.hidden = !open;
  dockToggle.setAttribute('aria-expanded', String(open));
  const label = open ? 'Hide tools' : 'Show tools';
  dockToggle.setAttribute('aria-label', label);
  dockToggle.title = label;
}
dockToggle.onclick = () => setDock(dock.hidden !== false);

const scopePane = $('pane-scope');
const scopeToggle = $('toggle-scope');
function setScope(open: boolean) {
  scopePane.hidden = !open;
  app.dataset.scope = open ? 'open' : 'closed';
  scopeToggle.setAttribute('aria-expanded', String(open));
  const label = open ? 'Hide scope' : 'Show scope';
  scopeToggle.setAttribute('aria-label', label);
  scopeToggle.title = label;
}
scopeToggle.onclick = () => setScope(scopePane.hidden !== false);
const hints: Record<Tool, string> = {
  pen: 'Drag to draw.',
  line: 'Drag to draw a straight line.',
  rect: 'Drag from one corner to the opposite corner.',
  ellipse: 'Drag across the shape you want.',
  text: 'Type below, then tap or drag to place it. It sits above your finger.',
  erase: 'Drag over strokes to erase them.',
};
function setTool(tool: Tool) {
  sketch.tool = tool;
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
  $('textbar').hidden = tool !== 'text';
  $('hint').textContent = hints[tool];
}
document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach(b =>
  b.addEventListener('click', () => setTool(b.dataset.tool as Tool)));

const act = (fn: () => void) => () => { fn(); update(); };
$('undo').onclick = act(() => sketch.undo());
$('redo').onclick = act(() => sketch.redo());
$('clear').onclick = act(() => sketch.clear());

const readText = () => {
  sketch.text = $<HTMLTextAreaElement>('text').value;
  sketch.textCap = (num('size') / 100) * 2; // slider is % of the drawing height
};
$('text').addEventListener('input', readText);
input('size').addEventListener('input', readText);
readText();

// ---- Import: a photo or picture becomes strokes (Android offers camera or gallery)
$('import').onclick = () => {
  const f = document.createElement('input');
  f.type = 'file'; f.accept = 'image/*';
  f.onchange = async () => {
    const file = f.files?.[0];
    if (!file) return;
    note('Tracing the picture...');
    try {
      const strokes = await traceImage(file, num('detail'));
      sketch.add(strokes);
      note(strokes.length ? `Added ${strokes.length} strokes. Undo removes them.` : 'No clear edges found in that picture.', !strokes.length);
      update();
    } catch {
      note('Could not read that picture.', true);
    }
  };
  f.click();
};

// ---- Settings readouts, tabs, keyboard
const readouts: Record<string, (v: number) => string> = {
  step: v => String(v), dwell: v => String(v), detail: v => `${v} pts`,
};
for (const [id, fmt] of Object.entries(readouts)) {
  const sync = () => { $(`o-${id}`).textContent = fmt(num(id)); };
  input(id).addEventListener('input', sync);
  sync();
}
for (const id of ['step', 'dwell', 'rate', 'optimize']) input(id).addEventListener('input', update);

document.querySelectorAll<HTMLButtonElement>('[role="tab"]').forEach(tab => tab.addEventListener('click', () => {
  app.dataset.pane = tab.dataset.pane;
  if (tab.dataset.pane !== 'draw') setDock(false);
  setScope(tab.dataset.pane === 'scope');
  document.querySelectorAll('[role="tab"]').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
}));

const settings = $<HTMLDialogElement>('settings');
$('open-settings').onclick = () => settings.showModal();
$('close-settings').onclick = () => settings.close();
settings.addEventListener('click', e => { if (e.target === settings) settings.close(); }); // backdrop tap

addEventListener('keydown', e => {
  const t = e.target;
  if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox')) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); act(() => (e.shiftKey ? sketch.redo() : sketch.undo()))(); }
  else if (!e.ctrlKey && !e.metaKey) {
    const tool = ({ p: 'pen', l: 'line', r: 'rect', o: 'ellipse', t: 'text', e: 'erase' } as Record<string, Tool>)[key];
    if (tool) setTool(tool);
  }
});
addEventListener('pagehide', () => saveStrokes(sketch.strokes));

// ---- Device link (USB CDC serial)
function setStatus(text: string) {
  $('status').textContent = text;
  $('led').classList.toggle('on', !!link);
  $('connect-label').textContent = link ? 'Disconnect' : 'Connect';
  $('connect').setAttribute('aria-pressed', String(!!link));
}

async function disconnect(reason = 'Not connected') {
  const old = link;
  link = null;
  setStatus(reason);
  await old?.transport.close().catch(() => {});
}

async function connect(port?: SerialPortLike, silent = false) {
  if (link) return;
  try {
    const transport = await openSerial(() => void disconnect('Device unplugged'), port);
    link = { transport, queue: new LatestWins(transport, e => void disconnect(`Send failed: ${(e as Error).message}`)) };
    autoConnect = true;
    setStatus('Connected');
    note('');
    send();
  } catch (e) {
    const err = e as Error;
    if (err.name === 'NotFoundError') return; // the chooser was dismissed
    setStatus('Not connected');
    if (silent) return;
    note(err.name === 'SecurityError'
      ? 'This page is not allowed to use USB serial here. Open it directly in Chrome, not inside a preview.'
      : err.name === 'NetworkError' || err.name === 'InvalidStateError'
        ? 'Could not open the port. Another app or tab may be using it. Unplug, replug and try again.'
        : err.message, true);
  }
}

$('connect').onclick = () => {
  if (link) { autoConnect = false; void disconnect(); } else void connect();
};
onPortPlugged(port => { if (autoConnect && !link) void connect(port, true); });
void grantedPort().then(port => { if (port) void connect(port, true); });
if (!serialSupported()) {
  setStatus('USB serial needs Chrome or Edge');
  ($('connect') as HTMLButtonElement).disabled = true;
} else {
  setStatus('Not connected');
}

startPreview($<HTMLCanvasElement>('scope'), () => ({
  points: frame.points, rate: rate(), blanking: input('blanking').checked,
}));
setTool('pen');
update();
