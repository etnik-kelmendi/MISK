/**
 * Draws the MISK app icons (a white "M" on the brand green) and writes them to public/icons.
 * Run with `npm run icons` after changing the mark or the colours; the PNGs are committed.
 * Plain Node, no dependencies: the shapes are filled with 4×4 supersampling and written as PNG by hand.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

/** Brand green (--brand in src/index.css) and white. */
const GREEN = [0x0b, 0x7a, 0x55];
const WHITE = [0xff, 0xff, 0xff];

/** The "M", as one outline in a 100×100 box, centred on (50, 50). */
const M = [
  [26, 72],
  [26, 28],
  [37, 28],
  [50, 47],
  [63, 28],
  [74, 28],
  [74, 72],
  [63, 72],
  [63, 46],
  [50, 64],
  [37, 46],
  [37, 72],
];

/**
 * Every icon the app links to. "any" icons are a rounded square with clear corners; "full" ones fill the whole
 * square, because Android crops maskable icons to its own shape and iOS fills clear pixels with black.
 * Maskable icons draw the M smaller, inside the safe circle (80% of the width).
 */
const ICONS = [
  { file: 'favicon-32.png', size: 32, shape: 'rounded', scale: 1 },
  { file: 'icon-192.png', size: 192, shape: 'rounded', scale: 1 },
  { file: 'icon-512.png', size: 512, shape: 'rounded', scale: 1 },
  { file: 'maskable-192.png', size: 192, shape: 'full', scale: 0.8 },
  { file: 'maskable-512.png', size: 512, shape: 'full', scale: 0.8 },
  { file: 'apple-touch-icon.png', size: 180, shape: 'full', scale: 0.9 },
];

/** Corner radius of the rounded square, in the 100-unit box. */
const RADIUS = 22;
const SAMPLES = 4;

function insideRoundedSquare(x, y) {
  const cx = Math.min(Math.max(x, RADIUS), 100 - RADIUS);
  const cy = Math.min(Math.max(y, RADIUS), 100 - RADIUS);
  return (x - cx) ** 2 + (y - cy) ** 2 <= RADIUS ** 2;
}

/** Even-odd point-in-polygon test. */
function insidePolygon(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function scaled(points, scale) {
  return points.map(([x, y]) => [50 + (x - 50) * scale, 50 + (y - 50) * scale]);
}

/** RGBA pixels of one icon, with straight (not premultiplied) alpha. */
function render({ size, shape, scale }) {
  const mark = scaled(M, scale);
  const pixels = Buffer.alloc(size * size * 4);
  const step = 100 / size / SAMPLES;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let background = 0;
      let glyph = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (px * SAMPLES + sx + 0.5) * step;
          const y = (py * SAMPLES + sy + 0.5) * step;
          const inBackground = shape === 'full' || insideRoundedSquare(x, y);
          if (inBackground) background += 1;
          if (inBackground && insidePolygon(mark, x, y)) glyph += 1;
        }
      }
      const total = SAMPLES * SAMPLES;
      const offset = (py * size + px) * 4;
      if (background === 0) continue;
      const white = glyph / background;
      for (let c = 0; c < 3; c += 1) pixels[offset + c] = Math.round(GREEN[c] * (1 - white) + WHITE[c] * white);
      pixels[offset + 3] = Math.round((background / total) * 255);
    }
  }
  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

function png(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  // Each row starts with filter type 0 (none).
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function svg() {
  const hex = (rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  const path = `M${M.map(([x, y]) => `${x} ${y}`).join('L')}Z`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<rect width="100" height="100" rx="${RADIUS}" fill="${hex(GREEN)}"/>` +
    `<path d="${path}" fill="${hex(WHITE)}"/></svg>\n`
  );
}

mkdirSync(OUT_DIR, { recursive: true });
for (const icon of ICONS) {
  writeFileSync(join(OUT_DIR, icon.file), png(icon.size, render(icon)));
  console.log(`icons/${icon.file} (${icon.size}×${icon.size})`);
}
writeFileSync(join(OUT_DIR, 'favicon.svg'), svg());
console.log('icons/favicon.svg');
