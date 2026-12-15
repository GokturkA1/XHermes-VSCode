import * as vscode from 'vscode';
import {
  DynamicLibrary,
  ElfSymbolItem,
  FridaGadgetConfig,
  InstalledAppInfo,
  InstalledBundle,
  PackageConfig,
  SavedScript,
  XhmpClient,
} from '../protocol/xhmpClient';
import { buildCspMeta, createNonce, escapeHtml, PanelRegistry, safeJsonForScript } from './webviews/webviewUtils';

const BASE_CSS = `
  * { box-sizing: border-box; }
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 16px; margin: 0; }
  h2 { margin: 0 0 4px; font-size: 16px; }
  h3 { margin: 0 0 8px; font-size: 12.5px; text-transform: uppercase; letter-spacing: 0.45px; opacity: 0.8; }
  .card { border: 1px solid var(--vscode-panel-border); border-radius: 10px; padding: 14px; margin-bottom: 12px; background: var(--vscode-sideBar-background); }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .between { justify-content: space-between; }
  .pill { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .pill.ok { background: rgba(78, 201, 134, 0.18); color: #4ec986; }
  .pill.warn { background: rgba(242, 184, 102, 0.18); color: #f2b866; }
  .muted { opacity: 0.74; font-size: 12px; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 7px; padding: 6px 12px; cursor: pointer; font-size: 12px; font-weight: 600; }
  button:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.danger { background: var(--vscode-errorForeground); color: #fff; }
  button.small { padding: 4px 9px; font-size: 11.5px; }
  input[type="text"], input[type="number"], input[type="search"], select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 6px; padding: 5px 8px; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; font-family: var(--vscode-editor-font-family); font-size: 12px; }
  th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(215px, 1fr)); gap: 8px; }
  .meta-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 8px; margin-top: 12px; }
  .meta-box { padding: 8px 10px; border-radius: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); }
  .meta-k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.7; margin-bottom: 3px; }
  .meta-v { font-size: 12px; font-weight: 600; font-family: var(--vscode-editor-font-family); word-break: break-all; }
  .switch-card { padding: 8px 10px; border-radius: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .app-row { padding: 8px 10px; border-radius: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .code-preview { margin: 8px 0 0; padding: 10px; border-radius: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); font-family: var(--vscode-editor-font-family); font-size: 11.5px; max-height: 220px; overflow: auto; white-space: pre; }
  /* Modern Pill Toggle Switch */
  .xh-switch { position: relative; display: inline-block; width: 38px; height: 20px; flex-shrink: 0; cursor: pointer; }
  .xh-switch input { opacity: 0; width: 0; height: 0; }
  .xh-slider { position: absolute; inset: 0; border-radius: 999px; background: var(--vscode-input-background); border: 1px solid var(--vscode-panel-border); transition: 0.18s; }
  .xh-slider:before { content: ""; position: absolute; height: 14px; width: 14px; left: 2px; top: 2px; border-radius: 50%; background: var(--vscode-foreground); opacity: 0.7; transition: 0.18s; }
  .xh-switch input:checked + .xh-slider { background: var(--vscode-button-background); border-color: var(--vscode-button-background); }
  .xh-switch input:checked + .xh-slider:before { transform: translateX(18px); background: var(--vscode-button-foreground); opacity: 1; }
`;

function normalizeElfSymbols(res: any): ElfSymbolItem[] {
  if (Array.isArray(res?.symbols)) return res.symbols;
  const out: ElfSymbolItem[] = [];
  const src = res?.symbols && typeof res.symbols === 'object' ? res.symbols : res;
  if (Array.isArray(src?.functions)) {
    for (const fn of src.functions) out.push({ name: String(fn), type: 'FUNC' });
  }
  if (Array.isArray(src?.objects)) {
    for (const obj of src.objects) out.push({ name: String(obj), type: 'OBJECT' });
  }
  if (Array.isArray(src?.other)) {
    for (const oth of src.other) out.push({ name: String(oth), type: 'OTHER' });
  }
  return out;
}

export function openBundleDetailPanel(
  registry: PanelRegistry,
  client: XhmpClient,
  deviceId: string,
  initialBundle: InstalledBundle,
  deviceAbi: string,
  hookedPackages: string[],
  onChanged: () => Promise<void>,
): void {
  let bundle = { ...initialBundle, optionValues: { ...(initialBundle.optionValues ?? {}) } };
  const { panel, reused } = registry.getOrCreate(`bundle:${deviceId}:${bundle.id}`, () =>
    vscode.window.createWebviewPanel('xhermesBundleDetail', `Module: ${bundle.name}`, vscode.ViewColumn.One, {
      enableScripts: true,
    }),
  );

  const render = () => {
    const nonce = createNonce();
    const opts = bundle.optionsSchema ?? bundle.options ?? [];
    const libs = Array.isArray(bundle.libraries) ? bundle.libraries : [];
    const preCode = String(bundle.preScript ?? (bundle as any).preScriptCode ?? '');
    const postCode = String(bundle.postScript ?? (bundle as any).postScriptCode ?? '');
    const settings = (bundle.settings && typeof bundle.settings === 'object' ? bundle.settings : {}) as Record<string, any>;
    const isHooked = hookedPackages.includes(bundle.targetPackage);
    const totalLines =
      (preCode.trim() ? preCode.split('\n').length : 0) +
      (postCode.trim() ? postCode.split('\n').length : 0);
    const totalLibKb = (libs.reduce((acc, l) => acc + (Number(l.sizeBytes) || 0), 0) / 1024).toFixed(1);
    const installedStr = bundle.installedAt ? new Date(Number(bundle.installedAt) || Date.parse(String(bundle.installedAt))).toLocaleString() : '—';

    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">${buildCspMeta(nonce)}<style>${BASE_CSS}</style></head><body>
      <div class="card">
        <div class="row between">
          <div>
            <div class="row">
              <h2>${escapeHtml(bundle.name)}</h2>
              <span class="pill">v${escapeHtml(bundle.version)}</span>
              <span class="pill ${bundle.enabled ? 'ok' : ''}">${bundle.enabled ? 'Active' : 'Inactive'}</span>
              ${isHooked ? '<span class="pill ok">Hooked</span>' : ''}
            </div>
            ${bundle.description ? `<p class="muted" style="margin:6px 0 0">${escapeHtml(bundle.description)}</p>` : ''}
          </div>
          <div class="row">
            <label class="xh-switch" title="Enable/Disable">
              <input id="toggleChk" type="checkbox" ${bundle.enabled ? 'checked' : ''} />
              <span class="xh-slider"></span>
            </label>
            <button id="restartBtn" class="secondary small">↻ Restart</button>
            <button id="forceStopBtn" class="secondary small">⏹ Force Stop</button>
            <button id="deleteBtn" class="danger small">Uninstall</button>
          </div>
        </div>

        <div class="meta-grid">
          <div class="meta-box"><div class="meta-k">ID</div><div class="meta-v">${escapeHtml(bundle.id)}</div></div>
          <div class="meta-box"><div class="meta-k">Target Package</div><div class="meta-v">${escapeHtml(bundle.targetPackage)}</div></div>
          <div class="meta-box"><div class="meta-k">Author</div><div class="meta-v">${escapeHtml(bundle.author || '—')}</div></div>
          <div class="meta-box"><div class="meta-k">Installed At</div><div class="meta-v">${escapeHtml(installedStr)}</div></div>
          <div class="meta-box"><div class="meta-k">Scripts</div><div class="meta-v">${totalLines} lines</div></div>
          <div class="meta-box"><div class="meta-k">Libraries</div><div class="meta-v">${libs.length} (${totalLibKb} KB)</div></div>
        </div>

        <div class="row" style="margin-top:10px">
          <span class="pill ${settings.blockOriginalBundle ? 'ok' : ''}">${settings.blockOriginalBundle ? '✓' : '✕'} Block Original</span>
          <span class="pill ${settings.hollowProcess ? 'ok' : ''}">${settings.hollowProcess ? '✓' : '✕'} Hollow</span>
          <span class="pill ${settings.injectWebView ? 'ok' : ''}">${settings.injectWebView ? '✓' : '✕'} WebView</span>
          <span class="pill ${settings.enableWebViewDebugging ? 'ok' : ''}">${settings.enableWebViewDebugging ? '✓' : '✕'} WebView Debug</span>
        </div>
      </div>

      ${
        opts.length > 0
          ? `<div class="card">
              <div class="row between" style="margin-bottom:8px">
                <h3 style="margin:0">Options (${opts.length})</h3>
                <div class="row">
                  <button id="resetOptsBtn" class="secondary small">Reset Defaults</button>
                  <button id="saveOptsBtn" class="small">Save Options</button>
                </div>
              </div>
              <div id="optsContainer"></div>
            </div>`
          : ''
      }

      ${
        preCode.trim() || postCode.trim()
          ? `<div class="card"><h3>Embedded Scripts</h3><div id="scriptsContainer"></div></div>`
          : ''
      }

      ${
        libs.length > 0
          ? `<div class="card"><h3>Embedded .so Libraries (${libs.length})</h3><div id="libsContainer"></div></div>`
          : ''
      }

      <div class="card">
        <div class="row between">
          <h3 style="margin:0">Raw Module JSON</h3>
          <button id="rawToggleBtn" class="secondary small">Show Code</button>
        </div>
        <pre id="rawJsonPre" class="code-preview" style="display:none"></pre>
      </div>

      <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const state = ${safeJsonForScript({ opts, values: bundle.optionValues ?? {}, libs, bundleId: bundle.id, deviceAbi, preCode, postCode, rawBundle: { ...bundle, preScript: preCode ? `<${preCode.length} chars>` : '', postScript: postCode ? `<${postCode.length} chars>` : '' } })};

        document.getElementById('toggleChk')?.addEventListener('change', () => vscode.postMessage({ type: 'toggle' }));
        document.getElementById('restartBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'restart' }));
        document.getElementById('forceStopBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'forceStop' }));
        document.getElementById('deleteBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'delete' }));

        const optsRoot = document.getElementById('optsContainer');
        function renderOpts(values) {
          if (!optsRoot) return;
          optsRoot.innerHTML = '';
          state.opts.forEach((opt) => {
            const row = document.createElement('div');
            row.className = 'switch-card';
            row.style.marginBottom = '6px';
            const left = document.createElement('div');
            const lbl = document.createElement('div');
            lbl.style.fontWeight = '600';
            lbl.style.fontSize = '12.5px';
            lbl.textContent = opt.label;
            left.appendChild(lbl);
            if (opt.description) {
              const d = document.createElement('div');
              d.className = 'muted';
              d.textContent = opt.description;
              left.appendChild(d);
            }
            row.appendChild(left);
            const cur = values[opt.key] ?? opt.default ?? '';
            if (opt.type === 'boolean') {
              const sw = document.createElement('label');
              sw.className = 'xh-switch';
              const inp = document.createElement('input');
              inp.type = 'checkbox';
              inp.checked = Boolean(cur);
              inp.dataset.key = opt.key;
              const sl = document.createElement('span');
              sl.className = 'xh-slider';
              sw.append(inp, sl);
              row.appendChild(sw);
            } else if (opt.type === 'select' && Array.isArray(opt.choices)) {
              const sel = document.createElement('select');
              sel.dataset.key = opt.key;
              opt.choices.forEach((c) => {
                const o = document.createElement('option');
                o.value = c;
                o.textContent = c;
                if (String(cur) === c) o.selected = true;
                sel.appendChild(o);
              });
              row.appendChild(sel);
            } else {
              const inp = document.createElement('input');
              inp.type = opt.type === 'number' ? 'number' : 'text';
              inp.value = String(cur);
              inp.dataset.key = opt.key;
              row.appendChild(inp);
            }
            optsRoot.appendChild(row);
          });
        }
        renderOpts(state.values);

        document.getElementById('resetOptsBtn')?.addEventListener('click', () => {
          const defs = {};
          state.opts.forEach((o) => { if (o.default !== undefined) defs[o.key] = o.default; });
          renderOpts(defs);
        });

        document.getElementById('saveOptsBtn')?.addEventListener('click', () => {
          const next = {};
          state.opts.forEach((opt) => {
            const el = document.querySelector('[data-key="' + CSS.escape(opt.key) + '"]');
            if (!el) return;
            if (opt.type === 'boolean') next[opt.key] = el.checked;
            else if (opt.type === 'number') next[opt.key] = Number(el.value);
            else next[opt.key] = el.value;
          });
          vscode.postMessage({ type: 'saveOptions', optionValues: next });
        });

        const scriptsRoot = document.getElementById('scriptsContainer');
        if (scriptsRoot) {
          [['Pre-Script', state.preCode], ['Post-Script', state.postCode]].forEach(([title, code]) => {
            if (!code || !code.trim()) return;
            const wrap = document.createElement('div');
            wrap.className = 'card';
            wrap.style.marginBottom = '8px';
            wrap.style.padding = '10px';
            const hdr = document.createElement('div');
            hdr.className = 'row between';
            const info = document.createElement('span');
            info.textContent = title + ' (' + code.split('\\n').length + ' lines • ' + (code.length / 1024).toFixed(1) + ' KB)';
            const btn = document.createElement('button');
            btn.className = 'secondary small';
            btn.textContent = 'Show Code';
            const pre = document.createElement('pre');
            pre.className = 'code-preview';
            pre.style.display = 'none';
            pre.textContent = code;
            btn.addEventListener('click', () => {
              const open = pre.style.display !== 'none';
              pre.style.display = open ? 'none' : 'block';
              btn.textContent = open ? 'Show Code' : 'Hide Code';
            });
            hdr.append(info, btn);
            wrap.append(hdr, pre);
            scriptsRoot.appendChild(wrap);
          });
        }

        const libsRoot = document.getElementById('libsContainer');
        if (libsRoot) {
          state.libs.forEach((lib) => {
            const rawFile = String(lib.fileName || lib.file || lib.name || '');
            const storedFile = rawFile.includes('/') ? rawFile : ('bundles/' + state.bundleId + '/' + rawFile);
            const libAbi = String(lib.abi || 'any');
            const abiOk = !state.deviceAbi || libAbi === 'any' || libAbi === state.deviceAbi;
            const row = document.createElement('div');
            row.className = 'app-row';
            row.style.marginBottom = '6px';
            const left = document.createElement('div');
            const top = document.createElement('div');
            top.className = 'row';
            const nm = document.createElement('strong');
            nm.textContent = lib.name || rawFile.split('/').pop() || 'lib.so';
            const abiBadge = document.createElement('span');
            abiBadge.className = 'pill ' + (abiOk ? 'ok' : 'warn');
            abiBadge.textContent = libAbi + (abiOk ? ' • ABI Match' : ' • ABI Mismatch');
            top.append(nm, abiBadge);
            const sub = document.createElement('div');
            sub.className = 'muted';
            sub.textContent = storedFile + ' • ' + (lib.loadStage || 'before_bundle') + (lib.sizeBytes ? ' • ' + (lib.sizeBytes / 1024).toFixed(1) + ' KB' : '') + (lib.sha256 ? ' • sha256:' + String(lib.sha256).slice(0, 10) + '…' : '');
            left.append(top, sub);
            const btn = document.createElement('button');
            btn.className = 'secondary small';
            btn.textContent = 'ƒ Symbols';
            btn.addEventListener('click', () => vscode.postMessage({ type: 'inspectLib', lib: { ...lib, fileName: storedFile, name: lib.name || rawFile } }));
            row.append(left, btn);
            libsRoot.appendChild(row);
          });
        }

        const rawBtn = document.getElementById('rawToggleBtn');
        const rawPre = document.getElementById('rawJsonPre');
        if (rawPre) rawPre.textContent = JSON.stringify(state.rawBundle, null, 2);
        rawBtn?.addEventListener('click', () => {
          if (!rawPre) return;
          const open = rawPre.style.display !== 'none';
          rawPre.style.display = open ? 'none' : 'block';
          rawBtn.textContent = open ? 'Show Code' : 'Hide Code';
        });
      </script>
    </body></html>`;
  };

  render();
  if (reused) return;

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      if (msg.type === 'toggle') {
        const nextEnabled = !bundle.enabled;
        await client.request('bundles.toggle', { deviceId, id: bundle.id, enabled: nextEnabled });
        bundle = { ...bundle, enabled: nextEnabled };
        render();
        await onChanged();
      } else if (msg.type === 'restart') {
        await client.request('apps.restart', { deviceId, packageName: bundle.targetPackage });
        vscode.window.showInformationMessage(`Restarted ${bundle.targetPackage}`);
      } else if (msg.type === 'forceStop') {
        await client.forceStopApp(deviceId, bundle.targetPackage);
        vscode.window.showInformationMessage(`Force-stopped ${bundle.targetPackage}`);
      } else if (msg.type === 'saveOptions') {
        await client.request('bundles.setOptions', {
          deviceId,
          id: bundle.id,
          optionValues: msg.optionValues,
        });
        bundle = { ...bundle, optionValues: msg.optionValues };
        vscode.window.showInformationMessage(`Saved options for ${bundle.name}`);
        await onChanged();
      } else if (msg.type === 'delete') {
        const ok = await vscode.window.showWarningMessage(`Uninstall module '${bundle.name}'?`, { modal: true }, 'Uninstall');
        if (ok !== 'Uninstall') return;
        await client.request('bundles.delete', { deviceId, id: bundle.id });
        panel.dispose();
        await onChanged();
      } else if (msg.type === 'inspectLib' && msg.lib) {
        openLibraryDetailPanel(registry, client, deviceId, msg.lib as DynamicLibrary, onChanged, true);
      }
    } catch (err: unknown) {
      vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
  });
}

export function openLibraryDetailPanel(
  registry: PanelRegistry,
  client: XhmpClient,
  deviceId: string,
  lib: DynamicLibrary,
  onChanged: () => Promise<void>,
  readOnly = false,
): void {
  const { panel, reused } = registry.getOrCreate(`lib:${deviceId}:${lib.fileName}`, () =>
    vscode.window.createWebviewPanel('xhermesLibDetail', `Library: ${lib.name}`, vscode.ViewColumn.One, {
      enableScripts: true,
    }),
  );

  let disposed = false;
  panel.onDidDispose(() => {
    disposed = true;
  });

  const renderHtml = (state: { loading: boolean; error?: string; symbols: ElfSymbolItem[] }) => {
    if (disposed) return;
    const nonce = createNonce();
    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">${buildCspMeta(nonce)}<style>${BASE_CSS}</style></head><body>
      <div class="card row between">
        <div>
          <h2>${escapeHtml(lib.name)} ${readOnly ? '<span class="pill">Embedded</span>' : ''}</h2>
          <div class="muted">${escapeHtml(lib.fileName)} • ${escapeHtml(lib.abi)} • ${escapeHtml(lib.loadStage)}</div>
        </div>
        ${
          !readOnly
            ? `<div class="row">
                <label class="xh-switch"><input id="toggleChk" type="checkbox" ${lib.enabled ? 'checked' : ''} /><span class="xh-slider"></span></label>
                <button id="deleteBtn" class="danger small">Delete</button>
              </div>`
            : ''
        }
      </div>
      <div class="card">
        <div class="row between">
          <h3>ELF Exported Symbols (${state.symbols.length})</h3>
          <input id="filterInput" type="search" placeholder="Filter symbols..." />
        </div>
        <div id="symBody" style="margin-top:8px">${
          state.loading
            ? '<div class="muted">Loading ELF symbols...</div>'
            : state.error
              ? `<div style="color:var(--vscode-errorForeground)">${escapeHtml(state.error)}</div>`
              : ''
        }</div>
      </div>
      <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const symbols = ${safeJsonForScript(state.symbols)};
        document.getElementById('toggleChk')?.addEventListener('change', () => vscode.postMessage({ type: 'toggle' }));
        document.getElementById('deleteBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'delete' }));
        const body = document.getElementById('symBody');
        const filterInput = document.getElementById('filterInput');
        function renderTable(q) {
          if (!body || ${state.loading ? 'true' : 'false'} || ${state.error ? 'true' : 'false'}) return;
          const list = symbols.filter(s => !q || String(s.name).toLowerCase().includes(q));
          if (list.length === 0) { body.innerHTML = '<div class="muted">No symbols found</div>'; return; }
          const tbl = document.createElement('table');
          const tbody = document.createElement('tbody');
          list.forEach(s => {
            const tr = document.createElement('tr');
            const td1 = document.createElement('td');
            const badge = document.createElement('span');
            badge.className = 'pill ' + (s.type === 'FUNC' ? 'ok' : '');
            badge.textContent = s.type || 'FUNC';
            td1.appendChild(badge);
            const td2 = document.createElement('td'); td2.textContent = s.name;
            const td3 = document.createElement('td'); td3.textContent = s.address || '—';
            tr.append(td1, td2, td3);
            tbody.appendChild(tr);
          });
          tbl.appendChild(tbody);
          body.innerHTML = '';
          body.appendChild(tbl);
        }
        renderTable('');
        filterInput?.addEventListener('input', (e) => renderTable(String(e.target.value || '').toLowerCase()));
      </script>
    </body></html>`;
  };

  renderHtml({ loading: true, symbols: [] });

  client
    .request<any>('libs.symbols', { deviceId, fileName: lib.fileName }, 20000)
    .then((res) => {
      if (disposed) return;
      renderHtml({ loading: false, error: res?.error, symbols: normalizeElfSymbols(res) });
    })
    .catch((err: unknown) => {
      if (disposed) return;
      renderHtml({ loading: false, error: err instanceof Error ? err.message : String(err), symbols: [] });
    });

  if (reused || readOnly) return;

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      if (msg.type === 'toggle') {
        await client.request('libs.upsert', { deviceId, lib: { ...lib, enabled: !lib.enabled } });
        lib = { ...lib, enabled: !lib.enabled };
        await onChanged();
      } else if (msg.type === 'delete') {
        await client.request('libs.delete', { deviceId, id: lib.id });
        panel.dispose();
        await onChanged();
      }
    } catch (err: unknown) {
      vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
  });
}

export async function openAppsManagerPanel(
  registry: PanelRegistry,
  client: XhmpClient,
  deviceId: string,
  initialConfig: PackageConfig | null,
  configs: PackageConfig[],
  scripts: SavedScript[],
  libs: DynamicLibrary[],
  hookedPackages: string[],
  onChanged: () => Promise<void>,
): Promise<void> {
  const { panel, reused } = registry.getOrCreate(`apps:${deviceId}`, () =>
    vscode.window.createWebviewPanel('xhermesAppsManager', 'XHermes Target Apps Manager', vscode.ViewColumn.One, {
      enableScripts: true,
    }),
  );

  let disposed = false;
  panel.onDidDispose(() => {
    disposed = true;
  });

  const appsRes = await client.listApps(deviceId).catch(() => ({ apps: [] as InstalledAppInfo[] }));
  if (disposed) return;

  const nonce = createNonce();
  const hasInitial = Boolean(initialConfig);

  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">${buildCspMeta(nonce)}<style>${BASE_CSS}</style></head><body>
    <div id="configView" style="display:${hasInitial ? 'block' : 'none'}">
      <div class="card">
        <div class="row between">
          <div class="row">
            <button id="backToListBtn" class="secondary small">← Installed Apps List</button>
            <h2 id="cfgTitle" style="margin:0">Target App Configuration</h2>
          </div>
          <div class="row">
            <button id="saveBtn" class="small">Save Config</button>
            <button id="restartBtn" class="secondary small">↻ Restart</button>
            <button id="forceStopBtn" class="secondary small">⏹ Force Stop</button>
          </div>
        </div>
        <div style="margin-top:10px" class="row">
          <input id="pkgInput" type="text" placeholder="com.example.app" style="flex:1" />
        </div>
        <div class="grid" style="margin-top:10px" id="flagsGrid"></div>
        <div class="row" style="margin-top:10px">
          <label style="flex:1">Pre Script <select id="preSel" style="width:100%"></select></label>
          <label style="flex:1">Post Script <select id="postSel" style="width:100%"></select></label>
        </div>
        <div style="margin-top:10px">
          <label>WebView URL <input id="webViewUrl" type="text" style="width:100%" placeholder="https://..." /></label>
        </div>
        <div style="margin-top:10px">
          <h3>Per-App Dynamic Libraries (.so)</h3>
          <div id="dynLibsBox" class="row"></div>
        </div>
        <div style="margin-top:10px">
          <h3>Frida Gadget</h3>
          <div class="row">
            <label class="xh-switch"><input id="fridaEnabled" type="checkbox" /><span class="xh-slider"></span></label>
            <span style="font-size:12px">Enable Frida Gadget</span>
            <select id="fridaMode"><option value="listen">listen</option><option value="script">script</option><option value="connect">connect</option></select>
            <input id="fridaHost" type="text" placeholder="127.0.0.1" style="width:120px" />
            <input id="fridaPort" type="number" placeholder="27042" style="width:90px" />
            <select id="fridaOnLoad"><option value="resume">resume</option><option value="wait">wait</option></select>
          </div>
        </div>
      </div>
    </div>

    <div id="installedView" style="display:${hasInitial ? 'none' : 'block'}">
      <div class="card">
        <div class="row between" style="margin-bottom:10px">
          <div class="row">
            <h2 style="margin:0">Installed Device Apps</h2>
            <span id="rnBadge" class="pill">⚛ RN</span>
          </div>
          <div class="row">
            <label class="xh-switch"><input id="onlyRnChk" type="checkbox" checked /><span class="xh-slider"></span></label>
            <span style="font-size:12px">React Native Only</span>
            <label class="xh-switch"><input id="showSysChk" type="checkbox" /><span class="xh-slider"></span></label>
            <span style="font-size:12px">System Apps</span>
            <input id="appSearch" type="search" placeholder="Search apps..." />
          </div>
        </div>
        <div id="appsList" class="grid" style="max-height:70vh;overflow:auto"></div>
      </div>
    </div>

    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const data = ${safeJsonForScript({ initialConfig, configs, scripts, libs, apps: appsRes.apps, hookedPackages })};
      const configByPkg = new Map();
      (data.configs || []).forEach(c => {
        const p = c.targetPackage || c.packageName;
        if (p) configByPkg.set(p, c);
      });

      const flagDefs = [
        ['enabled', 'Module Enabled'],
        ['preScriptEnabled', 'Pre-Script Enabled'],
        ['postScriptEnabled', 'Post-Script Enabled'],
        ['blockOriginalBundle', 'Block Original Bundle'],
        ['hollowProcess', 'Process Hollowing'],
        ['dynamicLibrariesEnabled', 'Dynamic Libraries (.so)'],
        ['injectWebView', 'Inject WebView'],
        ['enableWebViewDebugging', 'WebView Debugging'],
      ];

      let activeCfg = data.initialConfig || null;
      let selectedLibs = new Set();

      const flagsGrid = document.getElementById('flagsGrid');
      flagDefs.forEach(([key, label]) => {
        const card = document.createElement('div');
        card.className = 'switch-card';
        const txt = document.createElement('span');
        txt.style.fontSize = '12px';
        txt.textContent = label;
        const sw = document.createElement('label');
        sw.className = 'xh-switch';
        const c = document.createElement('input');
        c.type = 'checkbox';
        c.id = 'flag_' + key;
        const sl = document.createElement('span');
        sl.className = 'xh-slider';
        sw.append(c, sl);
        card.append(txt, sw);
        flagsGrid.appendChild(card);
      });

      function fillSelect(sel, list) {
        sel.innerHTML = '';
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '(None)';
        sel.appendChild(empty);
        list.forEach((s) => {
          const o = document.createElement('option');
          o.value = s.id;
          o.textContent = s.name;
          sel.appendChild(o);
        });
      }
      fillSelect(document.getElementById('preSel'), data.scripts.filter(s => s.type === 'pre'));
      fillSelect(document.getElementById('postSel'), data.scripts.filter(s => s.type === 'post'));

      function loadConfigIntoForm(cfg) {
        activeCfg = cfg;
        const pkg = cfg.targetPackage || cfg.packageName || '';
        document.getElementById('cfgTitle').textContent = pkg || 'Target App Configuration';
        document.getElementById('pkgInput').value = pkg;
        flagDefs.forEach(([k]) => { document.getElementById('flag_' + k).checked = Boolean(cfg[k]); });
        document.getElementById('preSel').value = cfg.preScriptId || '';
        document.getElementById('postSel').value = cfg.postScriptId || '';
        document.getElementById('webViewUrl').value = cfg.webViewUrl || '';
        selectedLibs = new Set(cfg.dynamicLibraryIds || []);
        const dynLibsBox = document.getElementById('dynLibsBox');
        dynLibsBox.innerHTML = '';
        data.libs.forEach((lib) => {
          const card = document.createElement('div');
          card.className = 'switch-card';
          const txt = document.createElement('span');
          txt.style.fontSize = '12px';
          txt.textContent = lib.name + ' (' + lib.abi + ')';
          const sw = document.createElement('label');
          sw.className = 'xh-switch';
          const c = document.createElement('input');
          c.type = 'checkbox';
          c.checked = selectedLibs.has(lib.id);
          c.addEventListener('change', () => {
            if (c.checked) selectedLibs.add(lib.id);
            else selectedLibs.delete(lib.id);
          });
          const sl = document.createElement('span');
          sl.className = 'xh-slider';
          sw.append(c, sl);
          card.append(txt, sw);
          dynLibsBox.appendChild(card);
        });
        const fg = cfg.fridaGadget || { enabled: false, mode: 'listen', host: '127.0.0.1', port: 27042, onLoad: 'resume' };
        document.getElementById('fridaEnabled').checked = Boolean(fg.enabled);
        document.getElementById('fridaMode').value = fg.mode || 'listen';
        document.getElementById('fridaHost').value = fg.host || '127.0.0.1';
        document.getElementById('fridaPort').value = String(fg.port || 27042);
        document.getElementById('fridaOnLoad').value = fg.onLoad || 'resume';
        document.getElementById('configView').style.display = 'block';
        document.getElementById('installedView').style.display = 'none';
      }

      if (activeCfg) loadConfigIntoForm(activeCfg);

      document.getElementById('backToListBtn').addEventListener('click', () => {
        document.getElementById('configView').style.display = 'none';
        document.getElementById('installedView').style.display = 'block';
      });

      const rnCount = data.apps.filter(a => a.isReactNative).length;
      document.getElementById('rnBadge').textContent = '⚛ RN: ' + rnCount;

      function renderApps() {
        const q = String(document.getElementById('appSearch').value || '').toLowerCase();
        const onlyRn = document.getElementById('onlyRnChk').checked;
        const showSys = document.getElementById('showSysChk').checked;
        const root = document.getElementById('appsList');
        root.innerHTML = '';
        data.apps
          .filter((a) => (!onlyRn || a.isReactNative) && (showSys || !a.isSystemApp))
          .filter((a) => !q || String(a.packageName || '').toLowerCase().includes(q) || String(a.label || a.appName || '').toLowerCase().includes(q))
          .slice(0, 80)
          .forEach((a) => {
            const scoped = configByPkg.get(a.packageName);
            const row = document.createElement('div');
            row.className = 'app-row';
            const left = document.createElement('div');
            left.style.minWidth = '0';
            left.style.flex = '1';
            const title = document.createElement('div');
            title.style.fontWeight = '600';
            title.style.fontSize = '12.5px';
            title.textContent = (a.label || a.appName || a.packageName) + (a.isReactNative ? ' ⚛' : '');
            const sub = document.createElement('div');
            sub.className = 'muted';
            sub.textContent = a.packageName;
            left.append(title, sub);

            const right = document.createElement('div');
            right.className = 'row';
            const restartBtn = document.createElement('button');
            restartBtn.className = 'secondary small';
            restartBtn.textContent = '↻';
            restartBtn.title = 'Restart';
            restartBtn.addEventListener('click', () => vscode.postMessage({ type: 'restart', packageName: a.packageName }));

            if (scoped) {
              const sw = document.createElement('label');
              sw.className = 'xh-switch';
              const chk = document.createElement('input');
              chk.type = 'checkbox';
              chk.checked = Boolean(scoped.enabled);
              chk.addEventListener('change', () => {
                scoped.enabled = chk.checked;
                vscode.postMessage({ type: 'toggleEnabled', id: scoped.id, value: chk.checked });
              });
              const sl = document.createElement('span');
              sl.className = 'xh-slider';
              sw.append(chk, sl);
              const cfgBtn = document.createElement('button');
              cfgBtn.className = 'secondary small';
              cfgBtn.textContent = 'Configure';
              cfgBtn.addEventListener('click', () => loadConfigIntoForm(scoped));
              right.append(sw, restartBtn, cfgBtn);
            } else {
              const addBtn = document.createElement('button');
              addBtn.className = 'small';
              addBtn.textContent = '+ Add';
              addBtn.addEventListener('click', () => {
                const fresh = {
                  id: 'cfg-' + Date.now(),
                  targetPackage: a.packageName,
                  packageName: a.packageName,
                  enabled: true,
                  preScriptId: null,
                  postScriptId: null,
                  preScriptEnabled: false,
                  postScriptEnabled: false,
                  blockOriginalBundle: false,
                  injectWebView: false,
                  enableWebViewDebugging: false,
                  webViewUrl: '',
                  hollowProcess: false,
                  dynamicLibrariesEnabled: false,
                  dynamicLibraryIds: [],
                  fridaGadget: { enabled: false, mode: 'listen', host: '127.0.0.1', port: 27042, onLoad: 'resume' },
                };
                configByPkg.set(a.packageName, fresh);
                vscode.postMessage({ type: 'save', config: fresh });
                loadConfigIntoForm(fresh);
              });
              right.append(restartBtn, addBtn);
            }
            row.append(left, right);
            root.appendChild(row);
          });
      }
      renderApps();
      document.getElementById('appSearch').addEventListener('input', renderApps);
      document.getElementById('onlyRnChk').addEventListener('change', renderApps);
      document.getElementById('showSysChk').addEventListener('change', renderApps);

      document.getElementById('saveBtn').addEventListener('click', () => {
        const pkg = document.getElementById('pkgInput').value.trim();
        if (!pkg) return;
        const next = {
          id: (activeCfg && activeCfg.id) || ('cfg-' + Date.now()),
          targetPackage: pkg,
          packageName: pkg,
          preScriptId: document.getElementById('preSel').value || null,
          postScriptId: document.getElementById('postSel').value || null,
          webViewUrl: document.getElementById('webViewUrl').value.trim(),
          dynamicLibraryIds: Array.from(selectedLibs),
          fridaGadget: {
            enabled: document.getElementById('fridaEnabled').checked,
            mode: document.getElementById('fridaMode').value,
            host: document.getElementById('fridaHost').value.trim() || '127.0.0.1',
            port: Number(document.getElementById('fridaPort').value) || 27042,
            onLoad: document.getElementById('fridaOnLoad').value,
          },
        };
        flagDefs.forEach(([k]) => { next[k] = document.getElementById('flag_' + k).checked; });
        vscode.postMessage({ type: 'save', config: next });
      });

      document.getElementById('restartBtn').addEventListener('click', () => {
        const pkg = document.getElementById('pkgInput').value.trim();
        if (pkg) vscode.postMessage({ type: 'restart', packageName: pkg });
      });
      document.getElementById('forceStopBtn').addEventListener('click', () => {
        const pkg = document.getElementById('pkgInput').value.trim();
        if (pkg) vscode.postMessage({ type: 'forceStop', packageName: pkg });
      });
    </script>
  </body></html>`;

  if (reused) return;

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      if (msg.type === 'save' && msg.config) {
        const nextCfg = msg.config as PackageConfig;
        await client.request('configs.upsert', { deviceId, config: nextCfg });
        if (nextCfg.fridaGadget) {
          await client.configureFrida(deviceId, nextCfg.targetPackage, nextCfg.fridaGadget as FridaGadgetConfig).catch(() => {});
        }
        vscode.window.showInformationMessage(`Saved config for ${nextCfg.targetPackage}`);
        await onChanged();
      } else if (msg.type === 'toggleEnabled' && msg.id) {
        await client.request('configs.toggle', { deviceId, id: msg.id, field: 'enabled', value: Boolean(msg.value) });
        await onChanged();
      } else if (msg.type === 'restart' && msg.packageName) {
        await client.request('apps.restart', { deviceId, packageName: msg.packageName });
        vscode.window.showInformationMessage(`Restarted ${msg.packageName}`);
      } else if (msg.type === 'forceStop' && msg.packageName) {
        await client.forceStopApp(deviceId, msg.packageName);
        vscode.window.showInformationMessage(`Force-stopped ${msg.packageName}`);
      }
    } catch (err: unknown) {
      vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
  });
}
