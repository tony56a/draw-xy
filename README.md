# XY Draw

Draw on a touch screen (or with a mouse), send the result to an XY oscilloscope renderer over USB serial.

## Run
    npm install
    npm run dev      # open the localhost URL in Chrome or Edge
    npm test
    npm run build    # dist/index.html, a single self-contained file

Web Serial needs Chrome or Edge (Chrome 148 or later on Android) and a secure context (localhost or https).
On Android the page uses the WebUSB serial polyfill, because Chrome's Web Serial does not see every CDC device there.

## Text
Pick **Text (T)**, type in the box (Enter-free, multi-line is fine), set the size, then click or
drag on the drawing to place it. The point you click is the top-left of the text. It is a
single-stroke Hershey font (`src/font.ts`), so the beam traces centre lines, and it is placed
as ordinary strokes, so undo, erase and travel optimization all work on it. Anything past the
screen edge is clipped. Text costs points: each stroke adds about 9 settle samples, so
long strings at small sizes can hit the 4096-point cap.

## Pipeline
strokes (-1..1, +y up) -> 12-bit DAC space -> Douglas-Peucker -> nearest-neighbour
ordering -> fixed-step resampling (even brightness) -> blanking and dwell samples.
If a frame exceeds 4096 points, the step is coarsened.

## Assumed device interface
All little endian:

    A5 5A | type u8 | seq u8 | len u16 | payload | crc16 u16

- CRC-16/CCITT-FALSE over type through end of payload.
- type 0x01 FRAME: rate u32 (samples/s), then N x {x u16, y u16}. Range 0..4095,
  bit 15 of x = beam off.
- type 0x02 CLEAR: empty payload.
- The device loops the latest good frame and swaps frames atomically. On a bad
  CRC it drops the packet and hunts for the next A5 5A.
- A max frame is 16,396 bytes, so the device needs two buffers of that size.

To match different hardware, change `src/protocol.ts` (format) and
`src/transport.ts` (link). `maxPoints` is in `src/vectorize.ts`.

## Firmware (RP2040/RP2350 + I2S DAC)
`firmware/xy_scope` uses the arduino-pico core. BCLK 20, LRCK 21, DATA 22,
left = X, right = Y. Flash it, then use **Connect Serial**. There is no Z
output, so travel moves are faintly visible.

## Touch UI and USB CDC (this version)
The page is built for Chrome on Android with the latest Web Serial (wired USB). Draw with a
finger or stylus, with tools in a thumb-height dock. Scope is a tab on a phone and a side panel on a wide
screen. Beam, import and preview settings sit behind the gear button in a sheet. The drawing is kept across reloads.

- **Link:** a single Connect button. Desktop uses Web Serial; Android uses the WebUSB serial polyfill (`web-serial-polyfill`) so CDC devices show up reliably. The baud field is gone.
- **Baud:** a native USB CDC port ignores it, so the page passes a fixed 115200 because open() requires a value.
- **DTR/RTS:** asserted after opening, for firmware that waits for the host.
- **Reconnect:** a port you approved once is reopened on load and whenever it is plugged back in, until you press Disconnect.
- **Drain:** anything the device prints is read and discarded so its TX buffer never fills.
- **Import:** a photo or picture is traced into strokes (`src/trace.ts`, `src/importer.ts`). On Android the picker offers the camera. The Detail setting caps the points it may use, and one Undo removes it.
- **Palm rejection:** while a stylus is in use, finger touches are ignored.
