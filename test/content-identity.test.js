// test/content-identity.test.js — 内容管理主轴（docs/identity-registry-plan.md §8）。两件事必须成立：data/content/ 下的
// 生成物（index.json 与 identities/<type>/<canonicalId>.json）逐字节等于 tools/content/build-identity.mjs 从同一批来源
// 加人工层（anchors.json / overrides.json）跑出来的结果 —— 面板永远不写它；以及内容管理用的只读视图（P1）能把官方
// 记录 id 解析到拥有它的身份。P1 没有搬走 catalog 的行键（那是 P2），所以行保留记录 id，只多一个只读 identity。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANCHOR, CONTENT_DIR, TYPES, buildRegistry, mechanismHash, readJson as readVersionJson, readLayer, renderFiles } from '../tools/content/build-identity.mjs';
import { buildText, renderTextFiles } from '../tools/content/build-text.mjs';
import { DEFAULT_VERSION, versionById } from '../shared/versions.js';
import { IDENTITY_ROW_LIMIT, identityByCanonicalId, identityForRecord, identitySummary, identityView, registry, versionIdOf, versionSlugOf } from '../server/content/identity.js';
import { pendingNames, driftReport, textFor } from '../server/content/text.js';
import { buildCatalog, contentFilter, filterRows } from '../server/content/catalog.js';
import { officialIds, registryIds } from '../server/content/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = { info() {}, warn() {}, error() {} };

const readJson = (version, name) => readVersionJson(version, name);
const names = JSON.parse(readFileSync(path.join(ROOT, 'data', 'i18n', 'en.json'), 'utf8')).names ?? {};
const operators = JSON.parse(readFileSync(path.join(ROOT, 'data', 'content', 'operators.json'), 'utf8')).operators ?? {};
const anchors = readLayer('anchors.json');
const overrides = readLayer('overrides.json');
const reg = buildRegistry({ names, operators, readJson, anchors, overrides });
const text = buildText({ reg, names, dictionary: readLayer('names.json'), operators, overrides, readJson });

test('data/content/ 的生成物逐字节等于生成器的输出（面板不写它）', () => {
  for (const [rel, body] of renderFiles(reg)) {
    assert.equal(body, readFileSync(path.join(CONTENT_DIR, rel), 'utf8'), rel);
  }
  for (const [rel, body] of renderTextFiles(text)) {
    assert.equal(body, readFileSync(path.join(CONTENT_DIR, rel), 'utf8'), rel);
  }
});

test('人工层是 append-only：anchors 已经冻结的 canonicalId 不会被重算（§3.4）', () => {
  const anchorEntries = TYPES.flatMap((type) => Object.keys(anchors[type] ?? {}));
  assert.equal(anchorEntries.length, reg.meta.count);
  for (const type of TYPES) {
    for (const [key, entry] of Object.entries(anchors[type] ?? {})) {
      const row = reg.byKey[`${type}:${key}`];
      assert.ok(row, `${type}:${key}`);
      assert.equal(row.canonicalId, entry.canonicalId, `${type}:${key}`);
      assert.equal(row.displayName, entry.displayName, `${type}:${key}`);
      // anchors 记录当初赢得这个 id 的实现：没有它，重跑会把已冻结的 id 挂到另一个实现上。
      assert.equal(row.implementations[0].mechanismHash, entry.hash, `${type}:${key}`);
      assert.equal(row.implementations[0].canonicalId, entry.canonicalId, `${type}:${key}`);
    }
  }
});

test('锚定覆盖面板能选的每一个来源，包括记录在 data/ 根而不是 data/versions/ 的默认版本', () => {
  assert.deepEqual(ANCHOR, ['act1autochess-v1_1', 'act1autochess', 'act2autochess-v2_1', 'act2autochess', 'act3autochess-v3_1']);
  assert.deepEqual(reg.meta.anchor, ANCHOR);
  assert.deepEqual(reg.meta.types, TYPES);
  assert.ok(ANCHOR.includes(DEFAULT_VERSION), 'the default version has no data/versions/ directory');
});

test('§8 acceptance counts over the whole registry', () => {
  assert.equal(reg.meta.count, 863);
  assert.deepEqual(reg.meta.byType, { bands: 71, bonds: 27, chess: 219, effects: 393, items: 94, tokens: 59 });
  assert.deepEqual(reg.meta.multiImplementation, { bands: 18, bonds: 9, chess: 0, effects: 63, items: 19, tokens: 0 });
  assert.deepEqual(reg.meta.slugCollisions, { bands: 0, bonds: 0, chess: 0, effects: 10, items: 1, tokens: 0 });
  assert.deepEqual(reg.meta.sharedImplementation, { bands: 5, bonds: 0, chess: 0, effects: 25, items: 5, tokens: 0 });
  assert.deepEqual(reg.meta.homeConflicts, { bands: 0, bonds: 0, chess: 0, effects: 0, items: 0, tokens: 23 });
  assert.deepEqual(reg.meta.variantKinds, ['tier', 'golden', 'bounty', 'fusion']);
});

test('chess identities are keyed by charId, not by the per-season record id (§2.4)', () => {
  const chess = Object.values(reg.byKey).filter((row) => row.type === 'chess');
  assert.ok(chess.every((row) => row.key.startsWith('char_')));
  assert.equal(reg.byKey['chess:char_017_huang'].canonicalId, 'blaze');
  // 6★ 自选（甄选干员）records have no charId, so they have no fixed operator identity and are skipped (§3.6).
  const noCharId = ANCHOR.reduce((n, v) => n + Object.values(readJson(v, 'chess') ?? {}).filter((r) => !r.charId).length, 0);
  assert.ok(noCharId > 0);
});

test('§8.1: only a different implementation sharing an English name is a collision', () => {
  // Same implementation, two display names → the second inherits the first canonical id, no _vN.
  const a = reg.byKey['items:坚固维式重锤'];
  const b = reg.byKey['items:坚定维式重锤'];
  assert.equal(a.canonicalId, 'durable_victorian_hammer');
  assert.equal(b.canonicalId, a.canonicalId);
  assert.equal(a.implementations[0].suffix, '');
  assert.equal(b.implementations[0].suffix, '');
  // Different implementations with the same name → the earliest keeps the bare slug, the later gets _v2.
  assert.equal(reg.byKey['items:博士投影'].canonicalId, 'doctor_hologram_v2');
  assert.equal(reg.byKey['effects:博士投影'].canonicalId, 'doctor_hologram_v2');
  assert.equal(reg.byKey['effects:“神秘顾客”'].canonicalId, 'mystery_customer_v2');
  const suffixed = Object.values(reg.byKey).filter((row) => row.canonicalId && /_v\d+$/.test(row.canonicalId));
  assert.equal(suffixed.length, reg.meta.slugCollisions.items + reg.meta.slugCollisions.effects);
  // 人工层冻结的、与 slug 不同的 canonicalId 不算冲突（升华 sublimation、补给 resupply、命结之秘 knot_s_secret）：
  // 它不是被别的身份挤下去的，所以也没有后缀可言。
  for (const addr of ['effects:升华', 'effects:补给', 'effects:命结之秘']) {
    assert.equal(reg.byKey[addr].implementations[0].suffix, '', addr);
  }
});

test('a revision inside a version family changes text only, so it stays one implementation (§3.6, §4.5)', () => {
  let textOnly = 0;
  for (const type of ['bonds', 'items', 'bands', 'tokens', 'effects']) {
    const upper = readJson('act1autochess-v1_1', type) ?? {};
    const lower = readJson('act1autochess', type) ?? {};
    for (const [key, rec] of Object.entries(upper)) {
      const other = lower[key];
      if (other && mechanismHash(rec) === mechanismHash(other) && rec.desc !== other.desc) textOnly += 1;
    }
  }
  assert.equal(textOnly, 19);
});

test('golden variants always point back to the base record of the same identity (§4.4)', () => {
  const variants = Object.values(reg.byKey).flatMap((row) => row.implementations.flatMap((impl) => impl.variants));
  assert.equal(variants.length, 3994);
  assert.equal(variants.filter((v) => v.kind === 'golden').length, 829);
  // 自引用：baseId 指向记录自身的 golden 变体不是一条边（规程·序列Ⅰ 的 5 条 items 就是这样，数据原样保留）。
  assert.equal(variants.filter((v) => v.kind === 'golden' && v.base).length, 824);
  assert.equal(variants.filter((v) => v.kind === 'golden' && !v.base).length, reg.relationStats.selfBase);
});

test('§7 P5（关系显化）：合成关系是边，不是变体字段，当前全部落在同一个身份内', () => {
  // variants[] 是同一身份下的记录，每条只有一个 base，装不下跨身份的合成关系，所以边单独成表（data/content/relations.json）。
  const golden = Object.values(reg.byKey).flatMap((row) => row.implementations.flatMap((impl) => impl.variants))
    .filter((v) => v.kind === 'golden');
  assert.equal(reg.relations.length, golden.length - reg.relationStats.selfBase,
    '每一条 golden 变体都有一条边，自引用（baseId 指向自身）除外');
  assert.equal(reg.relationStats.selfBase, 5, '5 条 golden 变体的 baseId 指向自身，只计数不生成边');
  assert.ok(reg.relations.every((e) => reg.byRecord[e.from] && reg.byRecord[e.to]), '每条边都解析到身份');
  assert.ok(reg.relations.every((e) => reg.byRecord[e.from] === reg.byRecord[e.to]),
    '§4.4：精锐与基础记录同名，所以边在同一个身份内 —— 还没有跨身份的合成关系');
  assert.equal(reg.relationStats.crossIdentity, 0, 'crossIdentity 就是「还没有跨身份的合成关系」的度量');
  assert.equal(reg.relationStats.byKind.fusion, 0, 'fusion 的边形状相同，但目前没有可判定的记录（§4.4）');
  assert.deepEqual(reg.relationStats.unresolved, [], '没有指向读取集之外的 baseId');
  assert.ok(reg.relations.every((e) => Number.isInteger(e.copies) && e.copies > 0), 'upgradeNum 显化成份数后仍可统计');
});

test('tokens have two sources, and a name that appears in both is a home conflict (§4.3)', () => {
  const home = Object.values(reg.byKey).filter((row) => row.type === 'tokens')
    .filter((row) => new Set(row.implementations.flatMap((impl) => impl.variants.map((v) => v.home))).size > 1)
    .map((row) => row.key).sort();
  assert.equal(home.length, 23);
  assert.ok(home.includes('狼群') && home.includes('夜灯'));
  for (const type of TYPES) {
    if (type === 'tokens') continue;
    for (const row of Object.values(reg.byKey).filter((r) => r.type === type)) {
      assert.ok(row.implementations.every((impl) => impl.variants.every((v) => v.home === type)));
    }
  }
});

test('the text layer is separate from the identity layer: names come from the dictionary, not from the row (§6)', () => {
  assert.equal(text.meta.count, reg.meta.count);
  const sum = (counts) => Object.values(counts ?? {}).reduce((n, x) => n + x, 0);
  assert.equal(sum(text.meta.pendingName), 23);
  assert.equal(sum(text.meta.nameDrift), 0);
  assert.equal(pendingNames().length, 23);
  assert.ok(pendingNames().every((row) => row.type === 'tokens'));
  assert.equal(driftReport().length, 0);
  // 上游改名只影响索引指向的那条记录：文本按 canonicalId 存，锚定名不动。
  const row = textFor('chess', 'char_017_huang');
  assert.equal(row.enName, 'Blaze');
  assert.equal(row.nameSource, 'operators');
  // 同一版本里这个身份有 tier 与 golden 两条记录，文本层取基础（tier）那条（§4.1 口径）。PRTS 清查后两条记录都叫「煌」，
  // 锚定名仍是 Blaze。
  assert.deepEqual(row.versions['act1autochess'], { officialId: 'chess_char_4_17_a', home: 'chess', name: '煌' });
});

test('record id → identity: exact with a version, null when the id belongs to two identities', () => {
  const view = registry(quiet);
  // chess record ids are re-ranked per season, so this one names two different 干员.
  assert.equal(identityForRecord('chess', 'chess_char_4_17_a', null, view), null);
  assert.equal(identityForRecord('chess', 'chess_char_4_17_a', 'act2autochess@V2_1', view)?.canonicalId, 'hoshiguma');
  assert.equal(identityForRecord('chess', 'chess_char_4_17_a', 'act1autochess@V1_1', view)?.canonicalId, 'blaze');
  // The same for an item: act1 族 is 博士投影, act2 is 谢拉格不融冰.
  assert.equal(identityForRecord('items', 'chess_item_5_02_e_a', null, view), null);
  assert.equal(identityForRecord('items', 'chess_item_5_02_e_a', 'act1autochess@V1_1', view)?.canonicalId, 'doctor_hologram_v2');
  // The operator matrix row is keyed by charId, so the same call resolves through the key lookup.
  assert.equal(identityForRecord('chess', 'char_136_hsguma', null, view)?.canonicalId, 'hoshiguma');
  assert.equal(identityByCanonicalId('doctor_hologram_v2', 'items', view)?.key, '博士投影');
  assert.equal(versionIdOf('act1autochess-v1_1'), 'act1autochess@V1_1');
  assert.equal(versionSlugOf('act2autochess@V2_1'), 'act2autochess-v2_1');
});

test('a catalog row is one identity: keyed by the canonicalId, and still maps back to the official record id of each version (§7 P2)', () => {
  // §8.7: wild is the merge's product, never one of its sources, so the catalog is built over the official versions.
  const catalog = buildCatalog(officialIds(), { log: quiet });
  const items = catalog.tables.items;
  assert.ok(items.every((row) => row.identity && row.canonicalId === row.id),
    'the row key is the 主轴 canonicalId, not the record id of one version');
  assert.equal(items.length, reg.meta.byType.items - 1,
    'two display names that share one implementation are one row (坚固维式重锤 / 坚定维式重锤)');
  // The official ids are not lost: they are what a new version has to add to the index, and what a pick has to
  // apply to the version that actually provides them.
  const row = items.find((r) => r.id === 'doctor_hologram_v2');
  assert.equal(row.key, '博士投影');
  assert.ok(row.records['act1autochess@V1_1'].includes('chess_item_5_02_e_a'));
  assert.ok(catalog.membership.get('items:doctor_hologram_v2').has('act1autochess@V1_1'));
  assert.equal(catalog.tables.operators.find((r) => r.id === 'hoshiguma').key, 'char_136_hsguma');
  // P4 (§7): effects is no longer a pick table — it is read through the row that references it, so it shows as a
  // sub-record of that row instead of as a row of its own.
  assert.deepEqual(Object.keys(catalog.tables).sort(), ['bands', 'bonds', 'items', 'operators', 'tokens']);
  for (const type of ['bands', 'bonds', 'items', 'tokens']) {
    assert.ok(catalog.tables[type].every((r) => r.identity), `every ${type} row resolves to an identity`);
    assert.ok(catalog.tables[type].every((r) => Array.isArray(r.subs)), `every ${type} row carries its subs`);
  }
  const sub = catalog.tables.bands.find((r) => r.id === 'amiya').subs[0];
  assert.ok(sub, 'the row carries the effect it references');
  assert.equal(sub.name, '众志合一');
  assert.ok(sub.versions.length && sub.officialIds.length);
  // Searching an effect name has to find the row that references it, since the effect has no row of its own.
  assert.ok(filterRows(catalog.tables.bands, { search: '众志合一', conflictOnly: '0' }).some((r) => r.id === 'amiya'));
  assert.ok(filterRows(catalog.tables.bands, { search: 'wills_as_one', conflictOnly: '0' }).some((r) => r.id === 'amiya'));
});

test('P4: an effect is read through the row that references it, so it carries a parent (§4.3)', () => {
  const reg = registry();
  const byKey = reg.byKey;
  assert.equal(identitySummary(identityByCanonicalId('resilient', 'bonds', reg)).parent, null, 'only an effect row carries a parent');
  const effect = identityByCanonicalId('resilient', 'effects', reg);
  assert.deepEqual(effect.parent, { type: 'bonds', key: '不屈', canonicalId: 'resilient' });
  assert.equal(effect.parents, undefined, 'a single parent is not recorded as a list');
  assert.deepEqual(identitySummary(effect).parent, effect.parent, 'identitySummary carries the parent');
  // The parent is the earliest version that references it, the same rule that anchored the canonicalId.
  const multi = identityByCanonicalId('mystery_customer_v2', 'effects', reg);
  assert.equal(multi.parent.type, 'items');
  assert.deepEqual(multi.parents, ['duck_lord', 'mystery_customer']);
  assert.equal(identityByCanonicalId('w_bounty', 'effects', reg).parent, null, 'an effect nothing references has no parent');
  const rows = Object.values(byKey).filter((r) => r.type === 'effects');
  assert.equal(rows.filter((r) => r.parent).length, 198);
  assert.equal(rows.filter((r) => r.parents?.length > 1).length, 2);
  assert.equal(rows.filter((r) => !r.parent).length, 195);
});

test('the panel view filters by type and pages with a limit', () => {
  // conflictOnly is the panel's 仅显示多实现: the rows the mapping table has to decide about (§4.1).
  assert.equal(identityView(contentFilter({ type: 'items' }), { log: quiet }).total, 19);
  const all = identityView(contentFilter({ conflictOnly: '0' }), { log: quiet });
  assert.equal(all.total, 863);
  assert.equal(all.shown, IDENTITY_ROW_LIMIT);
  const items = identityView(contentFilter({ type: 'items', conflictOnly: '0' }), { log: quiet });
  assert.equal(items.total, 94);
  assert.ok(items.rows.every((row) => row.type === 'items'));
  // The view speaks the registry id, not the directory slug the artifact stores.
  assert.ok(items.rows.every((row) => row.versions.every((v) => versionById(v)?.id === v)));
  assert.equal(identityView(contentFilter({ search: '博士投影' }), { log: quiet }).total, 2);
});
