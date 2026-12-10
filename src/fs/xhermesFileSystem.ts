import * as vscode from 'vscode';
import { SavedScript, XhmpClient } from '../protocol/xhmpClient';

export const XHERMES_SCHEME = 'xhermes';

export function buildScriptUri(deviceId: string, script: SavedScript): vscode.Uri {
  const safeName = script.name.replace(/[^a-zA-Z0-9._-]/g, '_') || script.id;
  return vscode.Uri.parse(
    `${XHERMES_SCHEME}://${encodeURIComponent(deviceId)}/scripts/${encodeURIComponent(script.id)}/${encodeURIComponent(safeName)}.js`,
  );
}

function parseScriptUri(uri: vscode.Uri): { deviceId: string; scriptId: string } | null {
  const deviceId = decodeURIComponent(uri.authority);
  const parts = uri.path.split('/').filter(Boolean);
  if (parts.length < 2 || parts[0] !== 'scripts') return null;
  const scriptId = decodeURIComponent(parts[1]);
  return { deviceId, scriptId };
}

export class XHermesFileSystemProvider implements vscode.FileSystemProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  public readonly onDidChangeFile = this.emitter.event;

  private readonly scriptCache = new Map<string, SavedScript>();

  constructor(
    private readonly client: XhmpClient,
    private readonly onSynced?: (deviceId: string, script: SavedScript) => void,
  ) {}

  public cacheScript(deviceId: string, script: SavedScript): void {
    this.scriptCache.set(`${deviceId}:${script.id}`, script);
  }

  public notifyChanged(uri: vscode.Uri): void {
    this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    const parsed = parseScriptUri(uri);
    const cached = parsed ? this.scriptCache.get(`${parsed.deviceId}:${parsed.scriptId}`) : undefined;
    const size = cached ? Buffer.byteLength(cached.code, 'utf8') : 0;
    return {
      type: vscode.FileType.File,
      ctime: Date.now(),
      mtime: Date.now(),
      size,
    };
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  createDirectory(): void {}

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const parsed = parseScriptUri(uri);
    if (!parsed) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }

    const res = await this.client.request<{ script: SavedScript }>('scripts.get', {
      deviceId: parsed.deviceId,
      id: parsed.scriptId,
    });
    if (!res?.script) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    this.cacheScript(parsed.deviceId, res.script);
    return Buffer.from(res.script.code ?? '', 'utf8');
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    const parsed = parseScriptUri(uri);
    if (!parsed) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }

    const code = Buffer.from(content).toString('utf8');
    let existing = this.scriptCache.get(`${parsed.deviceId}:${parsed.scriptId}`);
    if (!existing) {
      const fetched = await this.client.request<{ script: SavedScript }>('scripts.get', {
        deviceId: parsed.deviceId,
        id: parsed.scriptId,
      });
      existing = fetched.script;
    }

    const updated: SavedScript = { ...existing, code };
    await this.client.request('scripts.upsert', {
      deviceId: parsed.deviceId,
      script: updated,
    });

    this.cacheScript(parsed.deviceId, updated);
    this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
    this.onSynced?.(parsed.deviceId, updated);
  }

  delete(): void {
    throw vscode.FileSystemError.NoPermissions('Use XHermes sidebar to delete scripts.');
  }

  rename(): void {
    throw vscode.FileSystemError.NoPermissions('Renaming via FS is not supported yet.');
  }
}
