// shared/versions.js — the official versions this remake can play (DESIGN §35.22, docs/DATA.md "Official versions
// (M0)"). Pure ESM, no Node APIs: the server, the browser and the tools read the same table.
//
//   id         the official activity id (activity_table AUTOCHESS_SEASON key), plus `@<versionInfoDict id>` for a
//              sub-version (autoChessData.versionInfoDict: V1_1 from 2025-11-14 16:00, V1_2 from 2025-11-25 16:00,
//              V2_1 from 2026-03-14 16:00, V2_2 from 2026-03-27 16:00); the id without a suffix is the season's final
//              sub-version
//   season     the activity id the build reads (`config.season` of the built data)
//   family     'covenant' (盟约, AUTOCHESS_SEASON): the build adapters and the rule switches of one engine
//   label      a msgid (public/i18n/*.json): the maintainer's names by period (2026-10-22) — 第一期 is act1autochess, the
//              official 「卫戍协议：盟约」 上半期活动, 第二期 act2autochess, its 下半期活动; each period's 上半 / 下半 are its
//              sub-versions V1_1 / V1_2 and V2_1 / V2_2. Not the official activity names [ASSUMED translations]
//   roomModes  the room modes the version offers
//   dir        where the built data lives under data/: '' for the default (data/*.json, unchanged), otherwise
//              versions/<slug>/ — lowercase and safe on every OS (no '@'); a path or a file name uses versionSlug()
//   synthetic  set only on the wild entry: its data is not built from a pinned commit but synthesized from the other
//              versions' data (docs/CONTENT-ADMIN.md §5). A synthetic version is never a default, never a source of
//              itself, and is off unless the admin turns it on — officialVersions() is the set the tests and the
//              default configuration use.
//
// The default is a code constant, never a server setting: data, rooms and logs without a version mean act2autochess.
// tools/versions/<slug>.mjs holds each version's build profile (pins, adapters, expected counts). M0 built the data;
// M2 tools bootstrap a selected version per process/worker (DESIGN §35.22.7–§35.22.9). Since M1 (DESIGN §35.23) a
// server serves the versions it enables, plays their rooms in version match hosts, and the page loads their data
// (server/versions.js, public/js/versions.js). Nothing set enables every id here; SP_VERSIONS or the `versions`
// option narrows the list.

import { N_ } from './i18n.js';

/** The version every record without one means (today's 第二期下半: act2autochess V2_2). */
export const DEFAULT_VERSION = 'act2autochess';

/**
 * @typedef {{ id: string, season: string, family: 'covenant', label: string, roomModes: readonly string[], dir: string,
 *   synthetic?: boolean }} VersionEntry
 */

/** @type {readonly VersionEntry[]} */
export const VERSIONS = Object.freeze([
  { id: 'act2autochess', season: 'act2autochess', family: 'covenant', label: N_('第二期下半'), roomModes: ['solo', 'coop'], dir: '' },
  { id: 'act2autochess@V2_1', season: 'act2autochess', family: 'covenant', label: N_('第二期上半'), roomModes: ['solo', 'coop'], dir: 'versions/act2autochess-v2_1/' },
  { id: 'act1autochess', season: 'act1autochess', family: 'covenant', label: N_('第一期下半'), roomModes: ['solo', 'coop'], dir: 'versions/act1autochess/' },
  { id: 'act1autochess@V1_1', season: 'act1autochess', family: 'covenant', label: N_('第一期上半'), roomModes: ['solo', 'coop'], dir: 'versions/act1autochess-v1_1/' },
  // 狂野模式 (docs/CONTENT-ADMIN.md §8.7): the union of the four official versions as the content panel selects it.
  // Its season is the newest one, because the merge takes the newest config and the first-period-only branches do not
  // apply to a union. Off by default: nothing here enables it, only runtime/versions.json or an explicit SP_VERSIONS.
  { id: 'wild', season: 'act2autochess', family: 'covenant', label: N_('狂野模式'), roomModes: ['solo', 'coop'], dir: 'versions/wild/', synthetic: true },
].map((v) => /** @type {VersionEntry} */ (Object.freeze({ ...v, roomModes: Object.freeze(v.roomModes) }))));

/**
 * The official (built) versions: everything in the registry except the synthesized one. This is the set that
 * `SP_VERSIONS=all` means, the default enabled list, and the set the version tests walk — a synthetic version has no
 * build profile, no committed data directory and no reproducible golden corpus.
 * @param {readonly VersionEntry[]} registered
 * @returns {readonly VersionEntry[]}
 */
export function officialVersions(registered = VERSIONS) {
  return registered.filter((v) => !v.synthetic);
}

/**
 * The registry entry of a version id.
 * @param {unknown} id
 * @returns {VersionEntry | null}
 */
export function versionById(id) {
  return VERSIONS.find((v) => v.id === id) || null;
}

/**
 * The file-system name of a version: the last segment of its dir, or its id for the default ('act2autochess').
 * @param {VersionEntry} entry
 * @returns {string}
 */
export function versionSlug(entry) {
  if (!entry.dir) return entry.id;
  const parts = entry.dir.split('/').filter(Boolean);
  return parts[parts.length - 1];
}

/**
 * The version a loaded data set belongs to: config.version.id of a non-default build, else the default.
 * @param {{ config?: { version?: { id?: unknown } } } | null | undefined} data
 * @returns {string}
 */
export function versionOfData(data) {
  const id = data?.config?.version?.id;
  return typeof id === 'string' ? id : DEFAULT_VERSION;
}
