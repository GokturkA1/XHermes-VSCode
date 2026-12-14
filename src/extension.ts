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
  let logStreaming = false;

  const devicesProvider = new DevicesTreeProvider();
  const scriptsProvider = new ScriptsTreeProvider();
  const bundlesProvider = new BundlesTreeProvider();
  const libsProvider = new LibrariesTreeProvider();
  const configsProvider = new ConfigsTreeProvider();

  const fsProvider = new XHermesFileSystemProvider(client, (deviceId, script) => {
    output.appendLine(`[Sync] Kaydedildi: ${script.name} -> ${deviceId}`);
    vscode.window.setStatusBarMessage(`XHermes: '${script.name}' cihaza senkronize edildi`, 3000);
  });

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'xhermes.connect';
  statusBar.text = '$(plug) XHermes: Disconnected';
  statusBar.tooltip = 'XHermes Remote Server bağlantısını yapılandır';
  statusBar.show();

  const updateStatusBar = () => {
    const state = client.getState();
    const count = client.getDevices().length;
    if (state === 'connected') {
      statusBar.text = `$(radio-tower) XHermes: ${count} cihaz`;
    } else if (state === 'connecting') {
      statusBar.text = '$(sync~spin) XHermes: Bağlanıyor...';
    } else {
      statusBar.text = '$(plug) XHermes: Bağlı Değil';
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
      output.appendLine(`[Error] Veri yenilenemedi: ${err.message}`);
    }
  };

  client.on('stateChanged', () => updateStatusBar());
  client.on('log', (msg: string) => output.appendLine(msg));
  client.on('logEntry', (entry: any) => {
    const ts = entry?.timestamp || new Date().toLocaleTimeString();
    const lvl = String(entry?.level || 'info').toUpperCase();
    const tag = entry?.tag || 'XHermes';
    const cat = String(entry?.category || 'xhermes').toUpperCase();
    deviceLogsOutput.appendLine(`[${ts}] [${lvl}] [${tag}/${cat}] ${entry?.message || ''}`);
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
        prompt: 'XHermes-Remote-Server adresini girin (ws:// veya wss://)',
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
        output.appendLine(`[Connected] ${serverUrl} (${devices.length} cihaz)`);
        vscode.window.showInformationMessage(
          `XHermes Remote Server bağlantısı kuruldu (${devices.length} bağlı cihaz).`,
        );
        await refreshSelectedDeviceData();
      } catch (err: any) {
        output.appendLine(`[Connect Error] ${err.message}`);
        vscode.window.showErrorMessage(`XHermes bağlantı hatası: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.disconnect', () => {
      client.disconnect();
      vscode.window.showInformationMessage('XHermes bağlantısı kesildi.');
    }),

    vscode.commands.registerCommand('xhermes.refresh', async () => {
      if (client.getState() !== 'connected') {
        vscode.window.showWarningMessage('Önce XHermes sunucusuna bağlanın.');
        return;
      }
      try {
        const res = await client.request<{ devices: DeviceSummary[] }>('devices.list');
        devicesProvider.update(res?.devices ?? [], selectedDeviceId);
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Yenileme hatası: ${err.message}`);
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
        vscode.window.showWarningMessage('Önce bağlı bir Android cihaz seçin.');
        return;
      }
      const name = await vscode.window.showInputBox({ prompt: 'Yeni script adı' });
      if (!name?.trim()) return;

      const typePick = await vscode.window.showQuickPick(
        [
          { label: 'Pre-Script (Orijinal bundle öncesi)', value: 'pre' as const },
          { label: 'Post-Script (Orijinal bundle sonrası)', value: 'post' as const },
        ],
        { placeHolder: 'Script tipini seçin' },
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
        vscode.window.showErrorMessage(`Script oluşturulamadı: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.deleteScript', async (item: ScriptTreeItem) => {
      if (!item?.script) return;
      const confirm = await vscode.window.showWarningMessage(
        `'${item.script.name}' scripti cihazdan kalıcı olarak silinsin mi?`,
        { modal: true },
        'Sil',
      );
      if (confirm !== 'Sil') return;
      try {
        await client.request('scripts.delete', {
          deviceId: item.deviceId,
          id: item.script.id,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Script silinemedi: ${err.message}`);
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
        vscode.window.showErrorMessage(`Hedef uygulama güncellenemedi: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.uploadLibrary', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce sunucuya bağlanıp bağlı bir Android cihaz seçin.');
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
        prompt: 'Kütüphane görünen adı (opsiyonel — boş bırakılırsa dosya adı kullanılır)',
        placeHolder: fileName,
        value: '',
        ignoreFocusOut: true,
      });
      if (customNameInput === undefined) return;
      const displayName = customNameInput.trim() || fileName;

      const stagePick = await vscode.window.showQuickPick(
        [
          { label: 'before_bundle (Önerilen - Hermes/JSI öncesi)', value: 'before_bundle' as LibraryLoadStage },
          { label: 'early (Application.attach sonrası, SoLoader öncesi)', value: 'early' as LibraryLoadStage },
          { label: 'after_bundle (JS bundle yüklendikten sonra)', value: 'after_bundle' as LibraryLoadStage },
        ],
        {
          placeHolder: `${displayName} için yükleme aşamasını seçin`,
          ignoreFocusOut: true,
        },
      );
      if (!stagePick) return;

      const abiPick = await vscode.window.showQuickPick(
        [
          { label: 'any (Otomatik / Tüm ABI)', value: 'any' as LibraryAbi },
          { label: 'arm64-v8a', value: 'arm64-v8a' as LibraryAbi },
          { label: 'armeabi-v7a', value: 'armeabi-v7a' as LibraryAbi },
          { label: 'x86_64', value: 'x86_64' as LibraryAbi },
          { label: 'x86', value: 'x86' as LibraryAbi },
        ],
        {
          placeHolder: 'Hedef ABI seçin',
          ignoreFocusOut: true,
        },
      );
      if (!abiPick) return;

      const hermesExportHint = await vscode.window.showInputBox({
        prompt: 'Hermes globalThis/NativeModule export adı (opsiyonel, boş bırakılabilir)',
        placeHolder: 'örn: MyNativePlugin',
        ignoreFocusOut: true,
      });
      if (hermesExportHint === undefined) return;

      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `XHermes: '${displayName}' cihaza yükleniyor...`,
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

            output.appendLine(`[Upload] Başlatıldı: ${displayName} (${fileName}, ${(rawBytes.byteLength / 1024).toFixed(1)} KB) -> ${targetDeviceId}`);
            await client.request(
              'libs.upload',
              {
                deviceId: targetDeviceId,
                lib,
                base64Data,
              },
              60000,
            );
            output.appendLine(`[Upload] Tamamlandı: ${displayName}`);
          },
        );
        vscode.window.showInformationMessage(`'${displayName}' cihaza yüklendi (${stagePick.value}).`);
        await refreshSelectedDeviceData();
      } catch (err: any) {
        output.appendLine(`[Upload Error] ${err?.message || err}`);
        vscode.window.showErrorMessage(`.so yüklenemedi: ${err?.message || err}`);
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
        vscode.window.showErrorMessage(`Kütüphane güncellenemedi: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.deleteLibrary', async (item: LibraryTreeItem) => {
      if (!item?.lib) return;
      const confirm = await vscode.window.showWarningMessage(
        `'${item.lib.name}' kütüphanesi cihazdan silinsin mi?`,
        { modal: true },
        'Sil',
      );
      if (confirm !== 'Sil') return;
      try {
        await client.request('libs.delete', {
          deviceId: item.deviceId,
          id: item.lib.id,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Kütüphane silinemedi: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.packAndInstallBundle', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce sunucuya bağlanıp bağlı bir Android cihaz seçin.');
        return;
      }
      selectedDeviceId = targetDeviceId;

      let folderPath: string | null = null;
      const wsFolders = vscode.workspace.workspaceFolders || [];
      const wsWithManifest = wsFolders.find((f) => fs.existsSync(path.join(f.uri.fsPath, 'manifest.json')));
      if (wsWithManifest) {
        const pick = await vscode.window.showQuickPick(
          [
            { label: `$(folder) Çalışma Alanını Paketle: ${wsWithManifest.name}`, value: wsWithManifest.uri.fsPath },
            { label: '$(file-directory) Başka Klasör Seç...', value: '__pick__' },
          ],
          { placeHolder: 'Paketlenecek .xhermes modül klasörünü seçin' },
        );
        if (!pick) return;
        folderPath = pick.value === '__pick__' ? null : pick.value;
      }

      if (!folderPath) {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: false,
          canSelectFolders: true,
          openLabel: 'Paketle ve Cihaza Kur',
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
            title: `XHermes: '${manifest.name}' v${manifest.version} paketlenip kuruluyor...`,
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
          `[Pack & Install] '${manifest.name}' v${manifest.version} (${fileCount} dosya, ${(zipBuffer.length / 1024).toFixed(1)} KB) -> ${targetDeviceId}`,
        );
        await refreshSelectedDeviceData();
        const saveChoice = await vscode.window.showInformationMessage(
          `Modül paketlenip kuruldu: ${manifest.name} v${manifest.version}`,
          '.xhermes Dosyasını Kaydet',
        );
        if (saveChoice === '.xhermes Dosyasını Kaydet') {
          const saveUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(path.join(path.dirname(folderPath), `${manifest.id}-v${manifest.version}.xhermes`)),
            filters: { 'XHermes Bundle': ['xhermes', 'zip'] },
          });
          if (saveUri) {
            await vscode.workspace.fs.writeFile(saveUri, zipBuffer);
            vscode.window.showInformationMessage(`Kaydedildi: ${saveUri.fsPath}`);
          }
        }
      } catch (err: any) {
        output.appendLine(`[Pack & Install Error] ${err?.message || err}`);
        vscode.window.showErrorMessage(`Paketleme/Kurulum hatası: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.installBundle', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce sunucuya bağlanıp bağlı bir Android cihaz seçin.');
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
            `Geçersiz paket türü: '${fileName}' geçerli bir ZIP (.zip / .xhermes) arşivi değil.`,
          );
          return;
        }

        const base64Data = Buffer.from(rawBytes).toString('base64');
        let installedName = fileName;
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `XHermes: '${fileName}' paketi cihaza kuruluyor...`,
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
        output.appendLine(`[Bundle] Kuruldu: ${installedName} -> ${targetDeviceId}`);
        vscode.window.showInformationMessage(`Modül kuruldu: ${installedName}`);
        await refreshSelectedDeviceData();
      } catch (err: any) {
        output.appendLine(`[Bundle Error] ${err?.message || err}`);
        vscode.window.showErrorMessage(`Paket kurulamadı: ${err?.message || err}`);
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
        vscode.window.showErrorMessage(`Modül güncellenemedi: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.deleteBundle', async (item: BundleTreeItem) => {
      if (!item?.bundle) return;
      const confirm = await vscode.window.showWarningMessage(
        `'${item.bundle.name}' modülü kaldırılsın mı?`,
        { modal: true },
        'Kaldır',
      );
      if (confirm !== 'Kaldır') return;
      try {
        await client.request('bundles.delete', {
          deviceId: item.deviceId,
          id: item.bundle.id,
        });
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Modül kaldırılamadı: ${err.message}`);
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
        vscode.window.showWarningMessage('Önce sunucuya bağlanıp bağlı bir Android cihaz seçin.');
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
        vscode.window.showWarningMessage('Önce bağlı bir Android cihaz seçin.');
        return;
      }
      let pkg = item?.config?.targetPackage;
      if (!pkg) {
        const listRes = await client.invokeDevice<{ configs: PackageConfig[] }>(targetDeviceId, 'configs.list');
        const cfgs = listRes.configs ?? [];
        if (cfgs.length === 0) {
          vscode.window.showWarningMessage('Cihazda kayıtlı hedef uygulama bulunamadı.');
          return;
        }
        const pick = await vscode.window.showQuickPick(
          cfgs.map((c) => ({ label: c.targetPackage, description: c.enabled ? 'Aktif' : 'Pasif' })),
          { placeHolder: 'Hermes REPL için çalışan hedef uygulamayı seçin' },
        );
        if (!pick) return;
        pkg = pick.label;
      }

      const activeEditor = vscode.window.activeTextEditor;
      const selectedText = activeEditor && !activeEditor.selection.isEmpty
        ? activeEditor.document.getText(activeEditor.selection)
        : '';

      const code = await vscode.window.showInputBox({
        prompt: `${pkg} Hermes çalışma zamanında çalıştırılacak JS ifadesi`,
        value: selectedText || 'globalThis.__XHermes.version',
        placeHolder: 'globalThis.__XHermes',
      });
      if (!code || !code.trim()) return;

      try {
        output.show(true);
        output.appendLine(`[REPL > ${pkg}] ${code}`);
        const res = await client.invokeDevice<{ ok: boolean; value: string; error?: string | null; durationMs?: number }>(
          targetDeviceId,
          'repl.eval',
          { packageName: pkg, code, timeoutMs: 12000 },
        );
        if (res.ok) {
          output.appendLine(`[REPL <= ${pkg} (${res.durationMs ?? 0}ms)]\n${res.value}`);
        } else {
          output.appendLine(`[REPL ERR ${pkg}] ${res.error || 'Evaluation failed'}`);
          vscode.window.showErrorMessage(`Hermes REPL hatası: ${res.error || 'Bilinmeyen hata'}`);
        }
      } catch (err: any) {
        output.appendLine(`[REPL ERR ${pkg}] ${err?.message || String(err)}`);
        vscode.window.showErrorMessage(`Hermes REPL başarısız: ${err?.message || String(err)}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.restartApp', async (item?: ConfigTreeItem) => {
      const targetDeviceId = item?.deviceId ?? selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce bağlı bir Android cihaz seçin.');
        return;
      }
      let pkg = item?.config?.targetPackage;
      if (!pkg) {
        if (latestConfigs.length === 0) {
          vscode.window.showWarningMessage('Yeniden başlatılacak kayıtlı hedef uygulama yok.');
          return;
        }
        const picked = await vscode.window.showQuickPick(
          latestConfigs.map((c) => ({
            label: c.targetPackage,
            description: c.enabled ? 'Aktif' : 'Pasif',
          })),
          { placeHolder: 'Yeniden başlatılacak hedef uygulamayı seçin' },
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
          `Uygulama yeniden başlatıldı: ${pkg}${res?.usedRoot ? ' (root)' : ''}`,
        );
      } catch (err: any) {
        const msg = String(err?.message || err);
        vscode.window.showErrorMessage(
          msg.includes('Method not found')
            ? 'Uzaktan yeniden başlatma için cihazda XHermes Android v1.4.0+ kurulu olmalıdır.'
            : `Yeniden başlatma hatası: ${msg}`,
        );
      }
    }),

    vscode.commands.registerCommand('xhermes.toggleLogStream', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce bağlı bir Android cihaz seçin.');
        return;
      }
      try {
        if (logStreaming) {
          await client.request('logs.stop', { deviceId: targetDeviceId });
          logStreaming = false;
          vscode.window.showInformationMessage('Canlı cihaz log akışı durduruldu.');
        } else {
          await client.request('logs.start', { deviceId: targetDeviceId });
          logStreaming = true;
          deviceLogsOutput.show(true);
          vscode.window.showInformationMessage('Canlı cihaz log akışı başlatıldı (XHermes Device Logs).');
        }
      } catch (err: any) {
        const msg = String(err?.message || err);
        vscode.window.showErrorMessage(
          msg.includes('Method not found')
            ? 'Canlı log akışı için cihazda XHermes Android v1.4.0+ kurulu olmalıdır.'
            : `Log akışı hatası: ${msg}`,
        );
      }
    }),

    vscode.commands.registerCommand('xhermes.exportBackup', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce bağlı bir Android cihaz seçin.');
        return;
      }
      try {
        const res = await client.request<{ backup: Record<string, unknown> }>('backup.export', {
          deviceId: targetDeviceId,
        });
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(`xhermes-backup-${targetDeviceId}.json`),
          filters: { JSON: ['json'] },
          saveLabel: 'Yedeği Kaydet',
        });
        if (!saveUri) return;
        const data = Buffer.from(JSON.stringify(res.backup || res, null, 2), 'utf8');
        await vscode.workspace.fs.writeFile(saveUri, data);
        vscode.window.showInformationMessage(`XHermes yedeği kaydedildi: ${saveUri.fsPath}`);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Yedekleme hatası: ${err?.message || err}`);
      }
    }),

    vscode.commands.registerCommand('xhermes.importBackup', async () => {
      const targetDeviceId = selectedDeviceId ?? client.getDevices()[0]?.deviceId ?? null;
      if (!targetDeviceId) {
        vscode.window.showWarningMessage('Önce bağlı bir Android cihaz seçin.');
        return;
      }
      const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { JSON: ['json'] },
        openLabel: 'Yedek Seç ve Geri Yükle',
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
          `Yedek geri yüklendi (${res.configsCount} uygulama, ${res.scriptsCount} betik).`,
        );
        await refreshSelectedDeviceData();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Geri yükleme hatası: ${err?.message || err}`);
      }
    }),
  );

  context.subscriptions.push({ dispose: () => client.disconnect() });
}

export function deactivate(): void {}
