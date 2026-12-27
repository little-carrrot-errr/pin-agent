import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { IdeScheme, PinAgentConfig, WorkspaceAlias } from '@pin-agent/shared';

const execFileAsync = promisify(execFile);

export interface NativeDirectoryPickResult {
  cancelled: boolean;
  path?: string;
}

/**
 * Opens the native OS directory chooser dialog (macOS Finder `choose folder`, Linux zenity/kdialog, Windows FolderBrowserDialog).
 * Safe against path escaping issues by passing arguments via `argv` instead of string interpolation.
 */
export async function pickDirectoryNative(opts?: {
  prompt?: string;
  defaultPath?: string;
}): Promise<NativeDirectoryPickResult> {
  const promptText = opts?.prompt || '选择 PinAgent 本地 CLI 工作目录 / 代码仓库：';
  let startDir = '';
  if (opts?.defaultPath) {
    try {
      const st = await fs.stat(opts.defaultPath);
      if (st.isDirectory()) startDir = opts.defaultPath;
    } catch {
      // ignore invalid defaultPath
    }
  }

  if (process.platform === 'darwin') {
    const appleScript = `
on run argv
  set promptText to item 1 of argv
  set defaultDir to item 2 of argv
  try
    tell application (path to frontmost application as text)
      if defaultDir is not "" then
        set chosenFolder to choose folder with prompt promptText default location (POSIX file defaultDir)
      else
        set chosenFolder to choose folder with prompt promptText
      end if
    end tell
    return POSIX path of chosenFolder
  on error errMsg number errNum
    if errNum is -128 then
      return "__CANCELLED__"
    end if
    try
      activate
      if defaultDir is not "" then
        set chosenFolder to choose folder with prompt promptText default location (POSIX file defaultDir)
      else
        set chosenFolder to choose folder with prompt promptText
      end if
      return POSIX path of chosenFolder
    on error errMsg2 number errNum2
      if errNum2 is -128 then
        return "__CANCELLED__"
      end if
      error errMsg2 number errNum2
    end try
  end try
end run
`.trim();

    const { stdout } = await execFileAsync(
      'osascript',
      ['-e', appleScript, '--', promptText, startDir],
      { timeout: 180_000 }
    );
    const out = stdout.trim();
    if (!out || out === '__CANCELLED__') {
      return { cancelled: true };
    }
    const cleanPath = out.length > 1 ? out.replace(/\/+$/, '') : out;
    return { cancelled: false, path: path.resolve(cleanPath) };
  }

  if (process.platform === 'win32') {
    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = $env:PIN_AGENT_PICK_PROMPT
if ($env:PIN_AGENT_PICK_DEFAULT) { $dlg.SelectedPath = $env:PIN_AGENT_PICK_DEFAULT }
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dlg.SelectedPath
} else {
  Write-Output "__CANCELLED__"
}
`.trim();
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-Sta', '-Command', psScript],
      {
        timeout: 180_000,
        env: {
          ...process.env,
          PIN_AGENT_PICK_PROMPT: promptText,
          PIN_AGENT_PICK_DEFAULT: startDir
        }
      }
    );
    const out = stdout.trim();
    if (!out || out === '__CANCELLED__') return { cancelled: true };
    return { cancelled: false, path: path.resolve(out) };
  }

  // Linux (zenity or kdialog)
  try {
    const args = ['--file-selection', '--directory', `--title=${promptText}`];
    if (startDir) args.push(`--filename=${startDir}/`);
    const { stdout } = await execFileAsync('zenity', args, { timeout: 180_000 });
    const out = stdout.trim();
    return out ? { cancelled: false, path: path.resolve(out) } : { cancelled: true };
  } catch (err: any) {
    if (err?.code === 1) return { cancelled: true };
    try {
      const { stdout } = await execFileAsync(
        'kdialog',
        ['--getexistingdirectory', startDir || process.cwd(), '--title', promptText],
        { timeout: 180_000 }
      );
      const out = stdout.trim();
      return out ? { cancelled: false, path: path.resolve(out) } : { cancelled: true };
    } catch (err2: any) {
      if (err2?.code === 1) return { cancelled: true };
      throw new Error('当前系统未找到图形目录选择器 (osascript / zenity / kdialog)');
    }
  }
}

export function registerWorkspaceDirectory(
  config: PinAgentConfig,
  rawDirPath: string,
  preferredIdeScheme?: IdeScheme
): { config: PinAgentConfig; workspace: WorkspaceAlias; created: boolean } {
  const resolved = path.resolve(rawDirPath.trim());
  const next = structuredClone(config);

  const existing = next.workspaces.find((w) => path.resolve(w.path) === resolved);
  if (existing) {
    return { config: next, workspace: existing, created: false };
  }

  const rawBase = path.basename(resolved) || 'workspace';
  const sanitizeSlug = (s: string) =>
    s
      .trim()
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'workspace';

  let candidateAlias = sanitizeSlug(rawBase);
  const takenAliases = new Set(next.workspaces.map((w) => w.alias.toLowerCase()));

  if (takenAliases.has(candidateAlias.toLowerCase())) {
    const parentBase = sanitizeSlug(path.basename(path.dirname(resolved)) || 'dir');
    candidateAlias = `${parentBase}-${candidateAlias}`;
  }
  let suffix = 2;
  const baseCandidate = candidateAlias;
  while (takenAliases.has(candidateAlias.toLowerCase())) {
    candidateAlias = `${baseCandidate}-${suffix++}`;
  }

  const workspace: WorkspaceAlias = {
    alias: candidateAlias,
    path: resolved,
    ideScheme: preferredIdeScheme || next.workspaces[0]?.ideScheme || 'vscode'
  };
  next.workspaces.unshift(workspace);
  return { config: next, workspace, created: true };
}
