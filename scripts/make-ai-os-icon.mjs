/**
 * AI OS — application icon generator (zero dependencies).
 *
 * Produces desktop/assets/ai-os.ico (256x256, single PNG-compressed entry)
 * and desktop/assets/ai-os.png from a simple original geometric mark:
 * a dark rounded square with a teal "A" (two strokes + crossbar).
 * No fonts, no copyrighted assets. Reproducible: rerun to regenerate.
 *
 * Usage: node scripts/make-ai-os-icon.mjs
 */

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 256;
const here = dirname(fileURLToPath(import.meta.url));
const ASSET_DIR = join(here, "..", "desktop", "assets");

/* ---------------- drawing (supersampled, 8x8 per pixel) ---------------- */

const SS = 8;
const BG = [16, 20, 28]; // #10141c
const STROKE = [82, 224, 196]; // teal
const BORDER = [38, 50, 66];

function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax, aby = by - ay;
  const apx = px - ax, apy = py - ay;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / (abx * abx + aby * aby)));
  return Math.hypot(apx - abx * t, apy - aby * t);
}

const H = SIZE / 2;
const M = 44; // margin
const L = 22; // stroke half-width

const leftA = { x: H - 46, y: SIZE - M, ax: H - 22, ay: M };
const rightA = { x: H + 46, y: SIZE - M, ax: H + 22, ay: M };
const barA = { x: M + 8, y: H + 2, bx: SIZE - M - 8, by: H + 2 };

function distanceToMark(px, py) {
  const left = sdSegment(px, py, leftA.x, leftA.y, leftA.ax, leftA.ay);
  const right = sdSegment(px, py, rightA.x, rightA.y, rightA.ax, rightA.ay);
  const bar = sdSegment(px, py, barA.x, barA.y, barA.bx, barA.by);
  return Math.min(left, right, bar);
}

function colorAt(px, py) {
  // Background: rounded square with a thin border ring.
  const bg = sdRoundRect(px, py, H, H, H - 6, H - 6, 54);
  if (bg > 0) return [0, 0, 0, 0];
  const ring = sdRoundRect(px, py, H, H, H - 6, H - 6, 54);
  const inner = sdRoundRect(px, py, H, H, H - 11, H - 11, 49);
  const d = distanceToMark(px, py);
  if (d <= L) return [...STROKE, 255];
  if (inner > 0) return [...BORDER, 255];
  return [...BG, 255];
}

function render() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          const [cr, cg, cb, ca] = colorAt(px, py);
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
        }
      }
      const n = SS * SS;
      const idx = (y * SIZE + x) * 4;
      rgba[idx] = Math.round(r / (a || 1));
      rgba[idx + 1] = Math.round(g / (a || 1));
      rgba[idx + 2] = Math.round(b / (a || 1));
      rgba[idx + 3] = Math.round(a / n);
    }
  }
  return rgba;
}

/* ---------------- PNG encoding ---------------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodeIco(png, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count
  const entry = Buffer.alloc(16);
  entry[0] = size === 256 ? 0 : size; // width (0 = 256)
  entry[1] = size === 256 ? 0 : size; // height
  entry[2] = 0; // palette
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bit count
  entry.writeUInt32LE(png.length, 8); // size
  entry.writeUInt32LE(22, 12); // offset (6 + 16)
  return Buffer.concat([header, entry, png]);
}

/* ---------------- emit ---------------- */

const rgba = render();
const png = encodePng(rgba, SIZE);
const ico = encodeIco(png, SIZE);
mkdirSync(ASSET_DIR, { recursive: true });
writeFileSync(join(ASSET_DIR, "ai-os.ico"), ico);
writeFileSync(join(ASSET_DIR, "ai-os.png"), png);
console.log(`wrote ${join(ASSET_DIR, "ai-os.ico")} (${ico.length} bytes) and ai-os.png (${png.length} bytes)`);
