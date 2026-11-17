// server/content/text.js — 内容管理的展示文本层（docs/identity-registry-plan.md §6）。只读 data/content/text/：一个身份
// 一个文本文件，文本按 canonicalId 存而不是按上游的展示名存，所以上游改名只影响索引指向的那条记录，主轴的文本不动。
// 这就是「补全展示文本」放在内容管理而不是留在上游 i18n 管道里的原因 —— tools/build-i18n.mjs 与 data/i18n/en.json 是
// 上游文件，改动它们会在同步新版本时冲突；这里只作为消费方读取它们。生成器是 tools/content/build-text.mjs。

import { contentTextIndex } from './load.js';

export function textIndex(log = console) { return contentTextIndex(); }

/** 文本行。`key` 是人工层的稳定身份键（type:key）。 */
export function textFor(type, key, doc = textIndex()) {
  if (!doc) return null;
  return doc.text[type]?.[key] ?? null;
}

/** 按 canonicalId 取文本：面板与检索按 canonicalId 寻址。pending（还没有 canonicalId）只能按 key 取。 */
export function textByCanonicalId(canonicalId, type, doc = textIndex()) {
  if (!doc) return null;
  for (const row of Object.values(doc.text[type] ?? {})) if (row.canonicalId === canonicalId) return row;
  return null;
}

/** 还没有英文名的身份（§8.1：当前是 33 个 tokens）。补名写进 data/content/names.json，重跑生成器。 */
export function pendingNames(doc = textIndex()) {
  if (!doc) return [];
  const out = [];
  for (const type of doc.meta.types) {
    for (const row of Object.values(doc.text[type] ?? {})) if (row.pendingName) out.push(row);
  }
  return out;
}

/** 上游当前展示名与锚定名不一致的身份（§3.4）：只报告，不重算、不移动 canonicalId。 */
export function driftReport(doc = textIndex()) {
  if (!doc) return [];
  const out = [];
  for (const type of doc.meta.types) {
    for (const row of Object.values(doc.text[type] ?? {})) if (row.drift) out.push(row);
  }
  return out;
}
