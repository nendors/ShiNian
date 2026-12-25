const path=require('node:path');

// Reserved by the application for reversible overwrite/rename operations.
// Never treat these names (or their descendants) as ordinary candidates.
function isRecoveryName(name){
  return /^\.shinian-(?:overwrite|rename)-/i.test(name);
}
function hasRecoveryPath(file){
  return path.resolve(file).split(process.platform==='win32'?/[\\/]+/:/\/+/).some(isRecoveryName);
}
function isTemporaryName(name) {
  return isRecoveryName(name) || name.startsWith('~$') || /\.(?:tmp|temp|crdownload|part|partial|download|opdownload|filepart|swp|swo)$/i.test(name);
}

module.exports = { isTemporaryName,isRecoveryName,hasRecoveryPath };
