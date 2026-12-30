// A landing page is a route, not an instruction to scan every file.
// Optional totals are read sequentially, never used as action evidence.
// If navigation invalidates a request, finish only the already-started read.
export function createManualReviewSummaryReader(){
 let active=false;
 return {
  get busy(){return active;},
  async read(calls,{current=()=>true,publish=()=>{}}={}){
   if(active||!current())return false;
   active=true;
   try{
    for(const [key,read,normalize] of calls){
     if(!current())return false;
     let value;
     try{value=normalize(await read());if(!Number.isSafeInteger(value.count)||value.count<0)value={count:null,more:false};}
     catch{value={count:null,more:false};}
     if(!current())return false;
     publish(key,value);
    }
    return true;
   }finally{active=false;}
  }
 };
}

export function manualReviewSummaryCalls(backend,{names=true,versions=true}={}){
 const result=[];
 if(names)result.push(['names',()=>backend.nameReviewList({scope:'history',mode:'suggested',limit:1}),r=>({count:r.total,more:!!r.nextCursor})]);
 if(versions)result.push(['versions',()=>backend.versionReviewList({scope:'history',limit:1}),r=>({count:r.total,more:!!r.nextCursor})]);
 result.push(['recovery',()=>backend.recoveryList({limit:25,includeCompleted:false}),r=>({count:r.transactions.length+r.invalid.length,more:!!r.nextCursor})]);
 return result;
}
