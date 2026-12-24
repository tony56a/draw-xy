/**
 * USB CDC serial through Web Serial, plus a latest-wins send queue.
 *
 * Assumptions about the device:
 *  - It enumerates as a standard CDC-ACM serial port (an RP2040 running Serial does).
 *  - The baud rate is ignored on a native USB port, so one fixed value is passed
 *    because open() requires it.
 *  - Some firmware waits for DTR before it talks, so DTR and RTS are asserted.
 *  - Anything the device prints is read and discarded so its TX buffer never fills.
 */

export interface Transport {
  readonly name: string;
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
}

const BAUD = 115200;

/** Open a port. Pass one the site already has permission for, or omit it to show the chooser. */
export async function openSerial(onLost: () => void, existing?: SerialPort): Promise<Transport> {
  if (!('serial' in navigator)) throw new Error('Web Serial is not available in this browser');
  const port = existing ?? (await navigator.serial.requestPort());
  await port.open({ baudRate: BAUD, bufferSize: 32768 });
  await port.setSignals({ dataTerminalReady: true, requestToSend: true }).catch(() => {});
  port.addEventListener('disconnect', onLost, { once: true });
  const writer = port.writable!.getWriter();
  const reader = port.readable!.getReader();
  const drained = (async () => {
    try { while (!(await reader.read()).done); } catch { /* unplugged */ }
    finally { reader.releaseLock(); }
  })();
  return {
    name: 'USB serial',
    write: data => writer.write(data),
    async close() {
      port.removeEventListener('disconnect', onLost);
      await reader.cancel().catch(() => {});
      await drained;
      await writer.abort().catch(() => {});
      writer.releaseLock();
      await port.close();
    },
  };
}

/** A port the user already approved and that is plugged in now, if any. */
export async function grantedPort(): Promise<SerialPort | undefined> {
  if (!('serial' in navigator)) return undefined;
  try { return (await navigator.serial.getPorts())[0]; } catch { return undefined; }
}

/** Call back when an approved device is plugged in. */
export function onPortPlugged(cb: (port: SerialPort) => void) {
  if (!('serial' in navigator)) return;
  try { navigator.serial.addEventListener('connect', e => cb(e.target as SerialPort)); } catch { /* blocked */ }
}

/**
 * Keeps at most one write in flight and one pending. Newer frames replace the
 * pending one, so a fast drawer never builds up a backlog on a slow link.
 */
export class LatestWins {
  private pending: (() => Uint8Array<ArrayBuffer>) | null = null;
  private busy = false;
  private transport: Transport;
  private onError: (e: unknown) => void;

  constructor(transport: Transport, onError: (e: unknown) => void) {
    this.transport = transport;
    this.onError = onError;
  }

  async send(make: () => Uint8Array<ArrayBuffer>): Promise<void> {
    this.pending = make;
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.pending) {
        const next = this.pending;
        this.pending = null;
        await this.transport.write(next());
      }
    } catch (e) {
      this.pending = null;
      this.onError(e);
    } finally {
      this.busy = false;
    }
  }
}
