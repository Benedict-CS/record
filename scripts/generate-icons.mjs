#!/usr/bin/env node
/**
 * Generates every PWA / favicon asset for 記帳本 from one description of the
 * app mark: a green ring around a white disc (a coin), centred on paper.
 *
 * Zero runtime dependencies — shapes are rasterised with supersampling and the
 * PNG / ICO containers are written by hand (node:zlib supplies the deflate).
 *
 * Run with `node scripts/generate-icons.mjs` after changing the mark.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// PNG / ICO containers
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(
    crc32(Buffer.concat([Buffer.from(type, "ascii"), data])),
    data.length + 8,
  );
  return out;
}

/** Encodes an RGBA byte buffer as an 8-bit truecolour+alpha PNG. */
function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const stride = size * 4;
  const raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (stride + 1);
    // Filter 2 (Up) keeps the flat background cheap for deflate.
    raw[rowStart] = y === 0 ? 0 : 2;
    for (let x = 0; x < stride; x += 1) {
      const value = rgba[y * stride + x];
      const above = y === 0 ? 0 : rgba[(y - 1) * stride + x];
      raw[rowStart + 1 + x] = (value - above) & 0xff;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Packs PNG payloads into an .ico (PNG-in-ICO, supported since IE11). */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = header.length + dir.length;
  entries.forEach((entry, index) => {
    const at = index * 16;
    dir[at] = entry.size >= 256 ? 0 : entry.size;
    dir[at + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[at + 2] = 0; // palette size
    dir[at + 3] = 0; // reserved
    dir.writeUInt16LE(1, at + 4); // colour planes
    dir.writeUInt16LE(32, at + 6); // bits per pixel
    dir.writeUInt32LE(entry.data.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += entry.data.length;
  });

  return Buffer.concat([header, dir, ...entries.map((entry) => entry.data)]);
}

// ---------------------------------------------------------------------------
// The mark
// ---------------------------------------------------------------------------

const PAPER = [0xf3, 0xef, 0xe6];
const ACCENT = [0x0f, 0x7a, 0x5f];
const SURFACE = [0xff, 0xfd, 0xf8];

const SUPERSAMPLE = 8;

/**
 * @param {number} size  output edge length in px
 * @param {object} mark  radii are fractions of the edge length
 * @param {number[] | null} mark.background  null = transparent
 * @param {number} mark.outer  ring radius (≥ 1 fills the whole canvas green)
 * @param {number} mark.inner  white disc radius
 */
function renderIcon(size, { background, outer, inner }) {
  const rgba = Buffer.alloc(size * size * 4);
  const perPixel = SUPERSAMPLE * SUPERSAMPLE;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sum = [0, 0, 0];
      let covered = 0;
      for (let i = 0; i < perPixel; i += 1) {
        const dx = (x + ((i % SUPERSAMPLE) + 0.5) / SUPERSAMPLE) / size - 0.5;
        const dy = (y + (Math.floor(i / SUPERSAMPLE) + 0.5) / SUPERSAMPLE) / size - 0.5;
        const r = Math.hypot(dx, dy);
        const color = r <= inner ? SURFACE : r <= outer ? ACCENT : background;
        if (!color) continue;
        covered += 1;
        for (let c = 0; c < 3; c += 1) sum[c] += color[c];
      }
      if (covered === 0) continue;
      const at = (y * size + x) * 4;
      for (let c = 0; c < 3; c += 1) rgba[at + c] = Math.round(sum[c] / covered);
      rgba[at + 3] = Math.round((covered / perPixel) * 255);
    }
  }
  return rgba;
}

const png = (size, mark) => encodePng(renderIcon(size, mark), size);

/** Home screen: the ring on paper. */
const APP = { background: PAPER, outer: 0.36, inner: 0.22 };
/** Android crops maskable icons itself, so green goes to the edge. */
const MASKABLE = { background: PAPER, outer: 1, inner: 0.22 };
/** 16–48 px: no padding, or the ring is a few pixels wide. */
const TAB = { background: null, outer: 0.48, inner: 0.29 };

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

const files = [
  ["public/icons/icon-192.png", png(192, APP)],
  ["public/icons/icon-512.png", png(512, APP)],
  ["public/icons/icon-512-maskable.png", png(512, MASKABLE)],
  // iOS home screen: opaque, full-bleed (iOS applies its own rounding).
  ["public/icons/apple-touch-icon-180.png", png(180, APP)],
  ["src/app/apple-icon.png", png(180, APP)],
  ["src/app/icon.png", png(192, APP)],
  ["public/icons/favicon-32.png", png(32, TAB)],
  [
    "src/app/favicon.ico",
    // 32 first: Next reports the first entry's size on the emitted <link>.
    encodeIco([32, 16, 48].map((size) => ({ size, data: png(size, TAB) }))),
  ],
];

for (const [target, data] of files) {
  const path = join(ROOT, target);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  console.log(
    `${relative(ROOT, path).replace(/\\/g, "/")} — ${(data.length / 1024).toFixed(1)} kB`,
  );
}
