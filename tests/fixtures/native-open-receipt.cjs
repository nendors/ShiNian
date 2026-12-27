// Test-only local receiver. Compiles a disposable native app; no installed
// user app, registration as default handler, network, or documents outside
// the fixture are needed. An independently observed receipt proves that
// the actual selected application got the archived file, not just spawn().
'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util'),{randomUUID}=require('node:crypto');
const run=promisify(execFile),opts={timeout:90000,maxBuffer:2*1024*1024,windowsHide:true};
async function createReceiptApp(parent){
 const root=await fs.realpath(await fs.mkdtemp(path.join(parent,'open-receipt-')));
 const receipt=path.join(root,'received.bin'),receivedPath=path.join(root,'received-path.txt');
 let application;
 if(process.platform==='linux'){
  application=path.join(root,'fixture-receiver');const source=path.join(root,'receiver.c');
  await fs.writeFile(source,`#include <stdio.h>
#include <string.h>
#include <stdlib.h>
int main(int argc,char **argv) {
 if(argc!=2) return 2;
 char *tail=strrchr(argv[0],'/'); if(!tail) return 3;
 *tail=0;
 char receipt[4096],record[4096];
 if(snprintf(receipt,sizeof(receipt),"%s/received.bin",argv[0])>=sizeof(receipt)||snprintf(record,sizeof(record),"%s/received-path.txt",argv[0])>=sizeof(record))return 4;
 FILE *in=fopen(argv[1],"rb"),*out=fopen(receipt,"wb"); if(!in||!out)return 5;
 char buf[4096];size_t n,total=0;
 while((n=fread(buf,1,sizeof(buf),in))>0){total+=n;if(total>65536||fwrite(buf,1,n,out)!=n)return 6;}
 if(ferror(in)||fclose(out)||fclose(in))return 7;
 FILE *p=fopen(record,"wb");if(!p)return 8;
 if(fwrite(argv[1],1,strlen(argv[1]),p)!=strlen(argv[1])||fclose(p))return 9;
 return 0;
}`);
  await run('cc',['-O2','-o',application,source],opts);
 }else if(process.platform==='win32'){
  application=path.join(root,'fixture-receiver.exe');const source=path.join(root,'receiver.cs');
  await fs.writeFile(source,`using System;
using System.IO;
using System.Text;
class Receiver {
 static int Main(string[] args) {
  if (args.Length!=1) return 2;
  string root=Path.GetDirectoryName(typeof(Receiver).Assembly.Location);
  FileInfo file=new FileInfo(args[0]); if(file.Length>65536) return 3;
  File.WriteAllBytes(Path.Combine(root,"received.bin"),File.ReadAllBytes(args[0]));
  File.WriteAllText(Path.Combine(root,"received-path.txt"),args[0],new UTF8Encoding(false));
  return 0;
 }
}`);
  const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  await run(compiler,['/nologo','/target:exe','/out:'+application,source],opts);
 }else if(process.platform==='darwin'){
  application=path.join(root,'Fixture Receiver.app');const contents=path.join(application,'Contents'),binary=path.join(contents,'MacOS','receiver'),source=path.join(root,'receiver.m');
  await fs.mkdir(path.dirname(binary),{recursive:true});
  const id='com.shinian.fixture.receiver.'+randomUUID().replace(/-/g,'');
  await fs.writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>receiver</string><key>CFBundleName</key><string>Fixture Receiver</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSUIElement</key><true/><key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeName</key><string>Synthetic PNG</string><key>CFBundleTypeRole</key><string>Viewer</string><key>LSHandlerRank</key><string>None</string><key>LSItemContentTypes</key><array><string>public.png</string></array></dict></array></dict></plist>`);
  await fs.writeFile(source,`#import <Cocoa/Cocoa.h>
@interface Receiver : NSObject<NSApplicationDelegate>
@end
@implementation Receiver
- (void)application:(NSApplication *)app openFiles:(NSArray<NSString *> *)files {
 if(files.count!=1){[app replyToOpenOrPrint:NSApplicationDelegateReplyFailure];[app terminate:nil];return;}
 NSString *file=files[0];
 NSString *root=[[[NSBundle mainBundle] bundlePath] stringByDeletingLastPathComponent];
 NSDictionary *attrs=[[NSFileManager defaultManager] attributesOfItemAtPath:file error:nil];
 NSData *data=[attrs fileSize]<=65536?[NSData dataWithContentsOfFile:file]:nil;
 BOOL ok=data&&[data writeToFile:[root stringByAppendingPathComponent:@"received.bin"] atomically:YES]&&[file writeToFile:[root stringByAppendingPathComponent:@"received-path.txt"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
 [app replyToOpenOrPrint:ok?NSApplicationDelegateReplySuccess:NSApplicationDelegateReplyFailure];
 [app terminate:nil];
}
@end
int main(void){@autoreleasepool{NSApplication *app=[NSApplication sharedApplication]; Receiver *delegate=[Receiver new];app.delegate=delegate;[app run];}return 0;}
`);
  await run('/usr/bin/xcrun',['clang','-fobjc-arc','-framework','Cocoa','-o',binary,source],opts);
  await run('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',application],opts);
 }else throw Error('Unsupported native fixture platform');
 return {application:await fs.realpath(application),receipt,receivedPath};
}
async function waitForReceipt(fixture,expectedPath,expectedBytes){
 const end=Date.now()+20000;let observed=null;
 while(Date.now()<end){
  try{const actualPath=await fs.readFile(fixture.receivedPath,'utf8'),actualBytes=await fs.readFile(fixture.receipt);observed={actualPath,actualBytes};if(actualPath&&actualBytes.equals(expectedBytes)&&await fs.realpath(actualPath)===await fs.realpath(expectedPath))return observed;}catch(e){if(e.code!=='ENOENT'&&e.code!=='EACCES')throw e;}
  await new Promise(r=>setTimeout(r,80));
 }
 throw Error('Selected native receiver did not independently confirm exact archived document '+(observed?'(receipt differs)':'(no complete receipt)'));
}
module.exports={createReceiptApp,waitForReceipt};
