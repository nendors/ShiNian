const path = require('node:path');

const NAME = 'ShiNian';
const ARGS = ['--startup'];

function normalizeItemPath(value) {
  const trimmed = String(value || '').trim();
  const quoted = trimmed.match(/^"([^"]+)"/);
  const rawPath = quoted ? quoted[1] : trimmed;
  return path.win32.normalize(rawPath).toLowerCase();
}

function matchesArgs(item) {
  if (Array.isArray(item.args) && item.args.length) {
    return JSON.stringify(item.args) === JSON.stringify(ARGS);
  }
  const raw = String(item.path || '');
  return raw.includes('--startup') || item.args === undefined;
}

function read(app, executable = process.execPath) {
  const value = app.getLoginItemSettings({ path: executable, args: ARGS });
  const targetPath = path.win32.normalize(executable).toLowerCase();
  const entry = value.launchItems?.find(item => (
    item.name === NAME
    && (!item.scope || item.scope === 'user')
    && normalizeItemPath(item.path) === targetPath
    && matchesArgs(item)
  ));
  if (entry) return { enabled: !!entry.enabled, registered: true };
  if (value.executableWillLaunchAtLogin) return { enabled: true, registered: true };
  return { enabled: false, registered: false };
}

function set(app, enabled, executable = process.execPath) {
  app.setLoginItemSettings({ openAtLogin: enabled, enabled, path: executable, args: ARGS, name: NAME });
  const state = read(app, executable);
  if (state.enabled !== enabled) {
    throw new Error(
      state.registered
        ? 'Windows 已禁用该启动项，请在「任务管理器 → 启动应用」中启用拾年后重试'
        : '未能注册当前程序的开机启动项，请确认程序路径存在且当前账户有写入权限',
    );
  }
  return state.enabled;
}

module.exports = { read, set };
