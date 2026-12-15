import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export interface DeviceSummary {
  deviceId: string;
  deviceName: string;
  appVersion: string;
  platform: string;
  protocolVersion: string;
  capabilities: string[];
  connectedAt: string;
  lastSeenAt: string;
}

export interface SavedScript {
  id: string;
  name: string;
  code: string;
  type: 'pre' | 'post';
}

export type LibraryLoadStage = 'early' | 'before_bundle' | 'after_bundle';
export type LibraryAbi = 'any' | 'arm64-v8a' | 'armeabi-v7a' | 'x86_64' | 'x86';

export interface DynamicLibrary {
  id: string;
  name: string;
  fileName: string;
  abi: LibraryAbi;
  loadStage: LibraryLoadStage;
  enabled: boolean;
  sizeBytes?: number;
  sha256?: string;
  sourcePath?: string;
  hermesExportHint?: string;
}

export interface BundleOptionSchema {
  key: string;
  label: string;
  type: 'boolean' | 'string' | 'number' | 'select';
  description?: string;
  choices?: string[];
  default?: boolean | string | number;
}

export interface InstalledBundle {
  id: string;
  manifestVersion: number;
  name: string;
  version: string;
  author?: string;
  description?: string;
  targetPackage: string;
  enabled: boolean;
  installedAt: number;
  preScript: string;
  postScript: string;
  libraries: DynamicLibrary[];
  optionsSchema?: BundleOptionSchema[];
  optionValues?: Record<string, boolean | string | number>;
}

export interface PackageConfig {
  id: string;
  targetPackage: string;
  enabled: boolean;
  preScriptId: string | null;
  postScriptId: string | null;
  preScriptEnabled: boolean;
  postScriptEnabled: boolean;
  blockOriginalBundle: boolean;
  injectWebView: boolean;
  enableWebViewDebugging: boolean;
  webViewUrl: string;
  hollowProcess: boolean;
  dynamicLibrariesEnabled?: boolean;
  dynamicLibraryIds?: string[];
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected';

interface PendingCall {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class XhmpClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private reqSeq = 1;
  private readonly pending = new Map<string, PendingCall>();
  private pingTimer: NodeJS.Timeout | null = null;
  private state: ConnectionState = 'disconnected';
  private devices: DeviceSummary[] = [];

  public getState(): ConnectionState {
    return this.state;
  }

  public getDevices(): DeviceSummary[] {
    return [...this.devices];
  }

  public async connect(serverUrl: string, token: string): Promise<DeviceSummary[]> {
    this.disconnect();
    this.setState('connecting');

    const wsUrl = this.normalizeClientWsUrl(serverUrl);

    return new Promise<DeviceSummary[]>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        perMessageDeflate: false,
        headers: {
          'ngrok-skip-browser-warning': 'true',
          'User-Agent': 'XHermes-VSCode/1.7',
        },
      });
      this.ws = ws;

      const onInitialError = (err: Error) => {
        this.setState('disconnected');
        reject(err);
      };

      ws.once('error', onInitialError);

      ws.once('open', async () => {
        ws.off('error', onInitialError);
        try {
          const helloRes = await this.request('session.hello', {
            protocolVersion: '1.0',
            role: 'client',
            clientName: 'XHermes-VSCode',
            capabilities: [
              'scripts.crud',
              'configs.crud',
              'libs.crud',
              'libs.symbols',
              'bundles.crud',
              'apps.list',
              'apps.restart',
              'logs.subscribe',
              'repl.eval',
              'backup.export',
              'backup.import',
            ],
            auth: { token },
          });
          this.devices = Array.isArray(helloRes?.devices) ? helloRes.devices : [];
          this.setState('connected');
          this.startPing();
          this.emit('devicesChanged', this.getDevices());
          resolve(this.getDevices());
        } catch (err: any) {
          this.disconnect();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });

      ws.on('message', (raw) => {
        this.handleMessage(raw.toString('utf8'));
      });

      ws.on('close', () => {
        this.cleanup();
        this.setState('disconnected');
        this.devices = [];
        this.emit('devicesChanged', []);
      });

      ws.on('error', (err) => {
        this.emit('log', `WebSocket error: ${err.message}`);
      });
    });
  }

  public disconnect(): void {
    this.cleanup();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.devices = [];
    this.setState('disconnected');
    this.emit('devicesChanged', []);
  }

  public request<T = any>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15000,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Not connected to XHermes server.'));
        return;
      }

      const id = `vsc-${this.reqSeq++}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.id && this.pending.has(String(msg.id))) {
      const p = this.pending.get(String(msg.id))!;
      clearTimeout(p.timer);
      this.pending.delete(String(msg.id));
      if (msg.error) {
        p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
      } else {
        p.resolve(msg.result);
      }
      return;
    }

    if (!msg.method) return;

    const params = msg.params || {};
    if (msg.method === 'devices.connected' && params.device) {
      this.devices = this.devices
        .filter((d) => d.deviceId !== params.device.deviceId)
        .concat(params.device);
      this.emit('devicesChanged', this.getDevices());
      this.emit('log', `Device connected: ${params.device.deviceName} (${params.device.deviceId})`);
    } else if (msg.method === 'devices.disconnected' && params.deviceId) {
      this.devices = this.devices.filter((d) => d.deviceId !== params.deviceId);
      this.emit('deviceDisconnected', params.deviceId);
      this.emit('devicesChanged', this.getDevices());
      this.emit('log', `Device disconnected: ${params.deviceId}`);
    } else if (msg.method === 'scripts.changed') {
      this.emit('scriptsChanged', params.deviceId);
    } else if (msg.method === 'configs.changed') {
      this.emit('configsChanged', params.deviceId);
    } else if (msg.method === 'libs.changed') {
      this.emit('libsChanged', params.deviceId);
    } else if (msg.method === 'bundles.changed') {
      this.emit('bundlesChanged', params.deviceId);
    } else if (msg.method === 'logs.entry') {
      this.emit('logEntry', params);
      const ts = params.timestamp ? `[${params.timestamp}] ` : '';
      const lvl = params.level ? `[${String(params.level).toUpperCase()}] ` : '';
      const tag = params.tag ? `[${params.tag}] ` : '';
      this.emit('log', `${ts}${lvl}${tag}${params.message || JSON.stringify(params)}`);
    }
  }

  private startPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.request('session.ping', {}, 5000).catch(() => {});
      }
    }, 25000);
  }

  private cleanup(): void {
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
