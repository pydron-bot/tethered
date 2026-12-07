// Bot brains. A bot only ever produces an Input, exactly like a human, and only
// "sees" what a frame could: enemies in its field of view with line of sight,
// gunfire it can hear, and where damage came from. It gets better by deciding
// better (when to grab armour, which weapon, when to dodge), not by aiming like
// a machine: aim has reaction lag, turn-rate limits and wandering error.

import { OBJECTIVES } from './assault.ts';
import type { PickupKind } from './map.ts';
import {
  add,
  anglesFromDir,
  clamp,
  dirFromAngles,
  dist,
  distXZ,
  dot,
  norm,
  rayBox,
  scale,
  sub,
  wrapAngle,
  type V3,
} from './math.ts';
import { findPath, nearestNode, type NavGraph, type NavLink } from './nav.ts';
import { MOVE } from './physics.ts';
import { Rng } from './rng.ts';
import { BLADE, HYDRA, MORTAR, PISTOL, RAIL, T, THROW, W, WEAPONS } from './weapons.ts';
import { Dodge, idleInput, type Input, type Mine, type Player, type World } from './world.ts';

/**
 * Pitch to lob something launched at `speed` along the view plus `up` straight
 * up, under gravity, so it comes down `dx` m away (flat) and `dy` m higher. The
 * low (direct) arc; the steepest useful pitch when it's out of reach.
 */
export function lobPitch(speed: number, up: number, dx: number, dy: number, gravity = MOVE.gravity): number {
  const heightAt = (th: number): number => {
    const vh = Math.cos(th) * speed;
    const t = dx / Math.max(0.1, vh);
    return (Math.sin(th) * speed + up) * t - 0.5 * gravity * t * t;
  };
  let lo = -1.2;
  let hi = 0.75;
  if (heightAt(hi) < dy) return hi;
  if (heightAt(lo) > dy) return lo;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (heightAt(mid) < dy) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A point along a lob from `eye` towards `at`: aiming at it gives the lob pitch. */
function lobPoint(eye: V3, at: V3, speed: number, up: number): V3 {
  const d = distXZ(eye, at);
  const th = lobPitch(speed, up, d, at.y - eye.y);
  return { x: at.x, y: eye.y + Math.tan(th) * d, z: at.z };
}

/** A throw being wound up: hold until `release`, aimed at `at` (null: straight down, a mine at our feet). */
interface ThrowPlan {
  release: number;
  alt: boolean;
  at: V3 | null;
}

export type Difficulty = 'easy' | 'normal' | 'hard';

export interface BotProfile {
  name: string;
  /** Seconds before reacting to a new target. */
  reaction: number;
  /** Max turn speed, rad/s. */
  turnRate: number;
  /** Base angular aim error, rad. */
  aimError: number;
  /** 0..1: how readily it dodges rockets and incoming fire. */
  evasion: number;
  /** 0..1: pushes in, contests power-ups, retreats later. */
  aggression: number;
  /** 0..1: chance to go for the head with hitscan. */
  headHunter: number;
  /**
   * 0..1: fight smarts. Breaking line of sight when losing, timing pickups,
   * stalking backs with the blade, strafing unpredictably, predicting landings.
   */
  tactics: number;
  /** 0..1: how well it leads projectiles against moving targets. */
  lead: number;
}

/** Per-difficulty bot skill (mutable: the dev tuning panel edits it; read at bot creation). */
export const BOT_DIFF: Record<Difficulty, Omit<BotProfile, 'name' | 'aggression'>> = {
  easy: { reaction: 0.5, turnRate: 4.5, aimError: 0.085, evasion: 0.2, headHunter: 0.05, tactics: 0.15, lead: 0.45 },
  normal: { reaction: 0.32, turnRate: 7.5, aimError: 0.06, evasion: 0.5, headHunter: 0.25, tactics: 0.55, lead: 0.8 },
  hard: { reaction: 0.2, turnRate: 11, aimError: 0.03, evasion: 0.85, headHunter: 0.5, tactics: 0.9, lead: 1 },
};

export const UNION_NAMES = ['Mags', 'Dutch', 'Tiny', 'Sparky', 'Ox', 'Lefty', 'Rivet', 'Hollis'];
export const COMPANY_NAMES = ['ASSET-114', 'ASSET-302', 'ASSET-077', 'ASSET-519', 'ASSET-246', 'ASSET-680', 'ASSET-431', 'ASSET-905'];

export function makeProfile(name: string, difficulty: Difficulty, rng: Rng): BotProfile {
  const d = BOT_DIFF[difficulty];
  const j = (v: number, f: number) => v * (1 + (rng.next() * 2 - 1) * f);
  return {
    name,
    reaction: j(d.reaction, 0.2),
    turnRate: j(d.turnRate, 0.15),
    aimError: j(d.aimError, 0.25),
    evasion: clamp(j(d.evasion, 0.3), 0, 1),
    aggression: rng.range(0.2, 0.95),
    headHunter: clamp(j(d.headHunter, 0.5), 0, 1),
    tactics: clamp(j(d.tactics, 0.2), 0, 1),
    lead: clamp(j(d.lead, 0.15), 0, 1),
  };
}

/** Pickup value as a distance multiplier: a full armour suit is worth walking further for. */
const PICKUP_PULL: Record<PickupKind, number> = {
  armour: 0.6,
  shield: 0.7,
  hydra: 0.8,
  rail: 0.85,
  mortar: 0.9,
  plating: 1,
  health: 1,
  ammo: 1,
  shard: 1.3,
  overload: 1.3,
  haze: 1.4,
  mine: 1.3,
};

/** Shared per-team notes so bots don't all chase the same pickup. */
export class TeamBoard {
  /** pickup index → bot id, and when the claim lapses. */
  claims = new Map<number, { bot: number; until: number }>();
  claim(pickup: number, bot: number, now: number): void {
    this.claims.set(pickup, { bot, until: now + 6 });
  }
  claimedByOther(pickup: number, bot: number, now: number): boolean {
    const c = this.claims.get(pickup);
    return !!c && c.bot !== bot && c.until > now;
  }
  /** Where teammates last saw an enemy (callouts), and when. */
  sighting: { pos: V3; t: number; by: number } | null = null;
  spot(pos: V3, by: number, now: number): void {
    this.sighting = { pos: { ...pos }, t: now, by };
  }
}

/**
 * What a bot is doing. Attack/defend adds: `attack` (to a firing spot on the
 * generator / towards the console), `hack` (in the console's zone), `guard`
 * (holding a spot near the objective), `contest` (defenders: onto the console
 * being hacked, or next to the generator to repair it).
 */
export type GoalKind = 'none' | 'pickup' | 'hunt' | 'roam' | 'engage' | 'cover' | 'attack' | 'hack' | 'guard' | 'contest';

/** Perception limits: half-angle of the field of view, sight range, and how far gunfire carries (m). */
export const BOT_FOV_DEG = 100;
export const BOT_SIGHT = 80;
export const BOT_HEARING = 40;

/**
 * What a bot is thinking, for the debug overlays (src/dev/overlay.ts). Live
 * references into the brain: read them, never write. Not used by any decision.
 */
export interface BotDebug {
  goalKind: GoalKind;
  goal: V3 | null;
  /** Nav node indices, and the one it is heading for. */
  path: readonly number[];
  pathI: number;
  target: number;
  acquiredAt: number;
  visible: ReadonlySet<number>;
  lastKnown: V3 | null;
  lastKnownT: number;
  wantWeapon: number;
  coverUntil: number;
  yaw: number;
  pitch: number;
}

export class Bot {
  readonly id: number;
  readonly profile: BotProfile;
  private world: World;
  private nav: NavGraph;
  private board: TeamBoard;
  private rng: Rng;

  private yaw = 0;
  private pitch = 0;
  private errYaw = 0;
  private errPitch = 0;
  private errTargetYaw = 0;
  private errTargetPitch = 0;
  private errT = 0;

  private target = -1;
  private acquiredAt = 0;
  private trackPos: V3 | null = null;
  private aimHead = false;
  private lastKnown: V3 | null = null;
  private lastKnownT = -99;
  private visible = new Set<number>();
  private perceiveT = 0;

  private goalKind: GoalKind = 'none';
  private goal: V3 | null = null;
  private goalT = 0;
  private path: number[] = [];
  private pathI = 0;
  private repathT = 0;
  private stuckT = 0;
  private jumpedLink = -1;

  private strafe = 1;
  private strafeT = 0;
  private weaponT = 0;
  private wantWeapon: number = W.Carbine;
  private dodged = new Set<number>();
  private wasAlive = false;
  private coverUntil = 0;
  /** Attack/defend: works the objective ('obj') or roams/hunts around it ('flex'). */
  private readonly job: 'obj' | 'flex';
  /** Current objective spot (firing spot, guard spot) and when to pick a new one. */
  private objSpot: V3 | null = null;
  private objSpotT = 0;
  /** "round:stage" the spot was picked for (a new stage resets it). */
  private objKey = '';
  /** Point on the generator to shoot at when nobody's in sight, or null. */
  private genAim: V3 | null = null;
  /** A throwable being wound up (see ThrowPlan). */
  private throwPlan: ThrowPlan | null = null;
  /** An enemy Tripmine we've spotted and mean to shoot off the wall. */
  private mineAim: Mine | null = null;
  /** Rail Rifle: charge to reach before letting go. */
  private railWant = 1;

  constructor(world: World, nav: NavGraph, board: TeamBoard, id: number, profile: BotProfile, seed: number) {
    this.world = world;
    this.nav = nav;
    this.board = board;
    this.id = id;
    this.profile = profile;
    this.rng = new Rng(seed);
    // About a third of each side plays loose around the objective; the rest work it.
    // (Rolled only in attack/defend, so team deathmatch seeds play out as before.)
    this.job = world.assault && this.rng.chance(0.3) ? 'flex' : 'obj';
  }

  private get me(): Player {
    return this.world.players[this.id];
  }

  /** Read-only snapshot of the brain for the debug overlays. Never feeds back into decisions. */
  debugView(): BotDebug {
    return {
      goalKind: this.goalKind,
      goal: this.goal,
      path: this.path,
      pathI: this.pathI,
      target: this.target,
      acquiredAt: this.acquiredAt,
      visible: this.visible,
      lastKnown: this.lastKnown,
      lastKnownT: this.lastKnownT,
      wantWeapon: this.wantWeapon,
      coverUntil: this.coverUntil,
      yaw: this.yaw,
      pitch: this.pitch,
    };
  }

  /** Produce this tick's input. */
  think(dt: number): Input {
    const me = this.me;
    const w = this.world;
    if (!me.alive) {
      this.wasAlive = false;
      return idleInput(me.yaw, me.pitch);
    }
    if (!this.wasAlive) this.onSpawn();
    this.wasAlive = true;

    this.perceiveT -= dt;
    if (this.perceiveT <= 0) {
      this.perceiveT = 0.1 + this.rng.next() * 0.05;
      this.perceive();
      this.genAim = this.findGenAim();
    }
    this.goalT -= dt;
    if (this.goalT <= 0) {
      this.goalT = 0.5 + this.rng.next() * 0.2;
      this.chooseGoal();
    }

    const inp = idleInput(this.yaw, this.pitch);
    const tgt = this.target >= 0 ? w.players[this.target] : null;
    const seen = tgt !== null && this.visible.has(tgt.id);

    this.chooseWeapon(dt, tgt, seen, inp);
    this.aim(dt, tgt, seen);
    inp.yaw = this.yaw;
    inp.pitch = this.pitch;
    if (this.throwPlan) {
      // Winding up a throw: hands busy.
    } else if (!seen && this.genAim) this.shootGen(inp);
    else if ((!tgt || !seen) && this.mineAim) this.shootMine(inp);
    else this.shoot(tgt, seen, inp);
    this.throwables(tgt, seen, inp);
    this.move(dt, tgt, seen, inp);
    this.evade(tgt, seen, inp);
    return inp;
  }

  private onSpawn(): void {
    const me = this.me;
    this.yaw = me.yaw;
    this.pitch = 0;
    this.target = -1;
    this.trackPos = null;
    this.lastKnown = null;
    this.path = [];
    this.goalKind = 'none';
    this.goalT = 0;
    this.dodged.clear();
    this.objSpot = null;
    this.genAim = null;
    this.throwPlan = null;
    this.mineAim = null;
  }

  // ------------------------------------------------------------- perception

  private perceive(): void {
    const w = this.world;
    const me = this.me;
    const eye = w.eye(me);
    const view = dirFromAngles(this.yaw, this.pitch);
    this.visible.clear();
    let best = -1;
    let bestScore = Infinity;
    for (const q of w.players) {
      if (!q.alive || q.team === me.team || q.cheat?.ignored) continue;
      const d = dist(eye, q.pos);
      if (d > BOT_SIGHT) continue;
      const toQ = norm(sub(w.center(q), eye));
      const inFov = dot(toQ, view) > Math.cos((BOT_FOV_DEG * Math.PI) / 180) || d < 5;
      // A rail shot's trail gives the shooter away from much further off.
      const heard = w.time - q.lastFireT < 0.4 && (d < BOT_HEARING || (q.weapon === W.Rail && d < RAIL.revealRange));
      const hurtByQ = me.lastAttacker === q.id && w.time - me.lastAttackT < 0.5;
      if (!inFov && !heard && !hurtByQ) continue;
      // Haze hides frames (a zoomed Rail Rifle's thermal optics see through it); an Overload whites us out.
      const thermal = me.weapon === W.Rail && me.ads > 0.5;
      const los = (w.col.clear(eye, w.eye(q)) || w.col.clear(eye, w.center(q))) && (thermal || !w.hazeBlocks(eye, w.center(q)));
      if (los && inFov && me.blindT < 0.4) {
        this.visible.add(q.id);
        let score = d;
        if (q.id === this.target) score -= 10;
        if (hurtByQ) score -= 8;
        score += (q.health + q.armour + q.shield) * 0.03;
        // Smarter bots deal with whoever is lined up on them first.
        const qView = dirFromAngles(q.yaw, q.pitch);
        if (dot(qView, norm(sub(eye, w.eye(q)))) > 0.97) score -= 6 * this.profile.tactics;
        if (score < bestScore) {
          bestScore = score;
          best = q.id;
        }
      } else if (heard || hurtByQ) {
        // Knows roughly where it is; will turn and look.
        this.lastKnown = { ...q.pos };
        this.lastKnownT = w.time;
      }
    }
    if (best >= 0) {
      if (best !== this.target) {
        this.target = best;
        this.acquiredAt = w.time;
        this.trackPos = null;
        this.aimHead = this.rng.chance(this.profile.headHunter);
        // Fresh target: aim starts well off and settles while tracking.
        this.errYaw = (this.rng.next() * 2 - 1) * this.profile.aimError * 2.5;
        this.errPitch = (this.rng.next() * 2 - 1) * this.profile.aimError * 1.5;
      }
      const q = w.players[best];
      this.lastKnown = { ...q.pos };
      this.lastKnownT = w.time;
      this.board.spot(q.pos, this.id, w.time);
    } else if (this.target >= 0) {
      const q = w.players[this.target];
      if (!q.alive || w.time - this.lastKnownT > 3) this.target = -1;
    }
    // Enemy Tripmines in view (the laser or the blinking light): shoot them off the wall.
    if (this.mineAim && (this.mineAim.dead || dist(eye, this.mineAim.pos) > 30)) this.mineAim = null;
    if (!this.mineAim && me.blindT < 0.4 && w.mines.length > 0) {
      for (const m of w.mines) {
        if (m.dead || m.team === me.team) continue;
        const d = dist(eye, m.pos);
        if (d > 25 || d < 3) continue;
        if (dot(norm(sub(m.pos, eye)), view) < Math.cos((BOT_FOV_DEG * Math.PI) / 180)) continue;
        if (!this.rng.chance(0.25 + this.profile.tactics * 0.5)) continue;
        if (!w.col.clear(eye, add(m.pos, scale(m.normal, 0.15)))) continue;
        this.mineAim = m;
        break;
      }
    }
  }

  // ------------------------------------------------------------------ goals

  private chooseGoal(): void {
    const w = this.world;
    const me = this.me;
    const a = this.profile.aggression;
    const tgt = this.target >= 0 ? w.players[this.target] : null;
    const seen = tgt !== null && this.visible.has(tgt.id);
    const total = me.health + me.armour + me.shield;

    // Holding a cover spot: stay put a moment so the fight breaks off.
    if (this.goalKind === 'cover' && this.goal && w.time < this.coverUntil) return;
    // Attack/defend: some objective calls beat everything but staying alive.
    const urgent = this.urgentObjective();
    if (urgent && total > 35) return this.setGoal(urgent.kind, urgent.pos);
    // 1. Hurt: get health/armour (sooner for cautious bots).
    const hurt = total < 55 + (1 - a) * 45;
    if (hurt) {
      const pk = this.bestPickup(['health', 'armour', 'plating'], seen ? 25 : 45, this.profile.tactics * 3);
      if (pk >= 0) return this.setPickupGoal(pk);
    }
    // Losing a straight fight in the open: break line of sight instead of trading.
    if (tgt && seen && this.losing(tgt) && this.rng.chance(this.profile.tactics)) {
      const c = this.findCover(tgt);
      if (c) {
        this.coverUntil = w.time + 0.8 + this.rng.next() * 0.8;
        return this.setGoal('cover', c);
      }
    }
    // 2. Power weapon and overshield: contested, worth a detour.
    if (!me.has[W.Hydra] || me.ammo[W.Hydra] < 4 || !me.has[W.Rail] || me.ammo[W.Rail] < 3 || !me.has[W.Mortar] || me.ammo[W.Mortar] < 4) {
      const pk = this.bestPickup(['hydra', 'rail', 'mortar'], 30);
      if (pk >= 0) return this.setPickupGoal(pk);
    }
    if (me.shield < 30 && (a > 0.45 || !seen)) {
      const pk = this.bestPickup(['shield'], 40, 2 + this.profile.tactics * 6);
      if (pk >= 0) return this.setPickupGoal(pk);
    }
    if (me.ammo[W.Carbine] < 40 && me.ammo[W.Scatter] < 6 && !seen) {
      const pk = this.bestPickup(['ammo'], 40);
      if (pk >= 0) return this.setPickupGoal(pk);
    }
    // Topping up armour on the way is always nice; a full armour suit (+50) is worth a real detour
    // (up a jump pad to a crane cab), and smarter bots time it.
    if (me.armour < 75 && !seen) {
      const pk = this.bestPickup(['armour', 'plating'], me.armour < 50 ? 30 : 22, this.profile.tactics * 4);
      if (pk >= 0) return this.setPickupGoal(pk);
    }
    // Attack/defend: working the objective comes before chasing pickups...
    const obj = this.objectiveGoal();
    if (obj && (obj.kind === 'hack' || obj.kind === 'contest')) return this.setGoal(obj.kind, obj.pos);
    // Attackers on the objective keep pushing while they shoot (holding to trade lets the clock run out).
    if (obj && tgt && seen && obj.kind === 'attack' && this.job === 'obj' && distXZ(me.pos, obj.pos) > 4 && !this.losing(tgt)) return this.setGoal('attack', obj.pos);
    // 3. Fight.
    if (tgt && seen) {
      this.goalKind = 'engage';
      const d = distXZ(me.pos, tgt.pos);
      const want = this.preferredRange();
      if (d > want + 5) this.setGoal('engage', tgt.pos);
      else this.goal = null; // hold and strafe
      return;
    }
    // ...and over hunting and roaming, for the bots on the objective.
    if (obj && this.job === 'obj') return this.setGoal(obj.kind, obj.pos);
    // 4. Hunt the last place an enemy was seen or heard (until we've been there and found nothing).
    if (this.lastKnown && w.time - this.lastKnownT < 6 && (!obj || distXZ(this.lastKnown, w.assault!.objective.pos) < 40)) {
      if (distXZ(me.pos, this.lastKnown) > 2.5) {
        this.setGoal('hunt', this.lastKnown);
        return;
      }
      this.lastKnownT = -99;
    }
    // ...or go and help where a teammate is fighting (smarter bots listen to callouts).
    const call = this.board.sighting;
    if (call && call.by !== this.id && w.time - call.t < 3 && distXZ(me.pos, call.pos) > 4 && distXZ(me.pos, call.pos) < 35 && this.rng.chance(this.profile.tactics)) {
      this.setGoal('hunt', call.pos);
      return;
    }
    // 5. Roam towards something useful (attack/defend: around the objective).
    if (obj) {
      if (this.goalKind !== 'roam' || !this.goal || distXZ(me.pos, this.goal) < 2.5) {
        const spot = this.spotNear(w.assault!.objective.pos, 8, 30, false);
        this.setGoal('roam', spot ?? obj.pos);
      }
      return;
    }
    if (this.goalKind !== 'roam' || !this.goal || distXZ(me.pos, this.goal) < 2.5) {
      const pk = this.bestPickup(['plating', 'armour', 'health', 'ammo', 'hydra', 'rail', 'mortar', 'shield'], 80, 0, true, true);
      if (pk >= 0 && this.rng.chance(0.6)) this.setGoal('roam', w.pickups[pk].def.pos);
      else {
        // Middle of the map, where fights happen.
        let n = this.rng.int(this.nav.nodes.length);
        for (let i = 0; i < 20 && (this.nav.nodes[n].dead || Math.abs(this.nav.nodes[n].pos.x) > w.map.roamX); i++) n = this.rng.int(this.nav.nodes.length);
        this.setGoal('roam', this.nav.nodes[n].pos);
      }
    }
  }

  // ------------------------------------------------------- attack / defend

  /** Calls that pull a bot off whatever it's doing: the console being hacked, the generator under fire. */
  private urgentObjective(): { kind: GoalKind; pos: V3 } | null {
    const w = this.world;
    const a = w.assault;
    const me = this.me;
    if (!a || a.phase !== 'play') return null;
    const o = a.objective;
    if (a.isAttacker(me.team)) {
      // Already hacking: stay in the zone, fight from there.
      if (o.kind === 'console' && a.inHackZone(me)) return { kind: 'hack', pos: this.hackSpot() };
      return null;
    }
    const d = distXZ(me.pos, o.pos);
    if (o.kind === 'console' && (a.hackers > 0 || a.hack > 0.15) && d < 45) return { kind: 'contest', pos: this.hackSpot() };
    if (o.kind === 'generator' && this.job === 'obj' && w.time - a.genHitT < 2.5 && d < 35) return { kind: 'contest', pos: this.repairSpot() };
    return null;
  }

  /** Where this bot works the objective from (stage-dependent; re-picked now and then). */
  private objectiveGoal(): { kind: GoalKind; pos: V3 } | null {
    const w = this.world;
    const a = w.assault;
    const me = this.me;
    if (!a || a.phase !== 'play') return null;
    const o = a.objective;
    const key = `${a.round}:${a.stage}`;
    if (key !== this.objKey) {
      this.objKey = key;
      this.objSpot = null;
    }
    if (a.isAttacker(me.team)) {
      if (o.kind === 'console') {
        // Hackers head straight for the zone once the hall is open; a few hold the doors.
        if (this.job === 'obj' || a.hack > 0.3) return { kind: 'hack', pos: this.hackSpot() };
        return null;
      }
      // Generator: a firing spot with a clear shot at it.
      if (!this.objSpot || w.time > this.objSpotT) {
        this.objSpot = this.spotNear(o.pos, 5, 15, true) ?? o.pos;
        this.objSpotT = w.time + 8 + this.rng.next() * 6;
      }
      return { kind: 'attack', pos: this.objSpot };
    }
    // Defenders: repair a damaged generator, else hold a spot near the objective.
    if (o.kind === 'generator' && this.job === 'obj' && a.genHealth < a.genMax && w.time - a.genHitT > OBJECTIVES.repairDelay) {
      return { kind: 'contest', pos: this.repairSpot() };
    }
    if (!this.objSpot || w.time > this.objSpotT) {
      const far = this.job === 'obj' ? 14 : 30;
      this.objSpot = this.spotNear(o.pos, 3, far, this.job === 'obj') ?? o.pos;
      this.objSpotT = w.time + 7 + this.rng.next() * 8;
    }
    return { kind: 'guard', pos: this.objSpot };
  }

  /** A spot in the console's hack zone (spread a little so hackers don't stack). */
  private hackSpot(): V3 {
    const o = this.world.assault!.objective;
    const r = OBJECTIVES.hackRadius * 0.45;
    const k = (this.id * 2.39996) % (Math.PI * 2);
    return { x: o.pos.x + Math.cos(k) * r, y: o.pos.y, z: o.pos.z + Math.sin(k) * r };
  }

  /** Next to the generator, on this bot's own side of it. */
  private repairSpot(): V3 {
    const o = this.world.assault!.objective;
    const b = o.box;
    const k = (this.id * 2.39996) % (Math.PI * 2);
    const cx = (b.min.x + b.max.x) / 2;
    const cz = (b.min.z + b.max.z) / 2;
    const rx = (b.max.x - b.min.x) / 2 + 1.2;
    const rz = (b.max.z - b.min.z) / 2 + 1.2;
    return { x: cx + Math.cos(k) * rx, y: b.min.y, z: cz + Math.sin(k) * rz };
  }

  /**
   * A random reachable nav node between `near` and `far` m from p (and within
   * 4 m of its height), preferring one that can see p when `los`.
   */
  private spotNear(p: V3, near: number, far: number, los: boolean): V3 | null {
    const w = this.world;
    const nodes = this.nav.nodes;
    let fallback: V3 | null = null;
    for (let i = 0; i < 60; i++) {
      const n = nodes[this.rng.int(nodes.length)];
      if (n.dead || n.pad) continue;
      const d = distXZ(n.pos, p);
      if (d < near || d > far || Math.abs(n.pos.y - p.y) > 4) continue;
      if (!this.reachable(n.pos)) continue;
      if (!los || w.col.clear({ x: n.pos.x, y: n.pos.y + 1.5, z: n.pos.z }, { x: p.x, y: p.y + 1.2, z: p.z })) return n.pos;
      fallback ??= n.pos;
    }
    // Random picks can miss a small area: scan for the nearest acceptable node instead.
    if (!fallback) {
      let best = Infinity;
      for (const n of nodes) {
        if (n.dead) continue;
        const d = distXZ(n.pos, p);
        if (d >= near && d <= far && Math.abs(n.pos.y - p.y) <= 4 && d < best && this.reachable(n.pos)) {
          best = d;
          fallback = n.pos;
        }
      }
    }
    return fallback;
  }

  /** Not behind a shield gate closed to this bot (rough: same side of every closed gate as our spawns). */
  private reachable(pos: V3): boolean {
    const a = this.world.assault;
    if (!a || !a.isAttacker(this.me.team)) return true;
    // Attackers can't get into the defenders' side of a closed gate: everything past the
    // nearest closed gate along the attack axis.
    for (let i = 0; i < a.gates.length; i++) {
      if (!a.gateBlocks(i, this.me.team)) continue;
      const g = a.gates[i];
      const side = Math.sign(a.stageDef.attackSpawns[0].pos.x - g.min.x);
      if (side < 0 ? pos.x < g.max.x : pos.x > g.min.x) return false;
    }
    return true;
  }

  /** Links this bot can't use: shield gates closed to its side. */
  private blocked = (l: NavLink): boolean => !!this.world.assault?.gateBlocks(l.gate!, this.me.team);

  /** Attackers: a point on the generator in range with a clear shot, else null. */
  private findGenAim(): V3 | null {
    const w = this.world;
    const me = this.me;
    const gen = w.assault?.shootable(me.team);
    if (!gen) return null;
    const eye = w.eye(me);
    const c = { x: (gen.min.x + gen.max.x) / 2, y: gen.min.y + (gen.max.y - gen.min.y) * 0.55, z: (gen.min.z + gen.max.z) / 2 };
    const to = sub(c, eye);
    const d = Math.hypot(to.x, to.y, to.z);
    if (d > 32) return null;
    const dir = scale(to, 1 / d);
    const h = rayBox(eye, dir, gen, d + 2);
    const wall = w.col.ray(eye, dir, d + 2);
    if (!h || !wall || Math.abs(wall.t - h.t) > 0.05) return null;
    return c;
  }

  /** Nobody in sight: pour fire into the generator (Hydra or EMP when it has them). */
  private shootGen(inp: Input): void {
    const w = this.world;
    const me = this.me;
    const p = this.genAim!;
    const eye = w.eye(me);
    const d = dist(eye, p);
    const view = dirFromAngles(this.yaw, this.pitch);
    const off = Math.acos(clamp(dot(view, norm(sub(p, eye))), -1, 1));
    if (me.load > 0) inp.alt = true;
    if (off > Math.atan2(1.4, d) + 0.02) return;
    if (me.weapon === W.Hydra) {
      if (d > 5) inp.fire = true;
    } else if (me.weapon === W.Carbine) {
      inp.fire = true;
      if (me.empT <= 0 && d > 6 && d < 20 && me.ammo[W.Carbine] > 40) inp.alt = true;
    } else if (me.weapon === W.Scatter) {
      if (d > 9) inp.alt = true;
      else inp.fire = true;
    } else if (me.weapon === W.Pistol || me.weapon === W.Smg) inp.fire = true;
    else if (me.weapon === W.Mortar) {
      if (d > 5) inp.fire = true;
    } else if (me.weapon === W.Rail) inp.fire = me.railCharge < 1;
  }

  /** Shoot a spotted enemy Tripmine off the wall (hitscan weapons; else just keep clear of it). */
  private shootMine(inp: Input): void {
    const w = this.world;
    const me = this.me;
    const m = this.mineAim!;
    const hitscan = me.weapon === W.Carbine || me.weapon === W.Smg || me.weapon === W.Pistol || me.weapon === W.Rail;
    if (!hitscan) return;
    const eye = w.eye(me);
    const d = dist(eye, m.pos);
    const view = dirFromAngles(this.yaw, this.pitch);
    const off = Math.acos(clamp(dot(view, norm(sub(m.pos, eye))), -1, 1));
    const on = off < Math.atan2(0.15, d) + 0.01;
    if (me.weapon === W.Rail) inp.fire = !on;
    else if (on) inp.fire = true;
  }

  /**
   * Throwables. Shard at a target at mid range (or round the corner it went
   * behind), Overload before pushing in, Haze to cover a retreat, Tripmine on
   * the floor by a pickup or the objective when nobody's about. Throws are
   * wound up for a moment (smarter bots cook Shards so they can't be dodged).
   */
  private throwables(tgt: Player | null, seen: boolean, inp: Input): void {
    const w = this.world;
    const me = this.me;
    const plan = this.throwPlan;
    if (plan) {
      if (w.time < plan.release && me.nades > 0) {
        if (plan.alt) inp.throwAlt = true;
        else inp.throw = true;
      } else this.throwPlan = null;
      return;
    }
    if (me.nade < 0 || me.nades <= 0 || me.throwCd > 0 || me.cookT >= 0 || me.load > 0 || me.railCharge > 0) return;
    const t = this.profile.tactics;
    const a = this.profile.aggression;
    const ready = tgt && seen && w.time - this.acquiredAt > this.profile.reaction * 1.5;
    const d = tgt ? distXZ(me.pos, tgt.pos) : 99;
    const go = (alt: boolean, at: V3 | null, hold: number): void => {
      this.throwPlan = { release: w.time + Math.max(0.05, hold), alt, at };
      if (alt) inp.throwAlt = true;
      else inp.throw = true;
    };
    if (me.nade === T.Shard) {
      if (ready && d > 7 && d < 26 && this.rng.chance(0.004 + a * 0.006)) {
        const flight = d / THROW.speed + 0.25;
        return go(false, { ...tgt!.pos }, t > 0.6 ? Math.min(0.9, THROW.shard.fuse - flight - 0.3) : 0.05);
      }
      // Flush them out of the corner they ducked behind.
      if (tgt && !seen && this.lastKnown && w.time - this.lastKnownT < 2 && t > 0.45) {
        const dl = distXZ(me.pos, this.lastKnown);
        if (dl > 7 && dl < 20 && this.rng.chance(0.01)) return go(false, { ...this.lastKnown }, 0.3);
      }
    } else if (me.nade === T.Overload) {
      if (ready && d > 5 && d < 16 && a > 0.35 && this.rng.chance(0.006)) return go(false, { ...tgt!.pos }, 0.05);
    } else if (me.nade === T.Haze) {
      // Covering a retreat: drop it between us and them.
      if (ready && this.losing(tgt!) && d < 28 && this.rng.chance(0.05 * (0.3 + t))) {
        const mid = add(me.pos, scale(norm(sub(tgt!.pos, me.pos)), Math.min(4, d / 2)));
        return go(t > 0.7, mid, 0.05);
      }
    } else if (me.nade === T.Mine) {
      if (tgt && seen) return;
      const near = (pos: V3) => distXZ(me.pos, pos) < 3 && Math.abs(me.pos.y - pos.y) < 1;
      const spot = w.pickups.some((pk) => (pk.def.kind === 'hydra' || pk.def.kind === 'rail' || pk.def.kind === 'shield' || pk.def.kind === 'mortar') && near(pk.def.pos));
      const guarding = this.goalKind === 'guard' || this.goalKind === 'contest';
      const crowded = w.mines.some((m) => m.team === me.team && distXZ(m.pos, me.pos) < 6);
      if ((spot || guarding) && me.onGround && !crowded && this.rng.chance(0.02)) return go(false, null, 0.05);
    }
  }

  private preferredRange(): number {
    const me = this.me;
    if (me.weapon === W.Scatter) return 6;
    if (me.weapon === W.Smg) return 9;
    if (me.weapon === W.Rail) return 32;
    if (me.weapon === W.Mortar) return 13;
    if (me.weapon === W.Hydra) return 14;
    if (me.weapon === W.Blade) return 1.2;
    if (me.weapon === W.Pistol) return 20 - this.profile.aggression * 6;
    return 16 - this.profile.aggression * 6;
  }

  /** Clearly worse off than the target (and it's facing us). */
  private losing(tgt: Player): boolean {
    const me = this.me;
    const mine = me.health + me.armour * 0.66 + me.shield;
    const theirs = tgt.health + tgt.armour * 0.66 + tgt.shield;
    return mine < 45 && mine < theirs * 0.7;
  }

  /** A nearby nav node the target can't see, preferably away from it. */
  private findCover(tgt: Player): V3 | null {
    const w = this.world;
    const me = this.me;
    const from = w.eye(tgt);
    let best: V3 | null = null;
    let bestScore = Infinity;
    let checks = 0;
    for (const n of this.nav.nodes) {
      if (n.dead) continue;
      const d = distXZ(n.pos, me.pos);
      if (d < 1.5 || d > 11 || Math.abs(n.pos.y - me.pos.y) > 1.5) continue;
      const away = distXZ(n.pos, tgt.pos) - distXZ(me.pos, tgt.pos);
      if (away < -2) continue; // not towards them
      const score = d - away * 0.5;
      if (score >= bestScore) continue;
      if (++checks > 24) break;
      if (w.col.clear(from, { x: n.pos.x, y: n.pos.y + 1.2, z: n.pos.z })) continue;
      best = n.pos;
      bestScore = score;
    }
    return best;
  }

  /**
   * Best available pickup of these kinds within maxDist (path-ish distance: a
   * climb costs extra, a bigger pickup counts as nearer). `roaming`: skip the
   * spot we're standing on (else a bot that doesn't need it loiters there).
   */
  private bestPickup(kinds: PickupKind[], maxDist: number, soonSecs = 0, any = false, roaming = false): number {
    const w = this.world;
    const me = this.me;
    let best = -1;
    let bestD = Infinity;
    w.pickups.forEach((pk, i) => {
      if (!kinds.includes(pk.def.kind)) return;
      if (!pk.available && pk.timer > soonSecs) return;
      if (!any && !w.wants(me, pk.def.kind)) return;
      if (this.board.claimedByOther(i, this.id, w.time)) return;
      const flat = distXZ(me.pos, pk.def.pos);
      if (roaming && flat < 4) return;
      const d = (flat + Math.abs(me.pos.y - pk.def.pos.y) * 1.5) * PICKUP_PULL[pk.def.kind];
      if (d < maxDist && d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  private setPickupGoal(i: number): void {
    this.board.claim(i, this.id, this.world.time);
    this.setGoal('pickup', this.world.pickups[i].def.pos);
  }

  private setGoal(kind: GoalKind, pos: V3): void {
    const moved = !this.goal || distXZ(this.goal, pos) > 3 || kind !== this.goalKind;
    this.goalKind = kind;
    this.goal = { ...pos };
    if (moved || this.repathT <= 0) this.repath();
  }

  private repath(): void {
    if (!this.goal) return;
    const from = nearestNode(this.nav, this.me.pos);
    const to = nearestNode(this.nav, this.goal);
    const w = this.world;
    const tgt = this.target >= 0 ? w.players[this.target] : null;
    // Retreating: steer clear of the enemy.
    const avoid =
      this.goalKind === 'pickup' && tgt && this.visible.has(tgt.id) ? (n: number) => (distXZ(this.nav.nodes[n].pos, tgt.pos) < 8 ? 1.5 : 0) : undefined;
    this.path = findPath(this.nav, from, to, avoid, this.world.assault ? this.blocked : undefined) ?? [];
    this.pathI = this.path.length > 1 ? 1 : 0;
    this.repathT = 2 + this.rng.next();
    this.jumpedLink = -1;
  }

  // ---------------------------------------------------------------- weapons

  private chooseWeapon(dt: number, tgt: Player | null, seen: boolean, inp: Input): void {
    const me = this.me;
    this.weaponT -= dt;
    if (this.weaponT <= 0 && me.load === 0) {
      this.weaponT = 0.3 + this.rng.next() * 0.2;
      const has = (i: number) => me.has[i] && me.ammo[i] > 0;
      const t = this.profile.tactics;
      if (tgt && seen) {
        const d = dist(me.pos, tgt.pos);
        const score = WEAPONS.map(() => -1);
        // Carbine rounds fall off past ~22 m (CARBINE.falloff): it's a close/mid gun.
        score[W.Carbine] = has(W.Carbine) ? (d < 8 ? 0.6 : d < 24 ? 0.85 : d < 38 ? 0.6 : 0.4) - (me.ammo[W.Carbine] < 25 ? 0.15 : 0) : -1;
        // Scatter: pellets point blank, breach slug (alt) as a heavy mid-range poke; smarter bots know the slug.
        const slugs = me.ammo[W.Scatter] >= 4;
        score[W.Scatter] = has(W.Scatter) ? (d < 9 ? 1.1 : d < 12 ? 0.8 : d < 34 && slugs ? 0.5 + t * 0.25 : 0.1) : -1;
        const below = tgt.pos.y <= me.pos.y + 1;
        score[W.Hydra] = has(W.Hydra) ? (d < 4.5 ? 0 : d < 25 ? (below ? 1.0 : 0.75) : 0.5) : -1;
        // Flechette SMG: the close-to-mid hose; falls off hard past ~14 m.
        score[W.Smg] = has(W.Smg) ? (d < 5 ? 0.95 : d < 15 ? 1.0 : d < 25 ? 0.65 : 0.25) - (me.ammo[W.Smg] < 30 ? 0.15 : 0) : -1;
        // Rail Rifle: the long-range pick (useless point blank while it charges).
        score[W.Rail] = has(W.Rail) ? (d > 30 ? 1.3 : d > 18 ? 1.0 + t * 0.15 : d > 10 ? 0.55 : 0.1) : -1;
        // Arc Mortar: lobbed splash, best on someone below or at the same height.
        score[W.Mortar] = has(W.Mortar) ? (d < 5 ? 0 : d < 22 ? (below ? 1.1 : 0.8) : 0.4) : -1;
        // Coil Pistol: the fallback when dry, and the accurate choice far out.
        score[W.Pistol] = d > 30 ? 0.75 : d > 20 ? 0.5 : 0.3;
        if (me.weapon === W.Pistol && me.reloadT > 0 && d < 30) score[W.Pistol] -= 0.3;
        // Arc Blade: in their face, out of everything else, or a back turned to us.
        const primaries = has(W.Carbine) || has(W.Scatter) || has(W.Hydra) || has(W.Smg) || has(W.Rail) || has(W.Mortar);
        score[W.Blade] = d < 2.2 ? 0.85 + this.profile.aggression * 0.4 : !primaries && d < 7 ? 1.0 : -1;
        if (d < 9 && this.backTurned(tgt) && (t > 0.35 || this.profile.aggression > 0.8)) score[W.Blade] = 1.25;
        score[me.weapon] += 0.1;
        let best = 0;
        for (let i = 1; i < score.length; i++) if (score[i] > score[best]) best = i;
        this.wantWeapon = best;
      } else if (this.genAim) {
        // On the generator: Hydra from a safe distance, else the carbine (EMP charges overload it).
        const d = dist(me.pos, this.genAim);
        this.wantWeapon = has(W.Hydra) && d > 6 ? W.Hydra : has(W.Mortar) && d > 6 ? W.Mortar : has(W.Carbine) ? W.Carbine : has(W.Smg) ? W.Smg : has(W.Scatter) ? W.Scatter : W.Pistol;
      } else if (this.mineAim) {
        this.wantWeapon = has(W.Carbine) ? W.Carbine : has(W.Smg) ? W.Smg : W.Pistol;
      } else {
        this.wantWeapon = has(W.Hydra) ? W.Hydra : has(W.Mortar) ? W.Mortar : has(W.Carbine) ? W.Carbine : has(W.Smg) ? W.Smg : has(W.Scatter) ? W.Scatter : W.Pistol;
      }
    }
    // Never switch away mid rail charge (it would waste it).
    if (this.wantWeapon !== me.weapon && me.railCharge <= 0) inp.weapon = this.wantWeapon;
    // Top the pistol up between fights.
    if (me.weapon === W.Pistol && !seen && me.ammo[W.Pistol] < PISTOL.mag) inp.reload = true;
  }

  /** Target is looking away from us (its uplink spine is exposed). */
  private backTurned(tgt: Player): boolean {
    const me = this.me;
    const fx = -Math.sin(tgt.yaw);
    const fz = -Math.cos(tgt.yaw);
    const dx = me.pos.x - tgt.pos.x;
    const dz = me.pos.z - tgt.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    return (fx * dx + fz * dz) / d < -0.3;
  }

  // -------------------------------------------------------------------- aim

  private aimPoint(tgt: Player): V3 {
    const w = this.world;
    const me = this.me;
    const top = tgt.pos.y + tgt.height;
    if (me.weapon === W.Hydra) {
      // Lead the target (better bots lead better); aim at the feet when it's on
      // the ground (splash), and at where it will come down when it's in the air.
      const eye = w.eye(me);
      let t = dist(eye, tgt.pos) / HYDRA.speed;
      let p = tgt.pos;
      for (let i = 0; i < 2; i++) {
        const lt = t * this.profile.lead;
        p = add(tgt.pos, { x: tgt.vel.x * lt, y: 0, z: tgt.vel.z * lt });
        t = dist(eye, p) / HYDRA.speed;
      }
      const lt = t * this.profile.lead;
      if (tgt.onGround) p.y = tgt.pos.y + 0.15;
      else {
        p.y = tgt.pos.y + tgt.vel.y * lt - 0.5 * MOVE.gravity * lt * lt + tgt.height * 0.4;
        if (this.profile.tactics > 0.4) {
          const floor = w.col.groundBelow({ x: p.x, y: tgt.pos.y + 0.5, z: p.z }, 8);
          if (floor !== null && p.y < floor + 0.15) p.y = floor + 0.15;
        }
      }
      return p;
    }
    if (me.weapon === W.Mortar) {
      // Lob at the feet; lead a little (charges are slow and bounce).
      const eye = w.eye(me);
      const t = distXZ(eye, tgt.pos) / MORTAR.speed;
      const lt = t * this.profile.lead * 0.6;
      const at = { x: tgt.pos.x + tgt.vel.x * lt, y: tgt.pos.y + 0.2, z: tgt.pos.z + tgt.vel.z * lt };
      return lobPoint(eye, at, MORTAR.speed, MORTAR.up);
    }
    const head = me.weapon === W.Carbine || me.weapon === W.Pistol || me.weapon === W.Rail || me.weapon === W.Smg;
    const y = this.aimHead && head ? top - 0.2 : tgt.pos.y + tgt.height * 0.6;
    return { x: tgt.pos.x, y, z: tgt.pos.z };
  }

  private aim(dt: number, tgt: Player | null, seen: boolean): void {
    const w = this.world;
    const me = this.me;
    const eye = w.eye(me);
    let desired: { yaw: number; pitch: number } | null = null;

    if (this.throwPlan) {
      // Winding up a throw: lob it at the plan's spot (or straight down for a mine).
      const at = this.throwPlan.at;
      if (!at) desired = { yaw: this.yaw, pitch: -1.35 };
      else {
        const roll = this.throwPlan.alt && me.nade !== T.Haze;
        desired = anglesFromDir(sub(lobPoint(eye, at, roll ? THROW.roll.speed : THROW.speed, roll ? THROW.roll.up : THROW.up), eye));
      }
    } else if ((!tgt || !seen) && this.mineAim) {
      desired = anglesFromDir(sub(this.mineAim.pos, eye));
    } else if (tgt && seen && w.time - this.acquiredAt > this.profile.reaction * 0.5) {
      // Reaction lag: the bot tracks a smoothed (late) estimate of where the target is.
      const actual = this.aimPoint(tgt);
      if (!this.trackPos) this.trackPos = { ...actual };
      const k = clamp(dt / Math.max(0.05, this.profile.reaction * 0.45), 0, 1);
      this.trackPos = add(this.trackPos, scale(sub(actual, this.trackPos), k));
      desired = anglesFromDir(sub(this.trackPos, eye));

      // Wandering error, larger against fast sideways movers, settling while tracking.
      this.errT -= dt;
      if (this.errT <= 0) {
        this.errT = 0.25 + this.rng.next() * 0.35;
        const toT = norm(sub(tgt.pos, me.pos));
        const lateral = Math.hypot(tgt.vel.x - toT.x * dot(tgt.vel, toT), tgt.vel.z - toT.z * dot(tgt.vel, toT));
        const tracking = clamp(1.6 - (w.time - this.acquiredAt) * 0.8, 0.6, 1.6);
        const e = this.profile.aimError * (1 + (lateral / MOVE.run) * 0.9) * tracking * (me.scrambleT > 0 ? 3 : 1);
        this.errTargetYaw = (this.rng.next() * 2 - 1) * e;
        this.errTargetPitch = (this.rng.next() * 2 - 1) * e * 0.6;
      }
      const s = clamp(dt * 4, 0, 1);
      this.errYaw += (this.errTargetYaw - this.errYaw) * s;
      this.errPitch += (this.errTargetPitch - this.errPitch) * s;
      desired.yaw += this.errYaw;
      desired.pitch += this.errPitch;
    } else {
      this.trackPos = null;
      if (this.genAim) {
        desired = anglesFromDir(sub(this.genAim, eye));
      } else if (this.lastKnown && w.time - this.lastKnownT < 4) {
        desired = anglesFromDir(sub({ ...this.lastKnown, y: this.lastKnown.y + 1.3 }, eye));
      } else {
        // Look where we're going.
        const next = this.nextWaypoint();
        if (next && distXZ(next, me.pos) > 0.5) {
          const a = anglesFromDir(sub({ x: next.x, y: next.y + 1.5, z: next.z }, eye));
          desired = { yaw: a.yaw, pitch: a.pitch * 0.4 };
        }
      }
    }
    if (!desired) return;
    const turn = this.profile.turnRate * dt;
    const dy = wrapAngle(desired.yaw - this.yaw);
    // Ease in near the target so aim doesn't jitter.
    this.yaw = wrapAngle(this.yaw + clamp(dy * clamp(dt * 12, 0, 1) + Math.sign(dy) * Math.min(Math.abs(dy) * 0.2, turn * 0.5), -turn, turn));
    const dp = desired.pitch - this.pitch;
    this.pitch = clamp(this.pitch + clamp(dp * clamp(dt * 12, 0, 1), -turn, turn), -1.4, 1.4);
  }

  // ------------------------------------------------------------------ shoot

  private shoot(tgt: Player | null, seen: boolean, inp: Input): void {
    const w = this.world;
    const me = this.me;
    if (me.weapon === W.Hydra && me.has[W.Hydra]) {
      // Preload a volley when expecting someone round the corner.
      const expecting = !seen && this.lastKnown && w.time - this.lastKnownT < 4 && distXZ(me.pos, this.lastKnown) < 25;
      if (expecting && this.profile.aggression > 0.35 && me.refireT <= 0) {
        inp.alt = true;
        return;
      }
    }
    // Sticky charge out: set it off when an enemy we can see is next to it.
    if (me.weapon === W.Mortar) {
      for (const pr of w.projectiles) {
        if (pr.kind !== 'sticky' || pr.owner !== me.id || pr.age < MORTAR.sticky.arm) continue;
        const r = MORTAR.sticky.radius * 0.7;
        const victim = [...this.visible].some((id) => dist(w.center(w.players[id]), pr.pos) < r);
        if (!victim) continue;
        if (dist(w.center(me), pr.pos) > r) inp.alt = true;
        return;
      }
    }
    if (!tgt || !seen) {
      // Holding a volley with nobody in sight: keep holding briefly (world auto-releases).
      if (me.load > 0) inp.alt = true;
      // A rail charge is kept for when they show again (briefly: then it lets it go).
      if (me.railCharge > 0 && w.time - this.lastKnownT < 2) inp.fire = true;
      return;
    }
    if (me.weapon === W.Rail) inp.ads = true;
    if (w.time - this.acquiredAt < this.profile.reaction) {
      if (me.load > 0) inp.alt = true;
      return;
    }
    const eye = w.eye(me);
    const d = dist(eye, w.center(tgt));
    const view = dirFromAngles(this.yaw, this.pitch);

    if (me.weapon === W.Hydra) {
      const p = this.aimPoint(tgt);
      const off = Math.acos(clamp(dot(view, norm(sub(p, eye))), -1, 1));
      const safe = d > 4.5 && !w.col.ray(eye, view, 4.5);
      if (me.load > 0) {
        // Release the volley once lined up (tight cluster against a single target).
        inp.alt = !(off < Math.atan2(2, d) + 0.03 && safe);
        inp.fire = true;
        return;
      }
      // Splash forgives a near miss: anything within ~1.5 m of the aim point will do.
      if (off < Math.atan2(1.5, d) + 0.02 && safe) inp.fire = true;
      return;
    }
    if (me.weapon === W.Mortar) {
      const p = this.aimPoint(tgt);
      const off = Math.acos(clamp(dot(view, norm(sub(p, eye))), -1, 1));
      if (off > Math.atan2(1.6, d) + 0.03 || d < 4.5) return;
      const stickyOut = w.projectiles.some((pr) => pr.kind === 'sticky' && pr.owner === me.id);
      // Smarter bots stick one on a slow or cornered target and wait for it to come close.
      if (!stickyOut && d < 14 && Math.hypot(tgt.vel.x, tgt.vel.z) < 4 && me.ammo[W.Mortar] >= MORTAR.sticky.cost && this.rng.chance(0.02 * this.profile.tactics)) inp.alt = true;
      else inp.fire = true;
      return;
    }
    if (me.weapon === W.Rail) {
      // Hold the charge; let go once lined up and charged enough (unhurried bots wait for full).
      if (me.railCharge <= 0) this.railWant = tgt.lastAttacker === me.id || d < 18 ? 0.35 + this.profile.tactics * 0.4 : 1;
      const aim = this.aimPoint(tgt);
      const off = Math.acos(clamp(dot(view, norm(sub(aim, eye))), -1, 1));
      // "Lined up" = within the chest, plus a bit of the bot's own wobble (it won't wait for perfect).
      const on = off < Math.atan2(0.5, d) + this.profile.aimError * 0.35;
      inp.fire = !(on && me.railCharge >= this.railWant);
      return;
    }
    if (me.weapon === W.Smg) {
      const off = Math.acos(clamp(dot(view, norm(sub(w.center(tgt), eye))), -1, 1));
      if (off > Math.atan2(0.8, d) + 0.02) return;
      inp.fire = true;
      // Ricochet darts now and then (smarter bots in tight spaces).
      if (me.ricochetCd <= 0 && me.ammo[W.Smg] > 60 && d < 15 && this.rng.chance(0.004 * this.profile.tactics)) inp.alt = true;
      return;
    }
    if (me.weapon === W.Blade) {
      const off = Math.acos(clamp(dot(view, norm(sub(w.center(tgt), eye))), -1, 1));
      if (off > Math.atan2(1.0, d) + 0.12) return;
      const flat = distXZ(me.pos, tgt.pos);
      if (flat < BLADE.range + 0.2) inp.fire = true;
      else if (flat < 4.8 && me.lungeCd <= 0 && Math.abs(tgt.pos.y - me.pos.y) < 1.2) inp.alt = true;
      return;
    }
    const tol = Math.atan2(me.weapon === W.Scatter && d < 12 ? 1.4 : me.weapon === W.Pistol && me.fanning ? 1.2 : 0.6, d) + 0.01;
    const off = Math.acos(clamp(dot(view, norm(sub(w.center(tgt), eye))), -1, 1));
    if (off > tol) return;
    if (me.weapon === W.Scatter) {
      if (d > 11) inp.alt = true; // breach slug at range
      else inp.fire = true;
    } else if (me.weapon === W.Pistol) {
      // Fan fire point blank with a decent magazine, careful shots otherwise.
      if (d < 7 && me.ammo[W.Pistol] >= 4 && !me.fanning) inp.alt = true;
      else inp.fire = true;
    } else {
      inp.fire = true;
      // EMP charge against heavily armoured/shielded targets at mid range.
      if (me.empT <= 0 && d > 6 && d < 20 && (tgt.armour + tgt.shield >= 50 || this.rng.chance(0.01))) inp.alt = true;
    }
  }

  // ------------------------------------------------------------------- move

  private nextWaypoint(): V3 | null {
    if (this.pathI < this.path.length) return this.nav.nodes[this.path[this.pathI]].pos;
    return this.goal;
  }

  private move(dt: number, tgt: Player | null, seen: boolean, inp: Input): void {
    const w = this.world;
    const me = this.me;
    this.repathT -= dt;
    if (this.goal && this.repathT <= 0) this.repath();

    // Advance along the path.
    let wishX = 0;
    let wishZ = 0;
    while (this.pathI < this.path.length) {
      const n = this.nav.nodes[this.path[this.pathI]].pos;
      const close = distXZ(me.pos, n) < (this.pathI === this.path.length - 1 ? 0.6 : 1.0) && Math.abs(me.pos.y - n.y) < 1.6;
      if (!close) break;
      this.pathI++;
      this.jumpedLink = -1;
    }
    const next = this.pathI < this.path.length ? this.nav.nodes[this.path[this.pathI]].pos : this.goalKind !== 'engage' ? this.goal : null;
    if (next) {
      const dx = next.x - me.pos.x;
      const dz = next.z - me.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.3) {
        wishX = dx / d;
        wishZ = dz / d;
      }
      // Jump links: hop at the start.
      if (this.pathI > 0 && this.pathI < this.path.length && me.onGround && this.jumpedLink !== this.pathI) {
        const from = this.path[this.pathI - 1];
        const link = this.nav.nodes[from].links.find((l) => l.to === this.path[this.pathI]);
        if (link?.jump && distXZ(me.pos, this.nav.nodes[from].pos) < 1.4) {
          inp.jump = true;
          this.jumpedLink = this.pathI;
        }
      }
    }
    if (this.pathI >= this.path.length && this.goalKind === 'pickup') this.goalT = Math.min(this.goalT, 0.1);

    // In a fight: strafe around the target.
    if (tgt && seen && me.weapon === W.Blade && this.goalKind !== 'cover') {
      // Blade: close straight in, swinging round to its back when it isn't looking.
      let aim = tgt.pos;
      const d = distXZ(me.pos, tgt.pos);
      if (this.profile.tactics > 0.35 && this.backTurned(tgt) && d > 2.5) {
        aim = { x: tgt.pos.x + Math.sin(tgt.yaw) * 1.5, y: tgt.pos.y, z: tgt.pos.z + Math.cos(tgt.yaw) * 1.5 };
      }
      const to = norm(sub(aim, me.pos));
      this.strafeT -= dt;
      if (this.strafeT <= 0) {
        this.strafeT = 0.3 + this.rng.next() * 0.5;
        if (this.rng.chance(0.5)) this.strafe = -this.strafe;
      }
      const weave = d > 3 ? 0.35 * this.profile.tactics : 0;
      wishX = to.x - to.z * this.strafe * weave;
      wishZ = to.z + to.x * this.strafe * weave;
    } else if (tgt && seen) {
      this.strafeT -= dt;
      if (this.strafeT <= 0) {
        // Smarter bots vary the rhythm more, so their strafe is harder to track.
        const t = this.profile.tactics;
        this.strafeT = 0.35 + this.rng.next() * (0.8 - t * 0.35) + (this.rng.chance(t * 0.3) ? 0.6 : 0);
        if (this.rng.chance(0.6)) this.strafe = -this.strafe;
      }
      const to = norm(sub(tgt.pos, me.pos));
      const sideW = 0.55 + this.profile.tactics * 0.45;
      const side = { x: -to.z * this.strafe * sideW, z: to.x * this.strafe * sideW };
      const d = distXZ(me.pos, tgt.pos);
      const want = this.preferredRange();
      const push = d > want + 3 ? 0.6 : d < want - 3 ? -0.7 : 0;
      // Hackers and contesters fight their way onto the objective; guards hold loosely.
      const k = this.goalKind;
      const pathW = k === 'pickup' || k === 'engage' ? 0.8 : k === 'cover' ? 1.6 : k === 'hack' || k === 'contest' ? 1.2 : k === 'attack' ? 0.9 : k === 'guard' ? 0.5 : 0.3;
      wishX = wishX * pathW + side.x + to.x * push * (1 - Math.min(1, pathW));
      wishZ = wishZ * pathW + side.z + to.z * push * (1 - Math.min(1, pathW));
      // Don't strafe off a ledge by accident.
      const l = Math.hypot(wishX, wishZ) || 1;
      const ahead = { x: me.pos.x + (wishX / l) * 1.2, y: me.pos.y + 0.2, z: me.pos.z + (wishZ / l) * 1.2 };
      if (me.onGround && w.col.groundBelow(ahead, 1.2) === null) {
        this.strafe = -this.strafe;
        wishX -= side.x * 2;
        wishZ -= side.z * 2;
      }
      // Hop now and then (harder to hit), more for aggressive bots.
      if (me.onGround && this.rng.chance(0.004 + this.profile.aggression * 0.006)) inp.jump = true;
    }

    // World direction → stick (relative to where the bot is looking).
    const l = Math.hypot(wishX, wishZ);
    if (l > 0.05) {
      wishX /= l;
      wishZ /= l;
      const sy = Math.sin(this.yaw);
      const cy = Math.cos(this.yaw);
      inp.mz = -sy * wishX - cy * wishZ;
      inp.mx = cy * wishX - sy * wishZ;
    }

    // Stuck?
    const moving = l > 0.05;
    const hs = Math.hypot(me.vel.x, me.vel.z);
    if (moving && hs < 1.5 && me.onGround) {
      this.stuckT += dt;
      if (this.stuckT > 0.6) {
        inp.jump = true;
        this.stuckT = 0;
        this.repathT = 0;
        if (this.rng.chance(0.3)) this.goal = null;
      }
    } else {
      this.stuckT = 0;
    }
  }

  // ------------------------------------------------------------------ evade

  private evade(tgt: Player | null, seen: boolean, inp: Input): void {
    const w = this.world;
    const me = this.me;
    if (me.dodgeCd > 0 || !me.onGround || me.recoverT > 0) return;
    const c = w.center(me);
    // A charge or grenade about to go off next to us: get clear.
    for (const pr of w.projectiles) {
      if (pr.team === me.team || this.dodged.has(pr.id) || pr.fuse <= 0 || pr.stuckTo === me.id) continue;
      if (pr.kind !== 'shard' && pr.kind !== 'mortar' && pr.kind !== 'sticky') continue;
      const away = sub(c, pr.pos);
      const dd = Math.hypot(away.x, away.y, away.z);
      if (dd > 4.5 || (pr.kind !== 'sticky' && pr.fuse - pr.age > 1.1)) continue;
      this.dodged.add(pr.id);
      if (!this.rng.chance(this.profile.evasion)) continue;
      inp.dodge = this.dodgeToward(away.x || 1, away.z);
      return;
    }
    for (const pr of w.projectiles) {
      if (pr.team === me.team || this.dodged.has(pr.id)) continue;
      const toMe = sub(c, pr.pos);
      const sp = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z);
      const dir = norm(pr.vel);
      const along = dot(toMe, dir);
      if (along < 0 || along > 16) continue;
      const tHit = along / sp;
      const miss = Math.hypot(...([toMe.x - dir.x * along, toMe.y - dir.y * along, toMe.z - dir.z * along] as const));
      if (tHit > 0.7 || miss > 3) continue;
      this.dodged.add(pr.id);
      if (!this.rng.chance(this.profile.evasion)) continue;
      // Dodge sideways, away from the line of the shot.
      const side = { x: -dir.z, z: dir.x };
      const away = side.x * (toMe.x - dir.x * along) + side.z * (toMe.z - dir.z * along) >= 0 ? 1 : -1;
      inp.dodge = this.dodgeToward(side.x * away, side.z * away);
      return;
    }
    // A blade lunging at us: get out of the way.
    if (tgt && seen && tgt.alive && tgt.lungeT > 0 && distXZ(tgt.pos, me.pos) < 6 && !this.dodged.has(-1 - tgt.id)) {
      this.dodged.add(-1 - tgt.id);
      if (this.rng.chance(this.profile.evasion * 0.8)) {
        const to = norm(sub(me.pos, tgt.pos));
        const s = this.rng.chance(0.5) ? 1 : -1;
        inp.dodge = this.dodgeToward(-to.z * s, to.x * s);
        return;
      }
    }
    if (tgt && tgt.lungeT <= 0) this.dodged.delete(-1 - tgt.id);
    // Under fire from a visible enemy who's lined up on us: sometimes dodge.
    if (tgt && seen && tgt.alive) {
      const view = dirFromAngles(tgt.yaw, tgt.pitch);
      const toMe = norm(sub(c, w.eye(tgt)));
      if (dot(view, toMe) > 0.995 && w.time - tgt.lastFireT < 0.3 && this.rng.chance(this.profile.evasion * 0.04)) {
        inp.dodge = this.rng.chance(0.5) ? Dodge.Left : Dodge.Right;
      }
    }
  }

  /** Dodge code for a world direction, relative to the bot's facing. */
  private dodgeToward(x: number, z: number): number {
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    const fwd = -sy * x - cy * z;
    const right = cy * x - sy * z;
    if (Math.abs(fwd) > Math.abs(right)) return fwd > 0 ? Dodge.Forward : Dodge.Back;
    return right > 0 ? Dodge.Right : Dodge.Left;
  }
}
