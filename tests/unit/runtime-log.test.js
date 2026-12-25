const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRuntimeLog } = require('../../src/main/runtime-log');

test('运行日志轮转后保留最新事件，文件大小有上限', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hazel-runtime-log-'));
  try {
    const log = createRuntimeLog(folder, { maxBytes: 420 });
    for (let i = 0; i < 20; i++) log.write('info', `event.${i}`);
    log.write('error', 'renderer.exit', new Error('problem'));
    const logs = fs.readdirSync(log.directory).sort();
    assert.deepEqual(logs, ['runtime.log', 'runtime.previous.log']);
    for (const file of logs) assert.ok(fs.statSync(path.join(log.directory, file)).size <= 420);
    const rows = fs.readFileSync(path.join(log.directory, 'runtime.log'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(rows.at(-1).event, 'renderer.exit');
    assert.match(rows.at(-1).details, /Error/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
