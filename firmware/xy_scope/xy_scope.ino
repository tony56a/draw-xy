// XY scope renderer for the XY Draw web page (RP2040/RP2350, arduino-pico core).
// I2S left = X, right = Y. Core 0 receives frames over USB, core 1 plays them.
#include <I2S.h>
#include <atomic>
#include <math.h>
#include "parser.h"

constexpr int PIN_BCLK = 2;           // LRCK is automatically 21
constexpr int PIN_DATA = 4;
constexpr uint32_t DEFAULT_RATE = 192000;
constexpr int32_t AMPLITUDE = 30000;

struct Frame {
  uint32_t rate;
  size_t count;
  int16_t x[MAX_POINTS], y[MAX_POINTS];
};

static Frame frames[2];
static int front = 0;                  // changed by core 1, only while pending is set
static std::atomic<bool> pending{false};
static std::atomic<bool> ready{false};
static Parser parser;
static I2S i2s(OUTPUT);

// Wire coordinates 0..4095 to signed I2S samples.
static int16_t toSample(uint16_t v) {
  return int32_t(2 * (v & 0x0FFF) - 4095) * AMPLITUDE / 4095;
}

// Core 0 only, and only while !pending, so core 1 is not touching the back buffer.
static void publish() {
  Frame &f = frames[front ^ 1];
  const uint8_t *p = parser.payload();
  const size_t len = parser.length();
  if (parser.type() == MSG_CLEAR) {
    f.rate = DEFAULT_RATE;
    f.count = 0;
  } else if (parser.type() == MSG_FRAME && len >= 4 && len % 4 == 0) {
    f.rate = p[0] | (p[1] << 8) | (uint32_t(p[2]) << 16) | (uint32_t(p[3]) << 24);
    f.rate = constrain(f.rate, 8000u, 384000u);
    f.count = (len - 4) / 4;
    p += 4;
    for (size_t i = 0; i < f.count; i++, p += 4) {
      // Bit 15 of x (blank) is masked off: there is no Z channel here.
      f.x[i] = toSample(p[0] | (p[1] << 8));
      f.y[i] = toSample(p[2] | (p[3] << 8));
    }
  } else {
    return;
  }
  pending.store(true);
}

void setup() {
  Serial.begin(921600);                // USB CDC, the baud rate is ignored

  Frame &f = frames[0];                // boot pattern: circle
  f.rate = DEFAULT_RATE;
  f.count = 256;
  for (int i = 0; i < 256; i++) {
    f.x[i] = AMPLITUDE * cosf(2 * PI * i / 256);
    f.y[i] = AMPLITUDE * sinf(2 * PI * i / 256);
  }
  ready.store(true);
}

void loop() {
  static uint8_t chunk[4096];
  static size_t pos = 0, have = 0;
  static uint32_t lastByte = 0;
  if (parser.busy() && millis() - lastByte > 200) parser.reset();  // host gave up mid-packet

  // While a swap is pending, leave data unread (backpressure to the USB buffer).
  while (!pending.load()) {
    if (pos == have) {
      const int avail = Serial.available();
      if (avail <= 0) break;
      have = Serial.readBytes((char *)chunk, avail < (int)sizeof chunk ? avail : sizeof chunk);
      pos = 0;
      if (have == 0) break;
      lastByte = millis();
    }
    size_t used;
    const bool ok = parser.feed(chunk + pos, have - pos, used);
    pos += used;
    if (ok) publish();
  }
}

void setup1() {
  while (!ready.load()) {}
  i2s.setBCLK(PIN_BCLK);
  i2s.setDATA(PIN_DATA);
  i2s.setBitsPerSample(16);
  i2s.begin(DEFAULT_RATE);
}

void loop1() {
  static uint32_t rate = DEFAULT_RATE;
  static size_t i = 0;

  if (i >= frames[front].count) i = 0;
  if (i == 0 && pending.load()) {      // swap only between passes, so no tearing
    front ^= 1;
    pending.store(false);
    if (frames[front].rate != rate) {
      rate = frames[front].rate;
      i2s.setFrequency(rate);
    }
  }

  const Frame &f = frames[front];
  if (f.count == 0) {
    i2s.write16(0, 0);                 // cleared: beam parks at centre
    return;
  }
  i2s.write16(f.x[i], f.y[i]);         // blocks when the DMA buffers are full
  i++;
}
