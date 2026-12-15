import type {
  DeviceSummary,
  DynamicLibrary,
  InstalledBundle,
  ModuleStatus,
  PackageConfig,
  SavedScript,
  XhmpClient,
} from '../protocol/xhmpClient';

export interface DeviceSnapshot {
  deviceId: string | null;
  status: ModuleStatus | null;
  scripts: SavedScript[];
  configs: PackageConfig[];
  libs: DynamicLibrary[];
  deviceAbi: string;
  bundles: InstalledBundle[];
  hookedPackages: string[];
}

export class DeviceSessionStore {
  private selectedDeviceId: string | null = null;
  private refreshSeq = 0;
  private snapshot: DeviceSnapshot = {
    deviceId: null,
    status: null,
    scripts: [],
    configs: [],
    libs: [],
    deviceAbi: '',
    bundles: [],
    hookedPackages: [],
  };

  constructor(
    private readonly client: XhmpClient,
    private readonly onSnapshotChanged: (snap: DeviceSnapshot) => void,
  ) {}

  public getSelectedDeviceId(): string | null {
    return this.selectedDeviceId;
  }

  public getSnapshot(): DeviceSnapshot {
    return this.snapshot;
  }

  public selectDevice(deviceId: string | null): void {
    this.selectedDeviceId = deviceId;
  }

  public reconcileDevices(devices: DeviceSummary[]): string | null {
    if (this.selectedDeviceId && devices.some((d) => d.deviceId === this.selectedDeviceId)) {
      return this.selectedDeviceId;
    }
    this.selectedDeviceId = devices[0]?.deviceId ?? null;
    if (!this.selectedDeviceId) {
      this.clear();
    }
    return this.selectedDeviceId;
  }

  public clear(): void {
    this.refreshSeq++;
    this.snapshot = {
      deviceId: null,
      status: null,
      scripts: [],
      configs: [],
      libs: [],
      deviceAbi: '',
      bundles: [],
      hookedPackages: [],
    };
    this.onSnapshotChanged(this.snapshot);
  }

  /**
   * Single-flight sequence-guarded refresh so out-of-order responses after switching
   * devices can never overwrite the newly selected device's state.
   */
  public async refreshSelected(): Promise<DeviceSnapshot> {
    const targetId = this.selectedDeviceId;
    const seq = ++this.refreshSeq;

    if (!targetId || this.client.getState() !== 'connected') {
      this.clear();
      return this.snapshot;
    }

    const [status, scriptsRes, configsRes, libsRes, bundlesRes, hookedRes] = await Promise.all([
      this.client.getStatus(targetId).catch(() => null),
      this.client.listScripts(targetId).catch(() => ({ scripts: [] })),
      this.client.request<{ configs: PackageConfig[] }>('configs.list', { deviceId: targetId }).catch(() => ({ configs: [] })),
      this.client.listLibraries(targetId).catch(() => ({ libs: [], deviceAbi: '' })),
      this.client.listBundles(targetId).catch(() => ({ bundles: [] })),
      this.client.request<{ hooked: Array<string | { packageName: string }> }>('apps.hooked', { deviceId: targetId }).catch(() => ({ hooked: [] })),
    ]);

    if (seq !== this.refreshSeq || targetId !== this.selectedDeviceId) {
      return this.snapshot;
    }

    this.snapshot = {
      deviceId: targetId,
      status,
      scripts: scriptsRes.scripts ?? [],
      configs: configsRes.configs ?? [],
      libs: libsRes.libs ?? [],
      deviceAbi: libsRes.deviceAbi ?? '',
      bundles: bundlesRes.bundles ?? [],
      hookedPackages: (hookedRes.hooked ?? []).map((h) => (typeof h === 'string' ? h : h.packageName)),
    };
    this.onSnapshotChanged(this.snapshot);
    return this.snapshot;
  }
}
