import * as vscode from 'vscode';
import { registerAllCommands } from './commands/registerCommands';
import { XHERMES_SCHEME, XHermesFileSystemProvider } from './fs/xhermesFileSystem';
import { LogEntry, XhmpClient } from './protocol/xhmpClient';
import { DeviceSessionStore } from './state/deviceSessionStore';
import { PanelRegistry } from './views/webviews/webviewUtils';
import {
  BundlesTreeProvider,
  ConfigsTreeProvider,
  DevicesTreeProvider,
  LibrariesTreeProvider,
  ScriptsTreeProvider,
} from './views/xhermesTreeProvider';

export function activate(context: vscode.ExtensionContext): void {
  const version = String(context.extension.packageJSON?.version ?? '1.7.0');
  const client = new XhmpClient({ autoReconnect: true, clientVersion: version });
  const logChannel = vscode.window.createOutputChannel('XHermes');
  const deviceLogChannel = vscode.window.createOutputChannel('XHermes Device Logs');
  const panels = new PanelRegistry();

  const devicesProvider = new DevicesTreeProvider();
  const scriptsProvider = new ScriptsTreeProvider();
  const bundlesProvider = new BundlesTreeProvider();
  const libsProvider = new LibrariesTreeProvider();
  const configsProvider = new ConfigsTreeProvider();

  let logStreaming = false;

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'xhermes.connect';

  const fsProvider = new XHermesFileSystemProvider(client, (_deviceId, script) => {
    logChannel.appendLine(`[Sync] Saved script '${script.name}'`);
  });

  const store = new DeviceSessionStore(client, (snap) => {
    devicesProvider.update(client.getDevices(), snap.deviceId);
    scriptsProvider.update(snap.deviceId, snap.scripts);
    bundlesProvider.update(snap.deviceId, snap.bundles);
    libsProvider.update(snap.deviceId, snap.libs);
    configsProvider.update(snap.deviceId, snap.configs, snap.hookedPackages);
    for (const sc of snap.scripts) {
      if (snap.deviceId) fsProvider.cacheScript(snap.deviceId, sc);
    }
    updateStatusBar();
  });

  const updateStatusBar = () => {
    const state = client.getState();
    const snap = store.getSnapshot();
    if (state === 'connected') {
      const daemonBadge = snap.status?.daemonStandby ? ' • AIDL' : '';
      const activeBadge = snap.status ? (snap.status.moduleActive ? ' • Active' : ' • Inactive') : '';
      const streamBadge = logStreaming ? ' • Logs' : '';
      statusBar.text = `$(plug) XHermes: ${snap.deviceId ?? 'No Device'}${activeBadge}${daemonBadge}${streamBadge}`;
      statusBar.tooltip = 'Click to manage XHermes connection';
    } else if (state === 'connecting') {
      statusBar.text = '$(sync~spin) XHermes: Connecting...';
    } else {
      statusBar.text = '$(debug-disconnect) XHermes: Disconnected';
    }
    statusBar.show();
  };

  client.on('log', (line: string) => logChannel.appendLine(line));
  client.on('logEntry', (entry: LogEntry) => {
    const ts = entry.timestamp ? `[${entry.timestamp}] ` : '';
    const devName =
      entry.deviceId && client.getDevices().length > 1
        ? `[${client.getDevices().find((d) => d.deviceId === entry.deviceId)?.deviceName ?? entry.deviceId}] `
        : '';
    const lvl = entry.level ? `[${String(entry.level).toUpperCase()}] ` : '';
    const tag = entry.tag ? `[${entry.tag}] ` : '';
    deviceLogChannel.appendLine(`${ts}${devName}${lvl}${tag}${entry.raw || entry.message || JSON.stringify(entry)}`);
  });
  client.on('stateChanged', () => {
    if (client.getState() === 'disconnected') {
      logStreaming = false;
      fsProvider.clearCache();
      store.clear();
    }
    updateStatusBar();
  });
  client.on('devicesChanged', (devices) => {
    store.reconcileDevices(devices);
    devicesProvider.update(devices, store.getSelectedDeviceId());
    if (store.getSelectedDeviceId()) {
      void store.refreshSelected().catch(() => {});
    }
  });
  client.on('deviceDisconnected', (deviceId: string) => {
    fsProvider.clearCache(deviceId);
  });
  client.on('scriptsChanged', (deviceId: string) => {
    if (deviceId) fsProvider.notifyDeviceScriptsChanged(deviceId);
    void store.refreshSelected().catch(() => {});
  });
  client.on('configsChanged', () => void store.refreshSelected().catch(() => {}));
  client.on('libsChanged', () => void store.refreshSelected().catch(() => {}));
  client.on('bundlesChanged', () => void store.refreshSelected().catch(() => {}));
  client.on('hookedChanged', () => void store.refreshSelected().catch(() => {}));

  context.subscriptions.push(
    logChannel,
    deviceLogChannel,
    statusBar,
    panels,
    fsProvider,
    devicesProvider,
    scriptsProvider,
    bundlesProvider,
    libsProvider,
    configsProvider,
    vscode.workspace.registerFileSystemProvider(XHERMES_SCHEME, fsProvider, { isCaseSensitive: true }),
    vscode.window.registerTreeDataProvider('xhermes.devices', devicesProvider),
    vscode.window.registerTreeDataProvider('xhermes.scripts', scriptsProvider),
    vscode.window.registerTreeDataProvider('xhermes.bundles', bundlesProvider),
    vscode.window.registerTreeDataProvider('xhermes.libs', libsProvider),
    vscode.window.registerTreeDataProvider('xhermes.configs', configsProvider),
    new vscode.Disposable(() => client.disconnect()),
  );

  registerAllCommands({
    context,
    client,
    store,
    fsProvider,
    panels,
    logChannel,
    deviceLogChannel,
    getLogStreaming: () => logStreaming,
    setLogStreaming: (v) => {
      logStreaming = v;
    },
    updateStatusBar,
  });

  updateStatusBar();
}

export function deactivate(): void {
  // All disposables are cleaned up via context.subscriptions
}
