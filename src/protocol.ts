/**
 * Wire format (little endian):
 *
 *   A5 5A | type u8 | seq u8 | len u16 | payload[len] | crc u16
 *
 * CRC-16/CCITT-FALSE over type..payload.
 * FRAME payload: rate u32 (samples/s), then N x { x u16, y u16 }.
 *   x, y are 0..4095. Bit 15 of x set = beam blanked.
 * The device swaps in a FRAME atomically and loops it until the next one.
 */
import type { BeamPoint } from './vectorize.ts';

export const MSG = { FRAME: 0x01, CLEAR: 0x02 } as const;
export const BLANK_BIT = 0x8000;

export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export function packet(type: number, seq: number, payload = new Uint8Array(0)): Uint8Array<ArrayBuffer> {
  if (payload.length > 0xffff) throw new RangeError('payload too large');
  const buf = new Uint8Array(8 + payload.length);
  const view = new DataView(buf.buffer);
  buf.set([0xa5, 0x5a, type, seq & 0xff]);
  view.setUint16(4, payload.length, true);
  buf.set(payload, 6);
  view.setUint16(6 + payload.length, crc16(buf.subarray(2, 6 + payload.length)), true);
  return buf;
}

export function framePacket(seq: number, points: BeamPoint[], rate: number): Uint8Array<ArrayBuffer> {
  const payload = new Uint8Array(4 + points.length * 4);
  const view = new DataView(payload.buffer);
  view.setUint32(0, rate, true);
  points.forEach((p, i) => {
    view.setUint16(4 + i * 4, p.x | (p.blank ? BLANK_BIT : 0), true);
    view.setUint16(6 + i * 4, p.y, true);
  });
  return packet(MSG.FRAME, seq, payload);
}
