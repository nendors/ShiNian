const path=require('node:path');
const {syncPrivateName,hasSyncPrivatePath}=require('./sync-protection');

// Reserved by the application for reversible overwrite/rename operations.
// Never treat these names (or their descendants) as ordinary candidates.
function isRecoveryName(name){
  return /^\.shinian-(?:overwrite|rename|recovery-copy|sync-archive|verified-copy|verified-move|retire-copy|rule-trash|workflow)-/i.test(name);
}
function hasRecoveryPath(file){
  return hasSyncPrivatePath(file)||path.resolve(file).split(process.platform==='win32'?/[\\/]+/:/\/+/).some(isRecoveryName);
}
function isTemporaryName(name) {
  return syncPrivateName(name) || isRecoveryName(name) || name.startsWith('~$') || /\.(?:tmp|temp|crdownload|part|partial|download|opdownload|filepart|swp|swo)$/i.test(name);
}

module.exports = { isTemporaryName,isRecoveryName,hasRecoveryPath };
