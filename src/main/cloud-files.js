const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathKey } = require('../shared/path-key');
const {protectedRoot,protectionContains}=require('./sync-protection');
const os=require('node:os');

// FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_OFFLINE
const RECALL_FLAGS = 0x400000 | 0x40000 | 0x1000;
const REPARSE_POINT = 0x400;
const PATH_LIMIT = 4096;
const ENUMERATION_LIMIT = 20000;
const validAttribute = n => Number.isInteger(n) && n >= 0 && n <= 0x7fffffff;
// Unknown/ambiguous provider data may not authorize a content read.
function isStrictUnknown(n) {
  return !validAttribute(n) || n===0 || (n & REPARSE_POINT)!==0;
}
function parseAttributes(output,count) {
  const lines=output.split(/\r?\n/).filter(line=>line.trim()!=='');
  if(lines.length!==count || lines.some(line=>!/^\d{1,10}$/.test(line)||!validAttribute(Number(line))))throw new Error('云盘文件状态返回无效');
  return lines.map(Number);
}

function isOnlineOnly(attributes) {
  return validAttribute(attributes) && attributes > 0 && (attributes & RECALL_FLAGS) !== 0;
}

// macOS File Provider places on-demand folders below this fixed per-user
// system path. No discovery of provider accounts, filesystem or credentials.
function macSystemCloudRoots(platform=process.platform,home=null){
 if(platform!=='darwin')return [];home??=os.homedir();
 return typeof home==='string'&&path.isAbsolute(home)&&path.resolve(home)!==path.parse(home).root?[path.join(path.resolve(home),'Library','CloudStorage')]:[];
}
function macCloudProtected(file,roots){
 if(roots===undefined){if(process.platform!=='darwin')return false;roots=macSystemCloudRoots();}
 return !!file&&roots.some(root=>protectionContains(root,file)||protectionContains(file,root));
}
function assertMacCloudOutside(...files){if(files.some(f=>macCloudProtected(f)))throw Error('macOS系统CloudStorage路径暂禁止自动读取或修改');}
function syncRoots(env = process.env,platform=process.platform,home=null) {
  const roots = new Map();
  for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const value = env[name];
    if (value) roots.set(pathKey(value), path.resolve(value));
  }
  for(const root of macSystemCloudRoots(platform,home))roots.set(pathKey(root),root);
  return [...roots.values()];
}

function isUnderRoot(file, roots) {
  const key = pathKey(file);
  return roots.some(root => {
    const base = pathKey(root);
    return key === base || key.startsWith(base + path.sep);
  });
}

// Reads Windows file attributes in one PowerShell call. For directories under a sync root,
// enumerates descendant metadata without opening streams and stops at the first placeholder.
// Paths travel as base64 UTF-8 JSON so non-ASCII names are not mangled by the console code page.
function readAttributes(files, { timeoutMs = 20000, recursiveDirectories = true } = {}) {
  if(typeof recursiveDirectories!=='boolean')return Promise.reject(new Error('云盘目录枚举参数无效'));
  if (!Array.isArray(files) || files.length>PATH_LIMIT || files.some(file=>typeof file!=='string'||!path.isAbsolute(file)||file.length>32767||/[\x00-\x1f]/.test(file)))return Promise.reject(new Error('云盘状态查询路径无效或超过限制'));
  if(!files.length)return Promise.resolve([]);
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>60000)return Promise.reject(new Error('云盘状态查询超时配置无效'));
  const input=Buffer.from(JSON.stringify(files),'utf8').toString('base64');
  if(input.length>16*1024*1024)return Promise.reject(new Error('云盘状态查询输入超过限制'));
  if(!recursiveDirectories)return require('./windows-direct-attributes').readDirectAttributes(files,{timeoutMs});
  const binary=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$raw = [Console]::In.ReadToEnd().Trim()',
    '$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($raw))',
    '$paths = ConvertFrom-Json $json',
    `$remaining = ${ENUMERATION_LIMIT}`,
    `$flags = ${RECALL_FLAGS}`,
    'foreach ($p in $paths) {',
    '  try {',
    '    $a = [int][System.IO.File]::GetAttributes($p)',
    '    if ('+(recursiveDirectories?'$true':'$false')+' -and ($a -band $flags) -eq 0 -and ($a -band 16) -ne 0 -and ($a -band 1024) -eq 0) {',
    '      $stack = New-Object System.Collections.ArrayList',
    '      [void]$stack.Add($p)',
    '      $found = $false',
    '      while ($stack.Count -gt 0 -and -not $found) {',
    '        $last = $stack.Count - 1',
    '        $dir = $stack[$last]',
    '        $stack.RemoveAt($last)',
    '        try {',
    '          foreach ($f in [System.IO.Directory]::EnumerateFiles($dir)) {',
    '            if ($remaining -le 0) { $found = $true; break }; $remaining--',
    '            if ([IO.Path]::GetFileName($f) -ieq ".SynologyWorkingDirectory") { $found = $true; break }',
    '            try { if (([int][System.IO.File]::GetAttributes($f) -band ($flags -bor 1024)) -ne 0) { $found = $true; break } } catch { $found = $true; break }',
    '          }',
    '          if (-not $found) {',
    '            foreach ($sub in [System.IO.Directory]::EnumerateDirectories($dir)) {',
    '              if ($remaining -le 0) { $found = $true; break }; $remaining--',
    '              if ([IO.Path]::GetFileName($sub) -ieq ".SynologyWorkingDirectory") { $found = $true; break }',
    '              try { $sa = [int][System.IO.File]::GetAttributes($sub); if (($sa -band ($flags -bor 1024)) -ne 0) { $found = $true; break } else { [void]$stack.Add($sub) } } catch { $found = $true; break }',
    '            }',
    '          }',
    '        } catch { $found = $true }',
    '      }',
    '      if ($found) { $a = $a -bor 0x400000 }',
    '    }',
    '    [Console]::WriteLine($a)',
    '  } catch { [Console]::WriteLine(0) }',
    '}',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-NoProfile', '-NonInteractive', '-InputFormat', 'Text', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '', settled=false;
    const finish=(error,values)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(values);};
    const timer = setTimeout(() => { child.kill(); finish(new Error('读取云盘文件状态超时')); }, timeoutMs);
    child.stdout.on('data', chunk => {
      if(settled)return;
      if(output.length+chunk.length>files.length*14+32){child.kill();finish(new Error('云盘状态查询输出超过限制'));return;}
      output += chunk.toString('utf8');
    });
    child.on('error', () => finish(new Error('无法启动本机云盘状态检查')));
    child.on('close', code => {
      if(settled)return;
      if(code!==0){finish(new Error('云盘文件状态查询未成功'));return;}
      try{finish(null,parseAttributes(output,files.length));}catch(error){finish(error);}
    });
    child.stdin.on('error', () => {child.kill();finish(new Error('云盘状态查询输入失败'));});
    child.stdin.end(input);
  });
}

// Returns the subset of `files` that are cloud placeholders whose content is not on disk.
// Probe only known or expressly protected sync roots; ordinary folders never spawn a process.
// Preserve legacy auto-detection on failure; every explicitly protected path fails closed.
async function findOnlineOnly(files, {
  platform = process.platform,
  roots = syncRoots(),
  read = readAttributes,
  strictRoots = [],
  macRoots = macSystemCloudRoots(platform),
} = {}) {
  const flagged = new Set();
  // Explicitly marked sync paths must fail closed when residency cannot be
  // established. Legacy OneDrive auto-detection retains its prior behavior.
  const strict = file => Boolean(protectedRoot(file,strictRoots));
  if (platform !== 'win32') return new Set(files.filter(file=>strict(file)||platform==='darwin'&&macCloudProtected(file,macRoots)));
  const candidates = files.filter(file => strict(file)||isUnderRoot(file, roots));
  if (!candidates.length) return flagged;
  let attributes;
  try {
    attributes = await read(candidates);
  } catch {
    return new Set(candidates.filter(strict));
  }
  candidates.forEach((file, index) => { if (isOnlineOnly(attributes?.[index]) || (strict(file)&&isStrictUnknown(attributes?.[index]))) flagged.add(file); });
  return flagged;
}

module.exports = { findOnlineOnly, isOnlineOnly, syncRoots, isUnderRoot, readAttributes, parseAttributes, isStrictUnknown, macSystemCloudRoots, macCloudProtected, assertMacCloudOutside };
