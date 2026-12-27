'use strict';
// Independent native test fixture. Only called for explicitly created
// synthetic files on a native macOS runner; never shipped in the app.
const fs=require('node:fs/promises'),path=require('node:path'),{execFileSync}=require('node:child_process');
const code='#define _DARWIN_C_SOURCE 1\n#include <sys/stat.h>\n#include <string.h>\nint main(int argc,char **argv){struct stat st;if(argc!=3||lstat(argv[1],&st)||!S_ISREG(st.st_mode))return 1;unsigned int wanted=st.st_flags;if(!strcmp(argv[2],"1"))wanted|=UF_IMMUTABLE;else if(!strcmp(argv[2],"0"))wanted&=~UF_IMMUTABLE;else return 2;if(chflags(argv[1],wanted)||lstat(argv[1],&st)||st.st_flags!=wanted)return 3;return 0;}\n';
async function makeFlagFixture(root){
 if(process.platform!=='darwin')throw Error('native macOS required');
 const directory=await fs.mkdtemp(path.join(root,'mac-flag-fixture-')),source=path.join(directory,'set-flag.c'),binary=path.join(directory,'set-flag');
 await fs.writeFile(source,code);execFileSync('/usr/bin/xcrun',['clang','-Wall','-Wextra','-Werror',source,'-o',binary]);
 return (file,desired)=>{const relative=path.relative(root,file);if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||typeof desired!=='boolean')throw Error('fixture only permits the isolated synthetic root');execFileSync(binary,[file,desired?'1':'0']);};
}
module.exports={makeFlagFixture};
