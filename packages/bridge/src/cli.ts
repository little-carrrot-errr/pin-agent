#!/usr/bin/env node
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  detectInstalledAgents,
  getConfigDir,
  getConfigPath,
  getTokenPath,
  loadConfig,
  loadOrCreateToken,
  saveConfig
} from './config-store.js';

const execFileAsync = promisify(execFile);
const LAUNCHD_LABEL = 'com.pinagent.bridge';
import { applyDiscoveryToConfig, discoverLocalEnvironment } from './discover.js';
import { runAgentChatStream } from './cli-runner.js';
import { saveStickyNoteToHtmlFile } from './html-patcher.js';
import { inspectShellProxyHook, maskProxyCredentials, parseHostPortFromProxyUrl, probeTcpPort } from './proxy.js';
import { startBridgeServer } from './server.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const sub = args[0] || 'start';

  if (sub === 'token') {
    const token = await loadOrCreateToken();
    console.log(token);
    return;
  }

  if (sub === 'config-path') {
    await loadConfig();
    console.log(getConfigPath());
    return;
  }

  if (sub === 'discover') {
    const report = await discoverLocalEnvironment();
    if (args.includes('--json')) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log('=== PinAgent Environment Auto-Discovery ===');
    console.log(`Platform            : ${report.platform}`);
    console.log(`Shell proxy_on      : ${report.proxy.hasShellProxyOn ? `FOUND in ${report.proxy.shellName} (${report.proxy.shellProxyTargetMasked || 'active'}, reachable=${report.proxy.shellProxyReachable ?? 'unknown'})` : 'not found'}`);
    console.log(
      `Local Proxy Ports   : ${report.proxy.activeLocalPorts.length ? report.proxy.activeLocalPorts.map((p) => `127.0.0.1:${p.port} (${p.latencyMs}ms)`).join(', ') : 'none listening'}`
    );
    console.log(
      `Recommended Proxy   : mode=${report.proxy.recommendedMode} (${report.proxy.recommendedMode === 'shell' ? report.proxy.recommendedShellInit : report.proxy.recommendedHttpProxy})`
    );
    console.log('\nCLI Agents & Recommended Per-CLI Proxy Strategy:');
    for (const a of report.agents) {
      console.log(
        `  ${a.installed ? '✅' : '⚪'} ${a.id.padEnd(10)} proxy=${a.recommendedProxyMode.padEnd(6)} | ${a.configSummary}`
      );
      if (a.installed) {
        console.log(`     ↳ ${a.reason}`);
      }
    }
    if (report.repoCandidates.length > 0) {
      console.log('\nDiscovered Local Git Repositories:');
      for (const r of report.repoCandidates.slice(0, 10)) {
        console.log(`  📁 ${r.alias.padEnd(24)} -> ${r.path}`);
      }
    }
    return;
  }

  if (sub === 'onboard') {
    const report = await discoverLocalEnvironment();
    const current = await loadConfig();
    const updated = applyDiscoveryToConfig(current, report);
    await saveConfig(updated);
    if (args.includes('--json')) {
      console.log(JSON.stringify({ ok: true, configPath: getConfigPath(), report, config: updated }, null, 2));
      return;
    }
    console.log(`✅ Auto-configured PinAgent at ${getConfigPath()}`);
    console.log(`   Default Agent : ${updated.defaultAgentId}`);
    console.log(
      `   Global Proxy  : mode=${updated.proxy.mode} (${updated.proxy.mode === 'shell' ? updated.proxy.shellInit : maskProxyCredentials(updated.proxy.httpProxy)})`
    );
    for (const a of updated.agents) {
      const det = report.agents.find((d) => d.id === a.id);
      if (det?.installed) {
        console.log(`   Agent [${a.id}] : proxyMode=${a.proxyMode} (${det.resolvedPath})`);
      }
    }
    console.log(`   Workspaces    : ${updated.workspaces.map((w) => w.alias).join(', ') || 'none'}`);
    return;
  }

  if (sub === 'verify') {
    const agentFlagIdx = args.indexOf('--agent');
    const cfg = await loadConfig();
    const agents = await detectInstalledAgents(cfg.agents);
    const targetAgentId =
      (agentFlagIdx >= 0 && args[agentFlagIdx + 1]) ||
      cfg.defaultAgentId ||
      agents.find((a) => a.installed)?.id ||
      'agy';

    console.log(`=== PinAgent End-to-End Self-Verification (agent=${targetAgentId}) ===`);

    // 1. Verify HTML surgical patcher on temporary HTML file
    const tmpHtml = path.join(os.tmpdir(), `pin-agent-verify-${Date.now()}.html`);
    await fs.writeFile(
      tmpHtml,
      '<!DOCTYPE html><html><head><title>Verify</title></head><body><p>测试段落：<code>SmartLifecycle</code> 优雅停机排空机制。</p></body></html>',
      'utf8'
    );
    await saveStickyNoteToHtmlFile({
      filePath: tmpHtml,
      createBackup: false,
      note: {
        id: 'note-verify-1',
        badgeTitle: '验证便签',
        cardTitle: '验证标题',
        bodyHtml: '<p>验证通过</p>',
        anchor: { exact: 'SmartLifecycle 优雅停机排空机制', prefix: '测试段落：', suffix: '。' },
        agentId: targetAgentId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    });
    const patchedContent = await fs.readFile(tmpHtml, 'utf8');
    await fs.rm(tmpHtml, { force: true });
    if (!patchedContent.includes('id="note-verify-1"') || !patchedContent.includes('id="pin-agent-runtime-script"')) {
      throw new Error('HTML surgical patch verification failed');
    }
    console.log('  ✅ [1/3] Surgical HTML patcher & 4KB self-contained runtime injection: OK');

    // 2. Verify Bridge HTTP server + Extension Auth
    const handle = await startBridgeServer({ port: 0 });
    try {
      const resp = await fetch(`http://${handle.host}:${handle.port}/api/config`, {
        headers: {
          'X-Pin-Agent-Client': 'extension',
          'X-Pin-Agent-Extension-Id': 'abcdefghijklmnopabcdefghijklmnop'
        }
      });
      if (!resp.ok) throw new Error(`Bridge HTTP auth failed: ${resp.status}`);
      console.log('  ✅ [2/3] Bridge HTTP loopback server & MV3 Extension auth: OK');
    } finally {
      await handle.close();
    }

    // 3. Verify live CLI Agent streaming turn (unless --skip-llm) with 45s timeout guard
    if (!args.includes('--skip-llm')) {
      let metaDetail = '';
      let sessionId = '';
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 45_000);
      let res: { fullText: string; sessionId?: string };
      try {
        res = await runAgentChatStream(
          cfg,
          {
            agentId: targetAgentId,
            prompt: 'Reply with ONLY the single word: PONG',
            readOnly: true
          },
          (ev) => {
            if (ev.type === 'meta') metaDetail = ev.proxyDetail;
            if (ev.type === 'session') sessionId = ev.sessionId;
          },
          ac.signal
        );
      } finally {
        clearTimeout(timer);
      }
      const trimmed = res.fullText.trim();
      if (ac.signal.aborted) {
        throw new Error(`CLI Agent [${targetAgentId}] timed out after 45s (check proxyMode in ~/.pin-agent/config.json)`);
      }
      if (!trimmed || /^API Error:/i.test(trimmed)) {
        throw new Error(`CLI Agent [${targetAgentId}] failed: ${trimmed || 'empty output'}`);
      }
      console.log(
        `  ✅ [3/3] Live CLI [${targetAgentId}] stream-json turn (${metaDetail}, session=${sessionId.slice(0, 8)}): "${trimmed.slice(0, 40)}"`
      );
    }
    console.log('\n🎉 All E2E verification checks passed!');
    return;
  }

  if (sub === 'doctor') {
    const cfg = await loadConfig();
    const agents = await detectInstalledAgents(cfg.agents);
    console.log('=== PinAgent Local Bridge Doctor ===');
    console.log(`Config File : ${getConfigPath()}`);
    console.log(`Token File  : ${getTokenPath()}`);
    console.log(`Listen Addr : http://${cfg.host}:${cfg.port}`);
    console.log(
      `Proxy Mode  : ${cfg.proxy.mode} (${cfg.proxy.mode === 'shell' ? cfg.proxy.shellInit : maskProxyCredentials(cfg.proxy.httpProxy || cfg.proxy.socksProxy || 'none')})`
    );

    if (cfg.proxy.mode === 'shell' && cfg.proxy.shellInit) {
      const hookInfo = await inspectShellProxyHook(cfg.proxy.shellInit);
      console.log(
        `Shell Hook  : ${hookInfo.exists ? `FOUND (${hookInfo.exportedUrl ? maskProxyCredentials(hookInfo.exportedUrl) : 'active'})` : `NOT FOUND (${cfg.proxy.shellInit})`}`
      );
    } else {
      const target = parseHostPortFromProxyUrl(cfg.proxy.httpProxy || cfg.proxy.socksProxy || '');
      if (target) {
        const probe = await probeTcpPort(target.host, target.port, cfg.proxy.probeTimeoutMs);
        console.log(
          `Proxy Probe : ${probe.alive ? `ONLINE (${target.host}:${target.port}, ${probe.latencyMs}ms)` : `OFFLINE (${target.host}:${target.port})`}`
        );
      }
    }

    console.log('\nDetected CLI Agents:');
    for (const a of agents) {
      const profile = cfg.agents.find((p) => p.id === a.id);
      console.log(
        `  ${a.installed ? '✅' : '⚪'} ${a.id.padEnd(10)} cmd=${a.command.padEnd(10)} proxy=${(profile?.proxyMode || 'off').padEnd(6)} ${a.resolvedPath || '(not in PATH)'}`
      );
    }
    return;
  }

  if (sub === 'service') {
    const action = args[1] || 'status';
    if (process.platform !== 'darwin') {
      console.log('Service installer currently supports macOS launchd (on Linux/Windows use systemd or `pin-agent start`).');
      return;
    }

    const plistDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
    const plistPath = path.join(plistDir, `${LAUNCHD_LABEL}.plist`);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const cliEntry = fileURLToPath(import.meta.url);
    const cfg = await loadConfig();
    const logDir = getConfigDir();
    await fs.mkdir(logDir, { recursive: true, mode: 0o700 });

    if (action === 'uninstall') {
      await execFileAsync('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`]).catch(() => {});
      await fs.rm(plistPath, { force: true });
      console.log(`✅ Uninstalled LaunchAgent: ${plistPath}`);
      return;
    }

    if (action === 'status') {
      try {
        const resp = await fetch(`http://${cfg.host}:${cfg.port}/api/health`);
        const data = (await resp.json()) as any;
        console.log(`✅ PinAgent Bridge is ONLINE at http://${cfg.host}:${cfg.port} (version=${data.version}, inFlightStreams=${data.inFlightStreams ?? 0})`);
      } catch {
        console.log(`⚪ PinAgent Bridge is OFFLINE at http://${cfg.host}:${cfg.port}`);
      }
      return;
    }

    if (action === 'install' || action === 'restart') {
      // Zero-drop guard: wait up to 25s if a chat stream turn is currently in flight!
      for (let i = 0; i < 25; i++) {
        try {
          const resp = await fetch(`http://${cfg.host}:${cfg.port}/api/health`);
          const data = (await resp.json()) as any;
          if (!data?.inFlightStreams || data.inFlightStreams <= 0) break;
          if (i === 0) {
            console.log(`⏳ Waiting for ${data.inFlightStreams} in-flight chat stream(s) to finish before restarting...`);
          }
          await new Promise((r) => setTimeout(r, 1000));
        } catch {
          break;
        }
      }

      await fs.mkdir(plistDir, { recursive: true });
      const envPath =
        process.env.PATH ||
        `${os.homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
      const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${cliEntry}</string>
    <string>start</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${os.homedir()}</string>
    <key>PATH</key>
    <string>${envPath}</string>
    <key>SHELL</key>
    <string>${process.env.SHELL || '/bin/zsh'}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(logDir, 'bridge.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(logDir, 'bridge.err.log')}</string>
</dict>
</plist>
`;
      await fs.writeFile(plistPath, plistXml, 'utf8');
      await execFileAsync('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`]).catch(() => {});
      let bootstrapped = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 400));
        try {
          await execFileAsync('launchctl', ['bootstrap', `gui/${uid}`, plistPath]);
          bootstrapped = true;
          break;
        } catch {
          // launchd may still be tearing down previous job or already loaded
        }
      }
      if (!bootstrapped) {
        await execFileAsync('launchctl', ['kickstart', '-k', `gui/${uid}/${LAUNCHD_LABEL}`]);
      } else {
        await execFileAsync('launchctl', ['kickstart', '-k', `gui/${uid}/${LAUNCHD_LABEL}`]).catch(() => {});
      }
      console.log(`✅ Installed & started persistent macOS LaunchAgent (${LAUNCHD_LABEL})`);
      console.log(`   Plist : ${plistPath}`);
      console.log(`   Logs  : ${path.join(logDir, 'bridge.log')}`);
      return;
    }
  }

  if (sub === 'start') {
    const portFlagIdx = args.indexOf('--port');
    const portOverride =
      portFlagIdx >= 0 && args[portFlagIdx + 1] ? Number(args[portFlagIdx + 1]) : undefined;

    const handle = await startBridgeServer({ port: portOverride });
    const cfg = await loadConfig();
    const agents = await detectInstalledAgents(cfg.agents);
    const installedNames = agents.filter((a) => a.installed).map((a) => `${a.id}(proxy:${cfg.agents.find((p) => p.id === a.id)?.proxyMode || 'off'})`);

    console.log('┌──────────────────────────────────────────────────────────┐');
    console.log('│  📌 PinAgent Local Bridge is running!                    │');
    console.log('└──────────────────────────────────────────────────────────┘');
    console.log(`  Endpoint      : http://${handle.host}:${handle.port}`);
    console.log(`  Config        : ${getConfigPath()}`);
    console.log(`  Global Proxy  : ${cfg.proxy.mode === 'shell' ? `shell (${cfg.proxy.shellInit})` : maskProxyCredentials(cfg.proxy.httpProxy || 'none')}`);
    console.log(`  CLI Detected  : ${installedNames.length ? installedNames.join(', ') : 'none'}`);
    console.log('\nPress Ctrl+C to stop.\n');

    const shutdown = async () => {
      console.log('\nShutting down PinAgent Bridge...');
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  console.log(`Usage:
  pin-agent start [--port 17321]   Start local bridge daemon in foreground
  pin-agent service install        Install & start persistent auto-healing macOS LaunchAgent daemon
  pin-agent service restart        Zero-drop restart of LaunchAgent daemon (waits for active turns)
  pin-agent service status         Check live daemon status & in-flight stream count
  pin-agent service uninstall      Stop & remove macOS LaunchAgent daemon
  pin-agent discover [--json]      Auto-discover installed CLIs, shell proxy_on, proxy ports & git repos
  pin-agent onboard [--json]       Auto-generate optimal ~/.pin-agent/config.json from discovery
  pin-agent verify [--agent agy]   Run full end-to-end regression test (HTML patcher + Bridge + live CLI turn)
  pin-agent doctor                 Check current config, CLI agents & proxy status
  pin-agent token                  Print local pairing token
  pin-agent config-path            Print path to ~/.pin-agent/config.json`);
}

main().catch((err) => {
  console.error('[pin-agent] Fatal error:', err);
  process.exit(1);
});
