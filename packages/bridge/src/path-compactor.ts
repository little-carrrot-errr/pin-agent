import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CODE_FILE_EXT_RE =
  /\.(?:java|kt|scala|groovy|ts|tsx|js|jsx|mjs|cjs|py|go|rs|c|cc|cpp|h|hpp|cs|rb|php|swift|xml|yaml|yml|toml|json|sql|sh|properties|gradle|md|html)$/i;

/**
 * Compacts an absolute path, `file://` URI, or deep repository path into a concise,
 * privacy-safe citation:
 * - Java/Kotlin/Scala classes: `pkg.subpkg.ClassName:142-168` (package + class + line)
 * - Other source/config files: short workspace-relative `module/file.ext:58` (never `/Users/...`)
 */
export function compactSourceReference(
  rawInput: string,
  workspacePaths: string[] = []
): string {
  let raw = rawInput.trim();
  if (!raw) return '';

  // Preserve optional trailing git commit tag like ` · ce5100a5a`
  let commitSuffix = '';
  const commitMatch = raw.match(/\s+·\s+([0-9a-f]{6,12})$/i);
  if (commitMatch) {
    commitSuffix = ` · ${commitMatch[1]}`;
    raw = raw.slice(0, commitMatch.index).trim();
  }

  // Extract `:142`, `:142-168`, `#L142`, or `#L142-L168`
  let lineSuffix = '';
  const hashLineMatch = raw.match(/#L(\d+)(?:-L?(\d+))?$/i);
  if (hashLineMatch) {
    lineSuffix = hashLineMatch[2]
      ? `:${hashLineMatch[1]}-${hashLineMatch[2]}`
      : `:${hashLineMatch[1]}`;
    raw = raw.slice(0, hashLineMatch.index);
  } else {
    const colonLineMatch = raw.match(/:(\d+(?:-\d+)?)(?::\d+)?$/);
    if (colonLineMatch) {
      lineSuffix = `:${colonLineMatch[1]}`;
      raw = raw.slice(0, colonLineMatch.index);
    }
  }

  if (raw.startsWith('file://')) {
    try {
      raw = decodeURIComponent(new URL(raw).pathname);
    } catch {
      raw = raw.replace(/^file:\/\//i, '');
    }
  }

  // Normalize Windows backslashes
  let norm = raw.replace(/\\/g, '/').trim();
  if (process.platform === 'win32' && /^\/[a-zA-Z]:\//.test(norm)) {
    norm = norm.slice(1);
  }

  // 1. Strip any matched workspace root prefix
  const sortedWorkspaces = [...workspacePaths]
    .filter(Boolean)
    .map((w) => path.resolve(w).replace(/\\/g, '/').replace(/\/+$/, ''))
    .sort((a, b) => b.length - a.length);

  for (const ws of sortedWorkspaces) {
    if (norm === ws) {
      norm = path.basename(ws);
      break;
    }
    if (norm.startsWith(ws + '/')) {
      norm = norm.slice(ws.length + 1);
      break;
    }
  }

  // 2. Even if workspace wasn't bound, strip machine-local home / root prefixes (`/Users/<name>/...`, `/home/<name>/...`, `C:/Users/<name>/...`)
  norm = norm
    .replace(/^\/(?:Users|home)\/[^/]+\/(?:(?:projects|repos|workspace|workspaces|code|src|git|dev|work|Documents|Desktop)\/[^/]+\/)?/i, '')
    .replace(/^[a-zA-Z]:\/Users\/[^/]+\/(?:(?:projects|repos|workspace|code|src|git|dev|work)\/[^/]+\/)?/i, '')
    .replace(/^\/(?:private\/)?(?:var|tmp|opt)\/[^/]+\//i, '');

  // 3. Java / Kotlin / Scala standard `src/main/java/<pkg>/<Class>.java` -> `pkg.Class:line`!
  const jvmMatch = norm.match(
    /(?:^|\/)src\/(?:main|test)\/(?:java|kotlin|scala|groovy)\/(.+)\/([^/]+)\.(java|kt|scala|groovy)$/i
  );
  if (jvmMatch) {
    const pkgParts = jvmMatch[1].split('/').filter(Boolean);
    const className = jvmMatch[2];
    // Drop boilerplate top-level org prefixes (`com.company`, `org.apache`, etc.) when package is deep
    let concisePkgParts = pkgParts;
    if (
      pkgParts.length >= 4 &&
      /^(?:com|org|net|cn|io|edu|gov)$/i.test(pkgParts[0])
    ) {
      concisePkgParts = pkgParts.slice(2);
    }
    if (concisePkgParts.length > 3) {
      concisePkgParts = concisePkgParts.slice(-2);
    }
    const pkgPrefix = concisePkgParts.length > 0 ? `${concisePkgParts.join('.')}.` : '';
    return `${pkgPrefix}${className}${lineSuffix}${commitSuffix}`;
  }

  // 4. Non-JVM relative path: collapse overly deep paths (>3 segments) to crisp trailing module/file context
  const cleanRel = norm.replace(/^\/+/, '');
  const segs = cleanRel.split('/').filter(Boolean);
  let shortPath = cleanRel;
  if (segs.length > 3) {
    // Drop redundant `packages/` or `apps/` prefix or keep last 3 segments
    const filtered = segs[0] === 'packages' || segs[0] === 'apps' ? segs.slice(1) : segs;
    shortPath = (filtered.length > 3 ? filtered.slice(-3) : filtered).join('/');
  }

  return `${shortPath}${lineSuffix}${commitSuffix}`;
}

/**
 * Rewrites verbose `file:///...` Markdown links and raw `/Users/...` / `/home/...` file paths
 * inside LLM Markdown or sticky-note HTML into concise `pkg.ClassName:line` / `module/file:line` references.
 */
export function compactPathsInText(
  content: string,
  workspacePaths: string[] = []
): string {
  if (!content) return content;

  // 1. Rewrite Markdown `[label](file:///abs/path#L42-L58)` links into crisp inline code
  let out = content.replace(
    /\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/g,
    (_m, label: string, fileUri: string) => {
      const compacted = compactSourceReference(fileUri, workspacePaths);
      // Preserve explicit `:line` from label if URI didn't have `#L`
      if (!/:\d+/.test(compacted)) {
        const lblLine = label.match(/:(\d+(?:-\d+)?)$/);
        if (lblLine) return `\`${compacted}:${lblLine[1]}\``;
      }
      return `\`${compacted}\``;
    }
  );

  // 2. Rewrite raw `file:///...` URIs outside Markdown links
  out = out.replace(
    /file:\/\/\/[^\s)`"<>'\]]+/g,
    (uri) => compactSourceReference(uri, workspacePaths)
  );

  // 3. Rewrite raw Unix/macOS absolute source file paths (`/Users/.../Foo.java:123` or `/home/.../bar.ts#L10`)
  out = out.replace(
    /(?<![A-Za-z0-9_:/])(\/(?:Users|home|private\/var|var\/folders)\/[^\s)`"<>'\]:]+(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)?)/g,
    (fullMatch) => {
      const withoutLine = fullMatch
        .replace(/#L\d+(?:-L?\d+)?$/i, '')
        .replace(/:\d+(?:-\d+)?$/, '');
      if (!CODE_FILE_EXT_RE.test(withoutLine)) {
        // Still mask home directory prefix if a non-code directory path leaked
        return compactSourceReference(fullMatch, workspacePaths);
      }
      return compactSourceReference(fullMatch, workspacePaths);
    }
  );

  return out;
}

async function listWorkspaceFilesFast(wsPath: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', wsPath, 'ls-files', '--cached', '--others', '--exclude-standard'],
      {
        timeout: 3500,
        maxBuffer: 12 * 1024 * 1024
      }
    );
    const files = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (files.length > 0) return files;
  } catch {
    // Fallback to bounded recursive walk for non-git workspaces
  }

  const results: string[] = [];
  const skipDirs = new Set([
    '.git',
    'node_modules',
    'target',
    'dist',
    'build',
    '.next',
    '.idea',
    '.gradle',
    'out',
    'vendor'
  ]);

  async function walk(relDir: string, depth: number): Promise<void> {
    if (depth > 9 || results.length >= 15_000) return;
    const absDir = relDir ? path.join(wsPath, relDir) : wsPath;
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (results.length >= 15_000) break;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const childRel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skipDirs.has(e.name)) {
          await walk(childRel, depth + 1);
        }
      } else if (e.isFile()) {
        results.push(childRel);
      }
    }
  }

  await walk('', 0);
  return results;
}

/**
 * Resolves either a relative file path (`starter/pom.xml:58`) OR a compacted
 * `pkg.ClassName:142` / `ClassName.java:142` citation back to an exact file inside `wsPath`!
 */
export async function resolveSourceBadgeToRepoFile(
  wsPath: string,
  rawBadgeSource: string
): Promise<{ absTarget: string; line: number } | null> {
  const rootResolved = path.resolve(wsPath);
  const cleaned = rawBadgeSource.trim().replace(/\s+·\s+[0-9a-f]{6,12}$/i, '').trim();
  const match = cleaned.match(/^([^\s:#]+)(?:(?::|#L)(\d+))?/i);
  if (!match) return null;

  const token = match[1].replace(/^`+|`+$/g, '');
  const line = match[2] ? Math.max(1, Number(match[2])) : 1;

  // 1. Direct relative path check (`starter/pom.xml` or `packages/bridge/src/server.ts`)
  const directAbs = path.resolve(rootResolved, token);
  if (
    (directAbs === rootResolved || directAbs.startsWith(rootResolved + path.sep)) &&
    (await fs
      .stat(directAbs)
      .then((s) => s.isFile())
      .catch(() => false))
  ) {
    return { absTarget: directAbs, line };
  }

  // 2. Build suffix candidates for `pkg.subpkg.ClassName` or `bridge/cli-runner.ts`
  const suffixCandidates: string[] = [];
  const normToken = token.replace(/\\/g, '/');

  if (normToken.includes('/')) {
    suffixCandidates.push('/' + normToken.replace(/^\/+/, ''));
  } else if (CODE_FILE_EXT_RE.test(normToken)) {
    // e.g. `gateway.config.AgentConnectWebSocketConfig.java` or `AgentConnectWebSocketConfig.java`
    const extMatch = normToken.match(/(\.[a-z0-9]+)$/i)!;
    const ext = extMatch[1];
    const stem = normToken.slice(0, -ext.length);
    if (stem.includes('.')) {
      suffixCandidates.push('/' + stem.replace(/\./g, '/') + ext);
    }
    suffixCandidates.push('/' + normToken);
  } else {
    // e.g. `gateway.config.AgentConnectWebSocketConfig` (package + class without extension)
    const slashStem = normToken.replace(/\./g, '/');
    for (const ext of ['.java', '.kt', '.scala', '.groovy', '.ts', '.tsx', '.py', '.go', '.rs']) {
      suffixCandidates.push(`/${slashStem}${ext}`);
    }
    const lastSeg = normToken.split('.').pop();
    if (lastSeg && lastSeg !== normToken) {
      for (const ext of ['.java', '.kt', '.ts', '.py', '.go']) {
        suffixCandidates.push(`/${lastSeg}${ext}`);
      }
    }
  }

  const allFiles = await listWorkspaceFilesFast(rootResolved);
  for (const suffix of suffixCandidates) {
    const lowerSuffix = suffix.toLowerCase();
    const hit = allFiles.find((rel) => ('/' + rel.replace(/\\/g, '/')).toLowerCase().endsWith(lowerSuffix));
    if (hit) {
      const absTarget = path.resolve(rootResolved, hit);
      if (absTarget.startsWith(rootResolved + path.sep)) {
        return { absTarget, line };
      }
    }
  }

  return null;
}
