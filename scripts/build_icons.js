// Generates the PWA icons in public/icons/ with no dependencies (hand-rolled PNG encoder).
// Usage: node scripts/build_icons.js
// Design: rounded dark tile with a bold white "750" in a 5x7 pixel font, plus an accent underline.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'public', 'icons');
const BG = [24, 24, 27], FG = [255, 255, 255], ACCENT = [59, 130, 212];

// 5x7 glyphs for the digits we need.
const GLYPH = {
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
};

function crc32(buf) {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// opts.rounded: transparent rounded corners ("any" icons); otherwise a full-bleed square (maskable / apple-touch).
// opts.scale: size of the artwork relative to the canvas (maskable keeps it inside the 80% safe zone).
function icon(size, { rounded, scale }) {
  const SS = 3;                                           // supersampling for smooth edges
  const text = '750', cols = 5, rows = 7, gap = 1;
  const gw = text.length * cols + (text.length - 1) * gap;
  const unit = (size * scale) / gw;                        // pixel-font cell size
  const tw = gw * unit, th = rows * unit;
  const x0 = (size - tw) / 2, y0 = (size - th) / 2 - size * 0.04;
  const radius = size * 0.22;
  const sample = (px, py) => {
    if (rounded) {
      const cx = Math.min(Math.max(px, radius), size - radius), cy = Math.min(Math.max(py, radius), size - radius);
      if ((px - cx) ** 2 + (py - cy) ** 2 > radius * radius) return null;
    }
    const gx = Math.floor((px - x0) / unit), gy = Math.floor((py - y0) / unit);
    if (gy >= 0 && gy < rows && gx >= 0 && gx < gw) {
      const ch = Math.floor(gx / (cols + gap)), cx2 = gx % (cols + gap);
      if (cx2 < cols && text[ch] && GLYPH[text[ch]][gy][cx2] === '1') return FG;
    }
    if (py >= y0 + th + unit * 1.1 && py < y0 + th + unit * 1.9 && px >= x0 && px < x0 + tw) return ACCENT;
    return BG;
  };
  return png(size, (x, y) => {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const c = sample(x + (sx + .5) / SS, y + (sy + .5) / SS);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    return a ? [Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round(255 * a / (SS * SS))] : [0, 0, 0, 0];
  });
}

fs.mkdirSync(OUT, { recursive: true });
const files = {
  'icon-192.png': icon(192, { rounded: true, scale: 0.72 }),
  'icon-512.png': icon(512, { rounded: true, scale: 0.72 }),
  'maskable-512.png': icon(512, { rounded: false, scale: 0.56 }),   // inside the 80% maskable safe zone
  'apple-touch-icon.png': icon(180, { rounded: false, scale: 0.72 }), // iOS applies its own rounding
};
for (const [name, buf] of Object.entries(files)) {
  fs.writeFileSync(path.join(OUT, name), buf);
  console.log(`public/icons/${name} (${buf.length} bytes)`);
}
