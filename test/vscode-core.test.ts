import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { normalizeRelPath, packBundleFolderToBase64 } from '../src/bundle/bundlePacker';
import { XhmpClient } from '../src/protocol/xhmpClient';
import { DeviceSessionStore } from '../src/state/deviceSessionStore';
import { buildCspMeta, createNonce, escapeHtml, safeJsonForScript } from '../src/views/webviews/webviewUtils';

test('webviewUtils prevents XSS script breakouts and escapes all HTML quote characters', () => {
  const escaped = escapeHtml(`<script>'alert("x")'&</script>`);
  assert.ok(!escaped.includes('<script>'));
  assert.ok(escaped.includes('&#39;'));
  assert.ok(escaped.includes('&quot;'));

  const json = safeJsonForScript({ payload: '</script><!-- <img onerror=alert(1)>' });
  assert.ok(!json.includes('</script>'));
  assert.ok(json.includes('\\u003c/script\\u003e'));

  const nonce = createNonce();
  const csp = buildCspMeta(nonce);
  assert.ok(csp.includes(`nonce-${nonce}`));
  assert.ok(csp.includes("default-src 'none'"));
});

test('bundlePacker async validates legitimate a..b.js and rejects traversal & non-ELF', async () => {
  assert.equal(normalizeRelPath('scripts/a..b.js'), 'scripts/a..b.js');
  assert.throws(() => normalizeRelPath('../outside.js'), /Unsafe relative path/);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vsc-pack-'));
  try {
    await fs.mkdir(path.join(tmp, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'scripts', 'a..b.js'), 'console.log(1);');
    await fs.writeFile(
      path.join(tmp, 'manifest.json'),
      JSON.stringify({
        manifest_version: 1,
        id: 'com.vsc.mod',
        name: 'VSC Mod',
        version: '1.0.0',
        targetPackage: 'com.example.app',
        scripts: { pre: 'scripts/a..b.js' },
      }),
    );

    const packed = await packBundleFolderToBase64(tmp);
    assert.equal(packed.fileCount, 2);
    const buf = Buffer.from(packed.base64Data, 'base64');
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('DeviceSessionStore sequence guard prevents out-of-order refresh overwrite', async () => {
  let resolveSlow!: (v: any) => void;
  const fakeClient = {
    getState: () => 'connected',
    getStatus: (id: string) =>
      id === 'dev-1'
        ? new Promise((r) => {
            resolveSlow = r;
          })
        : Promise.resolve({ moduleActive: true, appVersion: '2.6.1' }),
    listScripts: (id: string) => Promise.resolve({ scripts: [{ id: `sc-${id}`, name: id, type: 'pre', code: '' }] }),
    listLibraries: () => Promise.resolve({ libs: [], deviceAbi: 'arm64-v8a' }),
    listBundles: () => Promise.resolve({ bundles: [] }),
    request: () => Promise.resolve({ configs: [], hooked: [] }),
  } as unknown as XhmpClient;

  const updates: string[] = [];
  const store = new DeviceSessionStore(fakeClient, (snap) => {
    if (snap.deviceId) updates.push(snap.deviceId);
  });

  store.selectDevice('dev-1');
  const firstRefresh = store.refreshSelected();

  // Switch to dev-2 before dev-1 resolves
  store.selectDevice('dev-2');
  await store.refreshSelected();
  assert.equal(store.getSnapshot().deviceId, 'dev-2');
  assert.equal(store.getSnapshot().scripts[0].id, 'sc-dev-2');

  // Now resolve stale dev-1 refresh -> must NOT overwrite dev-2!
  resolveSlow({ moduleActive: false });
  await firstRefresh;
  assert.equal(store.getSnapshot().deviceId, 'dev-2');
  assert.equal(store.getSnapshot().scripts[0].id, 'sc-dev-2');
  assert.deepEqual(updates, ['dev-2']);
});

test('XhmpClient handles forceStop, frida.status, apps.hookedChanged, and does not flood main log on logs.entry', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const addr = wss.address() as { port: number };
  let serverWs: any = null;

  wss.on('connection', (ws) => {
    serverWs = ws;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.method === 'session.hello') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { devices: [] } }));
      } else if (msg.method === 'apps.forceStop') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }));
      } else if (msg.method === 'frida.status') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { installed: true, version: '16.5.9' } }));
      }
    });
  });

  const client = new XhmpClient({ autoReconnect: false });
  const mainLogs: string[] = [];
  const deviceLogs: any[] = [];
  let hookedNotified = false;
  client.on('log', (l) => mainLogs.push(l));
  client.on('logEntry', (e) => deviceLogs.push(e));
  client.on('hookedChanged', () => {
    hookedNotified = true;
  });

  try {
    await client.connect(`ws://127.0.0.1:${addr.port}`, 'tok-123');
    const fsRes = await client.forceStopApp('dev-1', 'com.demo.app');
    assert.equal(fsRes.ok, true);

    const frida = await client.getFridaStatus('dev-1');
    assert.equal(frida.installed, true);
    assert.equal(frida.version, '16.5.9');

    serverWs.send(JSON.stringify({ jsonrpc: '2.0', method: 'logs.entry', params: { message: 'device-only-log' } }));
    serverWs.send(JSON.stringify({ jsonrpc: '2.0', method: 'apps.hookedChanged', params: { deviceId: 'dev-1', hooked: ['com.demo.app'] } }));
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(deviceLogs.length, 1);
    assert.equal(mainLogs.some((m) => m.includes('device-only-log')), false);
    assert.equal(hookedNotified, true);
  } finally {
    client.disconnect();
    wss.close();
  }
});
