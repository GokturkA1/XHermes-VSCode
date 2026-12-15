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
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 16px; margin: 0; }
  h2 { margin: 0 0 6px; font-size: 16px; }
  h3 { margin: 14px 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.4px; opacity: 0.8; }
  .card { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 12px; margin-bottom: 12px; background: var(--vscode-sideBar-background); }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .between { justify-content: space-between; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .muted { opacity: 0.72; font-size: 12px; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 5px; padding: 6px 12px; cursor: pointer; font-size: 12px; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.danger { background: var(--vscode-errorForeground); color: #fff; }
  input[type="text"], input[type="number"], input[type="search"], select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 4px; padding: 5px 8px; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; font-family: var(--vscode-editor-font-family); font-size: 12px; }
  th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; }
  label.chk { display: flex; align-items: center; gap: 6px; font-size: 12px; cursor: pointer; }
`;

export function openBundleDetailPanel(
  registry: PanelRegistry,
  client: XhmpClient,
  deviceId: string,
  initialBundle: InstalledBundle,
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
    const libs = bundle.libraries ?? [];
    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">${buildCspMeta(nonce)}<style>${BASE_CSS}</style></head><body>
      <div class="card row between">
        <div>
          <h2>${escapeHtml(bundle.name)} <span class="pill">v${escapeHtml(bundle.version)}</span></h2>
          <div class="muted">${escapeHtml(bundle.id)} • ${escapeHtml(bundle.targetPackage)}</div>
          ${bundle.description ? `<p style="margin:6px 0 0">${escapeHtml(bundle.description)}</p>` : ''}
        </div>
        <div class="row">
          <button id="toggleBtn" class="secondary">${bundle.enabled ? 'Disable' : 'Enable'}</button>
          <button id="deleteBtn" class="danger">Uninstall</button>
        </div>
      </div>

      ${
        opts.length > 0
          ? `<div class="card"><h3>Options</h3><div id="optsContainer"></div><div style="margin-top:10px"><button id="saveOptsBtn">Save Options</button></div></div>`
          : ''
      }

      ${
        libs.length > 0
          ? `<div class="card"><h3>Embedded .so Libraries</h3><div id="libsContainer"></div></div>`
          : ''
      }

      <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const state = ${safeJsonForScript({ opts, values: bundle.optionValues ?? {}, libs, bundleId: bundle.id })};

        document.getElementById('toggleBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'toggle' }));
        document.getElementById('deleteBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'delete' }));

        const optsRoot = document.getElementById('optsContainer');
        if (optsRoot) {
          state.opts.forEach((opt) => {
            const row = document.createElement('div');
            row.className = 'row between';
            row.style.marginBottom = '8px';
            const lbl = document.createElement('span');
            lbl.textContent = opt.label;
            row.appendChild(lbl);
            const cur = state.values[opt.key] ?? opt.default ?? '';
            if (opt.type === 'boolean') {
              const inp = document.createElement('input');
              inp.type = 'checkbox';
              inp.checked = Boolean(cur);
              inp.dataset.key = opt.key;
              row.appendChild(inp);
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

        const libsRoot = document.getElementById('libsContainer');
        if (libsRoot) {
          state.libs.forEach((lib) => {
            const row = document.createElement('div');
            row.className = 'row between';
            row.style.marginBottom = '6px';
            const info = document.createElement('span');
            info.textContent = (lib.name || lib.fileName) + ' (' + (lib.abi || 'any') + ' • ' + (lib.loadStage || 'before_bundle') + ')';
            const btn = document.createElement('button');
            btn.className = 'secondary';
            btn.textContent = 'ƒ Symbols';
            btn.addEventListener('click', () => vscode.postMessage({ type: 'inspectLib', lib }));
            row.append(info, btn);
            libsRoot.appendChild(row);
          });
        }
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
            ? `<div class="row"><button id="toggleBtn" class="secondary">${lib.enabled ? 'Disable' : 'Enable'}</button><button id="deleteBtn" class="danger">Delete</button></div>`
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
        document.getElementById('toggleBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'toggle' }));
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
            const td1 = document.createElement('td'); td1.textContent = s.type || 'FUNC';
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
    .request<{ symbols?: ElfSymbolItem[]; error?: string }>('libs.symbols', {
      deviceId,
      fileName: lib.fileName,
    }, 20000)
    .then((res) => {
      if (disposed) return;
      renderHtml({ loading: false, error: res?.error, symbols: res?.symbols ?? [] });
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
  const cfg: PackageConfig = initialConfig ?? {
    id: '',
    targetPackage: '',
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

  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">${buildCspMeta(nonce)}<style>${BASE_CSS}</style></head><body>
    <div class="card">
      <div class="row between">
        <h2>Target App Configuration</h2>
        <div class="row">
          <button id="saveBtn">Save Config</button>
          <button id="restartBtn" class="secondary">↻ Restart</button>
          <button id="forceStopBtn" class="secondary">⏹ Force Stop</button>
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
          <label class="chk"><input id="fridaEnabled" type="checkbox" /> Enable Frida Gadget</label>
          <select id="fridaMode"><option value="listen">listen</option><option value="script">script</option><option value="connect">connect</option></select>
          <input id="fridaHost" type="text" placeholder="127.0.0.1" style="width:120px" />
          <input id="fridaPort" type="number" placeholder="27042" style="width:90px" />
          <select id="fridaOnLoad"><option value="resume">resume</option><option value="wait">wait</option></select>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="row between">
        <h3>Installed Device Apps (${appsRes.apps.length})</h3>
        <input id="appSearch" type="search" placeholder="Search apps..." />
      </div>
      <div id="appsList" style="max-height:240px;overflow:auto;margin-top:8px"></div>
    </div>

    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const data = ${safeJsonForScript({ cfg, scripts, libs, apps: appsRes.apps, hookedPackages })};
      const pkgInput = document.getElementById('pkgInput');
      pkgInput.value = data.cfg.targetPackage || data.cfg.packageName || '';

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
      const flagsGrid = document.getElementById('flagsGrid');
      flagDefs.forEach(([key, label]) => {
        const l = document.createElement('label');
        l.className = 'chk';
        const c = document.createElement('input');
        c.type = 'checkbox';
        c.id = 'flag_' + key;
        c.checked = Boolean(data.cfg[key]);
        l.append(c, document.createTextNode(label));
        flagsGrid.appendChild(l);
      });

      function fillSelect(sel, list, current) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '(None)';
        sel.appendChild(empty);
        list.forEach((s) => {
          const o = document.createElement('option');
          o.value = s.id;
          o.textContent = s.name;
          if (s.id === current) o.selected = true;
          sel.appendChild(o);
        });
      }
      fillSelect(document.getElementById('preSel'), data.scripts.filter(s => s.type === 'pre'), data.cfg.preScriptId);
      fillSelect(document.getElementById('postSel'), data.scripts.filter(s => s.type === 'post'), data.cfg.postScriptId);
      document.getElementById('webViewUrl').value = data.cfg.webViewUrl || '';

      const selectedLibs = new Set(data.cfg.dynamicLibraryIds || []);
      const dynLibsBox = document.getElementById('dynLibsBox');
      data.libs.forEach((lib) => {
        const l = document.createElement('label');
        l.className = 'chk';
        const c = document.createElement('input');
        c.type = 'checkbox';
        c.checked = selectedLibs.has(lib.id);
        c.addEventListener('change', () => {
          if (c.checked) selectedLibs.add(lib.id);
          else selectedLibs.delete(lib.id);
        });
        l.append(c, document.createTextNode(lib.name + ' (' + lib.abi + ')'));
        dynLibsBox.appendChild(l);
      });

      const fg = data.cfg.fridaGadget || { enabled: false, mode: 'listen', host: '127.0.0.1', port: 27042, onLoad: 'resume' };
      document.getElementById('fridaEnabled').checked = Boolean(fg.enabled);
      document.getElementById('fridaMode').value = fg.mode || 'listen';
      document.getElementById('fridaHost').value = fg.host || '127.0.0.1';
      document.getElementById('fridaPort').value = String(fg.port || 27042);
      document.getElementById('fridaOnLoad').value = fg.onLoad || 'resume';

      function renderApps(q) {
        const root = document.getElementById('appsList');
        root.innerHTML = '';
        data.apps
          .filter((a) => !q || a.packageName.toLowerCase().includes(q) || a.appName.toLowerCase().includes(q))
          .slice(0, 60)
          .forEach((a) => {
            const row = document.createElement('div');
            row.className = 'row between';
            row.style.padding = '4px 0';
            const left = document.createElement('span');
            left.textContent = a.appName + (a.isReactNative ? ' ⚛ ' : ' ') + '(' + a.packageName + ')';
            const btn = document.createElement('button');
            btn.className = 'secondary';
            btn.textContent = 'Select';
            btn.addEventListener('click', () => { pkgInput.value = a.packageName; });
            row.append(left, btn);
            root.appendChild(row);
          });
      }
      renderApps('');
      document.getElementById('appSearch').addEventListener('input', (e) => renderApps(String(e.target.value || '').toLowerCase()));

      document.getElementById('saveBtn').addEventListener('click', () => {
        const pkg = pkgInput.value.trim();
        if (!pkg) return;
        const next = {
          id: data.cfg.id || ('cfg-' + Date.now()),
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
        const pkg = pkgInput.value.trim();
        if (pkg) vscode.postMessage({ type: 'restart', packageName: pkg });
      });
      document.getElementById('forceStopBtn').addEventListener('click', () => {
        const pkg = pkgInput.value.trim();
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
