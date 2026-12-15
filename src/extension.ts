import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { packBundleFolderToBuffer } from './bundle/bundlePacker';
import {
  buildScriptUri,
  XHERMES_SCHEME,
  XHermesFileSystemProvider,
} from './fs/xhermesFileSystem';
import {
  DeviceSummary,
  DynamicLibrary,
  InstalledBundle,
  LibraryAbi,
  LibraryLoadStage,
  PackageConfig,
  SavedScript,
  XhmpClient,
} from './protocol/xhmpClient';
import {
  BundlesTreeProvider,
  BundleTreeItem,
  ConfigsTreeProvider,
  ConfigTreeItem,
  DevicesTreeProvider,
  LibrariesTreeProvider,
  LibraryTreeItem,
  ScriptsTreeProvider,
  ScriptTreeItem,
} from './views/xhermesTreeProvider';
import {
  openAppsManagerPanel,
  openBundleDetailPanel,
  openLibraryDetailPanel,
} from './views/detailPanels';

const SECRET_TOKEN_KEY = 'xhermes.authToken';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('XHermes');
  const deviceLogsOutput = vscode.window.createOutputChannel('XHermes Device Logs');
  const client = new XhmpClient();

  let selectedDeviceId: string | null = null;
  let latestScripts: SavedScript[] = [];
  let latestConfigs: PackageConfig[] = [];
  const logStreamingDeviceIds = new Set<string>();

  const devicesProvider = new DevicesTreeProvider();
  const scriptsProvider = new ScriptsTreeProvider();
  const bundlesProvider = new BundlesTreeProvider();
  const libsProvider = new LibrariesTreeProvider();
  const configsProvider = new ConfigsTreeProvider();

  const fsProvider = new XHermesFileSystemProvider(client, (deviceId, script) => {
    output.appendLine(`[Sync] Saved: ${script.name} -> ${deviceId}`);
    vscode.window.setStatusBarMessage(`XHermes: Synced '${script.name}' to device`, 3000);
  });

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'xhermes.connect';
  statusBar.text = '$(plug) XHermes: Disconnected';
  statusBar.tooltip = 'Configure XHermes Remote Server connection';
  statusBar.show();

  const updateStatusBar = () => {
    const state = client.getState();
    const count = client.getDevices().length;
    if (state === 'connected') {
      const label = count === 1 ? '1 device' : `${count} devices`;
      const logSuffix = logStreamingDeviceIds.size > 0 ? ' • Logs ON' : '';
      statusBar.text = `$(radio-tower) XHermes: ${label}${logSuffix}`;
    } else if (state === 'connecting') {
      statusBar.text = '$(sync~spin) XHermes: Connecting...';
    } else {
      statusBar.text = '$(plug) XHermes: Disconnected';
    }
  };

  const refreshSelectedDeviceData = async () => {
    const devices = client.getDevices();
    if (selectedDeviceId && !devices.some((d) => d.deviceId === selectedDeviceId)) {
      selectedDeviceId = null;
    }
    if (!selectedDeviceId && devices.length > 0) {
      selectedDeviceId = devices[0].deviceId;
    }
    devicesProvider.update(devices, selectedDeviceId);

    if (!selectedDeviceId || client.getState() !== 'connected') {
      latestScripts = [];
      latestConfigs = [];
      scriptsProvider.update(null, []);
      bundlesProvider.update(null, []);
      libsProvider.update(null, []);
      configsProvider.update(null, []);
      return;
    }

    try {
      const [scriptsRes, configsRes, libsRes, bundlesRes] = await Promise.all([
        client.request<{ scripts: SavedScript[] }>('scripts.list', { deviceId: selectedDeviceId }),
        client.request<{ configs: PackageConfig[] }>('configs.list', { deviceId: selectedDeviceId }),
        client.request<{ libs: DynamicLibrary[] }>('libs.list', { deviceId: selectedDeviceId }).catch(() => ({ libs: [] })),
        client.request<{ bundles: InstalledBundle[] }>('bundles.list', { deviceId: selectedDeviceId }).catch(() => ({ bundles: [] })),
      ]);

      const scripts = scriptsRes?.scripts ?? [];
      const configs = configsRes?.configs ?? [];
      const libs = libsRes?.libs ?? [];
      const bundles = bundlesRes?.bundles ?? [];
      latestScripts = scripts;
      latestConfigs = configs;
      scripts.forEach((sc) => fsProvider.cacheScript(selectedDeviceId!, sc));

      scriptsProvider.update(selectedDeviceId, scripts);
      bundlesProvider.update(selectedDeviceId, bundles);
      libsProvider.update(selectedDeviceId, libs);
      configsProvider.update(selectedDeviceId, configs);
    } catch (err: any) {
      output.appendLine(`[Error] Failed to refresh device data: ${err.message}`);
    }
  };

  client.on('stateChanged', (state: string) => {
    if (state === 'disconnected') {
      logStreamingDeviceIds.clear();
    }
    updateStatusBar();
  });
  client.on('deviceDisconnected', (deviceId: string) => {
    logStreamingDeviceIds.delete(deviceId);
    updateStatusBar();
  });
  client.on('log', (msg: string) => output.appendLine(msg));
  client.on('logEntry', (entry: any) => {
    const ts = entry?.timestamp || new Date().toLocaleTimeString();
    const lvl = String(entry?.level || 'info').toUpperCase();
    const tag = entry?.tag || 'XHermes';
    const cat = String(entry?.category || 'xhermes').toUpperCase();
    const dev = entry?.deviceId ? `[${entry.deviceId}] ` : '';
    deviceLogsOutput.appendLine(`[${ts}] ${dev}[${lvl}] [${tag}/${cat}] ${entry?.message || ''}`);
  });
  client.on('devicesChanged', (devices: DeviceSummary[]) => {
    updateStatusBar();
    devicesProvider.update(devices, selectedDeviceId);
    refreshSelectedDeviceData();
  });
  client.on('scriptsChanged', (deviceId: string) => {
    if (deviceId === selectedDeviceId) refreshSelectedDeviceData();
  });
  client.on('configsChanged', (deviceId: string) => {
    if (deviceId === selectedDeviceId) refreshSelectedDeviceData();
  });
  client.on('libsChanged', (deviceId: string) => {
    if (deviceId === selectedDeviceId) refreshSelectedDeviceData();
  });
  client.on('bundlesChanged', (deviceId: string) => {
    if (deviceId === selectedDeviceId) refreshSelectedDeviceData();
  });

  context.subscriptions.push(
    output,
    deviceLogsOutput,
    statusBar,
    vscode.workspace.registerFileSystemProvider(XHERMES_SCHEME, fsProvider, {
      isCaseSensitive: true,
    }),
    vscode.window.registerTreeDataProvider('xhermes.devices', devicesProvider),
    vscode.window.registerTreeDataProvider('xhermes.scripts', scriptsProvider),
    vscode.window.registerTreeDataProvider('xhermes.bundles', bundlesProvider),
    vscode.window.registerTreeDataProvider('xhermes.libs', libsProvider),
    vscode.window.registerTreeDataProvider('xhermes.configs', configsProvider),

    vscode.commands.registerCommand('xhermes.connect', async () => {
      const cfg = vscode.workspace.getConfiguration('xhermes');
      const currentUrl = cfg.get<string>('serverUrl', 'ws://127.0.0.1:8787');
      const serverUrl = await vscode.window.showInputBox({
        prompt: 'Enter XHermes-Remote-Server URL (ws:// or wss://)',
        value: currentUrl,
        ignoreFocusOut: true,
      });
      if (!serverUrl) return;

      const savedToken = (await context.secrets.get(SECRET_TOKEN_KEY)) || '';
      const token = await vscode.window.showInputBox({
        prompt: 'XHermes Auth Token (XHERMES_TOKEN)',
        value: savedToken,
        password: true,
        ignoreFocusOut: true,
      });
      if (!token) return;

      await cfg.update('serverUrl', serverUrl, vscode.ConfigurationTarget.Global);
      await context.secrets.store(SECRET_TOKEN_KEY, token);

      try {
        const devices = await client.connect(serverUrl, token);
        output.appendLine(`[Connected] ${serverUrl} (${devices.length} devices)`);
        vscode.window.showInformationMessage(
          `Connected to XHermes Remote Server (${devices.length} connected device${devices.length === 1 ? '' : 's'}).`,
        );
        await refreshSelectedDeviceData();
      } catch (err: any) {
        output.appendLine(`[Connect Error] ${err.message}`);
        vscode.window.showErrorMessage(`XHermes connection failed: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.disconnect', () => {
      client.disconnect();
      vscode.window.showInformationMessage('Disconnected from XHermes Remote Server.');
    }),

    vscode.commands.registerCommand('xhermes.refresh', async () => {
      if (client.getState() !== 'connected') {
        vscode.window.showWarningMessage('Connect to the XHermes server first.');
        return;
      }
      try {
        const res = await client.request<{ devices: DeviceSummary[] }>('devices.list');
        devicesProvider.update(res?.devices ?? [], selectedDeviceId);
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Refresh failed: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.selectDevice', async (deviceId: string) => {
      selectedDeviceId = deviceId;
      await refreshSelectedDeviceData();
    }),

    vscode.commands.registerCommand('xhermes.openScript', async (item: ScriptTreeItem) => {
      if (!item?.script) return;
      const uri = buildScriptUri(item.deviceId, item.script);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.languages.setTextDocumentLanguage(doc, 'javascript');
      await vscode.window.showTextDocument(doc, { preview: false });
    }),

    vscode.commands.registerCommand('xhermes.createScript', async () => {
      if (!selectedDeviceId) {
        vscode.window.showWarningMessage('Select a connected Android device first.');
        return;
      }
      const name = await vscode.window.showInputBox({ prompt: 'New script name' });
      if (!name?.trim()) return;

      const typePick = await vscode.window.showQuickPick(
        [
          { label: 'Pre-Script (Before original bundle)', value: 'pre' as const },
          { label: 'Post-Script (After original bundle)', value: 'post' as const },
        ],
        { placeHolder: 'Select script type' },
      );
      if (!typePick) return;

      const newScript: SavedScript = {
        id: `script-custom-${Math.random().toString(36).substring(2, 9)}`,
        name: name.trim(),
        type: typePick.value,
        code: `// ${name.trim()} (${typePick.value})\nconsole.log("[XHermes] ${name.trim()} loaded");\n`,
      };

      try {
        await client.request('scripts.upsert', {
          deviceId: selectedDeviceId,
          script: newScript,
        });
        await refreshSelectedDeviceData();
        const uri = buildScriptUri(selectedDeviceId, newScript);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.languages.setTextDocumentLanguage(doc, 'javascript');
        await vscode.window.showTextDocument(doc, { preview: false });
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to create script: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.deleteScript', async (item: ScriptTreeItem) => {
      if (!item?.script) return;
      const confirm = await vscode.window.showWarningMessage(
        `Permanently delete script '${item.script.name}' from device?`,
        { modal: true },
        'Delete',
      );
      if (confirm !== 'Delete') return;
      try {
        await client.request('scripts.delete', {
          deviceId: item.deviceId,
          id: item.script.id,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to delete script: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.toggleConfigEnabled', async (item: ConfigTreeItem) => {
      if (!item?.config) return;
      try {
        await client.request('configs.toggle', {
          deviceId: item.deviceId,
          id: item.config.id,
          field: 'enabled',
          value: !item.config.enabled,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to update target app: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.uploadLibrary', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Connect to the server and select a connected Android device first.');
        return;
      }
      selectedDeviceId = targetDeviceId;

      const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        openLabel: 'Upload .so to Device',
        filters: {
          'Shared Libraries': ['so'],
          'All Files': ['*'],
        },
      });
      if (!files || files.length === 0) return;

      const fileUri = files[0];
      const fileName = path.basename(fileUri.fsPath || fileUri.path);

      const customNameInput = await vscode.window.showInputBox({
        prompt: 'Library display name (optional — defaults to file name)',
        placeHolder: fileName,
        value: '',
        ignoreFocusOut: true,
      });
      if (customNameInput === undefined) return;
      const displayName = customNameInput.trim() || fileName;

      const stagePick = await vscode.window.showQuickPick(
        [
          { label: 'before_bundle (Recommended - before Hermes/JSI)', value: 'before_bundle' as LibraryLoadStage },
          { label: 'early (After Application.attach, before SoLoader)', value: 'early' as LibraryLoadStage },
          { label: 'after_bundle (After JS bundle loads)', value: 'after_bundle' as LibraryLoadStage },
        ],
        {
          placeHolder: `Select load stage for ${displayName}`,
          ignoreFocusOut: true,
        },
      );
      if (!stagePick) return;

      const abiPick = await vscode.window.showQuickPick(
        [
          { label: 'any (Auto / All ABIs)', value: 'any' as LibraryAbi },
          { label: 'arm64-v8a', value: 'arm64-v8a' as LibraryAbi },
          { label: 'armeabi-v7a', value: 'armeabi-v7a' as LibraryAbi },
          { label: 'x86_64', value: 'x86_64' as LibraryAbi },
          { label: 'x86', value: 'x86' as LibraryAbi },
        ],
        {
          placeHolder: 'Select target ABI',
          ignoreFocusOut: true,
        },
      );
      if (!abiPick) return;

      const hermesExportHint = await vscode.window.showInputBox({
        prompt: 'Hermes globalThis / NativeModule export name (optional)',
        placeHolder: 'e.g. MyNativePlugin',
        ignoreFocusOut: true,
      });
      if (hermesExportHint === undefined) return;

      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `XHermes: Uploading '${displayName}' to device...`,
            cancellable: false,
          },
          async () => {
            const rawBytes = await vscode.workspace.fs.readFile(fileUri);
            const base64Data = Buffer.from(rawBytes).toString('base64');
            const lib: DynamicLibrary = {
              id: `lib-${Math.random().toString(36).substring(2, 9)}`,
              name: displayName,
              fileName,
              abi: abiPick.value,
              loadStage: stagePick.value,
              enabled: true,
              hermesExportHint: hermesExportHint.trim() || undefined,
            };

            output.appendLine(`[Upload] Started: ${displayName} (${fileName}, ${(rawBytes.byteLength / 1024).toFixed(1)} KB) -> ${targetDeviceId}`);
            await client.request(
              'libs.upload',
              {
                deviceId: targetDeviceId,
                lib,
                base64Data,
              },
              60000,
            );
            output.appendLine(`[Upload] Completed: ${displayName}`);
          },
        );
        vscode.window.showInformationMessage(`Uploaded '${displayName}' to device (${stagePick.value}).`);
        await refreshSelectedDeviceData();
      } catch (err: any) {
        output.appendLine(`[Upload Error] ${err?.message || err}`);
        vscode.window.showErrorMessage(`Failed to upload .so: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.toggleLibrary', async (item: LibraryTreeItem) => {
      if (!item?.lib) return;
      try {
        await client.request('libs.upsert', {
          deviceId: item.deviceId,
          lib: { ...item.lib, enabled: !item.lib.enabled },
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to update library: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.deleteLibrary', async (item: LibraryTreeItem) => {
      if (!item?.lib) return;
      const confirm = await vscode.window.showWarningMessage(
        `Delete library '${item.lib.name}' from device?`,
        { modal: true },
        'Delete',
      );
      if (confirm !== 'Delete') return;
      try {
        await client.request('libs.delete', {
          deviceId: item.deviceId,
          id: item.lib.id,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to delete library: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.packAndInstallBundle', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Connect to the server and select a connected Android device first.');
        return;
      }
      selectedDeviceId = targetDeviceId;

      let folderPath: string | null = null;
      const wsFolders = vscode.workspace.workspaceFolders || [];
      const wsWithManifest = wsFolders.find((f) => fs.existsSync(path.join(f.uri.fsPath, 'manifest.json')));
      if (wsWithManifest) {
        const pick = await vscode.window.showQuickPick(
          [
            { label: `$(folder) Pack Workspace Folder: ${wsWithManifest.name}`, value: wsWithManifest.uri.fsPath },
            { label: '$(file-directory) Choose Another Folder...', value: '__pick__' },
          ],
          { placeHolder: 'Select the .xhermes module folder to pack' },
        );
        if (!pick) return;
        folderPath = pick.value === '__pick__' ? null : pick.value;
      }

      if (!folderPath) {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: false,
          canSelectFolders: true,
          openLabel: 'Pack & Install to Device',
        });
        if (!picked || picked.length === 0) return;
        folderPath = picked[0].fsPath;
      }

      try {
        const { zipBuffer, manifest, fileCount } = packBundleFolderToBuffer(folderPath);
        const base64Data = zipBuffer.toString('base64');
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `XHermes: Packing & installing '${manifest.name}' v${manifest.version}...`,
            cancellable: false,
          },
          async () => {
            await client.request(
              'bundles.install',
              { deviceId: targetDeviceId, base64Data },
              60000,
            );
          },
        );
        output.appendLine(
          `[Pack & Install] '${manifest.name}' v${manifest.version} (${fileCount} files, ${(zipBuffer.length / 1024).toFixed(1)} KB) -> ${targetDeviceId}`,
        );
        await refreshSelectedDeviceData();
        const saveChoice = await vscode.window.showInformationMessage(
          `Module packed and installed: ${manifest.name} v${manifest.version}`,
          'Save .xhermes File',
        );
        if (saveChoice === 'Save .xhermes File') {
          const saveUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(path.join(path.dirname(folderPath), `${manifest.id}-v${manifest.version}.xhermes`)),
            filters: { 'XHermes Bundle': ['xhermes', 'zip'] },
          });
          if (saveUri) {
            await vscode.workspace.fs.writeFile(saveUri, zipBuffer);
            vscode.window.showInformationMessage(`Saved: ${saveUri.fsPath}`);
          }
        }
      } catch (err: any) {
        output.appendLine(`[Pack & Install Error] ${err?.message || err}`);
        vscode.window.showErrorMessage(`Pack/Install error: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.installBundle', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Connect to the server and select a connected Android device first.');
        return;
      }
      selectedDeviceId = targetDeviceId;

      const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        openLabel: 'Install XHermes Bundle',
        filters: {
          'XHermes Bundles': ['xhermes', 'zip'],
          'All Files': ['*'],
        },
      });
      if (!files || files.length === 0) return;

      const fileUri = files[0];
      const fileName = path.basename(fileUri.fsPath || fileUri.path);

      try {
        const rawBytes = await vscode.workspace.fs.readFile(fileUri);
        if (rawBytes.byteLength < 4 || rawBytes[0] !== 0x50 || rawBytes[1] !== 0x4b) {
          vscode.window.showErrorMessage(
            `Invalid bundle: '${fileName}' is not a valid ZIP (.zip / .xhermes) archive.`,
          );
          return;
        }

        const base64Data = Buffer.from(rawBytes).toString('base64');
        let installedName = fileName;
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `XHermes: Installing '${fileName}' to device...`,
            cancellable: false,
          },
          async () => {
            const res = await client.request<{ bundle?: InstalledBundle }>(
              'bundles.install',
              { deviceId: targetDeviceId, base64Data },
              60000,
            );
            if (res?.bundle?.name) installedName = `${res.bundle.name} v${res.bundle.version}`;
          },
        );
        output.appendLine(`[Bundle] Installed: ${installedName} -> ${targetDeviceId}`);
        vscode.window.showInformationMessage(`Module installed: ${installedName}`);
        await refreshSelectedDeviceData();
      } catch (err: any) {
        output.appendLine(`[Bundle Error] ${err?.message || err}`);
        vscode.window.showErrorMessage(`Failed to install bundle: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.toggleBundle', async (item: BundleTreeItem) => {
      if (!item?.bundle) return;
      try {
        await client.request('bundles.toggle', {
          deviceId: item.deviceId,
          id: item.bundle.id,
          enabled: !item.bundle.enabled,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to update module: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.deleteBundle', async (item: BundleTreeItem) => {
      if (!item?.bundle) return;
      const confirm = await vscode.window.showWarningMessage(
        `Uninstall module '${item.bundle.name}'?`,
        { modal: true },
        'Uninstall',
      );
      if (confirm !== 'Uninstall') return;
      try {
        await client.request('bundles.delete', {
          deviceId: item.deviceId,
          id: item.bundle.id,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to uninstall module: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.inspectBundle', async (item?: BundleTreeItem) => {
      if (!item?.bundle) return;
      openBundleDetailPanel(client, item.deviceId, item.bundle, refreshSelectedDeviceData);
    }),

    vscode.commands.registerCommand('xhermes.inspectLibrary', async (item?: LibraryTreeItem) => {
      if (!item?.lib) return;
      await openLibraryDetailPanel(client, item.deviceId, item.lib, refreshSelectedDeviceData);
    }),

    vscode.commands.registerCommand('xhermes.openAppsManager', async (item?: ConfigTreeItem) => {
      const targetDeviceId = item?.deviceId ?? selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Connect to the server and select a connected Android device first.');
        return;
      }
      selectedDeviceId = targetDeviceId;
      await openAppsManagerPanel(
        client,
        targetDeviceId,
        latestConfigs,
        latestScripts,
        item?.config?.id ?? null,
        refreshSelectedDeviceData,
      );
    }),

    vscode.commands.registerCommand('xhermes.evalRepl', async (item?: ConfigTreeItem) => {
      const targetDeviceId = item?.deviceId ?? selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Select a connected Android device first.');
        return;
      }
      let pkg = item?.config?.targetPackage;
      if (!pkg) {
        if (latestConfigs.length === 0) {
          vscode.window.showWarningMessage('No configured target apps found on this device.');
          return;
        }
        const pick = await vscode.window.showQuickPick(
          latestConfigs.map((c) => ({ label: c.targetPackage, description: c.enabled ? 'Active' : 'Inactive' })),
          { placeHolder: 'Select a running target app for Hermes REPL' },
        );
        if (!pick) return;
        pkg = pick.label;
      }

      const activeEditor = vscode.window.activeTextEditor;
      const selectedText = activeEditor && !activeEditor.selection.isEmpty
        ? activeEditor.document.getText(activeEditor.selection)
        : '';

      const code = await vscode.window.showInputBox({
        prompt: `JS expression to evaluate in ${pkg} Hermes runtime`,
        value: selectedText || 'globalThis.__XHermes.version',
        placeHolder: 'globalThis.__XHermes',
      });
      if (!code || !code.trim()) return;

      try {
        output.show(true);
        output.appendLine(`[REPL > ${pkg}] ${code}`);
        const res = await client.request<{ ok: boolean; value: string; error?: string | null; durationMs?: number }>(
          'repl.eval',
          { deviceId: targetDeviceId, packageName: pkg, code, timeoutMs: 12000 },
        );
        if (res.ok) {
          output.appendLine(`[REPL <= ${pkg} (${res.durationMs ?? 0}ms)]\n${res.value}`);
        } else {
          output.appendLine(`[REPL ERR ${pkg}] ${res.error || 'Evaluation failed'}`);
          vscode.window.showErrorMessage(`Hermes REPL error: ${res.error || 'Unknown error'}`);
        }
      } catch (err: any) {
        output.appendLine(`[REPL ERR ${pkg}] ${err?.message || String(err)}`);
        vscode.window.showErrorMessage(`Hermes REPL failed: ${err?.message || String(err)}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.restartApp', async (item?: ConfigTreeItem) => {
      const targetDeviceId = item?.deviceId ?? selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Select a connected Android device first.');
        return;
      }
      let pkg = item?.config?.targetPackage;
      if (!pkg) {
        if (latestConfigs.length === 0) {
          vscode.window.showWarningMessage('No configured target apps to restart.');
          return;
        }
        const picked = await vscode.window.showQuickPick(
          latestConfigs.map((c) => ({
            label: c.targetPackage,
            description: c.enabled ? 'Active' : 'Inactive',
          })),
          { placeHolder: 'Select target app to restart' },
        );
        if (!picked) return;
        pkg = picked.label;
      }
      try {
        const res = await client.request<{ ok: boolean; usedRoot?: boolean }>('apps.restart', {
          deviceId: targetDeviceId,
          packageName: pkg,
        });
        vscode.window.showInformationMessage(
          `Restarted app: ${pkg}${res?.usedRoot ? ' (root)' : ''}`,
        );
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to restart app: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.toggleLogStream', async () => {
      const devices = client.getDevices();
      if (!devices.length) {
        vscode.window.showWarningMessage('Select a connected Android device first.');
        return;
      }
      let targetDeviceId = selectedDeviceId ?? devices[0].deviceId;
      if (devices.length > 1) {
        const pick = await vscode.window.showQuickPick(
          devices.map((d) => ({
            label: d.deviceName,
            description: `${d.deviceId}${logStreamingDeviceIds.has(d.deviceId) ? ' • Streaming ON' : ''}`,
            deviceId: d.deviceId,
          })),
          { placeHolder: 'Select device to start/stop live logcat stream' },
        );
        if (!pick) return;
        targetDeviceId = pick.deviceId;
      }
      try {
        if (logStreamingDeviceIds.has(targetDeviceId)) {
          await client.request('logs.stop', { deviceId: targetDeviceId });
          logStreamingDeviceIds.delete(targetDeviceId);
          updateStatusBar();
          vscode.window.showInformationMessage(`Stopped live log stream (${targetDeviceId}).`);
        } else {
          await client.request('logs.start', { deviceId: targetDeviceId });
          logStreamingDeviceIds.add(targetDeviceId);
          updateStatusBar();
          deviceLogsOutput.show(true);
          vscode.window.showInformationMessage(`Started live log stream (${targetDeviceId} — XHermes Device Logs).`);
        }
      } catch (err: any) {
        vscode.window.showErrorMessage(`Log stream error: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.exportBackup', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Select a connected Android device first.');
        return;
      }
      try {
        const res = await client.request<{ backup: Record<string, unknown> }>('backup.export', {
          deviceId: targetDeviceId,
        });
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(`xhermes-backup-${targetDeviceId}.json`),
          filters: { JSON: ['json'] },
          saveLabel: 'Save Backup',
        });
        if (!saveUri) return;
        const data = Buffer.from(JSON.stringify(res.backup || res, null, 2), 'utf8');
        await vscode.workspace.fs.writeFile(saveUri, data);
        vscode.window.showInformationMessage(`XHermes backup saved: ${saveUri.fsPath}`);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Backup export failed: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.importBackup', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Select a connected Android device first.');
        return;
      }
      const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { JSON: ['json'] },
        openLabel: 'Select Backup & Restore',
      });
      if (!files || files.length === 0) return;
      try {
        const raw = await vscode.workspace.fs.readFile(files[0]);
        const backup = JSON.parse(Buffer.from(raw).toString('utf8'));
        const res = await client.request<{ configsCount: number; scriptsCount: number }>('backup.import', {
          deviceId: targetDeviceId,
          backup,
        });
        vscode.window.showInformationMessage(
          `Backup restored (${res.configsCount} apps, ${res.scriptsCount} scripts).`,
        );
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Backup restore failed: ${err?.message || err}`);
      }
    }),
  );

  context.subscriptions.push({ dispose: () => client.disconnect() });
}

export function deactivate(): void {}
