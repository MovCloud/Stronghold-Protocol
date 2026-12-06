#!/usr/bin/env node
// Builds the wild content set's i18n packs (data/versions/wild/i18n/<lang>.json).
//
// Wild is a fork-side synthetic version (shared/versions.js): the union of every official version. The upstream pack
// builder (tools/build-version-i18n.mjs) only walks officialVersions(), so wild never gets a pack — and a content set
// with a config.version reads only its own i18n (docs/I18N.md), which left non-Chinese clients of a wild room seeing
// Chinese. This tool assembles wild's pack from the committed packs, upstream priority:
//   - names: the base pack (data/i18n/<lang>.json, the official walk) plus every official version pack; an official
//     pack wins over the base on a conflict (上游优先), and duplicates collapse (去重).
//   - files: for each record in the wild data, the overlay of the official version that owns it — the one whose Chinese
//     record matches the wild record (the merge's pick); if none matches, the newest official version that has the id;
//     otherwise the base pack's overlay for that id.
//
// Run: node tools/build-wild-i18n.mjs            (writes the packs)
//      node tools/build-wild-i18n.mjs --check    (compares with the committed packs)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { VERSION_DATA_FILES } from '../server/data.js';
import { PERIOD_ORDER, officialVersions } from '../shared/versions.js';
import { textHash2, walkOverlay } from '../shared/i18nData.js';

/** The `_h` a record's Chinese produces (the same walk buildRecordOverlay hashes). */
const zhHash = (rec) => {
  let h = '';
  walkOverlay(rec, (path, s) => { h += textHash2(s); });
  return h;
};

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const LANGS = ['en', 'ja', 'ko', 'zh-TW'];
const WILD_DIR = join(ROOT, 'data/versions/wild');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const officialDir = (id) => join(ROOT, 'data/versions', officialVersions().find((v) => v.id === id)?.dir || '');

/** The official versions that have a pack for `lang`, newest first (PERIOD_ORDER口径). */
function packsFor(lang) {
  const out = [];
  for (const id of [...PERIOD_ORDER].reverse()) {
    const p = join(officialDir(id), 'i18n', `${lang}.json`);
    if (existsSync(p)) out.push({ id, pack: readJson(p) });
  }
  return out;
}

/**
 * The pack for one language: base + official packs merged with upstream priority.
 * @param {string} lang
 */
export function buildWildPack(lang) {
  const base = readJson(join(ROOT, 'data/i18n', `${lang}.json`));
  const packs = packsFor(lang);

  const names = { ...base.names || {} };
  for (const { pack } of packs) for (const [zh, en] of Object.entries(pack.names || {})) names[zh] = en; // upstream wins

  const files = {};
  for (const file of VERSION_DATA_FILES) {
    const wild = readJson(join(WILD_DIR, `${file}.json`));
    if (!wild || typeof wild !== 'object') continue;
    const out = {};
    for (const [id, rec] of Object.entries(wild)) {
      if (rec == null || typeof rec !== 'object') continue;
      const h = zhHash(rec);
      let ov = null;
      for (const { pack } of packs) {
        const cand = pack.files?.[file]?.[id];
        if (!cand) continue;
        if (cand._h === h) { ov = cand; break; } // the owning source: its Chinese matches the wild record
        if (!ov) ov = cand; // newest fallback, used only when no pack's hash matches
      }
      if (!ov) ov = base.files?.[file]?.[id] || null;
      if (ov) out[id] = ov;
    }
    if (Object.keys(out).length) files[file] = out;
  }

  return {
    version: base.version ?? 1,
    lang,
    meta: {
      generator: 'tools/build-wild-i18n.mjs',
      synthetic: true,
      sources: officialVersions().map((v) => v.id),
      priority: 'upstream',
      base: `data/i18n/${lang}.json`,
      packs: packs.map((p) => p.id),
      note: 'wild 是 fork 的合成版本：语言包由官方各期语言包与基础包合并，上游优先、去重。',
    },
    names,
    files,
  };
}

function parseArgs(argv) {
  const check = argv.includes('--check');
  const langs = argv.filter((a) => LANGS.includes(a));
  return { check, langs: langs.length ? langs : LANGS };
}

if (process.argv[1] && process.argv[1].endsWith('build-wild-i18n.mjs')) {
  const { check, langs } = parseArgs(process.argv.slice(2));
  let failed = 0;
  for (const lang of langs) {
    const built = buildWildPack(lang);
    const out = join(WILD_DIR, 'i18n', `${lang}.json`);
    if (check) {
      if (!existsSync(out)) { console.log(`wild/${lang}: MISSING`); failed++; continue; }
      const committed = readJson(out);
      const same = JSON.stringify(built.names) === JSON.stringify(committed.names)
        && JSON.stringify(built.files) === JSON.stringify(committed.files);
      console.log(`wild/${lang}: ${same ? 'ok' : 'DRIFT'} (${Object.keys(built.names).length} names)`);
      if (!same) failed++;
      continue;
    }
    mkdirSync(join(WILD_DIR, 'i18n'), { recursive: true });
    writeFileSync(out, JSON.stringify(built));
    console.log(`wild/${lang}: wrote ${Object.keys(built.names).length} names, ${Object.keys(built.files).length} files`);
  }
  process.exit(failed ? 1 : 0);
}