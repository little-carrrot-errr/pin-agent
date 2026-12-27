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

const bridgeDot = document.getElementById('bridgeDot') as HTMLSpanElement;
const bridgeLabel = document.getElementById('bridgeLabel') as HTMLSpanElement;
const configPathHint = document.getElementById('configPathHint') as HTMLDivElement;
const bridgeUrlInput = document.getElementById('bridgeUrl') as HTMLInputElement;
const bridgeTokenInput = document.getElementById('bridgeToken') as HTMLInputElement;
const btnAutoDiscover = document.getElementById('btnAutoDiscover') as HTMLButtonElement;
const btnReconnect = document.getElementById('btnReconnect') as HTMLButtonElement;
const btnToggleTheme = document.getElementById('btnToggleTheme') as HTMLButtonElement;

const proxyModeSelect = document.getElementById('proxyMode') as HTMLSelectElement;
const httpProxyInput = document.getElementById('httpProxy') as HTMLInputElement;
const socksProxyInput = document.getElementById('socksProxy') as HTMLInputElement;
const shellInitInput = document.getElementById('shellInit') as HTMLInputElement;
const noProxyInput = document.getElementById('noProxy') as HTMLInputElement;
const btnTestProxy = document.getElementById('btnTestProxy') as HTMLButtonElement;
const proxyTestResult = document.getElementById('proxyTestResult') as HTMLDivElement;

const agentsContainer = document.getElementById('agentsContainer') as HTMLDivElement;
const btnAddAgent = document.getElementById('btnAddAgent') as HTMLButtonElement;

const workspacesContainer = document.getElementById('workspacesContainer') as HTMLDivElement;
const btnPickFinderWorkspace = document.getElementById('btnPickFinderWorkspace') as HTMLButtonElement;
const btnAddWorkspace = document.getElementById('btnAddWorkspace') as HTMLButtonElement;

const defaultThemeSelect = document.getElementById('defaultTheme') as HTMLSelectElement;
const defaultTemplateSelect = document.getElementById('defaultTemplateId') as HTMLSelectElement;
const createBackupCheckbox = document.getElementById('createBackupOnWrite') as HTMLInputElement;

const saveMsg = document.getElementById('saveMsg') as HTMLSpanElement;
const btnSaveAll = document.getElementById('btnSaveAll') as HTMLButtonElement;

async function loadAll(): Promise<void> {
  const stored = await chrome.storage.local.get(['bridgeUrl', 'bridgeToken', 'uiTheme']);
  document.documentElement.dataset.theme = stored.uiTheme === 'dark' ? 'dark' : 'light';
  bridgeUrlInput.value = String(stored.bridgeUrl || 'http://127.0.0.1:17321');
  bridgeTokenInput.value = String(stored.bridgeToken || '');

  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge:getConfig' });
    if (!res?.ok || !res.config) throw new Error(res?.error || 'Offline');

    currentConfig = res.config as PinAgentConfig;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [
        a.id,
        { installed: Boolean(a.installed), resolvedPath: a.resolvedPath }
      ])
    );
    bridgeDot.className = 'dot ok';
    bridgeLabel.textContent = '守护桥在线';
    configPathHint.textContent = res.configPath || '~/.pin-agent/config.json';
  } catch (err: any) {
    bridgeDot.className = 'dot err';
    bridgeLabel.textContent = '守护桥未启动';
    configPathHint.textContent = err?.message || '请运行 pnpm start:bridge';
  }

  renderForm();
}

btnToggleTheme.addEventListener('click', async () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  await chrome.storage.local.set({ uiTheme: next });
});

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
    opt.textContent = tpl.name;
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
    const card = document.createElement('div');
    card.className = 'sub-card agent-item';

    const envText = Object.entries(agent.env || {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    card.innerHTML = `
      <div class="sub-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <input type="checkbox" class="switch-input" data-field="enabled" ${agent.enabled ? 'checked' : ''} title="启用该 CLI" />
          <strong style="font-size:14px;">${escapeHtml(agent.name)}</strong>
          <span class="badge ${det?.installed ? 'ok' : ''}">
            ${det?.installed ? `已检测到 · ${escapeHtml(det.resolvedPath || agent.command)}` : '未在 PATH 检测到'}
          </span>
        </div>
        <button type="button" class="btn ghost-danger" data-action="remove-agent">移除</button>
      </div>

      <div class="grid-2">
        <div class="field">
          <label>可执行命令 (或绝对路径)</label>
          <input type="text" data-field="command" value="${escapeHtml(agent.command)}" placeholder="agy / claude / opencode" />
        </div>
        <div class="field">
          <label>按需代理策略</label>
          <select data-field="proxyMode">
            <option value="auto" ${agent.proxyMode === 'auto' ? 'selected' : ''}>智能按需 (Auto · 端口在线才挂载)</option>
            <option value="on" ${agent.proxyMode === 'on' ? 'selected' : ''}>强制开启全局代理 (On)</option>
            <option value="off" ${agent.proxyMode === 'off' ? 'selected' : ''}>纯净直连 (Off · 清空代理变量)</option>
            <option value="custom" ${agent.proxyMode === 'custom' ? 'selected' : ''}>使用独立代理 URL (Custom)</option>
          </select>
        </div>
      </div>

      <details class="adv-box">
        <summary>高级选项 (模型、只读安全锁、独立代理与环境变量)</summary>
        <div style="margin-top:10px;display:flex;flex-direction:column;gap:10px;">
          <div class="grid-2">
            <div class="field">
              <label>显示名称 / ID</label>
              <div style="display:grid;grid-template-columns:1.5fr 1fr;gap:6px;">
                <input type="text" data-field="name" value="${escapeHtml(agent.name)}" />
                <input type="text" data-field="id" value="${escapeHtml(agent.id)}" />
              </div>
            </div>
            <div class="field">
              <label>独立代理 URL / 默认模型 / 默认思考强度 (可选)</label>
              <div style="display:grid;grid-template-columns:1.3fr 1fr 0.8fr;gap:6px;">
                <input type="text" data-field="customProxyUrl" value="${escapeHtml(agent.customProxyUrl || '')}" placeholder="http://127.0.0.1:7890" />
                <input type="text" data-field="model" value="${escapeHtml(agent.model || '')}" placeholder="默认模型" />
                <select data-field="effort">
                  <option value="" ${!agent.effort ? 'selected' : ''}>默认强度</option>
                  <option value="low" ${agent.effort === 'low' ? 'selected' : ''}>Low</option>
                  <option value="medium" ${agent.effort === 'medium' ? 'selected' : ''}>Medium</option>
                  <option value="high" ${agent.effort === 'high' ? 'selected' : ''}>High</option>
                  <option value="xhigh" ${agent.effort === 'xhigh' ? 'selected' : ''}>XHigh</option>
                  <option value="max" ${agent.effort === 'max' ? 'selected' : ''}>Max</option>
                </select>
              </div>
            </div>
          </div>
          <div class="field">
            <label>独立环境变量 (每行一个 KEY=VALUE，例如 ANTHROPIC_BASE_URL)</label>
            <textarea data-field="env" rows="2" placeholder="KEY=VALUE">${escapeHtml(envText)}</textarea>
          </div>
          <label class="switch-row">
            <input type="checkbox" class="switch-input" data-field="readOnlyDefault" ${agent.readOnlyDefault !== false ? 'checked' : ''} />
            <span>默认开启代码仓只读考证安全锁（防止问答时误改业务源码）</span>
          </label>
        </div>
      </details>
    `;

    card.querySelector('[data-action="remove-agent"]')?.addEventListener('click', () => {
      syncDomToConfig();
      currentConfig.agents.splice(idx, 1);
      renderAgents();
    });

    agentsContainer.appendChild(card);
  });
}

function renderWorkspaces(): void {
  workspacesContainer.innerHTML = '';
  if (currentConfig.workspaces.length === 0) {
    workspacesContainer.innerHTML =
      '<div style="color:var(--ink-muted);font-size:12.5px;">暂未添加本地源码仓库。点击右上角「+ 添加仓库」，即可在阅读 HTML 时让 CLI 直接检索真实源码。</div>';
    return;
  }

  currentConfig.workspaces.forEach((ws, idx) => {
    const row = document.createElement('div');
    row.className = 'sub-card ws-item';
    row.innerHTML = `
      <div class="grid-3">
        <div class="field">
          <label>仓库别名 (写入 HTML)</label>
          <input type="text" data-ws-field="alias" value="${escapeHtml(ws.alias)}" placeholder="summary-agent-chat" />
        </div>
        <div class="field">
          <label>本机绝对路径 (仅存本机，不进 HTML)</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input type="text" data-ws-field="path" value="${escapeHtml(ws.path)}" placeholder="/Users/.../your-repo" />
            <button type="button" class="btn" data-action="browse-ws" title="唤起 Finder 选择目录">📂 选择</button>
          </div>
        </div>
        <div class="field">
          <label>点击徽章唤起 IDE</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <select data-ws-field="ideScheme">
              <option value="idea" ${ws.ideScheme === 'idea' ? 'selected' : ''}>IntelliJ IDEA</option>
              <option value="vscode" ${!ws.ideScheme || ws.ideScheme === 'vscode' ? 'selected' : ''}>VS Code</option>
              <option value="cursor" ${ws.ideScheme === 'cursor' ? 'selected' : ''}>Cursor</option>
              <option value="antigravity" ${ws.ideScheme === 'antigravity' ? 'selected' : ''}>Antigravity</option>
            </select>
            <button type="button" class="btn ghost-danger" data-action="remove-ws">✕</button>
          </div>
        </div>
      </div>
    `;

    row.querySelector('[data-action="browse-ws"]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      const pathInput = row.querySelector('[data-ws-field="path"]') as HTMLInputElement;
      const aliasInput = row.querySelector('[data-ws-field="alias"]') as HTMLInputElement;
      btn.disabled = true;
      btn.textContent = '选择中...';
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'bridge:pickDirectory',
          payload: {
            defaultPath: pathInput.value.trim() || undefined,
            registerWorkspace: false
          }
        });
        if (res?.ok && !res.cancelled && res.path) {
          pathInput.value = res.path;
          const curAlias = aliasInput.value.trim();
          if (!curAlias || /^repo-\d+$/.test(curAlias)) {
            const base = String(res.path).split(/[\\/]/).filter(Boolean).pop() || 'workspace';
            aliasInput.value = base;
          }
        }
      } finally {
        btn.disabled = false;
        btn.textContent = '📂 选择';
      }
    });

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

      const env: Record<string, string> = {};
      for (const line of getVal('env').split(/\r?\n/)) {
        const eq = line.indexOf('=');
        if (eq > 0) env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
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
        effort: getVal('effort') || undefined,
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
    name: 'Custom CLI',
    command: 'my-cli',
    enabled: true,
    protocol: 'custom-template',
    proxyMode: 'off',
    readOnlyDefault: true,
    argsTemplate: ['{{prompt}}']
  });
  renderAgents();
});

btnPickFinderWorkspace?.addEventListener('click', async () => {
  syncDomToConfig();
  btnPickFinderWorkspace.disabled = true;
  const prevText = btnPickFinderWorkspace.textContent || '📂 唤起 Finder 选择目录';
  btnPickFinderWorkspace.textContent = '请在 Finder 中选择...';
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:pickDirectory',
      payload: {
        defaultPath: currentConfig.workspaces[0]?.path || undefined,
        registerWorkspace: true
      }
    });
    if (res?.ok && !res.cancelled && res.config) {
      currentConfig = res.config;
      renderWorkspaces();
      saveMsg.textContent = `已添加并保存工作目录：${res.workspace?.alias || res.path}`;
      saveMsg.style.color = 'var(--emerald)';
    } else if (res && !res.ok) {
      saveMsg.textContent = `唤起目录选择失败: ${res.error || '请确认本地 Bridge 已更新重启'}`;
      saveMsg.style.color = 'var(--rose)';
    }
  } finally {
    btnPickFinderWorkspace.disabled = false;
    btnPickFinderWorkspace.textContent = prevText;
  }
});

btnAddWorkspace.addEventListener('click', () => {
  syncDomToConfig();
  currentConfig.workspaces.push({
    alias: `repo-${currentConfig.workspaces.length + 1}`,
    path: '',
    ideScheme: 'idea'
  });
  renderWorkspaces();
});

btnAutoDiscover?.addEventListener('click', async () => {
  btnAutoDiscover.disabled = true;
  btnAutoDiscover.textContent = '正在扫描 CLI 与代理...';
  const res = await chrome.runtime.sendMessage({
    type: 'bridge:discover',
    payload: { apply: true }
  });
  btnAutoDiscover.disabled = false;
  btnAutoDiscover.textContent = '自动探测本机环境';

  if (res?.ok && res.config) {
    currentConfig = res.config;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [
        a.id,
        { installed: Boolean(a.installed), resolvedPath: a.resolvedPath }
      ])
    );
    renderForm();
    saveMsg.textContent = '已自动识别本机 CLI、proxy_on 策略与代码仓库';
    saveMsg.style.color = 'var(--emerald)';
  } else {
    saveMsg.textContent = `自动探测失败: ${res?.error || '请确认 Bridge 已启动'}`;
    saveMsg.style.color = 'var(--rose)';
  }
});

btnReconnect.addEventListener('click', async () => {
  await chrome.storage.local.set({
    bridgeUrl: bridgeUrlInput.value.trim() || 'http://127.0.0.1:17321',
    bridgeToken: bridgeTokenInput.value.trim()
  });
  await loadAll();
});

btnTestProxy.addEventListener('click', async () => {
  proxyTestResult.style.display = 'block';
  proxyTestResult.textContent = '正在探测代理连通性...';
  proxyTestResult.style.color = 'var(--ink-2)';
  const res = await chrome.runtime.sendMessage({
    type: 'bridge:testProxy',
    payload: {
      mode: proxyModeSelect.value,
      shellInit: shellInitInput.value.trim(),
      httpProxy: httpProxyInput.value.trim(),
      socksProxy: socksProxyInput.value.trim()
    }
  });
  if (res?.ok) {
    proxyTestResult.textContent = res.detail;
    proxyTestResult.style.color = res.alive ? 'var(--emerald)' : 'var(--amber)';
  } else {
    proxyTestResult.textContent = `探测失败: ${res?.error || '守护桥未连接'}`;
    proxyTestResult.style.color = 'var(--rose)';
  }
});

btnSaveAll.addEventListener('click', async () => {
  syncDomToConfig();
  await chrome.storage.local.set({
    bridgeUrl: bridgeUrlInput.value.trim() || 'http://127.0.0.1:17321',
    bridgeToken: bridgeTokenInput.value.trim()
  });

  btnSaveAll.disabled = true;
  saveMsg.textContent = '正在同步保存...';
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
    saveMsg.textContent = '已保存并同步至本地 Bridge';
    saveMsg.style.color = 'var(--emerald)';
  } else {
    saveMsg.textContent = `保存失败: ${res?.error || '请确认本地 Bridge 已启动'}`;
    saveMsg.style.color = 'var(--rose)';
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
