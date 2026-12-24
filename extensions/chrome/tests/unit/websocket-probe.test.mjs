import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { WebSocketConnection } from '../../../shared/connection/websocket.js';

// Free mode with default settings: no tokens, no custom port
const browserAPI = {
  storage: { local: { async get() { return {}; }, async set() {} } },
  runtime: {
    getManifest: () => ({ name: 'Blueprint MCP for Firefox', version: '0.0.0' }),
    sendMessage: async () => {}
  }
};
const logger = { log() {}, logAlways() {}, error() {} };

let sockets;
let fetchCalls;
let fetchImpl;

beforeEach(() => {
  sockets = [];
  fetchCalls = [];
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    close() {}
  };
  globalThis.fetch = (url, options) => {
    fetchCalls.push(url);
    return fetchImpl(url, options);
  };
});

let conn;
afterEach(() => {
  // Clears any pending reconnect timer so the test process can exit
  conn.disconnect();
});

describe('WebSocketConnection probe before connecting (issue #63)', () => {
  test('opens no WebSocket while the local server is not listening', async () => {
    fetchImpl = async () => { throw new TypeError('NetworkError'); };
    conn = new WebSocketConnection(browserAPI, logger, null);

    await conn.connect();

    assert.deepEqual(fetchCalls, ['http://127.0.0.1:5555/extension']);
    assert.equal(sockets.length, 0);
    assert.ok(conn.reconnectTimeout, 'a reconnect is scheduled');
  });

  test('opens the WebSocket once the server answers', async () => {
    fetchImpl = async () => ({ status: 200 });
    conn = new WebSocketConnection(browserAPI, logger, null);

    await conn.connect();

    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].url, 'ws://127.0.0.1:5555/extension');
  });

  test('disconnect() during the probe neither opens a socket nor schedules a reconnect', async () => {
    let failProbe;
    fetchImpl = () => new Promise((resolve, reject) => { failProbe = reject; });
    conn = new WebSocketConnection(browserAPI, logger, null);

    const attempt = conn.connect();
    for (let i = 0; i < 100 && !failProbe; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(failProbe, 'the probe started');
    conn.disconnect();
    failProbe(new TypeError('NetworkError'));
    await attempt;

    assert.equal(sockets.length, 0);
    assert.equal(conn.reconnectTimeout, null);
  });
});
