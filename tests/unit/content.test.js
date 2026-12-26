const{test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const path=require('node:path');const os=require('node:os');const{ContentRecognizer}=require('../../src/main/content');const{plan}=require('../../src/main/organizer');
test('内容识别覆盖 Office、文本、PDF、图片 OCR、扫描 PDF，并复用 SQLite 缓存',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-content-'));const reader=new ContentRecognizer(path.join(root,'content.sqlite'));t.after(async()=>{await reader.close();await fs.rm(root,{recursive:true,force:true});});
  const textFile=path.join(root,'data.txt');await fs.writeFile(textFile,'采购 合同 Invoice');assert.match(await reader.text(textFile),/采购/);
  reader.start=()=>{throw new Error('不应重新提取未变化文件');};assert.match(await reader.text(textFile),/Invoice/);delete reader.start;
  const zipClass=require('jszip');for(const[extension,entry,xml]of [['docx','word/document.xml','<w:document xmlns:w="test"><w:p><w:r><w:t>采购合同 DOCX</w:t></w:r></w:p></w:document>'],['xlsx','xl/sharedStrings.xml','<sst><si><t>采购合同 XLSX</t></si></sst>'],['pptx','ppt/slides/slide1.xml','<p:sld xmlns:p="test" xmlns:a="test"><a:t>采购合同 PPTX</a:t></p:sld>']]){const zip=new zipClass();zip.file(entry,xml);const file=path.join(root,'data.'+extension);await fs.writeFile(file,await zip.generateAsync({type:'nodebuffer'}));assert.match(await reader.text(file),/采购合同/);}
  const{PDFDocument,StandardFonts}=require('pdf-lib');const pdf=await PDFDocument.create();const page=pdf.addPage();const font=await pdf.embedFont(StandardFonts.Helvetica);page.drawText('Contract PDF 2026',{x:50,y:700,size:24,font});const file=path.join(root,'data.pdf');await fs.writeFile(file,await pdf.save());assert.match(await reader.text(file),/Contract PDF/);
  const textPreview=reader.text(file,{preview:true,previewTextOnly:true}),imagePreview=reader.text(file,{preview:true});assert.notEqual(textPreview,imagePreview);const [only,full]=await Promise.all([textPreview,imagePreview]);assert.match(only.text,/Contract PDF/);assert.equal(only.image,null);assert.equal(only.textTruncated,false);assert.match(full.image,/^data:image\/png;base64,/);
  const{createCanvas}=require('@napi-rs/canvas');const canvas=createCanvas(800,160),context=canvas.getContext('2d');context.fillStyle='white';context.fillRect(0,0,800,160);context.fillStyle='black';context.font='bold 55px Arial';context.fillText('INVOICE 2026',30,100);const image=path.join(root,'scan.png');const png=canvas.toBuffer('image/png');await fs.writeFile(image,png);assert.match(await reader.text(image),/invoice/i);
  const scanned=await PDFDocument.create();const embedded=await scanned.embedPng(png);scanned.addPage([800,160]).drawImage(embedded,{x:0,y:0,width:800,height:160});const scan=path.join(root,'scanned.pdf');await fs.writeFile(scan,await scanned.save());assert.match(await reader.text(scan),/invoice/i);
  const rules=[{enabled:true,kind:'file',contentContains:'采购',name:'content',grouping:'year',action:'copy'}];assert.equal((await plan(textFile,{destination:path.join(root,'out'),rules},true,f=>reader.text(f))).rule,'content');
  await fs.writeFile(textFile,'changed');assert.equal(await reader.text(textFile),'changed');
});
test('内容识别串行去重，预识别让位于交互请求，并支持取消',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-content-queue-')),reader=new ContentRecognizer(path.join(root,'cache.sqlite'));t.after(async()=>{await reader.close();await fs.rm(root,{recursive:true,force:true});});
 const files=await Promise.all(['a','b','c'].map(async name=>{const file=path.join(root,name+'.txt');await fs.writeFile(file,name);return file;}));
 reader.setBusy(true);reader.prefetch(files);assert.equal(reader.status().waiting,0);reader.setBusy(false);
 const one=reader.text(files[0]),same=reader.text(files[0]);assert.equal(one,same);assert.equal(await one,'a');
 const controller=new AbortController();controller.abort();await assert.rejects(reader.text(files[1],{signal:controller.signal}),{code:'ABORT_ERR'});
 const values=await Promise.all(files.map(file=>reader.text(file)));assert.deepEqual(values,['a','b','c']);assert.equal(reader.status().waiting,0);assert.equal(reader.status().active,null);
});

test('strict complete plain-text decoding rejects malformed encodings and old permissive cache',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-strict-text-')),dbPath=path.join(root,'content.sqlite'),reader=new ContentRecognizer(dbPath);
 t.after(async()=>{await reader.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const exact=require('../../src/main/exact-stat'),{signature}=require('../../src/shared/file-signature'),{DatabaseSync}=require('node:sqlite');
 const validText='采购合同 draft',utf16=Buffer.from(validText,'utf16le');
 const valid=[['utf8',Buffer.from(validText)],['utf8bom',Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(validText)])],['utf16le',Buffer.concat([Buffer.from([0xff,0xfe]),utf16])],['utf16be',Buffer.concat([Buffer.from([0xfe,0xff]),Buffer.from(utf16).swap16()])]];
 const malformed=[['odd-le',Buffer.from([0xff,0xfe,0x61,0,0x62])],['odd-be',Buffer.from([0xfe,0xff,0,0x61,0])],['lone-surrogate',Buffer.from([0xff,0xfe,0,0xd8])],['bad-utf8',Buffer.from([0x61,0xc3])],['binary',Buffer.from([0x61,0,0x62])],['utf32',Buffer.from([0xff,0xfe,0,0,0x61,0,0,0])]];
 const bad=[];
 for(const [name,bytes] of malformed){const file=path.join(root,name+'.txt');await fs.writeFile(file,bytes);bad.push([file,bytes]);}
 const legacy=new DatabaseSync(dbPath);legacy.exec('CREATE TABLE content(file TEXT PRIMARY KEY,stamp TEXT NOT NULL,text TEXT NOT NULL)');
 const insert=legacy.prepare('INSERT INTO content VALUES(?,?,?)');for(const [file] of bad)insert.run(file,signature(await exact.fs.lstat(file)),'formerly accepted');legacy.close();
 for(const [name,bytes] of valid){const file=path.join(root,name+'.txt');await fs.writeFile(file,bytes);assert.equal(await reader.text(file),validText);assert.equal(await reader.text(file),validText);}
 for(const [file,bytes] of bad){await assert.rejects(reader.text(file),{code:'RULE_METADATA_UNAVAILABLE'});assert.deepEqual(await fs.readFile(file),bytes);}
 const first=bad[0][0],destination=path.join(root,'archive'),rule={id:'strict-negative',enabled:true,name:'negative',kind:'any',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'contentNotContains',value:'draft'}]},sources:[root],destination,action:'copy',grouping:'year'};
 const dates=new (require('../../src/main/dates-service').DateNormalizer)(),index=new (require('../../src/main/duplicate-index-service').DuplicateIndex)(path.join(root,'index.sqlite'));
 try{
  const config={rules:[rule,{id:'fallback',enabled:true,name:'trash',action:'trash',kind:'file',sources:[root]}],history:[],watches:[root],destination,datePolicy:{enabled:false}};
  const result=await require('../../src/main/pipeline').processPathsNow({paths:[first],rules:true,configStore:{config,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,contentRecognizer:reader,reportProgress:()=>{},currentTask:{id:'strict-text-test',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('invalid encoding must block fallback'),cloudCheck:async()=>new Set()});
  assert.match(result[0].error,/编码/);assert.deepEqual(await fs.readFile(first),bad[0][1]);await assert.rejects(fs.stat(destination),{code:'ENOENT'});
 }finally{await dates.close();await index.close();}
});
