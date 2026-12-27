import React from 'react';
const LABELS = {
  kind:'项目类型', contains:'文件名包含', notContains:'文件名不包含', extension:'扩展名', nameRegex:'文件名正则',
  nameEquals:'名称完全等于',nameStarts:'名称开头',nameEnds:'名称结尾',extensionNot:'扩展名不属于',ageMax:'最近多少天内',dateRange:'日期区间（文件 / 当前）',weekday:'星期条件',currentWindow:'当前时间窗口',depth:'来源子目录深度',readonly:'文件只读位',childCount:'子项数量（直接/递归）',contentNotContains:'纯文本内容不包含',contentEmpty:'纯文本内容为空',localTag:'含拾年本地标签',localTagMissing:'不含拾年本地标签',localColor:'拾年本地颜色',localCommentContains:'拾年本地注释包含',firstSeenWithinDays:'最近首次监控到（天）',firstSeenAge:'首次监控到至少（天）',lastSuccessWithinDays:'本规则最近成功（天）',lastSuccessNever:'本规则尚无记录成功',baseNameEquals:'基名等于',baseNameContains:'基名包含',baseNameStarts:'基名开头',baseNameEnds:'基名结尾',baseNameNotContains:'基名不含',extensionNone:'无扩展名',fileKind:'实际文件头类型',imageDimension:'图片原始像素尺寸',baseNameRegex:'基名正则',downloadHost:'Windows下载来源域名',downloadPath:'Windows下载来源路径（不含参数）',macDownloadHost:'macOS 来源域名',macDownloadPath:'macOS 来源路径（不含参数）',mailHeaderFrom:'本地EML邮件From地址',macFinderTag:'macOS Finder 标签',macFinderColor:'macOS Finder 标签颜色',macFinderCommentContains:'macOS Finder 注释包含',macLastUsedWithinDays:'macOS 最近系统使用（天）',macLastUsedOlderDays:'macOS 最近系统使用早于（天）',windowsRecentRecordWithinDays:'Windows Recent路径记录（天）',customPredicate:'自定义只读表达式',
  contentContains:'文件内容包含（本地OCR）', age:'至少多少天前', minSizeMB:'最小大小(MB)', maxSizeMB:'最大大小(MB)', always:'始终匹配（显式）',
};
const OPS={all:'AND · 满足全部',any:'OR · 满足任一',none:'NONE · 无一满足'};
const advancedKeys=new Set(['nameEquals','nameStarts','nameEnds','extensionNot','ageMax','dateRange','weekday','currentWindow','depth','readonly','childCount','contentNotContains','contentEmpty','localTag','localTagMissing','localColor','localCommentContains','firstSeenWithinDays','firstSeenAge','lastSuccessWithinDays','lastSuccessNever','baseNameEquals','baseNameContains','baseNameStarts','baseNameEnds','baseNameNotContains','extensionNone','fileKind','imageDimension','baseNameRegex','downloadHost','downloadPath','macDownloadHost','macDownloadPath','mailHeaderFrom','macFinderTag','macFinderColor','macFinderCommentContains','macLastUsedWithinDays','macLastUsedOlderDays','windowsRecentRecordWithinDays','customPredicate']);
const advancedDefault=key=>['downloadHost','downloadPath','macDownloadHost','macDownloadPath'].includes(key)?{field:'hosturl',host:'',includeSubdomains:false,...(['downloadPath','macDownloadPath'].includes(key)?{scheme:'https',pathname:'/',match:'segmentPrefix'}:{})}:key==='imageDimension'?{axis:'width',op:'gte',value:1920}:key==='fileKind'?'pdf':key==='extensionNone'?true:['firstSeenWithinDays','firstSeenAge','lastSuccessWithinDays','macLastUsedWithinDays','macLastUsedOlderDays','windowsRecentRecordWithinDays'].includes(key)?7:key==='lastSuccessNever'?true:key==='macFinderColor'?'red':key==='localColor'?'none':key==='ageMax'?{days:1,basis:'modified'}:key==='dateRange'?{basis:'modified',from:'',to:''}:key==='weekday'?{basis:'modified',days:[1,2,3,4,5]}:key==='currentWindow'?{days:[1,2,3,4,5],start:'09:00',end:'18:00'}:key==='depth'?{op:'eq',value:0}:key==='childCount'?{op:'eq',value:0,kind:'all',includeHidden:true,scope:'direct'}:key==='readonly'||key==='contentEmpty'?true:'';
const defaultValue = key => advancedKeys.has(key)?advancedDefault(key):key==='kind'?'file':key==='age'?{days:1,basis:'modified'}:key==='minSizeMB'||key==='maxSizeMB'?1:key==='always'?true:'';
const newLeaf=()=>({type:'condition',key:'contains',value:''});
function count(node){return 1+(node?.type==='group'?(node.children || []).reduce((n,c)=>n+count(c),0):0)}
function update(root,path,replacement){if(!path.length)return replacement;const [i,...tail]=path;return {...root,children:root.children.map((child,idx)=>idx===i?update(child,tail,replacement):child)};}
function remove(root,path){const parent=path.slice(0,-1),index=path.at(-1);let group=root;for(const i of parent)group=group.children[i];return update(root,parent,{...group,children:group.children.filter((_,i)=>i!==index)});}
function nodeKey(path){return path.length?path.map(i=>i+1).join('.'):'根';}
const dayLabels=['日','一','二','三','四','五','六'];
function AdvancedValue({node,setValue,disabled}){
 const key=node.key,initial=advancedDefault(key),objectValue=initial&&typeof initial==='object';
 const v=objectValue?{...initial,...(node.value&&typeof node.value==='object'&&!Array.isArray(node.value)?node.value:{})}:node.value,change=(k,value)=>setValue({...v,[k]:value});
 const basis=(current=false)=><label>时间依据<select value={v.basis} disabled={disabled} onChange={e=>change('basis',e.target.value)}><option value="modified">实际修改时间</option><option value="created">实际创建时间</option>{current&&<option value="current">当前本地时钟</option>}</select></label>;
 const selectedDays=Array.isArray(v?.days)?v.days:[];
 const days=()=> <div className="weekday-options" aria-label="星期">{dayLabels.map((day,i)=><label className="check" key={i}><input type="checkbox" disabled={disabled} checked={selectedDays.includes(i)} onChange={e=>change('days',e.target.checked?[...selectedDays,i].sort((a,b)=>a-b):selectedDays.filter(n=>n!==i))}/>{'周'+day}</label>)}</div>;
 const amount=(limit)=><div className="form-grid"><label>比较<select value={v.op} disabled={disabled} onChange={e=>change('op',e.target.value)}><option value="eq">等于</option><option value="gte">至少</option><option value="lte">至多</option></select></label><label>数量<input type="number" required min="0" max={limit} disabled={disabled} value={v.value??''} onChange={e=>change('value',e.target.value===''?'':Number(e.target.value))}/></label></div>;
 switch(key){
 case 'customPredicate':return <label>受限条件表达式<textarea required maxLength={512} rows={3} disabled={disabled} value={v||''} placeholder={'kind == "file" && sizeBytes / 1024 >= 100 && startsWith(lower(name), "report")'} onChange={e=>setValue(e.target.value)}/><small>变量：name、baseName、extension（含点）、kind、sizeBytes、modifiedAgeDays、createdAgeDays、depth、readonly、hour、weekday；支持 &&、||、!、比较、四则及 contains/startsWith/endsWith/lower/upper/len/round 等。只读、强类型、无任意代码或外部访问；未知证据阻断，不允许直接回收。</small></label>;
 case 'ageMax':return <div className="form-grid">{basis()}<label>天数<input type="number" min="1" required disabled={disabled} value={v.days??''} onChange={e=>change('days',Number(e.target.value))}/></label></div>;
 case 'dateRange':return <div>{basis(true)}<div className="form-grid"><label>开始日期（含）<input type="date" disabled={disabled} value={v.from||''} onChange={e=>change('from',e.target.value)}/></label><label>结束日期（含）<input type="date" disabled={disabled} value={v.to||''} onChange={e=>change('to',e.target.value)}/></label></div><small>至少填一个日期，按设备本地日历计算。{v.basis==='current'?'仅在规则评估时判断当前日期；需要按日期处理已有文件时，请配置定时扫描。':''}</small></div>;
 case 'weekday':return <div>{basis(true)}{days()}</div>;
 case 'currentWindow':return <div>{days()}<div className="form-grid"><label>开始<input type="time" required disabled={disabled} value={v.start} onChange={e=>change('start',e.target.value)}/></label><label>结束<input type="time" required disabled={disabled} value={v.end} onChange={e=>change('end',e.target.value)}/></label></div><small>跨午夜时以窗口开始星期计，结束时刻不包含。</small></div>;
 case 'depth':return <div>{amount(1000)}<small>相对最近匹配来源，直接子项深度0。</small></div>;
 case 'childCount':return <div>{amount(100000)}<label>统计范围<select disabled={disabled} value={v.scope||"direct"} onChange={e=>change('scope',e.target.value)}><option value="direct">直接子项（原规则）</option><option value="recursive">所有后代（双次核验）</option></select></label><label>统计类型<select disabled={disabled} value={v.kind} onChange={e=>change('kind',e.target.value)}><option value="all">全部子项</option><option value="file">普通文件</option><option value="folder">真实文件夹</option></select></label><label className="check"><input type="checkbox" disabled={disabled} checked={v.includeHidden} onChange={e=>change('includeHidden',e.target.checked)}/>包含点号开头名称</label><small>{v.scope==='recursive'?'最多10万项，两次完整身份快照都一致才判断；拒绝链接、挂载点、私有项和不可靠证据。不允许直接回收。点号目录关闭时整棵子树不计数。':'不递归，不跟随链接。'}</small></div>;
 case 'readonly':return <label>权限位<select disabled={disabled} value={String(v)} onChange={e=>setValue(e.target.value==='true')}><option value="true">只读</option><option value="false">有写入位</option></select><small>这不是实际文件锁或ACL探测。</small></label>;
 case 'macFinderColor':return <label>Finder标签颜色<select disabled={disabled} value={v||'red'} onChange={e=>setValue(e.target.value)}>{Object.entries({red:'红',orange:'橙',yellow:'黄',green:'绿',blue:'蓝',purple:'紫',gray:'灰'}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><small>仅真实macOS普通文件已有的Finder标签属性；不更改标签，未知阻断，不直接回收。</small></label>;
 case 'macFinderTag':case 'macFinderCommentContains':return <label>{key==='macFinderTag'?'标签名称（精确）':'注释包含'}<input required disabled={disabled} maxLength={key==='macFinderTag'?128:512} value={v||''} onChange={e=>setValue(e.target.value)}/><small>仅真实macOS普通文件已有的Finder属性；不返回原始值，未知阻断，不直接回收。</small></label>;
 case 'localColor':return <label>本地颜色<select disabled={disabled} value={v||'none'} onChange={e=>setValue(e.target.value)}>{Object.entries({none:'无',red:'红',orange:'橙',yellow:'黄',green:'绿',blue:'蓝',purple:'紫',gray:'灰'}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><small>仅拾年本机数据库，不代表系统颜色标签。</small></label>;
 case 'extensionNone':return <p>只匹配没有扩展名的普通文件；文件夹不匹配。</p>;
 case 'mailHeaderFrom':return <label>导出邮件的From地址（精确）<input type='email' required maxLength={254} disabled={disabled} value={v||''} placeholder='name@example.com' onChange={e=>setValue(e.target.value)}/><small>仅本机EML前32KiB中头部，不读取邮箱，不解析或保存正文/附件，不验证发件人真实性；未知阻断，不直接回收。规则导出可能包含你填写的地址。</small></label>;
 case 'macDownloadPath':case 'macDownloadHost':
 case 'downloadPath':
 case 'downloadHost':return <div>{!key.startsWith('mac')&&<label>来源字段<select value={v.field} disabled={disabled} onChange={e=>change('field',e.target.value)}><option value='hosturl'>下载地址域名</option><option value='referrerurl'>引用页面域名</option></select></label>}<label>域名<input required placeholder='example.com' value={v.host} disabled={disabled} onChange={e=>change('host',e.target.value)}/></label><label className='check'><input type='checkbox' checked={v.includeSubdomains} disabled={disabled} onChange={e=>change('includeSubdomains',e.target.checked)}/>包含真实子域名</label>{['downloadPath','macDownloadPath'].includes(key)&&<><label>协议<select disabled={disabled} value={v.scheme} onChange={e=>change('scheme',e.target.value)}><option value='https'>HTTPS</option><option value='http'>HTTP</option><option value='any'>HTTP/HTTPS</option></select></label><label>URL路径（不含 ? 或 #）<input required maxLength={512} value={v.pathname||''} disabled={disabled} placeholder='/reports/2026' onChange={e=>change('pathname',e.target.value)}/></label><label>匹配方式<select disabled={disabled} value={v.match} onChange={e=>change('match',e.target.value)}><option value='segmentPrefix'>完整目录前缀</option><option value='exact'>完整路径等于</option></select></label></>}<small>{key.startsWith('mac')?'仅macOS现有来源属性中的有效HTTP(S)记录，不区分下载和引用地址；':'仅Windows已有Zone.Identifier本地标记；'}不访问网站，缺失或未知时阻断。路径条件不传回原URL、查询参数或片段，不直接回收。</small></div>;
 case 'imageDimension':return <div><label>像素轴<select aria-label="图片尺寸轴" value={v.axis} disabled={disabled} onChange={e=>change('axis',e.target.value)}><option value="width">原始宽度</option><option value="height">原始高度</option></select></label><div className="form-grid"><label>比较<select aria-label="图片尺寸比较" value={v.op} disabled={disabled} onChange={e=>change('op',e.target.value)}><option value="eq">等于</option><option value="gte">至少</option><option value="lte">至多</option></select></label><label>像素<input aria-label="图片像素" type="number" min="1" max="1000000" step="1" required disabled={disabled} value={v.value??''} onChange={e=>change('value',e.target.value===''?'':Number(e.target.value))}/></label></div><small>PNG/JPEG/GIF/WebP、常见未压缩 BMP、单页经典 TIFF 本机头部证据；原始图像或画布尺寸，未应用EXIF方向，不解码，不直接回收；多页/异常/未知阻断。</small></div>;
 case 'fileKind':return <label>实际文件头<select aria-label="文件头签名" value={v||'pdf'} disabled={disabled} onChange={e=>setValue(e.target.value)}>{Object.entries({pdf:'PDF',png:'PNG',jpeg:'JPEG',gif:'GIF',zip:'ZIP/容器',webp:'WebP',mp4:'ISO媒体容器',ole:'OLE复合文档',wav:'WAV',flac:'FLAC','7z':'7-Zip',rar:'RAR',gzip:'GZIP',xz:'XZ'}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><small>本机读取最多16字节，仅签名证据；未知阻断，不执行文件、不直接回收。</small></label>;
 case 'macLastUsedWithinDays':case 'macLastUsedOlderDays':case 'windowsRecentRecordWithinDays':return <label>天数<input type="number" min="1" max="365000" required value={v??''} disabled={disabled} onChange={e=>setValue(Number(e.target.value))}/><small>{key==='windowsRecentRecordWithinDays'?'仅Windows Recent已有本地路径快捷方式记录时间，不是实际打开时刻；不执行快捷方式，不访问外部地址，不允许直接回收。':'仅macOS Spotlight LaunchServices 最近使用日期，缺失时阻断，不等于所有应用的打开历史。'}不使用访问时间猜测。</small></label>;
 case 'firstSeenWithinDays':case 'firstSeenAge':case 'lastSuccessWithinDays':return <label>天数<input type="number" min="1" max="365000" required value={v??''} disabled={disabled} onChange={e=>setValue(Number(e.target.value))}/><small>使用拾年实际记录，未记录不冒充创建时间；当前规则版本的成功记录独立。</small></label>;
 case 'lastSuccessNever':return <p>当前规则版本尚无已记录成功，不推测旧版本历史。</p>;
 case 'contentEmpty':return <p>仅对能完整读取的纯文本格式检测空白；其他类型未知时阻断规则。</p>;
 default:return <label>值<input required disabled={disabled} value={v??''} onChange={e=>setValue(e.target.value)}/>{key==='contentNotContains'&&<small>只对完整纯文本进行否定判定，不将OCR漏识别当作不存在。</small>}</label>;
 }
}
export function ConditionTreeEditor({ tree, onChange, disabled = false }) {
  const total=count(tree), canGrow=total<64;
  function render(node,path=[],depth=1){
    const name=nodeKey(path),set=value=>onChange(update(tree,path,value));
    if(node.type==='group'){
      return <fieldset key={name} className="condition-group"><legend>{path.length?'子条件组 '+name:'根条件组'}</legend>
        <div className="row condition-head">
          <label>匹配方式<select aria-label={`条件组 ${name} 匹配方式`} value={node.op} disabled={disabled} onChange={e=>set({...node,op:e.target.value})}>{Object.entries(OPS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          {path.length>0 && <button type="button" disabled={disabled} onClick={()=>onChange(remove(tree,path))}>移除本组</button>}
        </div>
        {node.children.length===0 && <p className="recovery-warning" role="alert">空条件组不能保存；至少添加一个有效条件。</p>}
        {node.children.map((child,i)=>render(child,[...path,i],depth+1))}
        <div className="actions">
          <button type="button" disabled={disabled||!canGrow||depth>=6} onClick={()=>set({...node,children:[...node.children,newLeaf()]})}>＋ 条件</button>
          <button type="button" disabled={disabled||total>62||depth>=5} onClick={()=>set({...node,children:[...node.children,{type:'group',op:'all',children:[newLeaf()]}]})}>＋ 子条件组</button>
        </div>
      </fieldset>;
    }
    const setValue=value=>set({...node,value});
    return <div key={name} className="condition-leaf">
      <label>条件 {name}<select aria-label={`条件 ${name} 类型`} value={node.key} disabled={disabled} onChange={e=>set({type:'condition',key:e.target.value,value:defaultValue(e.target.value)})}>
        {Object.entries(LABELS).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select></label>
      {node.key==='kind' ? <label>类型<select value={node.value} disabled={disabled} onChange={e=>setValue(e.target.value)}><option value="file">文件</option><option value="folder">文件夹</option></select></label>
      :node.key==='age' ? <div className="form-grid"><label>天数<input type="number" min="1" required value={node.value?.days??''} disabled={disabled} onChange={e=>setValue({...node.value,days:e.target.value===''?'':Number(e.target.value)})}/></label><label>时间依据<select value={node.value?.basis||'modified'} disabled={disabled} onChange={e=>setValue({...node.value,basis:e.target.value})}><option value="modified">修改时间</option><option value="created">真正创建时间</option><option value="legacy-created">原版创建时间兼容（修改时间）</option></select></label></div>
      :advancedKeys.has(node.key)?<AdvancedValue node={node} setValue={setValue} disabled={disabled}/>:node.key==='always' ? <p>显式全匹配；可能匹配来源内所有项目，请确认其他条件与动作。</p>
      :<label>值<input aria-label={`条件 ${name} 值`} type={['minSizeMB','maxSizeMB'].includes(node.key)?'number':'text'} min={['minSizeMB','maxSizeMB'].includes(node.key)?'0.01':undefined} step={['minSizeMB','maxSizeMB'].includes(node.key)?'any':undefined} required value={node.value??''} disabled={disabled} onChange={e=>setValue(['minSizeMB','maxSizeMB'].includes(node.key)?e.target.value===''?'':Number(e.target.value):e.target.value)}/></label>}
      <button type="button" disabled={disabled} onClick={()=>onChange(remove(tree,path))}>移除条件</button>
    </div>;
  }
  return <section className="condition-tree-editor">
    <p>复杂条件组可嵌套组合，最多64个节点、深度6层；必要条件错误时阻断，不视为普通未匹配。</p>
    <p role="status">当前节点：{total}/64</p>
    {tree?.type==='group'?render(tree):<p role="alert">条件树结构无效，需要重新创建草稿。</p>}
  </section>;
}
