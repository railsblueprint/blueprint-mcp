/**
 * File upload for browsers without CDP's DOM.setFileInputFiles (Firefox)
 *
 * The extension cannot read local files, so the server reads them and sends
 * their bytes; the extension's side is extensions/shared/handlers/fileUpload.js.
 */

const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');

// A multiple of 3, so that the base64 chunks (1 MiB) have no padding
const CHUNK_SIZE = 768 * 1024;

// Pages check File.type, which a browser derives from the extension. An
// unknown one gives '', as in a browser.
const MIME_TYPES = {
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  eml: 'message/rfc822',
  gif: 'image/gif',
  htm: 'text/html',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  md: 'text/markdown',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  odp: 'application/vnd.oasis.opendocument.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odt: 'application/vnd.oasis.opendocument.text',
  p7m: 'application/pkcs7-mime',
  pdf: 'application/pdf',
  png: 'image/png',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  rtf: 'application/rtf',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  webp: 'image/webp',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xml: 'text/xml',
  zip: 'application/zip'
};

async function describeFile(file) {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch (error) {
    throw new Error(error.code === 'ENOENT' ? `File not found: ${file}` : `Cannot read ${file}: ${error.message}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${file}`);
  }
  return {
    name: path.basename(file),
    type: MIME_TYPES[path.extname(file).slice(1).toLowerCase()] ?? '',
    size: stat.size,
    lastModified: Math.round(stat.mtimeMs)
  };
}

/**
 * Send local files to a file input of the attached tab
 * @param {Transport} transport
 * @param {string|object} selector - As returned by UnifiedBackend._processSelector()
 * @param {string[]} files - Paths on the computer of this server
 */
async function uploadFiles(transport, selector, files) {
  const uploadId = randomUUID();
  // All of them first: a missing file must leave the page untouched
  const descriptions = await Promise.all(files.map(describeFile));
  await transport.sendCommand('fileUploadBegin', { uploadId, selector, files: descriptions });

  try {
    const buffer = Buffer.alloc(CHUNK_SIZE);
    for (const [index, file] of files.entries()) {
      const handle = await fs.open(file);
      try {
        for (;;) {
          const { bytesRead } = await handle.read(buffer, 0, CHUNK_SIZE);
          if (bytesRead === 0) {
            break;
          }
          await transport.sendCommand('fileUploadChunk', {
            uploadId,
            index,
            data: buffer.toString('base64', 0, bytesRead)
          });
        }
      } finally {
        await handle.close();
      }
    }
    await transport.sendCommand('fileUploadCommit', { uploadId });
  } catch (error) {
    // Best effort: the first error is the one to report
    await transport.sendCommand('fileUploadAbort', { uploadId }).catch(() => {});
    throw error;
  }
}

module.exports = { uploadFiles };
