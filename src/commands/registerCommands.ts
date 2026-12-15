import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { packBundleFolderToBase64 } from '../bundle/bundlePacker';
import { buildScriptUri, XHermesFileSystemProvider } from '../fs/xhermesFileSystem';
import {
  LibraryAbi,
  LibraryLoadStage,
  SavedScript,
  XhmpClient,
} from '../protocol/xhmpClient';
import { DeviceSessionStore } from '../state/deviceSessionStore';
import {
  openAppsManagerPanel,
  openBundleDetailPanel,
  openLibraryDetailPanel,
} from '../views/detailPanels';
import { PanelRegistry } from '../views/webviews/webviewUtils';
import {
  BundleTreeItem,
  ConfigTreeItem,
  LibraryTreeItem,
  ScriptTreeItem,
} from '../views/xhermesTreeProvider';

export interface CommandDeps {
  context: vscode.ExtensionContext;
  client: XhmpClient;
  store: DeviceSessionStore;
  fsProvider: XHermesFileSystemProvider;
  panels: PanelRegistry;
  logChannel: vscode.OutputChannel;
  deviceLogChannel: vscode.OutputChannel;
  getLogStreaming: () => boolean;
  setLogStreaming: (v: boolean) => void;
  updateStatusBar: () => void;
}

export function registerAllCommands(deps: CommandDeps): void {
  const { context, client, store, fsProvider, panels, logChannel, deviceLogChannel } = deps;

  const requireDeviceId = (): string | null => {
    const id = store.getSelectedDeviceId();
    if (!id) {
      vscode.window.showWarningMessage('No XHermes Android device selected. Connect to the server first.');
      return null;
    }
    return id;
  };

  const openScriptInEditor = async (deviceId: string, script: SavedScript) => {
    fsProvider.cacheScript(deviceId, script);
    const uri = buildScriptUri(deviceId, script);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.languages.setTextDocumentLanguage(doc, 'javascript');
    await vscode.window.showTextDocument(doc, { preview: false });
  };

  const reg = (id: string, fn: (...args: any[]) => any) => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: any[]) => {
        try {
          await fn(...args);
        } catch (err: unknown) {
          vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }),
    );
  };

  reg('xhermes.connect', async () => {
    const cfg = vscode.workspace.getConfiguration('xhermes');
    const savedUrl = cfg.get<string>('serverUrl', 'ws://127.0.0.1:8787');
    const serverUrl = await vscode.window.showInputBox({
      prompt: 'XHermes Remote Server URL (ws:// or wss://)',
      value: savedUrl,
      ignoreFocusOut: true,
    });
    if (!serverUrl) return;
    await cfg.update('serverUrl', serverUrl, vscode.ConfigurationTarget.Global);

    const savedToken = (await context.secrets.get('xhermes.token')) || '';
    const token = await vscode.window.showInputBox({
      prompt: 'XHermes Auth Token',
      value: savedToken,
      password: true,
      ignoreFocusOut: true,
    });
    if (!token) return;
    await context.secrets.store('xhermes.token', token);

    const devices = await client.connect(serverUrl, token);
    store.reconcileDevices(devices);
    await store.refreshSelected();
    deps.updateStatusBar();
    vscode.window.showInformationMessage(`Connected to XHermes Server (${devices.length} device(s)).`);
  });

  reg('xhermes.disconnect', () => {
    client.disconnect();
    deps.setLogStreaming(false);
    fsProvider.clearCache();
    store.clear();
    deps.updateStatusBar();
    vscode.window.showInformationMessage('Disconnected from XHermes Server.');
  });

  reg('xhermes.refresh', async () => {
    if (client.getState() !== 'connected') return;
    const res = await client.request<{ devices?: any[] }>('devices.list');
    const list = Array.isArray(res?.devices) ? res.devices : [];
    client.setDevices(list);
    store.reconcileDevices(list);
    await store.refreshSelected();
    deps.updateStatusBar();
  });

  reg('xhermes.selectDevice', async (deviceId?: string) => {
    let target = deviceId;
    if (!target) {
      const devices = client.getDevices();
      if (devices.length === 0) {
        vscode.window.showWarningMessage('No connected Android devices.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        devices.map((d) => ({ label: d.deviceName, description: d.deviceId, deviceId: d.deviceId })),
        { placeHolder: 'Select target Android device' },
      );
      if (!picked) return;
      target = picked.deviceId;
    }
    store.selectDevice(target);
    await store.refreshSelected();
    deps.updateStatusBar();
  });

  reg('xhermes.showDeviceStatus', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const [status, frida] = await Promise.all([
      client.getStatus(deviceId),
      client.getFridaStatus(deviceId).catch(() => null),
    ]);
    const lines = [
      `Module Active: ${status.moduleActive ? 'Yes' : 'No'} (${status.activationMethod ?? 'unknown'})`,
      `Framework: ${status.frameworkInfo ?? 'N/A'}`,
      `Daemon Standby (AIDL): ${status.daemonStandby ? 'Yes' : 'No'} (mode: ${status.daemonMode ?? 'auto'})`,
      `Shizuku/Sui: ${status.shizukuGranted ? 'Granted' : status.shizukuAvailable ? 'Available' : 'Unavailable'}`,
      `Frida Gadget: ${frida?.installed ? `Installed (${frida.version ?? 'custom'})` : 'Not installed'}`,
    ];
    logChannel.appendLine(`[Status ${deviceId}]\n${lines.join('\n')}`);
    vscode.window.showInformationMessage(lines.slice(0, 3).join(' • '));
  });

  reg('xhermes.openScript', async (item?: ScriptTreeItem) => {
    if (!item) return;
    await openScriptInEditor(item.deviceId, item.script);
  });

  reg('xhermes.createScript', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const name = await vscode.window.showInputBox({ prompt: 'Script name' });
    if (!name?.trim()) return;
    const typePick = await vscode.window.showQuickPick(
      [
        { label: 'pre', description: 'Runs before app Hermes bundle' },
        { label: 'post', description: 'Runs after app Hermes bundle' },
      ],
      { placeHolder: 'Select script injection stage' },
    );
    if (!typePick) return;

    const script: SavedScript = {
      id: `script-${crypto.randomUUID().slice(0, 8)}`,
      name: name.trim(),
      type: typePick.label as 'pre' | 'post',
      code: `// ${name.trim()}\nconsole.log('[XHermes] ${name.trim()} loaded');\n`,
    };
    await client.request('scripts.upsert', { deviceId, script });
    await store.refreshSelected();
    await openScriptInEditor(deviceId, script);
  });

  reg('xhermes.deleteScript', async (item?: ScriptTreeItem) => {
    if (!item) return;
    const ok = await vscode.window.showWarningMessage(`Delete script '${item.script.name}'?`, { modal: true }, 'Delete');
    if (ok !== 'Delete') return;
    await client.request('scripts.delete', { deviceId: item.deviceId, id: item.script.id });
    await store.refreshSelected();
  });

  reg('xhermes.toggleConfigEnabled', async (item?: ConfigTreeItem) => {
    if (!item) return;
    await client.request('configs.toggle', {
      deviceId: item.deviceId,
      id: item.config.id,
      field: 'enabled',
      value: !item.config.enabled,
    });
    await store.refreshSelected();
  });

  reg('xhermes.uploadLibrary', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'Android Native Library': ['so'] },
    });
    if (!uris || uris.length === 0) return;

    const filePath = uris[0].fsPath;
    const fileName = path.basename(filePath);
    const deviceAbi = store.getSnapshot().deviceAbi || 'arm64-v8a';
    const abiChoices: LibraryAbi[] = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86', 'any'];
    const orderedAbis = [deviceAbi as LibraryAbi, ...abiChoices.filter((a) => a !== deviceAbi)];

    const abi = (await vscode.window.showQuickPick(orderedAbis, {
      placeHolder: `Select ABI (Device: ${deviceAbi})`,
    })) as LibraryAbi | undefined;
    if (!abi) return;

    const loadStage = (await vscode.window.showQuickPick(['before_bundle', 'early', 'after_bundle'], {
      placeHolder: 'Select load stage',
    })) as LibraryLoadStage | undefined;
    if (!loadStage) return;

    const data = await fs.readFile(filePath);
    await client.request(
      'libs.upload',
      {
        deviceId,
        lib: {
          id: `lib-${crypto.randomUUID().slice(0, 8)}`,
          name: fileName,
          fileName,
          abi,
          loadStage,
          enabled: true,
        },
        base64Data: data.toString('base64'),
      },
      30000,
    );
    await store.refreshSelected();
    vscode.window.showInformationMessage(`Uploaded ${fileName} (${abi}).`);
  });

  reg('xhermes.toggleLibrary', async (item?: LibraryTreeItem) => {
    if (!item) return;
    await client.request('libs.upsert', {
      deviceId: item.deviceId,
      lib: { ...item.lib, enabled: !item.lib.enabled },
    });
    await store.refreshSelected();
  });

  reg('xhermes.deleteLibrary', async (item?: LibraryTreeItem) => {
    if (!item) return;
    const ok = await vscode.window.showWarningMessage(`Delete library '${item.lib.name}'?`, { modal: true }, 'Delete');
    if (ok !== 'Delete') return;
    await client.request('libs.delete', { deviceId: item.deviceId, id: item.lib.id });
    await store.refreshSelected();
  });

  reg('xhermes.installBundle', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'XHermes Bundle': ['xhermes', 'zip'] },
    });
    if (!uris || uris.length === 0) return;
    const data = await fs.readFile(uris[0].fsPath);
    await client.request('bundles.install', { deviceId, base64Data: data.toString('base64') }, 30000);
    await store.refreshSelected();
    vscode.window.showInformationMessage('Bundle module installed.');
  });

  reg('xhermes.packAndInstallBundle', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const folders = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Pack & Install Folder',
    });
    if (!folders || folders.length === 0) return;
    const packed = await packBundleFolderToBase64(folders[0].fsPath);
    await client.request('bundles.install', { deviceId, base64Data: packed.base64Data }, 30000);
    await store.refreshSelected();
    vscode.window.showInformationMessage(
      `Packed & installed '${String(packed.manifest.name)}' (${packed.fileCount} files).`,
    );
  });

  reg('xhermes.toggleBundle', async (item?: BundleTreeItem) => {
    if (!item) return;
    await client.request('bundles.toggle', {
      deviceId: item.deviceId,
      id: item.bundle.id,
      enabled: !item.bundle.enabled,
    });
    await store.refreshSelected();
  });

  reg('xhermes.deleteBundle', async (item?: BundleTreeItem) => {
    if (!item) return;
    const ok = await vscode.window.showWarningMessage(
      `Uninstall bundle '${item.bundle.name}'?`,
      { modal: true },
      'Uninstall',
    );
    if (ok !== 'Uninstall') return;
    await client.request('bundles.delete', { deviceId: item.deviceId, id: item.bundle.id });
    await store.refreshSelected();
  });

  reg('xhermes.inspectBundle', (item?: BundleTreeItem) => {
    if (!item) return;
    const snap = store.getSnapshot();
    openBundleDetailPanel(
      panels,
      client,
      item.deviceId,
      item.bundle,
      snap.deviceAbi,
      snap.hookedPackages,
      () => store.refreshSelected().then(() => {}),
    );
  });

  reg('xhermes.inspectLibrary', (item?: LibraryTreeItem) => {
    if (!item) return;
    openLibraryDetailPanel(panels, client, item.deviceId, item.lib, () => store.refreshSelected().then(() => {}));
  });

  reg('xhermes.openAppsManager', async (item?: ConfigTreeItem) => {
    const deviceId = item?.deviceId ?? requireDeviceId();
    if (!deviceId) return;
    const snap = store.getSnapshot();
    await openAppsManagerPanel(
      panels,
      client,
      deviceId,
      item?.config ?? null,
      snap.configs,
      snap.scripts,
      snap.libs,
      snap.hookedPackages,
      () => store.refreshSelected().then(() => {}),
    );
  });

  reg('xhermes.restartApp', async (item?: ConfigTreeItem) => {
    const deviceId = item?.deviceId ?? requireDeviceId();
    if (!deviceId) return;
    const pkg =
      item?.config.targetPackage ||
      item?.config.packageName ||
      (await vscode.window.showInputBox({ prompt: 'Package name to restart' }));
    if (!pkg?.trim()) return;
    await client.request('apps.restart', { deviceId, packageName: pkg.trim() });
    vscode.window.showInformationMessage(`Restarted ${pkg.trim()}`);
  });

  reg('xhermes.forceStopApp', async (item?: ConfigTreeItem) => {
    const deviceId = item?.deviceId ?? requireDeviceId();
    if (!deviceId) return;
    const pkg =
      item?.config.targetPackage ||
      item?.config.packageName ||
      (await vscode.window.showInputBox({ prompt: 'Package name to force-stop' }));
    if (!pkg?.trim()) return;
    await client.forceStopApp(deviceId, pkg.trim());
    vscode.window.showInformationMessage(`Force-stopped ${pkg.trim()}`);
  });

  reg('xhermes.toggleLogStream', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    if (deps.getLogStreaming()) {
      await client.request('logs.stop', { deviceId });
      deps.setLogStreaming(false);
      vscode.window.showInformationMessage('Device log stream stopped.');
    } else {
      const filterPick = await vscode.window.showQuickPick(
        [
          { label: 'All Logs', value: '' },
          { label: 'XHermes', value: 'XHermes' },
          { label: 'FFI / JSI', value: 'FFI' },
          { label: 'ReactNativeJS', value: 'ReactNativeJS' },
          { label: 'Vector / LSPosed', value: 'Vector' },
          { label: 'Custom keyword / package...', value: '__custom__' },
        ],
        { placeHolder: 'Select log category filter' },
      );
      if (!filterPick) return;
      let packageFilter: string | undefined = filterPick.value || undefined;
      if (filterPick.value === '__custom__') {
        const custom = await vscode.window.showInputBox({
          prompt: 'Enter keyword or package name filter',
          placeHolder: 'e.g. com.example.app',
        });
        if (custom === undefined) return;
        packageFilter = custom.trim() || undefined;
      }
      await client.request('logs.start', {
        deviceId,
        packageFilter,
      });
      deps.setLogStreaming(true);
      deviceLogChannel.show(true);
    }
    deps.updateStatusBar();
  });

  reg('xhermes.fetchRecentLogs', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const res = await client.getRecentLogs(deviceId, 100);
    deviceLogChannel.show(true);
    deviceLogChannel.appendLine(`--- Recent Logs (${res.logs?.length ?? 0}) ---`);
    for (const entry of res.logs ?? []) {
      deviceLogChannel.appendLine(entry.raw || entry.message || JSON.stringify(entry));
    }
  });

  reg('xhermes.exportBackup', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const res = await client.request<{ backup?: unknown }>('backup.export', { deviceId });
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(`xhermes-backup-${deviceId}.json`),
      filters: { JSON: ['json'] },
    });
    if (!uri) return;
    await fs.writeFile(uri.fsPath, JSON.stringify(res.backup ?? res, null, 2), 'utf8');
    vscode.window.showInformationMessage(`Backup exported to ${uri.fsPath}`);
  });

  reg('xhermes.importBackup', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { JSON: ['json'] },
    });
    if (!uris || uris.length === 0) return;
    const raw = await fs.readFile(uris[0].fsPath, 'utf8');
    await client.request('backup.import', { deviceId, backup: JSON.parse(raw) });
    await store.refreshSelected();
    vscode.window.showInformationMessage('Backup restored successfully.');
  });

  reg('xhermes.evalRepl', async () => {
    const deviceId = requireDeviceId();
    if (!deviceId) return;
    const snap = store.getSnapshot();
    const candidates = Array.from(
      new Set([
        ...snap.hookedPackages,
        ...snap.configs.map((c) => c.targetPackage || c.packageName || '').filter(Boolean),
        ...snap.bundles.filter((b) => b.enabled).map((b) => b.targetPackage),
      ]),
    );
    const pkg =
      candidates.length > 0
        ? await vscode.window.showQuickPick(candidates, { placeHolder: 'Select target package for Hermes REPL' })
        : await vscode.window.showInputBox({ prompt: 'Target package name' });
    if (!pkg) return;

    const code = await vscode.window.showInputBox({
      prompt: `Hermes JS expression for ${pkg}`,
      placeHolder: 'Object.keys(__XHermes)',
      ignoreFocusOut: true,
    });
    if (!code?.trim()) return;

    const res = await client.request<{ value?: unknown; result?: unknown; error?: string | null; durationMs?: number }>(
      'repl.eval',
      { deviceId, packageName: pkg, code: code.trim(), timeoutMs: 10000 },
      15000,
    );
    logChannel.show(true);
    logChannel.appendLine(`[REPL > ${pkg}] ${code.trim()}`);
    if (res.error) {
      logChannel.appendLine(`[REPL ERR] ${res.error}`);
    } else {
      const rawVal = res.value !== undefined ? res.value : res.result;
      const formatted = typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal, null, 2);
      logChannel.appendLine(`[REPL <= ${pkg}${res.durationMs ? ` (${res.durationMs}ms)` : ''}]\n${formatted}`);
    }
  });
}
