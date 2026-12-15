import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type {
  ConnectionState,
  DeviceSummary,
  DynamicLibrary,
  FridaGadgetConfig,
  FridaStatus,
  InstalledAppInfo,
  InstalledBundle,
  LogEntry,
  ModuleStatus,
  PackageConfig,
  SavedScript,
} from './xhmpTypes';

export * from './xhmpTypes';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const CLIENT_CAPABILITIES = [
  'scripts.crud',
  'configs.crud',
  'libs.crud',
  'libs.symbols',
  'bundles.crud',
  'apps.list',
  'apps.restart',
  'apps.forceStop',
  'logs.subscribe',
  'repl.eval',
  'frida.control',
  'backup.export',
  'backup.import',
  'status.read',
] as const;

export class XhmpClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private reqSeq = 1;
  private readonly pending = new Map<string, PendingCall>();
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private manualDisconnect = false;
  private lastServerUrl = '';
  private lastToken = '';
  private state: ConnectionState = 'disconnected';
  private devices: DeviceSummary[] = [];
  private readonly autoReconnect: boolean;
  private readonly clientVersion: string;

  constructor(options: { autoReconnect?: boolean; clientVersion?: string } = {}) {
    super();
    this.autoReconnect = options.autoReconnect ?? false;
    this.clientVersion = options.clientVersion ?? '1.7.0';
  }

  public getState(): ConnectionState {
    return this.state;
  }

  public getDevices(): DeviceSummary[] {
    return [...this.devices];
  }

  public setDevices(next: DeviceSummary[]): void {
    this.devices = [...next];
    this.emit('devicesChanged', this.getDevices());
  }

  public async connect(serverUrl: string, token: string): Promise<DeviceSummary[]> {
    this.manualDisconnect = false;
    this.clearReconnectTimer();
    this.lastServerUrl = serverUrl;
    this.lastToken = token;

    this.closeCurrentSocket();
    this.setState('connecting');

    const wsUrl = this.normalizeClientWsUrl(serverUrl);

    return new Promise<DeviceSummary[]>((resolve, reject) => {
      let settled = false;
      const settleResolve = (devs: DeviceSummary[]) => {
        if (!settled) {
          settled = true;
          resolve(devs);
        }
      };
      const settleReject = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const ws = new WebSocket(wsUrl, {
        perMessageDeflate: false,
        headers: {
          'ngrok-skip-browser-warning': 'true',
          'User-Agent': `XHermes-VSCode/${this.clientVersion}`,
        },
      });
      this.ws = ws;

      ws.once('open', async () => {
        if (this.ws !== ws) return;
        try {
          const helloRes = await this.request<{ devices?: DeviceSummary[] }>('session.hello', {
            protocolVersion: '1.0',
            role: 'client',
            clientName: 'XHermes-VSCode',
            capabilities: [...CLIENT_CAPABILITIES],
            auth: { token },
          });
          if (this.ws !== ws) return;
          this.reconnectAttempts = 0;
          this.devices = Array.isArray(helloRes?.devices) ? helloRes.devices : [];
          this.setState('connected');
          this.startPing();
          this.emit('devicesChanged', this.getDevices());
          settleResolve(this.getDevices());
        } catch (err: unknown) {
          const error = err instanceof Error ? err : new Error(String(err));
          if (this.ws === ws) {
            this.closeCurrentSocket();
            this.setState('disconnected');
          }
          settleReject(error);
        }
      });

      ws.on('message', (raw) => {
        if (this.ws !== ws) return;
        this.handleMessage(raw.toString('utf8'));
      });

      ws.on('close', (code, reasonBuf) => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.cleanupPendingAndPing();
        this.devices = [];
        this.setState('disconnected');
        this.emit('devicesChanged', []);
        const reason = reasonBuf?.toString('utf8') || `Connection closed (${code})`;
        settleReject(new Error(reason));

        if (!this.manualDisconnect && this.autoReconnect && code !== 4001 && code !== 4002) {
          this.scheduleReconnect();
        }
      });

      ws.on('error', (err) => {
        if (this.ws !== ws) return;
        this.emit('log', `WebSocket error: ${err.message}`);
        settleReject(err);
      });
    });
  }

  public disconnect(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.closeCurrentSocket();
    this.devices = [];
    this.setState('disconnected');
    this.emit('devicesChanged', []);
  }

  public request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15000,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Not connected to XHermes server.'));
        return;
      }

      const id = `vsc-${this.reqSeq++}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (err: unknown) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  // Typed convenience wrappers for full XHMP v1 parity
  public getStatus(deviceId: string): Promise<ModuleStatus> {
    return this.request<ModuleStatus>('status.read', { deviceId });
  }

  public getDeviceInfo(deviceId: string): Promise<{ device: DeviceSummary }> {
    return this.request<{ device: DeviceSummary }>('devices.info', { deviceId });
  }

  public getConfig(deviceId: string, id: string): Promise<{ config: PackageConfig }> {
    return this.request<{ config: PackageConfig }>('configs.get', { deviceId, id });
  }

  public getRecentLogs(deviceId: string, limit = 100): Promise<{ logs: LogEntry[] }> {
    return this.request<{ logs: LogEntry[] }>('logs.recent', { deviceId, limit });
  }

  public forceStopApp(deviceId: string, packageName: string): Promise<{ ok: boolean; message?: string }> {
    return this.request<{ ok: boolean; message?: string }>('apps.forceStop', { deviceId, packageName });
  }

  public getFridaStatus(deviceId: string): Promise<FridaStatus> {
    return this.request<FridaStatus>('frida.status', { deviceId });
  }

  public configureFrida(
    deviceId: string,
    packageName: string,
    config: FridaGadgetConfig,
  ): Promise<{ ok: boolean; config?: PackageConfig }> {
    return this.request<{ ok: boolean; config?: PackageConfig }>('frida.configure', {
      deviceId,
      packageName,
      config,
    });
  }

  public listApps(deviceId: string): Promise<{ apps: InstalledAppInfo[] }> {
    return this.request<{ apps: InstalledAppInfo[] }>('apps.list', { deviceId }, 25000);
  }

  public listScripts(deviceId: string): Promise<{ scripts: SavedScript[] }> {
    return this.request<{ scripts: SavedScript[] }>('scripts.list', { deviceId });
  }

  public listLibraries(deviceId: string): Promise<{ libs: DynamicLibrary[]; deviceAbi?: string }> {
    return this.request<{ libs: DynamicLibrary[]; deviceAbi?: string }>('libs.list', { deviceId });
  }

  public listBundles(deviceId: string): Promise<{ bundles: InstalledBundle[] }> {
    return this.request<{ bundles: InstalledBundle[] }>('bundles.list', { deviceId });
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.id !== undefined && msg.id !== null) {
      const key = String(msg.id);
      if (this.pending.has(key)) {
        const p = this.pending.get(key)!;
        clearTimeout(p.timer);
        this.pending.delete(key);
        const errObj = msg.error as { code?: number; message?: string } | undefined;
        if (errObj) {
          p.reject(new Error(`${errObj.message ?? 'RPC Error'} (${errObj.code ?? -1})`));
        } else {
          p.resolve(msg.result);
        }
        return;
      }
    }

    if (typeof msg.method !== 'string') return;
    const params =
      msg.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : {};

    switch (msg.method) {
      case 'devices.connected': {
        const dev = params.device as DeviceSummary | undefined;
        if (dev) {
          this.devices = this.devices.filter((d) => d.deviceId !== dev.deviceId).concat(dev);
          this.emit('devicesChanged', this.getDevices());
          this.emit('log', `Device connected: ${dev.deviceName} (${dev.deviceId})`);
        }
        break;
      }
      case 'devices.disconnected': {
        const deviceId = typeof params.deviceId === 'string' ? params.deviceId : '';
        if (deviceId) {
          this.devices = this.devices.filter((d) => d.deviceId !== deviceId);
          this.emit('deviceDisconnected', deviceId);
          this.emit('devicesChanged', this.getDevices());
          this.emit('log', `Device disconnected: ${deviceId}`);
        }
        break;
      }
      case 'scripts.changed':
        this.emit('scriptsChanged', params.deviceId);
        break;
      case 'configs.changed':
        this.emit('configsChanged', params.deviceId);
        break;
      case 'libs.changed':
        this.emit('libsChanged', params.deviceId);
        break;
      case 'bundles.changed':
        this.emit('bundlesChanged', params.deviceId);
        break;
      case 'apps.hookedChanged':
        this.emit('hookedChanged', params.deviceId, params.hooked);
        break;
      case 'logs.entry':
        // Dedicated channel only — do NOT flood the main extension log channel
        this.emit('logEntry', params as LogEntry);
        break;
      default:
        break;
    }
  }

  private startPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.request('session.ping', {}, 5000).catch(() => {});
      }
    }, 25000);
    this.pingTimer.unref?.();
  }

  private closeCurrentSocket(): void {
    this.cleanupPendingAndPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000, 'Client disconnect');
      } catch {
        // ignore
      }
    }
  }

  private cleanupPendingAndPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error('Connection closed'));
      this.pending.delete(id);
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(30_000, 1500 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts++;
    this.emit('log', `Reconnecting in ${Math.round(delay / 1000)}s...`);
    this.reconnectTimer = setTimeout(() => {
      if (this.manualDisconnect || !this.lastServerUrl || !this.lastToken) return;
      this.connect(this.lastServerUrl, this.lastToken).catch(() => {});
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    this.emit('stateChanged', next);
  }

  public normalizeClientWsUrl(input: string): string {
    let url = input.trim();
    const qIdx = url.search(/[?#]/);
    if (qIdx !== -1) {
      url = url.slice(0, qIdx).trim();
    }

    const lower = url.toLowerCase();
    if (lower.startsWith('http://')) {
      url = 'ws://' + url.slice(7);
    } else if (lower.startsWith('https://')) {
      url = 'wss://' + url.slice(8);
    } else if (lower.startsWith('ws://')) {
      url = 'ws://' + url.slice(5);
    } else if (lower.startsWith('wss://')) {
      url = 'wss://' + url.slice(6);
    } else {
      const hostOnly = url.split('/')[0].toLowerCase();
      const isHttpsTunnel =
        hostOnly.endsWith(':443') ||
        /\.(ngrok-free\.app|ngrok-free\.dev|ngrok\.io|ngrok\.app|trycloudflare\.com|loca\.lt|serveo\.net|pinggy\.link)$/.test(
          hostOnly.replace(/:\d+$/, ''),
        );
      url = (isHttpsTunnel ? 'wss://' : 'ws://') + url;
    }

    url = url.replace(/\/+$/, '');
    if (!url.endsWith('/ws/client') && !url.endsWith('/ws')) {
      url += '/ws/client';
    }
    return url;
  }
}
