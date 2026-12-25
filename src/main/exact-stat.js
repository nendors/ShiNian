'use strict';
// Native BigInt Stats retain the full NTFS file index / POSIX inode. A single
// system call supplies both compatibility Number fields and exact string
// evidence, with no second pathname lookup or unsafe integer rounding.
const native=require('node:fs/promises');
const fields=['dev','mode','nlink','uid','gid','rdev','blksize','ino','size','blocks'];
const times=['atime','mtime','ctime','birthtime'];
const types=['isFile','isDirectory','isSymbolicLink','isBlockDevice','isCharacterDevice','isFIFO','isSocket'];
const milliseconds=ns=>Number(ns/1000000000n)*1000+Number(ns%1000000000n)/1000000;
function normalizeExact(raw){
 if(typeof raw?.ino!=='bigint'||typeof raw.dev!=='bigint')throw Object.assign(Error('系统未返回精确文件身份'),{code:'FILE_IDENTITY_UNAVAILABLE'});
 const result={};for(const key of fields)if(typeof raw[key]==='bigint')result[key]=Number(raw[key]);
 for(const key of times){result[key+'Ms']=milliseconds(raw[key+'Ns']);result[key+'NsExact']=String(raw[key+'Ns']);Object.defineProperty(result,key,{value:raw[key],enumerable:false});}
 result.devExact=String(raw.dev);result.inoExact=String(raw.ino);result.sizeExact=String(raw.size);
 for(const key of types)Object.defineProperty(result,key,{value:raw[key].bind(raw),enumerable:false});
 return result;
}
const lstatExact=async file=>normalizeExact(await native.lstat(file,{bigint:true}));
const statExact=async file=>normalizeExact(await native.stat(file,{bigint:true}));
const handleStatExact=async handle=>normalizeExact(await handle.stat({bigint:true}));
const fs=Object.create(native);Object.defineProperties(fs,{lstat:{value:lstatExact,enumerable:true},stat:{value:statExact,enumerable:true}});
module.exports={normalizeExact,lstatExact,statExact,handleStatExact,fs};
