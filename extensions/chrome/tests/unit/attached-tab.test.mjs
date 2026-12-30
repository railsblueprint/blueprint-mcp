import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { TabHandlers } from '../../../shared/handlers/tabs.js';
import { WebSocketConnection } from '../../../shared/connection/websocket.js';

const logger = { log() {}, logAlways() {}, error() {} };

// storage.session and the open tabs outlive the background page; each
// TabHandlers instance stands for one life of it
let session;
let tabs;
let browserAPI;

beforeEach(() => {
  session = {};
  tabs = [
    { id: 11, windowId: 1, title: 'One', url: 'https://one.test/' },
    { id: 12, windowId: 1, title: 'Two', url: 'https://two.test/' }
  ];
  browserAPI = {
    storage: {
      session: {
        async get(key) { return key in session ? { [key]: structuredClone(session[key]) } : {}; },
        async set(items) { Object.assign(session, structuredClone(items)); },
        async remove(key) { delete session[key]; }
      }
    },
    windows: { async getAll() { return [{ id: 1, tabs }]; }, async update() {} },
    tabs: {
      async create({ url }) {
        const tab = { id: 13, windowId: 1, title: 'New', url };
        tabs.push(tab);
        return tab;
      },
      async remove(id) { tabs = tabs.filter(t => t.id !== id); }
    }
  };
});

const newLife = (options = { persistAttachment: true }) =>
  new TabHandlers(browserAPI, logger, null, options);

describe('attached tab across a suspension of the background page', () => {
  test('a selected tab is restored, with its stealth mode', async () => {
    await newLife().selectTab({ tabIndex: 1, stealth: true });

    const next = newLife();
    await next.restoreAttachedTab();

    assert.equal(next.requireAttachedTabId(), 12);
    assert.equal(next.getStealthMode(), true);
    assert.equal(next.tabStealthModes[12], true);
    assert.equal(next.getAttachedTabInfo().url, 'https://two.test/');
    assert.equal(next.getAttachedTabInfo().index, 1);
  });

  test('a created tab is restored', async () => {
    await newLife().createTab({ url: 'https://new.test/', activate: false });

    const next = newLife();
    await next.restoreAttachedTab();

    assert.equal(next.requireAttachedTabId(), 13);
  });

  test('a tab closed while the page was suspended is dropped', async () => {
    await newLife().selectTab({ tabIndex: 1 });
    tabs = tabs.filter(t => t.id !== 12);

    const next = newLife();
    await next.restoreAttachedTab();

    assert.throws(() => next.requireAttachedTabId(), /No tab attached/);
    assert.equal('attachedTab' in session, false);
  });

  test('closing the attached tab forgets it', async () => {
    const first = newLife();
    await first.selectTab({ tabIndex: 1 });
    await first.closeTab(1);

    assert.equal('attachedTab' in session, false);
  });

  test('the user closing the attached tab forgets it and is reported', async () => {
    const first = newLife();
    let reported = 0;
    first.setAttachedTabClosedHandler(() => reported++);
    await first.selectTab({ tabIndex: 1 });

    await first.handleTabClosed(11);
    assert.equal(reported, 0);
    await first.handleTabClosed(12);

    assert.equal(reported, 1);
    assert.equal('attachedTab' in session, false);
  });

  test('a failing storage does not break attaching', async () => {
    const first = newLife();
    const { set } = browserAPI.storage.session;
    browserAPI.storage.session.set = async (items) => {
      if ('attachedTab' in items) throw new Error('quota');
      return set(items);
    };

    await first.selectTab({ tabIndex: 0 });

    assert.equal(first.requireAttachedTabId(), 11);
  });

  test('without the option nothing is stored (Chrome)', async () => {
    await newLife({}).selectTab({ tabIndex: 1 });

    assert.equal('attachedTab' in session, false);
  });
});

describe('WebSocketConnection of a browser that suspends idle background pages', () => {
  let sockets;
  let platformCalls;
  let conn;
  const connect = async (options) => {
    conn = new WebSocketConnection({
      storage: { local: { async get() { return {}; }, async set() {} } },
      runtime: {
        getManifest: () => ({ name: 'Blueprint MCP for Firefox', version: '0.0.0' }),
        sendMessage: async () => {},
        async getPlatformInfo() { platformCalls++; return {}; }
      }
    }, logger, null, null, options);
    await conn.connect();
    sockets[0].onopen();
  };

  beforeEach(() => {
    sockets = [];
    platformCalls = 0;
    globalThis.fetch = async () => ({ status: 200 });
    globalThis.WebSocket = class {
      constructor() { this.sent = []; sockets.push(this); }
      send(data) { this.sent.push(JSON.parse(data)); }
      close() {}
    };
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  });

  afterEach(() => {
    conn.disconnect();
    mock.timers.reset();
  });

  test('calls an extension API more often than every 30 s while connected', async () => {
    await connect({ keepAwakeMs: 20000 });
    mock.timers.tick(60000);
    assert.equal(platformCalls, 3);
  });

  test('stops once the server closes the connection', async () => {
    await connect({ keepAwakeMs: 20000 });
    sockets[0].onclose({ code: 1006 });
    mock.timers.tick(60000);
    assert.equal(platformCalls, 0);
  });

  test('stops after disconnect()', async () => {
    await connect({ keepAwakeMs: 20000 });
    conn.disconnect();
    mock.timers.tick(60000);
    assert.equal(platformCalls, 0);
  });

  test('never calls it without the option (Chrome)', async () => {
    await connect();
    mock.timers.tick(60000);
    assert.equal(platformCalls, 0);
    assert.equal('attachedTabId' in sockets[0].sent[0], false);
  });

  test('the handshake says which tab is attached', async () => {
    let attached = null;
    await connect({ getAttachedTabId: () => attached });
    assert.equal(sockets[0].sent[0].attachedTabId, null);
    attached = 12;
    sockets[0].onopen();
    assert.equal(sockets[0].sent[1].attachedTabId, 12);
  });
});
