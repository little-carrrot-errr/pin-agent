import esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const publicDir = path.join(rootDir, 'public');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp amber-pin rounded-square PNG icon without requiring native canvas deps.
 */
function generatePinIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const center = (size - 1) / 2;
  const radius = size * 0.44;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;
      const dx = Math.abs(x - center);
      const dy = Math.abs(y - center);
      const corner = size * 0.24;
      const qx = Math.max(dx - (radius - corner), 0);
      const qy = Math.max(dy - (radius - corner), 0);
      const insideBg = qx * qx + qy * qy <= corner * corner;

      if (!insideBg) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Dark slate rounded badge (#0f172a) with warm amber sticky-pin center (#facc15 / #d97706)
      const pinHeadDist = Math.hypot(x - center, y - size * 0.36);
      const inPinHead = pinHeadDist <= size * 0.19;
      const inPinNeedle = Math.abs(x - center) <= Math.max(1, size * 0.045) && y >= size * 0.48 && y <= size * 0.76;

      if (inPinHead) {
        raw[px] = 250;
        raw[px + 1] = 204;
        raw[px + 2] = 21;
        raw[px + 3] = 255;
      } else if (inPinNeedle) {
        raw[px] = 245;
        raw[px + 1] = 158;
        raw[px + 2] = 11;
        raw[px + 3] = 255;
      } else {
        raw[px] = 15;
        raw[px + 1] = 23;
        raw[px + 2] = 42;
        raw[px + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(s, d);
    else await fs.copyFile(s, d);
  }
}

async function build() {
  await fs.rm(distDir, { recursive: true, force: true });
  await copyDir(publicDir, distDir);

  const iconsDir = path.join(distDir, 'icons');
  await fs.mkdir(iconsDir, { recursive: true });
  for (const size of [16, 48, 128]) {
    await fs.writeFile(path.join(iconsDir, `icon${size}.png`), generatePinIconPng(size));
  }

  const entries = ['background.ts', 'content.ts', 'options.ts', 'sidepanel.ts'];
  for (const entry of entries) {
    await esbuild.build({
      entryPoints: [path.join(rootDir, 'src', entry)],
      bundle: true,
      outfile: path.join(distDir, entry.replace(/\.ts$/, '.js')),
      format: 'iife',
      target: ['chrome114'],
      sourcemap: false,
      logLevel: 'info'
    });
  }
  console.log('[extension] Built unpacked Chrome MV3 extension -> packages/extension/dist');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
