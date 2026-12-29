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
function isGraphName(name){return typeof name==='string'&&/^文件关系图\.html$/i.test(name);}
function isGraphPath(file){return typeof file==='string'&&file.split(/[\\/]+/).some(isGraphName);}
function isOrganizingExcluded(file){return isGraphPath(file)||require('./safe-install').isRecoveryArtifact(file);}
function isTemporaryName(name) {
  return isGraphName(name) || syncPrivateName(name) || isRecoveryName(name) || name.startsWith('~$') || /\.(?:tmp|temp|crdownload|part|partial|download|opdownload|filepart|swp|swo)$/i.test(name);
}

module.exports = { isTemporaryName,isRecoveryName,hasRecoveryPath,isGraphName,isGraphPath,isOrganizingExcluded };
