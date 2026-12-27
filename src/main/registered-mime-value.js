'use strict';
// A deliberately bounded MIME token grammar; no parameters or regex input.
const TOKEN='[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,62}',EXACT=new RegExp('^'+TOKEN+'/'+TOKEN+'$'),FAMILY=new RegExp('^'+TOKEN+'/\\*$');
function isMime(v){return typeof v==='string'&&v.length<=127&&EXACT.test(v);}
function validRule(v){return !!v&&typeof v==='object'&&!Array.isArray(v)&&typeof v.mime==='string'&&v.mime.length<=127&&(isMime(v.mime)||FAMILY.test(v.mime));}
function matches(actual,value){if(!isMime(actual)||!validRule(value))throw Error('无效登记MIME');const wanted=value.mime.toLowerCase(),type=actual.toLowerCase();return wanted.endsWith('/*')?type.split('/')[0]===wanted.split('/')[0]:type===wanted;}
module.exports={isMime,validRule,matches};
