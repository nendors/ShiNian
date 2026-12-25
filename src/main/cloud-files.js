const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathKey } = require('../shared/path-key');
const {protectedRoot}=require('./sync-protection');

// FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_OFFLINE
const RECALL_FLAGS = 0x400000 | 0x40000 | 0x1000;

function isOnlineOnly(attributes) {
  return Number.isInteger(attributes) && attributes > 0 && (attributes & RECALL_FLAGS) !== 0;
}

function syncRoots(env = process.env) {
  const roots = new Map();
  for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const value = env[name];
    if (value) roots.set(pathKey(value), path.resolve(value));
  }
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
function readAttributes(files, { timeoutMs = 20000 } = {}) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$raw = [Console]::In.ReadToEnd().Trim()',
    '$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($raw))',
    '$paths = ConvertFrom-Json $json',
    `$flags = ${RECALL_FLAGS}`,
    'foreach ($p in $paths) {',
    '  try {',
    '    $a = [int][System.IO.File]::GetAttributes($p)',
    '    if (($a -band $flags) -eq 0 -and ($a -band 16) -ne 0 -and ($a -band 1024) -eq 0) {',
    '      $stack = New-Object System.Collections.ArrayList',
    '      [void]$stack.Add($p)',
    '      $found = $false',
    '      while ($stack.Count -gt 0 -and -not $found) {',
    '        $last = $stack.Count - 1',
    '        $dir = $stack[$last]',
    '        $stack.RemoveAt($last)',
    '        try {',
    '          foreach ($f in [System.IO.Directory]::EnumerateFiles($dir)) {',
    '            try { if (([int][System.IO.File]::GetAttributes($f) -band $flags) -ne 0) { $found = $true; break } } catch { $found = $true; break }',
    '          }',
    '          if (-not $found) {',
    '            foreach ($sub in [System.IO.Directory]::EnumerateDirectories($dir)) {',
    '              try { $sa = [int][System.IO.File]::GetAttributes($sub); if (($sa -band $flags) -ne 0) { $found = $true; break } elseif (($sa -band 1024) -eq 0) { [void]$stack.Add($sub) } } catch { $found = $true; break }',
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
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-InputFormat', 'Text', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('读取云盘文件状态超时')); }, timeoutMs);
    child.stdout.on('data', chunk => { output += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', () => {
      clearTimeout(timer);
      const values = output.split(/\r?\n/).filter(line => line.trim() !== '').map(Number);
      if (values.length !== files.length) reject(new Error('云盘文件状态返回数量不一致'));
      else resolve(values);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(Buffer.from(JSON.stringify(files), 'utf8').toString('base64'));
  });
}

// Returns the subset of `files` that are cloud placeholders whose content is not on disk.
// Only paths inside a known OneDrive root are probed, so ordinary folders never spawn a process.
// If the probe fails the files are processed as before (fail open), never silently skipped.
async function findOnlineOnly(files, {
  platform = process.platform,
  roots = syncRoots(),
  read = readAttributes,
  strictRoots = [],
} = {}) {
  const flagged = new Set();
  // Explicitly marked sync paths must fail closed when residency cannot be
  // established. Legacy OneDrive auto-detection retains its prior behavior.
  const strict = file => Boolean(protectedRoot(file,strictRoots));
  if (platform !== 'win32') return new Set(files.filter(strict));
  const candidates = files.filter(file => strict(file)||isUnderRoot(file, roots));
  if (!candidates.length) return flagged;
  let attributes;
  try {
    attributes = await read(candidates);
  } catch {
    return new Set(candidates.filter(strict));
  }
  candidates.forEach((file, index) => { if (isOnlineOnly(attributes[index]) || (strict(file)&&(!Number.isInteger(attributes[index])||attributes[index]<=0))) flagged.add(file); });
  return flagged;
}

module.exports = { findOnlineOnly, isOnlineOnly, syncRoots, isUnderRoot, readAttributes };
