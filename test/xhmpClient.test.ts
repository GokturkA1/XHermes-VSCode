import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { XhmpClient } from '../src/protocol/xhmpClient';

test('normalizeClientWsUrl handles LAN, HTTPS/WSS, uppercase schemes, queries, and ngrok/tunnel domains', () => {
  const client = new XhmpClient();

  assert.equal(client.normalizeClientWsUrl('192.168.1.50:8787'), 'ws://192.168.1.50:8787/ws/client');
  assert.equal(client.normalizeClientWsUrl('http://127.0.0.1:8787/'), 'ws://127.0.0.1:8787/ws/client');
  assert.equal(client.normalizeClientWsUrl('https://demo.example.com'), 'wss://demo.example.com/ws/client');
  assert.equal(client.normalizeClientWsUrl('Https://abc123.ngrok-free.app/?foo=bar#top'), 'wss://abc123.ngrok-free.app/ws/client');
  assert.equal(client.normalizeClientWsUrl('abc123.ngrok-free.app'), 'wss://abc123.ngrok-free.app/ws/client');
  assert.equal(client.normalizeClientWsUrl('tunnel.trycloudflare.com/'), 'wss://tunnel.trycloudflare.com/ws/client');
  assert.equal(client.normalizeClientWsUrl('wss://custom.host/ws/client'), 'wss://custom.host/ws/client');
  assert.equal(client.normalizeClientWsUrl('ws://127.0.0.1:8787/ws'), 'ws://127.0.0.1:8787/ws');
});

test('XhmpClient connects with ngrok-skip-browser-warning header, handles RPCs, errors, and live events', async () => {
  const expectedToken = 'vscode-test-token-42';
  let capturedNgrokHeader: string | string[] | undefined;

  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/ws/client', perMessageDeflate: false });

  wss.on('connection', (ws, req) => {
    capturedNgrokHeader = req.headers['ngrok-skip-browser-warning'];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.method === 'session.hello') {
        if (msg.params?.auth?.token !== expectedToken) {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'Unauthorized' } }));
          ws.close(4001);
          return;
        }
        ws.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'client-1',
              devices: [
                {
                  deviceId: 'dev-1',
                  deviceName: 'Pixel 9',
                  appVersion: '1.3.2',
                  platform: 'android',
                  protocolVersion: '1.0',
                  capabilities: ['scripts.crud', 'bundles.crud'],
                  connectedAt: new Date().toISOString(),
                  lastSeenAt: new Date().toISOString(),
                },
              ],
            },
          }),
        );
      } else if (msg.method === 'bundles.list') {
        ws.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              bundles: [{ id: 'b1', name: 'Test Bundle', version: '1.0.0', targetPackage: 'com.test.app', enabled: true }],
            },
          }),
        );
      } else if (msg.method === 'fail.me') {
        ws.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'Simulated failure' },
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const client = new XhmpClient();
  try {
    // Reject bad token
    await assert.rejects(() => client.connect(baseUrl, 'wrong-token'), /Unauthorized/);
    assert.equal(client.getState(), 'disconnected');

    // Connect with valid token
    const devices = await client.connect(baseUrl, expectedToken);
    assert.equal(client.getState(), 'connected');
    assert.equal(capturedNgrokHeader, 'true');
    assert.equal(devices.length, 1);
    assert.equal(devices[0].deviceId, 'dev-1');

    // Successful RPC
    const bundlesRes = await client.request('bundles.list', { deviceId: 'dev-1' });
    assert.equal(bundlesRes.bundles.length, 1);
    assert.equal(bundlesRes.bundles[0].id, 'b1');

    // Error RPC
    await assert.rejects(() => client.request('fail.me'), /Simulated failure/);

    // Broadcast event handling (bundles.changed)
    const eventPromise = new Promise<string>((resolve) => {
      client.once('bundlesChanged', (deviceId: string) => resolve(deviceId));
    });
    for (const sock of wss.clients) {
      sock.send(JSON.stringify({ jsonrpc: '2.0', method: 'bundles.changed', params: { deviceId: 'dev-1' } }));
    }
    const notifiedDeviceId = await eventPromise;
    assert.equal(notifiedDeviceId, 'dev-1');

    client.disconnect();
    assert.equal(client.getState(), 'disconnected');
  } finally {
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
