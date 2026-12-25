const {parentPort,workerData}=require('node:worker_threads');
const {matcher}=require('./watch-exclusions');
parentPort.postMessage(workerData.names.filter(matcher(workerData.rule)));
