// server/match/match/infra.js — Match methods: infrastructure — error isolation (guard, reportError), timers tracked
// for dispose (later, cancel, scaled) and the phase deadline (setDeadline), soloUntimed, uids, the player lists
// (alivePlayers, humans), a seat's bot strategy (botFor), the bonds this match's pool holds (bondInPool, bondLive), a
// player's boss-round group, deploy field and deploy map, and the guarded meta dispatch (dispatch, dispatchItem →
// effectsMeta.js EffectDispatcher).
// Installed on Match.prototype by server/match/Match.js (a method container: never instantiated; `this` is the match).

import { buildDeployMap } from '../board.js';
import { PHASE, opponentRevealed } from '../../../shared/constants.js';

export class MatchInfra {
  /** Run a callback with error isolation, then flush the views. */
  guard(fn) {
    if (this.disposed) return;
    try { fn(); } catch (e) { this.reportError('guard', e); }
    try { this.flush(); } catch (e) { this.reportError('flush', e); }
  }

  reportError(label, e) {
    this.errorCount++;
    const msg = `${label}: ${e && e.message ? e.message : e}`;
    if (this.errors.length < 50) this.errors.push({ label, message: String(e && e.message ? e.message : e), stack: e && e.stack ? String(e.stack).split('\n').slice(0, 6).join('\n') : null });
    this.log.error?.(`[match ${this.roomCode}] ${msg}`, e && e.stack ? String(e.stack).split('\n').slice(1, 4).join(' | ') : '');
  }

  /** Track asynchronous CPU work; callbacks may mutate state only while their captured owner is still live. */
  _submitWorker(type, payload, { valid, complete, failed, progress, priority = 0, fallback = 'using bounded local slices' }) {
    let input = payload, inner = null, generation = 0, settled = false;
    const release = () => { settled = true; input = null; inner = null; this._workerTasks.delete(handle); };
    const stop = () => {
      generation++;
      if (inner) { this.workerStats.cancelled++; inner.cancel(); inner = null; }
    };
    const handle = {
      type,
      cancel: () => { stop(); release(); },
      suspend: stop,
      resume: () => {
        if (settled || inner || this.offlinePaused || this.disposed || this.ended) return;
        // Initial callers attach the returned handle before their ownership predicate is usable.
        if (generation > 0 && !valid()) { release(); return; }
        const id = ++generation;
        this.workerStats.submitted++;
        inner = this.workerPool.submit(type, input, { priority,
          onProgress: progress ? (out) => {
            if (id === generation && !this.offlinePaused && !this.disposed && !this.ended && valid()) this.guard(() => progress(out));
          } : null });
        inner.promise.then((out) => {
          if (id !== generation) return;
          this.workerStats.completed++;
          release();
          if (!this.disposed && !this.ended && valid()) this.guard(() => complete(out));
        }, (err) => {
          if (id !== generation) return;
          release();
          if (err.code === 'TASK_CANCELLED' || this.disposed || this.ended || !valid()) return;
          const rejected = ['POOL_CLOSED', 'POOL_FULL', 'REHEARSAL_BUSY'].includes(err.code);
          this.workerStats[rejected ? 'rejected' : 'failed']++;
          const now = this.sched.now();
          if (now - this._workerAuditAt >= 10000) {
            this._workerAuditAt = now;
            this.onAudit?.(rejected ? 'worker.rejected' : 'worker.failed', { type, code: err.code || 'UNKNOWN',
              round: this.round, phase: this.phase, load: this.workerPool.load?.() || null, ...this.workerStats });
            this.log.warn?.(`[match ${this.roomCode}] worker ${type}: ${err.message}; ${fallback}`);
          }
          this.guard(() => failed(err));
        });
      },
    };
    this._workerTasks.add(handle);
    handle.resume();
    return handle;
  }

  _cancelWorkerTasks() {
    for (const task of this._workerTasks) task.cancel();
    this._workerTasks.clear();
  }

  /** Schedule a guarded callback (tracked for dispose). */
  later(ms, fn) {
    if (this.disposed) return null;
    let h = null;
    h = this.sched.setTimeout(() => {
      this._timers.delete(h);
      if (this.disposed) return;
      this.guard(fn);
    }, ms);
    if (h) this._timers.add(h);
    return h;
  }

  cancel(h) {
    if (!h) return;
    this.sched.clearTimeout(h);
    this._timers.delete(h);
  }

  /** Real CPU work yields through the shared queue; virtual/custom schedulers retain their timer contract. */
  laterWork(fn) {
    if (!this.sched.setWork) return this.later(0, fn);
    if (this.disposed) return null;
    let h = null;
    h = this.sched.setWork(() => {
      this._timers.delete(h);
      if (!this.disposed) this.guard(fn);
    });
    if (h) this._timers.add(h);
    return h;
  }

  scaled(ms) { return Math.max(0, Math.round(ms * this.timerScale)); }

  /**
   * Set the phase deadline (seconds; null/0 ⇒ untimed) and its timeout callback. `silent`: the timer runs but no
   * deadline is published (m.public.deadline 0 ⇒ no countdown) — the fixed presentation steps of a solo match.
   */
  setDeadline(seconds, fn, { silent = false } = {}) {
    this.cancel(this._phaseTimer);
    this._phaseTimer = null;
    if (this.test === true) { this._testHeld = null; this._testArmed = null; }
    // Test matches can hold the callback (g.test timers off). A normal match never enters this branch:
    // scaling the delay to 0 would fire it at once, and cancelling it without keeping fn would stick
    // a phase whose only advance is this timer (BATTLE_CHECK → startRound). [ASSUMED] re-arm uses the
    // original duration, not the leftover.
    if (this.test === true && this.testTimers === false && seconds > 0 && typeof fn === 'function') {
      this.deadline = 0;
      const held = { seconds, fn, silent: !!silent };
      this._testHeld = held;
      this._testArmed = held;
      return;
    }
    if (!(seconds > 0) || typeof fn !== 'function') {
      this.deadline = 0;
      if (this.test === true) { this._testHeld = null; this._testArmed = null; }
      return;
    }
    const ms = this.scaled(seconds * 1000);
    this.deadline = silent ? 0 : this.sched.gameNow() + ms;
    this._phaseTimer = this.later(ms, () => { this._phaseTimer = null; if (this.test === true) { this._testArmed = null; this._testHeld = null; } fn(); });
    if (this.test === true) this._testArmed = { seconds, fn, silent: !!silent };
  }

  /**
   * Arm one fixed-group draft turn. A test match with timers off holds the expire in `_testDraftHolds`
   * (one slot per group, so parallel drafts can all pause). Single-group test matches still go through
   * setDeadline so the public countdown / g.test advance cover them.
   */
  armDraftTurnTimer(g, ms, expire, { singleGroupHold = false } = {}) {
    if (g && g.timer) { this.cancel(g.timer); g.timer = null; }
    if (g) g._expire = expire;
    if (this.test === true && this.testTimers === false && typeof expire === 'function') {
      if (g) g.turnDeadline = 0;
      this._testDraftHolds.set(String(g?.token ?? g?.id ?? ''), expire);
      return;
    }
    if (singleGroupHold) {
      this.setDeadline(ms / 1000 / (this.timerScale || 1), expire);
      if (g) g.turnDeadline = this.deadline;
      return;
    }
    if (g) {
      g.turnDeadline = this.sched.gameNow() + ms;
      g.timer = this.later(ms, expire);
    } else {
      this.later(ms, expire);
    }
  }

  /** Solo timers (research 01 §843 / 06 §3: 下半 独立模拟 has no time limit on 休整期 / 机变 — "休整期及机变阶段没有时间
   * 限制"; the strategy draft is free too): a solo match publishes a deadline ONLY for its battles. INFO_CHECK waits
   * for 准备就绪 (co-op keeps the official 25 s guard), BAND_DRAFT / SP_DRAFT / PREP are untimed, and the fixed
   * presentation steps (BATTLE_CHECK, ROUND_START, SETTLE) run silently (no countdown). The same holds for any match
   * with a single human (loneHuman: a 同盟 room started alone or with AI teammates only — user playtest #4 item 3):
   * the timers only ever made humans wait on each other; AI seats act at once.
   */
  get soloUntimed() {
    // Maintainer decision: historical solo uses its timer unless 「不限时」 is opted into;
    // the single-human convenience rule still applies to co-op.
    return this.isSolo ? this.gd.config.version?.rules?.soloTimed !== true || this.opts.soloUnlimited === true : this.loneHuman;
  }

  /**
   * A safe point for a checkpoint (server/match/snapshot.js; docs/DEPLOY.md「断点续玩」): the platform's
   * opts.onCheckpoint(match, reason), when it has one, may take it now — synchronously, before anything else changes.
   * Never fails the match.
   */
  _checkpoint(reason) {
    const fn = this.opts?.onCheckpoint;
    if (typeof fn !== 'function' || this.disposed || this.ended) return;
    try { fn(this, reason); } catch (e) { this.reportError('checkpoint', e); }
  }

  nextUid() { return ++this.uidSeq; }

  alivePlayers() { return this.order.filter((p) => p.alive); }

  /** The chess pool a seat draws from: its group's in an expanded room, else the single shared pool. A null or unknown
   * seat in an expanded room is a bug (never silently another group's pool); bond-availability queries use bondInPool. */
  poolFor(player) {
    const id = typeof player === 'string' ? player : player?.playerId;
    // An ordinary room has exactly one pool; an expanded room must resolve the seat, never guess another group's.
    if (!this.playerPools) return this.pool;
    const pool = id == null ? null : this.playerPools.get(id);
    if (pool) return pool;
    throw new TypeError('player card pool required');
  }

  /** The chess pool a team's players draw from (2V2: per team; solo/coop: the single pool). */
  poolOf(team) { return this.pools ? this.pools.get(team) : this.pool; }

  /** The disabled-bond draw of a team (2V2: per team; solo/coop: the single match-wide draw). */
  bansOf(team) {
    if (!this.teamBans) return { drawn: this.disabledBonds, staticOff: this.staticInactiveBonds, banned: this.bannedChess };
    return this.teamBans.get(team) || { drawn: [], staticOff: [], banned: [] };
  }

  /** The strategy that plays a bot-controlled seat: its SP_BOT_STRATEGY_SEATS override, else the match's (#816 P1). */
  botFor(ps) { return this.seatBots[ps.seat] ?? this.bot; }

  /** All acquisition paths share the regulation ban, including named rewards and grants outside the pool. */
  chessExcluded(rec) {
    return this.gd.regulationBondDraw && this.gd.bondsExclude(rec, new Set([...this.disabledBonds, ...this.staticInactiveBonds]));
  }

  /** Whether any chess of a bond is in a pool (a 驰援 card of a fully banned bond is never offered). A null target asks
   * the whole-match view (2V2: any team's pool; otherwise `pool`). */
  bondInPool(bondId, target = null) {
    const pools = Number.isInteger(target)
      ? [this.poolOf(target)]
      : target == null
        ? (this.pools ? [...this.pools.values()] : [this.pool])
        : [this.poolFor(target)];
    for (const pool of pools) {
      if (!pool) continue;
      for (const id of pool.entries.keys()) {
        const c = this.gd.chess(id);
        if (c && Array.isArray(c.bonds) && c.bonds.includes(bondId)) return true;
      }
    }
    return false;
  }

  /**
   * Whether a bond can matter in this match: not in the mode's static inactive list (标准: 拉特兰 / 阿戈尔 / 卡西米尔 /
   * 奥术 … never activate, research 02 §2.1) and still with chess in the pool. 机变 tactic cards whose every target bond
   * is dead are not offered (choices.js).
   */
  bondLive(bondId, target = null) {
    return !this.gd.modeInactiveBonds.has(bondId) && this.bondInPool(bondId, target);
  }

  /**
   * Whether a bot should build towards a bond: live, and in regulation not a core bond the draw greyed. A grey core keeps
   * only the operators that also belong to another lit core bond (gamedata bondsExclude, core first — §37.211);
   * bots plan as when it had none.
   */
  bondPlayable(bondId) {
    return this.bondLive(bondId) && !(this.gd.regulationBondDraw && this.gd.bond(bondId)?.isCore && this.disabledBonds.includes(bondId));
  }
  humans() { return this.order.filter((p) => !p.isBot && !p.left); }

  /**
   * 2V2 ('versus'): the team a player fights for (PlayerState.team; 0 for solo/coop, where every player is one team).
   * Restored from the merge (the callers — planUnites, watch, confront, the versus suite — were kept, this was dropped).
   * @returns {number}
   */
  teamIdOf(ps) { return ps && Number.isInteger(ps.team) ? ps.team : 0; }

  /**
   * 2V2 ('versus'): whether the opponent's side is open RIGHT NOW — the public view sends the opponent's real rows (no
   * `hidden` stub), `g.watch` accepts their boards / boss fields and the client offers 「前往查看」. The round rule
   * lives in shared/constants.js `opponentRevealed(round)` (R14 最终攻势 on, i.e. after the R13 最终狩猎); the
   * settlement (RESULT) always shows both sides. Solo/co-op have no opponent, so it is always true there.
   * Restored from the merge (the callers — watch.js and messaging — were kept, this getter was dropped).
   * @returns {boolean}
   */
  get opponentRevealed() { return !this.isVersus || this.phase === PHASE.RESULT || opponentRevealed(this.round); }

  /**
   * A spectator SEAT (never a player: watch.js addSpectator's frozen stand-in, `spectator: true`). A spectator has no
   * team and no board: it watches any player / field from the start, whatever `opponentRevealed` says (a remake
   * feature, MAX_SPECTATORS). Restored from the merge with its watch.js callers.
   * @param {{spectator?: boolean}|null} ps
   * @returns {boolean}
   */
  isSpectator(ps) { return !!(ps && ps.spectator); }

  /**
   * A hunt mode: 2V2 ('versus', the player-run 对抗期) or 同盟狩猎 (co-op, the system-run 狩猎期). Merchant / 赏金 /
   * 事件期 read this; solo never does. The per-round window itself is `huntActive()` / `confrontActive()`.
   */
  get huntMode() { return this.isVersus || this.coopHuntOn; }

  /** Every player of ps's team, in seat order (solo/coop: the whole roster — a no-op). */
  alliesOf(ps) { const t = this.teamIdOf(ps); return this.order.filter((p) => this.teamIdOf(p) === t); }

  /** The alive players of ps's team (solo/coop: every alive player). */
  aliveAlliesOf(ps) { return this.alliesOf(ps).filter((p) => p.alive); }

  /** The team ids present in this match, sorted (2V2 'versus': [0,1]; solo/coop: [0]). */
  matchTeamIds() { return [...new Set(this.order.map((p) => this.teamIdOf(p)))].sort((a, b) => a - b); }

  /**
   * 2V2 ('versus'): each team shares ONE HP pool = the sum of its members' chosen 策略 (band) HP (`gd.startLp`). The pool
   * REPLACES the individual 目标生命值: a team lives and dies as one. Built once every seat has a band;
   * solo/coop never build it and keep their per-player LP untouched.
   */
  initTeamHp() {
    if (!this.isVersus) return;
    this.teamLps = new Map();
    for (const t of this.matchTeamIds()) {
      let hp = 0;
      for (const ps of this.order) if (this.teamIdOf(ps) === t) hp += Math.max(0, this.gd.startLp(ps.bandId));
      this.teamLps.set(t, hp);
    }
    this.teamLp = [...this.teamLps.values()].reduce((s, v) => s + v, 0);
    this._syncTeamLp();
  }

  /** A team's shared HP pool (2V2), or null in solo/coop (which keep the per-player LP). */
  teamHpPool(team) { return this.teamLps ? (this.teamLps.get(team) ?? 0) : null; }

  /** [ASSUMED] Touch's initial, match-long team grant survives its holder's elimination/quit; focus alone grants none.
   *  2V2: scoped to the player's own team (solo/coop: the whole roster, as before). */
  teamMedicGranted(ps) { return this.alliesOf(ps).some(p => (this.gd.band(p.bandId)?.effectRef ?? p.bandId) === 'band_amedic'); }

  /**
   * The boss-round group of a player (`bossWaves`: the per-match random pairs, planned in startRound
   * before the players' round start) and its side — 'L', or 'R' for the second player of a pair (the mirrored right
   * half) — or null outside a boss round / for a player without a field.
   * @returns {{ wave: object, players: string[], side: 'L'|'R' } | null}
   */
  bossGroupOf(ps) {
    if (!ps || !Array.isArray(this.bossWaves)) return null;
    const g = this.bossWaves.find((x) => Array.isArray(x.players) && x.players.includes(ps.playerId));
    return g ? { wave: g.wave, players: g.players, side: g.players.indexOf(ps.playerId) === 1 ? 'R' : 'L' } : null;
  }

  /**
   * The field a player deploys on (server/match/board.js DEPLOY_FIELDS): in a boss round (最终攻势 / 隐秘核心, from its
   * ROUND_START on — the pairing exists before PlayerState.startRound's recompute) the player's half of the boss field,
   * 'bossL' or 'bossR' (bossGroupOf); otherwise its own normal board. User playtest #5 item 7.
   * @returns {'normal'|'bossL'|'bossR'}
   */
  deployFieldOf(ps) {
    const g = this.bossGroupOf(ps);
    return !g ? 'normal' : g.side === 'R' ? 'bossR' : 'bossL';
  }

  /**
   * A fresh deploy map of a player on `field` (default: the field it deploys on now) under its device / tile overrides.
   * Pure — no PlayerState cache is touched (the read-only checker invariants.js uses it; PlayerState.deployMap caches).
   */
  deployMapFor(ps, field = this.deployFieldOf(ps)) {
    return buildDeployMap(this.stage, { deviceOverrides: ps.deviceOverrides, tileOverrides: ps.tileOverrides, field });
  }

  dispatch(ps, hook, ev = {}, opts = {}) {
    this.externalAI?.observe(ps, hook, ev);
    try { return this.dispatcher.dispatch(ps, hook, ev, opts); } catch (e) { this.reportError(`dispatch ${hook}`, e); return ev; }
  }

  dispatchItem(ps, item, holder, hook, ev) {
    try { return this.dispatcher.dispatchItem(ps, item, holder, hook, ev); } catch (e) { this.reportError(`dispatchItem ${hook}`, e); return ev; }
  }
}
