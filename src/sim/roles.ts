// Roles (Planetside-style classes). A frame's role sets its spawn primary and
// throwable, its spawn plating and one ability on F. Everyone also carries the
// Arc Blade and Coil Pistol; the Hydra, Rail Rifle and Arc Mortar stay map
// pickups. A new role choice applies at the next re-tether.
//
// - Assault: Scatter Cannon + Pulse Carbine, Shards. **Bulwark**: an instant overshield burst.
// - Engineer: Pulse Carbine, Tripmines. **Sentry**: deploys an auto-turret
//   (one each, World.sentries); repairs the shield generator faster.
// - Infiltrator: Flechette SMG, Overloads. **Cloak**: near-invisible for a few
//   seconds, silent footsteps; firing or throwing breaks it. Hacks faster.
//   Marksman loadout (`alt`): a Rail Rifle with a few rounds instead of the SMG.
// - Support: Pulse Carbine, Haze. **Nanite pulse**: heals, re-plates and
//   resupplies every teammate close by (and itself, less).
//
// Numbers live in ROLE_TUNING (dev panel group "roles"). Matches have roles on
// (MatchSettings.roles); the Firing Range and old tests run without them.

import { T, W } from './weapons.ts';

export const Role = { Assault: 0, Engineer: 1, Infiltrator: 2, Support: 3 } as const;
export type RoleId = (typeof Role)[keyof typeof Role];
export const ROLE_COUNT = 4;

export type AbilityKind = 'bulwark' | 'sentry' | 'cloak' | 'pulse';

/** A role's second loadout (Player.loadout 1): swaps the primary, keeps the throwable and ability. */
export interface AltLoadout {
  key: 'marksman';
  name: string;
  blurb: string;
  primary: number;
  /** Rounds it spawns with (the primary's spawnAmmo may be 0: a pickup weapon). */
  ammo: number;
}

export interface RoleDef {
  id: RoleId;
  /** Short id (settings, URLs, tests). */
  key: 'assault' | 'engineer' | 'infiltrator' | 'support';
  name: string;
  /** One line for the role picker. */
  blurb: string;
  primary: number;
  /** More weapons it spawns with (Assault carries two primaries). */
  also: number[];
  throwable: number;
  ability: AbilityKind;
  abilityName: string;
  /** Name of the standard loadout, when the role also has an alternative. */
  stdName?: string;
  alt?: AltLoadout;
}

export const ROLES: readonly RoleDef[] = [
  {
    id: Role.Assault,
    key: 'assault',
    name: 'Assault',
    blurb: 'Front line. Scatter Cannon and Pulse Carbine, Shard grenades, extra plating. F: Bulwark, an instant overshield.',
    primary: W.Scatter,
    also: [W.Carbine],
    throwable: T.Shard,
    ability: 'bulwark',
    abilityName: 'Bulwark',
  },
  {
    id: Role.Engineer,
    key: 'engineer',
    name: 'Engineer',
    blurb: 'Holds ground. Pulse Carbine, Tripmines. F: deploy a Sentry turret. Repairs generators fast.',
    primary: W.Carbine,
    also: [],
    throwable: T.Mine,
    ability: 'sentry',
    abilityName: 'Sentry',
  },
  {
    id: Role.Infiltrator,
    key: 'infiltrator',
    name: 'Infiltrator',
    blurb: 'Flanker. Flechette SMG, Overload grenades. F: Cloak (firing breaks it). Hacks consoles fast.',
    primary: W.Smg,
    also: [],
    throwable: T.Overload,
    ability: 'cloak',
    abilityName: 'Cloak',
    stdName: 'Close (Flechette SMG)',
    alt: {
      key: 'marksman',
      name: 'Marksman (Rail Rifle)',
      blurb: 'Marksman: a Rail Rifle (10 rounds) instead of the SMG. Pick fights from far out, then cloak away.',
      primary: W.Rail,
      ammo: 10,
    },
  },
  {
    id: Role.Support,
    key: 'support',
    name: 'Support',
    blurb: 'Keeps the squad going. Pulse Carbine, Haze. F: Nanite pulse heals, re-plates and resupplies teammates nearby.',
    primary: W.Carbine,
    also: [],
    throwable: T.Haze,
    ability: 'pulse',
    abilityName: 'Nanite pulse',
  },
];

/** Every role number (read at use: tunable). */
export const ROLE_TUNING = {
  /** Throwables each role spawns with. */
  nades: { assault: 2, engineer: 2, infiltrator: 2, support: 2 },
  /** Extra spawn plating on top of RULES.spawnArmour. */
  plating: { assault: 50, engineer: 0, infiltrator: 0, support: 25 },
  bulwark: {
    /** Overshield added (it decays like the pickup's). */
    shield: 60,
    cooldown: 28,
  },
  sentry: {
    cooldown: 25,
    health: 160,
    /** Sight range (m) and how fast the head turns (rad/s). */
    range: 30,
    turn: 3,
    /** Seconds between shots, damage per shot, spread (rad). */
    refire: 0.14,
    damage: 5.5,
    spread: 0.035,
    /** It waits this long after spotting a frame before it opens up. */
    reaction: 0.45,
    /** It goes off after this long (s). */
    life: 90,
  },
  cloak: {
    duration: 7,
    cooldown: 18,
    /** Bot spotting speed against a cloaked frame (× the normal rate)... */
    spotMult: 0.12,
    /** ...except this close (m), where the shimmer gives it away. */
    closeRange: 3.5,
    /** Infiltrators hack consoles this much faster. */
    hackMult: 1.6,
  },
  pulse: {
    cooldown: 20,
    radius: 9,
    health: 40,
    plating: 30,
    /** Each weapon gets this fraction of its max ammo back. */
    ammo: 0.35,
    /** The Support's own share of the pulse. */
    selfMult: 0.5,
  },
  /** Engineers count this many times over when repairing the shield generator. */
  engineerRepair: 2,
};

/** The primary (and its spawn ammo, or null for the weapon's own) a frame spawns with. */
export function loadoutPrimary(role: number, loadout: number): { primary: number; also: number[]; ammo: number | null } {
  const r = ROLES[role];
  if (loadout === 1 && r.alt) return { primary: r.alt.primary, also: [], ammo: r.alt.ammo };
  return { primary: r.primary, also: r.also, ammo: null };
}

/** Cooldown of a role's ability (s). */
export function abilityCooldown(role: number): number {
  switch (ROLES[role]?.ability) {
    case 'bulwark':
      return ROLE_TUNING.bulwark.cooldown;
    case 'sentry':
      return ROLE_TUNING.sentry.cooldown;
    case 'cloak':
      return ROLE_TUNING.cloak.cooldown;
    case 'pulse':
      return ROLE_TUNING.pulse.cooldown;
    default:
      return 0;
  }
}

export function roleByKey(key: string | null | undefined): RoleId | null {
  const r = ROLES.find((x) => x.key === key);
  return r ? r.id : null;
}

/**
 * Bot role mix for a team of `n`: a spread of every role, more Assault in big
 * teams. Deterministic in `pick` (0..1 per slot, from the match's Rng).
 */
export function teamRoles(n: number, pick: () => number): RoleId[] {
  const base: RoleId[] = [Role.Assault, Role.Support, Role.Engineer, Role.Infiltrator, Role.Assault, Role.Engineer, Role.Support, Role.Assault];
  const out: RoleId[] = [];
  for (let i = 0; i < n; i++) out.push(base[i % base.length]);
  // Shuffle so the slot order (and so names) doesn't decide roles.
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(pick() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
