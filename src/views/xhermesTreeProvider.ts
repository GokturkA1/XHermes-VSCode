import * as vscode from 'vscode';
import { DeviceSummary, DynamicLibrary, InstalledBundle, PackageConfig, SavedScript } from '../protocol/xhmpClient';

abstract class BaseTreeProvider<T extends vscode.TreeItem>
  implements vscode.TreeDataProvider<T>, vscode.Disposable
{
  protected readonly emitter = new vscode.EventEmitter<T | undefined>();
  public readonly onDidChangeTreeData = this.emitter.event;

  getTreeItem(element: T): vscode.TreeItem {
    return element;
  }

  abstract getChildren(): T[];

  public dispose(): void {
    this.emitter.dispose();
  }
}

export class DeviceTreeItem extends vscode.TreeItem {
  constructor(public readonly device: DeviceSummary, isSelected: boolean) {
    super(device.deviceName, vscode.TreeItemCollapsibleState.None);
    this.description = `${isSelected ? '★ Selected • ' : ''}v${device.appVersion}`;
    this.tooltip = `ID: ${device.deviceId}\nPlatform: ${device.platform}\nCapabilities: ${device.capabilities.join(', ')}`;
    this.iconPath = new vscode.ThemeIcon(isSelected ? 'device-mobile' : 'vm-outline');
    this.command = {
      command: 'xhermes.selectDevice',
      title: 'Select Device',
      arguments: [device.deviceId],
    };
  }
}

export class ScriptTreeItem extends vscode.TreeItem {
  constructor(public readonly deviceId: string, public readonly script: SavedScript) {
    super(script.name, vscode.TreeItemCollapsibleState.None);
    this.description = script.type === 'pre' ? 'Pre-Script' : 'Post-Script';
    this.tooltip = `${script.name} (${script.id})`;
    this.contextValue = script.id.startsWith('default-') ? 'defaultScript' : 'customScript';
    this.iconPath = new vscode.ThemeIcon(script.type === 'pre' ? 'symbol-event' : 'file-code');
    this.command = {
      command: 'xhermes.openScript',
      title: 'Open Script',
      arguments: [this],
    };
  }
}

export class ConfigTreeItem extends vscode.TreeItem {
  constructor(
    public readonly deviceId: string,
    public readonly config: PackageConfig,
    isHooked = false,
  ) {
    const pkg = config.targetPackage || config.packageName || config.id;
    super(pkg, vscode.TreeItemCollapsibleState.None);
    const flags: string[] = [config.enabled ? 'Active' : 'Inactive'];
    if (isHooked) flags.push('Hooked');
    if (config.blockOriginalBundle) flags.push('Block');
    if (config.injectWebView) flags.push('WebView');
    if (config.hollowProcess) flags.push('Hollow');
    if (config.fridaGadget?.enabled) flags.push('Frida');

    this.description = flags.join(' • ');
    this.contextValue = 'targetConfig';
    this.iconPath = new vscode.ThemeIcon(config.enabled ? 'check' : 'circle-slash');
    this.command = {
      command: 'xhermes.openAppsManager',
      title: 'Inspect Target App',
      arguments: [this],
    };
  }
}

export class LibraryTreeItem extends vscode.TreeItem {
  constructor(public readonly deviceId: string, public readonly lib: DynamicLibrary) {
    super(lib.name, vscode.TreeItemCollapsibleState.None);
    const sizeLabel = lib.sizeBytes ? `${(lib.sizeBytes / 1024).toFixed(1)} KB` : '';
    this.description = [
      lib.enabled ? 'Active' : 'Inactive',
      lib.loadStage,
      `ABI:${lib.abi}`,
      sizeLabel,
    ]
      .filter(Boolean)
      .join(' • ');
    this.tooltip = `${lib.name} (${lib.fileName})\nStage: ${lib.loadStage}\nABI: ${lib.abi}${
      lib.hermesExportHint ? `\nHermes Export: ${lib.hermesExportHint}` : ''
    }`;
    this.contextValue = 'dynamicLibrary';
    this.iconPath = new vscode.ThemeIcon(lib.enabled ? 'library' : 'circle-slash');
    this.command = {
      command: 'xhermes.inspectLibrary',
      title: 'Inspect Library',
      arguments: [this],
    };
  }
}

export class BundleTreeItem extends vscode.TreeItem {
  constructor(public readonly deviceId: string, public readonly bundle: InstalledBundle) {
    super(bundle.name, vscode.TreeItemCollapsibleState.None);
    this.description = `${bundle.enabled ? 'Active' : 'Inactive'} • v${bundle.version} • ${bundle.targetPackage}`;
    this.tooltip = `${bundle.name} v${bundle.version}\nID: ${bundle.id}\nTarget: ${bundle.targetPackage}${
      bundle.description ? `\n${bundle.description}` : ''
    }`;
    this.contextValue = 'bundleModule';
    this.iconPath = new vscode.ThemeIcon(bundle.enabled ? 'package' : 'circle-slash');
    this.command = {
      command: 'xhermes.inspectBundle',
      title: 'Inspect Bundle',
      arguments: [this],
    };
  }
}

export class DevicesTreeProvider extends BaseTreeProvider<DeviceTreeItem> {
  private devices: DeviceSummary[] = [];
  private selectedDeviceId: string | null = null;

  public update(devices: DeviceSummary[], selectedDeviceId: string | null): void {
    this.devices = devices;
    this.selectedDeviceId = selectedDeviceId;
    this.emitter.fire(undefined);
  }

  getChildren(): DeviceTreeItem[] {
    return this.devices.map((d) => new DeviceTreeItem(d, d.deviceId === this.selectedDeviceId));
  }
}

export class ScriptsTreeProvider extends BaseTreeProvider<ScriptTreeItem> {
  private deviceId: string | null = null;
  private scripts: SavedScript[] = [];

  public update(deviceId: string | null, scripts: SavedScript[]): void {
    this.deviceId = deviceId;
    this.scripts = scripts;
    this.emitter.fire(undefined);
  }

  getChildren(): ScriptTreeItem[] {
    if (!this.deviceId) return [];
    return this.scripts.map((sc) => new ScriptTreeItem(this.deviceId!, sc));
  }
}

export class LibrariesTreeProvider extends BaseTreeProvider<LibraryTreeItem> {
  private deviceId: string | null = null;
  private libs: DynamicLibrary[] = [];

  public update(deviceId: string | null, libs: DynamicLibrary[]): void {
    this.deviceId = deviceId;
    this.libs = libs;
    this.emitter.fire(undefined);
  }

  getChildren(): LibraryTreeItem[] {
    if (!this.deviceId) return [];
    return this.libs.map((l) => new LibraryTreeItem(this.deviceId!, l));
  }
}

export class BundlesTreeProvider extends BaseTreeProvider<BundleTreeItem> {
  private deviceId: string | null = null;
  private bundles: InstalledBundle[] = [];

  public update(deviceId: string | null, bundles: InstalledBundle[]): void {
    this.deviceId = deviceId;
    this.bundles = bundles;
    this.emitter.fire(undefined);
  }

  getChildren(): BundleTreeItem[] {
    if (!this.deviceId) return [];
    return this.bundles.map((b) => new BundleTreeItem(this.deviceId!, b));
  }
}

export class ConfigsTreeProvider extends BaseTreeProvider<ConfigTreeItem> {
  private deviceId: string | null = null;
  private configs: PackageConfig[] = [];
  private hooked = new Set<string>();

  public update(deviceId: string | null, configs: PackageConfig[], hookedPackages: string[] = []): void {
    this.deviceId = deviceId;
    this.configs = configs;
    this.hooked = new Set(hookedPackages);
    this.emitter.fire(undefined);
  }

  getChildren(): ConfigTreeItem[] {
    if (!this.deviceId) return [];
    return this.configs.map((c) => {
      const pkg = c.targetPackage || c.packageName || '';
      return new ConfigTreeItem(this.deviceId!, c, this.hooked.has(pkg));
    });
  }
}
