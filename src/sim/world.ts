// The authoritative match simulation: fixed tick, no rendering knowledge.
// Every frame (human or bot) is driven only by an Input per tick, so the same
// World runs locally for solo play and on a server later. The renderer reads
// state and the per-tick `events` list.

import { Assault, boxDist, OBJECTIVES, type AssaultEventKind } from './assault.ts';
import type { GameMap, PickupDef, PickupKind } from './map.ts';
import {
  add,
  clamp,
  copy,
  cross,
  dirFromAngles,
  distXZ,
  dot,
  norm,
  rayBox,
  scale,
  sub,
  v3,
  type Box,
  type V3,
} from './math.ts';
import {
  accelerate,
  applyPads,
  bodyBox,
  Collider,
  CROUCH_HEIGHT,
  HEIGHT,
  RADIUS,
  MOVE,
} from './physics.ts';
import { MatchStats, type AnnounceKind, type FeatKind } from './feats.ts';
import { Rng } from './rng.ts';
import { ADS, BLADE, CARBINE, HYDRA, PISTOL, SCATTER, W, WEAPONS, RULES } from './weapons.ts';

export const TICK = 1 / 60;
export const TEAM_NAMES = ['Local 9', 'Cassius Ore'] as const;
export const HEAD_DROP = 0.42;
/** Half-width of the head hitbox. */
export const HEAD_HALF = 0.26;

/** Hitscan head box (the top HEAD_DROP of the frame). Also drawn by the hitbox overlay. */
export function headBox(q: { pos: V3; height: number }): Box {
  const top = q.pos.y + q.height;
  return { min: { x: q.pos.x - HEAD_HALF, y: top - HEAD_DROP, z: q.pos.z - HEAD_HALF }, max: { x: q.pos.x + HEAD_HALF, y: top, z: q.pos.z + HEAD_HALF } };
}

/** Hitscan body box (below the head). */
export function torsoBox(q: { pos: V3; height: number }): Box {
  const top = q.pos.y + q.height;
  return { min: { x: q.pos.x - RADIUS, y: q.pos.y, z: q.pos.z - RADIUS }, max: { x: q.pos.x + RADIUS, y: top - HEAD_DROP, z: q.pos.z + RADIUS } };
}

/** Projectiles hit a frame's whole box, padded by this much. */
export const PROJECTILE_PAD = 0.15;

/** Dodge directions, relative to where the frame faces. */
export const Dodge = { None: 0, Forward: 1, Back: 2, Left: 3, Right: 4 } as const;

export interface Input {
  /** Strafe (-1 left .. 1 right) and forward (-1 back .. 1 forward). */
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  crouch: boolean;
  fire: boolean;
  alt: boolean;
  /** Aim down sights (held). */
  ads: boolean;
  dodge: number;
  /** Weapon slot to switch to, or -1. */
  weapon: number;
  /** Reload the Coil Pistol's magazine. */
  reload: boolean;
}

/** Spread/bloom factor for a player's current ADS blend: 1 at the hip, `full` fully aimed. */
const adsMult = (p: { ads: number }, full: number): number => 1 - (1 - full) * p.ads;

export const idleInput = (yaw = 0, pitch = 0): Input => ({
  mx: 0,
  mz: 0,
  yaw,
  pitch,
  jump: false,
  crouch: false,
  fire: false,
  alt: false,
  ads: false,
  dodge: 0,
  weapon: -1,
  reload: false,
});

export type KillWeapon = 'carbine' | 'emp' | 'scatter' | 'slug' | 'hydra' | 'fall' | 'pistol' | 'fan' | 'blade' | 'lunge' | 'spine';

export interface Player {
  id: number;
  name: string;
  team: number;
  bot: boolean;
  pos: V3;
  prevPos: V3;
  vel: V3;
  yaw: number;
  pitch: number;
  onGround: boolean;
  height: number;
  alive: boolean;
  respawnAt: number;
  health: number;
  armour: number;
  shield: number;
  weapon: number;
  has: boolean[];
  ammo: number[];
  switchT: number;
  refireT: number;
  empT: number;
  load: number;
  loadT: number;
  loadHeld: number;
  dodgeCd: number;
  recoverT: number;
  dodging: boolean;
  wallDodged: boolean;
  slideT: number;
  scrambleT: number;
  kills: number;
  deaths: number;
  lastAttacker: number;
  lastAttackT: number;
  lastFireT: number;
  hurtT: number;
  spawnT: number;
  prevJump: boolean;
  prevCrouch: boolean;
  prevAlt: boolean;
  /** Coil Pistol: reload time left (0 = not reloading), and a fan-fire dump in progress. */
  reloadT: number;
  fanning: boolean;
  /** Pulse Carbine spread bloom from sustained fire, 0..1 (CARBINE.bloom). */
  bloom: number;
  /** Aim down sights, 0 (hip) .. 1 (fully aimed): see ADS. */
  ads: number;
  /** Arc Blade: time left in a lunge, and its cooldown. */
  lungeT: number;
  lungeCd: number;
  /** Movement feel: buffered jump press, time since last on the ground, crouch pressed mid-air (slide on landing). */
  jumpBufT: number;
  airT: number;
  slideQueued: boolean;
  /** Dev-panel cheats (src/dev/cheats.ts). Undefined for every normal frame. */
  cheat?: Cheats;
}

/** Per-frame dev cheats. Only the dev panel sets these, and only on the human's frame. */
export interface Cheats {
  /** Takes no damage (falling out of the map still kills). */
  god: boolean;
  /** Ammo topped up every tick (also keeps the pistol magazine full). */
  infiniteAmmo: boolean;
  /** Flies through walls: move along the view, Space up, C down; no gravity or collision. */
  noclip: boolean;
  /** Bots don't perceive this frame (it can still catch stray fire). */
  ignored: boolean;
}

/** World-wide dev switches (the dev panel). All off in normal play. */
export interface DevFlags {
  /** Bots stop thinking (they stand idle; Match.step skips their brains). */
  freezeBots: boolean;
}

export interface Projectile {
  id: number;
  kind: 'rocket' | 'emp';
  owner: number;
  team: number;
  pos: V3;
  prev: V3;
  vel: V3;
  age: number;
  dead: boolean;
}

export interface Pickup {
  def: PickupDef;
  available: boolean;
  timer: number;
}

export type GameEvent =
  | { type: 'fire'; p: number; weapon: number; alt: boolean }
  | { type: 'tracer'; p: number; from: V3; to: V3; weapon: number; alt: boolean }
  | { type: 'impact'; pos: V3; normal: V3; weapon: number }
  | { type: 'explode'; pos: V3; radius: number; kind: 'rocket' | 'emp'; owner: number }
  | { type: 'hit'; attacker: number; victim: number; damage: number; head: boolean; kind: KillWeapon }
  | { type: 'kill'; killer: number; victim: number; weapon: KillWeapon; head: boolean }
  | { type: 'pickup'; p: number; kind: PickupKind; pos: V3 }
  | { type: 'respawnPickup'; kind: PickupKind; pos: V3 }
  | { type: 'spawn'; p: number }
  | { type: 'pad'; p: number }
  | { type: 'dodge'; p: number; wall: boolean }
  | { type: 'jump'; p: number }
  | { type: 'land'; p: number; speed: number }
  | { type: 'load'; p: number; n: number }
  | { type: 'bounce'; pos: V3 }
  | { type: 'reload'; p: number }
  | { type: 'matchEnd'; winner: number }
  // Attack / defend (assault.ts): objective moments, and hits on the generator.
  | { type: 'assault'; what: AssaultEventKind; team: number; stage: number }
  | { type: 'objHit'; p: number; damage: number; pos: V3 }
  // Feats (feats.ts): streaks, multi-kills, paybacks... and announcer moments.
  | { type: 'feat'; p: number; feat: FeatKind; n: number; other: number }
  | { type: 'announce'; what: AnnounceKind; team: number; n: number }
  // Bot radio chatter (radio.ts).
  | { type: 'radio'; p: number; text: string };

export interface MatchSettings {
  teamSize: number;
  scoreLimit: number;
  timeLimit: number;
  seed: number;
}

export const DEFAULT_SETTINGS: MatchSettings = { teamSize: 8, scoreLimit: 80, timeLimit: 600, seed: 1 };

export class World {
  readonly map: GameMap;
  readonly col: Collider;
  readonly rng: Rng;
  readonly settings: MatchSettings;
  time = 0;
  tick = 0;
  players: Player[] = [];
  projectiles: Projectile[] = [];
  pickups: Pickup[];
  events: GameEvent[] = [];
  score = [0, 0];
  over = false;
  winner = -1;
  /** Streaks, multi-kills and debrief numbers (feats.ts). */
  readonly stats = new MatchStats();
  /** Dev-panel switches (see DevFlags); per-frame cheats live on Player.cheat. */
  readonly dev: DevFlags = { freezeBots: false };
  /**
   * Attack / defend state when the map has an `assault` definition (null: team
   * deathmatch). Then `score` counts objectives taken and the rounds, not the
   * score or time limit, end the match.
   */
  readonly assault: Assault | null;
  private nextProj = 1;

  constructor(map: GameMap, settings: Partial<MatchSettings> = {}) {
    this.map = map;
    this.col = new Collider(map);
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.rng = new Rng(this.settings.seed);
    this.pickups = map.pickups.map((def) => ({ def, available: true, timer: 0 }));
    this.assault = map.assault ? new Assault(map.assault) : null;
    if (this.assault) this.col.gates = this.assault.gates;
  }

  addPlayer(name: string, team: number, bot: boolean): Player {
    const p: Player = {
      id: this.players.length,
      name,
      team,
      bot,
      pos: v3(),
      prevPos: v3(),
      vel: v3(),
      yaw: 0,
      pitch: 0,
      onGround: false,
      height: HEIGHT,
      alive: false,
      respawnAt: 0,
      health: 0,
      armour: 0,
      shield: 0,
      weapon: W.Carbine,
      has: [true, true, false, true, true],
      ammo: [0, 0, 0, 0, 0],
      switchT: 0,
      refireT: 0,
      empT: 0,
      load: 0,
      loadT: 0,
      loadHeld: 0,
      dodgeCd: 0,
      recoverT: 0,
      dodging: false,
      wallDodged: false,
      slideT: 0,
      scrambleT: 0,
      kills: 0,
      deaths: 0,
      lastAttacker: -1,
      lastAttackT: -99,
      lastFireT: -99,
      hurtT: -99,
      spawnT: 0,
      prevJump: false,
      prevCrouch: false,
      prevAlt: false,
      reloadT: 0,
      fanning: false,
      bloom: 0,
      ads: 0,
      lungeT: 0,
      lungeCd: 0,
      jumpBufT: 0,
      airT: 0,
      slideQueued: false,
    };
    this.players.push(p);
    this.spawn(p);
    return p;
  }

  eye(p: Player): V3 {
    return { x: p.pos.x, y: p.pos.y + p.height - 0.2, z: p.pos.z };
  }

  center(p: Player): V3 {
    return { x: p.pos.x, y: p.pos.y + p.height * 0.5, z: p.pos.z };
  }

  /** Seconds left on the match clock (attack/defend: the attackers' clock, or the break between rounds). */
  timeLeft(): number {
    const a = this.assault;
    if (a) return Math.max(0, a.phase === 'intermission' ? a.phaseEnd - this.time : a.clock);
    return Math.max(0, this.settings.timeLimit - this.time);
  }

  /** Advance one tick. inputs[i] drives player i (missing = idle). */
  step(inputs: (Input | undefined)[]): void {
    this.events = [];
    if (this.over) return;
    const dt = TICK;
    this.time += dt;
    this.tick++;
    // Rotate who acts first each tick so neither team gets the edge in a same-tick trade.
    const n = this.players.length;
    for (let i = 0; i < n; i++) {
      const p = this.players[(i + this.tick) % n];
      // Shield gates let their own side through.
      this.col.mover = p.team;
      this.stepPlayer(p, inputs[p.id] ?? idleInput(p.yaw, p.pitch), dt);
      this.col.mover = -1;
    }
    this.stepProjectiles(dt);
    this.stepPickups(dt);
    if (this.assault) this.assault.step(this, dt);
    else if (this.time >= this.settings.timeLimit) this.endMatch();
    this.stats.process(this);
  }

  // ---------------------------------------------------------------- players

  private spawn(p: Player): void {
    const points = this.assault ? this.assault.spawnPoints(p.team) : this.map.spawns[p.team];
    const enemies = this.players.filter((q) => q.alive && q.team !== p.team);
    let best = points[0];
    let bestScore = -Infinity;
    for (const s of points) {
      const crowded = this.players.some((q) => q.alive && q !== p && distXZ(q.pos, s.pos) < 1.2);
      let near = 60;
      for (const e of enemies) near = Math.min(near, distXZ(e.pos, s.pos));
      const score = near + this.rng.next() * 8 - (crowded ? 100 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    p.pos = copy(best.pos);
    p.prevPos = copy(best.pos);
    p.vel = v3();
    p.yaw = best.yaw;
    p.pitch = 0;
    p.onGround = true;
    p.height = HEIGHT;
    p.alive = true;
    p.health = 100;
    p.armour = RULES.spawnArmour;
    p.shield = 0;
    p.has = [true, true, false, true, true];
    p.ammo = WEAPONS.map((w) => w.spawnAmmo);
    p.reloadT = 0;
    p.fanning = false;
    p.bloom = 0;
    p.ads = 0;
    p.lungeT = 0;
    p.lungeCd = 0;
    p.jumpBufT = 0;
    p.airT = 0;
    p.slideQueued = false;
    p.weapon = W.Carbine;
    p.switchT = 0;
    p.refireT = 0;
    p.empT = 0;
    p.load = 0;
    p.loadT = 0;
    p.dodgeCd = 0;
    p.recoverT = 0;
    p.dodging = false;
    p.wallDodged = false;
    p.slideT = 0;
    p.scrambleT = 0;
    p.lastAttacker = -1;
    p.spawnT = this.time;
    this.events.push({ type: 'spawn', p: p.id });
  }

  private stepPlayer(p: Player, inp: Input, dt: number): void {
    p.prevPos = copy(p.pos);
    if (!p.alive) {
      if (this.time >= p.respawnAt) this.spawn(p);
      return;
    }
    p.yaw = inp.yaw;
    p.pitch = clamp(inp.pitch, -1.5, 1.5);
    if (p.cheat) {
      this.applyCheats(p);
      if (p.cheat.noclip) {
        this.stepNoclip(p, inp, dt);
        return;
      }
    }
    p.dodgeCd -= dt;
    p.recoverT -= dt;
    p.scrambleT -= dt;
    if (p.shield > 0) p.shield = Math.max(0, p.shield - 2 * dt);

    // Crouch and slide. Crouch pressed in the air slides on landing, keeping the fall's speed.
    const hs = Math.hypot(p.vel.x, p.vel.z);
    if (inp.crouch && !p.prevCrouch && !p.onGround) p.slideQueued = true;
    if (!inp.crouch) p.slideQueued = false;
    if (inp.crouch && (!p.prevCrouch || p.slideQueued) && p.onGround && hs > MOVE.slideMinSpeed && p.lungeT <= 0) {
      p.slideT = MOVE.slideTime;
      p.slideQueued = false;
      const s = Math.max(hs, MOVE.slideSpeed) / hs;
      p.vel.x *= s;
      p.vel.z *= s;
    } else if (p.onGround) p.slideQueued = false;
    if (!inp.crouch) p.slideT = 0;
    if (p.slideT > 0) p.slideT -= dt;
    const wantCrouch = inp.crouch;
    if (wantCrouch) p.height = CROUCH_HEIGHT;
    else if (p.height < HEIGHT && !this.col.overlaps(bodyBox(p.pos, HEIGHT))) p.height = HEIGHT;
    const crouched = p.height < HEIGHT;

    // Wish velocity from the stick.
    let mx = inp.mx;
    let mz = inp.mz;
    const m = Math.hypot(mx, mz);
    if (m > 1) {
      mx /= m;
      mz /= m;
    }
    const sy = Math.sin(p.yaw);
    const cy = Math.cos(p.yaw);
    const speed = (crouched && p.slideT <= 0 ? MOVE.crouchSpeed : MOVE.run) * (1 - (1 - ADS.moveMult) * p.ads);
    const wishX = (-sy * mz + cy * mx) * speed;
    const wishZ = (-cy * mz - sy * mx) * speed;

    // Jump: a press just before landing still counts (buffer), and so does one just
    // after running off a ledge (coyote time).
    p.airT = p.onGround ? 0 : p.airT + dt;
    p.jumpBufT = inp.jump && !p.prevJump ? MOVE.jumpBuffer : p.jumpBufT - dt;
    const canJump = p.onGround || (p.airT < MOVE.coyoteTime && p.vel.y <= 0);
    if (p.jumpBufT > 0 && canJump && p.recoverT <= 0) {
      p.vel.y = MOVE.jump;
      p.onGround = false;
      p.slideT = 0;
      p.jumpBufT = 0;
      p.airT = MOVE.coyoteTime;
      this.events.push({ type: 'jump', p: p.id });
    }

    // Dodge (ground) and wall dodge (air, pushing off a wall).
    if (inp.dodge && p.dodgeCd <= 0) {
      let lx = 0;
      let lz = 0;
      if (inp.dodge === Dodge.Forward) lz = 1;
      else if (inp.dodge === Dodge.Back) lz = -1;
      else if (inp.dodge === Dodge.Left) lx = -1;
      else lx = 1;
      const dx = -sy * lz + cy * lx;
      const dz = -cy * lz - sy * lx;
      if (p.onGround && p.recoverT <= 0) {
        p.vel.x = dx * MOVE.dodge;
        p.vel.z = dz * MOVE.dodge;
        p.vel.y = MOVE.dodgeUp;
        p.onGround = false;
        p.dodging = true;
        p.slideT = 0;
        p.airT = MOVE.coyoteTime;
        p.dodgeCd = 0.35;
        this.events.push({ type: 'dodge', p: p.id, wall: false });
      } else if (!p.onGround && !p.wallDodged && this.col.wallNear(p.pos, p.height, -dx, -dz)) {
        p.vel.x = dx * MOVE.wallDodge;
        p.vel.z = dz * MOVE.wallDodge;
        p.vel.y = MOVE.wallDodgeUp;
        p.dodging = true;
        p.wallDodged = true;
        p.dodgeCd = 0.35;
        this.events.push({ type: 'dodge', p: p.id, wall: true });
      }
    }

    accelerate(p, wishX, wishZ, dt, p.slideT > 0 && p.onGround, crouched ? MOVE.crouchAccel : undefined);
    if (p.lungeT > 0) {
      // Arc Blade lunge: a short committed dash along where you look.
      p.vel.x = -sy * BLADE.lunge.speed;
      p.vel.z = -cy * BLADE.lunge.speed;
      p.slideT = 0;
    }
    if (!p.onGround) p.vel.y -= MOVE.gravity * dt;
    const wasGround = p.onGround;
    const vy = p.vel.y;
    this.col.move(p, dt);
    if (!wasGround && p.onGround) {
      if (p.dodging) p.recoverT = MOVE.dodgeRecover;
      p.dodging = false;
      p.wallDodged = false;
      if (vy < -6) this.events.push({ type: 'land', p: p.id, speed: -vy });
    }
    if (applyPads(this.map, p)) {
      p.dodging = false;
      this.events.push({ type: 'pad', p: p.id });
    }
    p.prevJump = inp.jump;
    p.prevCrouch = inp.crouch;

    if (p.pos.y < this.map.killY) {
      const recent = p.lastAttacker >= 0 && this.time - p.lastAttackT < 4;
      this.kill(p, recent ? this.players[p.lastAttacker] : null, 'fall', false);
      return;
    }

    this.stepWeapon(p, inp, dt);
    p.prevAlt = inp.alt;
  }

  /** Dev cheats that act every tick (god mode is checked in damage()). */
  private applyCheats(p: Player): void {
    if (p.cheat!.infiniteAmmo) {
      for (let i = 0; i < WEAPONS.length; i++) if (p.has[i]) p.ammo[i] = Math.max(p.ammo[i], WEAPONS[i].maxAmmo);
      p.reloadT = 0;
    }
  }

  /** Dev noclip: fly along the view through everything; weapons still work. */
  private stepNoclip(p: Player, inp: Input, dt: number): void {
    const d = dirFromAngles(p.yaw, p.pitch);
    const sy = Math.sin(p.yaw);
    const cy = Math.cos(p.yaw);
    const speed = MOVE.run * (inp.dodge ? 4 : 2);
    const up = (inp.jump ? 1 : 0) - (inp.crouch ? 1 : 0);
    p.vel = {
      x: (d.x * inp.mz + cy * inp.mx) * speed,
      y: (d.y * inp.mz + up) * speed,
      z: (d.z * inp.mz - sy * inp.mx) * speed,
    };
    p.pos = add(p.pos, scale(p.vel, dt));
    p.onGround = false;
    p.height = HEIGHT;
    p.slideT = 0;
    p.lungeT = 0;
    p.prevJump = inp.jump;
    p.prevCrouch = inp.crouch;
    this.stepWeapon(p, inp, dt);
    p.prevAlt = inp.alt;
  }

  /** Can p switch to (and use) weapon w? The pistol reloads itself and the blade never runs dry. */
  usable(p: Player, w: number): boolean {
    if (!p.has[w]) return false;
    return w === W.Pistol || w === W.Blade || p.ammo[w] > 0;
  }

  private stepWeapon(p: Player, inp: Input, dt: number): void {
    p.refireT = Math.max(-dt, p.refireT - dt);
    p.empT -= dt;
    p.bloom = Math.max(0, p.bloom - CARBINE.bloom.decay * dt);
    p.switchT -= dt;
    p.lungeCd -= dt;
    this.stepSidearms(p, inp, dt);

    // Switch on request, or automatically when empty.
    let want = inp.weapon;
    if (want < 0 && !this.usable(p, p.weapon) && p.load === 0) {
      for (const w of [W.Carbine, W.Scatter, W.Hydra, W.Pistol]) {
        if (this.usable(p, w)) {
          want = w;
          break;
        }
      }
    }
    if (want >= 0 && want < WEAPONS.length && want !== p.weapon && this.usable(p, want) && p.load === 0 && p.lungeT <= 0) {
      p.weapon = want;
      p.switchT = WEAPONS[want].draw ?? RULES.switchTime;
      p.refireT = Math.max(p.refireT, 0);
      p.fanning = false;
    }
    // Aim down sights: not with the blade, mid-switch, sliding or lunging.
    const aiming = inp.ads && p.weapon !== W.Blade && p.switchT <= 0 && p.slideT <= 0 && p.lungeT <= 0;
    p.ads = aiming ? Math.min(1, p.ads + dt / ADS.inTime) : Math.max(0, p.ads - dt / ADS.outTime);
    if (p.switchT > 0) return;

    if (p.weapon === W.Carbine) {
      if (inp.fire && p.refireT <= 0 && p.ammo[W.Carbine] > 0) {
        p.ammo[W.Carbine]--;
        p.refireT += CARBINE.refire;
        this.fired(p, W.Carbine, false);
        const b = CARBINE.bloom;
        const a = ADS.carbine;
        this.hitscan(p, CARBINE.damage, (CARBINE.spread + p.bloom * b.spread) * adsMult(p, a.spread), CARBINE.headMult, CARBINE.range, 'carbine', 0, W.Carbine, false, CARBINE.falloff);
        p.bloom = Math.min(1, p.bloom + b.add * adsMult(p, a.bloom));
      }
      const e = CARBINE.emp;
      if (inp.alt && p.empT <= 0 && p.ammo[W.Carbine] >= e.cost) {
        p.ammo[W.Carbine] -= e.cost;
        p.empT = e.cooldown;
        p.refireT = Math.max(p.refireT, 0.3);
        this.fired(p, W.Carbine, true);
        const d = dirFromAngles(p.yaw, p.pitch);
        this.launch(p, 'emp', add(scale(d, e.speed), { x: 0, y: e.up, z: 0 }));
      }
    } else if (p.weapon === W.Scatter) {
      if (p.refireT <= 0 && inp.fire && p.ammo[W.Scatter] >= 1) {
        p.ammo[W.Scatter]--;
        p.refireT += SCATTER.refire;
        this.fired(p, W.Scatter, false);
        for (let i = 0; i < SCATTER.pellets; i++) {
          this.hitscan(p, SCATTER.damage, SCATTER.spread * adsMult(p, ADS.scatter.spread), SCATTER.headMult, SCATTER.range, 'scatter', 0, W.Scatter, false);
        }
      } else if (p.refireT <= 0 && inp.alt && p.ammo[W.Scatter] >= SCATTER.slug.cost) {
        const s = SCATTER.slug;
        p.ammo[W.Scatter] -= s.cost;
        p.refireT += s.refire;
        this.fired(p, W.Scatter, true);
        this.hitscan(p, s.damage, s.spread, s.headMult, s.range, 'slug', s.knockback, W.Scatter, true);
      }
    } else if (p.weapon === W.Pistol) {
      this.stepPistol(p, inp);
    } else if (p.weapon === W.Blade) {
      if (p.lungeT > 0) {
        // Mid-lunge: the stab lands in stepSidearms.
      } else if (inp.alt && !p.prevAlt && p.lungeCd <= 0 && p.refireT <= 0) {
        p.lungeT = BLADE.lunge.time;
        p.lungeCd = BLADE.lunge.cooldown;
        p.refireT = Math.max(p.refireT, BLADE.lunge.time);
        this.fired(p, W.Blade, true);
      } else if (inp.fire && p.refireT <= 0) {
        p.refireT += BLADE.refire;
        this.fired(p, W.Blade, false);
        const q = this.meleeTarget(p, BLADE.range);
        if (q) this.damage(q, BLADE.damage, p, 'blade', false);
      }
    } else {
      // Hydra: alt loads (up to 3), releasing alt fires the volley.
      if (inp.alt && p.refireT <= 0 && (p.load > 0 || p.ammo[W.Hydra] > 0)) {
        if (p.load < HYDRA.maxLoad && p.ammo[W.Hydra] > 0) {
          p.loadT -= dt;
          if (p.loadT <= 0) {
            p.load++;
            p.ammo[W.Hydra]--;
            p.loadT = HYDRA.loadTime;
            this.events.push({ type: 'load', p: p.id, n: p.load });
          }
        } else {
          p.loadHeld += dt;
        }
        // Held at full load too long: it lets go by itself.
        if (p.loadHeld > 1.2) this.releaseVolley(p, inp.fire);
      } else if (p.load > 0) {
        this.releaseVolley(p, inp.fire);
      } else if (inp.fire && p.refireT <= 0 && p.ammo[W.Hydra] > 0) {
        p.ammo[W.Hydra]--;
        p.refireT += HYDRA.refire;
        this.fired(p, W.Hydra, false);
        this.launch(p, 'rocket', scale(dirFromAngles(p.yaw, p.pitch), HYDRA.speed));
      }
    }
  }

  /** Pistol reloads (also holstered) and blade lunges in flight. */
  private stepSidearms(p: Player, inp: Input, dt: number): void {
    if (p.reloadT > 0) {
      p.reloadT -= dt;
      if (p.reloadT <= 0) {
        p.reloadT = 0;
        p.ammo[W.Pistol] = PISTOL.mag;
      }
    } else if (p.ammo[W.Pistol] < PISTOL.mag) {
      const held = p.weapon === W.Pistol && p.switchT <= 0;
      // Empty, asked for, or quietly in the holster.
      if (!held || (!p.fanning && (p.ammo[W.Pistol] <= 0 || inp.reload))) {
        p.reloadT = PISTOL.reload;
        p.fanning = false;
        if (held) this.events.push({ type: 'reload', p: p.id });
      }
    }
    if (p.lungeT > 0) {
      p.lungeT -= dt;
      if (p.lungeT <= 0) {
        // A whiffed lunge ends at run speed: it's a stab, not a long jump.
        const hs = Math.hypot(p.vel.x, p.vel.z);
        if (hs > MOVE.run) {
          p.vel.x *= MOVE.run / hs;
          p.vel.z *= MOVE.run / hs;
        }
      }
      const q = this.meleeTarget(p, BLADE.lunge.range);
      if (q) {
        p.lungeT = 0;
        // Stop short instead of flying through them.
        p.vel.x *= 0.25;
        p.vel.z *= 0.25;
        if (this.behind(p, q)) this.damage(q, q.health, p, 'spine', false, true);
        else this.damage(q, BLADE.lunge.damage, p, 'lunge', false);
      }
    }
  }

  private stepPistol(p: Player, inp: Input): void {
    if (p.reloadT > 0) return;
    if (inp.alt && !p.prevAlt && p.ammo[W.Pistol] > 0) p.fanning = true;
    if (p.fanning) {
      const f = PISTOL.fan;
      if (p.refireT <= 0 && p.ammo[W.Pistol] > 0) {
        p.ammo[W.Pistol]--;
        p.refireT += f.refire;
        this.fired(p, W.Pistol, true);
        this.hitscan(p, f.damage, f.spread, f.headMult, PISTOL.range, 'fan', 0, W.Pistol, true);
      }
      if (p.ammo[W.Pistol] <= 0) {
        p.fanning = false;
        p.refireT = Math.max(p.refireT, 0.15);
      }
    } else if (inp.fire && p.refireT <= 0 && p.ammo[W.Pistol] > 0) {
      p.ammo[W.Pistol]--;
      p.refireT += PISTOL.refire;
      this.fired(p, W.Pistol, false);
      this.hitscan(p, PISTOL.damage, PISTOL.spread * adsMult(p, ADS.pistol.spread), PISTOL.headMult, PISTOL.range, 'pistol', 0, W.Pistol, false);
    }
  }

  /** The enemy the blade would connect with: along the view, within reach, in front, nothing in between. */
  meleeTarget(p: Player, range: number): Player | null {
    const eye = this.eye(p);
    const dir = dirFromAngles(p.yaw, p.pitch);
    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    let best: Player | null = null;
    let bestT = range;
    for (const q of this.players) {
      if (!q.alive || q === p || q.team === p.team) continue;
      const dx = q.pos.x - p.pos.x;
      const dz = q.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      // Point blank counts if they're anywhere in front of you.
      if (d > 0.01 && (dx * fx + dz * fz) / d < 0.3) continue;
      const bb = bodyBox(q.pos, q.height, RADIUS + BLADE.fat);
      bb.min.y -= BLADE.fat;
      bb.max.y += BLADE.fat * 0.5;
      const h = rayBox(eye, dir, bb, bestT);
      if (!h) continue;
      if (h.t > 0 && this.col.ray(eye, dir, h.t)) continue;
      if (h.t === 0 && !this.col.clear(eye, this.center(q))) continue;
      best = q;
      bestT = h.t;
    }
    return best;
  }

  /** Is attacker a in victim q's rear arc (uplink spine exposed)? */
  behind(a: Player, q: Player): boolean {
    const dx = a.pos.x - q.pos.x;
    const dz = a.pos.z - q.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6) return false;
    const fx = -Math.sin(q.yaw);
    const fz = -Math.cos(q.yaw);
    return (dx * fx + dz * fz) / d < -BLADE.lunge.backDot;
  }

  private releaseVolley(p: Player, tight: boolean): void {
    const n = p.load;
    const spread = tight ? HYDRA.spreadTight : HYDRA.spreadWide;
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * spread;
      const lift = tight ? (i % 2 === 0 ? 0.01 : -0.01) : 0;
      this.launch(p, 'rocket', scale(dirFromAngles(p.yaw + off, p.pitch + lift), HYDRA.speed));
    }
    this.fired(p, W.Hydra, true);
    p.load = 0;
    p.loadT = 0;
    p.loadHeld = 0;
    p.refireT = HYDRA.refire;
  }

  private fired(p: Player, weapon: number, alt: boolean): void {
    p.lastFireT = this.time;
    this.events.push({ type: 'fire', p: p.id, weapon, alt });
  }

  private hitscan(
    p: Player,
    damage: number,
    spread: number,
    headMult: number,
    range: number,
    kind: KillWeapon,
    knockback: number,
    weapon: number,
    alt: boolean,
    falloff?: { start: number; end: number; min: number },
  ): void {
    const eye = this.eye(p);
    const dir = this.spreadDir(dirFromAngles(p.yaw, p.pitch), spread);
    const wall = this.col.ray(eye, dir, range);
    let maxT = wall ? wall.t : range;
    let victim: Player | null = null;
    let head = false;
    for (const q of this.players) {
      if (!q.alive || q === p || q.team === p.team) continue;
      const hb = headBox(q);
      const bb = torsoBox(q);
      const h1 = rayBox(eye, dir, hb, maxT);
      if (h1) {
        maxT = h1.t;
        victim = q;
        head = true;
      }
      const h2 = rayBox(eye, dir, bb, maxT);
      if (h2) {
        maxT = h2.t;
        victim = q;
        head = false;
      }
    }
    const end = add(eye, scale(dir, maxT));
    this.events.push({ type: 'tracer', p: p.id, from: eye, to: end, weapon, alt });
    if (victim) {
      if (knockback > 0) {
        victim.vel.x += dir.x * knockback;
        victim.vel.z += dir.z * knockback;
        victim.vel.y += Math.max(0, dir.y * knockback) + 3;
        victim.onGround = false;
      }
      let dmg = damage * (head ? headMult : 1);
      if (falloff && maxT > falloff.start) {
        const k = Math.min(1, (maxT - falloff.start) / Math.max(1e-6, falloff.end - falloff.start));
        dmg *= 1 - k * (1 - falloff.min);
      }
      this.damage(victim, dmg, p, kind, head);
    } else if (wall) {
      this.events.push({ type: 'impact', pos: end, normal: wall.normal, weapon });
      // Attack / defend: the shot hit the shield generator.
      const gen = this.assault?.shootable(p.team);
      if (gen) {
        const h = rayBox(eye, dir, gen, wall.t + 0.01);
        if (h && h.t >= wall.t - 0.01) {
          let dmg = damage;
          if (falloff && maxT > falloff.start) {
            const k = Math.min(1, (maxT - falloff.start) / Math.max(1e-6, falloff.end - falloff.start));
            dmg *= 1 - k * (1 - falloff.min);
          }
          this.assault!.damageGen(this, p, dmg, 'shot', end);
        }
      }
    }
  }

  private spreadDir(d: V3, spread: number): V3 {
    if (spread <= 0) return d;
    const up = Math.abs(d.y) > 0.95 ? v3(1, 0, 0) : v3(0, 1, 0);
    const r = norm(cross(d, up));
    const u = cross(r, d);
    const a = spread * Math.sqrt(this.rng.next());
    const th = this.rng.next() * Math.PI * 2;
    return norm(add(d, add(scale(r, Math.cos(th) * a), scale(u, Math.sin(th) * a))));
  }

  /** `pierce`: straight to integrity, past overshield and plating (the uplink spine). */
  damage(victim: Player, amount: number, attacker: Player | null, kind: KillWeapon, head: boolean, pierce = false): void {
    if (!victim.alive || amount <= 0) return;
    if (attacker && attacker !== victim && attacker.team === victim.team) return;
    if (victim.cheat?.god) return;
    let a = amount;
    if (pierce) {
      // skip the layers
    } else if (victim.shield > 0) {
      const s = Math.min(victim.shield, a);
      victim.shield -= s;
      a -= s;
    }
    if (victim.armour > 0 && !pierce) {
      const s = Math.min(victim.armour, a * (2 / 3));
      victim.armour -= s;
      a -= s;
    }
    victim.health -= a;
    victim.hurtT = this.time;
    if (attacker && attacker !== victim) {
      victim.lastAttacker = attacker.id;
      victim.lastAttackT = this.time;
    }
    this.events.push({ type: 'hit', attacker: attacker ? attacker.id : -1, victim: victim.id, damage: amount, head, kind });
    if (victim.health <= 0) this.kill(victim, attacker, kind, head);
  }

  /** Dev panel: kill a frame outright without touching the score (it respawns as usual). */
  devKill(victim: Player): void {
    if (victim.alive) this.kill(victim, null, 'fall', false, false);
  }

  private kill(victim: Player, killer: Player | null, weapon: KillWeapon, head: boolean, scored = true): void {
    victim.alive = false;
    victim.health = 0;
    victim.deaths++;
    victim.respawnAt = this.time + RULES.respawnTime + (this.assault && !this.assault.isAttacker(victim.team) ? OBJECTIVES.defenderDelay : 0);
    victim.load = 0;
    victim.lungeT = 0;
    victim.fanning = false;
    if (!scored) {
      // dev kill: no score change
    } else if (killer && killer !== victim) {
      killer.kills++;
      // Attack / defend: kills don't move the team score (objectives do).
      if (!this.assault) this.score[killer.team]++;
    } else {
      victim.kills--;
      if (!this.assault) this.score[victim.team]--;
    }
    this.events.push({ type: 'kill', killer: killer ? killer.id : -1, victim: victim.id, weapon, head });
    if (!this.assault && (this.score[0] >= this.settings.scoreLimit || this.score[1] >= this.settings.scoreLimit)) this.endMatch();
  }

  /** End the match. The winner is the higher score unless given (attack/defend: the stopwatch result). */
  endMatch(winner?: number): void {
    if (this.over) return;
    this.over = true;
    this.winner = winner ?? (this.score[0] === this.score[1] ? -1 : this.score[0] > this.score[1] ? 0 : 1);
    this.events.push({ type: 'matchEnd', winner: this.winner });
  }

  // ------------------------------------------------------------ projectiles

  private launch(p: Player, kind: 'rocket' | 'emp', vel: V3): void {
    const eye = this.eye(p);
    const d = norm(vel);
    // Muzzle a little ahead; if a wall is closer than that it goes off right there.
    const wall = this.col.ray(eye, d, 0.6);
    if (wall) {
      const at = add(eye, scale(d, Math.max(0, wall.t - 0.05)));
      this.explode(at, kind, p);
      return;
    }
    const pos = add(eye, scale(d, 0.6));
    this.projectiles.push({ id: this.nextProj++, kind, owner: p.id, team: p.team, pos, prev: copy(pos), vel, age: 0, dead: false });
  }

  private stepProjectiles(dt: number): void {
    for (const pr of this.projectiles) {
      if (pr.dead) continue;
      pr.prev = copy(pr.pos);
      pr.age += dt;
      if (pr.kind === 'emp') pr.vel.y -= MOVE.gravity * dt;
      const stepLen = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z) * dt;
      const d = norm(pr.vel);
      const wall = this.col.ray(pr.pos, d, stepLen);
      let tHit = wall ? wall.t : stepLen;
      let hitPlayer: Player | null = null;
      for (const q of this.players) {
        if (!q.alive || q.id === pr.owner) continue;
        if (pr.kind === 'emp' && q.team === pr.team) continue;
        const bb = bodyBox(q.pos, q.height, RADIUS + PROJECTILE_PAD);
        const h = rayBox(pr.pos, d, bb, tHit);
        if (h) {
          tHit = h.t;
          hitPlayer = q;
        }
      }
      const owner = this.players[pr.owner] ?? null;
      if (hitPlayer) {
        this.explode(add(pr.pos, scale(d, tHit)), pr.kind, owner);
        pr.dead = true;
      } else if (wall) {
        const at = add(pr.pos, scale(d, Math.max(0, wall.t - 0.05)));
        if (pr.kind === 'rocket') {
          this.explode(at, 'rocket', owner);
          pr.dead = true;
        } else {
          // EMP charge bounces.
          const vn = dot(pr.vel, wall.normal);
          pr.vel = scale(sub(pr.vel, scale(wall.normal, 2 * vn)), 0.5);
          pr.pos = add(at, scale(wall.normal, 0.05));
          if (Math.abs(vn) > 3) this.events.push({ type: 'bounce', pos: copy(pr.pos) });
        }
      } else {
        pr.pos = add(pr.pos, scale(pr.vel, dt));
      }
      if (!pr.dead && pr.kind === 'emp' && pr.age >= CARBINE.emp.fuse) {
        this.explode(pr.pos, 'emp', owner);
        pr.dead = true;
      }
      if (!pr.dead && (pr.age > 8 || pr.pos.y < this.map.killY)) pr.dead = true;
    }
    this.projectiles = this.projectiles.filter((pr) => !pr.dead);
  }

  explode(pos: V3, kind: 'rocket' | 'emp', owner: Player | null): void {
    const emp = kind === 'emp';
    const radius = emp ? CARBINE.emp.radius : HYDRA.radius;
    this.events.push({ type: 'explode', pos: copy(pos), radius, kind, owner: owner ? owner.id : -1 });
    for (const q of this.players) {
      if (!q.alive) continue;
      const self = owner !== null && q.id === owner.id;
      if (!self && owner && q.team === owner.team) continue;
      // Distance to the nearest point of the frame's box.
      const cx = clamp(pos.x, q.pos.x - RADIUS, q.pos.x + RADIUS);
      const cy = clamp(pos.y, q.pos.y, q.pos.y + q.height);
      const cz = clamp(pos.z, q.pos.z - RADIUS, q.pos.z + RADIUS);
      const dd = Math.hypot(pos.x - cx, pos.y - cy, pos.z - cz);
      if (dd > radius) continue;
      if (!this.col.clear(pos, this.center(q)) && !this.col.clear(pos, this.eye(q))) continue;
      const f = 1 - (1 - HYDRA.edge) * (dd / radius);
      if (emp) {
        const e = CARBINE.emp;
        q.shield = 0;
        q.armour = Math.max(0, q.armour - e.armourStrip);
        q.scrambleT = Math.max(q.scrambleT, e.scramble * (self ? 0.5 : 1));
        this.damage(q, e.damage * f * (self ? RULES.selfDamage : 1), owner, 'emp', false);
      } else {
        if (!self) {
          const away = norm(sub(this.center(q), pos));
          const k = HYDRA.knockback * f;
          q.vel.x += away.x * k;
          q.vel.z += away.z * k;
          q.vel.y += Math.max(0, away.y) * k + k * 0.35;
          q.onGround = false;
        }
        this.damage(q, HYDRA.damage * f * (self ? RULES.selfDamage : 1), owner, 'hydra', false);
      }
    }
    // Attack / defend: splash on the shield generator (EMP charges overload it).
    const gen = owner ? this.assault?.shootable(owner.team) : null;
    if (gen && owner) {
      const dd = boxDist(pos, gen);
      if (dd <= radius) {
        const f = 1 - (1 - HYDRA.edge) * (dd / radius);
        this.assault!.damageGen(this, owner, (emp ? CARBINE.emp.damage : HYDRA.damage) * f, emp ? 'emp' : 'blast', pos);
      }
    }
  }

  // ---------------------------------------------------------------- pickups

  private stepPickups(dt: number): void {
    for (const pk of this.pickups) {
      if (!pk.available) {
        pk.timer -= dt;
        if (pk.timer <= 0) {
          pk.available = true;
          this.events.push({ type: 'respawnPickup', kind: pk.def.kind, pos: pk.def.pos });
        }
        continue;
      }
      for (const p of this.players) {
        if (!p.alive) continue;
        const dy = p.pos.y - pk.def.pos.y;
        if (distXZ(p.pos, pk.def.pos) > 1.1 || dy < -0.6 || dy > 1.6) continue;
        if (!this.applyPickup(p, pk.def.kind)) continue;
        pk.available = false;
        pk.timer = pk.def.respawn;
        this.events.push({ type: 'pickup', p: p.id, kind: pk.def.kind, pos: pk.def.pos });
        break;
      }
    }
  }

  /** Would this pickup do anything for p? */
  wants(p: Player, kind: PickupKind): boolean {
    switch (kind) {
      case 'health':
        return p.health < 100;
      case 'armour':
      case 'plating':
        return p.armour < 100;
      case 'shield':
        return p.shield < 100;
      case 'hydra':
        return !p.has[W.Hydra] || p.ammo[W.Hydra] < WEAPONS[W.Hydra].maxAmmo;
      case 'ammo':
        return WEAPONS.some((w, i) => w.pickupAmmo > 0 && p.has[i] && p.ammo[i] < w.maxAmmo);
    }
  }

  private applyPickup(p: Player, kind: PickupKind): boolean {
    if (!this.wants(p, kind)) return false;
    const give = (i: number, n: number) => {
      p.ammo[i] = Math.min(WEAPONS[i].maxAmmo, p.ammo[i] + n);
    };
    switch (kind) {
      case 'health':
        p.health = Math.min(100, p.health + 25);
        break;
      case 'armour':
        p.armour = Math.min(100, p.armour + 50);
        break;
      case 'plating':
        p.armour = Math.min(100, p.armour + 25);
        break;
      case 'shield':
        p.shield = 100;
        break;
      case 'hydra':
        p.has[W.Hydra] = true;
        give(W.Hydra, WEAPONS[W.Hydra].pickupAmmo);
        break;
      case 'ammo':
        give(W.Carbine, WEAPONS[W.Carbine].pickupAmmo);
        give(W.Scatter, WEAPONS[W.Scatter].pickupAmmo);
        if (p.has[W.Hydra]) give(W.Hydra, 6);
        break;
    }
    return true;
  }
}
