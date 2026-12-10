// Practice mode on the Firing Range: you alone against training dummies (team 1)
// in drills. Sim-side and deterministic like Match: dummies are scripted frames
// driven by Inputs (stand, strafe, crouch-peek, jump, dodge; face you, face away
// or spin), the Duel drill runs real bots, and the controller keeps the numbers
// a range is for: shots, hits, headshots, damage, kills and time-to-kill per
// weapon and per attack, plus the movement course's clock.
//
// The client (src/client/practice*.ts) owns the menu, HUD card, damage numbers
// and in-world labels; it only reads this state and calls the methods here.

import { Bot, COMPANY_NAMES, makeProfile, TeamBoard, type Difficulty } from './bot.ts';
import type { Box, V3 } from './math.ts';
import { dist, wrapAngle } from './math.ts';
import { Match } from './match.ts';
import type { PracticeDef, PracticePost, SpawnPoint } from './map.ts';
import { Rng } from './rng.ts';
import { RULES, T, THROWABLES, W, WEAPONS } from './weapons.ts';
import { Dodge, idleInput, TICK, type Input, type KillWeapon, type Player } from './world.ts';

export type DrillId = 'lanes' | 'cqb' | 'duel' | 'course' | 'free';
export type DummyMove = 'still' | 'strafe' | 'crouch' | 'jump' | 'dodge';
export type DummyFace = 'you' | 'away' | 'spin';
export type DummyKit = 'bare' | 'plated' | 'shielded';

export const DRILLS: { id: DrillId; name: string; note: string }[] = [
  { id: 'lanes', name: 'Target lanes', note: 'Dummies at 10 to 100 m. Range, recoil, headshots, rail charge, mortar arcs.' },
  { id: 'cqb', name: 'Close quarters', note: 'Clear the kill house: blade, Scatter, SMG, grenades round corners. Set them facing away for spine cuts.' },
  { id: 'duel', name: 'Duel', note: 'Live bots that fight back, in the arena behind the backstop.' },
  { id: 'course', name: 'Movement course', note: 'Slalom, crate climb, gap jump, jump pad, sprint. Beat your time.' },
  { id: 'free', name: 'Free roam', note: 'The whole range, no targets.' },
];

export const DUMMY_MOVES: { id: DummyMove; name: string }[] = [
  { id: 'still', name: 'Stand still' },
  { id: 'strafe', name: 'Strafe' },
  { id: 'crouch', name: 'Crouch-peek' },
  { id: 'jump', name: 'Jump' },
  { id: 'dodge', name: 'Dodge' },
];
export const DUMMY_FACES: { id: DummyFace; name: string }[] = [
  { id: 'you', name: 'Face you' },
  { id: 'away', name: 'Face away' },
  { id: 'spin', name: 'Turn slowly' },
];
export const DUMMY_KITS: { id: DummyKit; name: string; note: string }[] = [
  { id: 'bare', name: 'Bare', note: '100 integrity' },
  { id: 'plated', name: 'Plated', note: '+100 plating' },
  { id: 'shielded', name: 'Overshield', note: '+100 plating +100 overshield' },
];

export interface PracticeSettings {
  drill: DrillId;
  move: DummyMove;
  face: DummyFace;
  kit: DummyKit;
  /** Seconds before a severed dummy stands back up. */
  respawn: number;
  /** Dummies heal back to their kit after this long without a hit (0 = never). */
  regen: number;
  duelBots: number;
  duelSkill: Difficulty;
  /** The throwable you carry (T.*). */
  nade: number;
  infiniteAmmo: boolean;
  invulnerable: boolean;
}

export const DEFAULT_PRACTICE: PracticeSettings = {
  drill: 'lanes',
  move: 'still',
  face: 'you',
  kit: 'bare',
  respawn: 1.5,
  regen: 3,
  duelBots: 1,
  duelSkill: 'normal',
  nade: T.Shard,
  infiniteAmmo: true,
  invulnerable: false,
};

/** Most dummies any drill uses (team 1's frames). */
export const MAX_DUMMIES = 8;
export const MAX_DUEL_BOTS = 3;

/** Stats rows: the 8 weapon slots, then throwables. */
export const THROW_ROW = WEAPONS.length;

/** Which stats row each kill weapon (attack) counts under. */
export const ATTACK_ROW: Record<KillWeapon, number> = {
  carbine: W.Carbine,
  emp: W.Carbine,
  scatter: W.Scatter,
  slug: W.Scatter,
  hydra: W.Hydra,
  pistol: W.Pistol,
  fan: W.Pistol,
  blade: W.Blade,
  lunge: W.Blade,
  spine: W.Blade,
  smg: W.Smg,
  ricochet: W.Smg,
  rail: W.Rail,
  mortar: W.Mortar,
  sticky: W.Mortar,
  shard: THROW_ROW,
  mine: THROW_ROW,
  fall: -1,
  sentry: -1,
  turret: -1,
  roadkill: -1,
  wreck: -1,
  apcgun: -1,
};

export interface RowStats {
  /** Trigger pulls (fire events) or throws / plants. */
  shots: number;
  /** Shots that connected: hits on one target in one tick count once (a Scatter blast is one hit). */
  hits: number;
  head: number;
  /** Damage dealt (before plating and overshield soak it). */
  damage: number;
  kills: number;
  /** Time-to-kill from the first hit on a fresh dummy: sum, count, best. */
  ttkSum: number;
  ttkN: number;
  ttkBest: number;
}

export interface AttackStats {
  hits: number;
  head: number;
  damage: number;
  kills: number;
}

export interface HitInfo {
  victim: number;
  kind: KillWeapon;
  damage: number;
  head: boolean;
  /** Metres from your eye to the target's centre. */
  dist: number;
  t: number;
}

export interface KillInfo {
  victim: number;
  kind: KillWeapon;
  head: boolean;
  /** Seconds from the first hit (0: one hit). */
  ttk: number;
  hits: number;
  damage: number;
  dist: number;
  t: number;
}

export interface PracticeStats {
  rows: RowStats[];
  attacks: Partial<Record<KillWeapon, AttackStats>>;
  lastHit: HitInfo | null;
  lastKill: KillInfo | null;
  since: number;
}

export interface CourseState {
  /** idle: walk to the start · armed: in the start zone · running · done (time = last). */
  phase: 'idle' | 'armed' | 'running' | 'done';
  /** Next checkpoint to touch. */
  next: number;
  t0: number;
  /** Split times (s from the start) at each checkpoint this run. */
  splits: number[];
  last: number;
  best: number;
}

export type PracticeEvent =
  | { type: 'course'; what: 'armed' | 'start' | 'checkpoint' | 'finish' | 'reset'; n: number; time: number; best: number; name: string };

const emptyRow = (): RowStats => ({ shots: 0, hits: 0, head: 0, damage: 0, kills: 0, ttkSum: 0, ttkN: 0, ttkBest: Infinity });

export function newStats(now = 0): PracticeStats {
  return { rows: Array.from({ length: THROW_ROW + 1 }, emptyRow), attacks: {}, lastHit: null, lastKill: null, since: now };
}

export function inZone(z: Box, p: V3): boolean {
  return p.x >= z.min.x && p.x <= z.max.x && p.z >= z.min.z && p.z <= z.max.z && p.y >= z.min.y && p.y <= z.max.y;
}

/** World-space wish direction → the Input's strafe/forward for a frame facing `yaw` (inverse of World.stepPlayer). */
export function stickFor(dx: number, dz: number, yaw: number): { mx: number; mz: number } {
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  return { mx: cy * dx - sy * dz, mz: -sy * dx - cy * dz };
}

/** A scripted dummy's little brain. */
interface Dummy {
  post: PracticePost | null;
  /** Strafe target: -1..1 of the post's sway, and when to pick a new one. */
  side: number;
  flipAt: number;
  crouch: boolean;
  crouchAt: number;
  hopAt: number;
  dodgeAt: number;
  spin: number;
  /** Live bot (Duel) instead of a script. */
  live: boolean;
  /** First hit since it was last whole: time, hits, damage (time-to-kill). */
  engaged: { t: number; hits: number; damage: number } | null;
}

export interface PracticeOptions {
  seed?: number;
  settings?: Partial<PracticeSettings>;
}

export class Practice extends Match {
  readonly def: PracticeDef;
  settings: PracticeSettings;
  stats: PracticeStats;
  course: CourseState = { phase: 'idle', next: 0, t0: 0, splits: [], last: 0, best: Infinity };
  /** Duel tally since the duel (re)started: [your kills, the bots' kills (and your own falls)]. */
  duel: [number, number] = [0, 0];
  /** Practice moments this tick (course clock), alongside world.events. */
  pevents: PracticeEvent[] = [];
  private dummies = new Map<number, Dummy>();
  private board = new TeamBoard();
  private prng: Rng;
  private seedN: number;
  /** Hits already counted this tick (victim:row), so pellets of one blast count once. */
  private hitKeys = new Set<string>();

  constructor(opts: PracticeOptions = {}) {
    const seed = opts.seed ?? 1;
    super({ map: 'range', difficulty: 'normal', humanTeam: 0, humanName: 'You', seed, teamSizes: [1, MAX_DUMMIES], scoreLimit: 1e9, timeLimit: 1e9 });
    const def = this.world.map.practice;
    if (!def) throw new Error('practice needs a practice map');
    this.def = def;
    this.prng = new Rng(seed * 31 + 7);
    this.seedN = seed;
    this.settings = { ...DEFAULT_PRACTICE, ...opts.settings };
    this.stats = newStats();
    for (const p of this.world.players) if (p.team === 1) this.dummies.set(p.id, this.freshDummy());
    this.world.spawnHook = (p) => this.spawnFor(p);
    this.setDrill(this.settings.drill);
    this.applyYou();
  }

  get me(): Player {
    return this.world.players[this.human];
  }

  /** Team 1 frames in use by the current drill. */
  activeDummies(): Player[] {
    return this.world.players.filter((p) => p.team === 1 && this.dummies.get(p.id)!.post !== null);
  }

  /** The drill's start (where you spawn). */
  startOf(drill: DrillId = this.settings.drill): SpawnPoint {
    return this.def[drill].start;
  }

  /** Change settings. A new drill moves you to its start and sets up its dummies. */
  apply(s: Partial<PracticeSettings>): void {
    const before = this.settings;
    this.settings = { ...before, ...s };
    const st = this.settings;
    if (st.drill !== before.drill || (st.drill === 'duel' && (st.duelBots !== before.duelBots || st.duelSkill !== before.duelSkill))) this.setDrill(st.drill);
    if (st.kit !== before.kit) for (const p of this.activeDummies()) if (p.alive && !this.dummies.get(p.id)!.live) this.applyKit(p);
    this.applyYou();
  }

  /** Back to the drill's start: you, the dummies (stood back up) and the course clock. */
  restartDrill(): void {
    this.setDrill(this.settings.drill);
  }

  resetStats(): void {
    this.stats = newStats(this.world.time);
    for (const d of this.dummies.values()) d.engaged = null;
  }

  /** Put your frame at the drill start, stopped and whole. */
  toStart(): void {
    const p = this.me;
    const s = this.startOf();
    if (!p.alive) {
      p.respawnAt = this.world.time;
      return;
    }
    p.pos = { ...s.pos };
    p.prevPos = { ...s.pos };
    p.vel = { x: 0, y: 0, z: 0 };
    p.yaw = s.yaw;
    p.pitch = 0;
    p.onGround = true;
    p.health = 100;
    this.setCourse('idle');
  }

  private freshDummy(): Dummy {
    return { post: null, side: 0, flipAt: 0, crouch: false, crouchAt: 0, hopAt: 0, dodgeAt: 0, spin: 0, live: false, engaged: null };
  }

  private setDrill(drill: DrillId): void {
    const w = this.world;
    const st = this.settings;
    const posts = drill === 'lanes' ? this.def.lanes.posts : drill === 'cqb' ? this.def.cqb.posts : [];
    const live = drill === 'duel' ? Math.max(1, Math.min(MAX_DUEL_BOTS, st.duelBots)) : 0;
    let i = 0;
    for (const p of w.players) {
      if (p.team !== 1) continue;
      // Quietly take every dummy off the range (no kill, no score), then stand up the ones this drill uses.
      p.alive = false;
      p.health = 0;
      for (const pr of w.projectiles) if (pr.owner === p.id) pr.dead = true;
      for (const m of w.mines) if (m.owner === p.id) m.dead = true;
      const d = this.freshDummy();
      d.spin = this.prng.range(-Math.PI, Math.PI);
      if (i < posts.length) {
        d.post = posts[i];
        p.name = posts[i].label;
      } else if (i < live) {
        d.live = true;
        d.post = { pos: { x: 0, y: 0, z: 0 }, label: COMPANY_NAMES[i], sway: 0 };
        p.name = COMPANY_NAMES[i];
        // A fresh brain at the chosen skill.
        const at = this.bots.findIndex((b) => b.id === p.id);
        const bot = new Bot(w, this.nav, this.board, p.id, makeProfile(p.name, st.duelSkill, this.prng), this.prng.int(1e9) + this.seedN);
        if (at >= 0) this.bots[at] = bot;
        else this.bots.push(bot);
      }
      this.dummies.set(p.id, d);
      p.respawnAt = d.post ? w.time : Infinity;
      i++;
    }
    this.duel = [0, 0];
    this.toStart();
    this.setCourse('idle');
  }

  /** Your loadout and switches: every weapon, the chosen throwable, invulnerability. */
  private applyYou(fresh = false): void {
    const w = this.world;
    const p = this.me;
    if (this.settings.invulnerable) w.invulnerable.add(p.id);
    else w.invulnerable.delete(p.id);
    if (!p.alive) return;
    // Every weapon, full (a fresh frame), and the chosen throwable.
    WEAPONS.forEach((wd, i) => {
      if (!p.has[i] || fresh) p.ammo[i] = wd.maxAmmo;
      p.has[i] = true;
    });
    const n = Math.max(0, Math.min(THROWABLES.length - 1, this.settings.nade));
    if (p.nade !== n) {
      p.cookT = -1;
      p.nade = n;
      p.nades = THROWABLES[n].max;
    } else if (p.cookT < 0) p.nades = Math.max(p.nades, THROWABLES[n].max);
  }

  private applyKit(p: Player): void {
    const k = this.settings.kit;
    p.health = 100;
    p.armour = k === 'bare' ? 0 : 100;
    p.shield = k === 'shielded' ? 100 : 0;
  }

  private spawnFor(p: Player): SpawnPoint | null {
    if (p.id === this.human) return this.startOf();
    const d = this.dummies.get(p.id);
    if (!d || d.live || !d.post) return null; // live bots: the arena's far end (map spawns[1])
    return { pos: { ...d.post.pos }, yaw: this.faceYaw(p, d.post.pos) };
  }

  private faceYaw(p: Player, from: V3): number {
    const to = this.me.pos;
    const yaw = Math.atan2(-(to.x - from.x), -(to.z - from.z));
    const f = this.settings.face;
    if (f === 'away') return wrapAngle(yaw + Math.PI);
    if (f === 'spin') return p.yaw;
    return yaw;
  }

  /** One fixed tick. */
  override step(humanInput?: Input): void {
    const w = this.world;
    const inputs: (Input | undefined)[] = [];
    if (!w.dev.freezeBots) {
      for (const p of w.players) {
        const d = this.dummies.get(p.id);
        if (!d || !d.post) continue;
        if (d.live) inputs[p.id] = this.bots.find((b) => b.id === p.id)?.think(TICK);
        else inputs[p.id] = this.dummyInput(p, d);
      }
    }
    inputs[this.human] = humanInput;
    this.pevents = [];
    this.hitKeys.clear();
    w.step(inputs);
    this.afterStep();
  }

  private dummyInput(p: Player, d: Dummy): Input {
    const w = this.world;
    const st = this.settings;
    if (!p.alive || !d.post) return idleInput(p.yaw, p.pitch);
    const t = w.time;
    let yaw = this.faceYaw(p, p.pos);
    if (st.face === 'spin') {
      d.spin = wrapAngle(d.spin + 0.9 * TICK);
      yaw = d.spin;
    }
    const inp = idleInput(yaw, 0);
    const post = d.post.pos;
    if (st.move !== 'still') {
      if (t >= d.flipAt) {
        // Mostly to the ends of its run, sometimes a short juke.
        d.side = this.prng.chance(0.75) ? (d.side > 0 ? -1 : 1) : this.prng.range(-1, 1);
        d.flipAt = t + this.prng.range(0.45, 1.5);
      }
      // Strafe across your line of fire (or along x if you're right on top of it).
      const you = this.me.pos;
      let ax = -(you.z - post.z);
      let az = you.x - post.x;
      const al = Math.hypot(ax, az);
      if (al < 0.5) {
        ax = 1;
        az = 0;
      } else {
        ax /= al;
        az /= al;
      }
      const tx = post.x + ax * d.side * d.post.sway - p.pos.x;
      const tz = post.z + az * d.side * d.post.sway - p.pos.z;
      const tl = Math.hypot(tx, tz);
      if (tl > 0.3) {
        const s = Math.min(1, tl / 1.2);
        const m = stickFor((tx / tl) * s, (tz / tl) * s, yaw);
        inp.mx = m.mx;
        inp.mz = m.mz;
      }
      if (st.move === 'crouch' && t >= d.crouchAt) {
        d.crouch = !d.crouch;
        d.crouchAt = t + (d.crouch ? this.prng.range(0.5, 1.2) : this.prng.range(0.4, 1.0));
      }
      if (st.move !== 'crouch') d.crouch = false;
      inp.crouch = d.crouch;
      if (st.move === 'jump' && p.onGround && t >= d.hopAt) {
        inp.jump = true;
        d.hopAt = t + this.prng.range(0.5, 1.3);
      }
      if (st.move === 'dodge' && p.onGround && t >= d.dodgeAt && tl > 1) {
        // Dodge the way it's heading: right or left of where it faces.
        const right = Math.cos(yaw) * tx - Math.sin(yaw) * tz;
        inp.dodge = right > 0 ? Dodge.Right : Dodge.Left;
        d.dodgeAt = t + this.prng.range(0.9, 2.2);
      }
    } else if (Math.hypot(p.pos.x - post.x, p.pos.z - post.z) > 0.6) {
      // Knocked off its spot: walk back.
      const dx = post.x - p.pos.x;
      const dz = post.z - p.pos.z;
      const l = Math.hypot(dx, dz);
      const m = stickFor((dx / l) * 0.6, (dz / l) * 0.6, yaw);
      inp.mx = m.mx;
      inp.mz = m.mz;
    }
    return inp;
  }

  private afterStep(): void {
    const w = this.world;
    const me = this.me;
    const st = this.stats;
    for (const e of w.events) {
      if (e.type === 'spawn') {
        const p = w.players[e.p];
        if (e.p === this.human) {
          this.applyYou(true);
          this.setCourse('idle');
        } else {
          const d = this.dummies.get(e.p);
          if (d) {
            d.engaged = null;
            if (!d.live) this.applyKit(p);
          }
        }
      } else if (e.type === 'fire' && e.p === this.human) {
        st.rows[e.weapon].shots++;
      } else if ((e.type === 'throw' || e.type === 'plant') && e.p === this.human) {
        st.rows[THROW_ROW].shots++;
      } else if (e.type === 'hit' && e.attacker === this.human && e.victim !== this.human) {
        const row = ATTACK_ROW[e.kind];
        const v = w.players[e.victim];
        const dd = me.alive ? dist(w.eye(me), w.center(v)) : 0;
        const a = (st.attacks[e.kind] ??= { hits: 0, head: 0, damage: 0, kills: 0 });
        const key = `${e.victim}:${row}`;
        const fresh = !this.hitKeys.has(key);
        this.hitKeys.add(key);
        if (row >= 0) {
          const r = st.rows[row];
          r.damage += e.damage;
          if (fresh) r.hits++;
          if (fresh && e.head) r.head++;
        }
        a.damage += e.damage;
        if (fresh) a.hits++;
        if (fresh && e.head) a.head++;
        st.lastHit = { victim: e.victim, kind: e.kind, damage: e.damage, head: e.head, dist: dd, t: w.time };
        const d = this.dummies.get(e.victim);
        if (d) {
          d.engaged ??= { t: w.time, hits: 0, damage: 0 };
          if (fresh) d.engaged.hits++;
          d.engaged.damage += e.damage;
        }
      } else if (e.type === 'kill') {
        const v = w.players[e.victim];
        const d = this.dummies.get(e.victim);
        if (d && !d.live) v.respawnAt = w.time + this.settings.respawn;
        if (e.killer === this.human && e.victim !== this.human) {
          const row = ATTACK_ROW[e.weapon];
          const g = d?.engaged ?? { t: w.time, hits: 1, damage: 0 };
          const ttk = w.time - g.t;
          if (row >= 0) {
            const r = st.rows[row];
            r.kills++;
            r.ttkSum += ttk;
            r.ttkN++;
            r.ttkBest = Math.min(r.ttkBest, ttk);
          }
          (st.attacks[e.weapon] ??= { hits: 0, head: 0, damage: 0, kills: 0 }).kills++;
          st.lastKill = { victim: e.victim, kind: e.weapon, head: e.head, ttk, hits: g.hits, damage: g.damage, dist: st.lastHit?.victim === e.victim ? st.lastHit.dist : 0, t: w.time };
        }
        if (d) d.engaged = null;
        if (this.settings.drill === 'duel') {
          if (d?.live && e.killer === this.human) this.duel[0]++;
          else if (e.victim === this.human) this.duel[1]++;
        }
        if (e.victim === this.human) this.setCourse('idle');
      }
    }

    // Dummies left alone heal back to their kit (so you can test a time-to-kill again without a kill).
    const regen = this.settings.regen;
    if (regen > 0) {
      for (const p of this.activeDummies()) {
        const d = this.dummies.get(p.id)!;
        if (!p.alive || d.live || w.time - p.hurtT < regen) continue;
        const k = this.settings.kit;
        if (p.health < 100 || p.armour < (k === 'bare' ? 0 : 100) || (k === 'shielded' && p.shield < 90)) this.applyKit(p);
        d.engaged = null;
      }
    }

    // Your ammo and throwables, topped up.
    if (me.alive && this.settings.infiniteAmmo) {
      for (let i = 0; i < WEAPONS.length; i++) if (me.has[i]) me.ammo[i] = Math.max(me.ammo[i], WEAPONS[i].maxAmmo);
      me.reloadT = 0;
      if (me.nade >= 0) me.nades = Math.max(me.nades, THROWABLES[me.nade].max);
    }
    if (me.alive) this.stepCourse();
  }

  private setCourse(phase: CourseState['phase']): void {
    const c = this.course;
    const was = c.phase;
    c.phase = phase;
    c.next = 0;
    c.splits = [];
    if (phase === 'idle' && was === 'running') this.pevents.push({ type: 'course', what: 'reset', n: 0, time: 0, best: c.best, name: '' });
  }

  private stepCourse(): void {
    const c = this.course;
    const def = this.def.course;
    const w = this.world;
    if (this.settings.drill !== 'course') {
      if (c.phase !== 'idle') this.setCourse('idle');
      return;
    }
    const pos = this.me.pos;
    const inStart = inZone(def.startZone, pos);
    if (inStart) {
      if (c.phase !== 'armed') {
        const was = c.phase;
        this.setCourse('armed');
        if (was === 'running') this.pevents.push({ type: 'course', what: 'reset', n: 0, time: 0, best: c.best, name: '' });
        this.pevents.push({ type: 'course', what: 'armed', n: 0, time: 0, best: c.best, name: '' });
      }
      return;
    }
    if (c.phase === 'armed') {
      c.phase = 'running';
      c.t0 = w.time;
      this.pevents.push({ type: 'course', what: 'start', n: 0, time: 0, best: c.best, name: '' });
      return;
    }
    if (c.phase !== 'running') return;
    const time = w.time - c.t0;
    if (c.next < def.checkpoints.length) {
      const cp = def.checkpoints[c.next];
      if (inZone(cp.zone, pos)) {
        c.splits.push(time);
        c.next++;
        this.pevents.push({ type: 'course', what: 'checkpoint', n: c.next, time, best: c.best, name: cp.name });
      }
    } else if (inZone(def.finish, pos)) {
      c.phase = 'done';
      c.last = time;
      const best = c.best;
      c.best = Math.min(c.best, time);
      this.pevents.push({ type: 'course', what: 'finish', n: def.checkpoints.length, time, best, name: 'Finish' });
    }
  }

  /** Seconds on the course clock (running), or the last time (done). */
  courseTime(): number {
    const c = this.course;
    return c.phase === 'running' ? this.world.time - c.t0 : c.phase === 'done' ? c.last : 0;
  }
}

/** Accuracy (hits per shot, capped at 1: a blast can tag several dummies). */
export function accuracy(r: RowStats): number {
  return r.shots > 0 ? Math.min(1, r.hits / r.shots) : 0;
}

/** For the respawn slider. */
export const RESPAWN_RANGE = { min: 0.2, max: RULES.respawnTime * 2 };
