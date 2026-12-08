// The prototype arsenal. Numbers are first guesses (docs/DESIGN.md) to tune in play.

// Weapon slots (plain constants: Node's type stripping has no enums). The slot
// index is also the number key (minus one): 1 Carbine, 2 Scatter, 3 Hydra,
// 4 Coil Pistol, 5 Arc Blade, 6 Flechette SMG, 7 Rail Rifle, 8 Arc Mortar.
// Pistol and blade are always carried; the three role primaries (carbine,
// scatter, SMG) are all carried until roles exist; Hydra, Rail and Mortar are
// map pickups.
export const W = { Carbine: 0, Scatter: 1, Hydra: 2, Pistol: 3, Blade: 4, Smg: 5, Rail: 6, Mortar: 7 } as const;

/** What a fresh frame carries (index = W slot). */
export const SPAWN_HAS: readonly boolean[] = [true, true, false, true, true, true, false, false];

/** Auto-switch order when the held weapon runs dry. */
export const FALLBACK_ORDER: readonly number[] = [W.Carbine, W.Smg, W.Scatter, W.Hydra, W.Mortar, W.Rail, W.Pistol];

export interface WeaponDef {
  id: string;
  name: string;
  /** Short label for the HUD slot. */
  short: string;
  maxAmmo: number;
  spawnAmmo: number;
  /** Ammo given by a pickup of this weapon or an ammo crate (0: never needs ammo pickups). */
  pickupAmmo: number;
  /** Time to bring it up, if not RULES.switchTime. */
  draw?: number;
}

export const WEAPONS: WeaponDef[] = [
  { id: 'carbine', name: 'Pulse Carbine', short: 'CARBINE', maxAmmo: 200, spawnAmmo: 120, pickupAmmo: 60 },
  { id: 'scatter', name: 'Scatter Cannon', short: 'SCATTER', maxAmmo: 40, spawnAmmo: 20, pickupAmmo: 12 },
  { id: 'hydra', name: 'Hydra Launcher', short: 'HYDRA', maxAmmo: 30, spawnAmmo: 0, pickupAmmo: 12 },
  // Pistol "ammo" is the magazine: it reloads itself forever, so it's the fallback when everything else is dry.
  { id: 'pistol', name: 'Coil Pistol', short: 'PISTOL', maxAmmo: 8, spawnAmmo: 8, pickupAmmo: 0, draw: 0.16 },
  // The blade never runs out (its ammo is a constant 1).
  { id: 'blade', name: 'Arc Blade', short: 'BLADE', maxAmmo: 1, spawnAmmo: 1, pickupAmmo: 0, draw: 0.12 },
  { id: 'smg', name: 'Flechette SMG', short: 'SMG', maxAmmo: 240, spawnAmmo: 150, pickupAmmo: 80, draw: 0.18 },
  { id: 'rail', name: 'Rail Rifle', short: 'RAIL', maxAmmo: 15, spawnAmmo: 0, pickupAmmo: 6, draw: 0.3 },
  { id: 'mortar', name: 'Arc Mortar', short: 'MORTAR', maxAmmo: 24, spawnAmmo: 0, pickupAmmo: 10, draw: 0.28 },
];

/**
 * Flechette SMG: high rate of fire darts, strong close to mid range (falls off
 * fast past that). Alt: ricochet darts, a few seconds of darts that bounce
 * once off surfaces (the bounced leg does `bounceMult` damage).
 */
export const SMG = {
  refire: 0.065,
  damage: 8,
  spread: 0.032,
  headMult: 1.5,
  range: 120,
  falloff: { start: 14, end: 40, min: 0.45 },
  ricochet: { cost: 20, cooldown: 9, time: 3, bounceMult: 0.8, bounceRange: 30 },
};

/**
 * Rail Rifle: hold fire to charge, release to shoot (`minDamage` on a tap,
 * `maxDamage` at full charge; a full-charge headshot kills from full health
 * without overshield). Inaccurate from the hip, dead on when zoomed (right
 * mouse or alt: optics, thermal through haze). Every shot leaves a rail trail
 * that gives away the shooter (bots hear it from `revealRange`).
 */
export const RAIL = {
  chargeTime: 0.9,
  minDamage: 60,
  maxDamage: 110,
  headMult: 2.5,
  range: 300,
  hipSpread: 0.03,
  refire: 0.55,
  revealRange: 90,
};

/**
 * Arc Mortar: bouncing charges that burst on a timer (or on touching a frame).
 * Alt: a sticky charge that clings to walls and frames; alt again detonates it
 * by hand (one sticky out at a time; it fizzles when its owner dies).
 */
export const MORTAR = {
  refire: 0.75,
  speed: 20,
  up: 3.5,
  fuse: 1.4,
  /** Bounce: velocity kept along / against the surface. */
  restitution: 0.5,
  radius: 4.2,
  damage: 85,
  edge: 0.3,
  knockback: 9,
  sticky: { refire: 0.6, cost: 2, speed: 22, up: 2, damage: 110, radius: 4.5, arm: 0.3, life: 20 },
};

/** Throwable kinds (G throws the one you carry). */
export const T = { Shard: 0, Overload: 1, Haze: 2, Mine: 3 } as const;
export const THROWABLES = [
  { id: 'shard', name: 'Shard Grenade', short: 'SHARD', max: 3, pickup: 2 },
  { id: 'overload', name: 'Overload Grenade', short: 'OVERLOAD', max: 2, pickup: 2 },
  { id: 'haze', name: 'Haze Canister', short: 'HAZE', max: 2, pickup: 2 },
  { id: 'mine', name: 'Tripmine', short: 'MINE', max: 2, pickup: 2 },
] as const;

/**
 * Throwables. Hold G (or B for the alt throw) to cook, release to throw. Alt
 * throws: Shard and Overload roll underhand, Haze becomes chaff haze, the
 * Tripmine plants in wire mode. You spawn with `spawnShards` Shards; other
 * kinds come from map pickups and replace what you carry.
 */
export const THROW = {
  spawnShards: 2,
  cooldown: 0.7,
  speed: 17,
  up: 4,
  roll: { speed: 9, up: 1.5 },
  restitution: 0.45,
  /** Fuse from the moment you start cooking; cook too long and it goes off in your hand. */
  shard: { fuse: 2.2, radius: 5, damage: 100, edge: 0.25, knockback: 10 },
  /** Sensor overload: optics white out for up to `blind` s (looking at it, close); `minBlind` looking away. */
  overload: { fuse: 1.5, radius: 16, blind: 2.6, minBlind: 0.5, damage: 0 },
  /** Smoke cloud that blocks bot sight (thermal optics see through it). Chaff also scrambles frames inside. */
  haze: { fuse: 1.0, radius: 5.5, life: 9, scramble: 0.6 },
  /** Plant reach, arming delay, proximity trigger radius, wire length, blast. Two mines each at most. */
  mine: { reach: 2.6, arm: 1.0, prox: 2.4, wire: 15, radius: 4, damage: 110, edge: 0.3, knockback: 10, max: 2 },
};


/** Pulse Carbine: full-auto hitscan. Alt: EMP charge (bouncing grenade). */
export const CARBINE = {
  refire: 0.1,
  damage: 10,
  spread: 0.015,
  headMult: 2,
  range: 200,
  /** Pulse rounds lose punch with range: full damage to `start` m, easing to `min` × at `end` m and beyond. */
  falloff: { start: 22, end: 55, min: 0.55 },
  /**
   * Sustained fire blooms: each round adds `add` to a 0..1 bloom that decays at
   * `decay`/s; spread = base + bloom × `spread`. Bursts stay accurate, hosing doesn't.
   */
  bloom: { add: 0.3, decay: 1.5, spread: 0.04 },
  emp: {
    cost: 10,
    cooldown: 3,
    speed: 22,
    up: 3,
    fuse: 1.6,
    radius: 4.5,
    damage: 15,
    /** Armour stripped (overshield always goes entirely). */
    armourStrip: 50,
    scramble: 1.6,
  },
};

/** Scatter Cannon: pellet burst. Alt: breach slug (tight, heavy, knockback). */
export const SCATTER = {
  refire: 0.95,
  pellets: 10,
  damage: 10,
  spread: 0.085,
  headMult: 1.25,
  range: 60,
  slug: { refire: 1.2, cost: 2, damage: 70, spread: 0.003, headMult: 1.5, knockback: 11, range: 120 },
};

/** Hydra Launcher: micro-missiles with splash. Alt: hold to load up to 3. */
export const HYDRA = {
  refire: 0.9,
  speed: 30,
  damage: 100,
  radius: 4.5,
  /** Splash damage at the edge of the radius, as a fraction of full. */
  edge: 0.25,
  knockback: 11,
  loadTime: 0.45,
  maxLoad: 3,
  spreadWide: 0.09,
  spreadTight: 0.025,
};

/**
 * Coil Pistol: accurate semi-auto slug, 8-round magazine that reloads itself
 * (also in the holster). Alt: fan fire dumps what's left of the magazine fast
 * with a wide spread.
 */
export const PISTOL = {
  mag: 8,
  reload: 1.1,
  refire: 0.28,
  damage: 22,
  spread: 0.004,
  headMult: 2,
  range: 200,
  fan: { refire: 0.065, damage: 16, spread: 0.08, headMult: 1.5 },
};

/**
 * Arc Blade: fast slash in front of you. Alt: lunge, a short dash-stab; from
 * behind it cuts the uplink spine (instant kill).
 */
export const BLADE = {
  refire: 0.42,
  damage: 40,
  /** Reach from the eye, and how much the target's box is fattened (aim forgiveness). */
  range: 2.4,
  fat: 0.35,
  lunge: {
    cooldown: 1.4,
    speed: 16,
    time: 0.24,
    damage: 65,
    range: 1.9,
    /** Behind = the attacker is in the victim's rear arc: dot(victim facing, to attacker) below -this. */
    backDot: 0.4,
  },
};

/** Match rules (mutable, tunable live; see src/sim/tuning.ts). */
/**
 * Aim down sights (hold right mouse). `Player.ads` eases 0..1 over `inTime` /
 * `outTime`; at full ADS the view zooms by `zoom` (client), primary-fire spread
 * is × `spread`, carbine bloom builds × `bloom`, and movement is × `moveMult`.
 * The blade can't aim; alt-fires (middle mouse) ignore it.
 */
export const ADS = {
  inTime: 0.14,
  outTime: 0.1,
  moveMult: 0.6,
  carbine: { zoom: 1.4, spread: 0.4, bloom: 0.6 },
  scatter: { zoom: 1.15, spread: 0.7 },
  hydra: { zoom: 1.25 },
  pistol: { zoom: 1.5, spread: 0.35 },
  smg: { zoom: 1.3, spread: 0.55 },
  rail: { zoom: 3.5, spread: 0 },
  mortar: { zoom: 1.15 },
};

export const RULES = {
  /** Seconds from LINK SEVERED to re-tethering. */
  respawnTime: 3,
  /** Fresh frames come out of the bay with some plating on. */
  spawnArmour: 50,
  /** Weapon switch time (weapons with their own `draw` are faster). */
  switchTime: 0.22,
  /**
   * Every hit's damage is multiplied by this (after headshot and falloff), so
   * fights last a little longer without retuning each weapon. The spine cut
   * still kills outright. 1 = the per-weapon numbers as written.
   */
  damageScale: 0.85,
  /** Your own explosives hurt you this much (no self-knockback: no rocket jumping). */
  selfDamage: 0.5,
};
