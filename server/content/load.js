// server/content/load.js — 内容管理主轴的读取层。
//
// server/data.js 的 loadData 只读 data/*.json 的顶层文件（DATA_FILES），所以 data/content/ 这一层需要自己的 reader：
// 它读的是生成物（tools/content/* 写出），永远读不到主轴。这里只读、不写，缓存 + deepFreeze，与 data.js 的口径一致。
// 主轴不复制上游文本：运行时读 index.json / text/index.json，identities/ 与 text/ 下的单文件是同一份内容的评审单位。

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, deepFreeze } from '../data.js';

export const CONTENT_DIR = path.join(DATA_DIR, 'content');

const CACHE = new Map();

/** 读一个主轴文件；缺失时返回 null（面板显示 未加载），与 getData 的口径一致。 */
function readDoc(rel) {
  if (CACHE.has(rel)) return CACHE.get(rel);
  let doc = null;
  try {
    doc = deepFreeze(JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, rel), 'utf8')));
  } catch {
    doc = null;
  }
  CACHE.set(rel, doc);
  return doc;
}

/** 生成物：运行时读取模型。 */
export function contentIndex() { return readDoc('index.json'); }
export function contentTextIndex() { return readDoc('text/index.json'); }

/** 单个身份的生成文件（评审与回滚的单位）。pending 身份没有可寻址的文件名，汇总在 _pending.json。 */
export function contentIdentityFile(type, name) { return readDoc(`identities/${type}/${name}.json`); }
export function contentTextFile(type, name) { return readDoc(`text/${type}/${name}.json`); }

/** 人工层：anchors.json / overrides.json / names.json。生成器只读不覆盖，这里同样只读。 */
export function contentLayer(name) { return readDoc(name); }

/** 生成器重跑后由测试或运维调用：缓存是进程级的，重新生成后必须失效。 */
export function clearContentCache() { CACHE.clear(); }
