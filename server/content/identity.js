// server/content/identity.js — 内容管理主轴的只读视图（docs/identity-registry-plan.md §5–§7 P1）。读的是生成物
// data/content/index.json（tools/content/build-identity.mjs 写出）：这里永远不写，也不解析 pick。它回答内容管理的两个
// 问题——一个上游官方记录 id 属于哪个身份，以及映射表在面板上长什么样。
//
// 展示文本不在这一层：文本在 server/content/text.js（data/content/text/），改名不会动身份。这里只通过 textFor 取英文名
// 给面板显示。
//
// 行键已经搬到身份上（§7 P2）：catalog.js 的行按 canonicalId 建立，这里不 import catalog.js，所以 catalog.js 可以
// import 这个模块而不形成环。

import { contentIndex, contentLayer } from './load.js';
import { textFor, textIndex } from './text.js';
import { VERSIONS, officialVersions, versionById, versionSlug } from '../../shared/versions.js';

/** 整表 605 个身份，面板永远要一个过滤后的分页。 */
export const IDENTITY_ROW_LIMIT = 200;

/** 主轴的读取模型；null 表示 data/content/index.json 缺失（面板显示 未加载）。 */
export function registry(log = console) { return contentIndex(); }

/**
 * 锚定顺序（最早 → 最新）：从 shared/versions.js 的注册表反推，不自己列版本。上游新增版本后重跑
 * tools/content/build-identity.mjs 就能引用它 —— 已锚定的 canonicalId 不会移动（anchors 是 append-only），只有
 * 新身份按这个顺序依次顺延（§3.4）。生成器用同一个顺序，两边不会各发明一套版本命名。合成版本（wild）不在其中：它是
 * 这些版本的并集产物，不是索引的来源（§8.7）。
 */
export const ANCHOR_ORDER = officialVersions(VERSIONS).map((v) => versionSlug(v)).reverse();
export function orderIndex(slug) { const i = ANCHOR_ORDER.indexOf(slug); return i < 0 ? ANCHOR_ORDER.length : i; }

/** token 的归属（§4.3）：人工层 overrides.home 优先，未记录的按 recency 猜。按身份记录，不按官方 id 猜。 */
export function identityHome(type, key, overrides = contentLayer('overrides.json')) {
  if (type !== 'tokens') return null;
  return overrides?.home?.[`${type}:${key}`] ?? null;
}

/** index.json 记的是版本*目录*（`act1autochess-v1_1`），面板和其余内容管理说的是 registry id（`act1autochess@V1_1`）。
 * 两个方向都走 shared/versions.js，所以这个视图不会自己发明版本命名。 */
export function versionIdOf(slug) { return VERSIONS.find((v) => versionSlug(v) === slug)?.id ?? String(slug); }
export function versionSlugOf(id) { const entry = versionById(id); return entry ? versionSlug(entry) : String(id); }

/**
 * 生成物里的正向索引 `type:version:officialId` 是精确的，也是 catalog 行应该用的（行知道自己的来源）。
 * `type:officialId` 是便捷形式，只有这个 id 只属于一个身份时才安全：chess 的记录 id 按赛季排位编号（§2.4），同一个 id
 * 在另一个版本可能是别的干员，所以歧义时解析成 null 而不是猜 —— 这正是映射表要解决的问题。歧义集在读取时算出来：
 * 生成物的一个键只能指向一个身份，写不出「两个身份」。缓存按 registry 对象（它是 deep-frozen 的，只在数据重载时变化）。
 */
const INDEXES = new WeakMap();

function recordIndex(reg) {
  if (INDEXES.has(reg)) return INDEXES.get(reg);
  const loose = new Map();
  const ambiguous = new Set();
  for (const row of Object.values(reg.byKey)) {
    for (const impl of row.implementations) {
      for (const v of impl.variants) {
        const key = `${row.type}:${v.officialId}`;
        if (!loose.has(key)) loose.set(key, row);
        else if (loose.get(key) !== row) ambiguous.add(key);
      }
    }
  }
  const index = { loose, ambiguous };
  INDEXES.set(reg, index);
  return index;
}

/** 身份键本身（干员 charId，或锚定的中文显示名）。 */
export function identityOf(type, key, reg = registry()) {
  if (!reg) return null;
  return reg.byKey[`${type}:${key}`] ?? null;
}

/** 按 canonicalId 取身份（面板与检索按 canonicalId 寻址）。pending 身份没有 canonicalId，只能走 identityOf。 */
export function identityByCanonicalId(canonicalId, type, reg = registry()) {
  if (!reg) return null;
  const addr = reg.byCanonicalId[`${type}:${canonicalId}`];
  return addr ? reg.byKey[addr] ?? null : null;
}

/**
 * 一个官方记录 id 属于哪个身份。`version` 让查找精确；不带 version 时，被别的身份也使用的 id 解析成 null。
 * 没命中就回退到身份键查找，所以行键本身就是 charId 的 catalog 行（干员矩阵）走同一个调用。
 */
export function identityForRecord(type, officialId, version = null, reg = registry()) {
  if (!reg) return null;
  const index = recordIndex(reg);
  if (version) {
    const addr = reg.byRecord[`${type}:${versionSlugOf(version)}:${officialId}`];
    if (addr) return reg.byKey[addr] ?? null;
  } else {
    const key = `${type}:${officialId}`;
    if (index.loose.has(key) && !index.ambiguous.has(key)) return index.loose.get(key);
  }
  return identityOf(type, officialId, reg);
}

/** catalog 行带的那个紧凑形式：够显示 canonicalId，不用拉整个身份。英文名来自文本层（§6）。 */
export function identitySummary(id, doc = textIndex()) {
  if (!id) return null;
  return { type: id.type, key: id.key, canonicalId: id.canonicalId, displayName: id.displayName,
    enName: textFor(id.type, id.key, doc)?.enName ?? null, parent: id.parent ?? null };
}

/** 面板的映射表行需要的东西：实现与变体，版本用 registry id。 */
function viewRow(id, doc) {
  const text = textFor(id.type, id.key, doc);
  return {
    type: id.type, key: id.key, canonicalId: id.canonicalId, displayName: id.displayName, enName: text?.enName ?? null,
    pendingName: id.pendingName,
    versions: Object.keys(id.versions).map(versionIdOf),
    implementations: id.implementations.map((impl) => ({
      suffix: impl.suffix, canonicalId: impl.canonicalId, mechanismHash: impl.mechanismHash,
      variants: impl.variants.map((v) => ({ kind: v.kind, officialId: v.officialId, version: versionIdOf(v.version),
        home: v.home, base: v.base })),
    })),
  };
}

function identityHit(id, q) {
  if (String(id.key).toLowerCase().includes(q) || String(id.displayName ?? '').toLowerCase().includes(q)) return true;
  if (String(id.canonicalId ?? '').toLowerCase().includes(q)) return true;
  for (const impl of id.implementations) {
    for (const v of impl.variants) if (String(v.officialId).toLowerCase().includes(q)) return true;
  }
  return false;
}

/**
 * 映射表面板渲染的过滤分页。`filter` 是面板的操作条（contentFilter）：检索、版本、类型、conflictOnly —— 在这个面板里
 * conflictOnly 意思是「仅显示多实现」，也就是映射表真正要决策的那些行（§4.1）。行按类型再按 canonicalId 排序；`total`
 * 统计所有匹配的，`rows` 是分页。
 */
export function identityView(filter = {}, { log = console } = {}) {
  const reg = registry(log);
  if (!reg) return null;
  const doc = textIndex(log);
  const q = String(filter.search ?? '').toLowerCase();
  const version = filter.version ? versionSlugOf(filter.version) : null;
  const type = filter.type || null;
  const multiOnly = filter.conflictOnly !== false;
  const rows = [];
  let total = 0;
  for (const t of reg.meta.types) {
    if (type && t !== type) continue;
    const ids = Object.values(reg.byKey).filter((row) => row.type === t)
      .sort((a, b) => (String(a.canonicalId) < String(b.canonicalId) ? -1 : String(a.canonicalId) > String(b.canonicalId) ? 1 : 0));
    for (const id of ids) {
      if (multiOnly && id.implementations.length < 2) continue;
      if (version && !Object.keys(id.versions).includes(version)) continue;
      if (q && !identityHit(id, q)) continue;
      total += 1;
      if (rows.length < IDENTITY_ROW_LIMIT) rows.push(viewRow(id, doc));
    }
  }
  return { meta: { ...reg.meta, anchor: reg.meta.anchor.map(versionIdOf) }, total, shown: rows.length,
    limit: IDENTITY_ROW_LIMIT, rows };
}
