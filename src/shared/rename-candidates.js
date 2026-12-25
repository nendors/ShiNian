(function (root) {
  const GENERIC_NAME_RE = /^(?:img|dsc|pxl|vid|mov|mvimg|mmexport|wx_camera|screenshot|screen\s*shot|屏幕截图|截图|微信图片|新建.*|未命名|untitled|scan\d*|doc\d*|document\d*|file\d*|download\d*|\d{6,}|[0-9a-f]{8,})(?:[_\-\s].*)?$/i;
  const CONFLICT_SUFFIX_RE = /(?:\s*[（(][1-9]\d{0,2}[）)]|\s*-\s*副本|\s+copy(?:\s+\d+)?)$/i;

  function dirOf(filePath) {
    const normalized = String(filePath || '').replace(/[\\/]+$/, '');
    const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
    return idx >= 0 ? normalized.slice(0, idx) : '';
  }

  function baseOf(filePath) {
    const idx = Math.max(String(filePath).lastIndexOf('/'), String(filePath).lastIndexOf('\\'));
    return idx >= 0 ? filePath.slice(idx + 1) : filePath;
  }

  function stemOf(name, isDirectory) {
    if (isDirectory) return name;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  }

  function cleanNumberSuffix(name, directory = false) {
    const stem=stemOf(name,directory);
    const cleaned=stem.replace(/(?:[ \t]*(?:\([1-9]\d{0,2}\)|（[1-9]\d{0,2}）))+$/u,'').trimEnd();
    return cleaned && cleaned !== stem && !/^\.+$/.test(cleaned) ? cleaned+name.slice(stem.length) : name;
  }
  function similarityKey(stem) {
    return stem
      .replace(CONFLICT_SUFFIX_RE, '')
      .replace(/[_\-\s()（）]*\d+$/, '')
      .trim()
      .toLocaleLowerCase();
  }

  function analyzeRenameCandidates(items) {
    const byDir = new Map();
    const enriched = items.map(item => {
      const currentPath = item.replacement || item.target || '';
      const dir = dirOf(currentPath);
      const dirKey = dir.toLocaleLowerCase();
      const baseName = baseOf(currentPath);
      const stem = stemOf(baseName, Boolean(item.directory));
      const simKey = similarityKey(stem);
      if (!byDir.has(dirKey)) byDir.set(dirKey, []);
      const entry = { item, currentPath, dir, dirKey, baseName, stem, simKey };
      byDir.get(dirKey).push(entry);
      return entry;
    });

    const simCountsByDir = new Map();
    for (const entry of enriched) {
      if (!entry.simKey) continue;
      if (!simCountsByDir.has(entry.dirKey)) simCountsByDir.set(entry.dirKey, new Map());
      const counts = simCountsByDir.get(entry.dirKey);
      counts.set(entry.simKey, (counts.get(entry.simKey) || 0) + 1);
    }

    return enriched.map(entry => {
      const sameDirCount = (byDir.get(entry.dirKey) || []).length;
      const simCount = entry.simKey ? (simCountsByDir.get(entry.dirKey)?.get(entry.simKey) || 0) : 0;

      let reason = '';
      if (CONFLICT_SUFFIX_RE.test(entry.stem)) {
        reason = '存在重名编号后缀';
      } else if (!entry.item.directory && GENERIC_NAME_RE.test(entry.stem)) {
        reason = '默认或无意义命名';
      } else if (sameDirCount >= 2 && simCount >= 2) {
        reason = '同目录名称相近';
      }

      return {
        ...entry,
        sameDirCount,
        needsRename: Boolean(reason),
        reason,
      };
    });
  }

  const api = { analyzeRenameCandidates, cleanNumberSuffix };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RenameCandidates = api;
})(globalThis);
