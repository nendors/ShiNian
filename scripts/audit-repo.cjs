'use strict';
// Read-only source inventory. No network, no scanning user directories, no
// source removal. In CI use the actual Git index; a staged source directory
// without Git may explicitly be checked separately, not as a tracked audit.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const roots=['src','tests','scripts','docs','assets','licenses','.github'];
const top=['README.md','CHANGELOG.md','CONTRIBUTING.md','LICENSE.md','THIRD_PARTY_NOTICES.md','package.json','package-lock.json','electron-builder.config.cjs','vite.config.mjs','.nvmrc','.editorconfig','.gitattributes','.gitignore'];
const slash=p=>p.split(path.sep).join('/');
const allowedGenerated=p=>/^src\/main\/platform\/(macos|posix|linux)\/(handoff-rename|rename-exclusive|xattr-helper|set-birthtime|finder-alias|hidden-extension|automator-runner|registered-type)(?:\.tmp-.*)?$/.test(p);
const forbidden=p=>/(?:^|\/)(?:node_modules|dist|renderer-dist|artifacts|\.git|\.codex|\.agents|\.aws|\.venv)(?:\/|$)/i.test(p)||/(?:^|\/)(?:\.env(?:\..*)?|settings\.json|name-learning\.json|credentials\.json|\.public-manifest\.json|\.DS_Store|Thumbs\.db)$/i.test(p)||/\.(?:log|sqlite(?:3)?(?:-wal|-shm)?|db|pem|pfx|p12|key|exe|dmg|AppImage)$/i.test(p)||allowedGenerated(p);
function stagedPaths(root){
 const result=top.filter(p=>fs.existsSync(path.join(root,p)));
 function walk(dir){for(const item of fs.readdirSync(path.join(root,dir),{withFileTypes:true})){const p=dir+'/'+item.name;if(forbidden(p))continue;if(item.isDirectory())walk(p);else result.push(p);}}
 for(const dir of roots)if(fs.existsSync(path.join(root,dir)))walk(dir);
 return result.sort();
}
function trackedPaths(root){return execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024}).split('\0').filter(Boolean).sort();}
function audit(root,paths,mode){
 const errors=[],notes=[],files=new Set(paths),textFiles=new Map(),markdown=[];
 for(const p of paths){
  if(path.isAbsolute(p)||p.split('/').includes('..')||p.includes('\\')){errors.push({path:p,issue:'unsafe path'});continue;}
  if(forbidden(p)){errors.push({path:p,issue:'generated or private path tracked'});continue;}
  const file=path.join(root,p);let s;
  try{s=fs.lstatSync(file);}catch{errors.push({path:p,issue:'missing source path'});continue;}
  if(!s.isFile()||s.isSymbolicLink()){errors.push({path:p,issue:'unexpected non-regular path'});continue;}
  if(/\.(?:js|jsx|cjs|mjs|md|css|html|json|ya?ml|c|m|py)$/i.test(p)&&s.size<4*1024*1024&&!p.startsWith('licenses/')&&p!=='package-lock.json'){
   const body=fs.readFileSync(file,'utf8');textFiles.set(p,body);
   // High-confidence private key material only; return path/category, never data.
   if(/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=]{32,}/.test(body))errors.push({path:p,issue:'possible private key material'});
  }
  if(p.endsWith('.md'))markdown.push(p);
 }
 let localLinks=0;
 for(const p of markdown){
  const body=fs.readFileSync(path.join(root,p),'utf8');
  for(const match of body.matchAll(/\]\(([^\s)]+)\)/g)){
   const link=match[1].split('#')[0];if(!link||/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(link))continue;
   let decoded;try{decoded=decodeURIComponent(link);}catch{errors.push({path:p,issue:'invalid local Markdown path'});continue;}
   const target=path.posix.normalize(path.posix.join(path.posix.dirname(p),decoded));localLinks++;
   if(target.startsWith('../')||(!files.has(target)&&![...files].some(x=>x.startsWith(target+'/'))))errors.push({path:p,issue:'missing local Markdown link',target});
  }
 }
 // Broad lexical reference screening, not a reachability proof. Test-only,
 // dynamic paths, preload bridges and platform entry points require review.
 const source=[...textFiles].filter(([p])=>/^src\/(main|shared|renderer|preload)\//.test(p)&&/\.(?:js|jsx|cjs|mjs)$/.test(p));
 const candidates=[],nonProductionReferences=[];
 for(const [p] of source){const stem=path.posix.basename(p).replace(/\.(?:js|jsx|cjs|mjs)$/,'');if(stem==='index'||stem==='main'||stem==='App')continue;
  const references=[...textFiles].filter(([q,body])=>q!==p&&(body.includes('/'+stem)||body.includes("'"+stem)||body.includes('"'+stem)||body.includes(stem+'.js')||body.includes(stem+'.jsx'))).map(([q])=>q);
  if(!references.length)candidates.push(p);
  else if(!references.some(q=>q.startsWith('src/')||q.startsWith('scripts/')||q==='package.json'||q==='vite.config.mjs'||q==='electron-builder.config.cjs'))nonProductionReferences.push(p);
 }
 notes.push('Lexical-only zero-reference candidates require manual dynamic and packaging review; never deletion authority.');
 return {mode,fileCount:paths.length,markdownCount:markdown.length,localLinks,sourceModuleCount:source.length,referenceCandidates:candidates,nonProductionReferences,errors,notes};
}
if(require.main===module){try{const root=__dirname+'/..',staged=process.argv.includes('--staged');const result=audit(root,staged?stagedPaths(root):trackedPaths(root),staged?'staged-source-not-git-index':'actual-git-index');console.log(JSON.stringify(result,null,2));if(result.errors.length)process.exitCode=1;}catch(e){console.error('Audit unavailable:',e.message);process.exitCode=1;}}
module.exports={audit,stagedPaths,trackedPaths,forbidden};
