const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  state: () => ipcRenderer.invoke('state'),
  choose: () => ipcRenderer.invoke('choose'),
  tasks: () => ipcRenderer.invoke('tasks'),
  onTasks: callback => subscribe('tasks', callback),
  validateKeywords: value => ipcRenderer.invoke('validateKeywords', value),
  save: data => ipcRenderer.invoke('save', data),
  scan: (preview, ruleId = null) => ipcRenderer.invoke('scan', preview, ruleId),
  pickFile: () => ipcRenderer.invoke('pickFile'),
  diagnose: (filePath, ruleId = null) => ipcRenderer.invoke('diagnose', filePath, ruleId),
  exportRules: () => ipcRenderer.invoke('exportRules'),
  importRules: () => ipcRenderer.invoke('importRules'),
  process: (files, preview, rules) => ipcRenderer.invoke('process', files.map(f => webUtils.getPathForFile(f)), preview, rules),
  cancelTask: id => ipcRenderer.invoke('cancelTask', id),
  undoTask: id => ipcRenderer.invoke('undoTask', id),
  show: () => ipcRenderer.invoke('show'),
  openUserData: () => ipcRenderer.invoke('openUserData'),
  openRuntimeLogs: () => ipcRenderer.invoke('openRuntimeLogs'),
  open: p => ipcRenderer.invoke('open', p),
  renameHistoryTarget: (id, newName) => ipcRenderer.invoke('renameHistoryTarget', id, newName),
  renameBatch: entries => ipcRenderer.invoke('renameBatch', entries),
  keepDuplicate: id => ipcRenderer.invoke('keepDuplicate', id),
  retryVerification: id => ipcRenderer.invoke('retryVerification', id),
  deleteExhaustedRetry: id => ipcRenderer.invoke('deleteExhaustedRetry', id),
  retryPending: () => ipcRenderer.invoke('retryPending'),
  previewExclusions: (folder, value) => ipcRenderer.invoke('previewExclusions', folder, value),
  saveExclusions: (folder, value) => ipcRenderer.invoke('saveExclusions', folder, value),
  recognition: () => ipcRenderer.invoke('recognition'),
  onRecognition: callback => subscribe('recognition', callback),
  cancelPrefetch: () => ipcRenderer.invoke('cancelPrefetch'),
  undo: id => ipcRenderer.invoke('undo', id),
  preferences: data => ipcRenderer.invoke('preferences', data),
  schedule: data => ipcRenderer.invoke('schedule', data),
  scriptPick: () => ipcRenderer.invoke('scriptPick'),
  onProgress: callback => subscribe('progress', callback),
  onState: callback => subscribe('state', callback),
});
