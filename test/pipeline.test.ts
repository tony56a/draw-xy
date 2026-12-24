import assert from 'node:assert/strict';
import { crc16, framePacket, BLANK_BIT, MSG } from '../src/protocol.ts';
import { clip, vectorize, DAC_MAX } from '../src/vectorize.ts';
import { textStrokes, Sketch } from '../src/draw.ts';
import { LatestWins } from '../src/transport.ts';

assert.equal(crc16(new TextEncoder().encode('123456789')), 0x29b1);

const square = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }, { x: -1, y: -1 }];
const { points } = vectorize([square]);
assert.ok(points[0].blank);
assert.ok(points.every(p => p.x >= 0 && p.x <= DAC_MAX && p.y >= 0 && p.y <= DAC_MAX));
assert.ok(points.some(p => p.x === DAC_MAX && p.y === DAC_MAX), 'closed shape survives simplification');

const cut = clip([{ x: -2, y: 0 }, { x: 0.5, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 5 }]);
assert.equal(cut.length, 1);
assert.deepEqual(cut[0].map(p => p.x), [-1, 0.5, 1]);
assert.equal(clip([{ x: 2, y: 2 }, { x: 3, y: 2 }]).length, 0);
assert.equal(clip([{ x: 0, y: -2 }, { x: 0, y: 2 }, { x: 0.5, y: 2 }, { x: 0.5, y: 0 }]).length, 2, 'splits on re-entry');

const many = Array.from({ length: 50 }, () => square);
const capped = vectorize(many, { maxPoints: 4096 });
assert.ok(capped.points.length <= 4096);

const pkt = framePacket(7, points, 100_000);
const view = new DataView(pkt.buffer);
assert.deepEqual([pkt[0], pkt[1], pkt[2], pkt[3]], [0xa5, 0x5a, MSG.FRAME, 7]);
assert.equal(view.getUint16(4, true), 4 + points.length * 4);
assert.equal(view.getUint32(6, true), 100_000);
assert.ok(view.getUint16(10, true) & BLANK_BIT);
assert.equal(view.getUint16(pkt.length - 2, true), crc16(pkt.subarray(2, -2)));

const label = textStrokes('Hi\nyo', { x: -0.5, y: 0.5 }, 0.2);
assert.ok(label.length > 4);
assert.ok(label.every(s => s.length >= 2));
const flat = label.flat();
assert.ok(Math.min(...flat.map(p => p.x)) >= -0.5 - 1e-9 && Math.max(...flat.map(p => p.y)) <= 0.5 + 0.02);
assert.ok(Math.min(...flat.map(p => p.y)) < 0.5 - 0.2 - 0.1, 'second line sits below the first');
const sk = new Sketch(); sk.tool = 'text'; sk.text = 'AB'; sk.textCap = 0.2;
sk.down({ x: 0, y: 0 }); sk.move({ x: 0.1, y: 0.1 }); sk.up();
const n = sk.strokes.length; assert.ok(n > 2 && Math.abs(Math.min(...sk.strokes.flat().map(p => p.x)) - 0.1) < 0.02);
sk.undo(); assert.equal(sk.strokes.length, 0, 'text undoes as one step');
sk.redo(); assert.equal(sk.strokes.length, n);
sk.add(label); assert.equal(sk.strokes.length, n + label.length);
sk.undo(); assert.equal(sk.strokes.length, n, 'import undoes as one step');

const sent: number[] = [];
const q = new LatestWins({ name: 't', write: async d => { await null; sent.push(d[0]); }, close: async () => {} }, assert.fail);
const first = q.send(() => new Uint8Array([1]));
void q.send(() => new Uint8Array([2]));
void q.send(() => new Uint8Array([3]));
await first;
assert.deepEqual(sent, [1, 3]);
console.log('all tests passed');
