'use strict';
// Native source is compiled on the native build host. End users receive
// the vetted helper executable; no compiler or Python is needed at runtime.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const base=path.resolve(__dirname,'../src/main/platform');
const platform=process.platform;
function compile(folder,name,sourceName,command,args){
 const source=path.join(base,folder,sourceName),target=path.join(base,folder,name),temporary=target+'.tmp-'+randomUUID();
 try{execFileSync(command,[...args,'-O2','-Wall','-Wextra','-Werror',source,'-o',temporary],{stdio:'inherit'});fs.chmodSync(temporary,0o755);fs.renameSync(temporary,target);console.log('Built native helper:',folder,name,process.arch);}
 finally{try{fs.unlinkSync(temporary);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
if(platform==='darwin'){
 const arch={x64:'x86_64',arm64:'arm64'}[process.arch];if(!arch)throw Error('Unsupported macOS architecture');
 const args=['clang','-arch',arch,'-mmacosx-version-min=11.0'];
 compile('macos','rename-exclusive','rename-exclusive.c','/usr/bin/xcrun',args);
 compile('macos','handoff-rename','../linux/handoff-rename.c','/usr/bin/xcrun',args);
 compile('macos','set-birthtime','set-birthtime.c','/usr/bin/xcrun',args);
 compile('macos','finder-alias','finder-alias.m','/usr/bin/xcrun',[...args,'-fobjc-arc','-Wno-deprecated-declarations','-framework','Foundation']);
 compile('macos','hidden-extension','hidden-extension.m','/usr/bin/xcrun',[...args,'-fobjc-arc','-framework','Foundation']);
 compile('macos','registered-type','registered-type.m','/usr/bin/xcrun',[...args,'-fobjc-arc','-framework','Foundation','-framework','UniformTypeIdentifiers']);
 compile('macos','automator-runner','automator-runner.m','/usr/bin/xcrun',[...args,'-fobjc-arc','-Wno-deprecated-declarations','-framework','Foundation','-framework','Automator']);
 compile('posix','xattr-helper','xattrs.c','/usr/bin/xcrun',args);
}else if(platform==='linux'){
 compile('posix','xattr-helper','xattrs.c','/usr/bin/cc',[]);
 compile('linux','handoff-rename','handoff-rename.c','/usr/bin/cc',[]);
}
