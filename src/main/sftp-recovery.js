'use strict';
const {inspectSftpIntent,recoveryUrls}=require('./sftp-transfer');
function recoveryContext(run,index){
 if(!run||!['running','failed','steps-completed','abandoned'].includes(run.phase)||!Number.isInteger(index)||index<1||index>12)throw Error('仅支持已有远端中断登记');
 const row=run.evidence?.find(r=>r.index===index),step=run.plan?.steps?.[index-1];
 if(row?.type!=='sftp'||step?.type!=='sftp'||step.confirmExternal!==true||typeof step.profileId!=='string'||typeof row.input!=='string'||!row.remoteIntent||row.remoteEvidence?.remoteVerified===true)throw Error('没有未确认的SFTP远端计划');
 return {row,profileId:step.profileId};
}
async function inspectRecovery(run,index,profiles,progress){
 const {row,profileId}=recoveryContext(run,index);
 // Check the non-secret profile URL against durable intent before touching
 // credentials or opening a connection. No new host can be selected here.
 const info=profiles.info(profileId);recoveryUrls(info,row.input,row.remoteIntent);
 const profile=await profiles.credentials(profileId);
 return inspectSftpIntent(row.input,profile,row.remoteIntent,{progress});
}
module.exports={recoveryContext,inspectRecovery};
