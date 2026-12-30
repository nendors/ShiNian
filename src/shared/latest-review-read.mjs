// Only for read-only workbench list requests, never for mutations or previews.
// Keep one active request and one newest waiting request. A stale pending list
// must not start after a new search/scope or tab has invalidated its context.
export function createLatestReviewReadQueue(){
 let running=false,pending=null;
 function drain(){
  if(running||!pending)return;
  const entry=pending;pending=null;running=true;
  Promise.resolve().then(()=>entry.current()?entry.read():undefined)
   .then(entry.resolve,entry.reject).finally(()=>{running=false;drain();});
 }
 return {
  submit(read,current=()=>true){
   return new Promise((resolve,reject)=>{
    if(pending)pending.resolve(undefined);
    pending={read,current,resolve,reject};drain();
   });
  }
 };
}
