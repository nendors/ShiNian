const {parentPort,workerData}=require('node:worker_threads');
const {matcher}=require('./watch-exclusions');
parentPort.once('message',message=>{if(message!=='start')throw Error('无效的匹配请求');parentPort.postMessage(workerData.names.filter(matcher(workerData.rule)));});
parentPort.postMessage({ready:true});
