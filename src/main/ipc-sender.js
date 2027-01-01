'use strict';
const path=require('node:path'),{fileURLToPath}=require('node:url');
function sameLocalFile(url,expectedFile,platform=process.platform){
  try{
    const u=new URL(url);if(u.protocol!=='file:'||u.username||u.password||u.port||u.search||u.hash)return false;
    const impl=platform==='win32'?path.win32:path.posix;
    // Use Node's platform-specific conversion on the actual running platform.
    const normalize=v=>{const x=impl.resolve(v);return platform==='win32'?x.toLowerCase():x;};
    return normalize(fileURLToPath(u))===normalize(expectedFile);
  }catch{return false;}
}
function isTrustedIpcSender(event,contents,expectedFile){
  // Refuse unknown, destroyed, child/embedded frames and stale document URLs.
  // Do not trust a renderer-supplied path or transferable preview token alone.
  try{
    if(!contents||contents.isDestroyed()||event?.sender!==contents)return false;
    const frame=event.senderFrame,main=contents.mainFrame;
    if(!frame||!main)return false;
    const equal=frame===main||(Number.isInteger(frame.processId)&&Number.isInteger(frame.routingId)&&frame.processId===main.processId&&frame.routingId===main.routingId);
    return equal&&frame.parent===null&&sameLocalFile(frame.url,expectedFile);
  }catch{return false;}
}
function trustedHandler(check,handler){
  return (event,...args)=>{
    if(!check(event))throw Object.assign(Error('来自非信任工作台的请求已阻止'),{code:'UNTRUSTED_IPC_SENDER'});
    return handler(event,...args);
  };
}
module.exports={sameLocalFile,isTrustedIpcSender,trustedHandler};
