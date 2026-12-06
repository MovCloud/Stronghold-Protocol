// server/content/catalog.js — the rows the 内容管理 panel shows (docs/CONTENT-ADMIN.md §4). A row is one content item
// keyed by its stable id across versions, so the same item in several sources is one row with one entry per source.
// Row identity is (type, id) only — never a content hash: a hash-merged row would let removing one version from the
// wild set drop content another version still provides. The hash stays where it belongs, in the /cs/<cs16>/ addressing.
//
// P2 (docs/identity-registry-plan.md §7): the row key is the 主轴 canonicalId, not the official record id. The panel
// selects an identity, so one row covers every official id that identity has in the sources; `records` keeps the
// mapping back to the upstream ids, which is what a new version has to add to the index. When the 主轴 is not loaded
// the row falls back to the official record id, so the panel still works without the generated index.

import { PICK_AUTO, PICK_OFF, PICK_TYPES, registryIds } from './config.js';
import { newestFirst } from '../../shared/versions.js';
import { getVersionData } from '../data.js';
import { identityForRecord, identitySummary, registry, versionSlugOf } from './identity.js';

/** What one version's record contributes to a row. `name`/`desc` is what the expanded row shows (§4.2).
 *  `sources` lists the tables a type can live in: a summon is in `tokens.json` or in `backups.json`'s tokens (§4.3). */
const TABLES = {
  bonds: { sources: ['bonds'], idOf: (rec, key) => rec.bondId ?? key, entry: (rec) => ({ name: rec.name, desc: rec.desc }) },
  bands: { sources: ['bands'], idOf: (rec, key) => rec.bandId ?? key, entry: (rec) => ({ name: rec.name, effectName: rec.effectName, desc: rec.desc }) },
  // base and golden are two states of one mapping (§4.1), so the row is keyed by the base item and the base record
  // is the entry; the golden variant is listed under it, not as its own row.
  items: { sources: ['items'], idOf: (rec, key) => rec.baseId ?? key, entry: (rec) => ({ name: rec.name, desc: rec.desc, price: rec.price }) },
  tokens: { sources: ['tokens', 'backups.tokens'], idOf: (rec, key) => rec.tokenId ?? key, entry: (rec) => ({ name: rec.name, desc: rec.desc }) },
};
/** P4 (docs/identity-registry-plan.md §7): effects is no longer a pick table of its own — an effect is read through the
 *  row that references it (§4.3), so it shows as a sub-record of that row. Only these three reference an effect, and
 *  each of them references exactly one. */
const SUB_PARENTS = new Set(['bonds', 'bands', 'items']);

/**
 * Newest first: the time order (shared/versions.js PERIOD_ORDER reversed), limited to the sources — the same 口径 as
 * the 名片 roster (CARD_PERIOD_ORDER). The registry is not newest-first (it lists the default first), so recency is no
 * longer read off it; sources outside the period order keep their registry order at the end. `auto` resolves against
 * this order.
 */
export function recencyOrder(sources, ids = registryIds()) { return newestFirst(ids.filter((id) => sources.includes(id))); }

/**
 * Does the row only look like a conflict? Two sources that carry the same content with the same effect are not a
 * decision the admin has to make, so 仅显示冲突 hides them (§4.2) and a batch preset has nothing to pick for them.
 * A pick row compares the entry the panel shows; an operator row compares the bonds each source carries.
 */
export function identicalRow(row) {
  if (row.versions.length < 2) return false;
  if (row.cells) {
    const keys = row.versions.map((v) => [...(row.cells[v] ?? [])].sort().join('|'));
    return keys.every((k) => k === keys[0]);
  }
  const keys = row.versions.map((v) => JSON.stringify(row.entries?.[v] ?? null));
  return keys.every((k) => k === keys[0]);
}

/** One row of a pick table, keyed by the identity's canonicalId (the key when the name is still pending). */
function newRow(type, id, ident, summary) {
  return {
    id, type,
    key: summary?.key ?? null,
    canonicalId: summary?.canonicalId ?? null,
    name: summary?.displayName ?? null,
    enName: summary?.enName ?? null,
    pendingName: summary?.pendingName ?? false,
    versions: [], entries: {}, records: {}, variants: [], subs: [],
    implementations: ident?.implementations ?? [],
    multiImplementation: (ident?.implementations ?? []).length > 1,
    identity: summary ?? null,
  };
}

/** One source's section, including a `file.section` home such as `backups.tokens`. */
function sectionOf(data, name) {
  if (!name.includes('.')) return data[name];
  const [file, key] = name.split('.');
  return data[file]?.[key];
}

/** The variant of an identity that a concrete official record id is (its kind and its home table). */
function variantOf(ident, slug, officialId) {
  for (const impl of ident?.implementations ?? []) {
    for (const v of impl.variants) if (v.officialId === officialId && v.version === slug) return v;
  }
  return null;
}

/**
 * Rows per type, from the sources' data. Cached per source set — the data behind a version is frozen, so the rows
 * only change when the sources do; the selection itself is applied by wildView() on top of them.
 * @param {string[]} sources
 * @param {{ ids?: readonly string[], log?: any }} o
 */
export function buildCatalog(sources, { ids = registryIds(), log = console } = {}) {
  const order = recencyOrder(sources, ids);
  const data = {};
  for (const id of order) data[id] = getVersionData(id, { log });
  const reg = registry(log);
  const membership = new Map();
  const tables = {};

  for (const type of PICK_TYPES) {
    const spec = TABLES[type];
    const rows = new Map();
    for (const id of order) {
      for (const section of spec.sources) {
        for (const [key, rec] of Object.entries(sectionOf(data[id], section) ?? {})) {
          const recordKey = String(key);
          const officialId = String(spec.idOf(rec, key));
          const ident = reg ? identityForRecord(type, officialId, id, reg) : null;
          const summary = ident ? identitySummary(ident) : null;
          const addr = String(summary?.canonicalId || summary?.key || officialId);
          let row = rows.get(addr);
          if (!row) {
            row = newRow(type, addr, ident, summary);
            if (!row.name) row.name = rec.name;
            rows.set(addr, row);
          }
          const variant = variantOf(ident, versionSlugOf(id), recordKey) ?? variantOf(ident, versionSlugOf(id), officialId);
          if (!row.versions.includes(id)) row.versions.push(id);
          // The entry the panel shows is the base (tier) record; a golden or bounty variant is listed under the row,
          // not as its own entry (§4.1).
          if (!row.entries[id] || variant?.kind === 'tier') row.entries[id] = spec.entry(rec);
          const list = (row.records[id] ??= []);
          if (!list.includes(recordKey)) list.push(recordKey);
          if (variant && !row.variants.some((v) => v.version === id && v.officialId === variant.officialId)) {
            row.variants.push({ kind: variant.kind, officialId: variant.officialId, version: id, home: variant.home, base: variant.base });
          }
          // P4 (§7): the effect a record references is not a row of its own, so it is listed under this row as a
          // sub-record — an effect is only ever read through the row that references it.
          if (SUB_PARENTS.has(type) && rec.effectId) {
            const effect = reg ? identityForRecord('effects', String(rec.effectId), id, reg) : null;
            if (effect) {
              const esummary = identitySummary(effect);
              const eaddr = String(esummary?.canonicalId || esummary?.key || String(rec.effectId));
              let sub = row.subs.find((s) => String(s.canonicalId || s.key) === eaddr);
              if (!sub) {
                sub = { canonicalId: esummary?.canonicalId ?? null, key: esummary?.key ?? null,
                  name: esummary?.displayName ?? null, enName: esummary?.enName ?? null, versions: [], officialIds: [] };
                row.subs.push(sub);
              }
              if (!sub.versions.includes(id)) sub.versions.push(id);
              if (!sub.officialIds.includes(String(rec.effectId))) sub.officialIds.push(String(rec.effectId));
            }
          }
          const set = membership.get(`${type}:${addr}`) ?? new Set();
          set.add(id);
          membership.set(`${type}:${addr}`, set);
        }
      }
    }
    tables[type] = [...rows.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const row of tables[type]) {
      row.conflict = row.versions.length > 1;
      row.identical = identicalRow(row);
      row.subs.sort((a, b) => String(a.canonicalId || a.key) < String(b.canonicalId || b.key) ? -1 : 1);
    }
  }

  // The operator matrix: one row per 干员 (charId), base record only, and the bonds that record carries per version.
  // The row key is the chess identity's canonicalId; a cell stays `version:officialBondId` because a cell is a
  // concrete record in one version, not an identity.
  const operators = new Map();
  for (const id of order) {
    for (const rec of Object.values(data[id].chess ?? {})) {
      if (rec.chessId !== rec.baseId) continue;
      const charId = String(rec.charId ?? '');
      if (!charId) continue;
      const ident = reg ? identityForRecord('chess', charId, id, reg) : null;
      const summary = ident ? identitySummary(ident) : null;
      const addr = String(summary?.canonicalId || charId);
      let row = operators.get(addr);
      if (!row) {
        row = { id: addr, type: 'operators', key: charId, canonicalId: summary?.canonicalId ?? null,
          name: summary?.displayName ?? rec.name, enName: summary?.enName ?? null,
          pendingName: summary?.pendingName ?? false, versions: [], cells: {}, bondNames: {}, identity: summary ?? null };
        operators.set(addr, row);
      }
      if (!row.versions.includes(id)) row.versions.push(id);
      const bonds = (rec.bonds ?? []).map(String);
      if (!row.cells[id]) {
        row.cells[id] = bonds;
        // The cell's label is the bond's own 中文名, not its id: `miraShip` reads as nothing to a maintainer, the same
        // reason the version cards show the label and keep the id as the technical detail. Resolved per source, so a
        // rename in one version belongs to that version's cell.
        for (const bondId of bonds) row.bondNames[`${id}:${bondId}`] = data[id].bonds?.[bondId]?.name ?? String(bondId);
      }
      const set = membership.get(`operators:${addr}`) ?? new Set();
      for (const bondId of bonds) set.add(`${id}:${bondId}`);
      membership.set(`operators:${addr}`, set);
    }
  }
  tables.operators = [...operators.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const row of tables.operators) { row.conflict = row.versions.length > 1; row.identical = identicalRow(row); }

  return { sources: order, order, tables, membership };
}

/** The version a row resolves to: the pick when it names a source, the newest source when auto, null when off. */
export function resolvePick(pick, row, order) {
  if (pick === PICK_OFF) return null;
  if (pick && pick !== PICK_AUTO) return row.versions.includes(pick) ? pick : null;
  for (const id of order) if (row.versions.includes(id)) return id;
  return null;
}

/** The panel's operation bar (§4.2): 仅显示冲突 is on by default, plus 按名称检索 and 按版本筛选. */
export function contentFilter(source = {}) {
  // A URLSearchParams returns null for an absent key, which is not the same as "the panel did not say": an absent or
  // empty value keeps the default, so the panel's default-on filter survives a query that only carries search.
  const read = (key) => {
    const value = typeof source.get === 'function' ? source.get(key) : source[key];
    return value === null || value === '' ? undefined : value;
  };
  const conflict = read('conflictOnly') ?? read('conflict');
  // `type` is the 映射表 panel's filter (docs/identity-registry-plan.md §7 P1); the row tables ignore it.
  return { search: String(read('search') ?? '').trim().slice(0, 80), version: read('version') || null,
    type: read('type') || null,
    conflictOnly: conflict === undefined || conflict === true || conflict === '1' || conflict === 'true' };
}

export function filterRows(rows, filter = {}) {
  const { search = '', version = null, conflictOnly = true } = contentFilter(filter);
  const q = search.toLowerCase();
  return rows.filter((row) => {
    // 仅显示冲突 hides both kinds of row that are not a decision: the single-source row, and the multi-source row
    // whose sources all read the same with the same effect (§4.2).
    if (conflictOnly && !(row.conflict && !row.identical)) return false;
    if (version && !row.versions.includes(version)) return false;
    if (!q) return true;
    // The row key is the canonicalId, so the search reads it and the anchored English name as well as the 中文名 —
    // a maintainer searching the English name has to find the identity, not one version's record.
    for (const value of [row.id, row.name, row.canonicalId, row.enName, row.key]) {
      if (String(value ?? '').toLowerCase().includes(q)) return true;
    }
    for (const entry of Object.values(row.entries ?? {})) {
      if (String(entry.name ?? '').toLowerCase().includes(q) || String(entry.desc ?? '').toLowerCase().includes(q)) return true;
    }
    // P4 (§7): an effect has no row of its own, so searching its name has to find the row that references it.
    for (const sub of row.subs ?? []) {
      if (String(sub.name ?? '').toLowerCase().includes(q) || String(sub.enName ?? '').toLowerCase().includes(q)
        || String(sub.canonicalId ?? '').toLowerCase().includes(q)) return true;
    }
    for (const bonds of Object.values(row.cells ?? {})) if (bonds.some((b) => b.toLowerCase().includes(q))) return true;
    // The operator row has no entry text of its own, so the search also reads the bond names the matrix labels with.
    for (const name of Object.values(row.bondNames ?? {})) if (String(name).toLowerCase().includes(q)) return true;
    for (const officialId of Object.values(row.records ?? {}).flat()) if (String(officialId).toLowerCase().includes(q)) return true;
    return false;
  });
}

/** A row's selection as the panel shows it: the pick table entry, or the operator matrix's off list. */
export function rowSelection(doc, type, row) {
  if (type === 'operators') return (doc.operators?.[row.id]?.off ?? []);
  return doc.picks?.[type]?.[row.id] ?? PICK_AUTO;
}

/** The rows the panel renders, with the selection and what it resolves to. */
export function wildView(doc, catalog, filter = {}) {
  const out = { sources: catalog.sources, order: catalog.order, revision: doc.revision, tables: {} };
  for (const type of Object.keys(catalog.tables)) {
    const rows = filterRows(catalog.tables[type], filter);
    out.tables[type] = rows.map((row) => {
      const selection = rowSelection(doc, type, row);
      const effective = type === 'operators' ? null : resolvePick(selection, row, catalog.order);
      // P4 (§7): a sub-record has no selection of its own — it is read through its parent, so the panel lists it
      // under the parent's effective version instead of giving it one of its own.
      return { ...row, selection, effective };
    });
  }
  return out;
}

/** The counts the panel's header shows (rows / conflicts), over the whole table, not the filtered view. `conflicts`
 * counts only the rows that are still a decision, so it matches what 仅显示冲突 lists; `identical` is the rest. */
export function tableStats(catalog) {
  const stats = {};
  for (const [type, rows] of Object.entries(catalog.tables)) {
    stats[type] = { rows: rows.length, conflicts: rows.filter((r) => r.conflict && !r.identical).length,
      identical: rows.filter((r) => r.conflict && r.identical).length };
  }
  return stats;
}
