const {ProcessService}=require('./process-service');
class DateNormalizer{
  constructor(progress,manifestDirectory){this.service=new ProcessService('dates',{manifestDirectory},progress);}
  prepare(...args){return this.service.call('servicePrepare',args);}
  restore(...args){return this.service.call('serviceRestore',args);}
  release(){return this.service.call('release');}
  close(){return this.service.close();}
}
module.exports={DateNormalizer};
