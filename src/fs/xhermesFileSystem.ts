import * as vscode from 'vscode';
import { SavedScript, XhmpClient } from '../protocol/xhmpClient';

export const XHERMES_SCHEME = 'xhermes';

interface CachedScriptEntry {
  script: SavedScript;
  uri: vscode.Uri;
  ctime: number;
  mtime: number;
}

export function buildScriptUri(deviceId: string, script: SavedScript): vscode.Uri {
  const safeName = script.name.replace(/[^a-zA-Z0-9._-]/g, '_') || script.id;
  return vscode.Uri.parse(
    `${XHERMES_SCHEME}://${encodeURIComponent(deviceId)}/scripts/${encodeURIComponent(script.id)}/${encodeURIComponent(safeName)}.js`,
  );
}

export function parseScriptUri(uri: vscode.Uri): { deviceId: string; scriptId: string } | null {
  const deviceId = decodeURIComponent(uri.authority);
  const parts = uri.path.split('/').filter(Boolean);
  if (parts.length < 2 || parts[0] !== 'scripts') return null;
  const scriptId = decodeURIComponent(parts[1]);
  return { deviceId, scriptId };
}

export class XHermesFileSystemProvider implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  public readonly onDidChangeFile = this.emitter.event;

  private readonly scriptCache = new Map<string, CachedScriptEntry>();

  constructor(
    private readonly client: XhmpClient,
    private readonly onSynced?: (deviceId: string, script: SavedScript) => void,
  ) {}

  public cacheScript(deviceId: string, script: SavedScript): void {
    const key = `${deviceId}:${script.id}`;
    const existing = this.scriptCache.get(key);
    const now = Date.now();
    const changed = !existing || existing.script.code !== script.code || existing.script.name !== script.name;
    this.scriptCache.set(key, {
      script,
      uri: existing?.uri ?? buildScriptUri(deviceId, script),
      ctime: existing?.ctime ?? now,
      mtime: changed ? now : existing.mtime,
    });
  }

  public notifyChanged(uri: vscode.Uri): void {
    this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
  }

  public notifyDeviceScriptsChanged(deviceId: string): void {
    const events: vscode.FileChangeEvent[] = [];
    const prefix = `${deviceId}:`;
    for (const [key, entry] of this.scriptCache.entries()) {
      if (key.startsWith(prefix)) {
        entry.mtime = Date.now();
        events.push({ type: vscode.FileChangeType.Changed, uri: entry.uri });
      }
    }
    if (events.length > 0) {
      this.emitter.fire(events);
    }
  }

  public clearCache(deviceId?: string): void {
    if (!deviceId) {
      this.scriptCache.clear();
      return;
    }
    const prefix = `${deviceId}:`;
    for (const key of Array.from(this.scriptCache.keys())) {
      if (key.startsWith(prefix)) this.scriptCache.delete(key);
    }
  }

  public dispose(): void {
    this.scriptCache.clear();
    this.emitter.dispose();
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    const parsed = parseScriptUri(uri);
    const cached = parsed ? this.scriptCache.get(`${parsed.deviceId}:${parsed.scriptId}`) : undefined;
    const size = cached ? Buffer.byteLength(cached.script.code, 'utf8') : 0;
    return {
      type: vscode.FileType.File,
      ctime: cached?.ctime ?? 0,
      mtime: cached?.mtime ?? 0,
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

    try {
      const res = await this.client.request<{ script?: SavedScript }>('scripts.get', {
        deviceId: parsed.deviceId,
        id: parsed.scriptId,
      });
      if (!res?.script) {
        throw vscode.FileSystemError.FileNotFound(uri);
      }
      this.cacheScript(parsed.deviceId, res.script);
      return Buffer.from(res.script.code ?? '', 'utf8');
    } catch (err: unknown) {
      if (err instanceof vscode.FileSystemError) throw err;
      throw vscode.FileSystemError.Unavailable(
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    const parsed = parseScriptUri(uri);
    if (!parsed) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }

    const code = Buffer.from(content).toString('utf8');
    try {
      let existing = this.scriptCache.get(`${parsed.deviceId}:${parsed.scriptId}`)?.script;
      if (!existing) {
        const fetched = await this.client.request<{ script?: SavedScript }>('scripts.get', {
          deviceId: parsed.deviceId,
          id: parsed.scriptId,
        });
        if (!fetched?.script) {
          throw vscode.FileSystemError.FileNotFound(uri);
        }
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
    } catch (err: unknown) {
      if (err instanceof vscode.FileSystemError) throw err;
      throw vscode.FileSystemError.Unavailable(
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  delete(): void {
    throw vscode.FileSystemError.NoPermissions('Use XHermes sidebar to delete scripts.');
  }

  rename(): void {
    throw vscode.FileSystemError.NoPermissions('Renaming via FS is not supported yet.');
  }
}
