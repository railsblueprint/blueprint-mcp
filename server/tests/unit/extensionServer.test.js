/**
 * Unit tests for ExtensionServer
 */

const { ExtensionServer } = require('../../src/extensionServer');

describe('ExtensionServer', () => {
  test('initializes with port and host', () => {
    const server = new ExtensionServer(5555, '127.0.0.1');
    expect(server._port).toBe(5555);
    expect(server._host).toBe('127.0.0.1');
  });

  describe('attached tab the extension no longer has', () => {
    let server;
    let updates;

    beforeEach(() => {
      server = new ExtensionServer(5559, '127.0.0.1');
      updates = [];
      server.onTabInfoUpdate = (tab) => updates.push(tab);
    });

    const receive = (message) => server._handleMessage(JSON.stringify(message));

    test('is cleared by a handshake without an attached tab', () => {
      receive({ type: 'handshake', browser: 'Firefox', attachedTabId: null });
      expect(updates).toEqual([null]);
    });

    test('is kept by a handshake with an attached tab', () => {
      receive({ type: 'handshake', browser: 'Firefox', attachedTabId: 12 });
      expect(updates).toEqual([]);
    });

    test('is kept by a handshake that does not say (Chrome, older extensions)', () => {
      receive({ type: 'handshake', browser: 'Chrome' });
      expect(updates).toEqual([]);
    });

    test('is cleared by a notification that it was closed', () => {
      receive({ jsonrpc: '2.0', method: 'notifications/tab_info_update', params: { currentTab: null } });
      expect(updates).toEqual([null]);
    });

    test('is cleared by a "No tab attached" error', () => {
      const reject = jest.fn();
      server._pendingRequests.set('a', { resolve: jest.fn(), reject });
      receive({ jsonrpc: '2.0', id: 'a', error: { message: "No tab attached. Use browser_tabs action='attach' to attach a tab first." } });
      expect(updates).toEqual([null]);
      expect(reject).toHaveBeenCalled();
    });

    test('is kept by any other error', () => {
      server._pendingRequests.set('a', { resolve: jest.fn(), reject: jest.fn() });
      receive({ jsonrpc: '2.0', id: 'a', error: { message: 'Tab index 9 out of range (0-1)' } });
      expect(updates).toEqual([]);
    });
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
});
