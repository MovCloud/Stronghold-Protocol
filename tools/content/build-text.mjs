#!/usr/bin/env node
// tools/content/build-text.mjs — 内容管理的展示文本层（docs/identity-registry-plan.md §6）。
//
// 一个身份一个文本文件，文本按 canonicalId 存而不是按上游的展示名存：上游改名只影响索引指向的那条记录，主轴的文本
// 不动。这就是把「补全展示文本」放进内容管理而不是留在上游 i18n 管道里的原因 —— tools/build-i18n.mjs 与
// data/i18n/en.json 是上游文件，改动它们会在同步新版本时冲突；这里只作为消费方读取它们。
//
// 来源优先级（高 → 低）：
//   data/content/names.json     内容管理自己的字典，按 type:key（人工层，键是稳定的身份键）
//   data/content/operators.json 统一干员数据库（chess，PRTS 清查过，§2.4）
//   data/i18n/en.json names     上游 i18n 的 names 字典
//   data/versions/<slug>/       各版本记录里的当前展示名 —— 只作为 drift 报告，不覆盖锚定名（§3.4）
//
// Usage: node tools/content/build-text.mjs [--check]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANCHOR, CONTENT_DIR, TYPES, isLatin, readJson, readLayer } from './build-identity.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const USAGE = 'Usage: node tools/content/build-text.mjs [--check]';

const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
const orderIndex = (v) => ANCHOR.indexOf(v);

/**
 * 文本层。reg 是 data/content/index.json（身份 + 各版本官方记录 id）。
 * @param {{ reg: any, names: Record<string, string>, dictionary: Record<string, string>, operators: Record<string, any>,
 *          overrides: Record<string, any>, readJson: (version: string, name: string) => any }} o
 */
export function buildText({ reg, names, dictionary = {}, operators = {}, overrides = {}, readJson }) {
  const text = {};
  const stats = { count: 0, byType: {}, source: {}, pending: {}, drift: {} };
  for (const type of TYPES) {
    stats.byType[type] = 0;
    stats.source[type] = {};
    stats.pending[type] = 0;
    stats.drift[type] = 0;
    text[type] = {};
    for (const [addr, id] of Object.entries(reg.byKey)) {
      if (id.type !== type) continue;
      const key = id.key;
      // 各版本记录里的当前展示名：主轴不复制它，只记下它现在叫什么，用来报告 drift。
      // 一个版本里同一个身份可能有多个变体（tier + golden），取基础变体那条记录 —— 与 catalog 的口径一致（§4.1）。
      // 不这样定口径的话，生成物就取决于 implementations 的遍历顺序，同一个身份在同一版本会随机指向 golden。
      const picked = new Map();
      for (const impl of id.implementations) {
        for (const v of impl.variants) {
          const cur = picked.get(v.version);
          if (cur && (Number(cur.base != null) < Number(v.base != null) ||
            (cur.base == null && v.base == null && cur.officialId <= v.officialId))) continue;
          picked.set(v.version, v);
        }
      }
      const versions = {};
      for (const [version, v] of picked) {
        const rec = readJson(version, v.home === 'backups.tokens' ? 'backups' : type);
        const record = v.home === 'backups.tokens' ? rec?.tokens?.[v.officialId] : rec?.[v.officialId];
        versions[version] = { officialId: v.officialId, home: v.home, name: String(record?.name ?? '') };
      }
      const latest = Object.keys(versions).sort((a, b) => orderIndex(b) - orderIndex(a))[0];
      const current = versions[latest]?.name ?? '';
      const decided = dictionary[`${type}:${key}`] ?? overrides.pendingName?.[`${type}:${key}`] ?? null;
      // 拉丁显示名不需要字典条目（test/i18n-data.test.js「a Latin name needs no entry」）：显示名本身就是英文名。
      const latin = isLatin(id.displayName);
      const enName = decided ?? (type === 'chess' ? (operators[key]?.en ?? names[id.displayName] ?? null) : (names[id.displayName] ?? null)) ?? (latin ? id.displayName : null);
      const nameSource = decided ? 'dictionary' : (type === 'chess' && operators[key]?.en) ? 'operators'
        : (names[id.displayName] ? 'i18n' : latin ? 'display' : 'pending');
      if (!enName) stats.pending[type] += 1;
      // §3.4：锚定名不重算。上游改名只报告 drift，不移动 canonicalId，也不改文本层的 displayName。
      const drift = id.displayName !== current ? { anchored: id.displayName, current } : null;
      if (drift) stats.drift[type] += 1;
      stats.count += 1;
      stats.byType[type] += 1;
      stats.source[type][nameSource] = (stats.source[type][nameSource] ?? 0) + 1;
      text[type][key] = {
        type, key, canonicalId: id.canonicalId, displayName: id.displayName, enName, nameSource,
        pendingName: !enName, drift,
        versions: Object.fromEntries(Object.entries(versions).sort((a, b) => orderIndex(a[0]) - orderIndex(b[0]))),
      };
    }
  }
  return {
    meta: {
      key: 'canonicalId（pending 用 type + 中文显示名）',
      source: 'data/content/names.json > data/content/operators.json > data/i18n/en.json names > data/versions/*',
      anchor: ANCHOR,
      types: TYPES,
      count: stats.count,
      byType: sortKeys(stats.byType),
      nameSource: sortKeys(stats.source),
      pendingName: sortKeys(stats.pending),
      nameDrift: sortKeys(stats.drift),
      policy: {
        anchor: 'displayName 冻结在 data/content/anchors.json，上游改名只作为 drift 记录（§3.4）',
        copy: '文本层不复制上游文本：只存锚定名 + 各版本当前名的引用',
        name: '显示名本身已是英文（无汉字）的身份直接用它自己（source=display），字典里不需要条目',
      },
    },
    text,
  };
}

/** 一个身份一个文本文件；pending（还没有 canonicalId）的按类型汇总在 _pending.json，因为文件名还不可寻址。 */
export function renderTextFiles(doc) {
  const files = new Map();
  files.set('text/index.json', `${JSON.stringify(doc, null, 1)}\n`);
  for (const type of TYPES) {
    const pending = [];
    for (const [key, entry] of Object.entries(doc.text[type])) {
      if (!entry.canonicalId) { pending.push(entry); continue; }
      files.set(`text/${type}/${entry.canonicalId}.json`, `${JSON.stringify(entry, null, 1)}\n`);
    }
    if (pending.length) files.set(`text/${type}/_pending.json`, `${JSON.stringify(pending, null, 1)}\n`);
  }
  return files;
}

const IS_MAIN = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const o = { check: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') { console.log(USAGE); process.exit(0); }
    if (arg === '--check') o.check = true;
    else { console.error(`未知参数：${arg}\n${USAGE}`); process.exit(1); }
  }
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const indexFile = resolve(CONTENT_DIR, 'index.json');
  if (!existsSync(indexFile)) { console.error('缺少 data/content/index.json：先运行 node tools/content/build-identity.mjs'); process.exit(1); }
  const reg = JSON.parse(readFileSync(indexFile, 'utf8'));
  const names = JSON.parse(readFileSync(resolve(ROOT, 'data', 'i18n', 'en.json'), 'utf8')).names ?? {};
  const operators = existsSync(resolve(CONTENT_DIR, 'operators.json'))
    ? JSON.parse(readFileSync(resolve(CONTENT_DIR, 'operators.json'), 'utf8')).operators ?? {} : {};
  const doc = buildText({ reg, names, dictionary: readLayer('names.json'), operators, overrides: readLayer('overrides.json'), readJson });
  const files = renderTextFiles(doc);

  if (o.check) {
    for (const [rel, text] of files) {
      const file = resolve(CONTENT_DIR, rel);
      if (!existsSync(file)) { console.error(`漂移：缺少 data/content/${rel}`); process.exit(1); }
      if (readFileSync(file, 'utf8') !== text) { console.error(`漂移：data/content/${rel}`); process.exit(1); }
    }
    console.log(`无漂移：data/content/text/index.json（${doc.meta.count} 个身份）`);
    return;
  }
  for (const [rel, text] of files) {
    const file = resolve(CONTENT_DIR, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  console.log(`写入 data/content/text/：${doc.meta.count} 个身份（待补名 ${Object.values(doc.meta.pendingName).reduce((n, x) => n + x, 0)}，drift ${Object.values(doc.meta.nameDrift).reduce((n, x) => n + x, 0)}）`);
}

if (IS_MAIN) main();
