/**
 * File upload for browsers without CDP's DOM.setFileInputFiles (Firefox)
 *
 * An extension cannot read local files, so the MCP server reads them and
 * sends their bytes in base64 chunks. They are put together in the content
 * script world of the attached tab, where neither the page's scripts nor its
 * CSP can interfere, and set on the input through a DataTransfer.
 *
 * Commands: fileUploadBegin, fileUploadChunk (repeated), fileUploadCommit;
 * fileUploadAbort after a failure.
 */

// The functions below are injected into the page: each must be
// self-contained. They return { error } instead of throwing, because
// Firefox reports an error thrown by an injected script only as a property
// of its result.

function beginInPage(uploadId, selector, files) {
  let input = null;
  try {
    if (typeof selector === 'string') {
      input = document.querySelector(selector);
    } else {
      // :has-text(), preprocessed by the server
      const text = selector.searchText.toLowerCase();
      for (const el of document.querySelectorAll(selector.baseSelector)) {
        if ((el.textContent || '').toLowerCase().includes(text)) {
          input = selector.remainderSelector ? el.querySelector(selector.remainderSelector) : el;
          if (input) {
            break;
          }
        }
      }
    }
  } catch (error) {
    return { error: error.message };
  }
  if (!input) {
    return { error: 'File input element not found' };
  }
  const tag = input.tagName.toLowerCase();
  if (tag !== 'input' || input.type !== 'file') {
    return { error: `The element is not a file input: ${tag}${tag === 'input' ? ` type="${input.type}"` : ''}` };
  }
  if (files.length > 1 && !input.multiple) {
    return { error: `The file input takes one file (no \`multiple\` attribute), got ${files.length} files` };
  }
  window.__blueprintFileUpload = { uploadId, input, files: files.map(file => ({ ...file, parts: [] })) };
  return {};
}

function chunkInPage(uploadId, index, data) {
  const upload = window.__blueprintFileUpload;
  if (upload?.uploadId !== uploadId) {
    return { error: 'The page changed during the upload' };
  }
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  upload.files[index].parts.push(bytes);
  return {};
}

function commitInPage(uploadId) {
  const upload = window.__blueprintFileUpload;
  if (upload?.uploadId !== uploadId || !upload.input.isConnected) {
    return { error: 'The page changed during the upload' };
  }
  delete window.__blueprintFileUpload;

  const { input } = upload;
  const transfer = new DataTransfer();
  for (const { name, type, lastModified, size, parts } of upload.files) {
    const file = new File(parts, name, { type, lastModified });
    if (file.size !== size) {
      return { error: `${name}: ${file.size} bytes instead of ${size}` };
    }
    transfer.items.add(file);
  }
  input.files = transfer.files;

  // Read back before the events: a page may take the files and replace or
  // clear the input as soon as it hears of them
  const files = Array.from(input.files, ({ name, size }) => ({ name, size }));
  if (files.length !== upload.files.length) {
    return { error: `The file input holds ${files.length} file(s) instead of ${upload.files.length}` };
  }
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { files };
}

function abortInPage(uploadId) {
  if (window.__blueprintFileUpload?.uploadId === uploadId) {
    delete window.__blueprintFileUpload;
  }
  return {};
}

/**
 * Register the file upload commands
 * @param {WebSocketConnection} wsConnection
 * @param {object} deps - { browserAPI, tabHandlers, logger }
 */
export function registerFileUploadHandlers(wsConnection, { browserAPI, tabHandlers, logger }) {
  const run = async (func, ...args) => {
    const [injection] = await browserAPI.scripting.executeScript({
      target: { tabId: tabHandlers.requireAttachedTabId() },
      func,
      args
    });
    const error = injection?.error?.message ?? injection?.error ?? injection?.result?.error;
    if (error || !injection?.result) {
      throw new Error(String(error ?? 'The upload script returned nothing'));
    }
    return injection.result;
  };

  wsConnection.registerCommandHandler('fileUploadBegin', async ({ uploadId, selector, files }) => {
    logger.log('[FileUpload] Begin:', files.map(file => `${file.name} (${file.size})`).join(', '));
    return await run(beginInPage, uploadId, selector, files);
  });
  wsConnection.registerCommandHandler('fileUploadChunk', ({ uploadId, index, data }) =>
    run(chunkInPage, uploadId, index, data));
  wsConnection.registerCommandHandler('fileUploadCommit', ({ uploadId }) => run(commitInPage, uploadId));
  wsConnection.registerCommandHandler('fileUploadAbort', ({ uploadId }) => run(abortInPage, uploadId));
}
