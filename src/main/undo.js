const fs = require('./filesystem');
const {readStream}=require('./io-watchdog');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { execute } = require('./organizer');
const {readTags,writeTags}=require('./automation');
async function fingerprint(root, onFileHash = null,onProgress=()=>{}) {
  if(process.env.SHI_NIAN_SERVICE_WORKER!=='1')return fs.fingerprint(root,onFileHash);
  const hash = createHash('sha256');
  let visited=0;
  async function visit(file, relative) {
    const before = await fs.lstat(file);
    if(++visited%100===0)onProgress('正在核验归档结构…',{phase:'verification',source:file,processed:visited,total:null});
    let fileHash;
    hash.update(JSON.stringify([relative, before.isSymbolicLink() ? 'link' : before.isDirectory() ? 'directory' : 'file']));
    if (before.isSymbolicLink()) hash.update(await fs.readlink(file));
    else if (before.isDirectory()) for (const name of (await fs.readdir(file)).sort()) await visit(path.join(file, name), path.join(relative, name));
    else { const content = createHash('sha256');let bytesRead=0;for await (const chunk of readStream(file)){content.update(chunk);bytesRead+=chunk.length;onProgress('正在核验归档内容…',{phase:'verification',source:file,bytesRead,bytesTotal:before.size});}const digest=content.digest();fileHash=digest.toString('hex'); hash.update(digest); }
    const after = await fs.lstat(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino) throw new Error('核验时文件发生变化，请稍后重试');
    if(fileHash&&onFileHash)onFileHash(file,fileHash,after);
  }
  await visit(root, ''); return hash.digest('hex');
}
async function undo(item) {
  let undoTagError;
  if (!item.undoFingerprint || item.undoneAt || item.replacedAt || item.error || item.skipped) throw new Error('该记录不支持撤销、已经撤销或已被新文件替换');
  const confirmUnchanged = async () => {
    if (await fingerprint(item.target) !== item.undoFingerprint) throw new Error('归档内容已被修改，已停止撤销');
  };
  await confirmUnchanged();
  if(item.tagsAfter&&process.platform==='darwin'&&JSON.stringify(await readTags(item.target))!==JSON.stringify(item.tagsAfter))throw new Error('Finder 标签已被修改，已停止撤销');
  if (item.action === 'move') {
    try { await fs.lstat(item.source); throw new Error('原位置已有同名项目，已停止撤销'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    await execute({ source: item.target, target: item.source, action: 'move' }, confirmUnchanged);
    if(item.tagsBefore&&process.platform==='darwin')try{await writeTags(item.source,item.tagsBefore);}catch(e){undoTagError=e.message;}
  } else if (item.action === 'copy') {
    await confirmUnchanged();
    await fs.rm(item.target, { recursive: true });
  }
  else throw new Error('不支持撤销该操作');
  return { ...item, undoneAt: new Date().toISOString(), undoTagError };
}
module.exports = { fingerprint, undo };
