const statusBadge = document.getElementById('statusBadge') as HTMLSpanElement;
const statusTip = document.getElementById('statusTip') as HTMLDivElement;
const btnOpenDrawer = document.getElementById('btnOpenDrawer') as HTMLButtonElement;
const btnOpenOptions = document.getElementById('btnOpenOptions') as HTMLButtonElement;

async function initPopup(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge:getConfig' });
    if (res?.ok) {
      const installed = (res.detectedAgents || [])
        .filter((a: any) => a.installed)
        .map((a: any) => a.id);
      statusBadge.className = 'badge ok';
      statusBadge.textContent = 'Bridge 在线';
      statusTip.innerHTML =
        `已就绪 CLI：<code>${installed.join(', ') || '无'}</code><br>` +
        `在任意本地 <code>.html</code> 页面划词选中文字，即可唤起本地 CLI 考证源码并固化便签。`;
    } else {
      throw new Error(res?.error || '连接失败');
    }
  } catch {
    statusBadge.className = 'badge err';
    statusBadge.textContent = 'Bridge 未启动';
    statusTip.innerHTML =
      `请在终端启动本地守护桥：<br><code>npx @pin-agent/bridge start</code><br>` +
      `<span style="font-size:11px;color:#94a3b8">提示：若打开本地 file:// 页面，请在 chrome://extensions 勾选「允许访问文件网址」。</span>`;
  }
}

btnOpenDrawer.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'pin-agent:toggle-drawer' });
      window.close();
    } catch {
      statusTip.innerHTML =
        `当前标签页尚未注入脚本。<br>1. 请确认打开的是本地 <code>.html</code> 文件；<br>2. 在 <code>chrome://extensions</code> 中开启 PinAgent 的<b>「允许访问文件网址」</b>后刷新页面。`;
    }
  }
});

btnOpenOptions.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

initPopup();
