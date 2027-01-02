import fs from 'node:fs/promises';
import path from 'node:path';
import {
  PIN_AGENT_SCRIPT_ID,
  PIN_AGENT_STYLE_ID,
  getSelfContainedScriptTag,
  getSelfContainedStyleTag,
  renderInlineAnchorHtml,
  renderStickyNoteCardHtml
} from '@pin-agent/html-runtime';
import { renderMathInHtmlFragment } from '@pin-agent/shared/math';
import { compactPathsInText, compactSourceReference } from './path-compactor.js';

import type {
  HtmlModifiedLocator,
  NoteTheme,
  StickyNotePayload,
  TextQuoteAnchor
} from '@pin-agent/shared';

const ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&times;': '×',
  '&rarr;': '→',
  '&larr;': '←',
  '&mdash;': '—',
  '&ndash;': '–'
};

interface VisibleProjection {
  text: string;
  /** For each char index in `text`, start offset in rawHtml */
  starts: number[];
  /** For each char index in `text`, end offset (exclusive) in rawHtml */
  ends: number[];
}

/**
 * Projects raw HTML onto visible text while tracking exact byte/char offsets in rawHtml.
 * Skips <script>, <style>, <!-- comments -->, and existing `.pa-sticky-note` / `.sticky-note` blocks
 * so text anchor matching never accidentally matches inside an existing sticky note!
 */
export function buildVisibleTextProjection(rawHtml: string): VisibleProjection {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  let i = 0;
  const len = rawHtml.length;

  while (i < len) {
    if (rawHtml.startsWith('<!--', i)) {
      const endComment = rawHtml.indexOf('-->', i + 4);
      i = endComment >= 0 ? endComment + 3 : len;
      continue;
    }

    if (rawHtml[i] === '<') {
      const tagEnd = rawHtml.indexOf('>', i);
      if (tagEnd < 0) break;
      const tagBody = rawHtml.slice(i + 1, tagEnd).trim();
      const tagNameMatch = tagBody.match(/^\/?([a-zA-Z0-9:-]+)/);
      const tagName = tagNameMatch ? tagNameMatch[1].toLowerCase() : '';
      const isClosing = tagBody.startsWith('/');

      if (
        !isClosing &&
        (tagName === 'script' || tagName === 'style' || tagName === 'head' || tagName === 'annotation')
      ) {
        const closeRe = new RegExp(`</${tagName}\\s*>`, 'ig');
        closeRe.lastIndex = tagEnd + 1;
        const m = closeRe.exec(rawHtml);
        i = m ? m.index + m[0].length : len;
        continue;
      }

      // Skip existing sticky-note card bodies & note-ref buttons so anchors match main article text
      if (
        !isClosing &&
        (tagName === 'div' || tagName === 'button') &&
        /\b(sticky-note|pa-sticky-note|note-ref|pa-note-ref)\b/.test(tagBody)
      ) {
        const blockRange = findBalancedElementEnd(rawHtml, i, tagName);
        if (blockRange > tagEnd) {
          i = blockRange;
          continue;
        }
      }

      i = tagEnd + 1;
      continue;
    }

    if (rawHtml[i] === '&') {
      const semi = rawHtml.indexOf(';', i);
      if (semi > i && semi - i <= 10) {
        const entity = rawHtml.slice(i, semi + 1);
        const decoded = decodeEntity(entity);
        if (decoded !== null) {
          for (const ch of decoded) {
            chars.push(ch);
            starts.push(i);
            ends.push(semi + 1);
          }
          i = semi + 1;
          continue;
        }
      }
    }

    chars.push(rawHtml[i]);
    starts.push(i);
    ends.push(i + 1);
    i++;
  }

  // Collapse runs of whitespace into single space just like browser Selection.toString() normalization
  const normChars: string[] = [];
  const normStarts: number[] = [];
  const normEnds: number[] = [];
  for (let k = 0; k < chars.length; k++) {
    const isWs = /\s/.test(chars[k]);
    if (isWs) {
      if (normChars.length > 0 && normChars[normChars.length - 1] === ' ') {
        normEnds[normEnds.length - 1] = ends[k];
        continue;
      }
      normChars.push(' ');
      normStarts.push(starts[k]);
      normEnds.push(ends[k]);
    } else {
      normChars.push(chars[k]);
      normStarts.push(starts[k]);
      normEnds.push(ends[k]);
    }
  }

  return {
    text: normChars.join(''),
    starts: normStarts,
    ends: normEnds
  };
}

function decodeEntity(entity: string): string | null {
  const lower = entity.toLowerCase();
  if (ENTITY_MAP[lower]) return ENTITY_MAP[lower];
  const dec = entity.match(/^&#(\d+);$/);
  if (dec) return String.fromCodePoint(Number(dec[1]));
  const hex = entity.match(/^&#x([0-9a-fA-F]+);$/);
  if (hex) return String.fromCodePoint(parseInt(hex[1], 16));
  return null;
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function locateTextQuoteInHtml(
  rawHtml: string,
  anchor: TextQuoteAnchor
): { rawStart: number; rawEnd: number } | null {
  const needle = normalizeWhitespace(anchor.exact);
  if (!needle) return null;

  const proj = buildVisibleTextProjection(rawHtml);
  const candidates: number[] = [];
  let pos = 0;
  while (pos <= proj.text.length - needle.length) {
    const idx = proj.text.indexOf(needle, pos);
    if (idx < 0) break;
    candidates.push(idx);
    pos = idx + 1;
  }

  if (candidates.length === 0) return null;

  const wantPrefix = normalizeWhitespace(anchor.prefix || '');
  const wantSuffix = normalizeWhitespace(anchor.suffix || '');

  let bestIdx = candidates[0];
  let bestScore = -1;

  for (const idx of candidates) {
    let score = 0;
    if (wantPrefix) {
      const actualPrefix = proj.text.slice(Math.max(0, idx - wantPrefix.length - 8), idx);
      score += suffixOverlapScore(actualPrefix.trimEnd(), wantPrefix);
    }
    if (wantSuffix) {
      const endIdx = idx + needle.length;
      const actualSuffix = proj.text.slice(endIdx, endIdx + wantSuffix.length + 8);
      score += prefixOverlapScore(actualSuffix.trimStart(), wantSuffix);
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  const rawStart = proj.starts[bestIdx];
  const rawEnd = proj.ends[bestIdx + needle.length - 1];
  return { rawStart, rawEnd };
}

function suffixOverlapScore(actual: string, expected: string): number {
  let score = 0;
  const minLen = Math.min(actual.length, expected.length);
  for (let i = 1; i <= minLen; i++) {
    if (actual[actual.length - i] === expected[expected.length - i]) score++;
    else break;
  }
  return score;
}

function prefixOverlapScore(actual: string, expected: string): number {
  let score = 0;
  const minLen = Math.min(actual.length, expected.length);
  for (let i = 0; i < minLen; i++) {
    if (actual[i] === expected[i]) score++;
    else break;
  }
  return score;
}

/**
 * Checks whether an HTML substring has balanced inline open/close tags so wrapping it in <mark>
 * won't produce overlapping tags.
 */
function hasBalancedTags(fragment: string): boolean {
  const voidTags = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'wbr']);
  const stack: string[] = [];
  const tagRe = /<\/?([a-zA-Z0-9:-]+)(?:\s[^>]*)?\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(fragment)) !== null) {
    const full = m[0];
    const name = m[1].toLowerCase();
    if (voidTags.has(name) || full.endsWith('/>')) continue;
    if (full.startsWith('</')) {
      if (stack.length === 0 || stack[stack.length - 1] !== name) return false;
      stack.pop();
    } else {
      stack.push(name);
    }
  }
  return stack.length === 0;
}

/**
 * If `rawStart` sits immediately after an opening inline tag (like `<code>` in `<code>pom.xml</code> ...`)
 * whose closing tag is inside `[rawStart, rawEnd]`, rewinds `rawStart` to include that opening tag
 * so `<mark>` wraps balanced `<mark><code>pom.xml</code> ...</mark>`.
 */
function normalizeBalancedInlineBounds(
  rawHtml: string,
  initialStart: number,
  initialEnd: number
): { safeStart: number; safeEnd: number } {
  const inlineTags = new Set(['code', 'strong', 'em', 'b', 'i', 'a', 'span', 'kbd', 'mark']);
  let safeStart = initialStart;
  let safeEnd = initialEnd;

  // 1. Rewind leading opening inline tags if selection starts at the first char inside `<tag>...`
  for (let pass = 0; pass < 3; pass++) {
    if (hasBalancedTags(rawHtml.slice(safeStart, safeEnd))) break;
    const before = rawHtml.slice(Math.max(0, safeStart - 120), safeStart);
    const m = before.match(/<([a-zA-Z0-9:-]+)(?:\s[^>]*)?>$/);
    if (!m) break;
    const tag = m[1].toLowerCase();
    if (!inlineTags.has(tag)) break;
    safeStart -= m[0].length;
  }

  // 2. Advance trailing closing inline tags if selection ends right before `</tag>`
  if (!hasBalancedTags(rawHtml.slice(safeStart, safeEnd))) {
    const closeRe = /<\/([a-zA-Z0-9:-]+)\s*>/g;
    closeRe.lastIndex = safeEnd;
    let m: RegExpExecArray | null;
    while ((m = closeRe.exec(rawHtml)) !== null) {
      const tag = m[1].toLowerCase();
      if (!inlineTags.has(tag) || m.index - safeEnd > 120) break;
      safeEnd = m.index + m[0].length;
      if (hasBalancedTags(rawHtml.slice(safeStart, safeEnd))) break;
    }
  } else {
    // Even if balanced (plain text inside `<code>foo bar</code>`), don't split an enclosing `<code>` or `<a>`
    const before = rawHtml.slice(Math.max(0, safeStart - 160), safeStart);
    const lastOpen = before.match(/<(code|a)\b[^>]*>(?:(?!<\/\1>)[\s\S])*$/i);
    if (lastOpen) {
      const closeTag = `</${lastOpen[1].toLowerCase()}>`;
      const closePos = rawHtml.toLowerCase().indexOf(closeTag, safeEnd);
      if (closePos >= 0 && closePos - safeEnd < 160) {
        safeStart -= lastOpen[0].indexOf('>') + 1 <= lastOpen[0].length ? 0 : 0;
        safeEnd = closePos + closeTag.length;
      }
    }
  }

  return { safeStart, safeEnd };
}

/**
 * Detects if `[rawStart, rawEnd]` falls inside an inline `<svg>...</svg>` element.
 * Injecting HTML `<mark>`, `<button>`, or `<div>` inside `<svg>` breaks SVG rendering,
 * so we return the `<svg>`'s closing offset (and any immediate `.diagram-scroll` wrapper close)
 * to place the `📌` badge and `.pa-sticky-note` card cleanly right beneath the SVG diagram!
 */
function findEnclosingSvgSafeAfterOffset(rawHtml: string, rawStart: number): number | null {
  const before = rawHtml.slice(0, rawStart);
  const lastSvgOpen = before.lastIndexOf('<svg');
  if (lastSvgOpen < 0) return null;
  const lastSvgClose = before.lastIndexOf('</svg>');
  if (lastSvgClose > lastSvgOpen) return null;

  const svgEnd = findBalancedElementEnd(rawHtml, lastSvgOpen, 'svg');
  if (svgEnd < rawStart) return null;

  // If `<svg>` is wrapped in a tight scroll wrapper `<div class="diagram-scroll"><svg>...</svg></div>`, step outside it
  const afterSvg = rawHtml.slice(svgEnd, svgEnd + 64);
  const closeScrollDiv = afterSvg.match(/^\s*<\/div>/i);
  if (closeScrollDiv) {
    const beforeSvg = rawHtml.slice(Math.max(0, lastSvgOpen - 120), lastSvgOpen);
    if (/diagram-scroll|svg-wrap/i.test(beforeSvg)) {
      return svgEnd + closeScrollDiv[0].length;
    }
  }
  return svgEnd;
}

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
]);

const INLINE_HTML_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'button',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'kbd',
  'label',
  'mark',
  'q',
  'rb',
  'rp',
  'rt',
  'rtc',
  'ruby',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var'
]);

const INSERT_AFTER_BLOCK_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'summary',
  'pre',
  'dt',
  'th'
]);

/**
 * Finds the cleanest HTML5-valid insertion point for `<div class="sticky-note pa-sticky-note">`
 * using balanced tag-depth scanning from `afterOffset` so nested inline tags or `<div class="qa-layer">`
 * containers never cause the sticky note to escape into a later chapter!
 * - Inside container blocks (`<div>`, `<li>`, `<td>`, `<blockquote>`, `<dd>`, `<section>`, `<article>`): right BEFORE closing tag
 * - Inside `<p>`, `<h1>..<h6>`, `<summary>`, `<pre>`: right AFTER closing tag (`<div>` inside `<p>` is invalid HTML5)
 */
function findCardInsertionOffset(rawHtml: string, afterOffset: number): { offset: number; indent: string } {
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  tagRe.lastIndex = afterOffset;
  let blockDepth = 0;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(rawHtml)) !== null) {
    const token = m[0];
    const tag = m[1].toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'svg') {
      if (!token.startsWith('</') && !token.endsWith('/>')) {
        const skipEnd = findBalancedElementEnd(rawHtml, m.index, tag);
        if (skipEnd > m.index) {
          tagRe.lastIndex = skipEnd;
          continue;
        }
      }
    }
    if (VOID_HTML_TAGS.has(tag) || token.endsWith('/>') || INLINE_HTML_TAGS.has(tag)) {
      continue;
    }

    const isClosing = token.startsWith('</');
    if (!isClosing) {
      blockDepth++;
      continue;
    }

    if (blockDepth > 0) {
      blockDepth--;
      continue;
    }

    // `blockDepth === 0` closing block tag -> this is our exact enclosing HTML block container!
    const lineStart = rawHtml.lastIndexOf('\n', m.index) + 1;
    const indentMatch = rawHtml.slice(lineStart, m.index).match(/^[ \t]*/);
    const indent = indentMatch ? indentMatch[0] : '  ';

    if (INSERT_AFTER_BLOCK_TAGS.has(tag)) {
      return { offset: m.index + token.length, indent };
    }
    return { offset: m.index, indent: indent + '  ' };
  }

  return { offset: afterOffset, indent: '  ' };
}

export function findBalancedElementEnd(rawHtml: string, openTagOffset: number, tagName: string): number {
  const re = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
  re.lastIndex = openTagOffset;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawHtml)) !== null) {
    const token = m[0];
    if (token.endsWith('/>')) continue;
    if (token.startsWith('</')) {
      depth--;
      if (depth === 0) return m.index + token.length;
    } else {
      depth++;
    }
  }
  return -1;
}

export function findElementRangeById(
  rawHtml: string,
  tagName: string,
  elementId: string
): { start: number; end: number } | null {
  const escapedId = elementId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<${tagName}\\b[^>]*\\bid=["']${escapedId}["'][^>]*>`, 'i');
  const m = openRe.exec(rawHtml);
  if (!m) return null;
  const end = findBalancedElementEnd(rawHtml, m.index, tagName);
  if (end < 0) return null;
  return { start: m.index, end };
}

export function ensureSelfContainedRuntimeInjected(rawHtml: string): string {
  let updated = rawHtml;

  if (!updated.includes(`id="${PIN_AGENT_STYLE_ID}"`)) {
    const styleTag = getSelfContainedStyleTag();
    const headClose = updated.search(/<\/head\s*>/i);
    if (headClose >= 0) {
      updated = updated.slice(0, headClose) + `  ${styleTag}\n` + updated.slice(headClose);
    } else {
      updated = `${styleTag}\n` + updated;
    }
  }

  if (!updated.includes(`id="${PIN_AGENT_SCRIPT_ID}"`)) {
    const scriptTag = getSelfContainedScriptTag();
    const bodyClose = updated.search(/<\/body\s*>/i);
    if (bodyClose >= 0) {
      updated = updated.slice(0, bodyClose) + `  ${scriptTag}\n` + updated.slice(bodyClose);
    } else {
      updated = updated + `\n${scriptTag}\n`;
    }
  }

  return updated;
}

export function applyNotePatchToHtmlString(
  rawHtml: string,
  note: StickyNotePayload,
  mode: 'insert' | 'update' | 'delete' = 'insert',
  defaultTheme: NoteTheme = 'amber'
): string {
  if (mode === 'delete') {
    return removeNoteFromHtmlString(rawHtml, note.id);
  }

  // Enforce zero absolute path leaks & render any remaining LaTeX ($...$, $$...$$) to offline MathML before patching disk!
  const sanitizedNote: StickyNotePayload = {
    ...note,
    sourceBadge: note.sourceBadge ? compactSourceReference(note.sourceBadge) : note.sourceBadge,
    leadHtml: note.leadHtml
      ? renderMathInHtmlFragment(compactPathsInText(note.leadHtml), 'mathml')
      : note.leadHtml,
    bodyHtml: renderMathInHtmlFragment(compactPathsInText(note.bodyHtml), 'mathml')
  };
  note = sanitizedNote;

  // Update existing note in place if mode === 'update' or note ID already exists in file
  const existingCard = findElementRangeById(rawHtml, 'div', note.id);
  if (mode === 'update' || existingCard) {
    if (!existingCard) {
      throw new Error(`未在 HTML 中找到待更新的便签 #${note.id}`);
    }
    const newCard = renderStickyNoteCardHtml(note, defaultTheme);
    let updated = rawHtml.slice(0, existingCard.start) + newCard + rawHtml.slice(existingCard.end);

    // Update inline button badge title as well
    const escapedId = note.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const btnRe = new RegExp(
      `<button\\b[^>]*\\bdata-note=["']${escapedId}["'][^>]*>[\\s\\S]*?<\\/button>`,
      'i'
    );
    const safeBadge = note.badgeTitle.replace(/^📌\s*/, '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    updated = updated.replace(
      btnRe,
      `<button type="button" class="pa-note-ref" data-note="${note.id}" aria-expanded="false">📌 ${safeBadge} <span class="note-arrow">▾</span></button>`
    );
    return ensureSelfContainedRuntimeInjected(updated);
  }

  // Insert mode: locate selected text anchor surgically
  const match = locateTextQuoteInHtml(rawHtml, note.anchor);
  if (!match) {
    throw new Error(`无法在原 HTML 文件中唯一定位选中文本：「${note.anchor.exact.slice(0, 40)}」`);
  }

  const cardHtml = renderStickyNoteCardHtml(note, defaultTheme);
  const svgAfterOffset = findEnclosingSvgSafeAfterOffset(rawHtml, match.rawStart);

  if (svgAfterOffset !== null) {
    // Target is inside an <svg> diagram: keep <svg> 100% intact and mount 📌 button + sticky card right below it!
    const btnOnly = renderInlineAnchorHtml('', note).replace(/^<mark[^>]*><\/mark>/, '');
    const diagramPinBar = `\n          <div class="pa-diagram-pins" style="margin-top:8px;">${btnOnly}</div>`;
    const indentedCard =
      '\n' +
      cardHtml
        .split('\n')
        .map((line) => '          ' + line)
        .join('\n') +
      '\n';
    const withSvgNote =
      rawHtml.slice(0, svgAfterOffset) +
      diagramPinBar +
      indentedCard +
      rawHtml.slice(svgAfterOffset);
    return ensureSelfContainedRuntimeInjected(withSvgNote);
  }

  const { safeStart, safeEnd } = normalizeBalancedInlineBounds(
    rawHtml,
    match.rawStart,
    match.rawEnd
  );
  const targetSlice = rawHtml.slice(safeStart, safeEnd);
  const canWrapHighlight = hasBalancedTags(targetSlice);

  let withInlineRef: string;
  let afterInlineOffset: number;

  if (canWrapHighlight) {
    const inlineReplacement = renderInlineAnchorHtml(targetSlice, note);
    withInlineRef = rawHtml.slice(0, safeStart) + inlineReplacement + rawHtml.slice(safeEnd);
    afterInlineOffset = safeStart + inlineReplacement.length;
  } else {
    // Selection crossed non-trivial tag boundaries: insert 📌 button cleanly at safeEnd without risking broken <mark>
    const btnOnly = renderInlineAnchorHtml('', note).replace(
      /^<mark[^>]*><\/mark>/,
      ''
    );
    withInlineRef = rawHtml.slice(0, safeEnd) + btnOnly + rawHtml.slice(safeEnd);
    afterInlineOffset = safeEnd + btnOnly.length;
  }

  const { offset: cardOffset, indent } = findCardInsertionOffset(withInlineRef, afterInlineOffset);
  const indentedCard =
    '\n' +
    cardHtml
      .split('\n')
      .map((line) => indent + line)
      .join('\n') +
    '\n';

  const withCard =
    withInlineRef.slice(0, cardOffset) + indentedCard + withInlineRef.slice(cardOffset);

  return ensureSelfContainedRuntimeInjected(withCard);
}

export function removeNoteFromHtmlString(rawHtml: string, noteId: string): string {
  let updated = rawHtml;
  const cardRange = findElementRangeById(updated, 'div', noteId);
  if (cardRange) {
    updated = updated.slice(0, cardRange.start).replace(/[ \t]*$/, '') + updated.slice(cardRange.end);
  }
  const escapedId = noteId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const btnRe = new RegExp(
    `<button\\b[^>]*\\bdata-note=["']${escapedId}["'][^>]*>[\\s\\S]*?<\\/button>`,
    'gi'
  );
  updated = updated.replace(btnRe, '');
  updated = updated.replace(/<div\s+class=["']pa-diagram-pins["'][^>]*>\s*<\/div>\s*/gi, '');
  const markRe = new RegExp(
    `<mark\\b[^>]*\\bclass=["'][^"']*pa-highlight[^"']*["'][^>]*\\bdata-note=["']${escapedId}["'][^>]*>([\\s\\S]*?)<\\/mark>`,
    'gi'
  );
  updated = updated.replace(markRe, '$1');
  return updated;
}

export function assertSafeHtmlFilePath(filePath: string): string {
  let normalized = filePath.trim();
  if (normalized.startsWith('file://')) {
    normalized = decodeURIComponent(new URL(normalized).pathname);
    if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(normalized)) {
      normalized = normalized.slice(1);
    }
  }
  const resolved = path.resolve(normalized);
  const ext = path.extname(resolved).toLowerCase();
  if (ext !== '.html' && ext !== '.htm') {
    throw new Error(`安全拒绝：仅允许回写本地 .html / .htm 文件 (收到: ${ext || '无后缀'})`);
  }
  return resolved;
}

export async function saveStickyNoteToHtmlFile(opts: {
  filePath: string;
  note: StickyNotePayload;
  mode?: 'insert' | 'update' | 'delete';
  theme?: NoteTheme;
  createBackup?: boolean;
}): Promise<{ savedPath: string; backupPath?: string }> {
  const safePath = assertSafeHtmlFilePath(opts.filePath);
  const rawHtml = await fs.readFile(safePath, 'utf8');

  let backupPath: string | undefined;
  if (opts.createBackup !== false) {
    const backupDir = path.join(path.dirname(safePath), '.pin-backup');
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = path.join(backupDir, `${path.basename(safePath)}.${stamp}.bak`);
    await fs.writeFile(backupPath, rawHtml, 'utf8');
  }

  const patched = applyNotePatchToHtmlString(
    rawHtml,
    opts.note,
    opts.mode || 'insert',
    opts.theme || 'amber'
  );

  const tmpPath = `${safePath}.pin-tmp.${process.pid}`;
  await fs.writeFile(tmpPath, patched, 'utf8');
  await fs.rename(tmpPath, safePath);

  return { savedPath: safePath, backupPath };
}

const NON_VISUAL_ID_TAGS = new Set([
  'style',
  'script',
  'noscript',
  'meta',
  'link',
  'defs',
  'marker',
  'lineargradient',
  'radialgradient',
  'clippath',
  'filter',
  'mask',
  'pattern',
  'symbol'
]);

const IGNORED_RUNTIME_IDS = new Set([
  PIN_AGENT_STYLE_ID,
  PIN_AGENT_SCRIPT_ID,
  'pin-agent-dock',
  'pin-agent-ext-host'
]);

function extractVisibleTextFromHtmlFragment(fragment: string): string {
  const cleaned = fragment
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|defs)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    // Strip sticky-note action buttons / trigger chrome so `anchor.exact` matches regular page text or SVG text
    .replace(
      /<(div|button)\b[^>]*\bclass=["'][^"']*(?:pa-sticky-actions|pa-sticky-note|sticky-note|pa-note-ref|note-ref)[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi,
      ' '
    )
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntitiesSimple(cleaned).replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntitiesSimple(s: string): string {
  return s.replace(/&(?:[a-zA-Z0-9]+|#\d+|#x[0-9a-fA-F]+);/g, (ent) => {
    const mapped = ENTITY_MAP[ent.toLowerCase()];
    if (mapped) return mapped;
    if (ent.startsWith('&#x') || ent.startsWith('&#X')) {
      const code = parseInt(ent.slice(3, -1), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : ent;
    }
    if (ent.startsWith('&#')) {
      const code = parseInt(ent.slice(2, -1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : ent;
    }
    return ent;
  });
}

/**
 * Diffs `beforeHtml` vs `afterHtml` after a direct CLI HTML edit to extract a pinpoint DOM locator
 * (`noteId`, `elementId`, visible `TextQuoteAnchor`, `sectionHeading`, and `approxLine`) for 1-click jump!
 */
export function extractHtmlDiffLocator(
  beforeHtml: string,
  afterHtml: string
): HtmlModifiedLocator {
  const minLen = Math.min(beforeHtml.length, afterHtml.length);
  let prefixLen = 0;
  while (prefixLen < minLen && beforeHtml.charCodeAt(prefixLen) === afterHtml.charCodeAt(prefixLen)) {
    prefixLen++;
  }

  let suffixLen = 0;
  const maxSuffix = minLen - prefixLen;
  while (
    suffixLen < maxSuffix &&
    beforeHtml.charCodeAt(beforeHtml.length - 1 - suffixLen) ===
      afterHtml.charCodeAt(afterHtml.length - 1 - suffixLen)
  ) {
    suffixLen++;
  }

  let approxLine = 1;
  for (let i = 0; i < prefixLen; i++) {
    if (beforeHtml.charCodeAt(i) === 10) approxLine++;
  }

  const rawEnd = Math.max(prefixLen, afterHtml.length - suffixLen);
  // Expand window slightly outward to nearest complete `<...>` tag boundaries
  let winStart = Math.max(0, prefixLen - 260);
  const prevLt = afterHtml.lastIndexOf('<', prefixLen);
  if (prevLt >= 0 && prefixLen - prevLt < 900) {
    winStart = Math.min(winStart, prevLt);
  }
  let winEnd = Math.min(afterHtml.length, rawEnd + 320);
  const nextGt = afterHtml.indexOf('>', rawEnd);
  if (nextGt >= 0 && nextGt - rawEnd < 900) {
    winEnd = Math.max(winEnd, nextGt + 1);
  }

  const diffWindow = afterHtml.slice(winStart, winEnd);

  // 1. Check newly added or modified sticky-note ID (`data-note="..."` or `id="note-..."`)
  const beforeNoteIds = new Set<string>();
  for (const m of beforeHtml.matchAll(/\bdata-note=["']([^"']+)["']/gi)) {
    beforeNoteIds.add(m[1]);
  }
  for (const m of beforeHtml.matchAll(/(?<![a-zA-Z0-9_-])id=["'](note-[^"']+)["']/gi)) {
    beforeNoteIds.add(m[1]);
  }

  const candidateNoteIds: string[] = [];
  for (const m of diffWindow.matchAll(/\bdata-note=["']([^"']+)["']/gi)) {
    if (m[1]) candidateNoteIds.push(m[1]);
  }
  for (const m of diffWindow.matchAll(/(?<![a-zA-Z0-9_-])id=["'](note-[^"']+)["']/gi)) {
    if (m[1]) candidateNoteIds.push(m[1]);
  }
  const noteId =
    candidateNoteIds.find((id) => !beforeNoteIds.has(id)) || candidateNoteIds[0] || undefined;

  // 2. Check newly added or modified visual DOM element `id="..."` (negative lookbehind avoids matching `data-session-id="..."`!)
  const beforeIds = new Set<string>();
  for (const m of beforeHtml.matchAll(/(?<![a-zA-Z0-9_-])id=["']([^"']+)["']/gi)) {
    beforeIds.add(m[1]);
  }

  const visualIdsInDiff: string[] = [];
  for (const m of diffWindow.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(?<![a-zA-Z0-9_-])id=["']([^"']+)["'][^>]*>/g)) {
    const tag = m[1].toLowerCase();
    const id = m[2];
    if (!id || NON_VISUAL_ID_TAGS.has(tag) || IGNORED_RUNTIME_IDS.has(id)) continue;
    visualIdsInDiff.push(id);
  }
  const elementId =
    visualIdsInDiff.find((id) => !beforeIds.has(id) && id !== noteId) || undefined;

  // 3. Extract visible text quote anchor from the changed block (works even for ID-less tables, paragraphs, & <svg><text>!)
  const visibleChanged = extractVisibleTextFromHtmlFragment(diffWindow);
  let anchor: TextQuoteAnchor | undefined;
  if (visibleChanged.length >= 3) {
    const exact = visibleChanged.slice(0, 88).trim();
    const preSlice = afterHtml.slice(Math.max(0, winStart - 900), winStart);
    const postSlice = afterHtml.slice(winEnd, Math.min(afterHtml.length, winEnd + 900));
    const prefix = extractVisibleTextFromHtmlFragment(preSlice).slice(-36);
    const suffix = extractVisibleTextFromHtmlFragment(postSlice).slice(0, 36);
    anchor = { exact, prefix, suffix };
  }

  // 4. Find nearest preceding section heading (`h1..h4`)
  let sectionHeading: string | undefined;
  const lookback = afterHtml.slice(Math.max(0, prefixLen - 20_000), Math.min(afterHtml.length, prefixLen + 500));
  const headings = Array.from(lookback.matchAll(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]\s*>/gi));
  if (headings.length > 0) {
    const lastHeadingHtml = headings[headings.length - 1][1];
    const cleanH = decodeHtmlEntitiesSimple(lastHeadingHtml.replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanH) sectionHeading = cleanH;
  }

  return {
    noteId,
    elementId,
    anchor,
    sectionHeading,
    approxLine
  };
}
