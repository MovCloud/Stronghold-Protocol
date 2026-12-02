// server/match/match/views.js — Match methods: the state builders — m.public (publicView with statusOf / fieldOf, the
// fields' progress, the teammates' live pendingLp / uniteLeft, the SETTLE uniteResult), the nextEnemies preview of
// m.private and the prep scout's m.field (prepFieldMeta: board, hand and temp as units, the scouted player's effects and
// coming enemies; in a boss round's prep on the player's half of the boss field).
// Installed on Match.prototype by server/match/Match.js (a method container: never instantiated; `this` is the match).

import { itemProgress, equippedItemProgress } from '../itemProgress.js';
import { garrisonShowTags, itemShowTags } from '../showTags.js';
import { PHASE, GEO, VERSUS_CONFRONT } from '../../../shared/constants.js';
import { REVIVAL_COST, REVIVAL_MIN_DONOR_LP } from './common.js';
import { TEST_PUBLIC_LOG } from '../../../shared/testMode.js';
import { boardOrder, pieceDir } from '../board.js';
import { bondList, offBondCounts } from '../bondsMeta.js';
import { bondCallView } from '../bondCall.js';
import { commandBondOverrides } from '../bandCommands.js';
import { cardView } from '../choices.js';
import { bountySpawns, previewOf } from '../waves.js';
import { timelineAt } from '../fields.js';
import { bossFieldPlacement } from '../finalAssault.js';
import { battleProgress } from '../../sim/spec.js';
import { uniteRelayHelpers } from '../unite.js';

/** Milliseconds since the match started. A stamp before the start, or a bad stamp, is 0. The stored log keeps the epoch. */
function auditClock(at, startedAt) {
  const stamp = Number(at);
  const start = Number(startedAt);
  if (!Number.isFinite(stamp) || !Number.isFinite(start)) return 0;
  return Math.max(0, stamp - start);
}

/** How many of the ascending thresholds `v` reaches (0: none). @param {number} v @param {readonly number[]} steps */
export const levelOf = (v, steps) => steps.reduce((n, step) => (v >= step ? n + 1 : n), 0);

/** A reported capsule numerator clamped to its denominator, else null (unknown — never a fabricated 0). */
const finiteOrNull = (v, cap = Infinity) => {
  if (v == null) return null;   // Number(null) === 0: an unreported value must not read as "0 resolved"
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(Number.isFinite(cap) ? cap : Infinity, Math.trunc(n)));
};

/**
 * A scouted operator's potential (below 6) and 练度 (0.2.2), like the sim's UnitInfo: PlayerState.loadoutFor's
 * `potential` / `cultivate` (null for a stand-in or a prototype 自选 pick: neither field).
 */
function cultivationInfo(lo) {
  const out = {};
  if (lo && Number.isInteger(lo.potential) && lo.potential < 6) out.potential = lo.potential;
  if (lo && Number.isInteger(lo.cultivate)) out.cultivate = lo.cultivate;
  return out;
}

export class MatchViews {
  statusOf(ps) {
    if (ps.left) return 'left';
    if (!ps.alive) return 'dead';
    switch (this.phase) {
      case PHASE.INFO_CHECK: return ps.infoReady ? 'ready' : 'deciding';
      case PHASE.CUSTOM_CHECK: return ps.diyBring != null ? 'ready' : 'deciding';
      case PHASE.BAND_DRAFT:
        if (this.draft && this.draft.picks[ps.playerId]) return 'ready';
        return this.draft && (this.draft.concurrent || this.draftTurn(ps.playerId) === ps.playerId) ? 'deciding' : 'acting';
      case PHASE.SP_DRAFT:
        if (this.sp && this.sp.picks[ps.playerId] != null) return 'ready';
        return this.sp && (this.sp.concurrent ? this.spPending(ps) : this.spTurn(ps.playerId) === ps.playerId) ? 'deciding' : 'acting';
      case PHASE.EVENT:
        if (this.event && this.event.picks.has(ps.playerId)) return 'ready';
        return 'deciding';
      case PHASE.PREP: return ps.ready ? 'ready' : 'acting';
      case PHASE.COMBAT: case PHASE.FINAL_ASSAULT: case PHASE.HIDDEN_CORE: {
        const f = this.fields.find((x) => x.players.includes(ps.playerId));
        return f && f.live ? 'combat' : 'done';
      }
      case PHASE.UNITE: return this.unitePlan && this.unitePlan.helpers.includes(ps) ? 'helping' : 'done';
      case PHASE.ROUND_START: return 'acting';
      default: return 'done';
    }
  }

  fieldOf(ps) {
    const f = this.fields.find((x) => x.players.includes(ps.playerId));
    return f ? f.fieldId : null;
  }

  publicView() {
    const revivalOpen = this.revivalWindowOpen();
    const v = {
      t: 'm.public',
      ...(this.capacityExperiment ? { playerCapacity: this.playerCapacity,
        poolGroups: this.poolGroups.map(({ id, playerIds, scale }) => ({ id, playerIds: playerIds.slice(), scale })) } : {}),
      phase: this.phase,
      round: this.round,
      lastRound: this.gd.lastRound,
      deadline: this.deadline,
      serverNow: this.sched.now(),
      modeId: this.modeId,
      difficulty: this.difficulty,
      experimental: { ...this.experimental },
      stageId: this.stageId,
      // a non-default official version's match (DESIGN §35.23): its registry id, so a page that never saw the room (a
      // reload after it closed: the lobby's result replay) reads the frames with that version's data; absent for the
      // default, whose frames stay byte-identical
      ...(this.version ? { version: this.version } : {}),
      setupRevision: this.setupRevision,
      rerollVote: this.setupVote ? {
        id: this.setupVote.id,
        proposerId: this.setupVote.proposerId,
        voters: this.setupVote.voters.slice(),
        agreed: [...this.setupVote.agreed],
        // 0.3.0 (setupVote.js): the yes votes it needs, the no votes, its end (server clock ms)
        rejected: [...this.setupVote.rejected],
        need: this.setupVote.need,
        deadline: this.setupVote.deadline,
      } : null,
      // 2V2: per-team setup visible as maps (each team has its own disabled core bonds / reroll vote); the client shows
      // its own team's entry. 阶段 3b-3 turns m.public into per-team views so the opponent's entry is hidden.
      ...(this.isVersus ? {
        rerollVotes: Object.fromEntries([...this.setupVotes.entries()].map(([t, v]) => [t, { id: v.id, proposerId: v.proposerId, voters: v.voters.slice(), agreed: [...v.agreed], rejected: [...v.rejected], need: v.need, deadline: v.deadline }])),
        teamBans: Object.fromEntries(this.matchTeamIds().map((t) => {
          const b = this.bansOf(t);
          return [t, { disabledBonds: [...new Set([...b.drawn, ...b.staticOff])].sort(), drawnDisabledBonds: b.drawn.slice(), bannedChess: b.banned.slice() }];
        })),
      } : {}),
      // 投票移出 an offline AI-托管 teammate (kickVote.js): null or { id, proposerId, targetId, voters, agreed, rejected, need, deadline }
      kickVote: this.kickVoteView(),
      // 比赛控制 (matchControl.js): null or { id, action, proposerId, voters, agreed, rejected, need, deadline }
      matchControl: this.matchControlView(),
      // 2V2 对抗期: the 6 equal-value monster groups, the round's per-player budget, who targets whom and each player's
      // submission. The budget and every card value carry this round's scaling. The view carries the OWN TEAM's entries
      // only — the opponent's are masked by messaging.js _teamPublicView (the panel shows them as '?').
      ...(this.isVersus && this.confrontActive() && (this.phase === PHASE.CONFRONT || (this.confront && this.confront.size)) ? (() => {
        const src = this.phase === PHASE.CONFRONT ? (this.confrontSubs || new Map()) : (this.confront || new Map());
        const subs = {};
        for (const [pid, s] of src) subs[pid] = s ? { group: s.group, position: s.position || null, picks: s.picks || [], total: (s.picks || []).length, target: s.target || null, coins: this.confrontBountyOf(s.picks) } : null;
        return {
          confront: {
            active: this.phase === PHASE.CONFRONT,
            stage: this.phase === PHASE.CONFRONT ? (this.confrontStage || 'target') : null,
            roster: this.phase === PHASE.CONFRONT && this.confrontStage === 'roster'
              ? { until: this.deadline, ms: VERSUS_CONFRONT.rosterMs }
              : null,
            round: this.round,
            ratio: this.confrontRatio(),
            hunt: this.confrontHunt(),
            budget: this.confrontBudget(),
            maxPicks: VERSUS_CONFRONT.maxPicks,
            targets: this.confrontTargets ? Object.fromEntries(this.confrontTargets) : {},
            groups: this.confrontGroups().map((g) => ({
              id: g.id, name: g.name, icon: g.icon, desc: g.desc,
              rows: g.rows.map((r) => ({ key: r.key, name: r.name, value: r.value })),
            })),
            subs,
          },
        };
      })() : {}),
      // 同盟狩猎 本回合投放公示 (CONFRONT_ROSTER_MS): the PREP is over, the battles have not started; every alive player
      // sees what the system deployed at them (public information only — no budget / gates / coins).
      ...(this.coopRoster && this.phase === PHASE.PREP && this.confrontStage === 'roster' ? {
        confront: {
          active: true,
          stage: 'roster',
          roster: {
            until: this.deadline,
            ms: Math.max(0, Number(this.huntCfg().rosterMs) || 0),
            coop: true,
            plans: this.coopHuntRosterPlans(),
          },
        },
      } : {}),
      factions: this.factions.slice(),
      // 商人「坎诺特」: the round's withdrawal rate and cap (the player's own bank/options ride in m.private.merchant)
      ...(this.huntMode ? (() => {
        const cap = this.merchantCap();
        return { merchant: { rate: this.merchantRate(), cap: Number.isFinite(cap) ? cap : null } };
      })() : {}),
      disabledBonds: [...new Set([...this.disabledBonds, ...this.staticInactiveBonds])].sort(),
      drawnDisabledBonds: this.disabledBonds.slice(),
      bannedChess: this.bannedChess.slice(),
      ...(this.gd.regulationBondDraw ? { bondDraw: 'regulation' } : {}),
      ...(this.bondChoice ? { bondChoice: { groups: this.bondChoice.groups.map(g => g.slice()), picked: this.bondChoice.picked } } : {}),
      bossId: this.bossId,
      hiddenBossId: this.hiddenBossId,
      bossRound: this.gd.bossRound,
      hiddenRound: this.gd.hiddenRound,
      bossPairs: this.bossWaves ? this.bossWaves.map(w => w.players.slice()) : this.bossPairs ? this.bossPairs.map(ids => ids.slice()) : null,
      spRound: this.gd.spRounds().includes(this.round),
      // DESIGN §14: 'client' = battles are simulated by the browsers (b.start specs), 'server' = legacy streaming
      combatMode: this.clientCombat ? 'client' : 'server',
      // server-run combat: a browser may run its own normal / 联防 fields as local display replicas (g.sim, localReplica.js)
      localReplica: !this.clientCombat && !!this.localReplica,
      // pause (a passed match control, matchControl.js + pause.js): the battle, its field clock and every deadline
      // are frozen while true
      paused: !!this.paused,
      // the playback speed the battle runs at (matchControl.js): 1× the base, 2× the fast-forward, 60× the 跳过.
      // A passed speed change recomputes every end time from the game seconds still left (setGameSpeed)
      speed: this.gameSpeed,
      // restored from the checkpoint of this round's prep end (server/match/snapshot.js): its battle is fought again
      ...(this.replayRound && this.phase === PHASE.PREP && this.round === this.replayRound ? { replayRound: this.replayRound } : {}),
      revival: {
        enabled: this.revivalEnabled,
        cost: REVIVAL_COST,
        minDonorLp: REVIVAL_MIN_DONOR_LP,
        windowOpen: revivalOpen,
        deadline: revivalOpen ? this._revival.deadline : 0,
        matchId: this.battlePrefix,
        round: this.round,
        eligible: revivalOpen ? this.order.filter((ps) => this.revivalDonorEligible(ps)).map((ps) => ps.playerId) : [],
      },
      players: this.order.map((ps) => ({
        playerId: ps.playerId,
        seat: ps.seat,
        // 2V2 ('versus'): the team this player fights for — present only in a versus match (the client groups the team
        // panel by it); 'solo' / 'coop' rows keep their exact shape
        ...(ps.team != null ? { team: ps.team } : {}),
        name: ps.name,
        avatar: ps.avatar,
        isBot: ps.isBot,
        ...(Number.isInteger(ps.aiTakeoverRound) ? { aiTakeoverRound: ps.aiTakeoverRound } : {}),
        connected: ps.isBot || (ps.connected && !ps.left),
        alive: ps.alive,
        left: ps.left,
        revived: ps.revived,
        pendingDeath: ps.pendingDeath,
        revivalUnavailableReason: ps.revivalUnavailableReason,
        // 2V2: the row carries the TEAM's shared HP pool (both teammates show the same number; the internal ps.lp is
        // only a split of it); solo/coop keep their own LP.
        lp: this.teamLps ? Math.max(0, this._teamLpOf(ps.team)) : Math.max(0, ps.lp),
        // 商人「坎诺特」: the player's banked 赏金 (never gold — only a prep withdrawal turns it into funds) and the
        // round's withdrawal rate; a hidden opponent row is a stub (messaging.js _teamPublicView), so no leak.
        ...(this.huntMode ? { bank: Math.max(0, Math.trunc(Number(ps.bountyBank) || 0)), rate: this.merchantRate() } : {}),
        // 干员皮肤 (docs/SKINS.md): PUBLIC on purpose — this is how a teammate sees your skin, and the reason the
        // renderer reads the skin off the unit rather than off the local player. Omitted when empty, which is the normal
        // case: the appearance comes from a cosmetic plugin each player switches on for themself, so most have none.
        ...(Object.keys(ps.skins).length ? { skins: ps.skins } : {}),
        bandId: ps.bandId,
        // the core bond the player announced it means to build (g.bondPlan; display only, kept the whole match), else null
        bondPlan: ps.bondPlan ?? null,
        shopLevel: ps.shop.level,
        boardCount: ps.deployCount,
        ready: this.phase === PHASE.INFO_CHECK ? ps.infoReady : this.phase === PHASE.CUSTOM_CHECK ? ps.diyBring != null : ps.ready,
        // the strip of a teammate watching this player (DESIGN §20.15): every bond with members, layers or an active tier
        // (= the player's own m.private list without thresholds / countsHand — the client reads those from bonds.json),
        // normal-battle gains included as the authority retains them live (PlayerState.bondsView); [] once eliminated —
        // nobody can watch an eliminated player (g.watch refuses them, they have no field) and the result screen reads
        // m.result's own bonds, so their layers would only cost every m.public bytes for the rest of the match
        // (the mode-off bonds with members included, `off: true`, as in m.private — bondsMeta.offBondCounts).
        // A 规程 replacement adds `effectId` and, when that bond has no members yet, a zero row the strip does not draw.
        bonds: ps.alive || ps.pendingDeath ? bondList(this.gd, ps.bondsView(), { tempLayers: ps.tempLayers, off: offBondCounts(ps.gd || this.gd, ps), effectOverrides: commandBondOverrides(ps) }) : [],
        fieldId: this.fieldOf(ps),
        status: this.statusOf(ps),
        autoplay: ps.autoplay,
        // the AI plays the seat because it stayed offline (MatchPlatform._checkOffline): a 投票移出 target (kickVote.js)
        ...(ps.offlineAutoplay && ps.autoplay && !ps.connected ? { offlineTakeover: true } : {}),
        // the LP this round's own battle will cost at settlement so far (COMBAT / 联防 only, omitted when 0)
        ...this._pendingLpView(ps),
        // the briefing's 核心盟约 call (INFO_CHECK and BAND_DRAFT — the draft order shows it —, omitted while none;
        // server/match/bondCall.js)
        ...(this.phase === PHASE.INFO_CHECK || this.phase === PHASE.BAND_DRAFT ? bondCallView(ps) : {}),
        // the avatar's 完美连胜 / 领袖伤害 badges (omitted below their first level)
        ...this._avatarView(ps),
      })),
      fields: this.fields.map((f) => {
        const v = { fieldId: f.fieldId, kind: f.kind, players: f.players.slice(), live: !!f.live };
        if (this.phase === PHASE.UNITE && this._uniteRelay) v.battleId = f.battleId || f.spec?.battleId || f.battle?.opts?.battleId;
        const pr = this._fieldProgress(f);
        if (pr) v.progress = pr;
        return v;
      }),
    };
    // Full public snapshots replace the previous state. Omit inactive protection fields from the normal hot path;
    // their absence in the recovery snapshot also clears the client's frozen state.
    if (this.emergencyFrozen) {
      v.emergencyFrozen = true;
      v.emergencyFrozenAt = this.emergencyFrozenAt;
      v.emergencyReason = this.emergencyReason;
    }
    if (this.offers.length) v.offers = this.offerViews();
    if (this.teamLp != null) v.teamLp = Math.max(0, Math.round(this.teamLp));
    // 2V2: every team's SHARED HP pool (the number both teammates' rows show) — versus only
    if (this.teamLps) {
      v.teamLps = {};
      for (const t of this.matchTeamIds()) v.teamLps[t] = Math.max(0, Math.round(this._teamLpOf(t)));
    }
    // 最终攻势 / 隐秘核心: when the overtime drain starts (ms epoch; `deadline` is the level's 120 s countdown)
    if ((this.phase === PHASE.FINAL_ASSAULT || this.phase === PHASE.HIDDEN_CORE) && this.overtimeAt) v.overtimeAt = this.overtimeAt;
    if (this.isVersus && this.bossPools) {
      // 2V2: one boss HP per team (the scalar bossHp is null); the client shows its own team's entry
      v.bossHpTeams = {};
      for (const t of this._teamIds()) {
        const pool = this._poolOf(t);
        v.bossHpTeams[t] = { hp: Math.max(0, Math.round(pool.hp)), max: Math.round(pool.maxHp) };
      }
    } else if (this.bossPool) {
      v.bossHp = { hp: Math.max(0, Math.round(this.bossPool.hp)), max: Math.round(this.bossPool.maxHp) };
      // the leader ranking's top 3 while the pool runs, every version (§37.149; 规程 only from §37.124)
      if (this.bossPool.ops) v.leaderTop = this._leaderTopView();
    }
    // 2V2: the drawn round where the Competition starts (R4/R5/R6; m.public.contestStartRound)
    if (this.contestStartRound != null) v.contestStartRound = this.contestStartRound;
    // 2V2 事件期: who gave whom and which entry number — public by design (the cost entries affect the economy)
    {
      const ev = this.eventView();
      if (ev) v.event = ev;
    }
    if (this.phase === PHASE.CUSTOM_CHECK && this.gd.diyBringLimits) {
      const picks = {};
      for (const ps of this.order) picks[ps.playerId] = ps.diyBring != null ? [...ps.diyBring] : null;
      v.diyCheck = { limits: this.gd.diyBringLimits, picks, untimed: !!this.soloUntimed };
    }
    if (this.phase === PHASE.BAND_DRAFT && this.draft) {
      const d = this.draft;
      // the fixed pool groups (MatchPhases.makeDraftGroups): one page and one countdown per group; `order` / `turn` /
      // `skipsLeft` / `turnDeadline` keep reading the first group (installDraftFacade) for single-pool clients
      v.draft = {
        ...(d.groups ? {
          id: d.id,
          groups: d.groups.map((g) => ({
            id: g.id, playerIds: g.playerIds.slice(), order: g.order.slice(),
            turn: g.done ? null : g.order[g.idx] ?? null, picks: { ...g.picks }, skipsLeft: { ...g.skipsLeft },
            turnDeadline: g.turnDeadline || 0, turnSeconds: g.turnSeconds || 0, untimed: !!g.untimed, done: !!g.done,
          })),
        } : {}),
        // turnSeconds: the length of a turn (the countdown gauge's total; 0 when untimed) — deadline = turnDeadline
        order: d.order.slice(), turn: this.draftTurn(), picks: { ...d.picks }, skipsLeft: { ...d.skipsLeft }, turnDeadline: d.turnDeadline || 0,
        turnSeconds: d.untimed ? 0 : (d.groups ? (d.groups[0]?.turnSeconds || this.bandTurnMs() / 1000) : this.bandTurnMs() / 1000), untimed: !!d.untimed,
        ...(this.capacityExperiment ? { allowRepeat: true } : {}),
        // every seat picks at once (MatchPhases.concurrentDraft): `turn` is null, the countdown is the step's
        ...(d.concurrent ? { concurrent: true } : {}),
        // room.setBotBand: the designated strategies still held for their AI seats (bandId → playerId; present only
        // when the match has a designation and repeats are not allowed)
        ...(this.botBands?.size && !this.capacityExperiment ? { reserved: this.reservedBands() } : {}),
      };
    }
    if (this.phase === PHASE.SP_DRAFT && this.sp) {
      // 2V2: m.public carries ONLY the viewer's team's draw (spViewFor, filled per team by messaging.js
      // _teamPublicView) — the opponent's cards, order and picks never leave the server.
      if (!this.isVersus) v.sp = this.spViewFor(0);
    }
    if (!this.isVersus && this.phase === PHASE.SP_DRAFT && this.sp) {
      const s = this.sp;
      v.sp = {
        ...(s.groups?.length ? {
          id: s.id,
          groups: s.groups.map((g) => ({
            id: g.id, playerIds: g.playerIds.slice(), order: g.order.slice(),
            family: g.family, name: g.name, desc: g.desc, eventId: g.eventId,
            // the group's own stock decides soldOut (SiderLock 分组卡池): each fixed group has its own equipment page
            cards: g.cards.map((c) => ({ ...cardView(c),
              soldOut: c.kind === 'item' && !this.itemPoolFor(g.playerIds[0]).canGain(c.id) })),
            turn: g.done ? null : g.order[g.idx] ?? null,
            picks: { ...g.picks }, taken: { ...g.taken }, turnDeadline: g.turnDeadline || 0, turnSeconds: g.turnSeconds || 0,
            untimed: !!g.untimed, done: !!g.done,
          })),
        } : {}),
        family: s.family, name: s.name, desc: s.desc, eventId: s.eventId,
        // an item card's stock is the picking seat's (its chess-pool group's: Match itemPoolFor); a concurrent draft has
        // no picking seat: soldOut = no alive seat's stock holds it (each seat's own: m.private spBlocked)
        cards: s.cards.map(c => ({ ...cardView(c), soldOut: c.kind === 'item' && !this.spItemAvailable(c.id, this.spTurn()) })), order: s.order.slice(),
        turn: this.spTurn(), picks: { ...s.picks }, taken: { ...s.taken }, untimed: !!s.untimed,
        turnDeadline: s.turnDeadline || 0, turnSeconds: s.turnSeconds || 0,
        ...(this.capacityExperiment ? { allowRepeat: true } : {}),
        ...(s.concurrent ? { concurrent: true } : {}),
      };
    }
    if (this.phase === PHASE.UNITE && this.unitePlan) {
      v.unite = { helpers: this.unitePlan.helpers.map((p) => p.playerId), leakers: this.unitePlan.leakers.map((p) => p.playerId),
        ...(this.capacityExperiment ? { timeLimit: this.unitePlan.timeLimit, totalBudget: this.unitePlan.totalBudget,
          remainingBudget: this.unitePlan.remainingBudget, gameSpeed: this.unitePlan.gameSpeed } : {}) };
      if (this.unitePlan.roundsMax != null && !this.unitePlan.uniteRound) {
        // Optional multi-wave 联防 (uniteWaves.js, SiderLock port): the running wave and the fixed wave count.
        v.unite.round = this.unitePlan.round;
        v.unite.roundsMax = this.unitePlan.roundsMax;
        v.unite.skipVote = this.uniteSkipVoteView();
      }
      if (this._uniteRelay) {
        v.uniteRound = this.unitePlan.uniteRound;
        v.uniteRounds = this.unitePlan.uniteRound === 2
          || this._uniteBudget?.allocations.length === 2 && uniteRelayHelpers(this, this.unitePlan).length ? 2 : 1;
        v.unite.battleId = v.fields[0]?.battleId;
        v.unite.rounds = this._uniteRelay.rounds.map((r) => ({ ...r.view, helpers: r.view.helpers.slice() }));
      }
    }
    // SETTLE after a 联防: its outcome as data (settle.js uniteResultView; GitHub #235, PR #112) — { through, helpers,
    // leakers, losses: { playerId: the LP settlement charged this round } } — the client's result box reads the viewer's
    // own charge from it; absent when no 联防 resolved (the client then shows the round's own battle result)
    if (this.phase === PHASE.SETTLE && this.uniteResultView) {
      const ur = this.uniteResultView;
      v.uniteResult = { through: ur.through, helpers: ur.helpers.slice(), leakers: ur.leakers.slice(), losses: { ...ur.losses } };
      if (ur.rounds) v.uniteResult.rounds = ur.rounds.map((r) => ({ ...r, helpers: r.helpers.slice() }));
    }
    // Test match (DESIGN §34.8). Omitted entirely when the flag is off, so a normal m.public stays identical.
    if (this.test === true) {
      v.test = true;
      v.testActions = this.testActions | 0;
      v.testTimers = this.testTimers !== false;
      const log = Array.isArray(this.testLog) ? this.testLog : [];
      v.testLog = log.slice(-TEST_PUBLIC_LOG).map((e) => ({
        seq: e.seq, playerId: e.playerId, cmd: e.cmd, args: e.args,
        // The stored row keeps the scheduler epoch. The dock clock is time since this match started.
        at: auditClock(e.at, this.startedAt),
        ok: e.ok === true,
        ...(e.code ? { code: e.code } : {}),
        ...(e.detail ? { detail: e.detail } : {}),
      }));
    }
    return v;
  }

  /**
   * m.public.sp as ONE team sees it (2V2), or the whole shared draw in solo/co-op:
   *   * `cards` — the viewer's team's own draw only, with their original indexes (a pick sent back to `g.choice` maps to
   *     the right card: the client keeps a card's `idx` when the server set one);
   *   * `order` / `picks` / `taken` — that team's own members only;
   *   * `turn` — the team's current picker, null while the OTHER team decides, with `waiting` saying so.
   * The opponent's pool is therefore never published (messaging.js _teamPublicView installs this per team).
   * @param {number} team
   */
  spViewFor(team) {
    const s = this.sp;
    if (!s) return null;
    const itemPoolOf = (t) => (this.poolGroups ? this.poolGroups.find((g) => g.id === t + 1)?.itemPool : null) || this.itemPool;
    const cardsOf = (list, t) => list.map((c) => {
      const v = cardView(c); // cardView copies only the public fields, so the pool tag stays server-side
      v.soldOut = c.kind === 'item' && !(itemPoolOf(t)?.canGain(c.id) ?? true);
      return v;
    });
    const infoOf = (t) => (s.teams && s.teams.get(t)) || {};
    if (!this.isVersus) {
      const info = infoOf(0);
      return {
        family: info.family ?? null, name: info.name ?? null, desc: info.desc ?? null, eventId: info.eventId ?? null,
        cards: cardsOf(s.cards, 0), order: s.order.slice(), turn: this.spTurn(), waiting: false,
        picks: { ...s.picks }, taken: { ...s.taken }, untimed: !!s.untimed, versus: false,
        turnSeconds: Number(s.turnSeconds) || 0,
      };
    }
    const info = infoOf(team);
    const cards = s.cards.filter((c) => c.poolTeam === team);
    const own = new Set(cards.map((c) => c.idx));
    const picks = {};
    for (const [pid, idx] of Object.entries(s.picks)) if (own.has(idx)) picks[pid] = idx;
    const taken = {};
    for (const [idx, pid] of Object.entries(s.taken)) if (own.has(Number(idx))) taken[idx] = pid;
    const curPid = this.spTurn();
    const curTeam = curPid ? this.teamIdOf(this.players.get(curPid)) : null;
    return {
      family: info.family ?? null, name: info.name ?? null, desc: info.desc ?? null, eventId: info.eventId ?? null,
      cards: cardsOf(cards, team),
      order: s.order.filter((pid) => this.teamIdOf(this.players.get(pid)) === team),
      turn: curTeam === team ? curPid : null,
      waiting: !!curPid && curTeam !== team,
      picks, taken, untimed: !!s.untimed, versus: true,
      turnSeconds: Number(s.turnSeconds) || 0,
    };
  }

  /**
   * 「同盟盟约速查」浮窗：玩家棋盘上的棋子，精简——只含缩略图要画的棋子 id（座位场上记录的 char id，
   * 使 补位 / 自选 槽位显示它实际出战的干员）、精英位，和它身上装备的种类标记 `eq`（按装备顺序，0 = 普通装备，
   * 1 = 二合一的进阶装备；官方在头像上方画白条 / 黄条，owner 2026-11-30）——只有这两种标记，不发装备 id。
   * 召唤物不是干员，排除；手牌、暂存、召唤物与坐标同样排除。这份名单发给两处：自己的座位在 m.private 的 boardOps 里，其余座位经 peek 通道
   * （MatchPeek._peekOps → m.peek）发给除本人外的每个座位（观战席除外）。完整的棋盘仍只在 m.private
   * 与侦察 / 战场视图里。
   */
  _boardOps(ps) {
    const ops = [];
    // 等待救援的座位仍算存活（实验性救援：`alive` 已是 false，但没人救才会最终判死），名单保留到判死为止。
    if (!ps || (ps.alive === false && !ps.pendingDeath)) return ops;
    const gd = ps.gd || this.gd;
    const fused = typeof gd.fusedItemIds === 'function' ? gd.fusedItemIds() : null;
    for (const { piece } of boardOrder(ps.board)) {
      if (piece.kind !== 'chess') continue;
      const rec = ps.fieldRecord(gd.chess(piece.id));
      const eq = (Array.isArray(piece.items) ? piece.items : []).map((it) => (fused && it && fused.has(it.id) ? 1 : 0));
      ops.push({
        id: (rec && rec.charId) || piece.id,
        ...(rec && rec.isGolden ? { golden: 1 } : {}),
        ...(eq.length ? { eq } : {}),
      });
    }
    return ops;
  }

  /**
   * m.public.fields[].progress: { killed, resolved, total, done } (teammates' waiting UI). `resolved` is the HUD
   * capsule's numerator — the field's own scheduled enemies knocked out or leaked (Battle.resolved / the reported
   * b.progress `resolved`); it is `null` (never 0) while unknown, so the client's `resolved ?? killed` fallback holds.
   * `total` is the capsule's denominator: only the enemies the round scheduled (runtime splits / summons — boss summons
   * included — are in neither part).
   */
  _fieldProgress(f) {
    if (!f) return null;
    if (!f.cc) {
      const b = f.battle;
      if (!b) return null;
      const total = Number(b.total) || 0;
      return { killed: Number(b.killed) || 0, resolved: finiteOrNull(b.resolved, total), total, done: !f.live };
    }
    if (f.done && f.result) {
      let killed = 0, total = 0, own = 0, ownKnown = true;
      for (const pp of Object.values(f.result.perPlayer || {})) {
        killed += Number(pp && pp.killed) || 0;
        total += Number(pp && pp.total) || 0;
        if (Number.isFinite(pp && pp.resolved)) own += Number(pp.resolved); else ownKnown = false;
      }
      // the FIELD's numerator (the validated client result / Battle.result(): what the capsule showed) — not the sum of the
      // players' own: an enemy that spawns on one half and leaks on the other (a 联防 lane, the boss pair's crossing routes)
      // is billed to one player's `total` and to the other's leak, so their own min(total, …) clamp it to 0
      let resolved = finiteOrNull(f.result.resolved, total);
      if (resolved == null && ownKnown) resolved = Math.min(total, own);
      if (f.result.synthetic) { killed = f.progress.killed; total = f.progress.total; resolved = finiteOrNull(f.progress.resolved, total); }
      return { killed, resolved, total, done: true };
    }
    if (f.mode === 'server' && f.timeline) {
      // a server-run / bot field: no authority ever sends a b.progress, so the capsule reads the battle's own counters —
      // the timeline sample carries `resolved` (Battle.resolved: knocked out + leaked among the field's own enemies),
      // never the report-driven `progress.leaks`, which would leave such a field at 0 forever
      const [, killed, total, resolved] = timelineAt(f.timeline, this._fieldElapsed(f));
      return { killed, resolved: finiteOrNull(resolved, total), total, done: false };
    }
    const total = f.progress.total;
    return { killed: f.progress.killed, resolved: finiteOrNull(f.progress.resolved, total), total, done: false };
  }

  /**
   * LP a player's own battle of this normal round will cost at settlement so far — settle()'s min(lpCapPerRound,
   * counted leaks) — for the teammates' live LP (m.public players[].pendingLp, user playtest #3 item 2; the own client
   * counts its local battle itself). COMBAT: the recorded result once every field is done, else the field's result, else
   * the authority's b.progress leaks (a server-run field reports none before its result is released); 联防: a leaker's
   * enemies still standing on the 联防 field (_uniteLeft, uncapped in `uniteLeft`, user playtest #6 item 7), anyone
   * else's own battle count (0: they were perfect). Omitted when 0 and in every other phase (boss rounds charge the
   * merged team LP live).
   * @returns {{ pendingLp?: number, uniteLeft?: number }}
   */
  _pendingLpView(ps) {
    if (!ps || !ps.alive || (this.phase !== PHASE.COMBAT && this.phase !== PHASE.UNITE)) return {};
    const counted = (r) => (r && Array.isArray(r.leaked) ? r.leaked.filter((l) => l && l.counted !== false).length : 0);
    // 联防: a leaker's enemies still standing on the 联防 field (uncapped), the loss capped like settle()
    const left = this._uniteLeft(ps);
    if (left != null) {
      const loss = Math.min(this.gd.lpCapPerRound, left);
      return loss > 0 ? { uniteLeft: left, pendingLp: loss } : { uniteLeft: left };
    }
    let n = 0;
    if (this.lastResults.has(ps.playerId)) n = counted(this.lastResults.get(ps.playerId));
    else if (this.phase === PHASE.COMBAT) {
      const f = this.fields.find((x) => x && x.kind === 'normal' && Array.isArray(x.players) && x.players.includes(ps.playerId));
      if (f && f.cc) n = f.done && f.result ? counted(f.result.perPlayer && f.result.perPlayer[ps.playerId]) : Number(f.progress && f.progress.leaks) || 0;
      else if (f?.remote) n = f.battle.progress?.leaks || 0;
      else if (f && f.battle) { try { n = battleProgress(f.battle).leaks; } catch { n = 0; } }
    }
    const loss = Math.min(this.gd.lpCapPerRound, Math.max(0, Math.trunc(Number(n) || 0)));
    return loss > 0 ? { pendingLp: loss } : {};
  }

  /**
   * The avatar's status badges (§37.148), every version: `winStreak` (the rounds in a row settled without an LP loss) and
   * `winStreakLevel` once that streak reaches the first of gd.winStreakThresholds (规程 [3, 5] → levels 1–2);
   * `bossDamageLevel` while a leader pool runs (最终攻势 / 隐秘核心) and the player's share of it reaches the first of
   * gd.bossDamageThresholds (20 / 50 / 80 % → 1–3, the BOSS_HIT tickers' steps). Alive players only; omitted below.
   * @returns {{ winStreak?: number, winStreakLevel?: number, bossDamageLevel?: number }}
   */
  _avatarView(ps) {
    if (!ps || !ps.alive) return {};
    const out = {};
    const streak = Math.max(0, Math.trunc(Number(ps.stats.perfectStreak) || 0));
    const streakLevel = levelOf(streak, this.gd.winStreakThresholds);
    if (streakLevel) { out.winStreak = streak; out.winStreakLevel = streakLevel; }
    const pool = this.bossPool;
    if (pool && pool.maxHp > 0 && pool.byPlayer) {
      const damageLevel = levelOf((Number(pool.byPlayer.get(ps.playerId)) || 0) / pool.maxHp, this.gd.bossDamageThresholds);
      if (damageLevel) out.bossDamageLevel = damageLevel;
    }
    return out;
  }

  /** nextEnemies preview for m.private. */
  nextEnemiesFor(ps) {
    if (!ps.alive) return [];
    if (this.bossWaves) {
      const g = this.bossGroupOf(ps);
      if (!g) return [];
      return previewOf([...g.wave.spawns, ...bountySpawns(this.gd, this.round, g.wave, ps.bounties, ps.playerId, { solo: this.isSolo, side: g.side })]);
    }
    if (!this.wave) return [];
    const bounty = bountySpawns(this.gd, this.round, this.wave, ps.bounties, ps.playerId, { solo: this.isSolo });
    // 2V2 事件期: the round's monster card + 强力属性 subset (the preview's counts/flags must match the battle)
    // 同盟狩猎: the system's prey is appended last, exactly as _normalOpts inserts it
    let list = this.foeWaveSpawns([...this.wave.spawns, ...bounty]);
    if (this.coopHuntActive()) list = this.applyCoopHunt(list, ps);
    return previewOf(list);
  }

  /** A 自选 piece's pick (like the sim's UnitInfo.diy): a scout's card composes the operator from it (shared/diy.js). */
  _diyInfo(ps, piece) {
    const p = piece.kind === 'chess' && typeof ps.diyPickOf === 'function' ? ps.diyPickOf(piece.id) : null;
    return p ? { charId: p.charId, skillIndex: p.skillIndex, uniEquipId: p.uniEquipId } : undefined;
  }

  /** The 外勤医疗 reserve medic already standing on each player's field in preparation. Touch replaces it only at
   * battleStart, so the prep view always uses the reserve medic, regardless of the current elite count. The stage's
   * normal-board slot is transformed to the correct half of a boss field by _onBossHalf / the client prep camera. */
  prepMapChars(ps) {
    if (!ps?.alive || this.phase !== PHASE.PREP) return [];
    const out = [];
    if (this.teamMedicGranted(ps)) {
      const id = 'char_605_cmedic';
      const slot = this.stage?.mapChars?.find((m) => m?.key === id && Array.isArray(m.pos) && m.pos[0] >= 9 && m.pos[0] <= 12
        && m.pos[1] >= 0 && m.pos[1] <= 10 && !/multi_only/.test(String(m.alias)));
      const rec = this.gd.token(id);
      if (slot && rec) {
        const dir = slot.dir || 'RIGHT';
        out.push({
          id: -ps.seat - 1, uid: -ps.seat - 1, kind: 'token', side: 'ally', ownerId: ps.playerId, defId: id,
          area: 'board', name: rec.name || id, tier: 1, golden: false,
          spine: rec.assets?.spine || id, avatar: rec.assets?.avatar || id,
          x: slot.pos[1], y: slot.pos[0], dir, facing: dir === 'LEFT' ? -1 : 1, maxHp: rec.stats?.maxHp || 1,
        });
      }
    }
    // “模拟宝藏” stands on its board tile until an enemy touches it. Same read-only prep unit as the medic.
    for (const mark of ps.commandMarks || []) {
      if (!mark || mark.enemyId !== 'enemy_9038_achest' || !Number.isInteger(mark.id)) continue;
      if (!(mark.persistent || mark.round === this.round)) continue;
      if (!Number.isInteger(mark.row) || !Number.isInteger(mark.col)) continue;
      const rec = this.gd.enemy(mark.enemyId);
      const uid = -(mark.id + 16);
      out.push({
        id: uid, uid, kind: 'enemy', side: 'ally', ownerId: ps.playerId, defId: mark.enemyId,
        area: 'board', name: rec?.name || mark.enemyId, tier: 1, golden: false,
        spine: rec?.spine || mark.enemyId, avatar: rec?.iconId || rec?.spine || mark.enemyId,
        x: mark.col, y: mark.row, dir: 'RIGHT', facing: 1, maxHp: rec?.stats?.maxHp > 0 ? rec.stats.maxHp : 100,
      });
    }
    return out;
  }

  /** UnitInfo of a player's board pieces on their (board) tiles — a prep scout's board, the boss partner's (bossMateView).
   *  `area: 'board'` (a bench unit says 'hand' / 'temp': prepFieldMeta). */
  _prepBoardUnits(ps) {
    const units = this.prepMapChars(ps);
    // the player's own view of the data (0.2.0 自选编队: its slotted DIY slots are its operators — player/diy.js)
    const gd = ps.gd || this.gd;
    for (const { r, c, piece } of boardOrder(ps.board)) {
      const chess = piece.kind === 'token' ? null : gd.chess(piece.id);
      // 0.2.0 补位: a chess this player fields as its stand-in is deployed with the stand-in's body — name, art, max HP,
      // skill, like the sim's UnitInfo (`standInFor` = the replaced operator's charId)
      const rec = piece.kind === 'token' ? gd.token(piece.id) : ps.fieldRecord(chess);
      const assets = (rec && rec.assets) || {};
      // DESIGN §16: the skill / module THIS player's operator fights with (the scout's detail card shows it, like the
      // sim's UnitInfo in a shared field); moduleId only for an elite; 0.2.2 its potential (below 6) and 练度
      const lo = piece.kind === 'chess' && chess ? ps.loadoutFor(chess) : null;
      const diy = this._diyInfo(ps, piece);
      units.push({
        id: piece.uid, uid: piece.uid, kind: piece.kind === 'token' ? 'token' : 'op', side: 'ally', ownerId: ps.playerId, defId: piece.id,
        area: 'board',
        name: rec ? rec.name : piece.id, tier: rec && Number.isInteger(rec.tier) ? rec.tier : 1, golden: !!(rec && rec.isGolden),
        spine: assets.spine || (rec && rec.charId) || piece.id, avatar: assets.avatar || (rec && rec.charId) || piece.id,
        x: c, y: r, dir: pieceDir(piece), facing: pieceDir(piece) === 'LEFT' ? -1 : 1, maxHp: rec && rec.stats && Number.isFinite(rec.stats.maxHp) ? rec.stats.maxHp : 1,
        skillIndex: lo && Number.isInteger(lo.skillIndex) ? lo.skillIndex : undefined,
        moduleId: lo && typeof lo.moduleId === 'string' ? lo.moduleId : undefined,
        // the equipped items (like the sim's UnitInfo): a 变形同构体 wearer shows as a member of the bond it grants
        items: piece.kind === 'chess' && Array.isArray(piece.items) && piece.items.length ? piece.items.map((it) => it.id) : undefined,
        itemProgress: equippedItemProgress(ps, piece),
        garrisonTags: garrisonShowTags(ps, piece),
        showTag: piece.kind === 'item' ? itemShowTags(ps, piece) : undefined,
        progress: piece.kind === 'item' ? itemProgress(ps, piece) : undefined,
        standInFor: rec && rec.standInFor ? rec.standInFor : undefined,
        diy,
        // 皮肤 (docs/SKINS.md): built per player (the owner of the scouted board), so a teammate's piece shows THEIR
        // appearance; a 自选 slot fights as its pick's operator, which is the key it wears too. A summon wears its
        // owner's outfit (tokenSkin) — one token id can look different for two owners (official tokenSkinMap).
        skin: (piece.kind === 'token' ? ps.tokenSkin(piece) : ps.skinFor(rec, diy ? diy.charId : null)) || undefined,
        ...cultivationInfo(lo),
      });
    }
    return units;
  }

  /**
   * A boss round's prep (最终攻势 / 隐秘核心: the pairing planned, no field up yet): the other player of `ps`'s pair as
   * { mate: PlayerState, side: its half 'L' | 'R' }, else null (a lone player, any other phase).
   */
  _bossMateOf(ps) {
    if (!ps || !this.bossWaves || this.fields.length) return null;
    const g = this.bossGroupOf(ps);
    const pid = g && g.players.length > 1 ? g.players.find((x) => x !== ps.playerId) : null;
    const mate = pid ? this.players.get(pid) : null;
    return mate ? { mate, side: g.side === 'R' ? 'L' : 'R' } : null;
  }

  /**
   * m.private `bossMate` (community report of 2026-10-06, item 51): in a boss round's prep the partner's board on its
   * half of the boss field, as the battle will place it (bossFieldPlacement: the right half mirrored, RIGHT ↔ LEFT) — the
   * own prep view draws it beside the own half, read-only, as the official prep shows both players of a pair together
   * (the official client knows every board: ChangePositionDn { boardStatus }, research 09). Null otherwise.
   * @returns {{ playerId: string, side: 'L'|'R', units: object[] } | null}
   */
  bossMateView(ps) {
    const m = ps && ps.alive ? this._bossMateOf(ps) : null;
    if (!m) return null;
    return { playerId: m.mate.playerId, side: m.side, units: this._prepBoardUnits(m.mate).map((u) => this._onBossHalf(u, m.side)) };
  }

  /** UnitInfo list of a player's board and hand (prep scouting): board pieces on their tiles, held pieces on the
   *   hand row (row 7) — the scout renders like the own prep bench. */
  prepFieldMeta(ps) {
    const units = this._prepBoardUnits(ps);
    const gd = ps.gd || this.gd;
    // the hand (整备区) and the 临时整备区 scout exactly like the own prep bench renders them: pieces as units on
    // their rows (hand row 7, col = hand slot; temp row 8, cols 4..8 = temp slots; no dir — bench pieces face right),
    // items included (the client draws their floating plates). PRTS 帮助 counts the temp area with the hand (review of
    // PR #129). Part of the meta for every watcher alike — the spectator seat's copy equals a teammate's
    // (test/match/spectator.test.js). User playtest #2 item 1 (GitHub #44).
    // (a held chess the player fields as its stand-in is the stand-in there too — name, art, max HP — and carries
    // `standInFor`, like a board piece: the owner's recall of the official mode, 2026-10-06, the hand shows the stand-in)
    // Each unit says where it waits (`area` 'hand' | 'temp'; a board unit 'board'): the bond popup of a watched player
    // counts it like the player's own (ui/watchBonds.js ownerBoard — a hand operator is owned and counts for 投资人 远见
    // 奇迹, a temp one counts for nothing; GitHub #385, PR #387). The tag survives the boss-half remap (_onBossHalf), the
    // row does not.
    const benchUnit = (piece, i, y, area) => {
      const rec = piece.kind === 'item' ? gd.item(piece.id) : piece.kind === 'token' ? gd.token(piece.id) : gd.chess(piece.id);
      const standIn = piece.kind === 'chess' && rec && ps.fieldsStandIn(rec) ? this.gd.standIn(rec.chessId) : null;
      const body = standIn || rec;
      const assets = (body && body.assets) || {};
      const lo = piece.kind === 'chess' && rec ? ps.loadoutFor(rec) : null;
      const diy = this._diyInfo(ps, piece);
      units.push({
        id: piece.uid, uid: piece.uid, kind: piece.kind === 'token' ? 'token' : piece.kind === 'item' ? 'item' : 'op',
        side: 'ally', ownerId: ps.playerId, defId: piece.id, area,
        name: body ? body.name : piece.id, tier: rec && Number.isInteger(rec.tier) ? rec.tier : 1, golden: !!(rec && rec.isGolden),
        spine: assets.spine || (body && body.charId) || piece.id, avatar: assets.avatar || (body && body.charId) || piece.id,
        x: i, y, maxHp: body && body.stats && Number.isFinite(body.stats.maxHp) ? body.stats.maxHp : 1,
        skillIndex: lo && Number.isInteger(lo.skillIndex) ? lo.skillIndex : undefined,
        moduleId: lo && typeof lo.moduleId === 'string' ? lo.moduleId : undefined,
        items: piece.kind === 'chess' && Array.isArray(piece.items) && piece.items.length ? piece.items.map((it) => it.id) : undefined,
        itemProgress: equippedItemProgress(ps, piece),
        garrisonTags: garrisonShowTags(ps, piece),
        showTag: piece.kind === 'item' ? itemShowTags(ps, piece) : undefined,
        progress: piece.kind === 'item' ? itemProgress(ps, piece) : undefined,
        standInFor: standIn && standIn.standInFor ? standIn.standInFor : undefined,
        diy,
        // 皮肤 (docs/SKINS.md): the scouted player's own appearance (see the prep view above); a summon follows its owner
        skin: (piece.kind === 'token' ? ps.tokenSkin(piece) : ps.skinFor(rec, diy ? diy.charId : null)) || undefined,
        ...cultivationInfo(lo),
      });
    };
    for (let i = 0; i < ps.hand.length; i++) {
      if (ps.hand[i]) benchUnit(ps.hand[i], i, GEO.HAND_ROW, 'hand');
    }
    for (let i = 0; i < Math.min(ps.temp.length, GEO.TEMP_SIZE); i++) {
      if (ps.temp[i]) benchUnit(ps.temp[i], GEO.TEMP_C0 + i, GEO.TEMP_ROW, 'temp');
    }
    // `nextEnemies`: the scouted player's coming enemies — their preview pen shows on the scouting board too (research 09
    // §2.2 "Teammates"; render/app.js enterBattle({ prep: true, nextEnemies }))
    let nextEnemies = [];
    try { nextEnemies = this.nextEnemiesFor(ps); } catch (e) { this.reportError('nextEnemies', e); }
    // the scouted player's effects column (策略 / 机变 / 悬赏 …), display-ready (user playtest #2: while scouting, the
    // right column shows the watched player's effects, not one's own)
    const meta = { t: 'm.field', fieldId: `n:${ps.playerId}`, kind: 'normal', rect: { ...GEO.NORMAL_RECT }, stageId: this.stageId, units, effects: ps.effectsView(), prep: true, nextEnemies };
    // 最终攻势 / 隐秘核心 prep: the pieces stand on the player's half of the boss field — the scout shows them there (rows
    // − 7, the right half mirrored with RIGHT ↔ LEFT: finalAssault.js bossFieldPlacement, as the own prep view), with the
    // round's leader at its spawn tile (nextEnemies `start`), framed by the boss-field prep camera of the player's side
    // (`side`). Until 0.2.0 an eliminated player or a spectator seat scouting a player then saw the normal board and no
    // leader at all (community report of 2026-10-06, item 55).
    // The pair's other player stands on the other half (item 51: both players of a pair together, as in the battle).
    const g = this.fields.length ? null : this.bossGroupOf(ps);
    if (!g) return meta;
    const mate = this.bossMateView(ps);
    const own = units.map((u) => this._onBossHalf(u, g.side));
    return { ...meta, kind: 'boss', rect: { ...GEO.BOSS_RECT }, side: g.side, units: mate ? [...own, ...mate.units] : own, ...(mate ? { mate: { playerId: mate.playerId, side: mate.side } } : {}) };
  }

  /** A prep UnitInfo (board, bench or temp row) placed on side 'L' | 'R' of the boss field (bossFieldPlacement). */
  _onBossHalf(u, side) {
    const p = bossFieldPlacement(side, u.y, u.x, u.dir || 'RIGHT');
    const v = { ...u, x: p.col, y: p.row };
    // a board piece keeps facing the same way relative to the leader (mirrored on the right half); a bench piece has no
    // stored facing (it faces right, as the own prep bench draws it)
    if (u.dir) { v.dir = p.dir; v.facing = p.dir === 'LEFT' ? -1 : 1; }
    return v;
  }
}
