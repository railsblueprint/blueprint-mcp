import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { registerFileUploadHandlers } from '../../../shared/handlers/fileUpload.js';

const logger = { log() {}, logAlways() {}, error() {} };

// The injected functions run here in one global scope, like the isolated
// world of one page; `elements` stands for its DOM
let elements;
let events;
let handlers;
let attached;

class FakeInput {
  constructor(props) {
    Object.assign(this, { tagName: 'INPUT', type: 'file', multiple: false, isConnected: true, files: [] }, props);
  }
  dispatchEvent(event) {
    events.push([event.type, event.bubbles, this.files.length]);
  }
}

beforeEach(() => {
  events = [];
  attached = 7;
  elements = { '#one': new FakeInput(), '#many': new FakeInput({ multiple: true }), '#text': new FakeInput({ type: 'text' }) };
  globalThis.window = globalThis;
  delete globalThis.__blueprintFileUpload;
  globalThis.document = {
    querySelector: (s) => {
      if (s === '##') throw new SyntaxError('bad selector');
      return elements[s] ?? null;
    },
    querySelectorAll: () => [{ textContent: 'Other' }, { textContent: 'Attach the act', querySelector: (s) => elements[s] ?? null }]
  };
  globalThis.DataTransfer = class {
    constructor() {
      this.files = [];
      this.items = { add: (file) => this.files.push(file) };
    }
  };
  handlers = new Map();
  registerFileUploadHandlers({ registerCommandHandler: (name, fn) => handlers.set(name, fn) }, {
    browserAPI: {
      scripting: {
        async executeScript({ target, func, args }) {
          assert.equal(target.tabId, 7);
          return [{ result: await func(...structuredClone(args)) }];
        }
      }
    },
    tabHandlers: {
      requireAttachedTabId() {
        if (!attached) throw new Error('No tab attached.');
        return attached;
      }
    },
    logger
  });
});

const call = (name, params) => handlers.get(name)(params);
const b64 = (text) => Buffer.from(text).toString('base64');
const meta = (name, size) => ({ name, size, type: 'text/plain', lastModified: 1700000000000 });

describe('file upload without CDP (Firefox)', () => {
  test('sets the files, then fires input and change', async () => {
    await call('fileUploadBegin', { uploadId: 'u', selector: '#many', files: [meta('a.txt', 6), meta('b.txt', 0)] });
    await call('fileUploadChunk', { uploadId: 'u', index: 0, data: b64('abc') });
    await call('fileUploadChunk', { uploadId: 'u', index: 0, data: b64('déf').slice(0, 4) });
    const { files } = await call('fileUploadCommit', { uploadId: 'u' });

    assert.deepEqual(files, [{ name: 'a.txt', size: 6 }, { name: 'b.txt', size: 0 }]);
    const [a] = elements['#many'].files;
    assert.equal(a.type, 'text/plain');
    assert.equal(a.lastModified, 1700000000000);
    assert.equal(Buffer.from(await a.arrayBuffer()).subarray(0, 4).toString('latin1'), 'abcd');
    assert.deepEqual(events, [['input', true, 2], ['change', true, 2]]);
    assert.equal(globalThis.__blueprintFileUpload, undefined);
  });

  test('finds the input through :has-text()', async () => {
    await call('fileUploadBegin', {
      uploadId: 'u',
      selector: { type: 'has-text', baseSelector: 'div', searchText: 'the ACT', remainderSelector: '#one' },
      files: [meta('a.txt', 0)]
    });
    await call('fileUploadCommit', { uploadId: 'u' });
    assert.equal(elements['#one'].files.length, 1);
  });

  for (const [what, selector, files, message] of [
    ['a missing element', '#none', 1, /File input element not found/],
    ['an element that is not a file input', '#text', 1, /not a file input.*input type="text"/],
    ['several files on a single input', '#one', 2, /no `multiple` attribute.*2 files/],
    ['an invalid selector', '##', 1, /bad selector/]
  ]) {
    test(`refuses ${what}`, async () => {
      await assert.rejects(call('fileUploadBegin', {
        uploadId: 'u', selector, files: Array(files).fill(meta('a.txt', 1))
      }), message);
      assert.deepEqual(events, []);
    });
  }

  test('refuses a file whose bytes did not all arrive, without events', async () => {
    await call('fileUploadBegin', { uploadId: 'u', selector: '#one', files: [meta('a.txt', 6)] });
    await call('fileUploadChunk', { uploadId: 'u', index: 0, data: b64('abc') });
    await assert.rejects(call('fileUploadCommit', { uploadId: 'u' }), /a\.txt: 3 bytes instead of 6/);
    assert.deepEqual(events, []);
    assert.equal(elements['#one'].files.length, 0);
  });

  test('refuses a chunk after the page changed', async () => {
    await call('fileUploadBegin', { uploadId: 'u', selector: '#one', files: [meta('a.txt', 6)] });
    delete globalThis.__blueprintFileUpload;
    await assert.rejects(call('fileUploadChunk', { uploadId: 'u', index: 0, data: b64('abc') }), /page changed/);
  });

  test('refuses an input that ignored the files', async () => {
    Object.defineProperty(elements['#one'], 'files', { get: () => [], set() {} });
    await call('fileUploadBegin', { uploadId: 'u', selector: '#one', files: [meta('a.txt', 0)] });
    await assert.rejects(call('fileUploadCommit', { uploadId: 'u' }), /holds 0 file\(s\) instead of 1/);
    assert.deepEqual(events, []);
  });

  test('abort forgets the received bytes', async () => {
    await call('fileUploadBegin', { uploadId: 'u', selector: '#one', files: [meta('a.txt', 6)] });
    await call('fileUploadAbort', { uploadId: 'u' });
    assert.equal(globalThis.__blueprintFileUpload, undefined);
  });

  test('needs an attached tab', async () => {
    attached = null;
    await assert.rejects(call('fileUploadBegin', { uploadId: 'u', selector: '#one', files: [] }), /No tab attached/);
  });
});
