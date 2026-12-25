'use strict';
// Restricted, typed expression interpreter for user-defined conditions.
// No eval, dynamic code, property access, file/network/process APIs, regex,
// loops or assignment. Preview and execution use identical pure evaluation.
const MAX_LENGTH=512,MAX_TOKENS=128,MAX_DEPTH=16;
const VARIABLES={name:'string',baseName:'string',extension:'string',kind:'string',sizeBytes:'number',modifiedAgeDays:'number',createdAgeDays:'number',depth:'number',readonly:'boolean',hour:'number',weekday:'number'};
const FUNCTIONS={
 contains:{args:['string','string'],out:'boolean',call:(a,b)=>a.includes(b)},startsWith:{args:['string','string'],out:'boolean',call:(a,b)=>a.startsWith(b)},endsWith:{args:['string','string'],out:'boolean',call:(a,b)=>a.endsWith(b)},
 lower:{args:['string'],out:'string',call:a=>a.toLocaleLowerCase()},upper:{args:['string'],out:'string',call:a=>a.toLocaleUpperCase()},len:{args:['string'],out:'number',call:a=>Array.from(a).length},
 abs:{args:['number'],out:'number',call:Math.abs},floor:{args:['number'],out:'number',call:Math.floor},ceil:{args:['number'],out:'number',call:Math.ceil},round:{args:['number'],out:'number',call:Math.round}
};
const OPS=['===','!==','<=','>=','&&','||','==','!=','+','-','*','/','%','!','<','>','(',')',','];
const PRECEDENCE={'||':1,'&&':2,'==':3,'!=':3,'===':3,'!==':3,'<':4,'>':4,'<=':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
const own=(object,key)=>Object.hasOwn(object,key);
const invalid=message=>Object.assign(Error('自定义条件：'+message),{code:'PREDICATE_INVALID'});
function tokenize(input){
 if(typeof input!=='string'||!input.trim()||input.length>MAX_LENGTH)throw invalid('表达式长度须为1–512字符');
 const tokens=[];
 for(let i=0;i<input.length;){
  if(/\s/.test(input[i])){i++;continue;}
  if(tokens.length>=MAX_TOKENS)throw invalid('表达式元素超过128个');
  const rest=input.slice(i),quoted=rest.match(/^"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/);
  if(quoted){tokens.push({type:'string',value:JSON.parse(quoted[0])});i+=quoted[0].length;continue;}
  const number=rest.match(/^\d+(?:\.\d+)?/);
  if(number){const value=Number(number[0]);if(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)throw invalid('数字超出安全范围');tokens.push({type:'number',value});i+=number[0].length;continue;}
  const identifier=rest.match(/^[A-Za-z_][A-Za-z0-9_]*/);
  if(identifier){const value=identifier[0];tokens.push(value==='true'||value==='false'?{type:'boolean',value:value==='true'}:{type:'identifier',value});i+=value.length;continue;}
  const op=OPS.find(value=>rest.startsWith(value));if(!op)throw invalid('位置 '+(i+1)+' 含不支持的语法');tokens.push({type:'op',value:op});i+=op.length;
 }
 tokens.push({type:'end',value:''});return tokens;
}
function parse(input){
 const tokens=tokenize(input);let pos=0;
 const peek=()=>tokens[pos],consume=()=>tokens[pos++],match=value=>peek().type==='op'&&peek().value===value,expect=value=>{if(!match(value))throw invalid('缺少 '+value);consume();};
 function primary(depth){
  if(depth>MAX_DEPTH)throw invalid('嵌套层数超过16');
  if(match('!')||match('-')||match('+')){const op=consume().value,x=primary(depth+1),type=op==='!'?'boolean':'number';if(x.type!==type)throw invalid(op+' 需要 '+type+' 值');return {kind:'unary',op,x,type};}
  if(match('(')){consume();const e=expression(1,depth+1);expect(')');return e;}
  const token=consume();
  if(['number','boolean','string'].includes(token.type))return {kind:'literal',type:token.type,value:token.value};
  if(token.type!=='identifier')throw invalid('需要变量、值或函数');
  if(match('(')){
   if(!own(FUNCTIONS,token.value))throw invalid('函数不允许：'+token.value);
   const f=FUNCTIONS[token.value],args=[];consume();
   if(!match(')')){for(;;){args.push(expression(1,depth+1));if(!match(','))break;consume();}}
   expect(')');if(args.length!==f.args.length||args.some((x,i)=>x.type!==f.args[i]))throw invalid(token.value+' 参数类型或数量不正确');
   return {kind:'call',name:token.value,args,type:f.out};
  }
  if(!own(VARIABLES,token.value))throw invalid('变量不允许：'+token.value);
  return {kind:'variable',name:token.value,type:VARIABLES[token.value]};
 }
 function expression(min,depth){
  let left=primary(depth);
  while(peek().type==='op'&&own(PRECEDENCE,peek().value)&&PRECEDENCE[peek().value]>=min){
   const op=consume().value,right=expression(PRECEDENCE[op]+1,depth+1);let type;
   if(['&&','||'].includes(op)){if(left.type!=='boolean'||right.type!=='boolean')throw invalid('逻辑运算需要布尔值');type='boolean';}
   else if(['+','-','*','/','%'].includes(op)){if(left.type!=='number'||right.type!=='number')throw invalid('算术运算需要数字');type='number';}
   else{if(left.type!==right.type||(['<','>','<=','>='].includes(op)&&left.type==='boolean'))throw invalid('比较需要相同且可比较的类型');type='boolean';}
   left={kind:'binary',op,left,right,type};
  }return left;
 }
 const ast=expression(1,1);if(peek().type!=='end')throw invalid('存在多余或不允许的语法');if(ast.type!=='boolean')throw invalid('最终结果必须是布尔值');return ast;
}
const cache=new Map();
function compile(input){if(cache.has(input)){const ast=cache.get(input);cache.delete(input);cache.set(input,ast);return ast;}const ast=parse(input);if(cache.size>=256)cache.delete(cache.keys().next().value);cache.set(input,ast);return ast;}
function evaluate(input,read){
 const ast=typeof input==='string'?compile(input):input;
 function value(n){
  if(n.kind==='literal')return n.value;
  if(n.kind==='variable'){const result=read(n.name);if(typeof result!==n.type||n.type==='number'&&(!Number.isFinite(result)||Math.abs(result)>Number.MAX_SAFE_INTEGER))throw invalid('变量证据不可用：'+n.name);return result;}
  if(n.kind==='call')return FUNCTIONS[n.name].call(...n.args.map(value));
  if(n.kind==='unary'){const x=value(n.x);return n.op==='!'?!x:n.op==='-'?-x:+x;}
  const x=value(n.left);if(n.op==='&&')return x&&value(n.right);if(n.op==='||')return x||value(n.right);const y=value(n.right);let out;
  switch(n.op){case '===':case '==':return x===y;case '!==':case '!=':return x!==y;case '<':return x<y;case '>':return x>y;case '<=':return x<=y;case '>=':return x>=y;case '+':out=x+y;break;case '-':out=x-y;break;case '*':out=x*y;break;case '/':out=x/y;break;case '%':out=x%y;break;default:throw invalid('未知运算');}
  if(!Number.isFinite(out)||Math.abs(out)>Number.MAX_SAFE_INTEGER)throw invalid('算术结果无效或超出范围');return out;
 }
 return value(ast);
}
module.exports={compile,evaluate,VARIABLES};
