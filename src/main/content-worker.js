const {parentPort:threadPort,workerData:threadData}=require('node:worker_threads');
const parentPort=threadPort||{on:(event,handler)=>process.on(event,handler),postMessage:value=>process.send?.(value)};
const workerData=threadData||JSON.parse(process.env.SHI_NIAN_CONTENT_CONFIG);
if(!threadPort)process.on('disconnect',()=>process.exit());
const {fs,handleStatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install');
const {StringDecoder}=require('node:string_decoder');
const {Readable}=require('node:stream');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {signature}=require('../shared/file-signature');
const TEXT_LIMIT=2097152,FILE_LIMIT=100*1024*1024,XML_LIMIT=30000000;
const PLAIN_TEXT_EXTS=new Set(['.txt','.md','.csv','.json','.xml','.html','.htm','.log','.yaml','.yml','.js','.ts','.css','.sql','.ini']);
// Strict decoding is required for negative text conditions: Buffer.toString
// silently drops an incomplete UTF-16 code unit and substitutes invalid UTF-8.
// Unknown binary/legacy encodings must not be treated as evidence of absence.
function decodePlainText(bytes){
  let encoding='utf-8';
  if(bytes[0]===255&&bytes[1]===254)encoding='utf-16le';
  else if(bytes[0]===254&&bytes[1]===255)encoding='utf-16be';
  try{
    const text=new TextDecoder(encoding,{fatal:true}).decode(bytes);
    if(text.includes('\u0000'))throw Error('binary-marked');
    return text;
  }catch{
    throw Object.assign(Error('纯文本编码无效或含二进制空字符；仅支持完整 UTF-8 或带 BOM 的 UTF-16，不推断文字缺失'),{code:'RULE_METADATA_UNAVAILABLE'});
  }
}
let database,cacheGet,cachePut;
async function cachedText(file,password,expectedRevision){
  if(password!==undefined&&password!==null){const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||expectedRevision&&signature(stat)!==expectedRevision)throw Error('受保护PDF版本已变化，请重新授权');try{const result=await extract(file,stat,false,password);if(result.length>TEXT_LIMIT||!sameRevision(stat,await fs.lstat(file)))throw Error('PDF内容或身份变化');return result;}catch{throw Error('受保护PDF无法完整读取；请核对密码、文件状态及大小限制');}}
  if(!database){database=new DatabaseSync(workerData.database);database.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS content(file TEXT PRIMARY KEY,stamp TEXT NOT NULL,text TEXT NOT NULL)');cacheGet=database.prepare('SELECT text FROM content WHERE file=? AND stamp=?');cachePut=database.prepare('INSERT INTO content VALUES(?,?,?) ON CONFLICT(file) DO UPDATE SET stamp=excluded.stamp,text=excluded.text');}
  const stat=await fs.lstat(file);if(!stat.isFile())return '';const revision=signature(stat),stamp=PLAIN_TEXT_EXTS.has(path.extname(file).toLowerCase())?'strict-text-v2:'+revision:revision,cached=cacheGet.get(file,stamp);if(cached){if(signature(await fs.lstat(file))!==revision)throw Object.assign(new Error('文件在内容识别期间发生变化'),{code:'FILE_CHANGED',path:file});return cached.text;}
  const text=await extract(file,stat);if(text.length>TEXT_LIMIT)throw new Error('提取文字超过 2 MB 限制');if(signature(await fs.lstat(file))!==revision)throw Object.assign(new Error('文件在内容识别期间发生变化'),{code:'FILE_CHANGED',path:file});
  cachePut.run(file,stamp,text);return text;
}
let ocr;
async function recognize(image){
  if(!ocr){const {createWorker}=require('tesseract.js');const directory=workerData.modelDirectory;await fs.mkdir(directory,{recursive:true});for(const code of ['eng','chi_sim']){const model=require(`@tesseract.js-data/${code}`);const source=path.join(path.dirname(model.langPath),'4.0.0_best_int',`${code}.traineddata.gz`);try{await fs.copyFile(source,path.join(directory,`${code}.traineddata.gz`),require('node:fs').constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;}}ocr=await createWorker('eng+chi_sim',1,{langPath:directory,gzip:true,cacheMethod:'none',logger:()=>{}});}
  return(await ocr.recognize(image)).data.text;
}
// Stop oversized text and compressed Office XML during extraction rather
// than building the entire result first. Keep the existing character limits.
function accumulator(limit,message){
  let value='',length=0;
  return{append(part){length+=part.length;if(length>limit)throw new Error(message);value+=part;},get text(){return value;},get length(){return length;}};
}
async function readBuffer(file,stat,limit,message){
  if(stat.size>limit)throw new Error(message);
  // One allocation based on the observed size. A racing grow/shrink must not
  // silently read or parse a truncated document or allocate unbounded memory.
  const handle=await fs.open(file,'r');
  const changed=()=>Object.assign(new Error('文件在内容识别期间发生变化'),{code:'FILE_CHANGED',path:file});
  try{
    if(!sameRevision(stat,await handleStatExact(handle)))throw changed();
    const buffer=Buffer.allocUnsafe(stat.size);let offset=0;
    while(offset<buffer.length){const {bytesRead}=await handle.read(buffer,offset,Math.min(1024*1024,buffer.length-offset),offset);if(!bytesRead)throw changed();offset+=bytesRead;}
    if((await handle.read(Buffer.allocUnsafe(1),0,1,offset)).bytesRead||!sameRevision(stat,await handleStatExact(handle))||!sameRevision(stat,await fs.lstat(file)))throw changed();
    return buffer;
  }finally{await handle.close();}
}
function* textNodes(node,key=''){
  if(node==null)return;
  if(Array.isArray(node)){for(const child of node)yield* textNodes(child,key);return;}
  if(typeof node==='object'){for(const [k,v]of Object.entries(node))yield* textNodes(v,k);return;}
  if(/(^|:)(t|v)$/.test(key)||key==='#text')yield String(node);
}
function* officeLines(node,key=''){
  if(node==null)return;
  if(Array.isArray(node)){for(const child of node)yield* officeLines(child,key);return;}
  if(typeof node!=='object')return;
  if(/(^|:)(p|row|si)$/.test(key)){const line=[...textNodes(node)].join(' ').trim();if(line)yield line;return;}
  for(const [k,v]of Object.entries(node))yield* officeLines(v,k);
}
async function office(file,ext,stat,preview=false){
  const zip=await require('jszip').loadAsync(await readBuffer(file,stat,FILE_LIMIT,'内容识别仅支持 100 MB 以下文件'));
  const {XMLParser}=require('fast-xml-parser');const parser=new XMLParser({ignoreAttributes:false,parseTagValue:false});
  const output=accumulator(TEXT_LIMIT,'提取文字超过 2 MB 限制');let total=0;
  const pattern=ext==='.docx'?/^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/:ext==='.pptx'?/^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/:/^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/;
  for(const entry of Object.values(zip.files).filter(e=>pattern.test(e.name)).sort((a,b)=>a.name.localeCompare(b.name))){
    const xml=accumulator(XML_LIMIT-total,'Office 展开内容超过 30 MB 限制'),decoder=new StringDecoder('utf8');
    const stream=entry.nodeStream('nodebuffer');
    try{for await(const chunk of Readable.wrap(stream))xml.append(decoder.write(chunk));}finally{stream.destroy();}
    xml.append(decoder.end());total+=xml.length;
    const parsed=parser.parse(xml.text);let first=true;const lines=preview?[...officeLines(parsed)]:[];for(const value of lines.length?lines:textNodes(parsed)){if(!first)output.append(lines.length?'\n':' ');output.append(value);first=false;}output.append('\n');
  }
  return output.text;
}
async function extract(file,stat,preview=false,password=null){
  if(stat.size>FILE_LIMIT)throw new Error('内容识别仅支持 100 MB 以下文件');
  const ext=path.extname(file).toLowerCase();
  if(['.docx','.xlsx','.pptx'].includes(ext))return office(file,ext,stat,preview);
  if(['.png','.jpg','.jpeg','.bmp','.tif','.tiff','.webp'].includes(ext)){
    const {loadImage,createCanvas}=require('@napi-rs/canvas');const image=await loadImage(await readBuffer(file,stat,FILE_LIMIT,'内容识别仅支持 100 MB 以下文件'));if(image.width*image.height>40000000)throw new Error('图片超过 4000 万像素限制');const canvas=createCanvas(image.width,image.height);canvas.getContext('2d').drawImage(image,0,0);return recognize(canvas.toBuffer('image/png'));
  }
  if(ext==='.pdf'){
    const canvas=require('@napi-rs/canvas');for(const key of ['DOMMatrix','ImageData','Path2D'])if(!globalThis[key])globalThis[key]=canvas[key];
    const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const base=path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g,'/')+'/';
    const loading=pdfjs.getDocument({...(password==null?{}:{password}),data:new Uint8Array(await readBuffer(file,stat,FILE_LIMIT,'内容识别仅支持 100 MB 以下文件')),useSystemFonts:true,isImageDecoderSupported:false,isOffscreenCanvasSupported:false,useWasm:false,isEvalSupported:false,cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/'});
    try{const doc=await loading.promise;if(doc.numPages>100)throw new Error('PDF 超过 100 页限制');const text=accumulator(TEXT_LIMIT,'提取文字超过 2 MB 限制');for(let n=1;n<=doc.numPages;n++){const page=await doc.getPage(n);const data=await page.getTextContent();const line=preview?data.items.map(i=>(i.str||'')+(i.hasEOL?'\n':' ')).join('').trimEnd():data.items.map(i=>i.str||'').join(' ');if(line.trim())text.append(line+'\n');else{const viewport=page.getViewport({scale:2});if(viewport.width*viewport.height>40000000)throw new Error('PDF 页面过大');const surface=canvas.createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));await page.render({background:"rgb(255,255,255)",canvas:surface,canvasContext:surface.getContext('2d'),viewport}).promise;text.append((await recognize(surface.toBuffer('image/png')))+'\n');}page.cleanup();}return text.text;}finally{await loading.destroy();}
  }
  if(PLAIN_TEXT_EXTS.has(ext)){if(stat.size>TEXT_LIMIT)throw new Error('文本超过 2 MB 限制');const data=await readBuffer(file,stat,TEXT_LIMIT,'文本超过 2 MB 限制');return decodePlainText(data);}
  throw new Error(`不支持内容识别的格式：${ext||'无扩展名'}（支持 PDF、DOCX、XLSX、PPTX、图片及文本）`);
}
// Name review is interactive and deliberately bypasses the persisted OCR text
// cache. It returns only a short in-memory preview and a bounded first-page image.
async function namePreview(file,password=null,expectedRevision=null,textOnly=false) {
  const start=await fs.lstat(file);
  if(!start.isFile() || start.isSymbolicLink())throw new Error('仅支持普通文件的本地预览');
  if(start.size>FILE_LIMIT)throw new Error('文件超过本地内容预览大小上限');
  const stamp=signature(start),ext=path.extname(file).toLowerCase();if(expectedRevision&&stamp!==expectedRevision)throw Error('受保护PDF版本已变化，请重新授权');
  let text='',image=null,contentError='',imageError='';
  try { text=await extract(file,start,true,password); } catch(error){contentError=password==null?error.message:'受保护PDF无法完整读取，请核对密码和文件状态';}
  if(!textOnly)try {
    const canv=require('@napi-rs/canvas');
    if(['.png','.jpg','.jpeg','.bmp','.tif','.tiff','.webp'].includes(ext)) {
      const img=await canv.loadImage(await readBuffer(file,start,FILE_LIMIT,'图片超限'));
      if(img.width*img.height>40000000)throw new Error('图片超过像素限制');
      const scale=Math.min(1,840/Math.max(img.width,img.height)),surface=canv.createCanvas(Math.max(1,Math.round(img.width*scale)),Math.max(1,Math.round(img.height*scale)));
      surface.getContext('2d').drawImage(img,0,0,surface.width,surface.height);
      image='data:image/png;base64,'+surface.toBuffer('image/png').toString('base64');
    } else if(ext==='.pdf') {
      for(const key of ['DOMMatrix','ImageData','Path2D'])if(!globalThis[key])globalThis[key]=canv[key];
      const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs'),base=path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g,'/')+'/';
      const loading=pdfjs.getDocument({...(password==null?{}:{password}),data:new Uint8Array(await readBuffer(file,start,FILE_LIMIT,'PDF超限')),useSystemFonts:true,isImageDecoderSupported:false,isOffscreenCanvasSupported:false,useWasm:false,isEvalSupported:false,cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/'});
      try {
        const doc=await loading.promise,page=await doc.getPage(1),raw=page.getViewport({scale:1}),view=page.getViewport({scale:Math.min(1.5,840/Math.max(raw.width,raw.height))});
        const surface=canv.createCanvas(Math.max(1,Math.ceil(view.width)),Math.max(1,Math.ceil(view.height)));
        await page.render({canvas:surface,canvasContext:surface.getContext('2d'),viewport:view,background:'rgb(255,255,255)'}).promise;page.cleanup();
        image='data:image/png;base64,'+surface.toBuffer('image/png').toString('base64');
      }finally{await loading.destroy();}
    }
  }catch(error){imageError=password==null?error.message:'受保护PDF页面无法预览';}
  if(signature(await fs.lstat(file))!==stamp)throw Object.assign(new Error('文件在本地预览期间变化，重新预览后再改名'),{code:'FILE_CHANGED'});
  if(image&&image.length>3000000){image=null;imageError='缩略图超过传输限制';}
  const full=String(text||'');return {text:full.slice(0,24000),textTruncated:full.length>24000,image,contentError,imageError};
}
let queue=Promise.resolve();parentPort.on('message',({id,file,preview,previewTextOnly,password,expectedRevision})=>{queue=queue.then(async()=>{try{parentPort.postMessage(preview?{id,preview:await namePreview(file,password,expectedRevision,previewTextOnly===true)}:{id,text:await cachedText(file,password,expectedRevision)});}catch(error){parentPort.postMessage({id,error:error.message,code:error.code});}});});
