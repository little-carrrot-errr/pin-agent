import {
  createDefaultConfig,
  type AgentProfile,
  type AgentProxyMode,
  type GlobalProxyMode,
  type IdeScheme,
  type NoteTheme,
  type PinAgentConfig,
  type WorkspaceAlias
} from '@pin-agent/shared';

let currentConfig: PinAgentConfig = createDefaultConfig();
let detectedMap = new Map<string, { installed: boolean; resolvedPath?: string }>();

const bridgeBadge = document.getElementById('bridgeBadge') as HTMLSpanElement;
const bridgeUrlInput = document.getElementById('bridgeUrl') as HTMLInputElement;
const bridgeTokenInput = document.getElementById('bridgeToken') as HTMLInputElement;
const btnReconnect = document.getElementById('btnReconnect') as HTMLButtonElement;
const configPathHint = document.getElementById('configPathHint') as HTMLSpanElement;

const proxyModeSelect = document.getElementById('proxyMode') as HTMLSelectElement;
const httpProxyInput = document.getElementById('httpProxy') as HTMLInputElement;
const socksProxyInput = document.getElementById('socksProxy') as HTMLInputElement;
const shellInitInput = document.getElementById('shellInit') as HTMLInputElement;
const noProxyInput = document.getElementById('noProxy') as HTMLInputElement;
const btnTestProxy = document.getElementById('btnTestProxy') as HTMLButtonElement;
const proxyTestResult = document.getElementById('proxyTestResult') as HTMLSpanElement;

const agentsContainer = document.getElementById('agentsContainer') as HTMLDivElement;
const btnAddAgent = document.getElementById('btnAddAgent') as HTMLButtonElement;

const workspacesContainer = document.getElementById('workspacesContainer') as HTMLDivElement;
const btnAddWorkspace = document.getElementById('btnAddWorkspace') as HTMLButtonElement;

const defaultThemeSelect = document.getElementById('defaultTheme') as HTMLSelectElement;
const defaultTemplateSelect = document.getElementById('defaultTemplateId') as HTMLSelectElement;
const createBackupCheckbox = document.getElementById('createBackupOnWrite') as HTMLInputElement;

const saveMsg = document.getElementById('saveMsg') as HTMLSpanElement;
const btnSaveAll = document.getElementById('btnSaveAll') as HTMLButtonElement;

async function loadAll(): Promise<void> {
  const stored = await chrome.storage.local.get(['bridgeUrl', 'bridgeToken']);
  bridgeUrlInput.value = String(stored.bridgeUrl || 'http://127.0.0.1:17321');
  bridgeTokenInput.value = String(stored.bridgeToken || '');

  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge:getConfig' });
    if (!res?.ok || !res.config) {
      throw new Error(res?.error || '未连接');
    }
    currentConfig = res.config as PinAgentConfig;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [
        a.id,
        { installed: Boolean(a.installed), resolvedPath: a.resolvedPath }
      ])
    );
    bridgeBadge.className = 'pill ok';
    bridgeBadge.textContent = '🟢 Bridge 已连接';
    configPathHint.textContent = `本地配置文件: ${res.configPath || '~/.pin-agent/config.json'}`;
  } catch (err: any) {
    bridgeBadge.className = 'pill off';
    bridgeBadge.textContent = '🔴 Bridge 未启动';
    configPathHint.textContent = `连接提示: ${err?.message || '请先运行 npx @pin-agent/bridge start'}`;
  }

  renderForm();
}

function renderForm(): void {
  proxyModeSelect.value = currentConfig.proxy.mode || 'url';
  httpProxyInput.value = currentConfig.proxy.httpProxy || '';
  socksProxyInput.value = currentConfig.proxy.socksProxy || '';
  shellInitInput.value = currentConfig.proxy.shellInit || '';
  noProxyInput.value = currentConfig.proxy.noProxy || '';

  defaultThemeSelect.value = currentConfig.defaultTheme || 'amber';
  createBackupCheckbox.checked = currentConfig.createBackupOnWrite !== false;

  defaultTemplateSelect.innerHTML = '';
  for (const tpl of currentConfig.templates) {
    const opt = document.createElement('option');
    opt.value = tpl.id;
    opt.textContent = `${tpl.name} — ${tpl.description}`;
    if (tpl.id === currentConfig.defaultTemplateId) opt.selected = true;
    defaultTemplateSelect.appendChild(opt);
  }

  renderAgents();
  renderWorkspaces();
}

function renderAgents(): void {
  agentsContainer.innerHTML = '';
  currentConfig.agents.forEach((agent, idx) => {
    const det = detectedMap.get(agent.id);
    const wrap = document.createElement('div');
    wrap.className = 'agent-item';

    const envText = Object.entries(agent.env || {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    wrap.innerHTML = `
      <div class="agent-head">
        <div style="display:flex;align-items:center;gap:10px;">
          <input type="checkbox" data-field="enabled" ${agent.enabled ? 'checked' : ''} title="启用该 Agent" />
          <strong style="font-size:14.5px;color:#fde68a;">${escapeHtml(agent.name)}</strong>
          <span class="pill ${det?.installed ? 'ok' : 'off'}">
            ${det?.installed ? `✅ 已安装 (${escapeHtml(det.resolvedPath || agent.command)})` : '⚪ 未在 PATH 检测到'}
          </span>
        </div>
        <button type="button" class="btn danger" data-action="remove-agent" style="padding:4px 10px;font-size:11.5px;">移除</button>
      </div>
      <div class="grid-2" style="margin-bottom:8px;">
        <div>
          <label>Agent ID / 显示名称</label>
          <div style="display:grid;grid-template-columns:1fr 1.6fr;gap:6px;">
            <input type="text" data-field="id" value="${escapeHtml(agent.id)}" placeholder="id" />
            <input type="text" data-field="name" value="${escapeHtml(agent.name)}" placeholder="显示名称" />
          </div>
        </div>
        <div>
          <label>可执行命令 (PATH 命令名或绝对路径)</label>
          <input type="text" data-field="command" value="${escapeHtml(agent.command)}" placeholder="如 agy / claude / opencode" />
        </div>
      </div>
      <div class="grid-2" style="margin-bottom:8px;">
        <div>
          <label>🌐 该 CLI 的按需代理策略</label>
          <select data-field="proxyMode">
            <option value="auto" ${agent.proxyMode === 'auto' ? 'selected' : ''}>智能按需 (Auto：代理端口在线才挂载，离线自动直连)</option>
            <option value="on" ${agent.proxyMode === 'on' ? 'selected' : ''}>强制走全局代理 (On)</option>
            <option value="off" ${agent.proxyMode === 'off' ? 'selected' : ''}>纯净直连 (Off：显式清空代理变量)</option>
            <option value="custom" ${agent.proxyMode === 'custom' ? 'selected' : ''}>使用下方独立代理 URL (Custom)</option>
          </select>
        </div>
        <div>
          <label>独立代理 URL (仅选 Custom 时生效) / 可选指定模型</label>
          <div style="display:grid;grid-template-columns:1.3fr 1fr;gap:6px;">
            <input type="text" data-field="customProxyUrl" value="${escapeHtml(agent.customProxyUrl || '')}" placeholder="http://127.0.0.1:7890" />
            <input type="text" data-field="model" value="${escapeHtml(agent.model || '')}" placeholder="默认模型(可留空)" />
          </div>
        </div>
      </div>
      <div class="grid-2">
        <div>
          <label>独立环境变量 (每行一个 KEY=VALUE，如自定义网关 BASE_URL)</label>
          <textarea data-field="env" rows="2" placeholder="可选，如 ANTHROPIC_BASE_URL=https://...">${escapeHtml(envText)}</textarea>
        </div>
        <div style="display:flex;flex-direction:column;justify-content:center;gap:6px;padding-top:14px;">
          <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;">
            <input type="checkbox" data-field="readOnlyDefault" ${agent.readOnlyDefault !== false ? 'checked' : ''} />
            🔒 默认开启「代码仓只读考证安全锁」（防问答时误改业务源码）
          </label>
        </div>
      </div>
    `;

    wrap.querySelector('[data-action="remove-agent"]')?.addEventListener('click', () => {
      syncDomToConfig();
      currentConfig.agents.splice(idx, 1);
      renderAgents();
    });

    agentsContainer.appendChild(wrap);
  });
}

function renderWorkspaces(): void {
  workspacesContainer.innerHTML = '';
  if (currentConfig.workspaces.length === 0) {
    workspacesContainer.innerHTML =
      '<div style="color:var(--muted);font-size:12.5px;padding:6px 0;">暂未添加本地代码仓库。点击右上角「＋ 添加代码仓库」即可在阅读 HTML 时关联源码考证。</div>';
    return;
  }

  currentConfig.workspaces.forEach((ws, idx) => {
    const row = document.createElement('div');
    row.className = 'ws-item';
    row.innerHTML = `
      <div class="grid-3">
        <div>
          <label>仓库别名 (写入 HTML，可安全公开)</label>
          <input type="text" data-ws-field="alias" value="${escapeHtml(ws.alias)}" placeholder="如 summary-agent-chat" />
        </div>
        <div>
          <label>本机绝对路径 (仅存本机 ~/.pin-agent，不进 HTML)</label>
          <input type="text" data-ws-field="path" value="${escapeHtml(ws.path)}" placeholder="/Users/.../your-repo" />
        </div>
        <div>
          <label>点击源码徽章唤起 IDE</label>
          <div style="display:flex;gap:6px;">
            <select data-ws-field="ideScheme">
              <option value="idea" ${ws.ideScheme === 'idea' ? 'selected' : ''}>IntelliJ IDEA</option>
              <option value="vscode" ${!ws.ideScheme || ws.ideScheme === 'vscode' ? 'selected' : ''}>VS Code</option>
              <option value="cursor" ${ws.ideScheme === 'cursor' ? 'selected' : ''}>Cursor</option>
              <option value="antigravity" ${ws.ideScheme === 'antigravity' ? 'selected' : ''}>Antigravity</option>
            </select>
            <button type="button" class="btn danger" data-action="remove-ws" style="padding:6px 10px;">✕</button>
          </div>
        </div>
      </div>
    `;

    row.querySelector('[data-action="remove-ws"]')?.addEventListener('click', () => {
      syncDomToConfig();
      currentConfig.workspaces.splice(idx, 1);
      renderWorkspaces();
    });

    workspacesContainer.appendChild(row);
  });
}

function syncDomToConfig(): void {
  currentConfig.proxy.mode = proxyModeSelect.value as GlobalProxyMode;
  currentConfig.proxy.httpProxy = httpProxyInput.value.trim();
  currentConfig.proxy.socksProxy = socksProxyInput.value.trim();
  currentConfig.proxy.shellInit = shellInitInput.value.trim();
  currentConfig.proxy.noProxy = noProxyInput.value.trim();

  currentConfig.defaultTheme = defaultThemeSelect.value as NoteTheme;
  currentConfig.defaultTemplateId = defaultTemplateSelect.value || currentConfig.defaultTemplateId;
  currentConfig.createBackupOnWrite = createBackupCheckbox.checked;

  const agentCards = Array.from(agentsContainer.querySelectorAll('.agent-item'));
  if (agentCards.length > 0) {
    currentConfig.agents = agentCards.map((card, idx) => {
      const prev = currentConfig.agents[idx] || { protocol: 'stream-json' as const };
      const getVal = (f: string) =>
        (card.querySelector(`[data-field="${f}"]`) as HTMLInputElement | HTMLSelectElement)?.value?.trim() || '';
      const getChk = (f: string) =>
        Boolean((card.querySelector(`[data-field="${f}"]`) as HTMLInputElement)?.checked);

      const envLines = getVal('env').split(/\r?\n/);
      const env: Record<string, string> = {};
      for (const line of envLines) {
        const eq = line.indexOf('=');
        if (eq > 0) {
          env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
        }
      }

      return {
        ...prev,
        id: getVal('id') || `agent-${idx + 1}`,
        name: getVal('name') || getVal('id') || `Agent ${idx + 1}`,
        command: getVal('command') || getVal('id'),
        enabled: getChk('enabled'),
        protocol: prev.protocol || 'stream-json',
        proxyMode: (getVal('proxyMode') as AgentProxyMode) || 'off',
        customProxyUrl: getVal('customProxyUrl') || undefined,
        model: getVal('model') || undefined,
        readOnlyDefault: getChk('readOnlyDefault'),
        env: Object.keys(env).length > 0 ? env : undefined
      } satisfies AgentProfile;
    });
  }

  const wsRows = Array.from(workspacesContainer.querySelectorAll('.ws-item'));
  if (wsRows.length > 0) {
    currentConfig.workspaces = wsRows
      .map((row) => {
        const alias = (row.querySelector('[data-ws-field="alias"]') as HTMLInputElement)?.value?.trim();
        const p = (row.querySelector('[data-ws-field="path"]') as HTMLInputElement)?.value?.trim();
        const ideScheme = (row.querySelector('[data-ws-field="ideScheme"]') as HTMLSelectElement)?.value as IdeScheme;
        return { alias, path: p, ideScheme } satisfies WorkspaceAlias;
      })
      .filter((w) => Boolean(w.alias && w.path));
  }
}

btnAddAgent.addEventListener('click', () => {
  syncDomToConfig();
  currentConfig.agents.push({
    id: `custom-${currentConfig.agents.length + 1}`,
    name: '自定义 CLI Agent',
    command: 'my-cli',
    enabled: true,
    protocol: 'custom-template',
    proxyMode: 'off',
    readOnlyDefault: true,
    argsTemplate: ['{{prompt}}']
  });
  renderAgents();
});

btnAddWorkspace.addEventListener('click', () => {
  syncDomToConfig();
  currentConfig.workspaces.push({
    alias: `my-repo-${currentConfig.workspaces.length + 1}`,
    path: '',
    ideScheme: 'idea'
  });
  renderWorkspaces();
});

btnReconnect.addEventListener('click', async () => {
  await chrome.storage.local.set({
    bridgeUrl: bridgeUrlInput.value.trim() || 'http://127.0.0.1:17321',
    bridgeToken: bridgeTokenInput.value.trim()
  });
  await loadAll();
});

btnTestProxy.addEventListener('click', async () => {
  proxyTestResult.textContent = '探测中...';
  proxyTestResult.style.color = '#cbd5e1';
  const res = await chrome.runtime.sendMessage({
    type: 'bridge:testProxy',
    payload: {
      httpProxy: httpProxyInput.value.trim(),
      socksProxy: socksProxyInput.value.trim()
    }
  });
  if (res?.ok) {
    proxyTestResult.textContent = res.alive ? `🟢 ${res.detail}` : `🟠 ${res.detail}`;
    proxyTestResult.style.color = res.alive ? '#6ee7b7' : '#fcd34d';
  } else {
    proxyTestResult.textContent = `🔴 探测失败: ${res?.error || 'Bridge 未连接'}`;
    proxyTestResult.style.color = '#fca5a5';
  }
});

btnSaveAll.addEventListener('click', async () => {
  syncDomToConfig();
  await chrome.storage.local.set({
    bridgeUrl: bridgeUrlInput.value.trim() || 'http://127.0.0.1:17321',
    bridgeToken: bridgeTokenInput.value.trim()
  });

  btnSaveAll.disabled = true;
  saveMsg.textContent = '正在保存同步至本地 Bridge...';
  const res = await chrome.runtime.sendMessage({
    type: 'bridge:saveConfig',
    config: currentConfig
  });
  btnSaveAll.disabled = false;

  if (res?.ok) {
    currentConfig = res.config;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [
        a.id,
        { installed: Boolean(a.installed), resolvedPath: a.resolvedPath }
      ])
    );
    renderForm();
    saveMsg.textContent = '✅ 已保存并同步至 ~/.pin-agent/config.json！';
    saveMsg.style.color = '#6ee7b7';
  } else {
    saveMsg.textContent = `❌ 保存失败: ${res?.error || '请确认本地 Bridge 已启动'}`;
    saveMsg.style.color = '#fca5a5';
  }
});

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

loadAll();
