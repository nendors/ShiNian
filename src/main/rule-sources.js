const path = require('node:path');
const { pathKey, samePath } = require('../shared/path-key');

function inside(parent, child) {
  const r = path.relative(path.resolve(parent), path.resolve(child));
  return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
}

function matchesSource(rule, file) {
  if (!Array.isArray(rule.sources)) return true;
  const dir = path.dirname(file);
  return rule.sources.some(folder => {
    if (samePath(folder, dir)) return true;
    if (!rule.recursive || !inside(folder, dir)) return false;
    const rel = path.relative(path.resolve(folder), path.resolve(dir));
    const depth = rel ? rel.split(path.sep).length : 0;
    const maxDepth = Number(rule.maxDepth || 0);
    return maxDepth <= 0 || depth <= maxDepth;
  });
}

function findRuleSource(rules, folder) {
  for (const rule of rules) {
    if (!Array.isArray(rule.sources)) continue;
    const match = rule.sources.find(source => samePath(source, folder));
    if (match) return match;
  }
  return null;
}

function hasRuleSource(rules, folder) {
  return findRuleSource(rules, folder) !== null;
}

function splitTerms(value) {
  return String(value || '')
    .split(/[,，]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function collectMetadataChecks(rule, file, stat) {
  const checks = [];
  const baseName = path.basename(file);
  const lowerName = baseName.toLowerCase();
  const isDirectory = typeof stat.isDirectory === 'function' ? stat.isDirectory() : stat.type === 'directory';
  const isFile = typeof stat.isFile === 'function' ? stat.isFile() : stat.type === 'file';

  if (rule.kind && rule.kind !== 'any') {
    const passed = rule.kind === 'folder' ? isDirectory : isFile;
    checks.push({
      label: '项目类型',
      passed,
      detail: `要求 ${rule.kind === 'folder' ? '仅文件夹' : '仅文件'}，实际为${isDirectory ? '文件夹' : isFile ? '文件' : '其他'}`,
    });
  }

  if (rule.contains) {
    const passed = lowerName.includes(rule.contains.toLowerCase());
    checks.push({
      label: '文件名包含',
      passed,
      detail: `需包含「${rule.contains}」，实际名称「${baseName}」`,
    });
  }

  if (rule.notContains) {
    const terms = splitTerms(rule.notContains);
    const hit = terms.find(term => lowerName.includes(term.toLowerCase()));
    checks.push({
      label: '文件名不包含',
      passed: !hit,
      detail: hit ? `命中排除词「${hit}」` : `未包含排除词（${terms.join('、')}）`,
    });
  }

  if (rule.nameRegex) {
    let passed = false;
    let detail = '';
    try {
      const regex = new RegExp(rule.nameRegex, 'i');
      passed = regex.test(baseName);
      detail = `正则 /${rule.nameRegex}/i ${passed ? '匹配' : '不匹配'}「${baseName}」`;
    } catch (error) {
      passed = false;
      detail = `正则表达式无效：${error.message}`;
    }
    checks.push({ label: '文件名正则', passed, detail });
  }

  if (rule.extension) {
    const exts = splitTerms(rule.extension).map(x => '.' + x.replace(/^\./, '').toLowerCase());
    const actualExt = path.extname(file).toLowerCase();
    const passed = exts.includes(actualExt);
    checks.push({
      label: '扩展名',
      passed,
      detail: `要求 ${exts.join(' / ')}，实际为 ${actualExt || '无扩展名'}`,
    });
  }

  if (Number(rule.age) > 0) {
    const useCreated = rule.ageType === 'created' && Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0;
    const refMs = useCreated ? stat.birthtimeMs : stat.mtimeMs;
    const days = Number.isFinite(refMs) ? (Date.now() - refMs) / 86400000 : 0;
    const required = Number(rule.age);
    const passed = days >= required;
    checks.push({
      label: `距${useCreated ? '创建' : '修改'}时间`,
      passed,
      detail: `要求 ≥ ${required} 天，实际约 ${days.toFixed(1)} 天`,
    });
  }

  const minSizeMB = Number(rule.minSizeMB || 0);
  if (minSizeMB > 0) {
    const sizeMB = (stat.size || 0) / 1048576;
    const passed = isFile && sizeMB >= minSizeMB;
    checks.push({
      label: '文件大小下限',
      passed,
      detail: isFile ? `要求 ≥ ${minSizeMB} MB，实际 ${sizeMB.toFixed(2)} MB` : '仅适用于文件',
    });
  }

  const maxSizeMB = Number(rule.maxSizeMB || 0);
  if (maxSizeMB > 0) {
    const sizeMB = (stat.size || 0) / 1048576;
    const passed = isFile && sizeMB <= maxSizeMB;
    checks.push({
      label: '文件大小上限',
      passed,
      detail: isFile ? `要求 ≤ ${maxSizeMB} MB，实际 ${sizeMB.toFixed(2)} MB` : '仅适用于文件',
    });
  }

  return checks;
}

function matchesRuleMetadata(rule, file, stat) {
  if (!rule.enabled || !matchesSource(rule, file)) return false;
  const checks = collectMetadataChecks(rule, file, stat);
  if (rule.matchMode === 'any') {
    if (checks.some(c => c.passed)) return true;
    return Boolean(rule.contentContains) || checks.length === 0;
  }
  return checks.every(c => c.passed);
}

async function evaluateRuleConditions(rule, file, stat, { extractText } = {}) {
  const isFile = typeof stat.isFile === 'function' ? stat.isFile() : stat.type === 'file';
  const checks = collectMetadataChecks(rule, file, stat);
  const matchAny = rule.matchMode === 'any';

  if (!matchAny && checks.some(c => !c.passed)) {
    return { matched: false, checks };
  }
  if (matchAny && checks.some(c => c.passed)) {
    return { matched: true, checks };
  }

  if (rule.contentContains) {
    if (!isFile) {
      checks.push({ label: '文件内容包含', passed: false, detail: '仅适用于文件' });
    } else if (!extractText) {
      throw new Error('内容识别服务不可用');
    } else {
      const text = await extractText(file);
      const passed = text.toLowerCase().includes(rule.contentContains.toLowerCase());
      checks.push({
        label: '文件内容包含',
        passed,
        detail: `需包含「${rule.contentContains}」，${passed ? '已命中' : '未命中'}（已提取 ${text.length} 字）`,
      });
    }
  }

  if (!checks.length) return { matched: true, checks };
  const matched = matchAny ? checks.some(c => c.passed) : checks.every(c => c.passed);
  return { matched, checks };
}

function validateRuleRegex(rule) {
  if (rule.nameRegex) {
    if (String(rule.nameRegex).length > 256) {
      throw new Error(`规则「${rule.name || '未命名'}」的正则长度不能超过 256 个字符`);
    }
    if (/(\+|\*|\})\s*\)\s*(\+|\*|\{)/.test(rule.nameRegex)) {
      throw new Error(`规则「${rule.name || '未命名'}」的正则包含高风险嵌套量词，请简化表达式`);
    }
    try {
      new RegExp(rule.nameRegex, 'i');
    } catch (error) {
      throw new Error(`规则「${rule.name || '未命名'}」的正则无效：${error.message}`);
    }
  }
  return rule;
}

function migrateSources(rules, watches = []) {
  return rules.map(rule => {
    const raw = Array.isArray(rule.sources) ? rule.sources : watches;
    const deduped = [...new Map(raw.map(folder => [pathKey(folder), folder])).values()];
    return { ...rule, sources: deduped };
  });
}

function watchedFolders(rules) {
  const unique = new Map();
  for (const rule of rules) {
    if (!rule.enabled) continue;
    for (const folder of rule.sources || []) {
      const key = pathKey(folder);
      if (!unique.has(key)) unique.set(key, folder);
    }
  }
  return [...unique.values()];
}

module.exports = {
  matchesSource,
  findRuleSource,
  hasRuleSource,
  matchesRuleMetadata,
  evaluateRuleConditions,
  validateRuleRegex,
  migrateSources,
  watchedFolders,
};
