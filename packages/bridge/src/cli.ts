#!/usr/bin/env node
import {
  detectInstalledAgents,
  getConfigPath,
  getTokenPath,
  loadConfig,
  loadOrCreateToken
} from './config-store.js';
import { parseHostPortFromProxyUrl, probeTcpPort } from './proxy.js';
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

  if (sub === 'doctor') {
    const cfg = await loadConfig();
    const agents = await detectInstalledAgents(cfg.agents);
    console.log('=== PinAgent Local Bridge Doctor ===');
    console.log(`Config File : ${getConfigPath()}`);
    console.log(`Token File  : ${getTokenPath()}`);
    console.log(`Listen Addr : http://${cfg.host}:${cfg.port}`);
    console.log(`Proxy Mode  : ${cfg.proxy.mode} (${cfg.proxy.httpProxy || cfg.proxy.shellInit || 'none'})`);

    const target = parseHostPortFromProxyUrl(cfg.proxy.httpProxy || cfg.proxy.socksProxy || '');
    if (target) {
      const probe = await probeTcpPort(target.host, target.port, cfg.proxy.probeTimeoutMs);
      console.log(
        `Proxy Probe : ${probe.alive ? `ONLINE (${target.host}:${target.port}, ${probe.latencyMs}ms)` : `OFFLINE (${target.host}:${target.port})`}`
      );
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

  if (sub === 'start') {
    const portFlagIdx = args.indexOf('--port');
    const portOverride =
      portFlagIdx >= 0 && args[portFlagIdx + 1] ? Number(args[portFlagIdx + 1]) : undefined;

    const handle = await startBridgeServer({ port: portOverride });
    const cfg = await loadConfig();
    const agents = await detectInstalledAgents(cfg.agents);
    const installedNames = agents.filter((a) => a.installed).map((a) => a.id);

    console.log('┌──────────────────────────────────────────────────────────┐');
    console.log('│  📌 PinAgent Local Bridge is running!                    │');
    console.log('└──────────────────────────────────────────────────────────┘');
    console.log(`  Endpoint      : http://${handle.host}:${handle.port}`);
    console.log(`  Config        : ${getConfigPath()}`);
    console.log(`  CLI Detected  : ${installedNames.length ? installedNames.join(', ') : 'none (configure in Extension Settings)'}`);
    console.log(`  Security      : Loopback-only (127.0.0.1) + Extension Origin Guard`);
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
  pin-agent start [--port 17321]   Start local bridge daemon
  pin-agent doctor                 Check CLI agents & proxy status
  pin-agent token                  Print local pairing token
  pin-agent config-path            Print path to ~/.pin-agent/config.json`);
}

main().catch((err) => {
  console.error('[pin-agent] Fatal error:', err);
  process.exit(1);
});
