const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;

function createRuntimeLog(dataDirectory, { maxBytes = MAX_BYTES } = {}) {
  const directory = path.join(dataDirectory, 'logs');
  const current = path.join(directory, 'runtime.log');
  const previous = path.join(directory, 'runtime.previous.log');
  let reportedWriteFailure = false;

  function write(level, event, details = '') {
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const detail = details instanceof Error ? details.stack || details.message : details;
      const entry = JSON.stringify({
        time: new Date().toISOString(), level, event,
        details: String(detail).slice(0, Math.min(12000, Math.floor(maxBytes / 32))),
      }) + '\n';
      const size = fs.statSync(current, { throwIfNoEntry: false })?.size || 0;
      if (size && size + Buffer.byteLength(entry) > maxBytes) fs.renameSync(current, previous);
      fs.appendFileSync(current, entry, { mode: 0o600 });
    } catch (error) {
      if (!reportedWriteFailure) {
        reportedWriteFailure = true;
        try { process.stderr.write(`Runtime log unavailable: ${error.message}\n`); } catch {}
      }
    }
  }

  return { directory, write };
}

module.exports = { createRuntimeLog };
