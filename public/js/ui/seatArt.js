// 名片干员 (PR #643 split 6): the portrait on a doctor's seat card in the waiting room (screens/room.js) and on the
// strategy draft's name cards (screens/bandDraft.js) — the operator the player picked (room.card; everybody sees it as
// room.state seats[].card), else one of the 5★/6★ operators chosen by the player id, the same on every client — worn in
// the player's outfit (seatCardSkin, the maintainer's decision 4 of 2026-10-21). The rules are pure: the screen passes
// the chess records (ui/assetUrls.js chessPortraitUrl turns the operator into its portrait; without the art pack the
// card keeps its avatar frame). The pick itself lives in `cardStore` (a pref; ui/loadoutSync.js installCardSync sends it).
// Other periods (#877, DESIGN §37.325): the pick may be any official period's card candidate — the room's own list
// (cardOperators) plus the cross-period roster data/card-roster.json (shared/cardRoster.js; rosterOperators), grouped in
// the picker by period (cardGroups); a pick only shows on the cards, the room's pool never changes. The default pool stays
// the room's own list, so a seat without a pick draws the same operator whether the roster has loaded or not.
// [ASSUMED] The event's card shows the account's assistant (名片形象, display_meta_table avatarTypeData ASSISTANT): this
// remake has no accounts, so the pick is made on one's own seat card and kept in this browser (CARD_PREF 'room.card').
// [ASSUMED] With no pick, a 5★/6★ operator is chosen by hash32(playerId) — a remake rule, so that every card has art as in
// the event's room and every client draws the same one.
// The fork's card look (feedback #9 / #24): every card also carries a `look` — '' the 精二 art, 'e1' the 精一 art, or a
// skin of that operator (lookUrl, lookOptions); the 头像 the same (avatarLook).
// Default 名片 (fork rule, docs/design/client.md §10): a player with no pick — an AI seat, which the server never sends
// a card for, and a human seat on 默认 — gets the 5★/6★ pool record `hash32(playerId)` lands on, the same on every
// client (`defaultCardPick`, one rule for both). One function behind the three surfaces that show a player's identity:
// the team row's 头像 (ui/gameComponents.js PlayerAvatar), the waiting room's seat card (screens/room.js) and the
// settlement card (ui/resultAvatar.js); the robot glyph only when that art is missing. A surface whose subject is the
// strategy itself keeps the strategy icon (ui/gameComponents.js PlayerAvatar `prefer="band"`).
import { createStore, loadPref, savePref } from '../store.js';
import { ownerSkin } from './skins.js';
import { chessPortraitUrl } from './assetUrls.js';
import { cardPortraitOperatorId } from '../../../shared/playerCard.js';
import { skinDenied } from '../../../shared/skins.js';
import { data } from '../data.js';
import { N_ } from '../../../shared/i18n.js';
import { parseAvatarId, avatarPath } from '../../../shared/avatarSources.js';
import { CARD_PERIOD_ORDER, cardPoolIds, isCardChess, parseCardRoster } from '../../../shared/cardRoster.js';

/** 名片干员: the player's own pick (a localStorage pref, sent as room.card). */
export const CARD_PREF = 'room.card';

/** The store field of the pick (ui/loadoutSync.js installCardSync `key`) and its sync state field. */
export const CARD_KEY = 'card';
export const CARD_SYNC_KEY = 'cardSync';

/** A stored pick as the store holds it: a charId string, '' for none (默认). */
export function parseStoredCard(v) {
  return typeof v === 'string' ? v : '';
}

/** This browser's pick and its sync state (survives room / match resets like ui/skins.js' store). */
export const cardStore = createStore({ [CARD_KEY]: parseStoredCard(loadPref(CARD_PREF, '')), [CARD_SYNC_KEY]: 'idle' });

/**
 * Pick the 名片干员 ('' = 默认): persisted at once, the sync engine sends it.
 * @param {string} charId
 */
export function setCard(charId) {
  const next = parseStoredCard(charId);
  try { savePref(CARD_PREF, next); } catch { /* private mode: the session keeps it */ }
  cardStore.set({ [CARD_KEY]: next });
}

/** FNV-1a of a string (the default portrait: the same operator for a player on every client). */
function hash32(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/**
 * The operators a seat card can show from the room's own data — the room's part of the server's room.card whitelist
 * (server/lobby.js cardAllowed: the roster, then cardCharIds of the room's data): one record per charId of the visible,
 * non-自选 chess records (shared/cardRoster.js isCardChess; the elite form, for its E2 art), then the 自选编队 pool
 * (`backups.diy.ownedPool`, cardPoolIds; named and rated by `backups.diy.operators`, its appellation from
 * `backups.units` so the picker's search finds it by its code name too — those operators have no chess record of their
 * own), 6★ first, then by name.
 * @param {any[]} chessList chess.json records
 * @param {any} [backups] backups.json (its 自选编队 pool joins the list)
 * @returns {any[]}
 */
export function cardOperators(chessList, backups = null) {
  const by = new Map();
  for (const c of Array.isArray(chessList) ? chessList : []) {
    if (!isCardChess(c)) continue;
    const prev = by.get(c.charId);
    if (!prev || (c.isGolden && !prev.isGolden)) by.set(c.charId, c);
  }
  const diy = backups && typeof backups === 'object' ? backups.diy : null;
  const ops = diy && diy.operators && typeof diy.operators === 'object' ? diy.operators : {};
  const units = backups && typeof backups === 'object' && backups.units && typeof backups.units === 'object' ? backups.units : {};
  for (const id of cardPoolIds(backups)) {
    if (by.has(id)) continue;
    const rec = Object.hasOwn(ops, id) ? ops[id] : null;
    const unit = Object.hasOwn(units, id) ? units[id] : null;
    by.set(id, {
      charId: id,
      name: rec && typeof rec.name === 'string' ? rec.name : id,
      rarity: rec && Number.isFinite(rec.rarity) ? rec.rarity : 0,
      appellation: unit && typeof unit.appellation === 'string' ? unit.appellation : '',
    });
  }
  return [...by.values()].sort((a, b) => ((b.rarity ?? 0) - (a.rarity ?? 0)) || String(a.name).localeCompare(String(b.name), 'zh'));
}

/** The default pool: the 5★/6★ whitelist records, ordered by charId so every client orders them the same. */
export function cardDefaultPool(list) {
  return (Array.isArray(list) ? list : []).filter((c) => c && typeof c.charId === 'string' && (c.rarity ?? 0) >= 5)
    .sort((a, b) => (a.charId < b.charId ? -1 : a.charId > b.charId ? 1 : 0));
}

/**
 * The 名片 a player with no pick gets (the fork's rule, see the header): the default pool record `hash32(playerId)`
 * lands on, ordered by charId so a client in another language picks the same one. One rule for an AI seat (no card on
 * the wire) and for a human seat on 默认, so the same player shows the same operator on the team row's 头像
 * (ui/gameComponents.js PlayerAvatar), the waiting room's seat card (screens/room.js) and the settlement card
 * (ui/resultAvatar.js).
 * @param {any} playerId the room seat's / the match player's id
 * @param {any[]} [pool] cardDefaultPool() of the cardOperators() whitelist
 * @returns {any | null} the chess record, null before the data loads
 */
export function defaultCardPick(playerId, pool = cardDefaultPool(cardOperators(data.list('chess')))) {
  const list = Array.isArray(pool) ? pool.filter((c) => c && typeof c.charId === 'string') : [];
  if (playerId == null || !list.length) return null;
  return list[hash32(playerId) % list.length];
}

const str = (v) => (typeof v === 'string' && v ? v : null);

/**
 * An operator's art of a card look from the art manifest alone (the lobby never downloads the operators' data):
 * `kind` 'avatar' | 'portrait'; look '' = its 精二 art when it has one (else 精一), 'e1' = 精一, a skin id = that skin's
 * art (only a skin of this operator); null when unknown.
 * @param {any} m the art manifest @param {string} charId @param {string} [look] @param {'avatar'|'portrait'} [kind]
 */
export function lookUrl(m, charId, look = '', kind = 'avatar') {
  if (typeof charId !== 'string' || !m) return null;
  if (look && look !== 'e1') {
    const s = m.skins && typeof m.skins === 'object' && Object.hasOwn(m.skins, look) ? m.skins[look] : null;
    if (s && s.charId === charId && str(s[kind])) return s[kind];
  }
  const chars = typeof m.chars === 'object' ? m.chars : null;
  const c = chars && Object.hasOwn(chars, charId) ? chars[charId] : null;
  if (!c) return null;
  return (look === 'e1' ? null : str(c[`${kind}E2`])) || str(c[kind]);
}

/**
 * The looks an operator offers on a card: [{ id, name, src }] — 精二 ('' — only when the art has an E2 form), 精一 ('e1';
 * '' when there is no E2 form, the default then) and each skin in the manifest; one entry means there is nothing to
 * choose (the picker still shows it as its single tile).
 * @param {any} m @param {string} charId @param {'avatar'|'portrait'} kind
 */
export function lookOptions(m, charId, kind) {
  const chars = m && typeof m.chars === 'object' ? m.chars : null;
  const c = typeof charId === 'string' && chars && Object.hasOwn(chars, charId) ? chars[charId] : null;
  if (!c) return [];
  const e2 = str(c[`${kind}E2`]);
  const out = e2 ? [{ id: '', name: N_('精英二'), src: e2 }, { id: 'e1', name: N_('精英一'), src: str(c[kind]) }]
    : [{ id: '', name: N_('精英一'), src: str(c[kind]) }];
  const skins = m.skins && typeof m.skins === 'object' ? m.skins : {};
  // 皮肤管理 (docs/CONTENT-ADMIN.md §9): a stopped skin is not offered here either — the same judgement as the 外观
  // grid and the 服装 row, so the 名片 look, the 头像 and the 随机 pool all agree with the picker.
  for (const [id, s] of Object.entries(skins)) if (s && s.charId === charId && str(s[kind]) && !skinDenied(id)) out.push({ id, name: s.name || id, src: s[kind], skin: true });
  return out;
}

/**
 * 随机 for the 名片干员 picker: the pick the 随机 tile applies, so the picker can be rolled several times before 确认.
 * Every 立绘 the picker can show is one entry of the pool: an operator with three skins weighs three times as much as
 * one with a single art, but each 立绘 has the same chance, including the operators without skins (their 精二 / 精一 art).
 * `rand` is injectable for tests.
 * @param {any} m @param {any[]} list cardOperators @param {() => number} [rand]
 * @returns {{ charId: string, look: string }}
 */
export function randomCardPick(m, list, rand = Math.random) {
  const pool = Array.isArray(list) ? list.filter((c) => c && typeof c.charId === 'string') : [];
  const looks = [];
  for (const c of pool) for (const o of lookOptions(m, c.charId, 'portrait')) looks.push({ charId: c.charId, look: o.id });
  if (!looks.length) return { charId: '', look: '' };
  return looks[Math.min(looks.length - 1, Math.floor(rand() * looks.length))];
}

/**
 * 头像: the official avatar of an operator (room.card avatar) in its look (avatarLook: '' its elite (E2) avatar when
 * the art has one, as the card operators' golden form; 'e1'; a skin); null when unknown.
 * @param {string} charId @param {any} [m] the art manifest @param {string} [look]
 */
export function cardAvatarUrl(charId, m = data.get('assets'), look = '') {
  const p = parseAvatarId(charId);
  if (p && p.kind !== 'operator') return avatarPath(charId, m); // a source avatar (盟约 / 策略 / 敌方 / 阵营 / 加载图)
  return lookUrl(m, charId, look, 'avatar');
}

/**
 * The seat card's portrait: the operator the player picked (room.state seats[].card, or one's own pick), else one of
 * the 5★/6★ operators chosen by the player id — the same on every client (null before the data loads). An AI seat has
 * no card on the wire, so it gets the same deterministic pick (defaultCardPick, the fork's rule).
 * @param {any} seat room.state seat @param {{ pool: any[], byChar: Map<string, any>, m: any, myId: any, myCard: string, myLook?: string }} ctx
 */
export function seatPortrait(seat, { pool, byChar, m, myId, myCard, myLook = '' }) {
  if (!seat || seat.playerId == null) return null;
  // seats[].card is { charId, bg, trophies } (ui/playerCard.js); a bare string is the design's original form
  const pick = (seat.playerId === myId && myCard) || (typeof seat.card === 'string' ? seat.card : seat.card?.charId);
  const rec = pick && byChar ? byChar.get(pick) : null;
  const mine = seat.playerId === myId && myCard;
  const look = mine ? myLook : typeof seat.card?.look === 'string' ? seat.card.look : '';
  if (rec) return (look && lookUrl(m, rec.charId, look, 'portrait')) || chessPortraitUrl(m, rec);
  const op = defaultCardPick(seat.playerId, pool);
  return op ? chessPortraitUrl(m, op) : null;
}

/**
 * 结算页名片立绘 (ui/resultAvatar.js): the portrait drawn behind the settle card's operator — the operator's record
 * from the chess pool when it is in it (golden → E2 portrait), else the shared deterministic pick by `charId`
 * (shared/playerCard.js cardPortraitOperatorId), so a nameless roster entry still shows the same operator everywhere.
 * @param {string} charId @param {any} [m] the art manifest @param {{ charId?: string }|null|undefined} [operator]
 */
export function cardPortraitUrl(charId, m = data.get('assets'), operator = null) {
  if (operator && operator.charId === charId) return chessPortraitUrl(m, operator);
  const pick = typeof charId === 'string' && charId ? cardPortraitOperatorId(charId) : null;
  return pick ? chessPortraitUrl(m, { charId: pick, isGolden: true }) : null;
}

/**
 * What the seat cards draw from: the pickable operators by charId, the default pool (5★/6★, by charId so every
 * client orders it the same) and the whitelist itself.
 * @param {any[]} list cardOperators()
 */

/**
 * A cross-period operator's name as the interface shows it (#877, DESIGN §37.325): Chinese as it is; another language
 * takes the game texts' name (`localeName`: data.js localeName, the names of data/i18n/<lang>.json — tools/build-i18n.mjs
 * adds the roster's names to them), and without one a Chinese-script language (zh-TW) keeps the Chinese name, any other
 * the operator's appellation (its official code name: Latin script, a few Cyrillic, e.g. Ольга). [ASSUMED] the fallbacks
 * @param {{ name?: string, appellation?: string } | null | undefined} row a roster row
 * @param {{ lang?: string, localeName?: (zh: string) => string }} [opts]
 * @returns {string}
 */
export function cardName(row, { lang = 'zh', localeName = (s) => s } = {}) {
  const zh = typeof row?.name === 'string' ? row.name : '';
  if (!lang || lang === 'zh' || !zh) return zh;
  const got = localeName(zh);
  if (typeof got === 'string' && got && got !== zh) return got;
  if (/^zh(-|$)/.test(lang)) return zh;
  return typeof row.appellation === 'string' && row.appellation ? row.appellation : zh;
}

/**
 * The roster's operators the room's own list lacks (#877, DESIGN §37.325), as picker and seat-card records:
 * `{ charId, name, zh, appellation, rarity, isGolden, periods, other: true }` — `name` in the interface language
 * (cardName), `zh` the Chinese one (the picker's search matches both and the appellation), `isGolden` the roster's
 * `golden` (ui/assetUrls.js draws the E2 art: any period's visible elite record; a 自选-only operator stays at E1),
 * `periods` the official periods that list it, oldest first. 6★ first, then by the Chinese name. [] without a roster.
 * @param {unknown} roster data/card-roster.json as loaded (shared/cardRoster.js parseCardRoster reads it)
 * @param {{ exclude?: Set<string> | null, lang?: string, localeName?: (zh: string) => string }} [opts] `exclude`: the
 *   room's own list (its records win)
 * @returns {any[]}
 */
export function rosterOperators(roster, { exclude = null, lang = 'zh', localeName = (s) => s } = {}) {
  const parsed = parseCardRoster(roster);
  if (!parsed) return [];
  const out = [];
  for (const r of parsed.byChar.values()) {
    if (exclude && exclude.has(r.charId)) continue;
    out.push({ charId: r.charId, name: cardName(r, { lang, localeName }), zh: r.name, appellation: r.appellation, rarity: r.rarity,
      isGolden: r.golden, periods: r.periods, other: true });
  }
  return out.sort((a, b) => (b.rarity - a.rarity) || a.zh.localeCompare(b.zh, 'zh'));
}

/**
 * The room's list with each record's Chinese name beside the shown one (#877 review, DESIGN §37.325): in another
 * language data.js gives the default data's chess and backups records their localized names, and the picker's search
 * matches the Chinese name in every group (cardMatches) — a cross-period record carries it (rosterOperators `zh`), the
 * room's take it here, from the same list built from the files as downloaded (data.js listRaw / getRaw). A record whose
 * name is already the Chinese one (Chinese, a version room's own texts) or that the raw list lacks stays as it is.
 * @param {any[]} list cardOperators() of the files in the interface language
 * @param {any[]} rawList cardOperators() of the same files as downloaded
 * @returns {any[]}
 */
export function withCardZh(list, rawList) {
  const zh = new Map((Array.isArray(rawList) ? rawList : []).map((c) => [c.charId, c.name]));
  return (Array.isArray(list) ? list : []).map((c) => {
    const name = zh.get(c.charId);
    return typeof name === 'string' && name && name !== c.name && c.zh !== name ? { ...c, zh: name } : c;
  });
}

/**
 * Whether a picker record answers the search `needle` (lower case, trimmed; '' answers every record): its shown name, its
 * Chinese one (`zh`: withCardZh, rosterOperators) or its appellation contains it, in every group alike (#877, DESIGN
 * §37.325).
 * @param {any} c a picker record
 * @param {string} needle
 * @returns {boolean}
 */
export function cardMatches(c, needle) {
  if (!needle) return true;
  return [c?.name, c?.zh, c?.appellation].some((v) => String(v || '').toLowerCase().includes(needle));
}

/**
 * What the seat cards draw from: the pickable operators by charId and the default pool (5★/6★, by charId so every
 * client orders it the same). `extra` (#877): the cross-period records (rosterOperators) — they resolve a pick, never
 * the default pool, and a charId of the room's list keeps the room's record (a plugin's redefinition included).
 * @param {any[]} list cardOperators()
 * @param {{ pending?: boolean, extra?: any[] }} [opts]
 */
export function cardContext(list, { pending = false, extra = [] } = {}) {
  const byChar = new Map(list.map((c) => [c.charId, c]));
  for (const c of Array.isArray(extra) ? extra : []) if (c && !byChar.has(c.charId)) byChar.set(c.charId, c);
  return {
    list,
    // PR #894 follow-up: true while the room version's 自选 pool (backups) — and, #877, the cross-period roster — is
    // still loading: a pick that is not in the list yet waits for it instead of drawing a default pool operator for a moment
    pending,
    byChar,
    pool: list.filter((c) => (c.rarity ?? 0) >= 5).sort((a, b) => (a.charId < b.charId ? -1 : a.charId > b.charId ? 1 : 0)),
  };
}

/**
 * The picker's groups (#877, DESIGN §37.325): first the room's version (`key` 'room': the room's own list, then any
 * roster record whose periods include the room's version — an official operator the room's plugins hide, [ASSUMED] 6:
 * it stays a card, in this group, whichever other periods list it too), then the other periods newest first
 * (shared/cardRoster.js CARD_PERIOD_ORDER reversed). Any other cross-period operator shows once, in the newest period
 * that lists it. Empty groups are left out.
 * @param {any[]} list cardOperators() of the room
 * @param {any[]} others rosterOperators()
 * @param {string} roomVersion the room's version id (versions.js roomVersion)
 * @returns {{ key: string, version: string, ops: any[] }[]}
 */
export function cardGroups(list, others, roomVersion) {
  const room = Array.isArray(list) ? [...list] : [];
  /** @type {Map<string, any[]>} */
  const by = new Map();
  for (const c of Array.isArray(others) ? others : []) {
    if (!c) continue;
    const periods = Array.isArray(c.periods) ? c.periods : [];
    const rest = periods.filter((p) => p !== roomVersion && CARD_PERIOD_ORDER.includes(p));
    if (!rest.length || periods.includes(roomVersion)) { room.push(c); continue; }
    const key = rest.reduce((a, b) => (CARD_PERIOD_ORDER.indexOf(b) > CARD_PERIOD_ORDER.indexOf(a) ? b : a));
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(c);
  }
  const groups = [{ key: 'room', version: roomVersion, ops: room }];
  for (const v of [...CARD_PERIOD_ORDER].reverse()) if (by.has(v)) groups.push({ key: v, version: v, ops: by.get(v) });
  return groups.filter((g) => g.ops.length);
}

/**
 * The players whose outfits the strategy draft's name cards read (#877, DESIGN §37.325): the match's public players
 * (m.public.players[].skins), plus — only for the operators the match's data lacks (`matchOps`) — the room's seats'
 * (room.state seats[].skins). The match keeps only the operators of the data it plays (server/match/player/basics.js
 * setSkins), so a cross-period card's outfit comes from the room; for an operator of the match's data the match's map
 * alone decides (#877 review): `room.skins` during a match re-broadcasts no room.state (server/lobby.js skins), so the
 * room's seats keep the map from before the start, and an outfit a teammate took off in the match's 干员调配 would show
 * again. A player without a room seat keeps its own map.
 * @param {any[]} players m.public players
 * @param {any[] | null | undefined} roomSeats room.state seats
 * @param {Set<string> | null} [matchOps] the operators of the match's data (shared/protocol.js operatorCharIds of the
 *   room's files, the set setSkins keeps); null: none known yet, the room's map fills every gap
 * @returns {any[]}
 */
export function cardSkinPlayers(players, roomSeats, matchOps = null) {
  const list = Array.isArray(players) ? players : [];
  const seats = new Map();
  for (const s of Array.isArray(roomSeats) ? roomSeats : []) if (s && s.playerId != null) seats.set(s.playerId, s);
  return list.map((p) => {
    if (!p || typeof p !== 'object') return p;
    const fromRoom = seats.get(p.playerId)?.skins;
    if (!fromRoom || typeof fromRoom !== 'object') return p;
    const extra = {};
    for (const [charId, skinId] of Object.entries(fromRoom)) if (!(matchOps instanceof Set && matchOps.has(charId))) extra[charId] = skinId;
    if (!Object.keys(extra).length) return p;
    return { ...p, skins: { ...extra, ...(p.skins && typeof p.skins === 'object' ? p.skins : {}) } };
  });
}

/**
 * The operator on a seat card: the player's pick (one's own seat shows the local pick at once, the others the server's
 * seats[].card), else one of the pool chosen by the player id [ASSUMED, see the header] — the same rule an AI seat
 * gets, which has no card on the wire. null for an empty seat or before the data loads.
 * @param {any} seat room.state seat
 * @param {{ byChar: Map<string, any>, pool: any[], pending?: boolean }} ctx cardContext()
 * @param {{ myId?: any, myCard?: string }} [own]
 * @returns {{ chess: any, picked: boolean } | null}
 */
export function seatOperator(seat, { byChar, pool, pending = false }, { myId, myCard } = {}) {
  if (!seat || seat.playerId == null) return null;
  const pick = (seat.playerId === myId ? myCard : seat.card) || '';
  const rec = pick && byChar ? byChar.get(pick) : null;
  if (rec) return { chess: rec, picked: true };
  if (pick && pending) return null;
  const op = defaultCardPick(seat.playerId, pool);
  return op ? { chess: op, picked: false } : null;
}

/**
 * The outfit a seat card's operator wears (docs/SKINS.md; the maintainer's decision 4 of 2026-10-21), by the rule of
 * every owner-aware card (ui/skins.js ownerSkin): one's own card wears this browser's choice at once (`localSkins`),
 * another doctor's the choice that seat published — `players` holds `{ playerId, skins }`: the room's seats
 * (room.state seats[].skins) or a match's public players — unless 「显示其他玩家的皮肤」 is off. null = the default art;
 * a skinId the local manifest does not hold (an appearance plugin this page lacks) also draws the default
 * (ui/assetUrls.js chessPortraitUrl falls back).
 * @param {any} seat a seat or player record (`playerId`, `isBot`)
 * @param {string | null | undefined} charId the operator the card shows (seatOperator)
 * @param {{ myId?: any, localSkins?: Record<string, string>, players?: any[], otherSkins?: boolean }} ctx
 * @returns {string | null}
 */
export function seatCardSkin(seat, charId, { myId = null, localSkins = {}, players = [], otherSkins = true } = {}) {
  if (!seat || seat.isBot || seat.playerId == null || !charId) return null;
  if (seat.playerId === myId) return ownerSkin(charId, { localSkins });
  return ownerSkin(charId, { ownerId: seat.playerId, myId, players: Array.isArray(players) ? players.filter(Boolean) : [], otherSkins });
}

/**
 * The picture a seat card draws: the first of `srcs` — the outfit's portrait, then the operator's default portrait — that
 * has not failed to load in this card (`failed`); null when none is left, and the card shows its avatar frame (§35.18's
 * leftover: an outfit file that failed went straight to the frame).
 * @param {(string | null | undefined)[]} srcs in order of preference
 * @param {readonly string[]} [failed]
 * @returns {string | null}
 */
export function seatArtSrc(srcs, failed = []) {
  for (const src of Array.isArray(srcs) ? srcs : []) if (src && !failed.includes(src)) return src;
  return null;
}
