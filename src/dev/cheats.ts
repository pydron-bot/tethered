// Dev cheats acting on the sim. Plain functions over World / Player (no DOM),
// so they're deterministic and testable. Per-frame flags live on
// `Player.cheat` (undefined unless a cheat is on: the normal path stays
// untouched); world-wide switches on `World.dev`.

import type { V3 } from '../sim/math.ts';
import { THROWABLES, WEAPONS } from '../sim/weapons.ts';
import { TEAM_NAMES, type Cheats, type Player, type World } from '../sim/world.ts';

export type CheatKey = keyof Cheats;

export const CHEAT_KEYS: readonly CheatKey[] = ['god', 'infiniteAmmo', 'noclip', 'ignored'];

/** Turn one cheat on or off for a frame. All off again → `cheat` goes back to undefined. */
export function setCheat(p: Player, key: CheatKey, on: boolean): void {
  const c: Cheats = p.cheat ?? { god: false, infiniteAmmo: false, noclip: false, ignored: false };
  c[key] = on;
  p.cheat = CHEAT_KEYS.some((k) => c[k]) ? c : undefined;
  // Leaving noclip mid-air: fall from where you are, not with the fly speed.
  if (key === 'noclip' && !on) p.vel = { x: 0, y: 0, z: 0 };
}

/** Make a frame's cheats exactly `want` (the panel re-applies them to each new match's human). */
export function syncCheats(p: Player, want: Cheats): void {
  for (const k of CHEAT_KEYS) if ((p.cheat?.[k] ?? false) !== want[k]) setCheat(p, k, want[k]);
}

/** Every weapon, full ammo. */
export function giveAll(p: Player): void {
  if (!p.alive) return;
  WEAPONS.forEach((w, i) => {
    p.has[i] = true;
    p.ammo[i] = w.maxAmmo;
  });
  if (p.nade < 0) p.nade = 0;
  p.nades = THROWABLES[p.nade].max;
}

/** Full integrity, plating and overshield. */
export function refill(p: Player): void {
  if (!p.alive) return;
  p.health = 100;
  p.armour = 100;
  p.shield = 100;
}

/** Put a frame's feet at `pos`, stopped. */
export function teleport(p: Player, pos: V3, yaw?: number): void {
  if (!p.alive) return;
  p.pos = { ...pos };
  p.prevPos = { ...pos };
  p.vel = { x: 0, y: 0, z: 0 };
  p.onGround = false;
  if (yaw !== undefined) p.yaw = yaw;
}

/** Kill every living frame not on `team` (no score change). Returns how many. */
export function killEnemies(w: World, team: number): number {
  let n = 0;
  for (const q of w.players) {
    if (q.alive && q.team !== team) {
      w.devKill(q);
      n++;
    }
  }
  return n;
}

export interface Spot {
  name: string;
  pos: V3;
  yaw?: number;
}

/** Named places to teleport to: spawns, pickups, the map centre. */
export function spots(w: World): Spot[] {
  const out: Spot[] = [];
  const count: Record<string, number> = {};
  for (const pk of w.map.pickups) {
    const n = (count[pk.kind] = (count[pk.kind] ?? 0) + 1);
    out.push({ name: `${pk.kind} #${n}`, pos: { ...pk.pos } });
  }
  w.map.spawns.forEach((list, team) =>
    list.forEach((s, i) => out.push({ name: `${TEAM_NAMES[team]} spawn ${i + 1}`, pos: { ...s.pos }, yaw: s.yaw })),
  );
  w.map.pads.forEach((pad, i) =>
    out.push({ name: `jump pad ${i + 1}`, pos: { x: (pad.zone.min.x + pad.zone.max.x) / 2, y: pad.zone.max.y, z: (pad.zone.min.z + pad.zone.max.z) / 2 } }),
  );
  out.push({ name: 'map centre (high)', pos: { x: 0, y: 20, z: 0 } });
  return out;
}
