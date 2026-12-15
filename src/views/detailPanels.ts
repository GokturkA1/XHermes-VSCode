import * as vscode from 'vscode';
import {
  DynamicLibrary,
  InstalledBundle,
  PackageConfig,
  SavedScript,
  XhmpClient,
} from '../protocol/xhmpClient';

interface InstalledApp {
  packageName: string;
  label: string;
  isReactNative: boolean;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtSize(bytes?: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const BASE_CSS = `
  body {
    font-family: var(--vscode-font-family);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 18px 22px;
    margin: 0;
  }
  h1 { font-size: 20px; margin: 0 0 4px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  h2 { font-size: 13px; margin: 0 0 10px; color: var(--vscode-textLink-foreground); text-transform: uppercase; letter-spacing: 0.6px; }
  .sub { font-size: 12px; opacity: 0.78; font-family: var(--vscode-editor-font-family); }
  .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; padding-bottom: 14px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 16px; }
  .card { background: var(--vscode-sideBar-background); border: 1px solid var(--vscode-panel-border); border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
  .kv { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 8px 10px; }
  .kv .k { font-size: 10px; text-transform: uppercase; opacity: 0.68; font-weight: 700; }
  .kv .v { font-size: 12px; font-family: var(--vscode-editor-font-family); margin-top: 3px; word-break: break-all; }
  .pill { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .pill.ok { background: rgba(78, 201, 140, 0.2); color: #6fe3a8; }
  .pill.err { background: rgba(244, 135, 113, 0.2); color: #f48771; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  button {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 6px;
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.danger { background: rgba(244, 135, 113, 0.22); color: #f48771; }
  input, select {
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 12px;
  }
  pre {
    background: var(--vscode-editor-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
    padding: 12px;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
    overflow: auto;
    max-height: 280px;
    margin: 0;
  }
  .sym-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 7px; margin-top: 10px; max-height: 460px; overflow-y: auto; }
  .sym { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 7px; padding: 7px 10px; font-family: var(--vscode-editor-font-family); font-size: 11.5px; display: flex; justify-content: space-between; gap: 8px; cursor: pointer; }
  .sym:hover { border-color: var(--vscode-focusBorder); }
  .sym .n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #6fe3a8; }
  .sym.obj .n { color: var(--vscode-foreground); opacity: 0.78; }
  .apps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 9px; margin-top: 10px; }
  .app-tile { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 10px 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .app-tile.cfg { border-color: rgba(111, 227, 168, 0.45); }
  .switch-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); margin-bottom: 6px; }
`;

export function openBundleDetailPanel(
  client: XhmpClient,
  deviceId: string,
  bundle: InstalledBundle,
  onChanged: () => Promise<void>,
): void {
  const panel = vscode.window.createWebviewPanel(
    'xhermesBundleDetail',
    `Module: ${bundle.name}`,
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );

  const settings = (bundle as any).settings || {};
  const flags = [
    ['Block Original Bundle', Boolean(settings.blockOriginalBundle)],
    ['Inject WebView', Boolean(settings.injectWebView)],
    ['WebView Debugging', Boolean(settings.enableWebViewDebugging)],
    ['Hollow Process', Boolean(settings.hollowProcess)],
  ];

  const optsSchema = Array.isArray(bundle.optionsSchema) ? bundle.optionsSchema : [];
  const optsValues = bundle.optionValues || {};
  const optionsCard = optsSchema.length
    ? `<div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <h2 style="margin:0">Module Options (${optsSchema.length})</h2>
          <button id="saveOptsBtn">Save Options</button>
        </div>
        ${optsSchema
          .map((opt) => {
            const val = opt.key in optsValues ? optsValues[opt.key] : opt.default;
            if (opt.type === 'boolean') {
              return `<div class="switch-row">
                <div><strong>${esc(opt.label)}</strong>${opt.description ? `<div class="sub">${esc(opt.description)}</div>` : ''}</div>
                <input type="checkbox" data-opt-key="${esc(opt.key)}" data-opt-type="boolean" ${val ? 'checked' : ''} />
              </div>`;
            }
            if (opt.type === 'select') {
              return `<div class="kv" style="margin-bottom:8px">
                <div class="k">${esc(opt.label)}${opt.description ? ` — ${esc(opt.description)}` : ''}</div>
                <select data-opt-key="${esc(opt.key)}" data-opt-type="select" style="width:100%;margin-top:4px">
                  ${(opt.choices || []).map((c) => `<option value="${esc(c)}" ${String(val ?? '') === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                </select>
              </div>`;
            }
            return `<div class="kv" style="margin-bottom:8px">
              <div class="k">${esc(opt.label)}${opt.description ? ` — ${esc(opt.description)}` : ''}</div>
              <input data-opt-key="${esc(opt.key)}" data-opt-type="${esc(opt.type)}" type="${opt.type === 'number' ? 'number' : 'text'}" value="${esc(val ?? '')}" style="width:100%;margin-top:4px;box-sizing:border-box" />
            </div>`;
          })
          .join('')}
      </div>`
    : '';

  panel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><style>${BASE_CSS}</style></head>
<body>
  <div class="header">
    <div>
      <h1>${esc(bundle.name)} <span class="pill">v${esc(bundle.version)}</span></h1>
      <div class="sub">ID: ${esc(bundle.id)} • Target: ${esc(bundle.targetPackage)}</div>
    </div>
    <div class="row">
      <button id="restartBtn" class="secondary">↻ Restart App</button>
      <button id="toggleBtn">${bundle.enabled ? '● Active (Disable)' : '○ Inactive (Enable)'}</button>
      <button id="delBtn" class="danger">Uninstall Module</button>
    </div>
  </div>
  ${optionsCard}
  ${bundle.description ? `<div class="card"><h2>Description</h2><div>${esc(bundle.description)}</div></div>` : ''}
  <div class="card">
    <h2>Module Information</h2>
    <div class="grid">
      <div class="kv"><div class="k">Target Package</div><div class="v">${esc(bundle.targetPackage)}</div></div>
      <div class="kv"><div class="k">Author</div><div class="v">${esc(bundle.author || '—')}</div></div>
      <div class="kv"><div class="k">Manifest</div><div class="v">v${esc(bundle.manifestVersion || 1)}</div></div>
      <div class="kv"><div class="k">Installed At</div><div class="v">${bundle.installedAt ? esc(new Date(bundle.installedAt).toLocaleString()) : '—'}</div></div>
    </div>
  </div>
  <div class="card">
    <h2>Scope Settings</h2>
    <div class="row">
      ${flags.map(([k, on]) => `<span class="pill ${on ? 'ok' : ''}">${on ? '✓' : '✕'} ${k}</span>`).join('')}
      ${settings.webViewUrl ? `<span class="pill">URL: ${esc(settings.webViewUrl)}</span>` : ''}
    </div>
  </div>
  <div class="card">
    <h2>Embedded .so Libraries (${(bundle.libraries || []).length})</h2>
    ${(bundle.libraries || []).length
      ? `<div class="grid">${bundle.libraries.map((l, idx) => `<div class="kv"><div class="row" style="justify-content:space-between;align-items:center;gap:8px"><div style="min-width:0;flex:1"><div class="k">${esc(l.loadStage)} • ${esc(l.abi)}</div><div class="v">${esc(l.name)} (${fmtSize(l.sizeBytes)})</div></div><button class="secondary" data-lib-idx="${idx}" style="padding:4px 8px;font-size:11px">ƒ Symbols</button></div></div>`).join('')}</div>`
      : '<div class="sub">No embedded libraries.</div>'}
  </div>
  ${bundle.preScript ? `<div class="card"><h2>Pre-Script</h2><pre>${esc(bundle.preScript)}</pre></div>` : ''}
  ${bundle.postScript ? `<div class="card"><h2>Post-Script</h2><pre>${esc(bundle.postScript)}</pre></div>` : ''}
  <script>
    const vscode = acquireVsCodeApi();
    document.getElementById('restartBtn').onclick = () => vscode.postMessage({ cmd: 'restart' });
    document.getElementById('toggleBtn').onclick = () => vscode.postMessage({ cmd: 'toggle' });
    document.getElementById('delBtn').onclick = () => vscode.postMessage({ cmd: 'delete' });
    document.querySelectorAll('[data-lib-idx]').forEach((btn) => {
      btn.onclick = () => vscode.postMessage({ cmd: 'inspectLib', idx: Number(btn.getAttribute('data-lib-idx')) });
    });
    const saveOptsBtn = document.getElementById('saveOptsBtn');
    if (saveOptsBtn) {
      saveOptsBtn.onclick = () => {
        const optionValues = {};
        document.querySelectorAll('[data-opt-key]').forEach((el) => {
          const k = el.getAttribute('data-opt-key');
          const t = el.getAttribute('data-opt-type');
          if (t === 'boolean') optionValues[k] = Boolean(el.checked);
          else if (t === 'number') optionValues[k] = Number(el.value) || 0;
          else optionValues[k] = el.value;
        });
        vscode.postMessage({ cmd: 'saveOptions', optionValues });
      };
    }
  </script>
</body></html>`;

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      if (msg.cmd === 'inspectLib') {
        const bl = (bundle.libraries || [])[Number(msg.idx)];
        if (bl) {
          await openLibraryDetailPanel(client, deviceId, bl, onChanged);
        }
      } else if (msg.cmd === 'restart') {
        await client.request('apps.restart', { deviceId, packageName: bundle.targetPackage });
        vscode.window.showInformationMessage(`Restarted: ${bundle.targetPackage}`);
      } else if (msg.cmd === 'saveOptions') {
        await client.request('bundles.setOptions', { deviceId, id: bundle.id, optionValues: msg.optionValues || {} });
        await onChanged();
        vscode.window.showInformationMessage(`Module options saved: ${bundle.name}`);
      } else if (msg.cmd === 'toggle') {
        await client.request('bundles.toggle', { deviceId, id: bundle.id, enabled: !bundle.enabled });
        await onChanged();
        panel.dispose();
        vscode.window.showInformationMessage(`Module '${bundle.name}' ${!bundle.enabled ? 'enabled' : 'disabled'}.`);
      } else if (msg.cmd === 'delete') {
        const ok = await vscode.window.showWarningMessage(`Uninstall module '${bundle.name}'?`, { modal: true }, 'Uninstall');
        if (ok !== 'Uninstall') return;
        await client.request('bundles.delete', { deviceId, id: bundle.id });
        await onChanged();
        panel.dispose();
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`Module action failed: ${err.message}`);
    }
  });
}

export async function openLibraryDetailPanel(
  client: XhmpClient,
  deviceId: string,
  lib: DynamicLibrary,
  onChanged: () => Promise<void>,
): Promise<void> {
  const panel = vscode.window.createWebviewPanel(
    'xhermesLibDetail',
    `.so: ${lib.name}`,
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );

  let symHtml = '<div class="sub">Loading ELF symbols…</div>';
  let symData: { functions: string[]; objects: string[]; other: string[]; total: number } | null = null;
  let symError = '';

  try {
    const res = await client.request<{ symbols: { functions: string[]; objects: string[]; other: string[]; total: number } }>(
      'libs.symbols',
      { deviceId, fileName: lib.fileName, id: lib.id },
      20000,
    );
    symData = res.symbols || { functions: [], objects: [], other: [], total: 0 };
  } catch (err: any) {
    symError = String(err?.message || 'Failed to read symbols');
  }

  if (symError) {
    symHtml = `<div class="pill err">${esc(symError)}</div>`;
  } else if (symData) {
    const objs = [...(symData.objects || []), ...(symData.other || [])];
    symHtml = `
      <div class="row" style="margin-bottom:8px">
        <input id="symSearch" type="search" placeholder="Search symbols (e.g., sum, JNI_OnLoad)..." style="flex:1" />
        <span class="pill ok">${symData.functions.length} fn • ${objs.length} obj • Total ${symData.total}</span>
      </div>
      <div id="symGrid" class="sym-grid"></div>
    `;
  }

  panel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><style>${BASE_CSS}</style></head>
<body>
  <div class="header">
    <div>
      <h1>${esc(lib.name)} <span class="pill">${esc(lib.abi)}</span></h1>
      <div class="sub">${esc(lib.fileName)} • Stage: ${esc(lib.loadStage)}</div>
    </div>
    <div class="row">
      <button id="toggleBtn">${lib.enabled ? '● Active (Disable)' : '○ Inactive (Enable)'}</button>
      <button id="delBtn" class="danger">Delete</button>
    </div>
  </div>
  <div class="card">
    <h2>Library Information</h2>
    <div class="grid">
      <div class="kv"><div class="k">Display Name</div><div class="v">${esc(lib.name)}</div></div>
      <div class="kv"><div class="k">File Name</div><div class="v">${esc(lib.fileName)}</div></div>
      <div class="kv"><div class="k">Stage</div><div class="v">${esc(lib.loadStage)}</div></div>
      <div class="kv"><div class="k">ABI</div><div class="v">${esc(lib.abi)}</div></div>
      <div class="kv"><div class="k">Size</div><div class="v">${fmtSize(lib.sizeBytes)}</div></div>
      <div class="kv"><div class="k">Hermes Export</div><div class="v">${esc(lib.hermesExportHint || '—')}</div></div>
    </div>
    ${lib.sha256 ? `<div class="kv" style="margin-top:8px"><div class="k">SHA-256</div><div class="v">${esc(lib.sha256)}</div></div>` : ''}
  </div>
  <div class="card">
    <h2>Exported ELF Symbols (.dynsym)</h2>
    ${symHtml}
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    const libName = ${JSON.stringify(lib.name)};
    const fns = ${JSON.stringify(symData?.functions || [])};
    const objs = ${JSON.stringify([...(symData?.objects || []), ...(symData?.other || [])])};
    function escHtml(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    document.getElementById('toggleBtn').onclick = () => vscode.postMessage({ cmd: 'toggle' });
    document.getElementById('delBtn').onclick = () => vscode.postMessage({ cmd: 'delete' });

    const grid = document.getElementById('symGrid');
    const search = document.getElementById('symSearch');
    function render() {
      if (!grid) return;
      const q = (search?.value || '').trim().toLowerCase();
      const ff = fns.filter(s => !q || s.toLowerCase().includes(q)).slice(0, 400);
      const oo = objs.filter(s => !q || s.toLowerCase().includes(q)).slice(0, 150);
      grid.innerHTML = [
        ...ff.map(s => '<div class="sym" data-fn="1" data-s="' + escHtml(s) + '"><span class="n">fn ' + escHtml(s) + '</span><span>bind()</span></div>'),
        ...oo.map(s => '<div class="sym obj" data-fn="0" data-s="' + escHtml(s) + '"><span class="n">obj ' + escHtml(s) + '</span><span>copy</span></div>')
      ].join('') || '<div class="sub">No matching symbols found.</div>';
      grid.querySelectorAll('.sym').forEach(el => {
        el.onclick = () => {
          const sym = el.getAttribute('data-s');
          const isFn = el.getAttribute('data-fn') === '1';
          const text = isFn ? 'const ' + sym.replace(/[^a-zA-Z0-9_$]/g, '_') + ' = globalThis.__XHermes.bind("' + libName + '", "' + sym + '", "i32", []);' : sym;
          vscode.postMessage({ cmd: 'copy', text, sym });
        };
      });
    }
    if (search) search.addEventListener('input', render);
    render();
  </script>
</body></html>`;

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      if (msg.cmd === 'copy') {
        await vscode.env.clipboard.writeText(msg.text);
        vscode.window.showInformationMessage(`Copied to clipboard: ${msg.sym}`);
      } else if (msg.cmd === 'toggle') {
        await client.request('libs.upsert', { deviceId, lib: { ...lib, enabled: !lib.enabled } });
        await onChanged();
        panel.dispose();
      } else if (msg.cmd === 'delete') {
        const ok = await vscode.window.showWarningMessage(`Delete library '${lib.name}'?`, { modal: true }, 'Delete');
        if (ok !== 'Delete') return;
        await client.request('libs.delete', { deviceId, id: lib.id });
        await onChanged();
        panel.dispose();
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`Library error: ${err.message}`);
    }
  });
}

export async function openAppsManagerPanel(
  client: XhmpClient,
  deviceId: string,
  initialConfigs: PackageConfig[],
  scripts: SavedScript[],
  focusConfigId: string | null,
  onChanged: () => Promise<void>,
): Promise<void> {
  const panel = vscode.window.createWebviewPanel(
    'xhermesAppsManager',
    'XHermes: Device Applications',
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );

  let configs = [...initialConfigs];
  let installedApps: InstalledApp[] = [];
  let hooked: string[] = [];
  let selectedId = focusConfigId;
  let currentSearch = '';
  let currentRnOnly = true;

  try {
    const [appsRes, hookedRes] = await Promise.all([
      client.request<{ apps: InstalledApp[] }>('apps.list', { deviceId }, 20000).catch(() => ({ apps: [] })),
      client.request<{ packages: string[] }>('apps.hooked', { deviceId }).catch(() => ({ packages: [] })),
    ]);
    installedApps = appsRes?.apps || [];
    hooked = hookedRes?.packages || [];
  } catch {}

  const renderHtml = () => {
    const activeCfg = configs.find((c) => c.id === selectedId) || null;
    const preScripts = scripts.filter((s) => s.type === 'pre');
    const postScripts = scripts.filter((s) => s.type === 'post');

    const cfgCard = activeCfg
      ? `<div class="card">
          <div class="row" style="justify-content:space-between;margin-bottom:10px">
            <h2 style="margin:0">Target: ${esc(activeCfg.targetPackage)}</h2>
            <div class="row">
              <span class="pill ${hooked.includes(activeCfg.targetPackage) ? 'ok' : 'err'}">${hooked.includes(activeCfg.targetPackage) ? 'LSP ✓ In Scope' : 'Out of Scope'}</span>
              <button class="secondary" onclick="post('restartApp', { packageName: '${esc(activeCfg.targetPackage)}' })">↻ Restart</button>
              <button class="danger" onclick="post('deleteCfg', { id: '${esc(activeCfg.id)}' })">Remove</button>
            </div>
          </div>
          ${[
            ['enabled', 'Enable Injection'],
            ['blockOriginalBundle', 'Block Original Bundle'],
            ['injectWebView', 'Inject WebView'],
            ['enableWebViewDebugging', 'WebView Debugging'],
            ['hollowProcess', 'Hollow Process'],
            ['dynamicLibrariesEnabled', 'Dynamic Library Injection (.so)'],
          ]
            .map(
              ([f, lbl]) => `
            <div class="switch-row">
              <span>${lbl}</span>
              <button class="${(activeCfg as any)[f] ? '' : 'secondary'}" onclick="post('toggleField', { id: '${esc(activeCfg.id)}', field: '${f}', value: ${!(activeCfg as any)[f]} })">
                ${(activeCfg as any)[f] ? '● On' : '○ Off'}
              </button>
            </div>`,
            )
            .join('')}
          ${
            activeCfg.injectWebView
              ? `<div class="row" style="margin-top:8px">
                  <input id="webViewUrlInput" type="url" value="${esc(activeCfg.webViewUrl || '')}" placeholder="https://example.com" style="flex:1" />
                  <button onclick="post('saveWebViewUrl', { id: '${esc(activeCfg.id)}', url: document.getElementById('webViewUrlInput').value })">Save URL</button>
                </div>`
              : ''
          }
          <div class="grid" style="margin-top:8px">
            <div class="kv">
              <div class="k">Pre-Script</div>
              <select style="width:100%;margin-top:4px" onchange="post('assignScript', { id: '${esc(activeCfg.id)}', key: 'preScriptId', val: this.value })">
                <option value="">(None)</option>
                ${preScripts.map((s) => `<option value="${esc(s.id)}" ${activeCfg.preScriptId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            </div>
            <div class="kv">
              <div class="k">Post-Script</div>
              <select style="width:100%;margin-top:4px" onchange="post('assignScript', { id: '${esc(activeCfg.id)}', key: 'postScriptId', val: this.value })">
                <option value="">(None)</option>
                ${postScripts.map((s) => `<option value="${esc(s.id)}" ${activeCfg.postScriptId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            </div>
          </div>
        </div>`
      : '';

    panel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><style>${BASE_CSS}</style></head>
<body>
  <div class="header">
    <div>
      <h1>Device Applications</h1>
      <div class="sub">${installedApps.length} installed apps • ${installedApps.filter((a) => a.isReactNative).length} React Native • ${configs.length} configured targets</div>
    </div>
  </div>
  ${cfgCard}
  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h2 style="margin:0">Installed Apps</h2>
      <div class="row">
        <input id="appSearch" type="search" value="${esc(currentSearch)}" placeholder="Search app or package..." />
        <button id="rnBtn" class="${currentRnOnly ? '' : 'secondary'}">${currentRnOnly ? '✓ RN Only' : 'All Apps'}</button>
      </div>
    </div>
    <div id="appsGrid" class="apps-grid"></div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    function escHtml(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    const apps = ${JSON.stringify(installedApps)};
    const configs = ${JSON.stringify(configs)};
    let rnOnly = ${JSON.stringify(currentRnOnly)};
    const grid = document.getElementById('appsGrid');
    const search = document.getElementById('appSearch');
    const rnBtn = document.getElementById('rnBtn');

    function post(cmd, data) {
      vscode.postMessage({ cmd, ...data, _search: search?.value || '', _rnOnly: rnOnly });
    }

    function draw() {
      const q = (search.value || '').trim().toLowerCase();
      const list = apps.filter(a => (!rnOnly || a.isReactNative) && (!q || (a.label||'').toLowerCase().includes(q) || a.packageName.toLowerCase().includes(q))).slice(0, 120);
      grid.innerHTML = list.map(a => {
        const cfg = configs.find(c => c.targetPackage.toLowerCase() === a.packageName.toLowerCase());
        const badge = a.isReactNative ? ' <span class="pill">RN</span>' : '';
        const safePkg = escHtml(a.packageName);
        const safeLabel = escHtml(a.label);
        const act = cfg
          ? '<div class="row"><button class="' + (cfg.enabled ? '' : 'secondary') + '" data-act="toggle" data-id="' + escHtml(cfg.id) + '" data-val="' + (!cfg.enabled) + '">' + (cfg.enabled ? 'On' : 'Off') + '</button><button class="secondary" data-act="select" data-id="' + escHtml(cfg.id) + '">Config</button></div>'
          : '<button data-act="add" data-pkg="' + safePkg + '">+ Add</button>';
        return '<div class="app-tile ' + (cfg ? 'cfg' : '') + '"><div style="min-width:0;flex:1"><div style="font-weight:700;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + safeLabel + badge + '</div><div class="sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + safePkg + '</div></div>' + act + '</div>';
      }).join('') || '<div class="sub">No matching apps found.</div>';

      grid.querySelectorAll('[data-act]').forEach(btn => {
        btn.onclick = () => {
          const act = btn.getAttribute('data-act');
          if (act === 'toggle') post('toggleField', { id: btn.getAttribute('data-id'), field: 'enabled', value: btn.getAttribute('data-val') === 'true' });
          else if (act === 'select') post('selectCfg', { id: btn.getAttribute('data-id') });
          else if (act === 'add') post('addApp', { pkg: btn.getAttribute('data-pkg') });
        };
      });
    }
    rnBtn.onclick = () => {
      rnOnly = !rnOnly;
      rnBtn.textContent = rnOnly ? '✓ RN Only' : 'All Apps';
      rnBtn.className = rnOnly ? '' : 'secondary';
      draw();
    };
    search.addEventListener('input', draw);
    draw();
  </script>
</body></html>`;
  };

  renderHtml();

  panel.webview.onDidReceiveMessage(async (msg) => {
    if (typeof msg._search === 'string') currentSearch = msg._search;
    if (typeof msg._rnOnly === 'boolean') currentRnOnly = msg._rnOnly;
    try {
      if (msg.cmd === 'selectCfg') {
        selectedId = msg.id;
        renderHtml();
      } else if (msg.cmd === 'addApp') {
        const newCfg: PackageConfig = {
          id: `cfg-vsc-${Math.random().toString(36).slice(2, 9)}`,
          targetPackage: msg.pkg,
          enabled: true,
          preScriptId: scripts.find((s) => s.type === 'pre')?.id || null,
          postScriptId: scripts.find((s) => s.type === 'post')?.id || null,
          preScriptEnabled: true,
          postScriptEnabled: true,
          blockOriginalBundle: false,
          injectWebView: false,
          enableWebViewDebugging: false,
          webViewUrl: '',
          hollowProcess: false,
        };
        await client.request('configs.upsert', { deviceId, config: newCfg });
        configs = [...configs, newCfg];
        selectedId = newCfg.id;
        await onChanged();
        renderHtml();
      } else if (msg.cmd === 'toggleField') {
        await client.request('configs.toggle', { deviceId, id: msg.id, field: msg.field, value: msg.value });
        configs = configs.map((c) => (c.id === msg.id ? { ...c, [msg.field]: msg.value } : c));
        await onChanged();
        renderHtml();
      } else if (msg.cmd === 'saveWebViewUrl') {
        const target = configs.find((c) => c.id === msg.id);
        if (!target) return;
        const updated = { ...target, webViewUrl: String(msg.url || '').trim() };
        await client.request('configs.upsert', { deviceId, config: updated });
        configs = configs.map((c) => (c.id === msg.id ? updated : c));
        await onChanged();
        vscode.window.showInformationMessage('WebView URL saved.');
        renderHtml();
      } else if (msg.cmd === 'assignScript') {
        const target = configs.find((c) => c.id === msg.id);
        if (!target) return;
        const updated = { ...target, [msg.key]: msg.val || null };
        await client.request('configs.upsert', { deviceId, config: updated });
        configs = configs.map((c) => (c.id === msg.id ? updated : c));
        await onChanged();
        renderHtml();
      } else if (msg.cmd === 'restartApp') {
        const res = await client.request<{ ok: boolean; usedRoot?: boolean }>('apps.restart', {
          deviceId,
          packageName: msg.packageName,
        });
        vscode.window.showInformationMessage(
          `Restarted: ${msg.packageName}${res?.usedRoot ? ' (root)' : ''}`,
        );
      } else if (msg.cmd === 'deleteCfg') {
        await client.request('configs.delete', { deviceId, id: msg.id });
        configs = configs.filter((c) => c.id !== msg.id);
        if (selectedId === msg.id) selectedId = null;
        await onChanged();
        renderHtml();
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`App configuration error: ${err.message}`);
    }
  });
}
