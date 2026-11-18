#!/usr/bin/env node
// tools/prts-audit.mjs — 干员英文名清查：把 data/i18n/en.json 的 names 字典与 PRTS 的「干员外文名」逐条核对，
// 生成 tools/i18n/prts-operators.json 快照（build-operators.mjs 的输入）。
//
// 限速：每个请求间隔 DELAY（默认 1200ms），失败退避 3000*(attempt+1)，最多 3 次重试；每 20 条落盘一次，
// 中断后可续跑（已有 prtsEn 的记录不再重新抓取）。
// Usage: node tools/prts-audit.mjs [--out <file>] [--delay <ms>]

import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tools/i18n/prts-operators.json');
const DELAY = 1200;
const UA = 'Stronghold-Protocol-i18n-audit/1.0 (read-only name check)';

const argv = process.argv.slice(2);
const arg = (name, d) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : d; };
const outPath = arg('--out', OUT);
const delay = Number(arg('--delay', DELAY));

const i18n = JSON.parse(await readFile(join(ROOT, 'data/i18n/en.json'), 'utf8'));
const dict = i18n.names ?? {};

// charId -> 中文名：chess 记录（按版本）+ backups.units（补位/Diy 干员）
const rows = new Map();
for (const v of ['act1autochess', 'act1autochess-v1_1', 'act2autochess-v2_1']) {
  const p = join(ROOT, 'data/versions', v, 'chess.json');
  if (!existsSync(p)) continue;
  const d = JSON.parse(await readFile(p, 'utf8'));
  for (const r of (Array.isArray(d) ? d : Object.values(d))) {
    if (!r?.charId || !r.name) continue;
    if (!rows.has(r.charId)) rows.set(r.charId, new Set());
    rows.get(r.charId).add(r.name);
  }
}
const bk = JSON.parse(await readFile(join(ROOT, 'data/backups.json'), 'utf8'));
for (const [id, u] of Object.entries(bk.units ?? {})) {
  if (!u?.name) continue;
  if (!rows.has(id)) rows.set(id, new Set());
  rows.get(id).add(u.name);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (w) => (w.match(/\|干员外文名=([^\n]*)/)?.[1] ?? '').trim()
  || (w.match(/\{\{干员页面名\|([^|]*)\|([^|]*)\|/)?.[2] ?? '').trim();

const out = [];
if (existsSync(outPath)) {
  try { for (const x of JSON.parse(await readFile(outPath, 'utf8'))) out.push(x); } catch { /* fresh */ }
}
const have = new Map(out.map((x) => [x.charId, x]));

await mkdir(dirname(outPath), { recursive: true });
const flush = () => writeFile(outPath, JSON.stringify(out, null, 2));

let n = 0;
for (const [charId, names] of [...rows].sort()) {
  const zh = [...names].sort()[0];
  let rec = have.get(charId);
  if (!rec) { rec = { charId, zh, names: [...names].sort() }; out.push(rec); have.set(charId, rec); }
  if (rec.prtsEn) { rec.status = dict[rec.zh] ? (dict[rec.zh] === rec.prtsEn ? 'match' : 'differs') : 'missing_in_dict'; continue; }
  if (n > 0) await sleep(delay);
  n++;
  let wikitext = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`https://prts.wiki/api.php?action=parse&format=json&formatversion=2&prop=wikitext&redirects=1&page=${encodeURIComponent(zh)}`, { headers: { 'user-agent': UA } });
      const j = await res.json();
      wikitext = j?.parse?.wikitext ?? '';
      if (wikitext) break;
    } catch { /* retry */ }
    await sleep(3000 * (attempt + 1));
  }
  rec.prtsEn = pick(wikitext);
  rec.prtsId = (wikitext.match(/\|干员id=([^\n]*)/)?.[1] ?? '').trim();
  rec.status = !rec.prtsEn ? 'fetch_failed' : dict[rec.zh] ? (dict[rec.zh] === rec.prtsEn ? 'match' : 'differs') : 'missing_in_dict';
  if (n % 20 === 0) await flush();
}
await flush();
const tally = {};
for (const x of out) tally[x.status] = (tally[x.status] ?? 0) + 1;
console.log(`rows=${out.length}`, tally);
