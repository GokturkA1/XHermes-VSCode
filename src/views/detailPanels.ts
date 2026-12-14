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
    `Modül: ${bundle.name}`,
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );

  const settings = (bundle as any).settings || {};
  const flags = [
    ['Block Original Bundle', Boolean(settings.blockOriginalBundle)],
    ['WebView Enjekte Et', Boolean(settings.injectWebView)],
    ['WebView Debugging', Boolean(settings.enableWebViewDebugging)],
    ['Hollow Process', Boolean(settings.hollowProcess)],
  ];

  const optsSchema = Array.isArray(bundle.optionsSchema) ? bundle.optionsSchema : [];
  const optsValues = bundle.optionValues || {};
  const optionsCard = optsSchema.length
    ? `<div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <h2 style="margin:0">Modül Ayarları (${optsSchema.length})</h2>
          <button id="saveOptsBtn">Ayarları Kaydet</button>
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
      <div class="sub">ID: ${esc(bundle.id)} • Hedef: ${esc(bundle.targetPackage)}</div>
    </div>
    <div class="row">
      <button id="restartBtn" class="secondary">↻ Yeniden Başlat</button>
      <button id="toggleBtn">${bundle.enabled ? '● Aktif (Kapat)' : '○ Pasif (Aç)'}</button>
      <button id="delBtn" class="danger">Modülü Kaldır</button>
    </div>
  </div>
  ${optionsCard}
  ${bundle.description ? `<div class="card"><h2>Açıklama</h2><div>${esc(bundle.description)}</div></div>` : ''}
  <div class="card">
    <h2>Modül Bilgileri</h2>
    <div class="grid">
      <div class="kv"><div class="k">Hedef Paket</div><div class="v">${esc(bundle.targetPackage)}</div></div>
      <div class="kv"><div class="k">Yazar</div><div class="v">${esc(bundle.author || '—')}</div></div>
      <div class="kv"><div class="k">Manifest</div><div class="v">v${esc(bundle.manifestVersion || 1)}</div></div>
      <div class="kv"><div class="k">Kurulum</div><div class="v">${bundle.installedAt ? esc(new Date(bundle.installedAt).toLocaleString()) : '—'}</div></div>
    </div>
  </div>
  <div class="card">
    <h2>Kapsam Ayarları</h2>
    <div class="row">
      ${flags.map(([k, on]) => `<span class="pill ${on ? 'ok' : ''}">${on ? '✓' : '✕'} ${k}</span>`).join('')}
      ${settings.webViewUrl ? `<span class="pill">URL: ${esc(settings.webViewUrl)}</span>` : ''}
    </div>
  </div>
  <div class="card">
    <h2>Gömülü .so Kütüphaneleri (${(bundle.libraries || []).length})</h2>
    ${(bundle.libraries || []).length
      ? `<div class="grid">${bundle.libraries.map((l, idx) => `<div class="kv"><div class="row" style="justify-content:space-between;align-items:center;gap:8px"><div style="min-width:0;flex:1"><div class="k">${esc(l.loadStage)} • ${esc(l.abi)}</div><div class="v">${esc(l.name)} (${fmtSize(l.sizeBytes)})</div></div><button class="secondary" data-lib-idx="${idx}" style="padding:4px 8px;font-size:11px">ƒ Semboller</button></div></div>`).join('')}</div>`
      : '<div class="sub">Gömülü kütüphane yok.</div>'}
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
        vscode.window.showInformationMessage(`Yeniden başlatıldı: ${bundle.targetPackage}`);
      } else if (msg.cmd === 'saveOptions') {
        await client.request('bundles.setOptions', { deviceId, id: bundle.id, optionValues: msg.optionValues || {} });
        await onChanged();
        vscode.window.showInformationMessage(`Modül ayarları kaydedildi: ${bundle.name}`);
      } else if (msg.cmd === 'toggle') {
        await client.request('bundles.toggle', { deviceId, id: bundle.id, enabled: !bundle.enabled });
        await onChanged();
        panel.dispose();
        vscode.window.showInformationMessage(`Modül '${bundle.name}' ${!bundle.enabled ? 'etkinleştirildi' : 'devre dışı bırakıldı'}.`);
      } else if (msg.cmd === 'delete') {
        const ok = await vscode.window.showWarningMessage(`'${bundle.name}' modülü kaldırılsın mı?`, { modal: true }, 'Kaldır');
        if (ok !== 'Kaldır') return;
        await client.request('bundles.delete', { deviceId, id: bundle.id });
        await onChanged();
        panel.dispose();
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`Modül işlemi hatası: ${err.message}`);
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

  let symHtml = '<div class="sub">ELF sembolleri yükleniyor…</div>';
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
    symError = String(err?.message || 'Semboller okunamadı');
    if (symError.includes('Method not found')) {
      symError = 'ELF sembol listesi için cihazda XHermes Android v1.3.6+ kurulu olmalıdır.';
    }
  }

  if (symError) {
    symHtml = `<div class="pill err">${esc(symError)}</div>`;
  } else if (symData) {
    const objs = [...(symData.objects || []), ...(symData.other || [])];
    symHtml = `
      <div class="row" style="margin-bottom:8px">
        <input id="symSearch" type="search" placeholder="Sembol ara (örn: sum, JNI_OnLoad)..." style="flex:1" />
        <span class="pill ok">${symData.functions.length} fn • ${objs.length} obj • Toplam ${symData.total}</span>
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
      <div class="sub">${esc(lib.fileName)} • Aşama: ${esc(lib.loadStage)}</div>
    </div>
    <div class="row">
      <button id="toggleBtn">${lib.enabled ? '● Aktif (Kapat)' : '○ Pasif (Aç)'}</button>
      <button id="delBtn" class="danger">Sil</button>
    </div>
  </div>
  <div class="card">
    <h2>Kütüphane Bilgileri</h2>
    <div class="grid">
      <div class="kv"><div class="k">Görünen Ad</div><div class="v">${esc(lib.name)}</div></div>
      <div class="kv"><div class="k">Dosya Adı</div><div class="v">${esc(lib.fileName)}</div></div>
      <div class="kv"><div class="k">Aşama</div><div class="v">${esc(lib.loadStage)}</div></div>
      <div class="kv"><div class="k">ABI</div><div class="v">${esc(lib.abi)}</div></div>
      <div class="kv"><div class="k">Boyut</div><div class="v">${fmtSize(lib.sizeBytes)}</div></div>
      <div class="kv"><div class="k">Hermes Export</div><div class="v">${esc(lib.hermesExportHint || '—')}</div></div>
    </div>
    ${lib.sha256 ? `<div class="kv" style="margin-top:8px"><div class="k">SHA-256</div><div class="v">${esc(lib.sha256)}</div></div>` : ''}
  </div>
  <div class="card">
    <h2>Dışa Aktarılan ELF Sembolleri (.dynsym)</h2>
    ${symHtml}
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    const libName = ${JSON.stringify(lib.name)};
    const fns = ${JSON.stringify(symData?.functions || [])};
    const objs = ${JSON.stringify([...(symData?.objects || []), ...(symData?.other || [])])};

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
        ...ff.map(s => '<div class="sym" data-fn="1" data-s="' + s.replace(/"/g, '&quot;') + '"><span class="n">fn ' + s + '</span><span>bind()</span></div>'),
        ...oo.map(s => '<div class="sym obj" data-fn="0" data-s="' + s.replace(/"/g, '&quot;') + '"><span class="n">obj ' + s + '</span><span>kopyala</span></div>')
      ].join('') || '<div class="sub">Eşleşen sembol bulunamadı.</div>';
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
        vscode.window.showInformationMessage(`Panoya kopyalandı: ${msg.sym}`);
      } else if (msg.cmd === 'toggle') {
        await client.request('libs.upsert', { deviceId, lib: { ...lib, enabled: !lib.enabled } });
        await onChanged();
        panel.dispose();
      } else if (msg.cmd === 'delete') {
        const ok = await vscode.window.showWarningMessage(`'${lib.name}' silinsin mi?`, { modal: true }, 'Sil');
        if (ok !== 'Sil') return;
        await client.request('libs.delete', { deviceId, id: lib.id });
        await onChanged();
        panel.dispose();
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`Kütüphane hatası: ${err.message}`);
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
    'XHermes: Cihaz Uygulamaları',
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );

  let configs = [...initialConfigs];
  let installedApps: InstalledApp[] = [];
  let hooked: string[] = [];
  let selectedId = focusConfigId;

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
            <h2 style="margin:0">Hedef: ${esc(activeCfg.targetPackage)}</h2>
            <div class="row">
              <span class="pill ${hooked.includes(activeCfg.targetPackage) ? 'ok' : 'err'}">${hooked.includes(activeCfg.targetPackage) ? 'LSP ✓' : 'Kapsam Dışı'}</span>
              <button class="secondary" onclick="post('restartApp', { packageName: '${esc(activeCfg.targetPackage)}' })">↻ Yeniden Başlat</button>
              <button class="danger" onclick="post('deleteCfg', { id: '${esc(activeCfg.id)}' })">Kaldır</button>
            </div>
          </div>
          ${[
            ['enabled', 'Enjeksiyonu Etkinleştir'],
            ['blockOriginalBundle', "Orijinal Bundle'ı Engelle"],
            ['injectWebView', 'WebView Enjekte Et'],
            ['enableWebViewDebugging', 'WebView Debugging'],
            ['hollowProcess', 'Hollow Process'],
            ['dynamicLibrariesEnabled', 'Dynamic Library Injection (.so)'],
          ]
            .map(
              ([f, lbl]) => `
            <div class="switch-row">
              <span>${lbl}</span>
              <button class="${(activeCfg as any)[f] ? '' : 'secondary'}" onclick="post('toggleField', { id: '${esc(activeCfg.id)}', field: '${f}', value: ${!(activeCfg as any)[f]} })">
                ${(activeCfg as any)[f] ? '● Açık' : '○ Kapalı'}
              </button>
            </div>`,
            )
            .join('')}
          <div class="grid" style="margin-top:8px">
            <div class="kv">
              <div class="k">Pre-Script</div>
              <select style="width:100%;margin-top:4px" onchange="post('assignScript', { id: '${esc(activeCfg.id)}', key: 'preScriptId', val: this.value })">
                <option value="">(Yok)</option>
                ${preScripts.map((s) => `<option value="${esc(s.id)}" ${activeCfg.preScriptId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            </div>
            <div class="kv">
              <div class="k">Post-Script</div>
              <select style="width:100%;margin-top:4px" onchange="post('assignScript', { id: '${esc(activeCfg.id)}', key: 'postScriptId', val: this.value })">
                <option value="">(Yok)</option>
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
      <h1>Cihazdaki Uygulamalar</h1>
      <div class="sub">${installedApps.length} yüklü uygulama • ${installedApps.filter((a) => a.isReactNative).length} React Native • ${configs.length} kayıtlı hedef</div>
    </div>
  </div>
  ${cfgCard}
  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h2 style="margin:0">Yüklü Uygulamalar</h2>
      <div class="row">
        <input id="appSearch" type="search" placeholder="Uygulama veya paket ara..." />
        <button id="rnBtn" class="secondary">✓ Sadece RN</button>
      </div>
    </div>
    <div id="appsGrid" class="apps-grid"></div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    function post(cmd, data) { vscode.postMessage({ cmd, ...data }); }
    const apps = ${JSON.stringify(installedApps)};
    const configs = ${JSON.stringify(configs)};
    let rnOnly = true;
    const grid = document.getElementById('appsGrid');
    const search = document.getElementById('appSearch');
    const rnBtn = document.getElementById('rnBtn');

    function draw() {
      const q = (search.value || '').trim().toLowerCase();
      const list = apps.filter(a => (!rnOnly || a.isReactNative) && (!q || (a.label||'').toLowerCase().includes(q) || a.packageName.toLowerCase().includes(q))).slice(0, 120);
      grid.innerHTML = list.map(a => {
        const cfg = configs.find(c => c.targetPackage.toLowerCase() === a.packageName.toLowerCase());
        const badge = a.isReactNative ? ' <span class="pill">RN</span>' : '';
        const act = cfg
          ? '<div class="row"><button class="' + (cfg.enabled ? '' : 'secondary') + '" onclick="post(\\'toggleField\\',{id:\\'' + cfg.id + '\\',field:\\'enabled\\',value:' + (!cfg.enabled) + '})">' + (cfg.enabled ? 'Açık' : 'Kapalı') + '</button><button class="secondary" onclick="post(\\'selectCfg\\',{id:\\'' + cfg.id + '\\'})">Ayar</button></div>'
          : '<button onclick="post(\\'addApp\\',{pkg:\\'' + a.packageName + '\\'})">+ Ekle</button>';
        return '<div class="app-tile ' + (cfg ? 'cfg' : '') + '"><div style="min-width:0;flex:1"><div style="font-weight:700;font-size:12.5px">' + a.label + badge + '</div><div class="sub">' + a.packageName + '</div></div>' + act + '</div>';
      }).join('') || '<div class="sub">Eşleşen uygulama bulunamadı.</div>';
    }
    rnBtn.onclick = () => { rnOnly = !rnOnly; rnBtn.textContent = rnOnly ? '✓ Sadece RN' : 'Tüm Uygulamalar'; draw(); };
    search.addEventListener('input', draw);
    draw();
  </script>
</body></html>`;
  };

  renderHtml();

  panel.webview.onDidReceiveMessage(async (msg) => {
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
          `Yeniden başlatıldı: ${msg.packageName}${res?.usedRoot ? ' (root)' : ''}`,
        );
      } else if (msg.cmd === 'deleteCfg') {
        await client.request('configs.delete', { deviceId, id: msg.id });
        configs = configs.filter((c) => c.id !== msg.id);
        if (selectedId === msg.id) selectedId = null;
        await onChanged();
        renderHtml();
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`Uygulama ayarı hatası: ${err.message}`);
    }
  });
}
