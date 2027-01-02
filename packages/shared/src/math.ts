import katex from 'katex';

export type MathOutputMode = 'katex-html' | 'mathml';

export interface RichMarkdownOptions {
  /**
   * When true, renders sticky-note semantic classes (`table.sn-table`, `pre.sn-diagram`, `div.sn-talk`)
   * and outputs zero-dependency W3C `<math>` (MathML) so annotated `.html` files work 100% offline
   * on any cloud drive without external CSS or webfont files.
   */
  forStickyNote?: boolean;
  /** Override math output mode explicitly (defaults to `'mathml'` when `forStickyNote` is true, else `'katex-html'`). */
  mathOutput?: MathOutputMode;
  /** Optional path compactor for non-HTTP links (e.g. `file:///Users/.../Foo.java#L42` -> `pkg.Foo:42`). */
  compactSourceRef?: (href: string) => string;
}

interface ProtectedToken {
  kind: 'code-block' | 'math-block' | 'inline-code' | 'math-inline';
  /** Standalone block HTML (e.g. `<div class="pa-math-block">...</div>` or `.code-card`) */
  blockHtml: string;
  /** Inline-safe HTML when the token sits inside `<p>`, `<li>`, `<td>`, or `<blockquote>` */
  inlineHtml: string;
}

const TOK_OPEN = '\u0002';
const TOK_CLOSE = '\u0003';
const TOK_PREFIX = `${TOK_OPEN}PATOK`;
const STANDALONE_TOKEN_LINE_RE = /^\u0002PATOK(\d+)\u0003$/;
const ANY_TOKEN_RE = /\u0002PATOK(\d+)\u0003/g;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Returns true if `str[idx]` is preceded by an odd number of consecutive backslashes `\`.
 */
export function isEscapedAt(str: string, idx: number): boolean {
  let backslashes = 0;
  let p = idx - 1;
  while (p >= 0 && str[p] === '\\') {
    backslashes++;
    p--;
  }
  return backslashes % 2 === 1;
}

function decodeHtmlEntitiesInTex(tex: string): string {
  return tex
    .replace(/&nbsp;/gi, ' ')
    .replace(/&times;/gi, '\\times ')
    .replace(/&le;/gi, '\\le ')
    .replace(/&ge;/gi, '\\ge ')
    .replace(/&ne;/gi, '\\ne ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

/**
 * Renders a single LaTeX formula expression safely via KaTeX (`trust: false`, `strict: false`, `throwOnError: false`).
 */
export function renderLatexToHtml(
  rawTex: string,
  opts: {
    displayMode: boolean;
    outputMode: MathOutputMode;
    wrapperTag?: 'div' | 'span';
  }
): string {
  const cleanTex = rawTex.replace(/\u00a0/g, ' ').trim();
  if (!cleanTex) return '';

  let rendered = '';
  try {
    rendered = katex.renderToString(cleanTex, {
      displayMode: opts.displayMode,
      output: opts.outputMode === 'mathml' ? 'mathml' : 'html',
      throwOnError: false,
      strict: false,
      trust: false
    });
  } catch {
    return `<code>${escapeHtml(cleanTex)}</code>`;
  }

  const dataAttr =
    opts.outputMode === 'katex-html' ? ` data-tex="${escapeAttr(cleanTex)}"` : '';

  if (opts.displayMode) {
    const tag = opts.wrapperTag || 'span';
    return `<${tag} class="pa-math-block"${dataAttr}>${rendered}</${tag}>`;
  }
  return `<span class="pa-math-inline"${dataAttr}>${rendered}</span>`;
}

function unescapeLiteralDollars(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === TOK_OPEN) {
      const end = text.indexOf(TOK_CLOSE, i + 1);
      if (end >= 0) {
        out += text.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if (text[i] === '\\' && text[i + 1] === '$' && !isEscapedAt(text, i)) {
      out += '$';
      i += 2;
      continue;
    }
    out += text[i++];
  }
  return out;
}

/**
 * Step 1: Extracts fenced code blocks (``` or ~~~, 3+ fence chars) and ```math blocks.
 * Handles unclosed trailing fences gracefully during live SSE token streaming.
 */
function extractFencedBlocks(
  input: string,
  forStickyNote: boolean,
  outputMode: MathOutputMode,
  pushToken: (tok: ProtectedToken) => string
): string {
  const lines = input.split(/\r?\n/);
  const outLines: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const openMatch = lines[i].match(/^([ \t]*)(`{3,}|~{3,})([^\r\n]*)$/);
    if (!openMatch) {
      outLines.push(lines[i]);
      i++;
      continue;
    }

    const fenceChars = openMatch[2];
    const fenceCh = fenceChars[0];
    const fenceLen = fenceChars.length;
    const info = openMatch[3].trim();
    // CommonMark: backtick fence info string cannot contain backticks
    if (fenceCh === '`' && info.includes('`')) {
      outLines.push(lines[i]);
      i++;
      continue;
    }

    const lang = (info.split(/\s+/)[0] || '').trim();
    const isMathFence = /^(?:math|katex)$/i.test(lang);

    let closeIdx = -1;
    const closeRe = new RegExp(`^[ \\t]*${fenceCh}{${fenceLen},}[ \\t]*$`);
    for (let j = i + 1; j < lines.length; j++) {
      if (closeRe.test(lines[j])) {
        closeIdx = j;
        break;
      }
    }

    const bodyLines =
      closeIdx >= 0 ? lines.slice(i + 1, closeIdx) : lines.slice(i + 1);
    const codeBody = bodyLines.join('\n');

    if (isMathFence && closeIdx >= 0 && codeBody.trim()) {
      const divHtml = renderLatexToHtml(codeBody, {
        displayMode: true,
        outputMode,
        wrapperTag: 'div'
      });
      const spanHtml = renderLatexToHtml(codeBody, {
        displayMode: true,
        outputMode,
        wrapperTag: 'span'
      });
      outLines.push(
        pushToken({
          kind: 'math-block',
          blockHtml: divHtml,
          inlineHtml: spanHtml
        })
      );
    } else {
      const escapedCode = escapeHtml(codeBody.trimEnd());
      let blockHtml: string;
      if (forStickyNote) {
        blockHtml = `<pre class="sn-diagram"><code>${escapedCode}</code></pre>`;
      } else {
        const langLabel = escapeHtml(lang || 'code');
        blockHtml = `<div class="code-card"><div class="code-card-head"><span>${langLabel}</span><button type="button" class="code-copy-btn">复制</button></div><pre><code>${escapedCode}</code></pre></div>`;
      }
      outLines.push(
        pushToken({
          kind: 'code-block',
          blockHtml,
          inlineHtml: blockHtml
        })
      );
    }

    i = closeIdx >= 0 ? closeIdx + 1 : lines.length;
  }

  return outLines.join('\n');
}

/**
 * Step 2: Extracts single-line inline code spans (`...` or ``...``) per CommonMark backtick matching
 * so `$PATH`, `$1`, and `` `$M \times N$` `` inside backticks are never parsed as LaTeX.
 */
function extractInlineCodeOnLine(
  line: string,
  pushToken: (tok: ProtectedToken) => string
): string {
  if (!line.includes('`')) return line;
  let out = '';
  let i = 0;

  while (i < line.length) {
    if (line[i] === TOK_OPEN) {
      const end = line.indexOf(TOK_CLOSE, i + 1);
      if (end >= 0) {
        out += line.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }

    if (line[i] === '`') {
      let tickLen = 0;
      while (i + tickLen < line.length && line[i + tickLen] === '`') {
        tickLen++;
      }

      let cursor = i + tickLen;
      let matchedEnd = -1;
      while (cursor < line.length) {
        if (line[cursor] === TOK_OPEN) {
          const tokEnd = line.indexOf(TOK_CLOSE, cursor + 1);
          cursor = tokEnd >= 0 ? tokEnd + 1 : cursor + 1;
          continue;
        }
        if (line[cursor] === '`') {
          let closeLen = 0;
          while (cursor + closeLen < line.length && line[cursor + closeLen] === '`') {
            closeLen++;
          }
          if (closeLen === tickLen) {
            matchedEnd = cursor;
            break;
          }
          cursor += closeLen;
          continue;
        }
        cursor++;
      }

      if (matchedEnd >= 0) {
        let codeContent = line.slice(i + tickLen, matchedEnd);
        if (
          codeContent.length >= 2 &&
          codeContent.startsWith(' ') &&
          codeContent.endsWith(' ') &&
          codeContent.trim().length > 0
        ) {
          codeContent = codeContent.slice(1, -1);
        }
        const html = `<code>${escapeHtml(codeContent)}</code>`;
        out += pushToken({
          kind: 'inline-code',
          blockHtml: html,
          inlineHtml: html
        });
        i = matchedEnd + tickLen;
        continue;
      }

      // Unclosed backtick run (e.g. mid-stream) -> keep literal backticks
      out += line.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }

    out += line[i++];
  }

  return out;
}

/**
 * Strips leading blockquote `>` prefixes on multi-line display math blocks like:
 * > $$
 * > S = O(M \times N)
 * > $$
 */
function stripBlockquotePrefixInsideMath(textBeforeOpenerOnLine: string, rawInner: string): string {
  if (!rawInner.includes('\n')) return rawInner;
  if (!/^\s*(?:>\s*)+$/.test(textBeforeOpenerOnLine)) return rawInner;
  const innerLines = rawInner.split(/\r?\n/);
  const tailLines = innerLines.slice(1);
  if (tailLines.every((l) => /^\s*>/.test(l))) {
    return [
      innerLines[0],
      ...tailLines.map((l) => l.replace(/^\s*>\s?/, ''))
    ].join('\n');
  }
  return rawInner;
}

/**
 * Step 3: Single-pass display math extractor supporting both `$$ ... $$` and `\[ ... \]`.
 */
function extractDisplayMathBlocks(
  input: string,
  outputMode: MathOutputMode,
  pushToken: (tok: ProtectedToken) => string,
  decodeEntities = false
): string {
  if (!input.includes('$$') && !input.includes('\\[')) return input;

  let out = '';
  let i = 0;

  while (i < input.length) {
    if (input[i] === TOK_OPEN) {
      const end = input.indexOf(TOK_CLOSE, i + 1);
      if (end >= 0) {
        out += input.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }

    // 1. LaTeX display math `\[ ... \]`
    if (input[i] === '\\' && input[i + 1] === '[' && !isEscapedAt(input, i)) {
      let closeIdx = -1;
      let j = i + 2;
      while (j < input.length - 1) {
        if (input[j] === TOK_OPEN) {
          closeIdx = -1;
          break;
        }
        if (input[j] === '\\' && input[j + 1] === ']' && !isEscapedAt(input, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }

      if (closeIdx >= 0) {
        const rawInner = input.slice(i + 2, closeIdx);
        const afterClose = input.slice(closeIdx + 2);
        // Guard against escaped Markdown links `\[label\](https://...)`
        const looksLikeEscapedMdLink =
          !rawInner.includes('\n') &&
          !/[\\=^_{}<>]/.test(rawInner) &&
          /^\([^)\s]+\)/.test(afterClose);

        if (!looksLikeEscapedMdLink && rawInner.trim().length > 0) {
          const lineStart = input.lastIndexOf('\n', i - 1) + 1;
          const prefixOnLine = input.slice(lineStart, i);
          const stripped = stripBlockquotePrefixInsideMath(prefixOnLine, rawInner);
          const tex = decodeEntities ? decodeHtmlEntitiesInTex(stripped) : stripped;

          out += pushToken({
            kind: 'math-block',
            blockHtml: renderLatexToHtml(tex, {
              displayMode: true,
              outputMode,
              wrapperTag: 'div'
            }),
            inlineHtml: renderLatexToHtml(tex, {
              displayMode: true,
              outputMode,
              wrapperTag: 'span'
            })
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 2. TeX / GFM display math `$$ ... $$`
    if (input[i] === '$' && input[i + 1] === '$' && !isEscapedAt(input, i)) {
      if (input[i + 2] === '$') {
        while (i < input.length && input[i] === '$') {
          out += input[i++];
        }
        continue;
      }

      let closeIdx = -1;
      let j = i + 2;
      while (j < input.length - 1) {
        if (input[j] === TOK_OPEN) {
          closeIdx = -1;
          break;
        }
        if (
          input[j] === '$' &&
          input[j + 1] === '$' &&
          input[j + 2] !== '$' &&
          !isEscapedAt(input, j)
        ) {
          closeIdx = j;
          break;
        }
        j++;
      }

      if (closeIdx >= 0) {
        const rawInner = input.slice(i + 2, closeIdx);
        if (rawInner.trim().length > 0) {
          const lineStart = input.lastIndexOf('\n', i - 1) + 1;
          const prefixOnLine = input.slice(lineStart, i);
          const stripped = stripBlockquotePrefixInsideMath(prefixOnLine, rawInner);
          const tex = decodeEntities ? decodeHtmlEntitiesInTex(stripped) : stripped;

          out += pushToken({
            kind: 'math-block',
            blockHtml: renderLatexToHtml(tex, {
              displayMode: true,
              outputMode,
              wrapperTag: 'div'
            }),
            inlineHtml: renderLatexToHtml(tex, {
              displayMode: true,
              outputMode,
              wrapperTag: 'span'
            })
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    out += input[i++];
  }

  return out;
}

/**
 * Step 4: Single-line inline math extractor supporting `\(...\)` and `$...$`
 * with strict currency / shell-variable / code protection.
 */
function extractInlineMathOnLine(
  line: string,
  outputMode: MathOutputMode,
  pushToken: (tok: ProtectedToken) => string,
  decodeEntities = false
): string {
  if (!line.includes('$') && !line.includes('\\(')) return line;

  let out = '';
  let i = 0;

  while (i < line.length) {
    if (line[i] === TOK_OPEN) {
      const end = line.indexOf(TOK_CLOSE, i + 1);
      if (end >= 0) {
        out += line.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }

    // 1. LaTeX inline math `\( ... \)`
    if (line[i] === '\\' && line[i + 1] === '(' && !isEscapedAt(line, i)) {
      let closeIdx = -1;
      let j = i + 2;
      while (j < line.length - 1) {
        if (line[j] === TOK_OPEN) {
          closeIdx = -1;
          break;
        }
        if (line[j] === '\\' && line[j + 1] === ')' && !isEscapedAt(line, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }

      if (closeIdx >= 0) {
        const rawInner = line.slice(i + 2, closeIdx);
        if (rawInner.trim().length > 0) {
          const tex = decodeEntities ? decodeHtmlEntitiesInTex(rawInner) : rawInner;
          const html = renderLatexToHtml(tex, { displayMode: false, outputMode });
          out += pushToken({
            kind: 'math-inline',
            blockHtml: html,
            inlineHtml: html
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 2. Single-dollar inline math `$ ... $`
    if (line[i] === '$') {
      if (isEscapedAt(line, i)) {
        out += line[i++];
        continue;
      }
      if (line[i + 1] === '$') {
        while (i < line.length && line[i] === '$') {
          out += line[i++];
        }
        continue;
      }

      const prevChar = i > 0 ? line[i - 1] : '';
      // Prevent currency codes (`US$100`, `HK$50`) and identifiers (`foo$bar`) from opening math
      if (prevChar && /[A-Za-z0-9$]/.test(prevChar)) {
        out += line[i++];
        continue;
      }

      let closeIdx = -1;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === TOK_OPEN) {
          closeIdx = -1;
          break;
        }
        if (line[j] === '$' && !isEscapedAt(line, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }

      if (closeIdx < 0 || line[closeIdx + 1] === '$') {
        out += line[i++];
        continue;
      }

      const rawInner = line.slice(i + 1, closeIdx);
      if (!rawInner.trim()) {
        out += line[i++];
        continue;
      }

      const afterClose = line.slice(closeIdx + 1);
      const nextChar = afterClose[0] || '';

      // Currency range guard (`$5-$10`, `$100~$200`, `原价$50，现价$30`):
      // Closing `$` followed immediately by a digit means BOTH `$` are currency symbols!
      if (nextChar && /[0-9]/.test(nextChar)) {
        let k = closeIdx + 1;
        while (k < line.length && /[0-9.,]/.test(line[k])) k++;
        out += line.slice(i, k);
        i = k;
        continue;
      }

      // Identifier guard (`/usr/$LOCAL/$PATH`), while allowing English ordinals (`$k$th`, `$1$st`, `$2$nd`, `$3$rd`)
      if (
        nextChar &&
        /[A-Za-z_]/.test(nextChar) &&
        !/^(?:st|nd|rd|th)\b/i.test(afterClose)
      ) {
        out += line[i++];
        continue;
      }

      // Standalone price followed by prose before a real formula (`价格$50，复杂度$\alpha$`)
      if (
        /^\d+(?:[.,]\d+)?(?:\s*(?:USD|CNY|RMB|EUR|HKD|k|K|m|M|B|万|亿|刀|美元|美金))?\s*[，。；！？、,.;!?]/.test(
          rawInner
        ) &&
        !/[=+\-*/^_<>\\()]/.test(rawInner)
      ) {
        out += line[i++];
        continue;
      }

      // Pandoc/GFM edge-whitespace rule, with smart relaxation when explicit LaTeX commands (`\times`, `\frac`, `_{`) exist
      const hasEdgeSpace = /^\s|\s$/.test(rawInner);
      if (hasEdgeSpace && !/\\[a-zA-Z]+|[_^]\s*\{/.test(rawInner)) {
        out += line[i++];
        continue;
      }

      const tex = decodeEntities ? decodeHtmlEntitiesInTex(rawInner) : rawInner;
      const html = renderLatexToHtml(tex, { displayMode: false, outputMode });
      out += pushToken({
        kind: 'math-inline',
        blockHtml: html,
        inlineHtml: html
      });
      i = closeIdx + 1;
      continue;
    }

    out += line[i++];
  }

  return out;
}

function restoreTokens(text: string, tokens: ProtectedToken[], useBlockHtml = false): string {
  return text.replace(ANY_TOKEN_RE, (_m, idxStr) => {
    const tok = tokens[Number(idxStr)];
    if (!tok) return '';
    return useBlockHtml ? tok.blockHtml : tok.inlineHtml;
  });
}

function formatInlineMarkdownAfterTokenizing(
  escapedText: string,
  compactSourceRef?: (href: string) => string
): string {
  return escapedText
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*?[^*\s]|[^*\s])\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
      if (/^https?:\/\//i.test(href)) {
        return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      }
      const compacted = compactSourceRef ? compactSourceRef(href) : '';
      return `<code>${compacted ? escapeHtml(compacted) : label}</code>`;
    });
}

/**
 * Renders a single-line Markdown snippet (such as `.sn-lead` summary line) with inline code,
 * bold/italic, links, and LaTeX formulas (`$...$`, `\(...\)`).
 */
export function renderInlineMarkdownWithMath(
  rawLine: string,
  opts?: {
    outputMode?: MathOutputMode;
    compactSourceRef?: (href: string) => string;
  }
): string {
  if (!rawLine) return '';
  const outputMode = opts?.outputMode || 'katex-html';
  const tokens: ProtectedToken[] = [];
  const pushToken = (tok: ProtectedToken) => {
    const idx = tokens.length;
    tokens.push(tok);
    return `${TOK_PREFIX}${idx}${TOK_CLOSE}`;
  };

  let step = rawLine.replace(/[\u0002\u0003]/g, '');
  step = extractInlineCodeOnLine(step, pushToken);
  step = extractDisplayMathBlocks(step, outputMode, pushToken);
  step = extractInlineMathOnLine(step, outputMode, pushToken);
  step = unescapeLiteralDollars(step);
  step = escapeHtml(step);
  step = formatInlineMarkdownAfterTokenizing(step, opts?.compactSourceRef);
  return restoreTokens(step, tokens, false);
}

/**
 * Renders plain user-bubble text while turning valid LaTeX formulas (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`)
 * into crisp KaTeX HTML and preserving newlines/spaces (`white-space: pre-wrap`) and literal code spans.
 */
export function renderPlainTextWithMath(
  rawText: string,
  outputMode: MathOutputMode = 'katex-html'
): string {
  if (!rawText) return '';
  if (!rawText.includes('$') && !rawText.includes('\\(') && !rawText.includes('\\[')) {
    return escapeHtml(rawText);
  }

  const tokens: ProtectedToken[] = [];
  const pushToken = (tok: ProtectedToken) => {
    const idx = tokens.length;
    tokens.push(tok);
    return `${TOK_PREFIX}${idx}${TOK_CLOSE}`;
  };

  let step = rawText.replace(/[\u0002\u0003]/g, '');
  // Protect inline backtick code spans as literal text (including backticks) so user prompts keep exact formatting
  step = step
    .split(/\r?\n/)
    .map((line) => {
      if (!line.includes('`')) return line;
      return line.replace(/(`+)([^`]+)\1/g, (full) => {
        const escaped = escapeHtml(full);
        return pushToken({
          kind: 'inline-code',
          blockHtml: escaped,
          inlineHtml: escaped
        });
      });
    })
    .join('\n');

  step = extractDisplayMathBlocks(step, outputMode, pushToken);
  step = step
    .split('\n')
    .map((l) => extractInlineMathOnLine(l, outputMode, pushToken))
    .join('\n');
  step = unescapeLiteralDollars(step);
  step = escapeHtml(step);
  return restoreTokens(step, tokens, false);
}

/**
 * Truncates a raw Markdown summary line to `maxChars` WITHOUT slicing inside `$...$`, `\(...\)`, or `` `...` ``!
 */
export function truncateMarkdownPreservingMathAndCode(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  // Find safe cut points outside inline code and inline math
  let inBacktick = false;
  let inDollarMath = false;
  let lastSafeCut = maxChars;

  for (let i = 0; i < Math.min(raw.length, maxChars + 64); i++) {
    const ch = raw[i];
    if (ch === '`' && !inDollarMath) {
      inBacktick = !inBacktick;
    } else if (ch === '$' && !inBacktick && !isEscapedAt(raw, i) && raw[i + 1] !== '$') {
      inDollarMath = !inDollarMath;
    }
    if (!inBacktick && !inDollarMath) {
      if (i <= maxChars) {
        lastSafeCut = i + 1;
      } else {
        // Closed the open math/code span slightly past maxChars -> cut right here!
        return raw.slice(0, i + 1) + (i + 1 < raw.length ? '...' : '');
      }
    }
  }
  return raw.slice(0, lastSafeCut) + (lastSafeCut < raw.length ? '...' : '');
}

/**
 * Full Markdown + LaTeX renderer shared between PinAgent Side Panel (`forStickyNote = false` -> KaTeX HTML)
 * and self-contained offline HTML Sticky Notes (`forStickyNote = true` -> W3C MathML).
 */
export function renderRichMarkdown(rawMd: string, opts?: RichMarkdownOptions): string {
  if (!rawMd) return '';
  const forStickyNote = Boolean(opts?.forStickyNote);
  const outputMode: MathOutputMode = opts?.mathOutput || (forStickyNote ? 'mathml' : 'katex-html');

  const tokens: ProtectedToken[] = [];
  const pushToken = (tok: ProtectedToken) => {
    const idx = tokens.length;
    tokens.push(tok);
    return `${TOK_PREFIX}${idx}${TOK_CLOSE}`;
  };

  // 1. Sanitize sentinel chars & extract fenced code / ```math blocks
  let step = rawMd.replace(/[\u0002\u0003]/g, '');
  step = extractFencedBlocks(step, forStickyNote, outputMode, pushToken);

  // 2. Extract inline backtick code spans line-by-line
  step = step
    .split(/\r?\n/)
    .map((l) => extractInlineCodeOnLine(l, pushToken))
    .join('\n');

  // 3. Extract multi-line & single-line display math (`$$...$$` and `\[...\]`)
  step = extractDisplayMathBlocks(step, outputMode, pushToken);

  // 4. Extract single-line inline math (`\(...\)` and `$...$`) & unescape `\$`
  const processedLines = step.split(/\r?\n/).map((l) => {
    const withMath = extractInlineMathOnLine(l, outputMode, pushToken);
    return unescapeLiteralDollars(withMath);
  });

  const inlineFmt = (rawSegment: string): string => {
    const escaped = escapeHtml(rawSegment);
    const formatted = formatInlineMarkdownAfterTokenizing(escaped, opts?.compactSourceRef);
    return restoreTokens(formatted, tokens, false);
  };

  const out: string[] = [];
  let listTag: 'ul' | 'ol' | null = null;

  const closeList = () => {
    if (listTag) {
      out.push(`</${listTag}>`);
      listTag = null;
    }
  };

  for (let i = 0; i < processedLines.length; i++) {
    const trimmed = processedLines[i].trim();
    if (!trimmed || /^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeList();
      continue;
    }

    const standaloneTok = trimmed.match(STANDALONE_TOKEN_LINE_RE);
    if (standaloneTok) {
      const tok = tokens[Number(standaloneTok[1])];
      if (tok && (tok.kind === 'code-block' || tok.kind === 'math-block')) {
        closeList();
        out.push(tok.blockHtml);
        continue;
      }
    }

    // Markdown Table block: header row + `| --- |` separator row
    // Note: because LaTeX formulas (`$|x_1 - x_2|$`) and inline code (`\`a | b\``) are already tokenized,
    // `.split('|')` never splits through math absolute-value bars or code pipes!
    if (
      trimmed.startsWith('|') &&
      i + 1 < processedLines.length &&
      /^\|\s*:?-{2,}/.test(processedLines[i + 1].trim())
    ) {
      closeList();
      const parseRow = (row: string) =>
        row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => inlineFmt(cell.trim()));

      const headers = parseRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < processedLines.length && processedLines[i].trim().startsWith('|')) {
        rows.push(parseRow(processedLines[i].trim()));
        i++;
      }
      i--;

      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      if (forStickyNote) {
        out.push(`<table class="sn-table">${thead}${tbody}</table>`);
      } else {
        out.push(`<div class="table-scroll"><table>${thead}${tbody}</table></div>`);
      }
      continue;
    }

    // Blockquote (`> ...`)
    if (trimmed.startsWith('>')) {
      closeList();
      const quoteBody = trimmed.replace(/^>\s*/, '');
      const inner = inlineFmt(quoteBody);
      out.push(forStickyNote ? `<div class="sn-talk">${inner}</div>` : `<blockquote>${inner}</blockquote>`);
      continue;
    }

    // Headings (`#` .. `######`)
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      closeList();
      const inner = inlineFmt(hMatch[2]);
      if (forStickyNote) {
        out.push(`<p><strong>${inner}</strong></p>`);
      } else {
        const tag = hMatch[1].length <= 2 ? 'h3' : 'h4';
        out.push(`<${tag}>${inner}</${tag}>`);
      }
      continue;
    }

    // Unordered list (`-`, `*`, `•`)
    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listTag !== 'ul') {
        closeList();
        out.push('<ul>');
        listTag = 'ul';
      }
      out.push(`<li>${inlineFmt(ulMatch[1])}</li>`);
      continue;
    }

    // Ordered list (`1.`, `2)`) — preserves start number when paragraphs/math blocks appear between items!
    const olMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
    if (olMatch) {
      if (listTag !== 'ol') {
        closeList();
        const startNum = Number(olMatch[1]);
        out.push(startNum > 1 ? `<ol start="${startNum}">` : '<ol>');
        listTag = 'ol';
      }
      out.push(`<li>${inlineFmt(olMatch[2])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${inlineFmt(trimmed)}</p>`);
  }

  closeList();
  return out.join('\n');
}

/**
 * Safely scans an already-formatted HTML fragment (such as LLM-distilled `leadHtml` / `bodyHtml`)
 * and converts any remaining `$...$`, `$$...$$`, `\(...\)`, or `\[...\]` LaTeX expressions in text nodes
 * while leaving `<code>`, `<pre>`, `<math>`, `<svg>`, `<script>`, `<style>`, and HTML tag attributes untouched.
 */
export function renderMathInHtmlFragment(
  html: string,
  outputMode: MathOutputMode = 'mathml'
): string {
  if (!html || (!html.includes('$') && !html.includes('\\(') && !html.includes('\\['))) {
    return html;
  }

  const tokens: ProtectedToken[] = [];
  const pushRawHtmlToken = (rawHtmlChunk: string): string => {
    const idx = tokens.length;
    tokens.push({
      kind: 'inline-code',
      blockHtml: rawHtmlChunk,
      inlineHtml: rawHtmlChunk
    });
    return `${TOK_PREFIX}${idx}${TOK_CLOSE}`;
  };

  let cleaned = html.replace(/[\u0002\u0003]/g, '');

  // 1. Protect atomic container elements (`code`, `pre`, `math`, `svg`, `script`, `style`, `textarea`)
  //    and already-rendered `.pa-math-inline` / `.pa-math-block` / `.katex` spans!
  cleaned = cleaned.replace(
    /<(code|pre|math|svg|script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    (m) => pushRawHtmlToken(m)
  );
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, (m) => pushRawHtmlToken(m));

  // 2. Protect remaining HTML tags `<...>` so attributes (`href="...?a=$1"`) are opaque
  //    and math delimiters can never pair across `</li><li>` or `</td><td>` tag boundaries!
  cleaned = cleaned.replace(/<\/?[a-zA-Z][^>]*>/g, (m) => pushRawHtmlToken(m));

  // 3. Extract display math (`$$...$$`, `\[...\]`) & inline math (`\(...\)`, `$...$`) on text regions
  const pushMathToken = (tok: ProtectedToken) => {
    const idx = tokens.length;
    tokens.push(tok);
    return `${TOK_PREFIX}${idx}${TOK_CLOSE}`;
  };

  cleaned = extractDisplayMathBlocks(cleaned, outputMode, pushMathToken, true);
  cleaned = cleaned
    .split(/\r?\n/)
    .map((line) => unescapeLiteralDollars(extractInlineMathOnLine(line, outputMode, pushMathToken, true)))
    .join('\n');

  return restoreTokens(cleaned, tokens, false);
}
