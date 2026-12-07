// The prototype arsenal. Numbers are first guesses (docs/DESIGN.md) to tune in play.

// Weapon slots (plain constants: Node's type stripping has no enums).
export const W = { Carbine: 0, Scatter: 1, Hydra: 2 } as const;

export interface WeaponDef {
  id: string;
  name: string;
  /** Short label for the HUD slot. */
  short: string;
  maxAmmo: number;
  spawnAmmo: number;
  /** Ammo given by a pickup of this weapon or an ammo crate. */
  pickupAmmo: number;
}

export const WEAPONS: WeaponDef[] = [
  { id: 'carbine', name: 'Pulse Carbine', short: 'CARBINE', maxAmmo: 200, spawnAmmo: 120, pickupAmmo: 60 },
  { id: 'scatter', name: 'Scatter Cannon', short: 'SCATTER', maxAmmo: 40, spawnAmmo: 20, pickupAmmo: 12 },
  { id: 'hydra', name: 'Hydra Launcher', short: 'HYDRA', maxAmmo: 30, spawnAmmo: 0, pickupAmmo: 12 },
];

export const SWITCH_TIME = 0.22;

/** Pulse Carbine: full-auto hitscan. Alt: EMP charge (bouncing grenade). */
export const CARBINE = {
  refire: 0.1,
  damage: 10,
  spread: 0.015,
  headMult: 2,
  range: 200,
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
  slug: { refire: 1.2, cost: 2, damage: 70, spread: 0.003, headMult: 2, knockback: 11, range: 120 },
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

/** Your own explosives hurt you this much (no self-knockback: no rocket jumping). */
export const SELF_DAMAGE = 0.5;
