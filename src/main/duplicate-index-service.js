const {ProcessService}=require('./process-service');
const {signature}=require('../shared/file-signature');
class DuplicateIndex{
  constructor(file,progress){this.service=new ProcessService('index',{file},progress);}
  async load(){try{return await this.service.call('load');}catch(error){await this.service.close();throw error;}}
  check(...args){return this.service.call('check',args);}
  verifySource(...args){return this.service.call('verifySource',args);}
  hash(...args){return this.service.call('hash',args);}
  close(){return this.service.close();}
}
module.exports={DuplicateIndex,signature};
