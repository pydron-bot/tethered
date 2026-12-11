// The authoritative match simulation: fixed tick, no rendering knowledge.
// Every frame (human or bot) is driven only by an Input per tick, so the same
// World runs locally for solo play and on a server later. The renderer reads
// state and the per-tick `events` list.

import { abilityCooldown, loadoutPrimary, ROLE_TUNING, ROLES, type AbilityKind } from './roles.ts';
import { Assault, boxDist, OBJECTIVES, type AssaultEventKind, type BaseSystem } from './assault.ts';
import { PICKUP_THROWABLE, PICKUP_WEAPON, type GameMap, type PickupDef, type PickupKind, type SpawnPoint } from './map.ts';
import {
  add,
  clamp,
  copy,
  cross,
  anglesFromDir,
  dirFromAngles,
  dist,
  distXZ,
  dot,
  norm,
  rayBox,
  rayBoxT,
  scale,
  sub,
  v3,
  wrapAngle,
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
  STEP,
} from './physics.ts';
import { MatchStats, type AnnounceKind, type FeatKind } from './feats.ts';
import { forwardOf, hullDistXZ, muzzleOf, rayVehicle, rightOf, seatsOf, tuningOf, vehicleBox, VEHICLES, type Vehicle } from './vehicles.ts';
import { Rng } from './rng.ts';
import {
  ADS,
  BLADE,
  CARBINE,
  FALLBACK_ORDER,
  HYDRA,
  MORTAR,
  PISTOL,
  RAIL,
  RULES,
  SCATTER,
  SMG,
  SPAWN_HAS,
  T,
  THROW,
  THROWABLES,
  W,
  WEAPONS,
} from './weapons.ts';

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
  /** Throwable (held to cook, thrown on release): G, and B for the alt throw. */
  throw: boolean;
  throwAlt: boolean;
  /** Role ability (F), pressed this tick. */
  ability?: boolean;
  /** Get on / off a vehicle (E), pressed this tick. */
  use?: boolean;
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
  throw: false,
  throwAlt: false,
});

export type KillWeapon =
  | 'carbine'
  | 'emp'
  | 'scatter'
  | 'slug'
  | 'hydra'
  | 'fall'
  | 'pistol'
  | 'fan'
  | 'blade'
  | 'lunge'
  | 'spine'
  | 'smg'
  | 'ricochet'
  | 'rail'
  | 'mortar'
  | 'sticky'
  | 'shard'
  | 'mine'
  /** An Engineer's Sentry turret (credited to the Engineer). */
  | 'sentry'
  /** A base turret (attack/defend; nobody's credited). */
  | 'turret'
  /** Run down by a vehicle; caught in a vehicle's wreck. */
  | 'roadkill'
  | 'wreck'
  /** The Bastion APC's roof autocannon. */
  | 'apcgun';

/** Everything that bursts: projectiles, grenades, mines. */
export type BlastKind = 'rocket' | 'emp' | 'mortar' | 'sticky' | 'shard' | 'overload' | 'haze' | 'mine' | 'wreck' | 'bigwreck';
export type ProjectileKind = 'rocket' | 'emp' | 'mortar' | 'sticky' | 'shard' | 'overload' | 'haze';

/** Radius, damage, splash falloff, knockback and kill credit per blast kind (read at use: tunable). */
export function blastOf(kind: BlastKind): { radius: number; damage: number; edge: number; knockback: number; kill: KillWeapon } {
  switch (kind) {
    case 'rocket':
      return { radius: HYDRA.radius, damage: HYDRA.damage, edge: HYDRA.edge, knockback: HYDRA.knockback, kill: 'hydra' };
    case 'emp':
      return { radius: CARBINE.emp.radius, damage: CARBINE.emp.damage, edge: HYDRA.edge, knockback: 0, kill: 'emp' };
    case 'mortar':
      return { radius: MORTAR.radius, damage: MORTAR.damage, edge: MORTAR.edge, knockback: MORTAR.knockback, kill: 'mortar' };
    case 'sticky':
      return { radius: MORTAR.sticky.radius, damage: MORTAR.sticky.damage, edge: MORTAR.edge, knockback: MORTAR.knockback, kill: 'sticky' };
    case 'shard':
      return { radius: THROW.shard.radius, damage: THROW.shard.damage, edge: THROW.shard.edge, knockback: THROW.shard.knockback, kill: 'shard' };
    case 'mine':
      return { radius: THROW.mine.radius, damage: THROW.mine.damage, edge: THROW.mine.edge, knockback: THROW.mine.knockback, kill: 'mine' };
    case 'overload':
      return { radius: THROW.overload.radius, damage: 0, edge: 1, knockback: 0, kill: 'shard' };
    case 'haze':
      return { radius: THROW.haze.radius, damage: 0, edge: 1, knockback: 0, kill: 'shard' };
    case 'wreck':
      return { radius: VEHICLES.bike.wreckRadius, damage: VEHICLES.bike.wreckDamage, edge: 0.3, knockback: 9, kill: 'wreck' };
    case 'bigwreck':
      return { radius: VEHICLES.apc.wreckRadius, damage: VEHICLES.apc.wreckDamage, edge: 0.3, knockback: 12, kill: 'wreck' };
  }
}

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
  /** Fire held last tick (the Rail Rifle shoots on release). */
  prevFire: boolean;
  /** Flechette SMG ricochet darts: time left, and the cooldown. */
  ricochetT: number;
  ricochetCd: number;
  /** Rail Rifle charge, 0..1 (0 = not charging). */
  railCharge: number;
  /** Carried throwable (T.*, -1 none) and how many. */
  nade: number;
  nades: number;
  /** Seconds the throwable has been cooking (-1 = not holding it), whether it's the alt throw, throw cooldown. */
  cookT: number;
  cookAlt: boolean;
  throwCd: number;
  /** Optics whited out by an Overload grenade (seconds left). */
  blindT: number;
  /** Movement feel: buffered jump press, time since last on the ground, crouch pressed mid-air (slide on landing). */
  jumpBufT: number;
  airT: number;
  slideQueued: boolean;
  /** Role (roles.ts; set at spawn from `nextRole`), the role picked for the next re-tether, ability cooldown left. */
  role: number;
  nextRole: number;
  /** Loadout within the role (0 standard, 1 the role's `alt`, e.g. Marksman), and the one for the next re-tether. */
  loadout: number;
  nextLoadout: number;
  abilityCd: number;
  /** Infiltrator cloak: seconds left (0 = visible). */
  cloakT: number;
  /** Vehicle id this frame is riding (-1 on foot) and its seat (0 driver, 1 gunner). Riding: no hand weapons, throwables or ability. */
  vehicle: number;
  seat: number;
  /** Dev-panel cheats (src/dev/cheats.ts). Undefined for every normal frame. */
  cheat?: Cheats;
}

/** An Engineer's deployed auto-turret. */
export interface Sentry {
  id: number;
  owner: number;
  team: number;
  /** Base, on the ground. The head (muzzle) is at `pos.y + SENTRY_HEAD`. */
  pos: V3;
  yaw: number;
  pitch: number;
  health: number;
  born: number;
  refireT: number;
  /** Frame it is tracking (-1 none) and since when (reaction delay). */
  target: number;
  targetT: number;
  dead: boolean;
}

/** Sentry geometry: head height above its base, and its hit box half-size. */
export const SENTRY_HEAD = 1.05;
export const SENTRY_HALF = 0.45;
export function sentryBox(s: { pos: V3 }): Box {
  return { min: { x: s.pos.x - SENTRY_HALF, y: s.pos.y, z: s.pos.z - SENTRY_HALF }, max: { x: s.pos.x + SENTRY_HALF, y: s.pos.y + SENTRY_HEAD + 0.3, z: s.pos.z + SENTRY_HALF } };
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
  kind: ProjectileKind;
  owner: number;
  team: number;
  pos: V3;
  prev: V3;
  vel: V3;
  age: number;
  dead: boolean;
  /** Age at which it bursts (timed kinds), or 0. */
  fuse: number;
  /** Alt variant (chaff haze). */
  alt: boolean;
  /** Sticky charge: stuck to a surface (-1) or a frame (its id), offset from that frame; undefined = still flying. */
  stuckTo?: number;
  stuckOff?: V3;
}

/** A planted Tripmine. `end` is the wire's far end (wire mode only). */
export interface Mine {
  id: number;
  owner: number;
  team: number;
  pos: V3;
  normal: V3;
  wire: boolean;
  end: V3;
  armAt: number;
  dead: boolean;
}

/** A Haze cloud: blocks bot sight (World.hazeBlocks); chaff scrambles enemy frames inside. */
export interface Cloud {
  id: number;
  pos: V3;
  radius: number;
  born: number;
  until: number;
  chaff: boolean;
  team: number;
  owner: number;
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
  | { type: 'explode'; pos: V3; radius: number; kind: BlastKind; owner: number }
  | { type: 'throw'; p: number; kind: number; alt: boolean }
  | { type: 'plant'; p: number; pos: V3; wire: boolean }
  | { type: 'stick'; pos: V3; frame: number }
  | { type: 'blind'; p: number; amount: number }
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
  // Roles (roles.ts): an ability went off; a Sentry fired, or went down.
  | { type: 'ability'; p: number; kind: AbilityKind; pos: V3 }
  | { type: 'sentryShot'; id: number; from: V3; to: V3 }
  | { type: 'sentryDown'; id: number; pos: V3; by: number }
  // Vehicles (vehicles.ts): built at a pad, got on / off, hit, wrecked, recalled when abandoned.
  | { type: 'vehicleSpawn'; id: number }
  | { type: 'enter'; p: number; id: number }
  | { type: 'exit'; p: number; id: number }
  | { type: 'vehicleHit'; id: number; attacker: number; damage: number }
  | { type: 'vehicleDown'; id: number; pos: V3; by: number }
  | { type: 'vehicleGone'; id: number }
  | { type: 'deploy'; id: number; on: boolean }
  | { type: 'vehicleShot'; id: number; p: number; from: V3; to: V3 }
  | { type: 'matchEnd'; winner: number }
  // Attack / defend (assault.ts): objective moments, and hits on the generator.
  | { type: 'assault'; what: AssaultEventKind; team: number; stage: number; sys: number }
  /** A base turret fired (`sys` = index into Assault.systems). */
  | { type: 'turretShot'; sys: number; from: V3; to: V3 }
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
  /** Roles on (roles.ts): role loadouts and abilities. Off: everyone carries every primary, no abilities. */
  roles: boolean;
}

export const DEFAULT_SETTINGS: MatchSettings = { teamSize: 8, scoreLimit: 80, timeLimit: 600, seed: 1, roles: false };

export class World {
  readonly map: GameMap;
  readonly col: Collider;
  readonly rng: Rng;
  readonly settings: MatchSettings;
  time = 0;
  tick = 0;
  players: Player[] = [];
  projectiles: Projectile[] = [];
  mines: Mine[] = [];
  clouds: Cloud[] = [];
  sentries: Sentry[] = [];
  vehicles: Vehicle[] = [];
  private vehiclesById = new Map<number, Vehicle>();
  /** Per vehicle pad: when it may build its next vehicle. */
  padReadyAt: number[] = [];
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
   * Practice mode (practice.ts): where a frame (re)spawns, overriding the map's
   * spawn points (null = the usual pick), and frames that take no damage
   * (falling out of the map still kills). Unused in matches.
   */
  spawnHook: ((p: Player) => SpawnPoint | null) | null = null;
  readonly invulnerable = new Set<number>();
  /**
   * Attack / defend state when the map has an `assault` definition (null: team
   * deathmatch). Then `score` counts objectives taken and the rounds, not the
   * score or time limit, end the match.
   */
  readonly assault: Assault | null;
  private nextProj = 1;
  /** Damage × on vehicles for the trace in progress (the APC gun is anti-vehicle). */
  private traceVsVehicle = 1;

  constructor(map: GameMap, settings: Partial<MatchSettings> = {}) {
    this.map = map;
    this.col = new Collider(map);
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.rng = new Rng(this.settings.seed);
    this.pickups = map.pickups.map((def) => ({ def, available: true, timer: 0 }));
    this.assault = map.assault ? new Assault(map.assault) : null;
    if (this.assault) this.col.gates = this.assault.gates;
    this.padReadyAt = (map.vehicles ?? []).map(() => 0);
    (map.vehicles ?? []).forEach((_, i) => this.buildVehicle(i));
  }

  addPlayer(name: string, team: number, bot: boolean, role = 0, loadout = 0): Player {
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
      has: [...SPAWN_HAS],
      ammo: WEAPONS.map(() => 0),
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
      prevFire: false,
      ricochetT: 0,
      ricochetCd: 0,
      railCharge: 0,
      nade: -1,
      nades: 0,
      cookT: -1,
      cookAlt: false,
      throwCd: 0,
      blindT: 0,
      jumpBufT: 0,
      airT: 0,
      slideQueued: false,
      role,
      nextRole: role,
      loadout,
      nextLoadout: loadout,
      abilityCd: 0,
      cloakT: 0,
      vehicle: -1,
      seat: 0,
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
    this.stepMines();
    this.stepClouds();
    this.stepSentries(dt);
    if (this.assault) this.stepTurrets(dt);
    this.stepVehicles(dt);
    this.stepPickups(dt);
    if (this.assault) this.assault.step(this, dt);
    else if (this.time >= this.settings.timeLimit) this.endMatch();
    this.stats.process(this);
  }

  // ---------------------------------------------------------------- players

  private spawn(p: Player): void {
    const points = this.assault ? this.assault.spawnPoints(p.team) : this.map.spawns[p.team];
    const enemies = this.players.filter((q) => q.alive && q.team !== p.team);
    let fixed = this.spawnHook?.(p) ?? null;
    // A deployed Bastion of the side: a forward spawn (always for a human, often for a bot).
    if (!fixed && !this.assault) {
      const carriers = this.spawnVehicles(p.team);
      if (carriers.length && (!p.bot || this.rng.next() < 0.5)) {
        const v = carriers[Math.floor(this.rng.next() * carriers.length)];
        const at = this.besideVehicle(v, Math.floor(this.rng.next() * 4));
        if (at) fixed = { pos: at, yaw: v.yaw };
      }
    }
    let best = fixed ?? points[0];
    let bestScore = -Infinity;
    if (!fixed) for (const s of points) {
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
    p.has = [...SPAWN_HAS];
    p.ammo = WEAPONS.map((w) => w.spawnAmmo);
    p.role = p.nextRole;
    p.loadout = ROLES[p.role]?.alt ? p.nextLoadout : 0;
    p.abilityCd = 0;
    p.cloakT = 0;
    p.vehicle = -1;
    p.seat = 0;
    const role = this.settings.roles ? ROLES[p.role] : null;
    if (role) {
      // Blade, pistol and the role's primary; the other primaries are left at the door.
      p.has[W.Carbine] = p.has[W.Scatter] = p.has[W.Smg] = false;
      const lo = loadoutPrimary(p.role, p.loadout);
      p.has[lo.primary] = true;
      if (lo.ammo !== null) p.ammo[lo.primary] = lo.ammo;
      for (const w of lo.also) p.has[w] = true;
      p.armour += ROLE_TUNING.plating[role.key];
    }
    p.ricochetT = 0;
    p.ricochetCd = 0;
    p.railCharge = 0;
    p.nade = role ? role.throwable : T.Shard;
    p.nades = role ? ROLE_TUNING.nades[role.key] : THROW.spawnShards;
    p.cookT = -1;
    p.throwCd = 0;
    p.blindT = 0;
    p.reloadT = 0;
    p.fanning = false;
    p.bloom = 0;
    p.ads = 0;
    p.lungeT = 0;
    p.lungeCd = 0;
    p.jumpBufT = 0;
    p.airT = 0;
    p.slideQueued = false;
    p.weapon = role ? loadoutPrimary(p.role, p.loadout).primary : W.Carbine;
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
    p.prevPos.x = p.pos.x;
    p.prevPos.y = p.pos.y;
    p.prevPos.z = p.pos.z;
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
    // Vehicles: E gets on the nearest free one, or off the one you're riding.
    if (inp.use) {
      if (p.vehicle >= 0) this.exitVehicle(p);
      else this.enterVehicle(p);
    }
    if (p.vehicle >= 0) {
      this.stepRider(p, inp, dt);
      return;
    }
    p.dodgeCd -= dt;
    p.recoverT -= dt;
    p.scrambleT -= dt;
    p.blindT = Math.max(0, p.blindT - dt);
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
    this.stepThrow(p, inp, dt);
    this.stepAbility(p, inp, dt);
    p.prevAlt = inp.alt;
    p.prevFire = inp.fire;
  }

  /** Dev cheats that act every tick (god mode is checked in damage()). */
  private applyCheats(p: Player): void {
    if (p.cheat!.infiniteAmmo) {
      for (let i = 0; i < WEAPONS.length; i++) if (p.has[i]) p.ammo[i] = Math.max(p.ammo[i], WEAPONS[i].maxAmmo);
      p.reloadT = 0;
      if (p.nade >= 0) p.nades = Math.max(p.nades, THROWABLES[p.nade].max);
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
    this.stepThrow(p, inp, dt);
    p.prevAlt = inp.alt;
    p.prevFire = inp.fire;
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
    p.ricochetCd -= dt;
    p.ricochetT = Math.max(0, p.ricochetT - dt);
    this.stepSidearms(p, inp, dt);

    // Switch on request, or automatically when empty.
    let want = inp.weapon;
    if (want < 0 && !this.usable(p, p.weapon) && p.load === 0) {
      for (const w of FALLBACK_ORDER) {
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
      p.railCharge = 0;
    }
    // Aim down sights: not with the blade, mid-switch, sliding or lunging. The Rail Rifle's alt is its optics.
    const aiming = (inp.ads || (inp.alt && p.weapon === W.Rail)) && p.weapon !== W.Blade && p.switchT <= 0 && p.slideT <= 0 && p.lungeT <= 0;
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
    } else if (p.weapon === W.Smg) {
      this.stepSmg(p, inp);
    } else if (p.weapon === W.Rail) {
      this.stepRail(p, inp, dt);
    } else if (p.weapon === W.Mortar) {
      this.stepMortar(p, inp);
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

  /** Flechette SMG: darts; alt arms a few seconds of ricochet darts. */
  private stepSmg(p: Player, inp: Input): void {
    const r = SMG.ricochet;
    if (inp.alt && !p.prevAlt && p.ricochetCd <= 0 && p.ammo[W.Smg] >= r.cost) {
      p.ammo[W.Smg] -= r.cost;
      p.ricochetT = r.time;
      p.ricochetCd = r.cooldown;
      this.fired(p, W.Smg, true);
    }
    if (inp.fire && p.refireT <= 0 && p.ammo[W.Smg] > 0) {
      p.ammo[W.Smg]--;
      p.refireT += SMG.refire;
      this.fired(p, W.Smg, false);
      const bounce = p.ricochetT > 0;
      this.hitscan(p, SMG.damage, SMG.spread * adsMult(p, ADS.smg.spread), SMG.headMult, SMG.range, 'smg', 0, W.Smg, bounce, SMG.falloff, bounce);
    }
  }

  /** Rail Rifle: hold fire to charge, release to shoot. */
  private stepRail(p: Player, inp: Input, dt: number): void {
    if (p.ammo[W.Rail] <= 0) {
      p.railCharge = 0;
      return;
    }
    if (inp.fire && p.refireT <= 0) {
      p.railCharge = Math.min(1, Math.max(p.railCharge, 1e-3) + dt / RAIL.chargeTime);
    } else if (!inp.fire && p.railCharge > 0) {
      const k = p.railCharge;
      p.railCharge = 0;
      p.ammo[W.Rail]--;
      p.refireT = RAIL.refire;
      this.fired(p, W.Rail, k >= 1);
      const dmg = RAIL.minDamage + (RAIL.maxDamage - RAIL.minDamage) * k;
      this.hitscan(p, dmg, RAIL.hipSpread * adsMult(p, ADS.rail.spread), RAIL.headMult, RAIL.range, 'rail', 0, W.Rail, k >= 1);
    }
  }

  /** Arc Mortar: bouncing timed charges; alt fires a sticky, alt again detonates it. */
  private stepMortar(p: Player, inp: Input): void {
    const s = MORTAR.sticky;
    if (inp.alt && !p.prevAlt) {
      const mine = this.projectiles.filter((pr) => pr.kind === 'sticky' && pr.owner === p.id && !pr.dead);
      if (mine.length > 0) {
        // Detonate by hand (once armed).
        if (mine.every((pr) => pr.age >= s.arm)) {
          for (const pr of mine) this.burst(pr);
          this.events.push({ type: 'fire', p: p.id, weapon: W.Mortar, alt: true });
        }
        return;
      }
      if (p.refireT <= 0 && p.ammo[W.Mortar] >= s.cost) {
        p.ammo[W.Mortar] -= s.cost;
        p.refireT += s.refire;
        this.fired(p, W.Mortar, true);
        this.launch(p, 'sticky', add(scale(dirFromAngles(p.yaw, p.pitch), s.speed), { x: 0, y: s.up, z: 0 }), s.life);
      }
      return;
    }
    if (inp.fire && p.refireT <= 0 && p.ammo[W.Mortar] > 0) {
      p.ammo[W.Mortar]--;
      p.refireT += MORTAR.refire;
      this.fired(p, W.Mortar, false);
      this.launch(p, 'mortar', add(scale(dirFromAngles(p.yaw, p.pitch), MORTAR.speed), { x: 0, y: MORTAR.up, z: 0 }), MORTAR.fuse);
    }
  }

  // ------------------------------------------------------------- throwables

  /**
   * Hold G/B to cook the carried throwable, release to throw (B: the alt
   * throw). A Shard or Overload cooked past its fuse goes off in your hand.
   * Tripmines plant instead of flying.
   */
  private stepThrow(p: Player, inp: Input, dt: number): void {
    p.throwCd -= dt;
    const held = p.cookAlt ? inp.throwAlt : inp.throw;
    if (p.cookT < 0) {
      if ((inp.throw || inp.throwAlt) && p.nades > 0 && p.nade >= 0 && p.throwCd <= 0 && p.lungeT <= 0) {
        p.cookT = 0;
        p.cookAlt = !inp.throw;
      }
      return;
    }
    p.cookT += dt;
    const fuse = this.fuseOf(p.nade);
    if (fuse > 0 && p.cookT >= fuse) {
      // Held too long.
      p.nades--;
      p.cookT = -1;
      p.throwCd = THROW.cooldown;
      this.blast(this.center(p), p.nade === T.Overload ? 'overload' : 'shard', p);
      if (p.nades <= 0) p.nade = -1;
      return;
    }
    if (held) return;
    const alt = p.cookAlt;
    const cooked = p.cookT;
    p.cookT = -1;
    p.throwCd = THROW.cooldown;
    p.refireT = Math.max(p.refireT, 0.2);
    if (p.nade === T.Mine) {
      if (!this.plantMine(p, alt)) return;
    } else {
      const d = dirFromAngles(p.yaw, p.pitch);
      const roll = alt && p.nade !== T.Haze;
      const sp = roll ? THROW.roll.speed : THROW.speed;
      const up = roll ? THROW.roll.up : THROW.up;
      const vel = add(add(scale(d, sp), scale(p.vel, 0.5)), { x: 0, y: up, z: 0 });
      const kind: ProjectileKind = p.nade === T.Shard ? 'shard' : p.nade === T.Overload ? 'overload' : 'haze';
      const left = fuse > 0 ? Math.max(0.05, fuse - cooked) : THROW.haze.fuse;
      this.launch(p, kind, vel, left, alt);
    }
    this.events.push({ type: 'throw', p: p.id, kind: p.nade, alt });
    p.lastFireT = this.time;
    p.nades--;
    if (p.nades <= 0) p.nade = -1;
  }

  /** Cookable fuse of a throwable kind (0: not cookable). */
  private fuseOf(nade: number): number {
    return nade === T.Shard ? THROW.shard.fuse : nade === T.Overload ? THROW.overload.fuse : 0;
  }

  /** Plant a Tripmine on the surface you're looking at (or at your feet). False if there's no room. */
  private plantMine(p: Player, wire: boolean): boolean {
    const m = THROW.mine;
    const eye = this.eye(p);
    const d = dirFromAngles(p.yaw, p.pitch);
    let pos: V3;
    let normal: V3;
    const hit = this.col.ray(eye, d, m.reach);
    if (hit) {
      normal = hit.normal;
      pos = add(add(eye, scale(d, hit.t)), scale(normal, 0.03));
    } else {
      const g = this.col.groundBelow({ x: p.pos.x, y: p.pos.y + 0.3, z: p.pos.z }, 2);
      if (g === null) return false;
      normal = v3(0, 1, 0);
      pos = { x: p.pos.x, y: g + 0.03, z: p.pos.z };
    }
    let end = copy(pos);
    if (wire) {
      const w = this.col.ray(pos, normal, m.wire);
      end = add(pos, scale(normal, w ? w.t : m.wire));
    }
    const own = this.mines.filter((x) => x.owner === p.id && !x.dead);
    if (own.length >= m.max) own[0].dead = true;
    this.mines.push({ id: this.nextProj++, owner: p.id, team: p.team, pos, normal, wire, end, armAt: this.time + m.arm, dead: false });
    this.events.push({ type: 'plant', p: p.id, pos: copy(pos), wire });
    return true;
  }

  /** Armed mines whose trigger an enemy is in. */
  private stepMines(): void {
    const m = THROW.mine;
    for (const mine of this.mines) {
      if (mine.dead || this.time < mine.armAt) continue;
      for (const q of this.players) {
        if (!q.alive || q.team === mine.team || !this.hittable(q)) continue;
        let trip = false;
        if (mine.wire) {
          const len = dist(mine.pos, mine.end);
          if (len > 0.05) trip = rayBox(mine.pos, norm(sub(mine.end, mine.pos)), bodyBox(q.pos, q.height), len) !== null;
        } else {
          const cx = clamp(mine.pos.x, q.pos.x - RADIUS, q.pos.x + RADIUS);
          const cy = clamp(mine.pos.y, q.pos.y, q.pos.y + q.height);
          const cz = clamp(mine.pos.z, q.pos.z - RADIUS, q.pos.z + RADIUS);
          trip = Math.hypot(mine.pos.x - cx, mine.pos.y - cy, mine.pos.z - cz) < m.prox && this.col.clear(mine.pos, this.center(q));
        }
        if (trip) {
          this.detonateMine(mine);
          break;
        }
      }
      // Vehicles of the other side trip them too.
      if (!mine.dead)
        for (const v of this.vehicles) {
          if (v.dead || v.team === mine.team) continue;
          const vb = vehicleBox(v);
          const trip = mine.wire
            ? dist(mine.pos, mine.end) > 0.05 && rayBox(mine.pos, norm(sub(mine.end, mine.pos)), vb, dist(mine.pos, mine.end)) !== null
            : boxDist(mine.pos, vb) < m.prox + 0.3;
          if (trip) {
            this.detonateMine(mine);
            break;
          }
        }
    }
    let anyDead = false;
    for (let i = 0; i < this.mines.length; i++) if (this.mines[i].dead) { anyDead = true; break; }
    if (anyDead) this.mines = this.mines.filter((x) => !x.dead);
  }

  private detonateMine(mine: Mine): void {
    if (mine.dead) return;
    mine.dead = true;
    this.blast(add(mine.pos, scale(mine.normal, 0.1)), 'mine', this.players[mine.owner] ?? null);
  }

  /** Haze clouds expire; chaff scrambles enemy frames inside. */
  private stepClouds(): void {
    if (this.clouds.length === 0) return;
    let anyExpired = false;
    for (const c of this.clouds) {
      if (this.time >= c.until) anyExpired = true;
      if (!c.chaff) continue;
      for (const q of this.players) {
        if (!q.alive || q.team === c.team || !this.hittable(q)) continue;
        if (dist(this.center(q), c.pos) < c.radius) q.scrambleT = Math.max(q.scrambleT, THROW.haze.scramble);
      }
    }
    if (anyExpired) this.clouds = this.clouds.filter((c) => this.time < c.until);
  }

  /** Does Haze block the sight line a→b? (A cloud's middle 85% is opaque.) */
  hazeBlocks(a: V3, b: V3): boolean {
    const n = this.clouds.length;
    if (n === 0) return false;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const len = Math.hypot(abx, aby, abz);
    if (len < 1e-6) return false;
    const invLen = 1 / len;
    const dx = abx * invLen;
    const dy = aby * invLen;
    const dz = abz * invLen;
    const now = this.time;
    for (let i = 0; i < n; i++) {
      const c = this.clouds[i];
      const grow = (now - c.born) / 0.6;
      const r = c.radius * 0.85 * (grow < 1 ? grow : 1);
      let t = (c.pos.x - a.x) * dx + (c.pos.y - a.y) * dy + (c.pos.z - a.z) * dz;
      if (t < 0) t = 0;
      else if (t > len) t = len;
      const ex = a.x + dx * t - c.pos.x;
      const ey = a.y + dy * t - c.pos.y;
      const ez = a.z + dz * t - c.pos.z;
      if (ex * ex + ey * ey + ez * ez < r * r) return true;
    }
    return false;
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
      if (!q.alive || q === p || q.team === p.team || !this.hittable(q)) continue;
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
    bounce = false,
  ): void {
    const eye = this.eye(p);
    const dir = this.spreadDir(dirFromAngles(p.yaw, p.pitch), spread);
    const end = this.trace(p, eye, dir, range, damage, headMult, kind, knockback, weapon, alt, falloff, 0);
    // Ricochet darts: a wall hit bounces once.
    if (bounce && end.wall) {
      const n = end.wall.normal;
      const rd = norm(sub(dir, scale(n, 2 * dot(dir, n))));
      const from = add(end.pos, scale(n, 0.02));
      this.trace(p, from, rd, SMG.ricochet.bounceRange, damage * SMG.ricochet.bounceMult, headMult, 'ricochet', 0, weapon, true, undefined, end.dist);
    }
  }

  /**
   * One hitscan leg from `from` along `dir`: the nearest frame (head or body),
   * enemy mine or wall. Emits the tracer and impact, deals the damage. `already`
   * = distance travelled before this leg (falloff counts it).
   */
  private trace(
    p: Player,
    from: V3,
    dir: V3,
    range: number,
    damage: number,
    headMult: number,
    kind: KillWeapon,
    knockback: number,
    weapon: number,
    alt: boolean,
    falloff: { start: number; end: number; min: number } | undefined,
    already: number,
  ): { pos: V3; wall: { t: number; normal: V3 } | null; dist: number } {
    const wall = this.col.ray(from, dir, range);
    let maxT = wall ? wall.t : range;
    const fx = from.x;
    const fy = from.y;
    const fz = from.z;
    const invX = Math.abs(dir.x) < 1e-12 ? 0 : 1 / dir.x;
    const invY = Math.abs(dir.y) < 1e-12 ? 0 : 1 / dir.y;
    const invZ = Math.abs(dir.z) < 1e-12 ? 0 : 1 / dir.z;
    let victim: Player | null = null;
    let head = false;
    for (const q of this.players) {
      if (!q.alive || q === p || q.team === p.team || !this.hittable(q)) continue;
      const qx = q.pos.x;
      const qy = q.pos.y;
      const qz = q.pos.z;
      const top = qy + q.height;
      const t1 = rayBoxT(fx, fy, fz, invX, invY, invZ, qx - HEAD_HALF, top - HEAD_DROP, qz - HEAD_HALF, qx + HEAD_HALF, top, qz + HEAD_HALF, maxT);
      if (t1 >= 0) {
        maxT = t1;
        victim = q;
        head = true;
      }
      const t2 = rayBoxT(fx, fy, fz, invX, invY, invZ, qx - RADIUS, qy, qz - RADIUS, qx + RADIUS, top - HEAD_DROP, qz + RADIUS, maxT);
      if (t2 >= 0) {
        maxT = t2;
        victim = q;
        head = false;
      }
    }
    // Enemy Tripmines can be shot off the wall.
    let mineHit: Mine | null = null;
    for (const m of this.mines) {
      if (m.dead || m.team === p.team) continue;
      const r = 0.2;
      const t = rayBoxT(fx, fy, fz, invX, invY, invZ, m.pos.x - r, m.pos.y - r, m.pos.z - r, m.pos.x + r, m.pos.y + r, m.pos.z + r, maxT);
      if (t >= 0) {
        maxT = t;
        mineHit = m;
        victim = null;
      }
    }
    // Enemy Sentries take hitscan fire.
    let sentryHit: Sentry | null = null;
    for (const s of this.sentries) {
      if (s.dead || s.team === p.team) continue;
      const t = rayBoxT(fx, fy, fz, invX, invY, invZ, s.pos.x - SENTRY_HALF, s.pos.y, s.pos.z - SENTRY_HALF, s.pos.x + SENTRY_HALF, s.pos.y + SENTRY_HEAD + 0.3, s.pos.z + SENTRY_HALF, maxT);
      if (t >= 0) {
        maxT = t;
        sentryHit = s;
        victim = null;
        mineHit = null;
      }
    }
    // Enemy vehicles (and empty ones of no side) take hitscan fire, at a discount.
    let vehicleHit: Vehicle | null = null;
    for (const v of this.vehicles) {
      if (v.dead || v.team === p.team) continue;
      const T = tuningOf(v);
      const r = Math.max(T.length, T.width, T.height) * 0.75 + 0.5;
      const vx = v.pos.x - fx;
      const vy = v.pos.y + T.height * 0.5 - fy;
      const vz = v.pos.z - fz;
      const proj = vx * dir.x + vy * dir.y + vz * dir.z;
      if (proj < -r || proj > maxT + r) continue;
      const perpSq = vx * vx + vy * vy + vz * vz - proj * proj;
      if (perpSq > r * r) continue;
      const h = rayVehicle(from, dir, v, maxT);
      if (h) {
        maxT = h.t;
        vehicleHit = v;
        victim = null;
        mineHit = null;
        sentryHit = null;
      }
    }
    const end = add(from, scale(dir, maxT));
    if (weapon >= 0) this.events.push({ type: 'tracer', p: p.id, from, to: end, weapon, alt });
    const scaled = (dmg: number): number => {
      const travelled = already + maxT;
      if (!falloff || travelled <= falloff.start) return dmg;
      const k = Math.min(1, (travelled - falloff.start) / Math.max(1e-6, falloff.end - falloff.start));
      return dmg * (1 - k * (1 - falloff.min));
    };
    if (mineHit) {
      this.detonateMine(mineHit);
      return { pos: end, wall: null, dist: already + maxT };
    }
    if (sentryHit) {
      this.events.push({ type: 'impact', pos: end, normal: scale(dir, -1), weapon });
      this.damageSentry(sentryHit, scaled(damage), p);
      return { pos: end, wall: null, dist: already + maxT };
    }
    if (vehicleHit) {
      this.events.push({ type: 'impact', pos: end, normal: scale(dir, -1), weapon });
      this.damageVehicle(vehicleHit, scaled(damage) * tuningOf(vehicleHit).smallArms * this.traceVsVehicle, p);
      return { pos: end, wall: null, dist: already + maxT };
    }
    if (victim) {
      if (knockback > 0) {
        victim.vel.x += dir.x * knockback;
        victim.vel.z += dir.z * knockback;
        victim.vel.y += Math.max(0, dir.y * knockback) + 3;
        victim.onGround = false;
      }
      this.damage(victim, scaled(damage * (head ? headMult : 1)), p, kind, head);
      return { pos: end, wall: null, dist: already + maxT };
    }
    if (wall) {
      this.events.push({ type: 'impact', pos: end, normal: wall.normal, weapon });
      // Attack / defend: the shot hit the shield generator.
      const a = this.assault;
      const gen = a?.shootable(p.team);
      if (gen) {
        const h = rayBox(from, dir, gen, wall.t + 0.01);
        if (h && h.t >= wall.t - 0.01) a!.damageGen(this, p, scaled(damage), 'shot', end);
      }
      // ...or a base system (spawn tube, turret).
      if (a) {
        for (const s of a.systems) {
          if (!a.targetable(s, p.team)) continue;
          const h = rayBox(from, dir, s.box, wall.t + 0.01);
          if (h && h.t >= wall.t - 0.01) {
            a.damageSystem(this, s, p, scaled(damage), 'shot', end);
            break;
          }
        }
      }
    }
    return { pos: end, wall, dist: already + maxT };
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
    if (victim.cheat?.god || this.invulnerable.has(victim.id)) return;
    if (!pierce) amount *= RULES.damageScale;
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
    const a = this.assault;
    victim.respawnAt = this.time + RULES.respawnTime + (a && !a.isAttacker(victim.team) ? OBJECTIVES.defenderDelay + (a.held ? OBJECTIVES.holdDelay : 0) : 0);
    victim.load = 0;
    victim.lungeT = 0;
    victim.fanning = false;
    victim.railCharge = 0;
    victim.blindT = 0;
    victim.cloakT = 0;
    // Its sticky charges fizzle; a grenade it was cooking drops, still live.
    for (const pr of this.projectiles) if (pr.kind === 'sticky' && pr.owner === victim.id) pr.dead = true;
    if (victim.cookT >= 0 && (victim.nade === T.Shard || victim.nade === T.Overload)) {
      const pos = this.center(victim);
      const left = Math.max(0.05, this.fuseOf(victim.nade) - victim.cookT);
      const kind: ProjectileKind = victim.nade === T.Shard ? 'shard' : 'overload';
      this.projectiles.push({ id: this.nextProj++, kind, owner: victim.id, team: victim.team, pos, prev: copy(pos), vel: { ...victim.vel, y: 1 }, age: 0, dead: false, fuse: left, alt: false });
    }
    victim.cookT = -1;
    if (victim.vehicle >= 0) this.vacate(victim, this.vehicleById(victim.vehicle));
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

  // ------------------------------------------------------------------ roles

  /** F: the role's ability (roles.ts), and the Infiltrator's cloak running down. */
  private stepAbility(p: Player, inp: Input, dt: number): void {
    p.abilityCd = Math.max(0, p.abilityCd - dt);
    if (p.cloakT > 0) {
      p.cloakT = Math.max(0, p.cloakT - dt);
      // Firing, swinging the blade or winding up a throw drops the cloak.
      if (p.lastFireT >= this.time - 1e-6 || p.cookT >= 0 || p.lungeT > 0) p.cloakT = 0;
    }
    if (!this.settings.roles || !inp.ability) return;
    const role = ROLES[p.role];
    if (!role) return;
    // The cloak toggles off early on a second press (no refund).
    if (role.ability === 'cloak' && p.cloakT > 0) {
      p.cloakT = 0;
      return;
    }
    if (p.abilityCd > 0) return;
    switch (role.ability) {
      case 'bulwark':
        p.shield = Math.min(100, p.shield + ROLE_TUNING.bulwark.shield);
        break;
      case 'cloak':
        p.cloakT = ROLE_TUNING.cloak.duration;
        break;
      case 'pulse':
        this.nanitePulse(p);
        break;
      case 'sentry':
        if (!this.deploySentry(p)) return;
        break;
    }
    p.abilityCd = abilityCooldown(p.role);
    this.events.push({ type: 'ability', p: p.id, kind: role.ability, pos: copy(p.pos) });
  }

  /** Is a frame cloaked (to someone at `from`; the shimmer shows up close)? */
  cloakedTo(q: Player, from: V3): boolean {
    return q.cloakT > 0 && dist(from, this.center(q)) > ROLE_TUNING.cloak.closeRange;
  }

  /** Support: heal, re-plate and resupply teammates in reach (line of sight), itself at a reduced share. */
  private nanitePulse(p: Player): void {
    const P = ROLE_TUNING.pulse;
    const c = this.center(p);
    for (const q of this.players) {
      if (!q.alive || q.team !== p.team) continue;
      const self = q === p;
      if (!self && (dist(c, this.center(q)) > P.radius || !this.col.clear(c, this.center(q)))) continue;
      const k = self ? P.selfMult : 1;
      q.health = Math.min(100, q.health + P.health * k);
      q.armour = Math.min(100, q.armour + P.plating * k);
      for (let i = 0; i < WEAPONS.length; i++) {
        const w = WEAPONS[i];
        if (q.has[i] && w.maxAmmo > 0) q.ammo[i] = Math.min(w.maxAmmo, q.ammo[i] + Math.ceil(w.maxAmmo * P.ammo * k));
      }
    }
  }

  /** Engineer: put a Sentry down in front (or at its feet). One each: a new one replaces the old. */
  private deploySentry(p: Player): boolean {
    if (!p.onGround) return false;
    const fwd = { x: -Math.sin(p.yaw), z: -Math.cos(p.yaw) };
    let spot: V3 | null = null;
    for (const r of [1.4, 0.9]) {
      const at = { x: p.pos.x + fwd.x * r, y: p.pos.y + 0.6, z: p.pos.z + fwd.z * r };
      const g = this.col.groundBelow(at, 1.4);
      if (g === null) continue;
      const base = { x: at.x, y: g, z: at.z };
      if (this.col.overlaps(sentryBox({ pos: { ...base, y: base.y + 0.02 } }))) continue;
      if (!this.col.clear(this.eye(p), add(base, v3(0, SENTRY_HEAD, 0)))) continue;
      spot = base;
      break;
    }
    if (!spot) return false;
    for (const s of this.sentries) if (s.owner === p.id && !s.dead) s.dead = true;
    this.sentries.push({ id: this.nextProj++, owner: p.id, team: p.team, pos: spot, yaw: p.yaw, pitch: 0, health: ROLE_TUNING.sentry.health, born: this.time, refireT: 0.6, target: -1, targetT: 0, dead: false });
    return true;
  }

  damageSentry(s: Sentry, amount: number, by: Player | null): void {
    if (s.dead || amount <= 0) return;
    s.health -= amount * RULES.damageScale;
    if (s.health <= 0) {
      s.dead = true;
      this.events.push({ type: 'sentryDown', id: s.id, pos: copy(s.pos), by: by ? by.id : -1 });
    }
  }

  /** Sentries: track the nearest enemy frame they can see, open up after a beat. */
  private stepSentries(dt: number): void {
    const S = ROLE_TUNING.sentry;
    for (const s of this.sentries) {
      if (s.dead) continue;
      const owner = this.players[s.owner];
      if (this.time - s.born > S.life || !owner || owner.team !== s.team) {
        s.dead = true;
        this.events.push({ type: 'sentryDown', id: s.id, pos: copy(s.pos), by: -1 });
        continue;
      }
      const head = add(s.pos, v3(0, SENTRY_HEAD, 0));
      let best: Player | null = null;
      let bestD = S.range;
      for (const q of this.players) {
        if (!q.alive || q.team === s.team || q.cheat?.ignored || !this.hittable(q)) continue;
        const d = dist(head, this.center(q));
        if (d > bestD || this.cloakedTo(q, head)) continue;
        if (!this.col.clear(head, this.center(q)) || this.hazeBlocks(head, this.center(q))) continue;
        best = q;
        bestD = d;
      }
      if (!best) {
        s.target = -1;
        continue;
      }
      if (s.target !== best.id) {
        s.target = best.id;
        s.targetT = this.time;
      }
      const want = anglesFromDir(sub(this.center(best), head));
      const turn = S.turn * dt;
      s.yaw += clamp(wrapAngle(want.yaw - s.yaw), -turn, turn);
      s.pitch += clamp(want.pitch - s.pitch, -turn, turn);
      s.refireT -= dt;
      const off = Math.abs(wrapAngle(want.yaw - s.yaw)) + Math.abs(want.pitch - s.pitch);
      if (s.refireT > 0 || off > 0.12 || this.time - s.targetT < S.reaction) continue;
      s.refireT = S.refire;
      const dir = this.spreadDir(dirFromAngles(s.yaw, s.pitch), S.spread);
      const wall = this.col.ray(head, dir, S.range + 2);
      let maxT = wall ? wall.t : S.range + 2;
      let victim: Player | null = null;
      let isHead = false;
      for (const q of this.players) {
        if (!q.alive || q.team === s.team || !this.hittable(q)) continue;
        const h1 = rayBox(head, dir, headBox(q), maxT);
        if (h1) {
          maxT = h1.t;
          victim = q;
          isHead = true;
        }
        const h2 = rayBox(head, dir, torsoBox(q), maxT);
        if (h2) {
          maxT = h2.t;
          victim = q;
          isHead = false;
        }
      }
      const end = add(head, scale(dir, maxT));
      this.events.push({ type: 'sentryShot', id: s.id, from: head, to: end });
      if (victim) this.damage(victim, S.damage * (isHead ? 1.5 : 1), owner, 'sentry', isHead);
      else if (wall) this.events.push({ type: 'impact', pos: end, normal: wall.normal, weapon: W.Carbine });
    }
    if (this.sentries.some((s) => s.dead)) this.sentries = this.sentries.filter((s) => !s.dead);
  }

  /** Attack/defend base turrets: powered ones in their stages track the nearest attacker they can see and open up after a beat. */
  private stepTurrets(dt: number): void {
    const a = this.assault!;
    const T = OBJECTIVES.turret;
    a.systems.forEach((s, i) => {
      if (s.kind !== 'turret') return;
      if (!a.systemActive(s)) {
        s.target = -1;
        return;
      }
      const best = this.turretTarget(s, T.range);
      if (!best) {
        s.target = -1;
        return;
      }
      if (s.target !== best.id) {
        s.target = best.id;
        s.targetT = this.time;
      }
      this.turretFire(s, best, T, dt, (from, to) => this.events.push({ type: 'turretShot', sys: i, from, to }));
    });
  }

  /** The nearest attacker a base turret can see. */
  private turretTarget(s: BaseSystem, range: number): Player | null {
    let best: Player | null = null;
    let bestD = range;
    for (const q of this.players) {
      if (!q.alive || q.team !== this.assault!.attackers || q.cheat?.ignored || !this.hittable(q)) continue;
      const c = this.center(q);
      const d = dist(s.head, c);
      if (d > bestD || this.cloakedTo(q, s.head)) continue;
      // Only inside its field of fire.
      if (Math.abs(wrapAngle(anglesFromDir(sub(c, s.head)).yaw - s.rest)) > s.arc) continue;
      if (!this.col.clear(s.head, c) || this.hazeBlocks(s.head, c)) continue;
      best = q;
      bestD = d;
    }
    return best;
  }

  /** Turn a turret head towards `tgt` and fire once it's on target (hitscan, no credit). */
  private turretFire(s: BaseSystem, tgt: Player, T: typeof OBJECTIVES.turret, dt: number, shot: (from: V3, to: V3) => void): void {
    const head = s.head;
    const want = anglesFromDir(sub(this.center(tgt), head));
    const turn = T.turn * dt;
    s.yaw += clamp(wrapAngle(want.yaw - s.yaw), -turn, turn);
    s.pitch += clamp(want.pitch - s.pitch, -turn, turn);
    s.refireT -= dt;
    const off = Math.abs(wrapAngle(want.yaw - s.yaw)) + Math.abs(want.pitch - s.pitch);
    if (s.refireT > 0 || off > 0.12 || this.time - s.targetT < T.reaction) return;
    s.refireT = T.refire;
    const dir = this.spreadDir(dirFromAngles(s.yaw, s.pitch), T.spread);
    const wall = this.col.ray(head, dir, T.range + 2);
    let maxT = wall ? wall.t : T.range + 2;
    let victim: Player | null = null;
    let isHead = false;
    for (const q of this.players) {
      if (!q.alive || q.team !== tgt.team || !this.hittable(q)) continue;
      const h1 = rayBox(head, dir, headBox(q), maxT);
      if (h1) {
        maxT = h1.t;
        victim = q;
        isHead = true;
      }
      const h2 = rayBox(head, dir, torsoBox(q), maxT);
      if (h2) {
        maxT = h2.t;
        victim = q;
        isHead = false;
      }
    }
    const end = add(head, scale(dir, maxT));
    shot(head, end);
    if (victim) this.damage(victim, T.damage * (isHead ? 1.5 : 1), null, 'turret', isHead);
    else if (wall) this.events.push({ type: 'impact', pos: end, normal: wall.normal, weapon: W.Carbine });
  }

  // --------------------------------------------------------------- vehicles

  vehicleById(id: number): Vehicle | null {
    const v = this.vehiclesById.get(id);
    return v && !v.dead ? v : null;
  }

  /** Can shots, blasts and blades reach this frame? Not the crew inside an enclosed vehicle. */
  hittable(q: Player): boolean {
    if (q.vehicle < 0) return true;
    const v = this.vehicleById(q.vehicle);
    return !v || !tuningOf(v).enclosed;
  }

  /** Build pad i's vehicle (if nothing is parked on it). */
  private buildVehicle(i: number): boolean {
    const pad = this.map.vehicles![i];
    const T = VEHICLES[pad.kind];
    const blocked =
      this.vehicles.some((v) => !v.dead && distXZ(v.pos, pad.pos) < (T.length + tuningOf(v).length) / 2) ||
      this.players.some((q) => q.alive && distXZ(q.pos, pad.pos) < T.length / 2 + 0.6 && Math.abs(q.pos.y - pad.pos.y) < 2);
    if (blocked) return false;
    const v: Vehicle = {
      id: this.nextProj++,
      kind: pad.kind,
      pad: i,
      team: pad.team,
      pos: copy(pad.pos),
      prevPos: copy(pad.pos),
      vel: v3(),
      onGround: true,
      height: T.height,
      radius: T.radius,
      yaw: pad.yaw,
      prevYaw: pad.yaw,
      pitch: 0,
      roll: 0,
      health: T.health,
      driver: -1,
      gunner: -1,
      gunYaw: pad.yaw,
      gunPitch: 0,
      gunT: 0,
      heat: 0,
      overheated: false,
      deployed: false,
      leftAt: this.time,
      throttle: 0,
      dead: false,
    };
    this.vehicles.push(v);
    this.vehiclesById.set(v.id, v);
    this.events.push({ type: 'vehicleSpawn', id: v.id });
    return true;
  }

  /** The seat a frame would take (0 driver, 1 gunner), or -1: full, or crewed by the other side. */
  freeSeat(v: Vehicle, p: Player): number {
    if (v.dead) return -1;
    const crew = v.driver >= 0 ? v.driver : v.gunner;
    if (crew >= 0 && this.players[crew].team !== p.team) return -1;
    if (v.driver < 0) return 0;
    if (seatsOf(v) > 1 && v.gunner < 0) return 1;
    return -1;
  }

  /** The vehicle with a free seat within reach of a frame (nearest), or null. */
  vehicleInReach(p: Player): Vehicle | null {
    let best: Vehicle | null = null;
    let bestD = Infinity;
    for (const v of this.vehicles) {
      if (Math.abs(v.pos.y - p.pos.y) > 2.5 || this.freeSeat(v, p) < 0) continue;
      const d = hullDistXZ(v, p.pos) - tuningOf(v).width / 2;
      if (d <= tuningOf(v).reach - 0.55 && d < bestD) {
        best = v;
        bestD = d;
      }
    }
    return best;
  }

  private enterVehicle(p: Player): boolean {
    const v = this.vehicleInReach(p);
    if (!v) return false;
    const seat = this.freeSeat(v, p);
    if (seat === 0) v.driver = p.id;
    else v.gunner = p.id;
    v.team = p.team;
    p.vehicle = v.id;
    p.seat = seat;
    // Hands on the controls: whatever was in progress stops (a cooking grenade is kept, not thrown).
    p.cookT = -1;
    p.railCharge = 0;
    p.load = 0;
    p.ads = 0;
    p.lungeT = 0;
    p.fanning = false;
    p.cloakT = 0;
    p.slideT = 0;
    if (seat === 1) {
      v.gunYaw = p.yaw;
      v.gunPitch = 0;
    }
    this.seatRider(p, v);
    this.events.push({ type: 'enter', p: p.id, id: v.id });
    return true;
  }

  /** Leave whichever seat the frame has (the vehicle forgets it). */
  private vacate(p: Player, v: Vehicle | null): void {
    if (v) {
      if (v.driver === p.id) v.driver = -1;
      if (v.gunner === p.id) v.gunner = -1;
      if (v.driver < 0 && v.gunner < 0) v.leftAt = this.time;
    }
    p.vehicle = -1;
    p.seat = 0;
    p.height = HEIGHT;
  }

  /** Get off beside the vehicle: right, left, behind, in front; refused if there's no room. */
  exitVehicle(p: Player, force = false): boolean {
    const v = this.vehicleById(p.vehicle);
    if (!v) {
      this.vacate(p, null);
      return true;
    }
    const spot = this.besideVehicle(v) ?? (force ? { ...p.pos } : null);
    if (!spot) return false;
    this.vacate(p, v);
    p.pos = spot;
    p.prevPos = copy(spot);
    p.vel = { x: v.vel.x * 0.5, y: 0, z: v.vel.z * 0.5 };
    p.onGround = false;
    this.events.push({ type: 'exit', p: p.id, id: v.id });
    return true;
  }

  /** Clear ground for a standing frame beside a vehicle (right, left, behind, in front), or null. `start` rotates the order. */
  private besideVehicle(v: Vehicle, start = 0): V3 | null {
    const T = tuningOf(v);
    const f = forwardOf(v.yaw);
    const r = rightOf(v.yaw);
    const side = T.width / 2 + RADIUS + 0.3;
    const end = T.length / 2 + RADIUS + 0.3;
    const spots = [
      [r.x * side, r.z * side],
      [-r.x * side, -r.z * side],
      [-f.x * end, -f.z * end],
      [f.x * end, f.z * end],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [a, b] = spots[(i + start) % spots.length];
      const at = { x: v.pos.x + a, y: v.pos.y + 1.6, z: v.pos.z + b };
      const g = this.col.groundBelow(at, 4);
      if (g === null) continue;
      const feet = { x: at.x, y: g + 0.02, z: at.z };
      if (this.col.overlaps(bodyBox(feet, HEIGHT))) continue;
      return feet;
    }
    return null;
  }

  private seatRider(p: Player, v: Vehicle): void {
    const T = tuningOf(v);
    if (p.seat === 1 && T.gun) {
      const f = forwardOf(v.yaw);
      p.pos = { x: v.pos.x - f.x * T.gun.seatBack, y: v.pos.y + T.gun.seatUp, z: v.pos.z - f.z * T.gun.seatBack };
    } else p.pos = { x: v.pos.x, y: v.pos.y + T.seat, z: v.pos.z };
    p.vel = copy(v.vel);
    p.height = T.riderHeight;
    p.onGround = true;
  }

  /** A riding frame's tick: the driver drives (and deploys), the gunner works the gun; both ride along. */
  private stepRider(p: Player, inp: Input, dt: number): void {
    const v = this.vehicleById(p.vehicle);
    if (!v) {
      this.vacate(p, null);
      return;
    }
    if (p.shield > 0) p.shield = Math.max(0, p.shield - 2 * dt);
    p.blindT = Math.max(0, p.blindT - dt);
    p.abilityCd = Math.max(0, p.abilityCd - dt);
    if (p.seat === 1) this.stepGun(v, p, inp, dt);
    else {
      // F (pad Y): deploy / pack up, stopped and on the ground.
      if (inp.ability && p.abilityCd <= 0 && tuningOf(v).deploys && v.onGround && Math.hypot(v.vel.x, v.vel.z) < 1.5) {
        p.abilityCd = 0.6; // (one press, one toggle)
        v.deployed = !v.deployed;
        this.events.push({ type: 'deploy', id: v.id, on: v.deployed });
      }
      this.driveVehicle(v, v.deployed ? null : inp, dt);
    }
    if (v.dead) return;
    this.seatRider(p, v);
    if (p.pos.y < this.map.killY) {
      const recent = p.lastAttacker >= 0 && this.time - p.lastAttackT < 4;
      this.kill(p, recent ? this.players[p.lastAttacker] : null, 'fall', false);
    }
    p.prevAlt = inp.alt;
    p.prevFire = inp.fire;
    p.prevJump = inp.jump;
    p.prevCrouch = inp.crouch;
  }

  /** The gunner: the turret turns towards where they look and fires while they hold fire (until it overheats). */
  private stepGun(v: Vehicle, p: Player, inp: Input, dt: number): void {
    const g = tuningOf(v).gun;
    if (!g) return;
    const turn = g.turn * dt;
    v.gunYaw = wrapAngle(v.gunYaw + clamp(wrapAngle(inp.yaw - v.gunYaw), -turn, turn));
    v.gunPitch += clamp(clamp(inp.pitch, -0.45, 0.7) - v.gunPitch, -turn, turn);
    v.gunT -= dt;
    v.heat = Math.max(0, v.heat - g.cool * dt);
    if (v.overheated && v.heat <= g.resume) v.overheated = false;
    if (!inp.fire || v.gunT > 0 || v.overheated) return;
    v.gunT = g.refire;
    v.heat += g.heatPer;
    if (v.heat >= 1) {
      v.heat = 1;
      v.overheated = true;
    }
    const from = muzzleOf(v);
    const dir = this.spreadDir(dirFromAngles(v.gunYaw, v.gunPitch), g.spread);
    this.traceVsVehicle = g.vsVehicle;
    const end = this.trace(p, from, dir, g.range, g.damage, g.headMult, 'apcgun', 2, -1, false, undefined, 0);
    this.traceVsVehicle = 1;
    p.lastFireT = this.time;
    this.events.push({ type: 'vehicleShot', id: v.id, p: p.id, from, to: end.pos });
  }

  /**
   * One tick of vehicle motion. With a driver's input it steers towards where
   * they look and throttles on W / S; without, it coasts to a stop. Moves
   * through the Collider like a (wide) frame: slopes, steps, walls; the nose
   * and tail of a long hull are checked too.
   */
  private driveVehicle(v: Vehicle, inp: Input | null, dt: number): void {
    const T = tuningOf(v);
    v.prevPos.x = v.pos.x;
    v.prevPos.y = v.pos.y;
    v.prevPos.z = v.pos.z;
    v.prevYaw = v.yaw;
    const throttle = inp ? clamp(inp.mz, -1, 1) : 0;
    v.throttle = throttle;
    let f = forwardOf(v.yaw);
    let r = rightOf(v.yaw);
    let fwd = v.vel.x * f.x + v.vel.z * f.z;
    let side = v.vel.x * r.x + v.vel.z * r.z;
    const speed0 = Math.hypot(v.vel.x, v.vel.z);
    if (inp) {
      // Steer towards the look direction; slower turns at speed, a little in the air.
      const k = clamp(Math.abs(fwd) / T.maxSpeed, 0, 1);
      const rate = (T.turn + (T.turnFast - T.turn) * k) * (v.onGround ? 1 : 0.35);
      const diff = wrapAngle(inp.yaw - v.yaw);
      const turn = clamp(diff, -rate * dt, rate * dt);
      v.yaw = wrapAngle(v.yaw + turn);
      v.roll += (clamp((-turn / dt) * (Math.abs(fwd) / T.maxSpeed) * 0.35, -0.45, 0.45) - v.roll) * Math.min(1, dt * 6);
      // The velocity turns with the nose (that's the grip); re-read it in the new frame.
      f = forwardOf(v.yaw);
      r = rightOf(v.yaw);
      if (v.onGround) {
        const vx = v.vel.x;
        const vz = v.vel.z;
        fwd = vx * f.x + vz * f.z;
        side = vx * r.x + vz * r.z;
      }
    } else v.roll *= Math.max(0, 1 - dt * 4);
    if (v.onGround) {
      // Against the motion it brakes first (hard), then drives the other way. (Through
      // zero, never clamped at it: a speck of backwards drift must not pin it there.)
      if (throttle > 0) fwd = fwd < -0.05 ? fwd + T.brake * dt : Math.min(T.maxSpeed, Math.max(0, fwd) + T.accel * throttle * dt);
      else if (throttle < 0) fwd = fwd > 0.05 ? fwd - T.brake * -throttle * dt : Math.max(-T.reverse, Math.min(0, fwd) - T.accel * 0.6 * -throttle * dt);
      else if (v.deployed) fwd = 0;
      else fwd = fwd > 0 ? Math.max(0, fwd - T.coast * dt) : Math.min(0, fwd + T.coast * dt);
      side *= Math.max(0, 1 - T.grip * dt);
      v.vel.x = f.x * fwd + r.x * side;
      v.vel.z = f.z * fwd + r.z * side;
    }
    if (!v.onGround) v.vel.y -= MOVE.gravity * dt;
    const wasGround = v.onGround;
    const vy = v.vel.y;
    this.col.mover = v.team;
    let hitWall = this.col.move(v, dt);
    this.col.mover = -1;
    // A long hull: the nose and tail mustn't end up in a wall either (above step height).
    const ends = T.length / 2 - T.radius;
    if (ends > 0.05) {
      for (const s of [1, -1]) {
        const c = { x: v.pos.x + f.x * ends * s, y: v.pos.y + STEP + 0.05, z: v.pos.z + f.z * ends * s };
        if (this.col.overlaps(bodyBox(c, Math.max(0.2, T.height - STEP - 0.05), T.radius))) {
          v.pos.x = v.prevPos.x;
          v.pos.z = v.prevPos.z;
          v.yaw = v.prevYaw;
          v.vel.x = 0;
          v.vel.z = 0;
          hitWall = true;
          break;
        }
      }
    }
    // A hard landing or a wall at speed hurts the hull.
    const lost = speed0 - Math.hypot(v.vel.x, v.vel.z);
    if (hitWall && lost > T.crashSpeed) this.damageVehicle(v, (lost - T.crashSpeed) * T.crashDamage, null, true);
    if (!wasGround && v.onGround && vy < -14) this.damageVehicle(v, (-vy - 14) * T.crashDamage * 0.5, null, true);
    if (v.dead) return;
    // Nose to the ground under it (visual).
    const ground = (x: number, z: number) => this.col.groundBelow({ x, y: v.pos.y + 1.2, z }, 3) ?? v.pos.y;
    const hl = T.length / 2;
    const want = v.onGround ? Math.atan2(ground(v.pos.x + f.x * hl, v.pos.z + f.z * hl) - ground(v.pos.x - f.x * hl, v.pos.z - f.z * hl), T.length) : clamp(v.vel.y * 0.03, -0.4, 0.4);
    v.pitch += (want - v.pitch) * Math.min(1, dt * 10);
    this.ram(v);
    if (v.pos.y < this.map.killY) this.wreckVehicle(v, null);
  }

  /** Run down enemy frames in the vehicle's path at speed. */
  private ram(v: Vehicle): void {
    const T = tuningOf(v);
    const sp = Math.hypot(v.vel.x, v.vel.z);
    if (sp < T.ramSpeed) return;
    const driver = v.driver >= 0 ? this.players[v.driver] : null;
    for (const q of this.players) {
      if (!q.alive || q.vehicle >= 0 || q.team === v.team) continue;
      if (q.pos.y > v.pos.y + T.hitHeight || q.pos.y + q.height < v.pos.y) continue;
      if (hullDistXZ(v, q.pos) > T.width / 2 + RADIUS) continue;
      // Only what's ahead of its motion (not someone it just passed).
      const ahead = (q.pos.x - v.pos.x) * v.vel.x + (q.pos.z - v.pos.z) * v.vel.z;
      if (ahead < -0.2 * sp) continue;
      const k = 1 / sp;
      q.vel.x = v.vel.x * 0.9 + v.vel.x * k * 4;
      q.vel.z = v.vel.z * 0.9 + v.vel.z * k * 4;
      q.vel.y = 6;
      q.onGround = false;
      this.damage(q, sp * T.ramDamage, driver, 'roadkill', false);
      // It costs the vehicle some speed.
      v.vel.x *= 0.85;
      v.vel.z *= 0.85;
    }
  }

  /** `crash`: the vehicle's own doing (a wall, a drop): never scores anyone, hurts its side too. */
  damageVehicle(v: Vehicle, amount: number, by: Player | null, crash = false): void {
    if (v.dead || amount <= 0) return;
    if (!crash && by && by.team === v.team && v.driver !== by.id) return;
    const dmg = amount * (crash ? 1 : RULES.damageScale * (v.deployed ? (tuningOf(v).deployedMult ?? 1) : 1));
    v.health -= dmg;
    this.events.push({ type: 'vehicleHit', id: v.id, attacker: by ? by.id : -1, damage: dmg });
    const crew = [v.driver, v.gunner].filter((i) => i >= 0).map((i) => this.players[i]);
    if (by) {
      for (const c of crew) {
        if (c === by) continue;
        c.lastAttacker = by.id;
        c.lastAttackT = this.time;
      }
    }
    if (v.health <= 0) {
      // A crash wreck still credits whoever hurt the crew last.
      const d = crew[0];
      const credit = by ?? (d && d.lastAttacker >= 0 && this.time - d.lastAttackT < 4 ? this.players[d.lastAttacker] : null);
      this.wreckVehicle(v, credit);
    }
  }

  /** It blows up: the crew is thrown out, everything close takes the blast. */
  private wreckVehicle(v: Vehicle, by: Player | null): void {
    if (v.dead) return;
    const T = tuningOf(v);
    v.dead = true;
    v.health = 0;
    const crew = [v.driver, v.gunner].filter((i) => i >= 0).map((i) => this.players[i]);
    v.driver = -1;
    v.gunner = -1;
    this.padReadyAt[v.pad] = this.time + T.respawn;
    this.events.push({ type: 'vehicleDown', id: v.id, pos: copy(v.pos), by: by ? by.id : -1 });
    for (const c of crew) {
      c.vehicle = -1;
      c.seat = 0;
      c.height = HEIGHT;
      c.vel = { x: v.vel.x * 0.4, y: 7, z: v.vel.z * 0.4 };
      c.onGround = false;
      // The crew always gets the full force of it (they're in it).
      if (by && c.team !== by.team) this.damage(c, T.wreckDamage, by, 'wreck', false);
    }
    this.blast({ x: v.pos.x, y: v.pos.y + 0.6, z: v.pos.z }, v.kind === 'apc' ? 'bigwreck' : 'wreck', by);
  }

  /** Deployed vehicles of a side that can take a spawn right now (no enemy frame close by). */
  spawnVehicles(team: number): Vehicle[] {
    return this.vehicles.filter((v) => !v.dead && v.deployed && v.team === team && !this.players.some((q) => q.alive && q.team !== team && distXZ(q.pos, v.pos) < 14));
  }

  /** Driverless vehicles coast and settle; wrecks are cleared; pads build replacements; abandoned ones are recalled. */
  private stepVehicles(dt: number): void {
    let anyDead = false;
    for (const v of this.vehicles) {
      if (v.dead) {
        anyDead = true;
        continue;
      }
      if (v.driver >= 0) continue;
      // Fast path for motionless parked/deployed vehicles after they have settled.
      const settled =
        v.onGround &&
        v.vel.x === 0 &&
        v.vel.y === 0 &&
        v.vel.z === 0 &&
        Math.abs(v.roll) < 1e-5 &&
        this.time - v.leftAt > 0.6;
      if (settled) {
        v.prevPos.x = v.pos.x;
        v.prevPos.y = v.pos.y;
        v.prevPos.z = v.pos.z;
        v.prevYaw = v.yaw;
        v.throttle = 0;
      } else {
        this.driveVehicle(v, null, dt);
      }
      if (v.dead) {
        anyDead = true;
        continue;
      }
      const pad = this.map.vehicles![v.pad];
      if (v.gunner < 0 && !v.deployed && this.time - v.leftAt > tuningOf(v).abandon && distXZ(v.pos, pad.pos) > 6) {
        v.dead = true;
        anyDead = true;
        this.padReadyAt[v.pad] = this.time + 3;
        this.events.push({ type: 'vehicleGone', id: v.id });
      }
    }
    if (anyDead) {
      for (const v of this.vehicles) if (v.dead) this.vehiclesById.delete(v.id);
      this.vehicles = this.vehicles.filter((v) => !v.dead);
    }
    const pads = this.map.vehicles ?? [];
    for (let i = 0; i < pads.length; i++) {
      if (this.time < this.padReadyAt[i] || this.vehicles.some((v) => v.pad === i)) continue;
      if (!this.buildVehicle(i)) this.padReadyAt[i] = this.time + 1;
    }
  }

  // ------------------------------------------------------------ projectiles

  private launch(p: Player, kind: ProjectileKind, vel: V3, fuse = 0, alt = false): void {
    const eye = this.eye(p);
    const d = norm(vel);
    // Muzzle a little ahead; if a wall is closer than that it goes off right there
    // (thrown and sticky things drop there instead).
    const wall = this.col.ray(eye, d, 0.6);
    let pos = add(eye, scale(d, 0.6));
    if (wall) {
      const at = add(eye, scale(d, Math.max(0, wall.t - 0.05)));
      if (kind === 'rocket' || kind === 'emp' || kind === 'mortar') {
        this.blast(at, kind, p);
        return;
      }
      pos = at;
      vel = v3();
    }
    this.projectiles.push({ id: this.nextProj++, kind, owner: p.id, team: p.team, pos, prev: copy(pos), vel, age: 0, dead: false, fuse, alt });
  }

  private stepProjectiles(dt: number): void {
    if (this.projectiles.length === 0) return;
    let anyDead = false;
    for (const pr of this.projectiles) {
      if (pr.dead) {
        anyDead = true;
        continue;
      }
      pr.prev.x = pr.pos.x;
      pr.prev.y = pr.pos.y;
      pr.prev.z = pr.pos.z;
      pr.age += dt;
      const owner = this.players[pr.owner] ?? null;
      if (pr.stuckTo !== undefined) {
        // A sticky on a frame rides along; if the frame goes down it drops off.
        if (pr.stuckTo >= 0) {
          const q = this.players[pr.stuckTo];
          if (q?.alive) pr.pos = add(q.pos, pr.stuckOff!);
          else {
            pr.stuckTo = undefined;
            pr.vel = v3();
          }
        }
      }
      if (pr.stuckTo === undefined) this.moveProjectile(pr, owner, dt);
      if (!pr.dead && pr.fuse > 0 && pr.age >= pr.fuse) this.burst(pr);
      if (!pr.dead && ((pr.fuse <= 0 && pr.age > 8) || pr.pos.y < this.map.killY)) pr.dead = true;
      if (pr.dead) anyDead = true;
    }
    if (anyDead) this.projectiles = this.projectiles.filter((pr) => !pr.dead);
  }

  private moveProjectile(pr: Projectile, owner: Player | null, dt: number): void {
    if (pr.kind !== 'rocket') pr.vel.y -= MOVE.gravity * dt;
    const stepLen = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z) * dt;
    if (stepLen < 1e-6) return;
    const d = norm(pr.vel);
    const wall = this.col.ray(pr.pos, d, stepLen);
    let tHit = wall ? wall.t : stepLen;
    const px = pr.pos.x;
    const py = pr.pos.y;
    const pz = pr.pos.z;
    const invX = Math.abs(d.x) < 1e-12 ? 0 : 1 / d.x;
    const invY = Math.abs(d.y) < 1e-12 ? 0 : 1 / d.y;
    const invZ = Math.abs(d.z) < 1e-12 ? 0 : 1 / d.z;
    const padR = RADIUS + PROJECTILE_PAD;
    const reach = tHit + padR;
    let hitPlayer: Player | null = null;
    for (const q of this.players) {
      if (!q.alive || q.id === pr.owner || !this.hittable(q)) continue;
      if (pr.kind !== 'rocket' && q.team === pr.team) continue;
      const qx = q.pos.x;
      const qz = q.pos.z;
      if (Math.abs(qx - px) > reach || Math.abs(qz - pz) > reach) continue;
      const t = rayBoxT(px, py, pz, invX, invY, invZ, qx - padR, q.pos.y, qz - padR, qx + padR, q.pos.y + q.height, qz + padR, tHit);
      if (t >= 0) {
        tHit = t;
        hitPlayer = q;
      }
    }
    let hitVehicle: Vehicle | null = null;
    for (const v of this.vehicles) {
      if (v.dead || (pr.owner >= 0 && (v.driver === pr.owner || v.gunner === pr.owner))) continue;
      const h = rayVehicle(pr.pos, d, v, tHit, PROJECTILE_PAD);
      if (h) {
        tHit = h.t;
        hitVehicle = v;
        hitPlayer = null;
      }
    }
    const at = add(pr.pos, scale(d, Math.max(0, tHit - 0.05)));
    const k = pr.kind;
    if (hitVehicle) {
      // Rockets, mortar and EMP charges and stickies go off on the hull; grenades glance off.
      if (k === 'rocket' || k === 'emp' || k === 'mortar' || k === 'sticky') {
        this.blast(add(pr.pos, scale(d, tHit)), k, owner);
        pr.dead = true;
      } else {
        pr.pos = at;
        pr.vel = { x: -pr.vel.x * 0.25 + hitVehicle.vel.x * 0.5, y: Math.abs(pr.vel.y) * 0.4, z: -pr.vel.z * 0.25 + hitVehicle.vel.z * 0.5 };
      }
      return;
    }
    if (hitPlayer) {
      if (k === 'rocket' || k === 'emp' || k === 'mortar') {
        this.blast(add(pr.pos, scale(d, tHit)), k, owner);
        pr.dead = true;
      } else if (k === 'sticky') {
        pr.pos = at;
        pr.stuckTo = hitPlayer.id;
        pr.stuckOff = sub(at, hitPlayer.pos);
        pr.vel = v3();
        this.events.push({ type: 'stick', pos: copy(at), frame: hitPlayer.id });
      } else {
        // Grenades glance off frames.
        pr.pos = at;
        pr.vel = { x: -pr.vel.x * 0.25, y: pr.vel.y * 0.5, z: -pr.vel.z * 0.25 };
      }
      return;
    }
    if (!wall) {
      pr.pos = add(pr.pos, scale(pr.vel, dt));
      return;
    }
    if (k === 'rocket') {
      this.blast(at, 'rocket', owner);
      pr.dead = true;
      return;
    }
    if (k === 'sticky') {
      pr.pos = at;
      pr.stuckTo = -1;
      pr.vel = v3();
      this.events.push({ type: 'stick', pos: copy(at), frame: -1 });
      return;
    }
    // Bounce: the EMP charge keeps half of everything; mortar charges and grenades
    // lose more against the surface than along it, so they roll to a stop.
    const n = wall.normal;
    const vn = dot(pr.vel, n);
    const normal = scale(n, vn);
    const along = sub(pr.vel, normal);
    if (k === 'emp') pr.vel = scale(sub(pr.vel, scale(n, 2 * vn)), 0.5);
    else {
      const rest = k === 'mortar' ? MORTAR.restitution : THROW.restitution;
      pr.vel = sub(scale(along, 0.8), scale(normal, rest));
      if (n.y > 0.7 && Math.abs(vn) < 1.5) pr.vel.y = 0;
    }
    pr.pos = add(at, scale(n, 0.05));
    if (Math.abs(vn) > 3) this.events.push({ type: 'bounce', pos: copy(pr.pos) });
  }

  /** A projectile goes off where it is. */
  private burst(pr: Projectile): void {
    if (pr.dead) return;
    pr.dead = true;
    this.blast(pr.pos, pr.kind, this.players[pr.owner] ?? null, pr.alt);
  }

  /** Kept for callers outside the sim's own code. */
  explode(pos: V3, kind: 'rocket' | 'emp', owner: Player | null): void {
    this.blast(pos, kind, owner);
  }

  blast(pos: V3, kind: BlastKind, owner: Player | null, alt = false): void {
    const b = blastOf(kind);
    this.events.push({ type: 'explode', pos: copy(pos), radius: b.radius, kind, owner: owner ? owner.id : -1 });
    if (kind === 'haze') {
      const team = owner ? owner.team : -1;
      this.clouds.push({ id: this.nextProj++, pos: copy(pos), radius: b.radius, born: this.time, until: this.time + THROW.haze.life, chaff: alt, team, owner: owner ? owner.id : -1 });
      return;
    }
    if (kind === 'overload') {
      this.overload(pos, owner);
      return;
    }
    for (const q of this.players) {
      if (!q.alive || !this.hittable(q)) continue;
      const self = owner !== null && q.id === owner.id;
      if (!self && owner && q.team === owner.team) continue;
      // Distance to the nearest point of the frame's box.
      const cx = clamp(pos.x, q.pos.x - RADIUS, q.pos.x + RADIUS);
      const cy = clamp(pos.y, q.pos.y, q.pos.y + q.height);
      const cz = clamp(pos.z, q.pos.z - RADIUS, q.pos.z + RADIUS);
      const dd = Math.hypot(pos.x - cx, pos.y - cy, pos.z - cz);
      if (dd > b.radius) continue;
      if (!this.col.clear(pos, this.center(q)) && !this.col.clear(pos, this.eye(q))) continue;
      const f = 1 - (1 - b.edge) * (dd / b.radius);
      if (kind === 'emp') {
        const e = CARBINE.emp;
        q.shield = 0;
        q.armour = Math.max(0, q.armour - e.armourStrip);
        q.scrambleT = Math.max(q.scrambleT, e.scramble * (self ? 0.5 : 1));
      } else if (!self && b.knockback > 0) {
        const away = norm(sub(this.center(q), pos));
        const k = b.knockback * f;
        q.vel.x += away.x * k;
        q.vel.z += away.z * k;
        q.vel.y += Math.max(0, away.y) * k + k * 0.35;
        q.onGround = false;
      }
      this.damage(q, b.damage * f * (self ? RULES.selfDamage : 1), owner, b.kill, false);
    }
    // Enemy Sentries in the blast.
    for (const s of this.sentries) {
      if (s.dead || (owner && s.team === owner.team)) continue;
      const dd = boxDist(pos, sentryBox(s));
      if (dd > b.radius) continue;
      const f = 1 - (1 - b.edge) * (dd / b.radius);
      this.damageSentry(s, b.damage * f * (kind === 'emp' ? 3 : 1), owner);
    }
    // Vehicles in the blast (anyone's but the thrower's side; their own wreck hurts everyone).
    for (const v of this.vehicles) {
      if (v.dead || (owner && v.team === owner.team && v.driver !== owner.id && v.gunner !== owner.id)) continue;
      const dd = boxDist(pos, vehicleBox(v));
      if (dd > b.radius) continue;
      const f = 1 - (1 - b.edge) * (dd / b.radius);
      const T = tuningOf(v);
      const own = owner !== null && (v.driver === owner.id || v.gunner === owner.id);
      this.damageVehicle(v, b.damage * f * (kind === 'mine' ? T.mineMult : T.blastMult) * (own ? RULES.selfDamage : 1), owner);
    }
    // Blasts set off Tripmines nearby.
    for (const m of this.mines) if (!m.dead && dist(m.pos, pos) < b.radius * 0.8 && this.col.clear(pos, add(m.pos, scale(m.normal, 0.1)))) this.detonateMine(m);
    // Attack / defend: splash on the shield generator (EMP charges overload it).
    const gen = owner ? this.assault?.shootable(owner.team) : null;
    if (gen && owner) {
      const dd = boxDist(pos, gen);
      if (dd <= b.radius) {
        const f = 1 - (1 - b.edge) * (dd / b.radius);
        this.assault!.damageGen(this, owner, b.damage * f, kind === 'emp' ? 'emp' : 'blast', pos);
      }
    }
    // ...and on base systems.
    const a = this.assault;
    if (a && owner) {
      for (const s of a.systems) {
        if (!a.targetable(s, owner.team)) continue;
        const dd = boxDist(pos, s.box);
        if (dd > b.radius) continue;
        const f = 1 - (1 - b.edge) * (dd / b.radius);
        a.damageSystem(this, s, owner, b.damage * f, kind === 'emp' ? 'emp' : 'blast', pos);
      }
    }
  }

  /** Overload grenade: whites out the optics of enemies (and the thrower) who can see it, worst when looking at it. */
  private overload(pos: V3, owner: Player | null): void {
    const o = THROW.overload;
    for (const q of this.players) {
      if (!q.alive || !this.hittable(q)) continue;
      const self = owner !== null && q.id === owner.id;
      if (!self && owner && q.team === owner.team) continue;
      const eye = this.eye(q);
      const d = dist(eye, pos);
      if (d > o.radius || !this.col.clear(pos, eye)) continue;
      const facing = d < 0.5 ? 1 : dot(dirFromAngles(q.yaw, q.pitch), scale(sub(pos, eye), 1 / d));
      const look = clamp((facing + 0.2) / 1.2, 0, 1);
      const amount = (o.minBlind + (o.blind - o.minBlind) * look) * (1 - 0.5 * (d / o.radius));
      if (amount <= q.blindT) continue;
      q.blindT = amount;
      if (owner && !self) {
        q.lastAttacker = owner.id;
        q.lastAttackT = this.time;
      }
      this.events.push({ type: 'blind', p: q.id, amount });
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
      const px = pk.def.pos.x;
      const py = pk.def.pos.y;
      const pz = pk.def.pos.z;
      for (const p of this.players) {
        if (!p.alive) continue;
        const dx = p.pos.x - px;
        if (dx > 1.1 || dx < -1.1) continue;
        const dz = p.pos.z - pz;
        if (dz > 1.1 || dz < -1.1) continue;
        const dy = p.pos.y - py;
        if (dy < -0.6 || dy > 1.6 || dx * dx + dz * dz > 1.21) continue;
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
      case 'rail':
      case 'mortar': {
        const w = PICKUP_WEAPON[kind]!;
        return !p.has[w] || p.ammo[w] < WEAPONS[w].maxAmmo;
      }
      case 'ammo':
        return WEAPONS.some((w, i) => w.pickupAmmo > 0 && p.has[i] && p.ammo[i] < w.maxAmmo);
      case 'shard':
      case 'overload':
      case 'haze':
      case 'mine': {
        // A different kind replaces what you carry; the same kind tops it up.
        const t = PICKUP_THROWABLE[kind]!;
        return p.nade !== t || p.nades < THROWABLES[t].max;
      }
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
      case 'rail':
      case 'mortar': {
        const w = PICKUP_WEAPON[kind]!;
        p.has[w] = true;
        give(w, WEAPONS[w].pickupAmmo);
        break;
      }
      case 'ammo':
        if (p.has[W.Carbine]) give(W.Carbine, WEAPONS[W.Carbine].pickupAmmo);
        if (p.has[W.Scatter]) give(W.Scatter, WEAPONS[W.Scatter].pickupAmmo);
        if (p.has[W.Smg]) give(W.Smg, WEAPONS[W.Smg].pickupAmmo);
        if (p.has[W.Hydra]) give(W.Hydra, 6);
        if (p.has[W.Rail]) give(W.Rail, 3);
        if (p.has[W.Mortar]) give(W.Mortar, 5);
        break;
      case 'shard':
      case 'overload':
      case 'haze':
      case 'mine': {
        const t = PICKUP_THROWABLE[kind]!;
        if (p.nade !== t) {
          p.nade = t;
          p.nades = 0;
          p.cookT = -1;
        }
        p.nades = Math.min(THROWABLES[t].max, p.nades + THROWABLES[t].pickup);
        break;
      }
    }
    return true;
  }
}
