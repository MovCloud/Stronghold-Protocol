#!/usr/bin/env node
// tools/build-operators.mjs — 统一干员数据库 data/content/operators.json
//
// charId 是跨版本唯一稳定的干员身份（148+ 个 charId，跨版本与中文名 1:1，0 冲突）；
// chess 记录 id 是按赛季排位编号，跨版本会复用给不同干员（232 个中 192 个复用），
// 所以干员身份必须按 charId 建立，各版本只记录"该干员在这个版本里用哪些记录 id"。
//
// 英文名来源：PRTS 快照 tools/i18n/prts-operators.json（tools/prts-audit.mjs 生成，限速 1.2s/请求）。
// 权威口径：官方英文客户端字典（data/i18n/en.json names）优先，PRTS 只补齐字典缺失的名字。
//   PRTS 是 wiki 约定，不是官方英文名：西里尔原文（Гум/Роса/Позёмка/Веточки/Вий）、简写
//   （Reserve (Defender)）、大小写与拼写差异（Reed The Flame Shadow、Opertator）都不覆盖客户端值；
//   只有非拉丁字母需要转写（Вий → Viy），其余不一致记入 _prts 供复核。
//
// nameSource / audit 按清查当时的状态判定（快照里的 dictEn、status），不受事后补入 names 字典的条目影响：
// 补入的名字来自 tools/i18n/names-en.json，属于 PRTS 兜底，不算客户端投票。
//
// Usage: node tools/build-operators.mjs [--snapshot <file>] [--out <file>] [--check]

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 ? resolve(argv[i + 1]) : dflt;
};
const SNAPSHOT = opt('--snapshot', join(ROOT, 'tools/i18n/prts-operators.json'));
const OUT = opt('--out', join(ROOT, 'data/content/operators.json'));
const CHECK = argv.includes('--check');

const VERSIONS = ['act1autochess', 'act1autochess-v1_1', 'act2autochess-v2_1'];
const read = async (p) => (existsSync(p) ? JSON.parse(await readFile(p, 'utf8')) : null);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Cyrillic → Latin (the official EN client romanizes; PRTS keeps the original spelling).
const CYRILLIC = { 'в':'v','б':'b','г':'g','д':'d','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','э':'e','ю':'yu','я':'ya','ё':'yo','ы':'y' };
const romanize = (s) => (/[а-яА-Я]/.test(s)
  ? [...s].map((ch) => { const r = CYRILLIC[ch.toLowerCase()] ?? ch; return /[А-Я]/.test(ch) ? r[0].toUpperCase() + r.slice(1) : r; }).join('')
  : s);

const i18n = await read(join(ROOT, 'data/i18n/en.json'));
const dict = i18n?.names ?? {};
const prts = await read(SNAPSHOT);
if (!prts) {
  console.error(`缺少 PRTS 快照：${SNAPSHOT}（先运行 tools/prts-audit.mjs）`);
  process.exit(1);
}
const byCharId = new Map(prts.map((x) => [x.charId, x]));

// charId -> { version -> [chess record id] }
const rows = new Map();
const ensure = (charId) => {
  if (!rows.has(charId)) rows.set(charId, { zh: null, versions: {} });
  return rows.get(charId);
};
for (const v of VERSIONS) {
  const d = await read(join(ROOT, 'data/versions', v, 'chess.json'));
  if (!d) continue;
  for (const r of (Array.isArray(d) ? d : Object.values(d))) {
    if (!r?.charId) continue;
    const row = ensure(r.charId);
    if (!row.zh && r.name) row.zh = r.name;
    (row.versions[v] ??= []).push(r.chessId);
  }
}
const bk = await read(join(ROOT, 'data/backups.json'));
for (const [id, u] of Object.entries(bk?.units ?? {})) {
  if (!u?.name) continue;
  const row = ensure(id);
  if (!row.zh) row.zh = u.name;
}

const recs = [];
const tally = {};
for (const [charId, row] of [...rows].sort()) {
  const p = byCharId.get(charId);
  const zh = p?.zh ?? row.zh;
  // p.dictEn = the name the official EN walk had at audit time (null when the walk produced nothing for this name);
  // only for identities outside the snapshot fall back to the current dictionary.
  const known = p ? p.dictEn : dict[zh];
  const prtsEn = p?.prtsEn ?? '';
  const en = known || romanize(prtsEn) || zh;
  const rec = {
    charId,
    zh,
    en,
    slug: slug(en),
    canonicalId: slug(en),
    nameSource: known ? 'client' : 'prts',
    versions: Object.fromEntries(Object.entries(row.versions).sort()),
  };
  if (p?.names?.length > 1) rec.names = p.names;
  if (prtsEn && prtsEn !== en) rec._prts = prtsEn;
  if (p?.prtsId && p.prtsId !== charId) rec._prtsPage = p.prtsId; // PRTS page = the main-game operator, not the 卫戍协议 record
  const st = !prtsEn ? 'no_page' : known ? (known === prtsEn ? 'match' : 'client_wins') : 'prts_only';
  tally[st] = (tally[st] ?? 0) + 1;
  recs.push(rec);
}

// canonicalId: the English name as a slug. When several identities share one name the earliest-appearing one keeps
// the plain slug and the rest get _v2/_v3 (identities with no chess record fall back to charId order).
const firstSeen = (rec) => VERSIONS.findIndex((v) => (rec.versions[v] ?? []).length);
const seen = new Map();
for (const rec of [...recs].sort((a, b) => firstSeen(a) - firstSeen(b) || a.charId.localeCompare(b.charId))) {
  const n = (seen.get(rec.slug) ?? 0) + 1;
  seen.set(rec.slug, n);
  if (n > 1) rec.canonicalId = `${rec.slug}_v${n}`;
}
const operators = Object.fromEntries(recs.map((r) => [r.charId, r]));

const out = JSON.stringify({
  meta: {
    key: 'charId',
    source: 'PRTS (prts.wiki) + data/i18n/en.json names',
    snapshot: relative(ROOT, SNAPSHOT).replace(/\\/g, '/'),
    count: recs.length,
    versions: VERSIONS,
    audit: tally,
    namePolicy: 'official EN client dictionary wins; PRTS fills the gaps (Cyrillic romanized)',
    slugCollisions: [...seen.values()].filter((n) => n > 1).length,
  },
  operators,
}, null, 1);

if (CHECK) {
  const cur = existsSync(OUT) ? await readFile(OUT, 'utf8') : '';
  if (cur !== out) { console.error('data/content/operators.json 与生成结果不一致'); process.exit(1); }
  process.exit(0);
}
await writeFile(OUT, out);
console.log(`写入 ${OUT}：${Object.keys(operators).length} 个干员`);
