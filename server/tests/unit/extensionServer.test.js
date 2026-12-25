/**
 * Unit tests for ExtensionServer
 */

const WebSocket = require('ws');
const { ExtensionServer } = require('../../src/extensionServer');

describe('ExtensionServer', () => {
  test('initializes with port and host', () => {
    const server = new ExtensionServer(5555, '127.0.0.1');
    expect(server._port).toBe(5555);
    expect(server._host).toBe('127.0.0.1');
  });

  test('starts and stops correctly', async () => {
    const server = new ExtensionServer(5556, '127.0.0.1'); // Use different port to avoid conflicts

    // Start server
    await server.start();
    expect(server._httpServer).toBeTruthy();
    expect(server._wss).toBeTruthy();

    // Stop server
    await server.stop();
    expect(server._extensionWs).toBe(null);
    expect(server._wss).toBe(null);
  }, 10000); // Increase timeout for network operations

  test('isConnected returns false when no extension connected', () => {
    const server = new ExtensionServer(5557, '127.0.0.1');
    // isConnected checks if WebSocket exists and is open
    expect(server.isConnected()).toBeFalsy();
  });

  describe('sendCommand without a connected extension', () => {
    let server;
    let extension;

    beforeEach(async () => {
      server = new ExtensionServer(5558, '127.0.0.1');
      await server.start();
    });

    afterEach(async () => {
      extension?.terminate();
      await server.stop();
    });

    test('waits for an extension that connects later', async () => {
      const pending = server.sendCommand('getTabs');
      pending.catch(() => {}); // handled by the expect below
      await new Promise(resolve => setTimeout(resolve, 300));

      extension = new WebSocket('ws://127.0.0.1:5558/extension');
      extension.on('message', (data) => {
        const { id } = JSON.parse(data.toString());
        extension.send(JSON.stringify({ jsonrpc: '2.0', id, result: { tabs: [] } }));
      });

      await expect(pending).resolves.toEqual({ tabs: [] });
    });

    test('gives up when no extension connects in time', async () => {
      server._connectWait = 300;
      const start = Date.now();
      await expect(server.sendCommand('getTabs')).rejects.toThrow('it connects by itself');
      expect(Date.now() - start).toBeGreaterThanOrEqual(300);
    });

    test('gives up at once when the server stops', async () => {
      const stopped = expect(server.sendCommand('getTabs')).rejects.toThrow('Extension not connected');
      await server.stop();
      await stopped;
    });
  });
});
