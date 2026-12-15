import crypto from 'node:crypto';
import type * as vscode from 'vscode';

export function createNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely embeds JSON inside a `<script>` block without allowing `</script>` or `<!--` breakout.
 */
export function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildCspMeta(nonce: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">`;
}

export class PanelRegistry implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();

  public getOrCreate(
    key: string,
    create: () => vscode.WebviewPanel,
  ): { panel: vscode.WebviewPanel; reused: boolean } {
    const existing = this.panels.get(key);
    if (existing) {
      existing.reveal();
      return { panel: existing, reused: true };
    }
    const panel = create();
    this.panels.set(key, panel);
    panel.onDidDispose(() => {
      if (this.panels.get(key) === panel) {
        this.panels.delete(key);
      }
    });
    return { panel, reused: false };
  }

  public dispose(): void {
    for (const panel of this.panels.values()) {
      try {
        panel.dispose();
      } catch {
        // ignore
      }
    }
    this.panels.clear();
  }
}
