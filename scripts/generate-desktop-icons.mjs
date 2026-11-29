#!/usr/bin/env node
/**
 * Generates crisp RGBA PNG, Windows ICO, and macOS ICNS icons for Tauri v2
 * (`src-tauri/icons/`) using zero external native dependencies.
 */

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, "..", "src-tauri", "icons");
mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function makeDossierPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const rCorner = Math.round(size * 0.22);

  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const i = row + 1 + x * 4;
      const dx = Math.max(rCorner - x, 0, x - (size - 1 - rCorner));
      const dy = Math.max(rCorner - y, 0, y - (size - 1 - rCorner));
      if (dx * dx + dy * dy > rCorner * rCorner) {
        raw[i] = 0;
        raw[i + 1] = 0;
        raw[i + 2] = 0;
        raw[i + 3] = 0;
        continue;
      }

      const nx = x / size;
      const ny = y / size;
      const inSpine = nx >= 0.30 && nx <= 0.42 && ny >= 0.24 && ny <= 0.76;
      const cx = (nx - 0.42) / 0.30;
      const cy = (ny - 0.50) / 0.26;
      const d2 = cx * cx + cy * cy;
      const inArc = nx >= 0.40 && d2 <= 1.0 && d2 >= 0.36;

      if (inSpine || inArc) {
        raw[i] = 248;
        raw[i + 1] = 247;
        raw[i + 2] = 244;
        raw[i + 3] = 255;
      } else {
        raw[i] = 24;
        raw[i + 1] = 24;
        raw[i + 2] = 27;
        raw[i + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeIcns(entries) {
  const chunks = entries.map(([osType, pngBuf]) => {
    const hdr = Buffer.alloc(8);
    hdr.write(osType, 0, 4, "ascii");
    hdr.writeUInt32BE(8 + pngBuf.length, 4);
    return Buffer.concat([hdr, pngBuf]);
  });
  const body = Buffer.concat(chunks);
  const fileHdr = Buffer.alloc(8);
  fileHdr.write("icns", 0, 4, "ascii");
  fileHdr.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([fileHdr, body]);
}

const p32 = makeDossierPng(32);
const p128 = makeDossierPng(128);
const p256 = makeDossierPng(256);
const p512 = makeDossierPng(512);

writeFileSync(path.join(outDir, "32x32.png"), p32);
writeFileSync(path.join(outDir, "128x128.png"), p128);
writeFileSync(path.join(outDir, "128x128@2x.png"), p256);
writeFileSync(path.join(outDir, "icon.png"), p512);

// Windows ICO container embedding both 32x32 and 256x256 PNG frames.
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2); // ICO type
header.writeUInt16LE(2, 4); // 2 images

const entry1 = Buffer.alloc(16);
entry1[0] = 32;
entry1[1] = 32;
entry1.writeUInt16LE(1, 4);
entry1.writeUInt16LE(32, 6);
entry1.writeUInt32LE(p32.length, 8);
entry1.writeUInt32LE(6 + 32, 12);

const entry2 = Buffer.alloc(16);
entry2[0] = 0; // 0 represents 256px in ICO format
entry2[1] = 0;
entry2.writeUInt16LE(1, 4);
entry2.writeUInt16LE(32, 6);
entry2.writeUInt32LE(p256.length, 8);
entry2.writeUInt32LE(6 + 32 + p32.length, 12);

writeFileSync(path.join(outDir, "icon.ico"), Buffer.concat([header, entry1, entry2, p32, p256]));

// macOS ICNS container embedding standard PNG icon types (macOS 10.7+ Retina & standard).
const icns = makeIcns([
  ["ic07", p128], // 128x128
  ["ic08", p256], // 256x256
  ["ic09", p512], // 512x512
  ["ic13", p256], // 128x128@2x
  ["ic14", p512], // 256x256@2x
]);
writeFileSync(path.join(outDir, "icon.icns"), icns);

console.log("[desktop:icons] Generated:", readdirSync(outDir).sort().join(", "));
