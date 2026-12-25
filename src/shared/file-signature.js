const legacySignature=stat=>`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
const signature=stat=>[stat.devExact,stat.inoExact,stat.sizeExact,stat.mtimeNsExact,stat.ctimeNsExact].every(v=>typeof v==='string')?'v2:'+ [stat.devExact,stat.inoExact,stat.sizeExact,stat.mtimeNsExact,stat.ctimeNsExact].join(':'):legacySignature(stat);
const stableSignature=stat=>[stat.devExact,stat.inoExact,stat.sizeExact,stat.mtimeNsExact].every(v=>typeof v==='string')?'v2:'+ [stat.devExact,stat.inoExact,stat.sizeExact,stat.mtimeNsExact].join(':'):`${stat.size}:${stat.mtimeMs}`;
module.exports={signature,legacySignature,stableSignature};
