const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {readStream,copy}=require('../../src/main/io-watchdog');
test('无读取进展时关闭流并报告可重试超时',async()=>{
 const stream=readStream('blocked',{idleMs:30,open:()=>new Readable({read(){}})});
 await assert.rejects(async()=>{for await(const chunk of stream)void chunk;},{code:'FILE_TIMEOUT'});assert.equal(stream.destroyed,true);
});
test('复制子进程卡住时结束进程后再报错，源文件保留且目标不再写入',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-watchdog-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const source=path.join(root,'source'),target=path.join(root,'target'),script=path.join(root,'stall.cjs');await fs.writeFile(source,'original');await fs.writeFile(script,"require('node:fs').writeFileSync(process.argv[3],'partial');setInterval(()=>{},1000)");
 await assert.rejects(copy(source,target,{script,idleMs:300}),{code:'FILE_TIMEOUT'});assert.equal(await fs.readFile(source,'utf8'),'original');await fs.rm(target,{force:true});await new Promise(r=>setTimeout(r,50));await assert.rejects(fs.stat(target),{code:'ENOENT'});
});
test('复用的复制进程超时退出后，下一个请求能重新启动并正常复制',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-copy-recovery-'));t.after(async()=>{require('../../src/main/io-watchdog').close();await fs.rm(root,{recursive:true,force:true});});
 const source=path.join(root,'source'),target=path.join(root,'target');await fs.writeFile(source,'safe source');
 await assert.rejects(copy(source,target,{idleMs:1}),{code:'FILE_TIMEOUT'});await copy(source,target);assert.equal(await fs.readFile(target,'utf8'),'safe source');assert.equal(await fs.readFile(source,'utf8'),'safe source');
});
