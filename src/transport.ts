/**
 * USB CDC serial through Web Serial, with a WebUSB polyfill for Android, plus
 * a latest-wins send queue.
 *
 * Assumptions about the device:
 *  - It enumerates as a standard CDC-ACM serial port (an RP2040 running Serial does).
 *  - The baud rate is ignored on a native USB port, so one fixed value is passed
 *    because open() requires it.
 *  - Some firmware waits for DTR before it talks, so DTR and RTS are asserted.
 *  - Anything the device prints is read and discarded so its TX buffer never fills.
 */

import { serial as usbSerial, SerialPort as UsbSerialPort } from 'web-serial-polyfill';

export interface Transport {
  readonly name: string;
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
}

export type SerialPortLike = SerialPort | UsbSerialPort;

const BAUD = 115200;
const IS_ANDROID = /Android/i.test(navigator.userAgent);

/** Android's Web Serial support cannot see some CDC devices; use WebUSB there. */
function useUsbPolyfill(): boolean {
  return 'usb' in navigator && (IS_ANDROID || !('serial' in navigator));
}

export function serialSupported(): boolean {
  return useUsbPolyfill() || 'serial' in navigator;
}

/** Open a port. Pass one the site already has permission for, or omit it to show the chooser. */
export async function openSerial(onLost: () => void, existing?: SerialPortLike): Promise<Transport> {
  if (!existing && !serialSupported()) throw new Error('Web Serial is not available in this browser');
  const port: SerialPortLike = existing ?? (useUsbPolyfill()
    ? await usbSerial.requestPort()
    : await navigator.serial.requestPort());
  await port.open({ baudRate: BAUD, bufferSize: 32768 });
  await port.setSignals({ dataTerminalReady: true, requestToSend: true }).catch(() => {});
  const polyfill = port instanceof UsbSerialPort;
  if (polyfill) navigator.usb.addEventListener('disconnect', onLost);
  else port.addEventListener('disconnect', onLost, { once: true });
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
      if (polyfill) navigator.usb.removeEventListener('disconnect', onLost);
      else port.removeEventListener('disconnect', onLost);
      await reader.cancel().catch(() => {});
      await drained;
      await writer.abort().catch(() => {});
      writer.releaseLock();
      await port.close();
    },
  };
}

/** A port the user already approved and that is plugged in now, if any. */
export async function grantedPort(): Promise<SerialPortLike | undefined> {
  try {
    if (useUsbPolyfill()) return (await usbSerial.getPorts())[0];
    if ('serial' in navigator) return (await navigator.serial.getPorts())[0];
  } catch { /* blocked */ }
  return undefined;
}

/** Call back when an approved device is plugged in. */
export function onPortPlugged(cb: (port: SerialPortLike) => void) {
  try {
    if (useUsbPolyfill()) {
      navigator.usb.addEventListener('connect', e => {
        const device = (e as Event & { device?: USBDevice }).device;
        if (!device) return;
        try { cb(new UsbSerialPort(device)); } catch { /* not a CDC serial device */ }
      });
      return;
    }
    if ('serial' in navigator) navigator.serial.addEventListener('connect', e => cb(e.target as SerialPort));
  } catch { /* blocked */ }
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
