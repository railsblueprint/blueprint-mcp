/**
 * Unit tests for file_upload: CDP path (Chrome) and byte transfer (Firefox)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { UnifiedBackend } = require('../../src/unifiedBackend');

const CHUNK = 768 * 1024;

describe('file_upload', () => {
  let dir;
  let backend;
  let sent;
  let answers;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blueprint_upload_'));
    sent = [];
    // A browser without remote objects: Runtime.evaluate returns no objectId
    answers = {
      evaluate: () => ({ result: { type: 'object', value: {} } }),
      fileUploadCommit: () => ({ files: sent.find(([m]) => m === 'fileUploadBegin')[1].files })
    };
    backend = new UnifiedBackend({}, {
      sendCommand: jest.fn(async (method, params) => {
        if (method === 'getTabs') {
          return { tabs: [] };
        }
        if (method === 'forwardCDPCommand' && params.method === 'Runtime.evaluate') {
          return params.params.returnByValue === false
            ? answers.evaluate()
            : { result: { value: {} } };
        }
        sent.push([method === 'forwardCDPCommand' ? params.method : method, params]);
        return answers[method]?.(params) ?? answers[params.method]?.(params) ?? {};
      })
    });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const file = (name, content) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, content);
    return p;
  };
  const upload = async (selector, ...files) => {
    try {
      const reply = await backend._handleInteract({ actions: [{ type: 'file_upload', selector, files }] });
      return reply.content[0].text;
    } catch (error) {
      return error.message;
    }
  };
  const methods = () => sent.map(([m]) => m).filter(m => m.startsWith('fileUpload') || m.startsWith('DOM.'));

  test('Chrome keeps DOM.setFileInputFiles', async () => {
    answers.evaluate = () => ({ result: { type: 'object', objectId: 'o1' } });
    answers['DOM.describeNode'] = () => ({ node: { backendNodeId: 5 } });
    expect(await upload('#f', '/remote/a.pdf')).toContain('Uploaded 1 file(s) to #f');
    expect(methods()).toEqual(['DOM.describeNode', 'DOM.setFileInputFiles']);
    expect(sent.find(([m]) => m === 'DOM.setFileInputFiles')[1].params).toEqual({ files: ['/remote/a.pdf'], backendNodeId: 5 });
  });

  test('Chrome still says that the element is missing', async () => {
    answers.evaluate = () => ({ result: { type: 'object', subtype: 'error' }, exceptionDetails: { text: 'Uncaught' } });
    answers.fileUploadBegin = () => { throw new Error('Unknown command: fileUploadBegin'); };
    expect(await upload('#f', file('a.txt', 'a'))).toContain('File input element not found: #f');
  });

  test('sends the bytes in chunks when there are no remote objects', async () => {
    const big = Buffer.alloc(CHUNK * 2 + 5, 7);
    big[CHUNK] = 9;
    const text = await upload('#f', file('big è.pdf', big), file('empty.unknown', ''));

    expect(text).toContain('Uploaded 2 file(s) to #f');
    expect(methods()).toEqual(['fileUploadBegin', 'fileUploadChunk', 'fileUploadChunk', 'fileUploadChunk', 'fileUploadCommit']);
    const [, begin] = sent.find(([m]) => m === 'fileUploadBegin');
    expect(begin.selector).toBe('#f');
    expect(begin.files).toEqual([
      { name: 'big è.pdf', type: 'application/pdf', size: big.length, lastModified: expect.any(Number) },
      { name: 'empty.unknown', type: '', size: 0, lastModified: expect.any(Number) }
    ]);
    const chunks = sent.filter(([m]) => m === 'fileUploadChunk').map(([, p]) => p);
    expect(chunks.every(c => c.index === 0 && c.uploadId === begin.uploadId)).toBe(true);
    expect(Buffer.concat(chunks.map(c => Buffer.from(c.data, 'base64'))).equals(big)).toBe(true);
  });

  test('passes a :has-text() selector in its processed form', async () => {
    await upload('label:has-text("Attach") input', file('a.txt', 'a'));
    expect(sent.find(([m]) => m === 'fileUploadBegin')[1].selector).toMatchObject({
      type: 'has-text', baseSelector: 'label', searchText: 'Attach'
    });
  });

  test('refuses a missing file and a folder before touching the page', async () => {
    const missing = path.join(dir, 'missing.pdf');
    expect(await upload('#f', missing)).toContain(`File not found: ${missing}`);
    expect(await upload('#f', dir)).toContain(`Not a file: ${dir}`);
    expect(methods()).toEqual([]);
  });

  test('reports the reason of the page and forgets the bytes sent', async () => {
    answers.fileUploadCommit = () => { throw new Error('The page changed during the upload'); };
    expect(await upload('#f', file('a.txt', 'a'))).toContain('The page changed during the upload');
    expect(methods().at(-1)).toBe('fileUploadAbort');
  });

  test('names the selector when the element is missing', async () => {
    answers.fileUploadBegin = () => { throw new Error('File input element not found'); };
    expect(await upload('#f', file('a.txt', 'a'))).toContain('File input element not found: #f');
  });

  test('asks to update an extension that cannot receive files', async () => {
    answers.fileUploadBegin = () => { throw new Error('Unknown command: fileUploadBegin'); };
    expect(await upload('#f', file('a.txt', 'a'))).toMatch(/extension.*cannot upload files.*update/i);
  });
});
