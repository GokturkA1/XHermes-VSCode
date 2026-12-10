import * as vscode from 'vscode';
import { DeviceSummary, PackageConfig, SavedScript } from '../protocol/xhmpClient';

export class DeviceTreeItem extends vscode.TreeItem {
  constructor(public readonly device: DeviceSummary, isSelected: boolean) {
    super(device.deviceName, vscode.TreeItemCollapsibleState.None);
    this.description = `${isSelected ? '★ Seçili • ' : ''}v${device.appVersion}`;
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
  constructor(public readonly deviceId: string, public readonly config: PackageConfig) {
    super(config.targetPackage, vscode.TreeItemCollapsibleState.None);
    const flags: string[] = [];
    if (config.enabled) flags.push('Aktif');
    else flags.push('Pasif');
    if (config.blockOriginalBundle) flags.push('Block');
    if (config.injectWebView) flags.push('WebView');
    if (config.hollowProcess) flags.push('Hollow');

    this.description = flags.join(' • ');
    this.contextValue = 'targetConfig';
    this.iconPath = new vscode.ThemeIcon(config.enabled ? 'check' : 'circle-slash');
    this.command = {
      command: 'xhermes.toggleConfigEnabled',
      title: 'Toggle Enabled',
      arguments: [this],
    };
  }
}

export class DevicesTreeProvider implements vscode.TreeDataProvider<DeviceTreeItem> {
  private readonly emitter = new vscode.EventEmitter<DeviceTreeItem | undefined>();
  public readonly onDidChangeTreeData = this.emitter.event;

  private devices: DeviceSummary[] = [];
  private selectedDeviceId: string | null = null;

  public update(devices: DeviceSummary[], selectedDeviceId: string | null): void {
    this.devices = devices;
    this.selectedDeviceId = selectedDeviceId;
    this.emitter.fire(undefined);
  }

  getTreeItem(element: DeviceTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): DeviceTreeItem[] {
    return this.devices.map((d) => new DeviceTreeItem(d, d.deviceId === this.selectedDeviceId));
  }
}

export class ScriptsTreeProvider implements vscode.TreeDataProvider<ScriptTreeItem> {
  private readonly emitter = new vscode.EventEmitter<ScriptTreeItem | undefined>();
  public readonly onDidChangeTreeData = this.emitter.event;

  private deviceId: string | null = null;
  private scripts: SavedScript[] = [];

  public update(deviceId: string | null, scripts: SavedScript[]): void {
    this.deviceId = deviceId;
    this.scripts = scripts;
    this.emitter.fire(undefined);
  }

  getTreeItem(element: ScriptTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): ScriptTreeItem[] {
    if (!this.deviceId) return [];
    return this.scripts.map((sc) => new ScriptTreeItem(this.deviceId!, sc));
  }
}

export class ConfigsTreeProvider implements vscode.TreeDataProvider<ConfigTreeItem> {
  private readonly emitter = new vscode.EventEmitter<ConfigTreeItem | undefined>();
  public readonly onDidChangeTreeData = this.emitter.event;

  private deviceId: string | null = null;
  private configs: PackageConfig[] = [];

  public update(deviceId: string | null, configs: PackageConfig[]): void {
    this.deviceId = deviceId;
    this.configs = configs;
    this.emitter.fire(undefined);
  }

  getTreeItem(element: ConfigTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): ConfigTreeItem[] {
    if (!this.deviceId) return [];
    return this.configs.map((c) => new ConfigTreeItem(this.deviceId!, c));
  }
}
