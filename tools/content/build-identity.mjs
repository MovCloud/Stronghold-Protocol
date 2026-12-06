#!/usr/bin/env node
// tools/content/build-identity.mjs — 内容管理主轴的生成器（docs/identity-registry-plan.md §5–§6）。
//
// 人工层与生成层分开，只有人工层由人维护：
//   data/content/anchors.json    append-only。canonicalId 与显示名一旦锚定就不再重算：上游改名不会移动面板或 runtime
//                                数据已经在用的 id，改名只作为 drift 记录（§7 P4）。anchors 必须记录当初赢得这个
//                                canonicalId 的实现（hash），否则重跑会把已冻结的 id 挂到另一个实现上。
//   data/content/overrides.json  人工决策：token 的 home 归属、pending 英文名、drift 确认。
//   data/content/names.json      内容管理自己的展示名字典（按 type:key）。
//   data/content/operators.json  统一干员数据库（tools/build-operators.mjs 生成）。放在 content 而不是 data 根：
//                                server/data.js 会按 data/*.json 计入 vanilla 内容哈希（gameplayDataFiles），而这个库
//                                只是索引层的参考来源，不是玩法数据。
//   data/content/index.json      生成物，运行时读取模型：byKey / byCanonicalId / byRecord。
//   data/content/relations.json  生成物，合成关系的边（§7 P5 的「关系显化」）：baseId / goldenId / upgradeNum。
//   data/content/identities/     生成物，一个身份一个文件 —— 评审与回滚的单位，上游变化只 diff 一个身份，不需要在
//                                一个大文件里 rebase。
// 展示文本层由 tools/content/build-text.mjs 生成（data/content/text/）。
// 主轴不复制上游文本：这里只存锚定名，其余通过索引解析到 data/versions/<slug>/。
//
// Usage: node tools/content/build-identity.mjs [--check]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../../shared/plugins/identity.js';
import { sha256Hex } from '../../shared/sha256.js';
import { DEFAULT_VERSION, PERIOD_ORDER, VERSIONS, officialVersions, versionById, versionSlug } from '../../shared/versions.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CONTENT_DIR = resolve(ROOT, 'data', 'content');
const USAGE = 'Usage: node tools/content/build-identity.mjs [--check]';

/** 按时间的锚定顺序：同一版本族内最早的子版本锚定显示名与实现后缀（§4.5）。`act2autochess` 是默认版本，它的记录在
 * `data/` 根而不是 `data/versions/`（shared/versions.js 的 dir 为空），所以 readJson 需要单独处理它。
 * 顺序取 shared/versions.js 的 PERIOD_ORDER（oldest-first），不从注册表反推：注册表把默认版本排在最前，反推出来的
 * 顺序不是时间序，会让最新一期抢先锚定显示名与实现后缀（与 §4.5 相悖）。注册表里不在 PERIOD_ORDER 的版本追加在末尾，
 * 上游新增一个版本后重跑生成器就会把它纳入索引，已锚定的 canonicalId 不会因此移动。合成版本（wild）不在这里：它是
 * 这些版本的并集产物，不是索引的来源（§8.7）。 */
export const ANCHOR = PERIOD_ORDER.map((id) => versionSlug(versionById(id)))
  .concat(officialVersions(VERSIONS).filter((v) => !PERIOD_ORDER.includes(v.id)).map((v) => versionSlug(v)));

/** 生成顺序（§5）。 */
export const TYPES = ['chess', 'bonds', 'items', 'bands', 'tokens', 'effects'];

/** 每个类型的身份键。记录 id 就是文件的键，所以 officialId 直接取文件键；golden 变体另记 base，回连同一身份的基础
 * 记录（§4.4）。tokens 有两个来源：tokens.json 与 backups.json 的 tokens（§5 的 home）。 */
const SPEC = {
  chess: { keyOf: (rec) => String(rec.charId ?? '') },
  bonds: { keyOf: (rec) => String(rec.name ?? '') },
  items: { keyOf: (rec) => String(rec.name ?? '') },
  bands: { keyOf: (rec) => String(rec.name ?? '') },
  tokens: { keyOf: (rec) => String(rec.name ?? '') },
  effects: { keyOf: (rec) => String(rec.name ?? '') },
};

/** 变体的 kind（§5）：tier 是记录本身，golden 是精锐（§4.4 全部经 baseId 回连同一 base）。bounty 与 fusion 是接口
 * 预留——合成是规程版本的新增、上游尚未稳定（§4.4），当前数据里没有可判定的记录。 */
export const VARIANT_KINDS = ['tier', 'golden', 'bounty', 'fusion'];
const kindOf = (rec) => (rec.isGolden ? 'golden' : 'tier');

/**
 * §3.110 的「实现」判定口径：buff 的 key + countType + bbStr.key + bbStr.type + params 的键集合。
 * 排除文本（desc/descRaw/flavor/note）、id、经济（tier/price/shopSortId）、槽位与外观
 * （iconId/identifier/baseId/goldenId/upgradeChessId）。数值（bb 的具体值）不算实现差异，但作为变体单独记录（§3.7）。
 * bands 的 buff 没有 countType；chess 没有 buffs/params 口径，mechanismHash 为 null。
 * @param {any} rec
 * @returns {string | null}
 */
export function mechanismHash(rec) {
  if (!rec.buffs && !rec.params) return null;
  const buffs = (rec.buffs ?? []).map((b) => [b.key ?? null, b.countType ?? null, b.bbStr?.key ?? null, b.bbStr?.type ?? null]);
  buffs.sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : canonicalJson(a) > canonicalJson(b) ? 1 : 0));
  return sha256Hex(canonicalJson({ buffs, params: Object.keys(rec.params ?? {}).sort() }));
}

/** canonical id 的英文 slug：小写、下划线分词（§3.2）。 */
export const slugOf = (en) => {
  const s = String(en ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return s || null;
};

export function readJson(version, name) {
  const rel = version === DEFAULT_VERSION ? `${name}.json` : `versions/${version}/${name}.json`;
  return JSON.parse(readFileSync(resolve(ROOT, 'data', rel), 'utf8'));
}

/** 人工层：anchors.json 与 overrides.json。缺失时按空层处理（第一次生成会写出 anchors.json）。 */
export function readLayer(name) {
  const file = resolve(CONTENT_DIR, name);
  if (!existsSync(file)) return {};
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  return doc.anchors ?? doc.overrides ?? doc.names ?? doc;
}

const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
const orderIndex = (v) => ANCHOR.indexOf(v);

/** 显示名本身已是英文（一个汉字都没有）的身份：它自己就是英文名，字典里不需要条目（test/i18n-data.test.js「a Latin name needs no entry」）。 */
export const isLatin = (s) => !/[\u4e00-\u9fff]/.test(String(s ?? ''));

/**
 * 身份表。readJson(version, name) 读一个版本的记录集。
 * @param {{ names: Record<string, string>, operators?: Record<string, any>, readJson: (version: string, name: string) => any,
 *          anchors?: Record<string, Record<string, { canonicalId: string, displayName: string }>>,
 *          overrides?: Record<string, any> }} o
 */
export function buildRegistry({ names, operators = {}, readJson, anchors = {}, overrides = {} }) {
  const rows = [];
  for (const type of TYPES) {
    for (const version of ANCHOR) {
      const push = (rec, home, key) => {
        const id = SPEC[type].keyOf(rec);
        if (!id) return;
        const base = String(rec.baseId ?? '');
        const copies = Number.isInteger(rec.upgradeNum) ? rec.upgradeNum : null;
        // 自引用：精锐记录的 baseId 指向它自己（规程·序列Ⅰ 的 5 条 items 就是这样，数据原样保留）。它不是一条边，
        // 所以 base 置空、另记 selfBase，§7 P5 的边数口径是「golden 变体数 − 自引用数」。
        rows.push({ type, version, home, key: id, name: String(rec.name ?? ''), officialId: key,
          base: base && base !== key ? base : null, selfBase: !!base && base === key, copies, kind: kindOf(rec), hash: mechanismHash(rec) });
      };
      for (const [key, rec] of Object.entries(readJson(version, type) ?? {})) push(rec, type, key);
      if (type === 'tokens') for (const [key, rec] of Object.entries(readJson(version, 'backups')?.tokens ?? {})) push(rec, 'backups.tokens', key);
    }
  }

  // rows 按 ANCHOR 顺序压入，所以每个 key 的第一条就是最早版本的记录：显示名与实现后缀都锚定在这里（§3.4、§3.5）。
  const byType = new Map(TYPES.map((t) => [t, new Map()]));
  for (const row of rows) {
    const t = byType.get(row.type);
    let id = t.get(row.key);
    if (!id) {
      id = { type: row.type, key: row.key, displayName: row.name, versions: [], implementations: new Map() };
      t.set(row.key, id);
    }
    if (!id.versions.includes(row.version)) id.versions.push(row.version);
    let impl = id.implementations.get(row.hash);
    if (!impl) {
      impl = { hash: row.hash, first: row.version, canonicalId: null, suffix: '', variants: [] };
      id.implementations.set(row.hash, impl);
    }
    impl.variants.push({ kind: row.kind, officialId: row.officialId, version: row.version, home: row.home, base: row.base });
  }

  // 英文译名（§3.3）：人工层优先（overrides.pendingName 按 type:key，键是稳定的身份键），然后 chess 取统一干员数据库
  // （§2.4），其余取 names 字典。缺失的记入 meta.missingNames（§8.1）。
  for (const type of TYPES) {
    for (const id of byType.get(type).values()) {
      const anchor = anchors[type]?.[id.key];
      // 显示名一旦锚定就不再重算（§3.4）：上游改名只作为 drift 记录，不移动 canonicalId。
      if (anchor?.displayName) id.displayName = anchor.displayName;
      id.enName = overrides.pendingName?.[`${type}:${id.key}`]
        ?? (type === 'chess' ? (operators[id.key]?.en ?? names[id.displayName] ?? null) : (names[id.displayName] ?? null))
        ?? (isLatin(id.displayName) ? id.displayName : null);
      id.slug = slugOf(id.enName);
    }
  }

  // canonicalId（§3.3、§5）：英文译名改造为小写下划线 slug。同一个 slug 被多个身份占用时，只有「不同实现」才算冲突
  // （§8.1）：按最早版本锚定，最早的实现保留无后缀，后续每个不同实现依次 _v2、_v3；共享同一个实现的展示名继承该实现
  // 的 canonicalId，不再顺延。冲突只在同一类型内判定——跨类型同名是 §4.2 的「一个实现多个展示名」或 §5 的「effect 从
  // 父身份继承 canonicalId」，不是冲突。
  // anchors 里已经冻结的 canonicalId 优先：它不会被重算，上游改名只产生 drift。anchors 还记录当初赢得这个 id 的实现
  // （hash），所以重跑不会把已冻结的 id 挂到另一个实现上 —— 身份的 canonicalId 始终等于排在第一位的那个实现的
  // canonicalId，读表的人不会看到两个不同的 id。
  const collisions = {};
  for (const type of TYPES) {
    const ids = [...byType.get(type).values()].sort(byKey);
    collisions[type] = 0;
    for (const id of ids) {
      const anchorHash = anchors[type]?.[id.key]?.hash ?? null;
      const rank = (impl) => (anchorHash && impl.hash === anchorHash ? -1 : 0);
      id.ordered = [...id.implementations.values()].sort((a, b) => (rank(a) - rank(b))
        || (orderIndex(a.first) - orderIndex(b.first)) || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
    }
    const groups = new Map();
    for (const id of ids) {
      if (!id.slug) { id.baseSlug = null; continue; }
      if (!groups.has(id.slug)) groups.set(id.slug, []);
      groups.get(id.slug).push(id);
    }
    for (const [slug, group] of groups) {
      const taken = new Set();
      const alloc = () => {
        let n = 1;
        let cand = slug;
        while (taken.has(cand)) { n += 1; cand = `${slug}_v${n}`; }
        taken.add(cand);
        return cand;
      };
      // 先冻结已锚定的身份，剩下的按 byKey 顺序依次顺延（§3.4）。
      for (const id of group) {
        const frozen = anchors[type]?.[id.key]?.canonicalId;
        if (frozen) { id.baseSlug = frozen; taken.add(frozen); }
      }
      for (const id of group) {
        if (!id.baseSlug) id.baseSlug = alloc();
        for (const impl of id.ordered) {
          // 排在第一位的就是赢得这个 canonicalId 的实现（chess 没有 mechanismHash，§3.110，每个身份只有一个实现）；
          // 其余实现拿剩下的后缀。
          impl.canonicalId = impl === id.ordered[0] ? id.baseSlug : alloc();
          // 后缀只在「这个 id 是从 slug 顺延来的」时存在；人工层冻结的 canonicalId 不是 slug 的变体，没有后缀可言。
          impl.suffix = impl.canonicalId && impl.canonicalId.startsWith(slug) ? impl.canonicalId.slice(slug.length) : '';
        }
        // §8.1：只有「不同实现共享同一个英文名」才算冲突——继承同一实现的展示名不算，人工层冻结的、与 slug 不同的
        // canonicalId（升华 sublimation、补给 resupply、命结之秘 knot_s_secret）也不算：它不是被别的身份挤下去的，
        // 而是人工层当初就锚定了一个非 slug 派生的 id。冲突的判据是「这个 id 是它自己 slug 的 _vN 变体」。
        if (id.baseSlug !== slug && id.baseSlug.startsWith(`${slug}_v`)) collisions[type] += 1;
      }
    }
  }

  const out = {};
  const stats = { count: 0, byType: {}, implementations: {}, suffixes: {}, sharedImplementation: {}, missingNames: {}, homeConflicts: {} };
  for (const type of TYPES) {
    const ids = [...byType.get(type).values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    stats.byType[type] = ids.length;
    stats.implementations[type] = 0;
    stats.suffixes[type] = 0;
    stats.sharedImplementation[type] = 0;
    stats.missingNames[type] = 0;
    stats.homeConflicts[type] = 0;
    const hashToKeys = new Map();
    out[type] = {};
    for (const id of ids) {
      const impls = id.ordered;
      if (impls.length > 1) stats.implementations[type] += 1;
      const canonicalId = id.baseSlug ?? null;
      for (const impl of impls) {
        if (impl.suffix) stats.suffixes[type] += 1;
        impl.variants.sort((a, b) => (orderIndex(a.version) - orderIndex(b.version)) || (a.officialId < b.officialId ? -1 : a.officialId > b.officialId ? 1 : 0));
        // §4.2 的一个实现对应多个展示名：只统计有 mechanismHash 的实现（chess 没有该口径，null 不算共享）。
        if (impl.hash) {
          if (!hashToKeys.has(impl.hash)) hashToKeys.set(impl.hash, new Set());
          hashToKeys.get(impl.hash).add(id.key);
        }
        // token 的 home：人工决策（overrides.home）优先，否则按 recency 猜（§4.3）。
        for (const v of impl.variants) {
          const decided = overrides.home?.[`${type}:${id.key}`];
          if (decided) v.home = decided;
        }
      }
      if (!id.enName) stats.missingNames[type] += 1;
      // §4.3 的 token 归属：同一个名称在不同版本分属 tokens 与 backups.tokens，记为归属冲突（其他类型的 home 恒等于表名）。
      if (new Set(impls.flatMap((i) => i.variants.map((v) => v.home))).size > 1) stats.homeConflicts[type] += 1;
      stats.count += 1;
      out[type][id.key] = {
        type,
        key: id.key,
        canonicalId,
        displayName: id.displayName,
        enName: id.enName,
        pendingName: !id.enName,
        versions: [...id.versions].sort((a, b) => orderIndex(a) - orderIndex(b)),
        implementations: impls.map((i) => ({ suffix: i.suffix, canonicalId: i.canonicalId, mechanismHash: i.hash, variants: i.variants })),
      };
    }
    for (const keys of hashToKeys.values()) if (keys.size > 1) stats.sharedImplementation[type] += 1;
  }

  // 运行时读取模型。三个索引，都指向同一行：
  //   byKey        type:key（人工层的稳定身份键）→ 行
  //   byCanonicalId type:canonicalId → type:key（pending 没有 canonicalId，不进这个索引）
  //   byRecord     type:version:officialId → type:key，上游记录 id 反查身份（§6）
  const byKeyIndex = {};
  const byCanonicalId = {};
  const byRecord = {};
  for (const type of TYPES) {
    for (const [key, id] of Object.entries(out[type])) {
      const addr = `${type}:${key}`;
      const versions = {};
      for (const impl of id.implementations) {
        for (const v of impl.variants) {
          (versions[v.version] ??= []).push(v.officialId);
          byRecord[`${type}:${v.version}:${v.officialId}`] = addr;
        }
      }
      byKeyIndex[addr] = { type, key, canonicalId: id.canonicalId, displayName: id.displayName, pendingName: id.pendingName,
        versions: Object.fromEntries(Object.entries(versions).sort((a, b) => orderIndex(a[0]) - orderIndex(b[0]))),
        // 面板的映射表行需要实现与变体，所以读取模型把整行都带上；identities/ 下的单文件是同一份内容的评审单位。
        implementations: id.implementations.map((impl) => ({ suffix: impl.suffix, canonicalId: impl.canonicalId,
          mechanismHash: impl.mechanismHash, variants: impl.variants })) };
      if (id.canonicalId) byCanonicalId[`${type}:${id.canonicalId}`] = addr;
    }
  }

  // §7 P4：effect 不再是独立的可选身份，它通过引用它的那条记录被读取（§4.3）。只有 bonds/bands/items 会引用 effect，
  // 每个身份恰好引用一个，所以父身份就是那条引用记录所属的身份。按 ANCHOR 顺序（最早 → 最新）取第一个命中的，与
  // canonicalId 的锚定口径一致；多个父时把全部父身份按 canonicalId 排序记入 parents。无父的 effect 记 null：它们只被
  // choices 卡片引用（choices 不是 pick 表），或没有任何引用。
  const PARENT_TYPES = ['bonds', 'bands', 'items'];
  const parentHits = new Map();
  for (const version of ANCHOR) {
    for (const type of PARENT_TYPES) {
      for (const [key, rec] of Object.entries(readJson(version, type) ?? {})) {
        const effectId = rec?.effectId;
        if (!effectId) continue;
        const child = byRecord[`effects:${version}:${effectId}`];
        const parent = byRecord[`${type}:${version}:${key}`];
        if (!child || !parent) continue;
        let list = parentHits.get(child);
        if (!list) { list = []; parentHits.set(child, list); }
        if (!list.includes(parent)) list.push(parent);
      }
    }
  }
  const parentFields = (addr) => {
    const list = parentHits.get(addr) ?? [];
    const ref = (a) => ({ type: byKeyIndex[a].type, key: byKeyIndex[a].key, canonicalId: byKeyIndex[a].canonicalId });
    const parent = list.length ? ref(list[0]) : null;
    return list.length > 1 ? { parent, parents: list.map((a) => byKeyIndex[a].canonicalId).sort() } : { parent };
  };
  for (const [key, id] of Object.entries(out.effects)) {
    const fields = parentFields(`effects:${key}`);
    Object.assign(id, fields);
    Object.assign(byKeyIndex[`effects:${key}`], fields);
  }

  // §7 P5（「只做关系显化」口径）：合成关系是跨记录的边，不能塞进 variants[] —— variants 是同一身份下的记录，每条只有
  // 一个 base。数据里已有的 baseId / goldenId / upgradeNum 在这里落成边，用 byRecord 解析到身份。fusion 的边形状相同，
  // 将来由人工层提供（目前没有可判定的记录，§4.4）。当前每一条边都在同一个身份内（§4.4：精锐与基础记录同名），所以
  // crossIdentity 恒为 0 —— 这个数就是「还没有跨身份的合成关系」的度量。
  const edges = [];
  const unresolvedEdges = [];
  // 合成份数记在基础记录上（「2 份我合成出精锐」），精锐记录上的 upgradeNum 是 0，所以份数从边的 to 端取。
  const copiesByRecord = {};
  for (const row of rows) copiesByRecord[`${row.type}:${row.version}:${row.officialId}`] = row.copies;
  for (const row of rows) {
    if (!row.base) continue;
    const from = `${row.type}:${row.version}:${row.officialId}`;
    const to = `${row.type}:${row.version}:${row.base}`;
    if (!byRecord[from] || !byRecord[to]) { unresolvedEdges.push(from); continue; }
    edges.push({ kind: row.kind, type: row.type, from, to, fromIdentity: byRecord[from], toIdentity: byRecord[to],
      copies: copiesByRecord[to] });
  }
  edges.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)));
  // selfBase：baseId 指向记录自身的 golden 变体（数据原样保留，不生成边）。边数 = golden 变体数 − selfBase。
  const relationStats = { count: edges.length, byKind: {}, crossIdentity: 0, selfBase: 0, unresolved: unresolvedEdges.sort() };
  for (const kind of VARIANT_KINDS) relationStats.byKind[kind] = 0;
  for (const e of edges) {
    relationStats.byKind[e.kind] += 1;
    if (e.fromIdentity !== e.toIdentity) relationStats.crossIdentity += 1;
  }
  for (const row of rows) if (row.selfBase && row.kind === 'golden') relationStats.selfBase += 1;

  return {
    meta: {
      key: 'type + 中文显示名（chess 按 charId）',
      source: 'data/versions/* + data/i18n/en.json names + data/content/operators.json',
      anchor: ANCHOR,
      types: TYPES,
      count: stats.count,
      byType: sortKeys(stats.byType),
      multiImplementation: sortKeys(stats.implementations),
      implementationSuffixes: sortKeys(stats.suffixes),
      slugCollisions: sortKeys(collisions),
      sharedImplementation: sortKeys(stats.sharedImplementation),
      missingNames: sortKeys(stats.missingNames),
      homeConflicts: sortKeys(stats.homeConflicts),
      variantKinds: VARIANT_KINDS,
      policy: {
        mechanismHash: 'buff key + countType + bbStr.key + bbStr.type + params 键集合（§3.110）',
        excluded: ['文本 desc/descRaw/flavor/note', 'id', '经济 tier/price/shopSortId', '槽位与外观 iconId/identifier/baseId/goldenId/upgradeChessId'],
        numericValues: '数值（bb 的具体值）不算实现差异，但作为变体单独记录（§3.7）',
        chessMechanismHash: null,
        fusion: '接口预留：合成是规程版本的新增，上游尚未稳定（§4.4、§7 P5）',
        anchor: 'canonicalId 与显示名冻结在 data/content/anchors.json，append-only，不重算（§3.4）',
      },
    },
    identities: out,
    byKey: sortKeys(byKeyIndex),
    byCanonicalId: sortKeys(byCanonicalId),
    byRecord: sortKeys(byRecord),
    relations: edges,
    relationStats,
  };
}

/** 一个身份一个文件（§6）：评审与回滚的单位。pending（没有 canonicalId）的身份按类型汇总在 _pending.json，因为它们的
 * 文件名还不可寻址。 */
export function renderFiles(reg) {
  const files = new Map();
  const index = { meta: reg.meta, byKey: reg.byKey, byCanonicalId: reg.byCanonicalId, byRecord: reg.byRecord };
  files.set('index.json', `${JSON.stringify(index, null, 1)}\n`);
  files.set('relations.json', `${JSON.stringify({ meta: reg.relationStats, edges: reg.relations }, null, 1)}\n`);
  for (const type of TYPES) {
    const pending = [];
    for (const [key, id] of Object.entries(reg.identities[type])) {
      if (!id.canonicalId) { pending.push(id); continue; }
      files.set(`identities/${type}/${id.canonicalId}.json`, `${JSON.stringify(id, null, 1)}\n`);
    }
    if (pending.length) files.set(`identities/${type}/_pending.json`, `${JSON.stringify(pending.sort(byKey), null, 1)}\n`);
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

/** 旧的 anchors 条目没有 hash：从已经生成的身份文件里补出「当初是哪个实现赢得了这个 canonicalId」。补上之后重跑
 * 只会重排 implementations 的顺序（赢得 id 的那个排在第一位），不会把已冻结的 id 挂到另一个实现上。 */
function backfillHash(anchors) {
  for (const [type, map] of Object.entries(anchors)) {
    for (const [key, entry] of Object.entries(map)) {
      if (entry.hash || !entry.canonicalId) continue;
      const file = resolve(CONTENT_DIR, 'identities', type, `${entry.canonicalId}.json`);
      if (!existsSync(file)) continue;
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      const impl = (doc.implementations ?? []).find((i) => i.canonicalId === entry.canonicalId);
      if (impl) entry.hash = impl.mechanismHash ?? null;
    }
  }
  return anchors;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const names = JSON.parse(readFileSync(resolve(ROOT, 'data', 'i18n', 'en.json'), 'utf8')).names ?? {};
  const operators = existsSync(resolve(CONTENT_DIR, 'operators.json'))
    ? JSON.parse(readFileSync(resolve(CONTENT_DIR, 'operators.json'), 'utf8')).operators ?? {} : {};
  const anchors = backfillHash(readLayer('anchors.json'));
  const reg = buildRegistry({ names, operators, readJson, anchors, overrides: readLayer('overrides.json') });
  const files = renderFiles(reg);

  if (o.check) {
    for (const [rel, text] of files) {
      const file = resolve(CONTENT_DIR, rel);
      if (!existsSync(file)) { console.error(`漂移：缺少 data/content/${rel}`); process.exit(1); }
      if (readFileSync(file, 'utf8') !== text) { console.error(`漂移：data/content/${rel}`); process.exit(1); }
    }
    console.log(`无漂移：data/content/index.json（${reg.meta.count} 个身份）`);
    return;
  }

  // anchors.json：append-only。已有的条目原样保留（顺序按 type + key 重排），新身份追加。hash 记录当初赢得这个
  // canonicalId 的实现：没有它，重跑时同一个 slug 组里哪个实现拿这个 id 就不确定，冻结的 id 会挂到别的实现上。
  for (const type of TYPES) {
    for (const [key, id] of Object.entries(reg.identities[type])) {
      const entry = anchors[type]?.[key];
      if (!entry) { (anchors[type] ??= {})[key] = { canonicalId: id.canonicalId, displayName: id.displayName, hash: id.implementations[0]?.mechanismHash ?? null }; continue; }
      if (!entry.canonicalId && id.canonicalId) entry.canonicalId = id.canonicalId;
      if (!entry.hash) entry.hash = id.implementations.find((i) => i.canonicalId === entry.canonicalId)?.mechanismHash ?? null;
    }
  }
  const anchorCount = Object.values(anchors).reduce((n, m) => n + Object.keys(m).length, 0);

  for (const [rel, text] of files) {
    const file = resolve(CONTENT_DIR, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  writeFileSync(resolve(CONTENT_DIR, 'anchors.json'), `${JSON.stringify({
    meta: { version: 1, note: 'append-only：canonicalId 与显示名一旦锚定就不重算，上游改名只作为 drift 记录', count: anchorCount },
    anchors: sortKeys(anchors),
  }, null, 1)}\n`);

  console.log(`写入 data/content/：${reg.meta.count} 个身份（${TYPES.map((t) => `${t} ${reg.meta.byType[t]}`).join('，')}），anchors ${anchorCount} 条`);
}

if (IS_MAIN) main();
