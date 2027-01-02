import esbuild from 'esbuild';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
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

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// Signed Distance Function for rounded box centered at (cx, cy) with half-extents (hx, hy) and corner radius r
function sdRoundBox(px, py, cx, cy, hx, hy, r) {
  const qx = Math.abs(px - cx) - hx + r;
  const qy = Math.abs(py - cy) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Signed Distance Function for line capsule between A(ax,ay) and B(bx,by) with radius r
function sdCapsule(px, py, ax, ay, bx, by, r) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

/**
 * Evaluates normalized [0..1]x[0..1] icon sample returning linear RGBA [0..255].
 * Design: Vibrant macOS/Linear-grade warm Sunrise Amber-to-Coral Squircle (#fbbf24 -> #ea580c)
 * with crisp bright-white tilted Bookmark/Sticky-Note + Pushpin & AI Sparkle silhouette!
 */
function sampleIcon(u, v) {
  // 1. Outer macOS squircle background
  const dBg = sdRoundBox(u, v, 0.5, 0.5, 0.455, 0.455, 0.22);
  if (dBg > 0.015) return [0, 0, 0, 0];

  const bgAlpha = 1 - smoothstep(-0.008, 0.008, dBg);

  // Diagonal luminous amber -> vibrant orange gradient
  const gradT = clamp01((u * 0.45 + v * 0.75 - 0.1));
  // Top-left: #fbbf24 (251, 191, 36) -> Mid: #f59e0b (245, 158, 11) -> Bottom-right: #ea580c (234, 88, 12)
  let r = 252 - gradT * 20;
  let g = 196 - gradT * 108;
  let b = 38 - gradT * 26;

  // Subtle top glass rim highlight
  const rim = Math.exp(-Math.pow((v - 0.07) * 14, 2)) * 0.22;
  r = Math.min(255, r + rim * 255);
  g = Math.min(255, g + rim * 255);
  b = Math.min(255, b + rim * 255);

  // 2. Crisp Bright-White Geometric Sticky-Note Card + Separated AI Sparkle Star SDF
  // Main sticky note card on bottom-left with clean folded corner
  let dCard = sdRoundBox(u, v, 0.435, 0.555, 0.225, 0.23, 0.058);
  const cutPlane = u + v - 1.135;
  dCard = Math.max(dCard, cutPlane);

  // Two crisp horizontal text lines inside the white sticky card
  const dLine1 = sdCapsule(u, v, 0.295, 0.475, 0.535, 0.475, 0.028);
  const dLine2 = sdCapsule(u, v, 0.295, 0.59, 0.455, 0.59, 0.028);
  const dNoteWithLines = Math.max(dCard, -Math.min(dLine1, dLine2));

  // Cleanly separated 4-point AI Sparkle star at top-right (cx=0.745, cy=0.255)
  const sx = Math.abs(u - 0.745);
  const sy = Math.abs(v - 0.255);
  const starR = 0.138;
  const starVal = Math.pow(sx / starR, 0.62) + Math.pow(sy / starR, 0.62) - 1.0;
  const dStar = starVal * 0.13;

  const dForeground = Math.min(dNoteWithLines, dStar);

  // Soft drop shadow matching the clipped card & star
  const dCardShadow = Math.max(
    sdRoundBox(u, v - 0.022, 0.435, 0.555, 0.225, 0.23, 0.058),
    u + (v - 0.022) - 1.135
  );
  const dStarShadow =
    (Math.pow(Math.abs(u - 0.745) / starR, 0.62) +
      Math.pow(Math.abs(v - 0.277) / starR, 0.62) -
      1.0) *
    0.13;
  const dShadow = Math.min(dCardShadow, dStarShadow);
  const shadowMask = (1 - smoothstep(-0.015, 0.032, dShadow)) * 0.2;
  r *= 1 - shadowMask;
  g *= 1 - shadowMask;
  b *= 1 - shadowMask;

  // Subtle translucent cream dog-ear fold triangle on the clipped corner
  const dFlap = Math.max(
    sdRoundBox(u, v, 0.435, 0.555, 0.225, 0.23, 0.058),
    Math.max(-(u + v - 1.135), Math.max(0.47 - u, 0.59 - v))
  );
  const flapMask = (1 - smoothstep(-0.008, 0.008, dFlap)) * 0.55;
  r = r * (1 - flapMask) + 255 * flapMask;
  g = g * (1 - flapMask) + 237 * flapMask;
  b = b * (1 - flapMask) + 213 * flapMask;

  // Blend pure crisp white foreground glyph
  const fgMask = 1 - smoothstep(-0.009, 0.009, dForeground);
  r = r * (1 - fgMask) + 255 * fgMask;
  g = g * (1 - fgMask) + 255 * fgMask;
  b = b * (1 - fgMask) + 255 * fgMask;

  return [Math.round(r), Math.round(g), Math.round(b), Math.round(bgAlpha * 255)];
}

/**
 * Renders a razor-sharp 4x4 Supersampled Anti-Aliased (16 samples/px) PNG icon.
 */
function generateCrispRetinaIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const grid = 4; // 4x4 SSAA

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0; // PNG filter type 0
    for (let x = 0; x < size; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;

      for (let sy = 0; sy < grid; sy++) {
        const v = (y + (sy + 0.5) / grid) / size;
        for (let sx = 0; sx < grid; sx++) {
          const u = (x + (sx + 0.5) / grid) / size;
          const [r, g, b, a] = sampleIcon(u, v);
          // Premultiplied alpha accumulation prevents dark fringes on edges!
          const alphaNorm = a / 255;
          sr += r * alphaNorm;
          sg += g * alphaNorm;
          sb += b * alphaNorm;
          sa += alphaNorm;
        }
      }

      const samples = grid * grid;
      const finalAlpha = sa / samples;
      const px = rowOffset + 1 + x * 4;
      if (finalAlpha <= 0.001) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
      } else {
        raw[px] = Math.min(255, Math.round(sr / sa));
        raw[px + 1] = Math.min(255, Math.round(sg / sa));
        raw[px + 2] = Math.min(255, Math.round(sb / sa));
        raw[px + 3] = Math.min(255, Math.round(finalAlpha * 255));
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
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

async function bundleKatexAssets() {
  const sharedRequire = createRequire(path.resolve(rootDir, '../shared/package.json'));
  const katexCssSrc = sharedRequire.resolve('katex/dist/katex.min.css');
  const katexDistDir = path.dirname(katexCssSrc);
  const katexFontsSrcDir = path.join(katexDistDir, 'fonts');
  const katexFontsDestDir = path.join(distDir, 'fonts');

  await fs.mkdir(katexFontsDestDir, { recursive: true });
  const fontFiles = await fs.readdir(katexFontsSrcDir);
  for (const file of fontFiles) {
    if (file.endsWith('.woff2')) {
      await fs.copyFile(path.join(katexFontsSrcDir, file), path.join(katexFontsDestDir, file));
    }
  }

  const rawCss = await fs.readFile(katexCssSrc, 'utf8');
  const woff2OnlyCss = rawCss.replace(
    /,url\(fonts\/[^)]+\.woff\)\s*format\("woff"\),url\(fonts\/[^)]+\.ttf\)\s*format\("truetype"\)/g,
    ''
  );
  await fs.writeFile(path.join(distDir, 'katex.min.css'), woff2OnlyCss, 'utf8');
}

async function build() {
  await fs.rm(distDir, { recursive: true, force: true });
  await copyDir(publicDir, distDir);
  await bundleKatexAssets();

  const iconsDir = path.join(distDir, 'icons');
  await fs.mkdir(iconsDir, { recursive: true });
  for (const size of [16, 32, 48, 64, 128]) {
    await fs.writeFile(path.join(iconsDir, `icon${size}.png`), generateCrispRetinaIconPng(size));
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
