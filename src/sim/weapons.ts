// The prototype arsenal. Numbers are first guesses (docs/DESIGN.md) to tune in play.

// Weapon slots (plain constants: Node's type stripping has no enums). The slot
// index is also the number key (minus one): 1 Carbine, 2 Scatter, 3 Hydra,
// 4 Coil Pistol, 5 Arc Blade. Pistol and blade are always carried.
export const W = { Carbine: 0, Scatter: 1, Hydra: 2, Pistol: 3, Blade: 4 } as const;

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
];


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
};

export const RULES = {
  /** Seconds from LINK SEVERED to re-tethering. */
  respawnTime: 2.5,
  /** Fresh frames come out of the bay with some plating on. */
  spawnArmour: 50,
  /** Weapon switch time (weapons with their own `draw` are faster). */
  switchTime: 0.22,
  /** Your own explosives hurt you this much (no self-knockback: no rocket jumping). */
  selfDamage: 0.5,
};
