import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  HTML_DIR_WORKSPACE_ALIAS,
  inferContextWindowLimit,
  type AgentProfile,
  type CliSessionHistoryTurn,
  type CliSessionSummary,
  type ContextUsageSnapshot,
  type PinAgentConfig,
  type TextQuoteAnchor
} from '@pin-agent/shared';
import { ensureConfigDir, getConfigDir } from './config-store.js';
import { resolveHtmlFileDir } from './cli-runner.js';

const execFileAsync = promisify(execFile);

interface PersistedPinAgentDialogMeta {
  agentId: string;
  sessionId: string;
  workspacePath?: string;
  workspaceAlias?: string;
  title: string;
  updatedAt: string;
  turns: CliSessionHistoryTurn[];
}

function getDialogsStoreDir(): string {
  return path.join(getConfigDir(), 'dialogs');
}

function sanitizeFilenameToken(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
}

export async function recordPinAgentSessionTurn(meta: {
  agentId: string;
  sessionId: string;
  workspacePath?: string;
  workspaceAlias?: string;
  userTurn: CliSessionHistoryTurn;
  assistantTurn: CliSessionHistoryTurn;
}): Promise<void> {
  if (!meta.sessionId) return;
  try {
    await ensureConfigDir();
    const dir = getDialogsStoreDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const file = path.join(
      dir,
      `${sanitizeFilenameToken(meta.agentId)}__${sanitizeFilenameToken(meta.sessionId)}.json`
    );

    let existing: PersistedPinAgentDialogMeta | null = null;
    try {
      existing = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      // create fresh
    }

    const turns = existing?.turns ? [...existing.turns] : [];
    turns.push(meta.userTurn, meta.assistantTurn);
    const titleSeed =
      existing?.title ||
      meta.userTurn.text.trim() ||
      meta.userTurn.attachedExcerpt?.trim() ||
      'HTML 阅读考证会话';

    const next: PersistedPinAgentDialogMeta = {
      agentId: meta.agentId,
      sessionId: meta.sessionId,
      workspacePath: meta.workspacePath || existing?.workspacePath,
      workspaceAlias: meta.workspaceAlias || existing?.workspaceAlias,
      title: titleSeed.replace(/\s+/g, ' ').slice(0, 80),
      updatedAt: new Date().toISOString(),
      turns: turns.slice(-60)
    };

    await fs.writeFile(file, JSON.stringify(next, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  } catch {
    // ignore background history write error
  }
}

async function loadPinAgentSessionMeta(
  agentId: string,
  sessionId: string
): Promise<PersistedPinAgentDialogMeta | null> {
  try {
    const file = path.join(
      getDialogsStoreDir(),
      `${sanitizeFilenameToken(agentId)}__${sanitizeFilenameToken(sessionId)}.json`
    );
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function listPinAgentSavedSessions(agentId: string): Promise<PersistedPinAgentDialogMeta[]> {
  try {
    const dir = getDialogsStoreDir();
    const names = await fs.readdir(dir);
    const prefix = `${sanitizeFilenameToken(agentId)}__`;
    const items: PersistedPinAgentDialogMeta[] = [];
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(
          await fs.readFile(path.join(dir, name), 'utf8')
        ) as PersistedPinAgentDialogMeta;
        if (parsed?.sessionId) items.push(parsed);
      } catch {
        // ignore corrupted file
      }
    }
    return items;
  } catch {
    return [];
  }
}

export function resolveActiveWorkdirPath(
  config: PinAgentConfig,
  workspaceAlias?: string,
  htmlFilePath?: string
): string | undefined {
  if (workspaceAlias === HTML_DIR_WORKSPACE_ALIAS) {
    return resolveHtmlFileDir(htmlFilePath);
  }
  if (workspaceAlias) {
    const ws = config.workspaces.find((w) => w.alias === workspaceAlias);
    if (ws?.path) return path.resolve(ws.path);
  }
  return resolveHtmlFileDir(htmlFilePath);
}

export function classifyWorkdirRelation(
  sessionDirs: string[],
  targetWorkdir?: string
): 'exact' | 'related' | 'other' {
  if (!targetWorkdir || sessionDirs.length === 0) return 'other';
  const normTarget = path.resolve(targetWorkdir);
  let sawRelated = false;

  for (const rawDir of sessionDirs) {
    if (!rawDir) continue;
    const normCand = path.resolve(rawDir);
    if (normCand === normTarget) return 'exact';
    if (
      normTarget.startsWith(normCand + path.sep) ||
      normCand.startsWith(normTarget + path.sep)
    ) {
      sawRelated = true;
    }
  }
  return sawRelated ? 'related' : 'other';
}

function formatWorkspaceDisplayLabel(config: PinAgentConfig, sessionDirs: string[]): string | undefined {
  const first = sessionDirs.find(Boolean);
  if (!first) return undefined;
  const resolved = path.resolve(first);
  const matchedAlias = config.workspaces.find((w) => path.resolve(w.path) === resolved);
  if (matchedAlias) return matchedAlias.alias;
  return path.basename(resolved) || resolved;
}

function isInternalDistillerText(s: string): boolean {
  return (
    s.includes('你是一个顶级源码考证与技术写作专家') ||
    s.includes('请将问答结论提炼为一张') ||
    s.includes('请将问答精炼为简洁清晰的 HTML 便签 JSON') ||
    s === 'Reply with ONLY the single word: PONG'
  );
}

/**
 * Parses a PinAgent-composed contextual prompt (or `<USER_REQUEST>` wrapper in agy transcripts)
 * back into a clean user question + optional HTML quote excerpt!
 */
export function extractCleanUserPromptParts(rawContent: string): {
  text: string;
  attachedExcerpt?: string;
  attachedSectionHeading?: string;
} {
  let body = rawContent.trim();

  // Strip Antigravity transcript `<USER_REQUEST>...</USER_REQUEST>` wrapper if present
  const urMatches = Array.from(body.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g));
  if (urMatches.length > 0) {
    body = urMatches.map((m) => m[1].trim()).join('\n\n');
  } else {
    body = body
      .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/g, '')
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .trim();
  }

  let attachedSectionHeading: string | undefined;
  let attachedExcerpt: string | undefined;

  const secMatch = body.match(/^- 所在章节：(.+)$/m);
  if (secMatch) attachedSectionHeading = secMatch[1].trim();

  const quoteMatch = body.match(/- 划词片段：\n"""\n([\s\S]*?)\n"""/);
  if (quoteMatch) attachedExcerpt = quoteMatch[1].trim();

  // New v0.7+ question-first layout: `<userQuestion>\n\n---\n【阅读上下文...】`
  const sepMatch = body.match(
    /^([\s\S]*?)\n+---\n+(?:【阅读上下文（来自本地 HTML 知识页）】|【新选中的 HTML 页面片段】)/
  );
  if (sepMatch && sepMatch[1].trim()) {
    return {
      text: sepMatch[1].trim(),
      attachedExcerpt,
      attachedSectionHeading
    };
  }

  // Legacy layout: `【阅读上下文...】 ... \n问题：<userQuestion>`
  const qIdx = body.lastIndexOf('\n问题：');
  if (
    qIdx >= 0 &&
    (body.includes('【阅读上下文（来自本地 HTML 知识页）】') ||
      body.includes('【新选中的 HTML 页面片段】'))
  ) {
    return {
      text: body.slice(qIdx + '\n问题：'.length).trim(),
      attachedExcerpt,
      attachedSectionHeading
    };
  }

  // Strip standalone read-only / writable system guard lines from PinAgent follow-up prompts
  const stripped = body
    .replace(/^（侧栏只读[\s\S]*?）\s*/m, '')
    .replace(/^（提醒：当前(?:仍为侧栏只读|处于「可改 HTML」)[\s\S]*?）\s*/m, '')
    .replace(/^【✏️ 当前已开启「可改 HTML」[\s\S]*?修改要点（浏览器会自动刷新左侧页面展示你的修改）。\s*/m, '')
    .replace(/^【附带截图文件[\s\S]*?(?:\n\n|$)/m, '')
    .trim();

  return {
    text: stripped || body,
    attachedExcerpt,
    attachedSectionHeading
  };
}

function parseWorkspaceUrisJson(rawJson: string): string[] {
  try {
    const arr = JSON.parse(rawJson);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((u) => {
        if (typeof u !== 'string') return '';
        if (u.startsWith('file://')) {
          try {
            return decodeURIComponent(new URL(u).pathname);
          } catch {
            return '';
          }
        }
        return u;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function readAgyAnnotationTitle(convId: string): Promise<string | undefined> {
  try {
    const p = path.join(
      os.homedir(),
      '.gemini',
      'antigravity-cli',
      'annotations',
      `${convId}.pbtxt`
    );
    const raw = await fs.readFile(p, 'utf8');
    const m = raw.match(/title:\s*"((?:[^"\\]|\\.)*)"/);
    return m ? m[1].replace(/\\"/g, '"').trim() : undefined;
  } catch {
    return undefined;
  }
}

async function listAgySessions(
  config: PinAgentConfig,
  targetWorkdir?: string,
  limit = 40
): Promise<CliSessionSummary[]> {
  const agyDir = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const dbPath = path.join(agyDir, 'conversation_summaries.db');
  const sandboxDir = path.join(getConfigDir(), 'sandbox-cwd');
  const results: CliSessionSummary[] = [];

  try {
    await fs.access(dbPath);
    const sql = `SELECT conversation_id, title, substr(preview, 1, 220) AS preview, step_count, last_modified_time, workspace_uris, status
                 FROM conversation_summaries
                 WHERE non_top_level = 0 AND killed = 0 AND step_count > 0
                 ORDER BY last_modified_time DESC
                 LIMIT ${Math.max(20, Math.min(200, limit * 3))};`;
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      timeout: 4000
    });
    const rows = JSON.parse(stdout.trim() || '[]') as any[];

    for (const row of rows) {
      const sid = String(row.conversation_id || '').trim();
      if (!sid) continue;
      const rawPreview = String(row.preview || '').trim();
      if (isInternalDistillerText(rawPreview)) continue;

      const dirs = parseWorkspaceUrisJson(String(row.workspace_uris || '[]')).filter(
        (d) => path.resolve(d) !== path.resolve(sandboxDir)
      );
      const customTitle = await readAgyAnnotationTitle(sid);
      const cleanPreview = extractCleanUserPromptParts(rawPreview).text.replace(/\s+/g, ' ').trim();
      const rawTitle = (customTitle || String(row.title || '')).trim();
      const title =
        rawTitle && rawTitle !== '(untitled)'
          ? rawTitle
          : cleanPreview.slice(0, 52) || `会话 #${sid.slice(0, 8)}`;

      if (isInternalDistillerText(title)) continue;

      const relation = classifyWorkdirRelation(dirs, targetWorkdir);
      const statusStr = String(row.status || '');
      const isRunning = /RUNNING|BUSY/i.test(statusStr);
      const isoTime = row.last_modified_time
        ? new Date(String(row.last_modified_time).replace(' ', 'T')).toISOString()
        : new Date().toISOString();

      results.push({
        sessionId: sid,
        agentId: 'agy',
        title,
        preview: cleanPreview.slice(0, 110),
        updatedAt: isoTime,
        stepCount: typeof row.step_count === 'number' ? row.step_count : undefined,
        workspaceLabel: formatWorkspaceDisplayLabel(config, dirs),
        workdirRelation: relation,
        status: isRunning ? 'active' : 'idle'
      });
    }
    return results;
  } catch {
    // Fallback if sqlite3 binary is unavailable: parse ~/.gemini/antigravity-cli/history.jsonl
    try {
      const histRaw = await fs.readFile(path.join(agyDir, 'history.jsonl'), 'utf8');
      const byConv = new Map<
        string,
        { sid: string; display: string; timestamp: number; workspace?: string }
      >();
      for (const line of histRaw.split(/\r?\n/)) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const item = JSON.parse(line);
          if (item.conversationId && item.display) {
            byConv.set(item.conversationId, {
              sid: item.conversationId,
              display: String(item.display),
              timestamp: Number(item.timestamp || Date.now()),
              workspace: typeof item.workspace === 'string' ? item.workspace : undefined
            });
          }
        } catch {
          // ignore
        }
      }
      for (const item of Array.from(byConv.values()).sort((a, b) => b.timestamp - a.timestamp)) {
        if (isInternalDistillerText(item.display)) continue;
        const dirs = item.workspace ? [item.workspace] : [];
        const customTitle = await readAgyAnnotationTitle(item.sid);
        results.push({
          sessionId: item.sid,
          agentId: 'agy',
          title: customTitle || item.display.replace(/\s+/g, ' ').slice(0, 52),
          preview: item.display.replace(/\s+/g, ' ').slice(0, 110),
          updatedAt: new Date(item.timestamp).toISOString(),
          workspaceLabel: formatWorkspaceDisplayLabel(config, dirs),
          workdirRelation: classifyWorkdirRelation(dirs, targetWorkdir),
          status: 'idle'
        });
      }
    } catch {
      // ignore
    }
    return results;
  }
}

async function listClaudeSessions(
  config: PinAgentConfig,
  targetWorkdir?: string,
  limit = 40
): Promise<CliSessionSummary[]> {
  const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
  const results: CliSessionSummary[] = [];

  try {
    const projectDirs = await fs.readdir(projectsRoot, { withFileTypes: true });
    const candidates: { filePath: string; mtimeMs: number; sessionId: string }[] = [];

    for (const dirent of projectDirs) {
      if (!dirent.isDirectory()) continue;
      const subDir = path.join(projectsRoot, dirent.name);
      const files = await fs.readdir(subDir).catch(() => []);
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        const full = path.join(subDir, f);
        const st = await fs.stat(full).catch(() => null);
        if (st && st.isFile() && st.size > 20) {
          candidates.push({
            filePath: full,
            mtimeMs: st.mtimeMs,
            sessionId: f.replace(/\.jsonl$/, '')
          });
        }
      }
    }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const cand of candidates.slice(0, Math.max(40, limit * 2))) {
      try {
        const fh = await fs.open(cand.filePath, 'r');
        const buf = Buffer.alloc(48 * 1024);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        await fh.close();
        const headText = buf.subarray(0, bytesRead).toString('utf8');

        let cwd = '';
        let firstPrompt = '';
        let stepCount = 0;

        for (const line of headText.split(/\r?\n/)) {
          const t = line.trim();
          if (!t.startsWith('{')) continue;
          try {
            const obj = JSON.parse(t);
            if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd;
            if (obj.type === 'user' || obj.type === 'assistant') stepCount++;
            if (!firstPrompt) {
              if (obj.type === 'queue-operation' && typeof obj.content === 'string') {
                firstPrompt = obj.content;
              } else if (obj.type === 'user') {
                const mc = obj.message?.content;
                if (typeof mc === 'string') firstPrompt = mc;
                else if (Array.isArray(mc)) {
                  const tb = mc.find((b: any) => b?.type === 'text' && b.text);
                  if (tb) firstPrompt = tb.text;
                }
              }
            }
          } catch {
            // partial trailing line in 48KB chunk
          }
        }

        if (!firstPrompt || isInternalDistillerText(firstPrompt)) continue;
        const clean = extractCleanUserPromptParts(firstPrompt).text.replace(/\s+/g, ' ').trim();
        if (!clean || isInternalDistillerText(clean)) continue;

        const dirs = cwd ? [cwd] : [];
        results.push({
          sessionId: cand.sessionId,
          agentId: 'claude',
          title: clean.slice(0, 52),
          preview: clean.slice(0, 110),
          updatedAt: new Date(cand.mtimeMs).toISOString(),
          stepCount: stepCount > 0 ? stepCount : undefined,
          workspaceLabel: formatWorkspaceDisplayLabel(config, dirs),
          workdirRelation: classifyWorkdirRelation(dirs, targetWorkdir),
          status: 'idle'
        });
      } catch {
        // ignore unreadable session file
      }
    }
  } catch {
    // ~/.claude/projects does not exist
  }

  return results;
}

async function listCodexSessions(
  config: PinAgentConfig,
  targetWorkdir?: string
): Promise<CliSessionSummary[]> {
  const sessionsRoot = path.join(os.homedir(), '.codex', 'sessions');
  const results: CliSessionSummary[] = [];
  try {
    const years = await fs.readdir(sessionsRoot).catch(() => []);
    const files: { full: string; mtimeMs: number }[] = [];
    for (const y of years.slice(-2)) {
      const yDir = path.join(sessionsRoot, y);
      const months = await fs.readdir(yDir).catch(() => []);
      for (const m of months.slice(-3)) {
        const mDir = path.join(yDir, m);
        const days = await fs.readdir(mDir).catch(() => []);
        for (const d of days) {
          const dDir = path.join(mDir, d);
          const names = await fs.readdir(dDir).catch(() => []);
          for (const n of names) {
            if (!n.endsWith('.jsonl')) continue;
            const full = path.join(dDir, n);
            const st = await fs.stat(full).catch(() => null);
            if (st?.isFile()) files.push({ full, mtimeMs: st.mtimeMs });
          }
        }
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const f of files.slice(0, 30)) {
      const raw = (await fs.readFile(f.full, 'utf8')).slice(0, 24_000);
      let sid = '';
      let cwd = '';
      let preview = '';
      for (const line of raw.split(/\r?\n/)) {
        if (!line.startsWith('{')) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'session_meta' && obj.payload) {
            sid = obj.payload.id || sid;
            cwd = obj.payload.cwd || cwd;
          }
          if (!preview && obj.payload?.role === 'user' && Array.isArray(obj.payload?.content)) {
            const tb = obj.payload.content.find((c: any) => c.text);
            if (tb?.text) preview = String(tb.text);
          }
        } catch {
          // ignore
        }
      }
      if (!sid) continue;
      const clean = extractCleanUserPromptParts(preview || sid).text.replace(/\s+/g, ' ').trim();
      const dirs = cwd ? [cwd] : [];
      results.push({
        sessionId: sid,
        agentId: 'codex',
        title: clean.slice(0, 52) || `Codex #${sid.slice(0, 8)}`,
        preview: clean.slice(0, 110),
        updatedAt: new Date(f.mtimeMs).toISOString(),
        workspaceLabel: formatWorkspaceDisplayLabel(config, dirs),
        workdirRelation: classifyWorkdirRelation(dirs, targetWorkdir),
        status: 'idle'
      });
    }
  } catch {
    // ignore
  }
  return results;
}

function detectCliKind(agent: AgentProfile): 'agy' | 'claude' | 'opencode' | 'gemini' | 'codex' | 'custom' {
  const id = agent.id.toLowerCase();
  const cmdBase = agent.command.split(/[\\/]/).pop()?.toLowerCase() || id;
  if (cmdBase === 'agy' || id === 'agy') return 'agy';
  if (cmdBase === 'claude' || cmdBase === 'cc' || id === 'claude' || id === 'cc') return 'claude';
  if (cmdBase === 'opencode' || id === 'opencode') return 'opencode';
  if (cmdBase === 'gemini' || id === 'gemini') return 'gemini';
  if (cmdBase === 'codex' || id === 'codex') return 'codex';
  return 'custom';
}

export async function listHistoricalCliSessions(
  config: PinAgentConfig,
  opts: {
    agentId: string;
    workspaceAlias?: string;
    htmlFilePath?: string;
    includeAllDirs?: boolean;
    limit?: number;
  }
): Promise<{
  activeWorkdirLabel?: string;
  hasActiveWorkdir: boolean;
  sessions: CliSessionSummary[];
}> {
  const agent = config.agents.find((a) => a.id === opts.agentId);
  if (!agent) {
    return { hasActiveWorkdir: false, sessions: [] };
  }

  const targetWorkdir = resolveActiveWorkdirPath(config, opts.workspaceAlias, opts.htmlFilePath);
  const activeWorkdirLabel = targetWorkdir
    ? formatWorkspaceDisplayLabel(config, [targetWorkdir])
    : undefined;
  const limit = opts.limit || 30;
  const kind = detectCliKind(agent);

  let nativeList: CliSessionSummary[] = [];
  if (kind === 'agy') {
    nativeList = await listAgySessions(config, targetWorkdir, limit);
  } else if (kind === 'claude') {
    nativeList = await listClaudeSessions(config, targetWorkdir, limit);
  } else if (kind === 'codex') {
    nativeList = await listCodexSessions(config, targetWorkdir);
  }

  // Merge PinAgent's own persisted dialog metadata (supports all CLIs & preserves rich PinAgent titles)
  const localSaved = await listPinAgentSavedSessions(agent.id);
  const byId = new Map<string, CliSessionSummary>();
  for (const item of nativeList) {
    byId.set(item.sessionId, item);
  }
  for (const saved of localSaved) {
    const dirs = saved.workspacePath ? [saved.workspacePath] : [];
    const rel = classifyWorkdirRelation(dirs, targetWorkdir);
    const existing = byId.get(saved.sessionId);
    if (existing) {
      if (existing.workdirRelation === 'other' && rel !== 'other') {
        existing.workdirRelation = rel;
        existing.workspaceLabel =
          saved.workspaceAlias || formatWorkspaceDisplayLabel(config, dirs) || existing.workspaceLabel;
      }
    } else {
      const lastUser = [...saved.turns].reverse().find((t) => t.role === 'user');
      byId.set(saved.sessionId, {
        sessionId: saved.sessionId,
        agentId: agent.id,
        title: saved.title,
        preview: lastUser?.text?.slice(0, 110) || saved.title,
        updatedAt: saved.updatedAt,
        stepCount: saved.turns.length,
        workspaceLabel: saved.workspaceAlias || formatWorkspaceDisplayLabel(config, dirs),
        workdirRelation: rel,
        status: 'idle'
      });
    }
  }

  const relationRank: Record<'exact' | 'related' | 'other', number> = {
    exact: 0,
    related: 1,
    other: 2
  };

  let merged = Array.from(byId.values());
  if (targetWorkdir && !opts.includeAllDirs) {
    const matching = merged.filter((s) => s.workdirRelation !== 'other');
    // If there are matching sessions in the current working directory, show them cleanly;
    // if none exist yet in this folder, still fall back to recent sessions clearly marked with their folder badge!
    if (matching.length > 0) {
      merged = matching;
    }
  }

  merged.sort((a, b) => {
    const rDiff = relationRank[a.workdirRelation] - relationRank[b.workdirRelation];
    if (rDiff !== 0) return rDiff;
    return Date.parse(b.updatedAt || '0') - Date.parse(a.updatedAt || '0');
  });

  return {
    activeWorkdirLabel,
    hasActiveWorkdir: Boolean(targetWorkdir),
    sessions: merged.slice(0, limit)
  };
}

export async function loadHistoricalCliSessionMessages(
  config: PinAgentConfig,
  agentId: string,
  sessionId: string
): Promise<CliSessionHistoryTurn[]> {
  const agent = config.agents.find((a) => a.id === agentId);
  if (!agent || !sessionId) return [];

  const kind = detectCliKind(agent);
  const pinMeta = await loadPinAgentSessionMeta(agentId, sessionId);
  const pinAnchorsByQuestion = new Map<
    string,
    {
      attachedExcerpt?: string;
      attachedAnchor?: TextQuoteAnchor;
      attachedSectionHeading?: string;
      attachedFileUrl?: string;
    }
  >();
  if (pinMeta?.turns) {
    for (const t of pinMeta.turns) {
      if (t.role === 'user' && t.text) {
        pinAnchorsByQuestion.set(t.text.trim(), {
          attachedExcerpt: t.attachedExcerpt,
          attachedAnchor: t.attachedAnchor,
          attachedSectionHeading: t.attachedSectionHeading,
          attachedFileUrl: t.attachedFileUrl
        });
      }
    }
  }

  if (kind === 'agy') {
    const transcriptPath = path.join(
      os.homedir(),
      '.gemini',
      'antigravity-cli',
      'brain',
      sanitizeFilenameToken(sessionId),
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    try {
      const raw = await fs.readFile(transcriptPath, 'utf8');
      const turns: CliSessionHistoryTurn[] = [];

      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const entry = JSON.parse(trimmed);
          if (
            (entry.type === 'USER_INPUT' || entry.source === 'USER_EXPLICIT') &&
            typeof entry.content === 'string' &&
            entry.content.trim()
          ) {
            const extracted = extractCleanUserPromptParts(entry.content);
            if (!extracted.text && !extracted.attachedExcerpt) continue;
            const rich = pinAnchorsByQuestion.get(extracted.text.trim());
            const excerpt = rich?.attachedExcerpt || extracted.attachedExcerpt;
            turns.push({
              role: 'user',
              text: extracted.text,
              attachedExcerpt: excerpt,
              attachedAnchor:
                rich?.attachedAnchor ||
                (excerpt ? { exact: excerpt, prefix: '', suffix: '' } : undefined),
              attachedSectionHeading:
                rich?.attachedSectionHeading || extracted.attachedSectionHeading,
              attachedFileUrl: rich?.attachedFileUrl,
              createdAt: entry.created_at
            });
          } else if (entry.type === 'PLANNER_RESPONSE') {
            // CRITICAL: Only accept `PLANNER_RESPONSE` (never `type === 'GENERIC'`, which also has `source === 'MODEL'`
            // in agy transcripts and contains raw `read_file` / `run_command` tool output!).
            const cleanText = typeof entry.content === 'string' ? entry.content.trim() : '';
            const cleanThink = typeof entry.thinking === 'string' ? entry.thinking.trim() : '';
            if (!cleanText && !cleanThink) continue;

            const prev = turns[turns.length - 1];
            if (prev && prev.role === 'assistant') {
              if (cleanText) {
                prev.text = prev.text ? `${prev.text}\n\n${cleanText}` : cleanText;
              }
              if (cleanThink) {
                prev.thoughts = prev.thoughts ? `${prev.thoughts}\n\n${cleanThink}` : cleanThink;
              }
            } else {
              turns.push({
                role: 'assistant',
                text: cleanText,
                thoughts: cleanThink || undefined,
                createdAt: entry.created_at
              });
            }
          }
        } catch {
          // ignore malformed transcript line
        }
      }

      if (turns.length > 0) {
        return turns.slice(-40);
      }
    } catch {
      // fall back to pinMeta below
    }
  }

  if (kind === 'claude') {
    const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
    try {
      const dirs = await fs.readdir(projectsRoot, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const candidateFile = path.join(
          projectsRoot,
          d.name,
          `${sanitizeFilenameToken(sessionId)}.jsonl`
        );
        const raw = await fs.readFile(candidateFile, 'utf8').catch(() => null);
        if (!raw) continue;

        const turns: CliSessionHistoryTurn[] = [];
        for (const line of raw.split(/\r?\n/)) {
          const t = line.trim();
          if (!t.startsWith('{')) continue;
          try {
            const obj = JSON.parse(t);
            if (obj.type === 'user' && obj.message?.content) {
              const mc = obj.message.content;
              let rawText = '';
              if (typeof mc === 'string') rawText = mc;
              else if (Array.isArray(mc)) {
                rawText = mc
                  .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
                  .map((b: any) => b.text)
                  .join('\n');
              }
              if (!rawText.trim()) continue;
              const extracted = extractCleanUserPromptParts(rawText);
              const rich = pinAnchorsByQuestion.get(extracted.text.trim());
              const excerpt = rich?.attachedExcerpt || extracted.attachedExcerpt;
              turns.push({
                role: 'user',
                text: extracted.text,
                attachedExcerpt: excerpt,
                attachedAnchor:
                  rich?.attachedAnchor ||
                  (excerpt ? { exact: excerpt, prefix: '', suffix: '' } : undefined),
                attachedSectionHeading:
                  rich?.attachedSectionHeading || extracted.attachedSectionHeading,
                attachedFileUrl: rich?.attachedFileUrl,
                createdAt: obj.timestamp
              });
            } else if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
              const texts = obj.message.content
                .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
                .map((b: any) => b.text.trim())
                .filter(Boolean);
              const thinks = obj.message.content
                .filter((b: any) => b?.type === 'thinking' && typeof b.thinking === 'string')
                .map((b: any) => b.thinking.trim())
                .filter(Boolean);
              if (texts.length === 0) continue;
              const prev = turns[turns.length - 1];
              if (prev && prev.role === 'assistant') {
                prev.text += '\n\n' + texts.join('\n');
                if (thinks.length > 0) {
                  prev.thoughts = (prev.thoughts ? prev.thoughts + '\n' : '') + thinks.join('\n');
                }
              } else {
                turns.push({
                  role: 'assistant',
                  text: texts.join('\n'),
                  thoughts: thinks.length > 0 ? thinks.join('\n') : undefined,
                  createdAt: obj.timestamp
                });
              }
            }
          } catch {
            // ignore
          }
        }
        if (turns.length > 0) return turns.slice(-40);
      }
    } catch {
      // fall back to pinMeta below
    }
  }

  return pinMeta?.turns ? pinMeta.turns.slice(-40) : [];
}

/**
 * Inspects the latest LLM step in a CLI session transcript to hydrate exact Context Window Usage %
 * immediately when opening or resuming an existing conversation!
 */
export async function inspectLatestSessionContextUsage(
  config: PinAgentConfig,
  agentId: string,
  sessionId: string
): Promise<ContextUsageSnapshot | undefined> {
  const agent = config.agents.find((a) => a.id === agentId);
  if (!agent || !sessionId) return undefined;
  const kind = detectCliKind(agent);

  if (kind === 'agy') {
    const transcriptPath = path.join(
      os.homedir(),
      '.gemini',
      'antigravity-cli',
      'brain',
      sanitizeFilenameToken(sessionId),
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    try {
      const raw = await fs.readFile(transcriptPath, 'utf8');
      let latestSnap: ContextUsageSnapshot | undefined;
      let lastModel: string | undefined = agent.model;

      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try {
          const entry = JSON.parse(t);
          if (typeof entry.model === 'string' && entry.model) {
            lastModel = entry.model;
          }
          if (entry.type === 'PLANNER_RESPONSE') {
            const inTok = Number(entry.input_tokens || 0);
            const cacheTok = Number(entry.cache_read_tokens || 0);
            const outTok = Number(entry.output_tokens || 0);
            if (inTok + cacheTok + outTok > 0) {
              const total = inTok + cacheTok + outTok;
              const limit = inferContextWindowLimit('agy', lastModel);
              latestSnap = {
                contextTokens: total,
                inputTokens: inTok,
                cacheReadTokens: cacheTok,
                outputTokens: outTok,
                contextWindowLimit: limit,
                usagePercent: Math.min(100, Number(((total / limit) * 100).toFixed(1))),
                modelId: lastModel
              };
            }
          } else if (entry.type === 'CHECKPOINT') {
            const pre = Number(entry.input_tokens || 0) + Number(entry.cache_read_tokens || 0);
            const sumOut = Number(entry.output_tokens || 400);
            const post = Math.max(1_500, Math.min(pre || 15_000, 12_500 + sumOut * 2));
            const limit = inferContextWindowLimit('agy', lastModel);
            latestSnap = {
              contextTokens: post,
              inputTokens: post,
              cacheReadTokens: 0,
              outputTokens: sumOut,
              contextWindowLimit: limit,
              usagePercent: Math.min(100, Number(((post / limit) * 100).toFixed(1))),
              modelId: lastModel,
              compacted: true,
              preCompactTokens: pre || undefined
            };
          }
        } catch {
          // ignore
        }
      }
      return latestSnap;
    } catch {
      return undefined;
    }
  }

  if (kind === 'claude') {
    const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
    try {
      const dirs = await fs.readdir(projectsRoot, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const candidateFile = path.join(
          projectsRoot,
          d.name,
          `${sanitizeFilenameToken(sessionId)}.jsonl`
        );
        const raw = await fs.readFile(candidateFile, 'utf8').catch(() => null);
        if (!raw) continue;
        let latestSnap: ContextUsageSnapshot | undefined;
        let lastModel: string | undefined = agent.model;
        for (const line of raw.split(/\r?\n/)) {
          if (!line.startsWith('{')) continue;
          try {
            const obj = JSON.parse(line);
            if (obj.type === 'assistant' && obj.message?.usage) {
              if (typeof obj.message.model === 'string') lastModel = obj.message.model;
              const u = obj.message.usage;
              const inTok = Number(u.input_tokens || 0) + Number(u.cache_creation_input_tokens || 0);
              const cacheTok = Number(u.cache_read_input_tokens || 0);
              const outTok = Number(u.output_tokens || 0);
              const total = inTok + cacheTok + outTok;
              if (total > 0) {
                const limit = inferContextWindowLimit('claude', lastModel);
                latestSnap = {
                  contextTokens: total,
                  inputTokens: inTok,
                  cacheReadTokens: cacheTok,
                  outputTokens: outTok,
                  contextWindowLimit: limit,
                  usagePercent: Math.min(100, Number(((total / limit) * 100).toFixed(1))),
                  modelId: lastModel
                };
              }
            }
          } catch {
            // ignore
          }
        }
        if (latestSnap) return latestSnap;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}
