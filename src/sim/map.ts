// Arenas. Everything is axis-aligned boxes so collision, line of sight and bot
// navigation stay simple. Union (team 0) holds the -x end, the Company (team 1)
// the +x end; every layout is mirrored in x so neither side has an advantage.
//
// - "Ore Terminal" (default, 8v8): 128 x 84 m colony freight terminal with three
//   lanes and upper routes.
// - "Refinery Yard" (?map=yard, the original 4v4 prototype arena): 72 x 44 m.
// - "Deepcut Station" (?map=deepcut): attack/defend (assault.ts), not mirrored.
// - "Smelter Nine" (?map=smelter, 6v6): foundry hall around a deadly slag pit.
// - "Railhead" (?map=railhead, 8v8): open rail yard, hauler lines, a high footbridge.

import type { AssaultDef } from './assault.ts';
import { box, type Box, type V3 } from './math.ts';
import type { VehiclePad } from './vehicles.ts';
import type { Terrain } from './terrain.ts';
import { tailingsBasin } from './basin.ts';

export type BoxKind =
  | 'floor'
  | 'wall'
  | 'deck'
  | 'step'
  | 'tower'
  | 'catwalk'
  | 'crate'
  | 'pillar'
  | 'cover'
  /** Ore hauler rail car (big cover block). */
  | 'hauler'
  /** Storage tank / pump housing. */
  | 'tank'
  /** Walkable roof slab of an indoor hall. */
  | 'roof'
  /** Pressure-door frame (lintel over a doorway). */
  | 'door'
  /** Quarry rock: benches, outcrops, spoil heaps. */
  | 'rock'
  /** Attack/defend objectives: the shield generator and the control console (solid; see assault.ts). */
  | 'generator'
  | 'console'
  /** Attack/defend base systems (assault.ts): a defenders' spawn tube, a base turret, a power relay (solid). */
  | 'tube'
  | 'turret'
  | 'relay'
  /** Molten slag at the bottom of a pit: sits below `killY`, so falling in is fatal. Never walkable (nav skips it). */
  | 'slag';

export interface MapBox extends Box {
  kind: BoxKind;
  /** Which side's colours to dress it in (-1 neutral). */
  team: number;
}

export type PickupKind = 'health' | 'armour' | 'plating' | 'shield' | 'hydra' | 'ammo' | 'rail' | 'mortar' | 'shard' | 'overload' | 'haze' | 'mine';

/** Pickup kind → the weapon slot it gives (power weapons), or the throwable it gives. */
export const PICKUP_WEAPON: Partial<Record<PickupKind, number>> = { hydra: 2, rail: 6, mortar: 7 };
export const PICKUP_THROWABLE: Partial<Record<PickupKind, number>> = { shard: 0, overload: 1, haze: 2, mine: 3 };

export interface PickupDef {
  kind: PickupKind;
  pos: V3;
  respawn: number;
}

export interface JumpPad {
  zone: Box;
  launch: V3;
}

export interface SpawnPoint {
  pos: V3;
  yaw: number;
}

export interface GameMap {
  /** Short id (the ?map= query value). */
  id: string;
  name: string;
  boxes: MapBox[];
  spawns: SpawnPoint[][];
  pads: JumpPad[];
  pickups: PickupDef[];
  /** Below this a frame is lost (falls out of the world). */
  killY: number;
  /** Bots roaming for a fight pick spots with |x| below this (the contested middle). */
  roamX: number;
  /** Work lights for the renderer (dressing only; no effect on the sim). */
  lamps: V3[];
  /** Frames per team the map is built for (matches default to it). */
  teamSize: number;
  /**
   * Default score limit for matches here: about 8 minutes at bot pace (kill
   * pace depends on the map's size as well as on team size; measure it with
   * `npm run batch` or the balance lab).
   */
  scoreLimit: number;
  /**
   * Attack / defend maps (assault.ts): stages, objectives, shield gates. The
   * map is not mirrored; `spawns` then holds every attacker spawn ([0]) and every
   * defender spawn ([1]) of all stages (nav building, tests, dressing).
   */
  assault?: AssaultDef;
  /** Practice maps only (the Firing Range, practice.ts): drill stations. Not in MAPS, never a match map. */
  practice?: PracticeDef;
  /** Open-ground maps: heightfield terrain (terrain.ts) as the ground; boxes are the structures on it. */
  terrain?: Terrain;
  /** Vehicle pads (vehicles.ts): each builds one vehicle and rebuilds it after it's lost. */
  vehicles?: VehiclePad[];
}

/** A training dummy's stand-point. `sway` = how far it strafes either side (m). */
export interface PracticePost {
  pos: V3;
  label: string;
  sway: number;
}

/** Zones are boxes you stand in (feet inside, x/z and y). */
export interface PracticeDef {
  /** Target lanes: the firing line distances are measured from, the dummies' posts. */
  lanes: { start: SpawnPoint; line: V3; posts: PracticePost[] };
  /** Close quarters (the kill house): rooms with dummies. */
  cqb: { start: SpawnPoint; posts: PracticePost[] };
  /** Duel arena: where you start; the bots spawn at `spawns[1]`. */
  duel: { start: SpawnPoint };
  /** Movement course: leave the start zone, touch every checkpoint in order, reach the finish. */
  course: { start: SpawnPoint; startZone: Box; checkpoints: { name: string; zone: Box }[]; finish: Box };
  /** Free roam: anywhere, no targets. */
  free: { start: SpawnPoint };
  /** Distance boards along the lanes (dressing: the client labels them). */
  markers: { pos: V3; text: string }[];
}

export function mb(kind: BoxKind, team: number, b: Box): MapBox {
  return { ...b, kind, team };
}

/** Mirror in x (the other team's half). */
export function mx(b: MapBox): MapBox {
  return mb(b.kind, b.team < 0 ? -1 : 1 - b.team, box(-b.max.x, b.min.y, b.min.z, -b.min.x, b.max.y, b.max.z));
}
export function mz(b: MapBox): MapBox {
  return mb(b.kind, b.team, box(b.min.x, b.min.y, -b.max.z, b.max.x, b.max.y, -b.min.z));
}

/**
 * Stairs climbing from height 0 to `steps * rise`. Each step is a solid block
 * running up to the top edge (blocks overlap; collision doesn't care).
 * `x0..x1` / `z0..z1` is the footprint across; the stairs run along `axis`
 * from `start` (top edge) in direction `dir` (where the bottom step ends).
 */
export function stairs(
  team: number,
  axis: 'x' | 'z',
  start: number,
  dir: 1 | -1,
  a0: number,
  a1: number,
  steps: number,
  rise: number,
  run: number,
  base = 0,
): MapBox[] {
  const out: MapBox[] = [];
  for (let i = 1; i <= steps; i++) {
    const h = base + rise * i;
    const far = start + dir * run * (steps + 1 - i);
    if (axis === 'x') out.push(mb('step', team, box(start, base, a0, far, h, a1)));
    else out.push(mb('step', team, box(a0, base, start, a1, h, far)));
  }
  return out;
}

export function refineryYard(): GameMap {
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  // Both halves: build the Company (+x) side, mirror it for the Union.
  const both = (...bs: MapBox[]) => {
    for (const b of bs) add(b, mx(b));
  };
  // ...and mirrored in z as well (four copies).
  const quad = (...bs: MapBox[]) => {
    for (const b of bs) both(b, mz(b));
  };

  add(mb('floor', -1, box(-36, -1, -22, 36, 0, 22)));
  add(
    mb('wall', -1, box(-37, 0, -23, -36, 10, 23)),
    mb('wall', -1, box(36, 0, -23, 37, 10, 23)),
    mb('wall', -1, box(-37, 0, -23, 37, 10, -22)),
    mb('wall', -1, box(-37, 0, 22, 37, 10, 23)),
  );

  // Team base: a raised deck at the end, stairs up the middle and both sides,
  // thin wings out to wall-side catwalks.
  both(mb('deck', 1, box(26, 0, -10, 36, 3, 10)));
  both(...stairs(1, 'x', 26, -1, -2, 2, 5, 0.5, 0.8));
  quad(...stairs(1, 'z', 10, 1, 26.5, 29.5, 5, 0.5, 0.8));
  quad(mb('catwalk', 1, box(30, 2.6, 10, 36, 3, 22)));
  quad(mb('catwalk', 1, box(8, 2.6, 19.5, 30, 3, 22)));

  // Centre tower with stairs north and south; jump pads east and west.
  add(mb('tower', -1, box(-5, 0, -5, 5, 4, 5)));
  const towerStairs = stairs(-1, 'z', 5, 1, -1.5, 1.5, 8, 0.5, 0.9);
  add(...towerStairs, ...towerStairs.map(mz));

  // Cover.
  quad(
    mb('crate', -1, box(13.8, 0, 4.8, 16.2, 1.0, 7.2)), // jumpable, plating on top
    mb('crate', -1, box(12.5, 0, 12.5, 15.5, 2.2, 15.5)),
    mb('cover', -1, box(18.5, 0, 8, 19.5, 1.2, 12)),
    mb('crate', -1, box(5, 0, 11, 7, 1.6, 13)),
    mb('crate', -1, box(23, 0, 13, 25, 2, 15)),
  );
  both(mb('pillar', -1, box(19, 0, -1, 21, 6, 1)));

  const pads: JumpPad[] = [
    { zone: box(8, -0.1, -1, 10, 0.3, 1), launch: { x: -7, y: 14, z: 0 } },
    { zone: box(-10, -0.1, -1, -8, 0.3, 1), launch: { x: 7, y: 14, z: 0 } },
  ];

  const pickups: PickupDef[] = [{ kind: 'shield', pos: { x: 0, y: 4, z: 0 }, respawn: 45 }];
  const mirrorPick = (kind: PickupKind, x: number, y: number, z: number, respawn: number, zToo: boolean) => {
    const xs = [x, -x];
    const zs = zToo && z !== 0 ? [z, -z] : [z];
    for (const px of xs) for (const pz of zs) pickups.push({ kind, pos: { x: px, y, z: pz }, respawn });
  };
  pickups.push({ kind: 'hydra', pos: { x: 0, y: 0, z: 17 }, respawn: 20 });
  pickups.push({ kind: 'hydra', pos: { x: 0, y: 0, z: -17 }, respawn: 20 });
  mirrorPick('armour', 33, 3, 0, 25, false);
  mirrorPick('plating', 15, 1, 6, 20, true);
  mirrorPick('health', 20, 0, 18, 15, true);
  mirrorPick('health', 10, 0, 8, 15, true);
  mirrorPick('ammo', 23, 0, 5, 15, true);
  mirrorPick('ammo', 18, 3, 20.75, 15, true);
  // A Mortar each side of the middle (no Rail Rifle: the yard is too tight), Overloads out on the flanks.
  mirrorPick('mortar', 11, 0, 0, 25, false);
  mirrorPick('overload', 11, 0, 15, 25, true);

  const companySpawns: V3[] = [
    { x: 32, y: 3, z: -6 },
    { x: 32, y: 3, z: 6 },
    { x: 34, y: 3, z: 0 },
    { x: 33, y: 3, z: 16 },
    { x: 33, y: 3, z: -16 },
    { x: 28, y: 0, z: 18 },
    { x: 28, y: 0, z: -18 },
  ];
  // Company faces -x (yaw +PI/2), Union faces +x.
  const spawns: SpawnPoint[][] = [
    companySpawns.map((p) => ({ pos: { x: -p.x, y: p.y, z: p.z }, yaw: -Math.PI / 2 })),
    companySpawns.map((p) => ({ pos: { ...p }, yaw: Math.PI / 2 })),
  ];

  const lamps: V3[] = [
    { x: -12, y: 8, z: 0 },
    { x: 12, y: 8, z: 0 },
    { x: 0, y: 8, z: 14 },
    { x: 0, y: 8, z: -14 },
  ];
  return { id: 'yard', name: 'Refinery Yard', boxes, spawns, pads, pickups, killY: -20, roamX: 22, lamps, teamSize: 4, scoreLimit: 105 };
}

/**
 * "Ore Terminal": a colony freight terminal for 8v8. 128 x 84 m, three lanes
 * of about the same width between the two bases (x = ±52..64):
 *
 * - North, the Crane Dock (z 15..42): the long open sightline. A loading quay
 *   (2.5 m) runs along the north wall; ore hauler cars give cover on the
 *   ground, with a Hydra behind the middle one; each side has a docking crane whose cab
 *   (7 m, armour) is reached by a jump pad.
 * - Middle, the Refinery Core (z -16..10): the centre tower holds the
 *   overshield on its reactor cap. Gantry bridges at 4 m join it to a pipe rack
 *   on each side. A tank farm separates it from the dock.
 * - South, the Pump House (z -42..-16): an enclosed hall with pressure doors,
 *   pumps and pipe runs (second Hydra inside). Its roof (6 m) is an upper
 *   route: jump pads from the middle, stairs at each end, skylights to drop in.
 *
 * Only the Company (+x) half is described; `both` mirrors it for the Union.
 * Jump pad zones have odd-numbered edges so nav grid nodes sit on them, and
 * are placed so a launch from anywhere on the pad clears the ledge it flies onto.
 */
export function oreTerminal(): GameMap {
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  const both = (...bs: MapBox[]) => {
    for (const b of bs) add(b, mx(b));
  };
  const HX = 64;
  const HZ = 42;
  const WALL = 14;

  add(mb('floor', -1, box(-HX, -1, -HZ, HX, 0, HZ)));
  add(
    mb('wall', -1, box(-HX - 1, 0, -HZ - 1, -HX, WALL, HZ + 1)),
    mb('wall', -1, box(HX, 0, -HZ - 1, HX + 1, WALL, HZ + 1)),
    mb('wall', -1, box(-HX - 1, 0, -HZ - 1, HX + 1, WALL, -HZ)),
    mb('wall', -1, box(-HX - 1, 0, HZ, HX + 1, WALL, HZ + 1)),
  );

  // ---- Bases. Spawn deck (3 m) with stairs front and sides; a gallery (6.5 m)
  // along the back wall.
  both(mb('deck', 1, box(52, 0, -12, HX, 3, 12)));
  both(...stairs(1, 'x', 52, -1, -2, 2, 6, 0.5, 0.8));
  both(...stairs(1, 'z', 12, 1, 55, 58, 6, 0.5, 0.8));
  both(...stairs(1, 'z', -12, -1, 55, 58, 6, 0.5, 0.8));
  both(mb('catwalk', 1, box(60, 6.1, -12, HX, 6.5, 12)));
  both(...stairs(1, 'x', 60, -1, -12, -9, 7, 0.5, 0.8, 3));
  both(...stairs(1, 'x', 60, -1, 9, 12, 7, 0.5, 0.8, 3));
  both(mb('cover', 1, box(52.4, 3, -7, 53.4, 4.2, -3.5)), mb('cover', 1, box(52.4, 3, 3.5, 53.4, 4.2, 7)));
  // Base yards: containers to spawn behind.
  both(
    mb('crate', -1, box(50, 0, 23, 53, 2.6, 26)),
    mb('crate', -1, box(57, 0, 29, 60, 1.4, 32)),
    mb('crate', -1, box(47, 0, 33, 49, 2, 35)),
    mb('crate', -1, box(50, 0, -26, 53, 2.6, -23)),
    mb('crate', -1, box(57, 0, -32, 60, 1.4, -29)),
    mb('crate', -1, box(44, 0, -35, 47, 2.4, -32)),
    mb('crate', -1, box(38, 0, -22, 41, 2.6, -19)),
    mb('cover', -1, box(43, 0, -4, 44, 1.2, 4)),
  );

  // ---- Refinery Core (centre). Tower with stairs north (into the dock) and
  // south (to the pump house door), jump pads east and west; the overshield
  // sits on the reactor cap.
  add(mb('tower', -1, box(-8, 0, -6, 8, 4, 6)));
  add(mb('tower', -1, box(-2, 4, -2, 2, 4.5, 2)));
  const coreStairs = stairs(-1, 'z', 6, 1, -1.5, 1.5, 8, 0.5, 0.9);
  add(...coreStairs, ...coreStairs.map(mz));
  both(mb('cover', -1, box(5, 4, -5.5, 7, 5.1, -3.5)));
  // Gantry bridge to the pipe rack, which has its own stairs down towards the base.
  both(mb('catwalk', -1, box(8, 3.6, -1.5, 18, 4, 1.5)));
  both(mb('catwalk', -1, box(18, 3.6, -5, 28, 4, 5)));
  for (const [x, z] of [
    [18.2, -4.8],
    [26.8, -4.8],
    [18.2, 4],
    [26.8, 4],
  ])
    both(mb('pillar', -1, box(x, 0, z, x + 1, 3.6, z + 0.8)));
  both(...stairs(-1, 'x', 28, 1, -1.5, 1.5, 8, 0.5, 0.9));
  both(mb('cover', -1, box(21, 4, -4.6, 22, 5.1, -2.2)), mb('cover', -1, box(21, 4, 2.2, 22, 5.1, 4.6)));
  // Mid-lane cover.
  both(
    mb('crate', -1, box(15, 0, 6, 18, 2.2, 9)),
    mb('cover', -1, box(22, 0, 7, 26, 1.2, 8)),
    mb('crate', -1, box(33, 0, 6, 36, 1.6, 9)),
    mb('crate', -1, box(4, 0, -13, 6.5, 1.4, -10.5)),
    mb('crate', -1, box(9, 0, -14, 12, 2.4, -11.5)),
    mb('crate', -1, box(13, 0, -9, 16, 2.6, -6)),
    mb('cover', -1, box(27, 0, -14, 31, 1.2, -13)),
    mb('crate', -1, box(36, 0, -10, 39, 2.4, -7)),
  );

  // ---- Tank farm between the middle and the dock, with overhead pipes.
  both(
    mb('tank', -1, box(7, 0, 10, 12, 8, 15)),
    mb('tank', -1, box(19, 0, 10, 24, 8, 15)),
    mb('tank', -1, box(39, 0, 10, 44, 8, 15)),
    mb('pillar', -1, box(12, 5.5, 12, 19, 6.3, 12.8)),
  );

  // ---- Crane Dock (north). Quay along the wall, haulers, docking cranes.
  add(mb('deck', -1, box(-46, 0, 35, 46, 2.5, HZ)));
  both(...stairs(-1, 'z', 35, -1, 9, 12, 5, 0.5, 0.8));
  both(...stairs(-1, 'z', 35, -1, 35, 38, 5, 0.5, 0.8));
  both(...stairs(-1, 'x', 46, 1, 36, 41, 5, 0.5, 0.8));
  add(mb('cover', -1, box(-3, 2.5, 35.2, 3, 3.6, 36)));
  both(
    mb('crate', -1, box(5, 2.5, 38, 7, 3.9, 40)),
    mb('crate', -1, box(17, 2.5, 37, 20, 4.2, 40)),
    mb('crate', -1, box(40, 2.5, 38, 42.5, 3.7, 40.5)),
  );
  add(mb('hauler', -1, box(-5, 0, 19, 5, 3, 22)));
  both(
    mb('hauler', -1, box(13, 0, 25, 21, 3, 28)),
    mb('hauler', -1, box(37, 0, 20, 45, 3, 23)),
    mb('crate', -1, box(5, 0, 27, 7.5, 1.3, 29.5)),
    mb('crate', -1, box(21.5, 0, 17, 23.5, 1.6, 19)),
    mb('crate', -1, box(33, 0, 27, 35, 1.3, 29)),
  );
  // Crane: legs on the ground and on the quay, beams overhead, cab at 7 m.
  for (const [x, z] of [
    [25.5, 18.5],
    [31.5, 18.5],
    [25.5, 40],
    [31.5, 40],
  ])
    both(mb('pillar', -1, box(x, 0, z, x + 1, 11.5, z + 1)));
  both(
    mb('pillar', -1, box(25.5, 11.5, 18.5, 26.5, 12.5, 41)),
    mb('pillar', -1, box(31.5, 11.5, 18.5, 32.5, 12.5, 41)),
    mb('pillar', -1, box(26.5, 11.5, 26.5, 31.5, 12.3, 27.5)),
    mb('catwalk', -1, box(25.5, 6.6, 22, 32.5, 7, 28)),
    mb('pillar', -1, box(25.5, 7, 27, 26.5, 11.5, 28)),
    mb('pillar', -1, box(31.5, 7, 27, 32.5, 11.5, 28)),
    mb('cover', -1, box(26.5, 7, 22, 28.1, 8.1, 22.5)),
    mb('cover', -1, box(29.9, 7, 22, 31.5, 8.1, 22.5)),
  );

  // ---- Pump House (south): enclosed hall, pressure doors, walkable roof.
  const R0 = 5.5; // roof underside
  const R1 = 6; // roof top
  // North wall with doors in the middle (x -3..3) and each side (x 14..19).
  both(mb('wall', -1, box(3, 0, -17, 14, R0, -16)), mb('wall', -1, box(19, 0, -17, 32, R0, -16)));
  add(mb('door', -1, box(-3, 3.5, -17, 3, R0, -16)));
  both(mb('door', -1, box(14, 3.5, -17, 19, R0, -16)));
  // End walls with a door (z -36..-31).
  both(mb('wall', -1, box(31, 0, -HZ, 32, R0, -36)), mb('wall', -1, box(31, 0, -31, 32, R0, -17)));
  both(mb('door', -1, box(31, 3.5, -36, 32, R0, -31)));
  // Roof with a skylight each side (x 20..24, z -31..-27).
  add(mb('roof', -1, box(-8, R0, -HZ, 8, R1, -16)));
  both(
    mb('roof', -1, box(8, R0, -HZ, 32, R1, -31)),
    mb('roof', -1, box(8, R0, -27, 32, R1, -16)),
    mb('roof', -1, box(8, R0, -31, 20, R1, -27)),
    mb('roof', -1, box(24, R0, -31, 32, R1, -27)),
  );
  // Roof vents (cover up top).
  add(mb('crate', -1, box(-1.5, R1, -33, 1.5, R1 + 1.3, -30)));
  both(mb('crate', -1, box(12, R1, -39, 15, R1 + 1.3, -36)), mb('crate', -1, box(26, R1, -22, 28.5, R1 + 1.2, -19.5)));
  // Stairs up to the roof at the far ends, against the south wall.
  both(...stairs(-1, 'x', 32, 1, -41.5, -38.5, 12, 0.5, 0.8));
  // Inside: pumps and pipe runs.
  both(
    mb('tank', -1, box(7, 0, -38, 10, 4, -35)),
    mb('tank', -1, box(22, 0, -30, 25, 4, -27)),
    mb('cover', -1, box(11, 0, -23.5, 17, 1.1, -22.5)),
    mb('cover', -1, box(25, 0, -39.5, 26, 1.1, -35)),
    mb('crate', -1, box(3, 0, -22, 5, 1.6, -20)),
    mb('crate', -1, box(6, 0, -30, 8.5, 2.2, -27.5)),
    mb('pillar', -1, box(15, 0, -32, 16, R0, -31)),
  );

  const pads: JumpPad[] = [];
  const padBoth = (x0: number, z0: number, x1: number, z1: number, launch: V3) => {
    pads.push({ zone: box(x0, -0.1, z0, x1, 0.3, z1), launch });
    pads.push({ zone: box(-x1, -0.1, z0, -x0, 0.3, z1), launch: { x: -launch.x, y: launch.y, z: launch.z } });
  };
  padBoth(12, 3, 14, 5, { x: -7, y: 14, z: 0 }); // onto the core
  padBoth(28, 15, 30, 17, { x: 0, y: 19, z: 6 }); // up to the crane cab
  padBoth(23, -11, 25, -9, { x: 0, y: 18, z: -6 }); // onto the pump-house roof

  const pickups: PickupDef[] = [
    { kind: 'shield', pos: { x: 0, y: 4.5, z: 0 }, respawn: 45 },
    { kind: 'hydra', pos: { x: 0, y: 0, z: 25 }, respawn: 20 },
    { kind: 'hydra', pos: { x: 0, y: 0, z: -30 }, respawn: 20 },
  ];
  const pick = (kind: PickupKind, x: number, y: number, z: number, respawn: number) => {
    pickups.push({ kind, pos: { x, y, z }, respawn }, { kind, pos: { x: -x, y, z }, respawn });
  };
  pick('armour', 29, 7, 25, 25); // crane cab
  pick('armour', 4, 0, -39, 25); // pump house, back
  pick('plating', 24.5, 4, 0, 20); // pipe rack
  pick('plating', 12, R1, -22, 20); // roof
  pick('plating', 61, 3, 0, 20); // base deck
  pick('health', 16, 0, 12, 15); // between the tanks
  pick('health', 17, 0, -11, 15);
  pick('health', 18, 0, -38, 15);
  pick('plating', 22, 2.5, 39, 20); // quay
  pick('plating', 48, 0, 18, 20); // base yards: topping up after re-tethering
  pick('plating', 47, 0, -18, 20);
  pick('ammo', 40, 0, 4, 15);
  pick('ammo', 26, 0, -23, 15);
  pick('ammo', 29, 2.5, 37, 15);
  pick('ammo', 10, 0, 22, 15);
  pick('health', 24, 0, 31, 15);
  pickups.push({ kind: 'rail', pos: { x: 0, y: R1, z: -20 }, respawn: 30 }); // pump-house roof: the sniper's perch
  pickups.push({ kind: 'mortar', pos: { x: 0, y: 0, z: 33 }, respawn: 25 }); // quay, below the crane
  pick('shard', 11, 0, 3, 20);
  pick('overload', 31, 0, -9, 25);
  pick('haze', 33, 0, 15, 25);
  pick('mine', 13, 0, 33, 30);

  const companySpawns: V3[] = [
    { x: 58, y: 3, z: -8 },
    { x: 58, y: 3, z: 0 },
    { x: 58, y: 3, z: 8 },
    { x: 62, y: 6.5, z: -6 },
    { x: 62, y: 6.5, z: 6 },
    { x: 58, y: 0, z: 21 },
    { x: 55, y: 0, z: 31 },
    { x: 61, y: 0, z: 38 },
    { x: 58, y: 0, z: -21 },
    { x: 55, y: 0, z: -30 },
    { x: 61, y: 0, z: -38 },
  ];
  const spawns: SpawnPoint[][] = [
    companySpawns.map((p) => ({ pos: { x: -p.x, y: p.y, z: p.z }, yaw: -Math.PI / 2 })),
    companySpawns.map((p) => ({ pos: { ...p }, yaw: Math.PI / 2 })),
  ];

  const lamps: V3[] = [
    { x: -16, y: 9, z: 0 },
    { x: 16, y: 9, z: 0 },
    { x: 0, y: 9, z: 28 },
    { x: 0, y: 5, z: -29 },
    { x: -20, y: 5, z: -29 },
    { x: 20, y: 5, z: -29 },
  ];
  return { id: 'terminal', name: 'Ore Terminal', boxes, spawns, pads, pickups, killY: -20, roamX: 40, lamps, teamSize: 8, scoreLimit: 135 };
}


/**
 * "Smelter Nine" (6v6): a foundry hall, 88 x 56 m, mirrored in x. The middle is
 * a **slag pit** (x -10..10, z -6..6): anything that falls in is lost, and a kill
 * by knock-in (breach slug, blasts) counts for whoever hit the frame last.
 *
 * - Guard rails round the lip, open at the bridge mouths and the ladle pads.
 * - The pour bridge: a 3 m catwalk across the pit (north-south, floor level). The
 *   fastest way between the two halves of the hall, and the most exposed.
 * - The ladle: a platform hanging over the pit at 6.5 m with the overshield,
 *   reached by jump pads on the east and west lips; drop off its ends onto the bridge.
 * - North, the casting floor: rows of ingot stacks (cover at every height), a
 *   gallery along the north wall at 5 m (Rail Rifle in its middle).
 * - South, the rolling mill: two raised mill beds (1 m, jump up) with gaps, furnaces, the
 *   Mortar between them, a south gallery reached by stairs.
 * - Bases (x ±36..44): spawn deck (3 m) with stairs, side yards.
 *
 * The hall floor is 4 m thick so the pit has walls; `killY` sits just above the slag.
 */
export function smelterNine(): GameMap {
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  const both = (...bs: MapBox[]) => {
    for (const b of bs) add(b, mx(b));
  };
  const HX = 44;
  const HZ = 28;
  const WALL = 12;
  // Even numbers: the nav grid samples odd coordinates, so a seam between floor
  // boxes on an odd line would leave a gap in the graph.
  const PX = 10; // pit half-width (x)
  const PZ = 6; // pit half-depth (z)
  const G = 5; // gallery top

  // Floor around the pit; the pit itself.
  add(mb('floor', -1, box(-HX, -4, PZ, HX, 0, HZ)), mb('floor', -1, box(-HX, -4, -HZ, HX, 0, -PZ)));
  both(mb('floor', -1, box(PX, -4, -PZ, HX, 0, PZ)));
  add(mb('slag', -1, box(-PX, -7, -PZ, PX, -3.6, PZ)));
  add(
    mb('wall', -1, box(-HX - 1, -4, -HZ - 1, -HX, WALL, HZ + 1)),
    mb('wall', -1, box(HX, -4, -HZ - 1, HX + 1, WALL, HZ + 1)),
    mb('wall', -1, box(-HX - 1, -4, -HZ - 1, HX + 1, WALL, -HZ)),
    mb('wall', -1, box(-HX - 1, -4, HZ, HX + 1, WALL, HZ + 1)),
  );

  // ---- The pit: pour bridge (north-south) and the ladle above it.
  add(mb('catwalk', -1, box(-1.5, -0.4, -PZ, 1.5, 0, PZ)));
  add(mb('catwalk', -1, box(-3, 6.1, -5, 3, 6.5, 5)));
  // Ladle hangers up to the crane beam.
  for (const z of [-4.6, 3.8]) both(mb('pillar', -1, box(2.2, 6.5, z, 3, WALL - 1, z + 0.8)));
  add(mb('pillar', -1, box(-HX, WALL - 1, -0.6, HX, WALL - 0.2, 0.6)));
  // Guard rails round the lip (1.1 m: a knock-back over them still drops you in),
  // open at the bridge mouths and in front of the ladle pads.
  for (const r of [mb('cover', -1, box(3, 0, PZ, PX, 1.1, PZ + 0.3)), mb('cover', -1, box(PX, 0, 2, PX + 0.3, 1.1, PZ + 0.3))]) both(r, mz(r));
  // Lip cover at the bridge ends.
  add(mb('cover', -1, box(-4, 0, PZ + 1.5, -2.5, 1.2, PZ + 3.5)), mb('cover', -1, box(2.5, 0, PZ + 1.5, 4, 1.2, PZ + 3.5)));
  add(mb('cover', -1, box(-4, 0, -PZ - 3.5, -2.5, 1.2, -PZ - 1.5)), mb('cover', -1, box(2.5, 0, -PZ - 3.5, 4, 1.2, -PZ - 1.5)));

  // ---- Bases: spawn deck, stairs front and sides, cover on the lip.
  both(mb('deck', 1, box(36, 0, -9, HX, 3, 9)));
  both(...stairs(1, 'x', 36, -1, -2, 2, 6, 0.5, 0.8));
  both(...stairs(1, 'z', 9, 1, 39, 42, 6, 0.5, 0.8));
  both(...stairs(1, 'z', -9, -1, 39, 42, 6, 0.5, 0.8));
  both(mb('cover', 1, box(36.4, 3, -6.5, 37.4, 4.2, -3.5)), mb('cover', 1, box(36.4, 3, 3.5, 37.4, 4.2, 6.5)));
  both(mb('crate', -1, box(31, 0, -4, 33, 1.6, -2)), mb('crate', -1, box(30, 0, 3, 32.5, 2.4, 5.5)));

  // ---- Converter vessels and hall columns: break the long sightlines down the
  // hall (without them, fights across the whole hall turned into pistol duels).
  both(
    mb('tank', -1, box(18, 0, -5.5, 21.5, 6, -2)),
    mb('tank', -1, box(18, 0, 2.5, 21.5, 6, 6)),
    mb('pillar', -1, box(24, 0, -1, 25.6, WALL, 0.6)),
    mb('pillar', -1, box(15, 0, 18, 16.6, WALL, 19.6)),
    mb('pillar', -1, box(30, 0, 20, 31.6, WALL, 21.6)),
    mb('pillar', -1, box(8, 0, -20, 9.6, WALL, -18.4)),
  );

  // ---- North: the casting floor. Ingot stacks in rows, low to high.
  both(
    mb('crate', -1, box(5, 0, 11, 7.5, 1.0, 13.5)),
    mb('crate', -1, box(11, 0, 10, 13, 2.2, 12)),
    mb('crate', -1, box(16, 0, 13, 19, 1.4, 15.5)),
    mb('crate', -1, box(22, 0, 10, 24.5, 2.6, 12.5)),
    mb('crate', -1, box(27, 0, 14, 29, 1.2, 16)),
    mb('crate', -1, box(9, 0, 17, 12, 2.6, 19)),
    mb('crate', -1, box(20, 0, 18, 22.5, 1.6, 20.5)),
    mb('crate', -1, box(33, 0, 16, 35.5, 2.4, 18.5)),
    mb('cover', -1, box(14, 0, 21, 18, 1.2, 22)),
  );
  add(mb('crate', -1, box(-1.5, 0, 14, 1.5, 1.6, 17)));
  // North gallery along the wall, stairs down at each end (towards the bases).
  add(mb('catwalk', -1, box(-30, G - 0.4, 24, 30, G, HZ)));
  both(...stairs(-1, 'x', 30, 1, 24.5, 27.5, 10, 0.5, 0.8));
  both(mb('cover', -1, box(7, G, 24, 9, G + 1.1, 24.5)), mb('cover', -1, box(19, G, 24, 21, G + 1.1, 24.5)));
  add(mb('cover', -1, box(-2, G, 24, 2, G + 1.1, 24.5)));
  for (const x of [5, 15, 25]) both(mb('pillar', -1, box(x, 0, 23.4, x + 0.8, G - 0.4, 24.2)));

  // ---- South: the rolling mill. Raised mill beds with gaps, furnaces, a gallery.
  // Mill beds are 1 m: a jump up, no stairs.
  both(mb('deck', -1, box(12, 0, -17, 20, 1, -13)), mb('deck', -1, box(23, 0, -17, 31, 1, -13)));
  both(mb('cover', -1, box(14, 1, -16.5, 14.8, 2.1, -13.5)), mb('cover', -1, box(28, 1, -16.5, 28.8, 2.1, -13.5)));
  both(mb('tank', -1, box(16, 0, -26, 20, 5, -21)), mb('tank', -1, box(28, 0, -26, 32, 5, -21)));
  both(
    mb('crate', -1, box(5, 0, -13.5, 7, 1.4, -11.5)),
    mb('crate', -1, box(7, 0, -22, 9.5, 2.4, -19.5)),
    mb('crate', -1, box(23.5, 0, -22, 25.5, 1.2, -20)),
    mb('cover', -1, box(34, 0, -15, 35, 1.2, -11)),
  );
  add(mb('hauler', -1, box(-3, 0, -19, 3, 2.4, -16)));
  // South gallery along the wall from the furnaces in; stairs up beside the furnaces.
  add(mb('catwalk', -1, box(-14, G - 0.4, -HZ, 14, G, -24)));
  both(...stairs(-1, 'x', 14, 1, -27.5, -24.5, 10, 0.5, 0.8));
  add(mb('cover', -1, box(-1.5, G, -24.5, 1.5, G + 1.1, -24)));

  const pads: JumpPad[] = [];
  const padBoth = (x0: number, z0: number, x1: number, z1: number, launch: V3) => {
    pads.push({ zone: box(x0, -0.1, z0, x1, 0.3, z1), launch });
    pads.push({ zone: box(-x1, -0.1, z0, -x0, 0.3, z1), launch: { x: -launch.x, y: launch.y, z: launch.z } });
  };
  padBoth(11, -1, 13, 1, { x: -10.5, y: 17, z: 0 }); // pit lip → the middle of the ladle

  const pickups: PickupDef[] = [
    { kind: 'shield', pos: { x: 0, y: 6.5, z: 0 }, respawn: 45 },
    { kind: 'rail', pos: { x: 0, y: G, z: 26 }, respawn: 30 },
    { kind: 'mortar', pos: { x: 0, y: 0, z: -22 }, respawn: 25 },
  ];
  const pick = (kind: PickupKind, x: number, y: number, z: number, respawn: number) => {
    pickups.push({ kind, pos: { x, y, z }, respawn }, { kind, pos: { x: -x, y, z }, respawn });
  };
  pick('hydra', 18, 1, -15, 20); // mill bed
  pick('armour', 25, G, 26, 25); // north gallery
  pick('armour', 10, G, -26, 25); // south gallery
  pick('plating', 6.25, 1, 12.25, 20); // on a low ingot stack
  pick('plating', 41, 3, 0, 20); // base deck
  pick('health', 15, 0, 4, 15); // pit lip
  pick('health', 25, 0, 21, 15);
  pick('health', 22, 0, -10, 15);
  pick('ammo', 30, 0, 9, 15);
  pick('ammo', 11, 0, -24, 15);
  pick('ammo', 7, 0, 9, 15); // pit lips
  pick('ammo', 7, 0, -9, 15);
  pick('ammo', 37, 0, -12, 15); // base side yards
  pick('ammo', 37, 0, 12, 15);
  pick('shard', 6, 0, 16, 20);
  pick('overload', 26, 0, -19, 25);
  pick('haze', 18, 0, 24, 25);
  pick('mine', 33, 0, -24, 30);

  const companySpawns: V3[] = [
    { x: 40, y: 3, z: -6 },
    { x: 40, y: 3, z: 0 },
    { x: 40, y: 3, z: 6 },
    { x: 42, y: 0, z: 16 },
    { x: 38, y: 0, z: 24 },
    { x: 42, y: 0, z: -16 },
    { x: 38, y: 0, z: -24 },
    { x: 34, y: 0, z: 7 },
  ];
  const spawns: SpawnPoint[][] = [
    companySpawns.map((p) => ({ pos: { x: -p.x, y: p.y, z: p.z }, yaw: -Math.PI / 2 })),
    companySpawns.map((p) => ({ pos: { ...p }, yaw: Math.PI / 2 })),
  ];
  const lamps: V3[] = [
    { x: -20, y: 9, z: 15 },
    { x: 20, y: 9, z: 15 },
    { x: -20, y: 9, z: -18 },
    { x: 20, y: 9, z: -18 },
  ];
  return { id: 'smelter', name: 'Smelter Nine', boxes, spawns, pads, pickups, killY: -3, roamX: 26, lamps, teamSize: 6, scoreLimit: 120 };
}

/**
 * "Railhead" (8v8): an ore marshalling yard, 140 x 80 m, mirrored in x. Open sky,
 * long sightlines: the Rail Rifle's map. Tracks run north-south, so to reach the
 * other base you cross them:
 *
 * - The signal footbridge (x -2..2, 6 m) spans the yard north-south down the
 *   middle, with the Rail Rifle at its centre. Stairs at both ends, jump pads up
 *   from the ground either side. Under it: the overshield behind a relay cabinet.
 * - Two lines of parked hauler cars each side (inner x ±11..14, outer x ±27..30),
 *   gaps between the cars to run through. Step crates climb onto one outer car
 *   each side (armour on top).
 * - Loading platforms (1 m, jump up) in front of each base.
 * - South, the engine sheds (x ±20..36): enclosed, a wide track door and a side
 *   door; Hydra inside. North, the fuel depot: storage tanks and pipe runs.
 * - Bases (x ±58..70): spawn deck (3 m) and yards.
 */
export function railhead(): GameMap {
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  const both = (...bs: MapBox[]) => {
    for (const b of bs) add(b, mx(b));
  };
  const HX = 70;
  const HZ = 40;
  const WALL = 14;
  const B = 6; // footbridge top

  add(mb('floor', -1, box(-HX, -1, -HZ, HX, 0, HZ)));
  add(
    mb('wall', -1, box(-HX - 1, 0, -HZ - 1, -HX, WALL, HZ + 1)),
    mb('wall', -1, box(HX, 0, -HZ - 1, HX + 1, WALL, HZ + 1)),
    mb('wall', -1, box(-HX - 1, 0, -HZ - 1, HX + 1, WALL, -HZ)),
    mb('wall', -1, box(-HX - 1, 0, HZ, HX + 1, WALL, HZ + 1)),
  );

  // ---- Bases: spawn deck with stairs front and sides, cover on the lip, yard crates.
  both(mb('deck', 1, box(58, 0, -12, HX, 3, 12)));
  both(...stairs(1, 'x', 58, -1, -2, 2, 6, 0.5, 0.8));
  both(...stairs(1, 'z', 12, 1, 61, 64, 6, 0.5, 0.8));
  both(...stairs(1, 'z', -12, -1, 61, 64, 6, 0.5, 0.8));
  both(mb('cover', 1, box(58.4, 3, -8, 59.4, 4.2, -4)), mb('cover', 1, box(58.4, 3, 4, 59.4, 4.2, 8)));
  both(
    mb('crate', -1, box(55, 0, 22, 58, 2.6, 25)),
    mb('crate', -1, box(63, 0, 29, 66, 1.4, 32)),
    mb('crate', -1, box(55, 0, -25, 58, 2.6, -22)),
    mb('crate', -1, box(63, 0, -32, 66, 1.4, -29)),
    mb('cover', -1, box(52, 0, -3, 53, 1.2, 3)),
  );

  // ---- Loading platforms (1 m) with crates on them.
  both(mb('deck', -1, box(40, 0, -30, 44, 1, -6)), mb('deck', -1, box(40, 0, 6, 44, 1, 30)));
  both(
    mb('crate', -1, box(40.5, 1, -22, 43, 2.6, -19.5)),
    mb('crate', -1, box(40.5, 1, 14, 43, 2.2, 16.5)),
    mb('crate', -1, box(41, 1, 25, 43.5, 2.4, 27.5)),
  );

  // ---- Hauler lines. Outer x 27..30, inner x 11..14; gaps to run through.
  for (const [z0, z1] of [
    [-26, -16],
    [-11, -1],
    [4, 14],
    [19, 29],
  ])
    both(mb('hauler', -1, box(27, 0, z0, 30, 3.2, z1)));
  for (const [z0, z1] of [
    [-34, -24],
    [-19, -9],
    [-4, 6],
    [11, 21],
    [26, 34],
  ])
    both(mb('hauler', -1, box(11, 0, z0, 14, 3, z1)));
  // Step crates up onto the outer car at z 4..14 (from the base side).
  both(mb('crate', -1, box(30, 0, 6, 33, 1.1, 8)), mb('crate', -1, box(30, 0, 8, 33, 2.2, 10)));
  // Cover between the lines.
  both(
    mb('crate', -1, box(19, 0, -21, 21.5, 1.4, -18.5)),
    mb('crate', -1, box(20, 0, 2, 22.5, 2.4, 4.5)),
    mb('cover', -1, box(18, 0, 17, 22, 1.2, 18)),
    mb('crate', -1, box(35, 0, -12, 37.5, 2.2, -9.5)),
    mb('crate', -1, box(34, 0, 17, 36, 1.3, 19)),
    mb('cover', -1, box(6, 0, -14, 7, 1.2, -10)),
    mb('cover', -1, box(6, 0, 14, 7, 1.2, 18)),
  );

  // ---- The signal footbridge down the middle, stairs at both ends, piers.
  add(mb('catwalk', -1, box(-2, B - 0.4, -26, 2, B, 26)));
  const bridgeStairs = stairs(-1, 'z', 26, 1, -1.5, 1.5, 12, 0.5, 0.8);
  add(...bridgeStairs, ...bridgeStairs.map(mz));
  for (const z of [-20, -8, 7, 19]) add(mb('pillar', -1, box(-0.5, 0, z, 0.5, B - 0.4, z + 1)));
  // Low parapets along the bridge edges.
  both(mb('cover', -1, box(1.6, B, -14, 2, B + 1.1, -10)), mb('cover', -1, box(1.6, B, 10, 2, B + 1.1, 14)), mb('cover', -1, box(1.6, B, -2, 2, B + 1.1, 2)));
  // Relay cabinet under the bridge: the overshield sits behind it.
  add(mb('cover', -1, box(-3, 0, 2.5, 3, 1.4, 3.5)));

  // ---- South: engine sheds. North wall with a wide track door; side door west; roof.
  const R0 = 5.5;
  both(
    mb('wall', -1, box(20, 0, -31, 25, R0, -30)),
    mb('wall', -1, box(31, 0, -31, 36, R0, -30)),
    mb('door', -1, box(25, 4, -31, 31, R0, -30)),
    mb('wall', -1, box(20, 0, -HZ, 21, R0, -38)),
    mb('wall', -1, box(20, 0, -34, 21, R0, -31)),
    mb('door', -1, box(20, 3.5, -38, 21, R0, -34)),
    mb('wall', -1, box(35, 0, -HZ, 36, R0, -31)),
    mb('roof', -1, box(20, R0, -HZ, 36, R0 + 0.5, -30)),
  );
  both(
    mb('hauler', -1, box(27, 0, -38, 30, 3, -33)),
    mb('crate', -1, box(22.5, 0, -33.5, 24.5, 1.6, -31.5)),
    mb('tank', -1, box(32, 0, -39, 34.5, 3.5, -36.5)),
  );

  // ---- North: the fuel depot. Storage tanks and an overhead pipe run.
  both(
    mb('tank', -1, box(16, 0, 32, 21, 8, 37)),
    mb('tank', -1, box(34, 0, 31, 38, 6, 35)),
    mb('pillar', -1, box(21, 5, 34, 34, 5.8, 34.8)),
    mb('crate', -1, box(5, 0, 30, 7.5, 1.6, 32.5)),
    mb('cover', -1, box(24, 0, 25, 25, 1.2, 29)),
  );

  const pads: JumpPad[] = [];
  const padBoth = (x0: number, z0: number, x1: number, z1: number, launch: V3) => {
    pads.push({ zone: box(x0, -0.1, z0, x1, 0.3, z1), launch });
    pads.push({ zone: box(-x1, -0.1, z0, -x0, 0.3, z1), launch: { x: -launch.x, y: launch.y, z: launch.z } });
  };
  padBoth(5, -23, 7, -21, { x: -5, y: 17, z: 0 }); // up onto the footbridge
  padBoth(5, 21, 7, 23, { x: -5, y: 17, z: 0 });

  const pickups: PickupDef[] = [
    { kind: 'rail', pos: { x: 0, y: B, z: 0 }, respawn: 30 },
    { kind: 'shield', pos: { x: 0, y: 0, z: 6 }, respawn: 45 },
    { kind: 'mortar', pos: { x: 0, y: 0, z: 36 }, respawn: 25 },
  ];
  const pick = (kind: PickupKind, x: number, y: number, z: number, respawn: number) => {
    pickups.push({ kind, pos: { x, y, z }, respawn }, { kind, pos: { x: -x, y, z }, respawn });
  };
  pick('hydra', 26, 0, -35, 20); // engine shed
  pick('armour', 28.5, 3.2, 12, 25); // outer car top
  pick('armour', 36, 0, 37, 25); // fuel depot
  pick('plating', 42, 1, -16, 20); // loading platform
  pick('plating', 66, 3, 0, 20); // base deck
  pick('plating', 8, 0, 0, 20);
  pick('health', 20, 0, -8, 15);
  pick('health', 20, 0, 10, 15);
  pick('health', 33, 0, -27, 15);
  pick('health', 12.5, 0, 37, 15);
  pick('ammo', 36, 0, 0, 15);
  pick('ammo', 18, 0, -27, 15);
  pick('ammo', 26, 0, 31, 15);
  pick('ammo', 50, 0, 14, 15);
  pick('ammo', 50, 0, -14, 15);
  pick('shard', 22, 0, 23, 20);
  pick('overload', 24, 0, -14, 25);
  pick('haze', 34, 0, 23, 25);
  pick('mine', 8, 0, -32, 30);

  const companySpawns: V3[] = [
    { x: 64, y: 3, z: -8 },
    { x: 64, y: 3, z: 0 },
    { x: 64, y: 3, z: 8 },
    { x: 68, y: 3, z: -4 },
    { x: 68, y: 3, z: 4 },
    { x: 62, y: 0, z: 20 },
    { x: 60, y: 0, z: 30 },
    { x: 67, y: 0, z: 37 },
    { x: 62, y: 0, z: -20 },
    { x: 60, y: 0, z: -30 },
    { x: 67, y: 0, z: -37 },
  ];
  const spawns: SpawnPoint[][] = [
    companySpawns.map((p) => ({ pos: { x: -p.x, y: p.y, z: p.z }, yaw: -Math.PI / 2 })),
    companySpawns.map((p) => ({ pos: { ...p }, yaw: Math.PI / 2 })),
  ];
  const lamps: V3[] = [
    { x: -20, y: 10, z: 0 },
    { x: 20, y: 10, z: 0 },
    { x: 0, y: 10, z: 30 },
    { x: 0, y: 10, z: -30 },
    { x: -28, y: 5, z: -35 },
    { x: 28, y: 5, z: -35 },
  ];
  return { id: 'railhead', name: 'Railhead', boxes, spawns, pads, pickups, killY: -20, roamX: 40, lamps, teamSize: 8, scoreLimit: 150 };
}

/**
 * "Deepcut Station" (attack/defend, 8v8): a relay station on the lip of an open
 * quarry. Not mirrored: the attackers come from the quarry floor at -x, the
 * defenders hold the station at +x. 204 x 80 m.
 *
 * - Staging (x -112..-90): the attackers' first tether pods, screened by containers.
 * - The approach (x -90..-24, ~70 m of open ground): a raised rock shelf along the
 *   north side (Hydra on top), an ore line of hauler cars down the middle, rock
 *   outcrops and berms in the south.
 * - The outer wall (x -24..-22, 4 m, merlons on top) with three open gaps and a
 *   walkway behind it (armour and plating at its ends). Two more gaps at its far
 *   ends (z ±34..38, outside the wall turrets' field of fire) open into walled
 *   flank corridors along the boundary that come out near the spawn tubes.
 * - The courtyard (x -19..30): **stage 1, the shield generator** under a canopy,
 *   screened from the main gap by a blast wall. Defenders re-tether at two spawn
 *   tubes in its back corners (with both shot out: the rear yard); two base
 *   turrets on the outer wall walkway cover the approach. All run on the
 *   generator's power. Attackers spawn back at staging.
 * - The hall (x 30..62): **stage 2, the control console** on a dais, galleries
 *   (overshield south, armour north). Its three front doors are shield gates that
 *   open when the generator falls; its two back doors to the defenders' rear yard
 *   never open to attackers. Stage 2: attackers spawn round the fallen generator,
 *   defenders at the gallery tubes (rear yard as the fallback). The base now runs
 *   on a **power relay** in the north side yard behind the hall, reached through a
 *   service door from the courtyard (opens at stage 2); a wall with a
 *   defenders-only gate keeps the side yard out of the rear yard.
 */
export function deepcutStation(): GameMap {
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  const X0 = -112;
  const X1 = 92;
  const HZ = 40;
  add(mb('floor', -1, box(X0, -1, -HZ, X1, 0, HZ)));
  add(
    mb('wall', -1, box(X0 - 1, 0, -HZ - 1, X0, 14, HZ + 1)),
    mb('wall', -1, box(X1, 0, -HZ - 1, X1 + 1, 14, HZ + 1)),
    mb('wall', -1, box(X0 - 1, 0, -HZ - 1, X1 + 1, 14, -HZ)),
    mb('wall', -1, box(X0 - 1, 0, HZ, X1 + 1, 14, HZ + 1)),
  );

  // ---- Staging: containers screen the pods from the approach.
  add(
    mb('crate', -1, box(-93, 0, -22, -90, 2.6, -17)),
    mb('crate', -1, box(-93, 0, -3, -90, 2.6, 3)),
    mb('crate', -1, box(-93, 0, 17, -90, 2.6, 22)),
    mb('crate', -1, box(-104, 0, 30, -101, 1.4, 33)),
    mb('crate', -1, box(-104, 0, -33, -101, 1.4, -30)),
  );

  // ---- The approach. North: a rock shelf (2.5 m) with stairs up, spoil heaps on top.
  add(mb('rock', -1, box(-78, 0, 20, -36, 2.5, HZ)));
  add(...stairs(-1, 'z', 20, -1, -72, -69, 5, 0.5, 0.8));
  add(...stairs(-1, 'z', 20, -1, -46, -43, 5, 0.5, 0.8));
  add(...stairs(-1, 'x', -78, -1, 29, 32, 5, 0.5, 0.8));
  add(
    mb('rock', -1, box(-66, 2.5, 28, -62, 4.3, 32)),
    mb('rock', -1, box(-50, 2.5, 21.5, -47, 3.8, 24.5)),
    mb('crate', -1, box(-42, 2.5, 34, -39, 3.9, 37)),
    mb('cover', -1, box(-74, 2.5, 22, -73, 3.7, 26)),
  );
  // Middle: the ore line.
  add(
    mb('hauler', -1, box(-84, 0, -7, -76, 3, -4)),
    mb('hauler', -1, box(-62, 0, -7, -54, 3, -4)),
    mb('hauler', -1, box(-40, 0, -7, -32, 3, -4)),
  );
  // South: outcrops. Berms everywhere.
  add(
    mb('rock', -1, box(-80, 0, -30, -74, 3.5, -24)),
    mb('rock', -1, box(-58, 0, -36, -52, 2.2, -30)),
    mb('rock', -1, box(-46, 0, -24, -42, 4, -18)),
    mb('rock', -1, box(-30, 0, -36, -26, 2.5, -32)),
    mb('cover', -1, box(-68, 0, 4, -64, 1.2, 5)),
    mb('cover', -1, box(-50, 0, 10, -46, 1.2, 11)),
    mb('cover', -1, box(-34, 0, 12, -30, 1.2, 13)),
    mb('cover', -1, box(-56, 0, -16, -55, 1.2, -12)),
    mb('cover', -1, box(-30, 0, -14, -29, 1.2, -10)),
    mb('cover', -1, box(-86, 0, 10, -85, 1.2, 14)),
  );

  // ---- Outer wall (4 m) with gaps north (z 20..26), main (z -4..4) and south
  // (z -28..-22); merlons on top; a walkway (3 m) behind it, bridging the gaps.
  const WALL_SEGS: [number, number][] = [
    [-HZ, -38],
    [-34, -28],
    [-22, -4],
    [4, 20],
    [26, 34],
    [38, HZ],
  ];
  for (const [z0, z1] of WALL_SEGS) {
    add(mb('wall', -1, box(-24, 0, z0, -22, 4, z1)));
    for (let z = z0 + 1; z + 1.5 <= z1 - 0.5; z += 4) add(mb('wall', -1, box(-24, 4, z, -22, 5.2, z + 1.5)));
  }
  add(mb('catwalk', -1, box(-22, 2.6, -HZ, -18, 3, HZ)));
  for (const [a0, a1] of [
    [8, 11],
    [-12, -9],
    [30, 33],
    [-32, -29],
  ])
    add(...stairs(-1, 'x', -18, 1, a0, a1, 6, 0.5, 0.8));
  // Flank corridors: a gap at each end of the wall (z ±34..38, outside the wall
  // turrets' field of fire) opens into a walled lane along the boundary that comes
  // out in the courtyard's back corners, 15 m short of the spawn tubes.
  for (const sz of [1, -1]) {
    add(mb('wall', -1, box(-18, 0, sz > 0 ? 33 : -34, 12, 3.5, sz > 0 ? 34 : -33)));
    add(mb('cover', -1, box(-4, 0, sz > 0 ? 37.5 : -40, -3, 1.2, sz > 0 ? 40 : -37.5)));
    add(mb('crate', -1, box(5, 0, sz > 0 ? 34 : -36.5, 7.5, 1.6, sz > 0 ? 36.5 : -34)));
  }

  // ---- Courtyard: the generator under a canopy, a blast wall on the gap side.
  const gen = box(6, 0, -2, 10, 3.2, 2);
  add(mb('generator', -1, gen));
  add(mb('cover', -1, box(0, 0, -4, 1.5, 2.6, 4)));
  add(mb('cover', -1, box(15, 0, -4, 16, 1.4, 4)));
  for (const [x, z] of [
    [1.5, -7],
    [13.5, -7],
    [1.5, 6],
    [13.5, 6],
  ])
    add(mb('pillar', -1, box(x, 0, z, x + 1, 6, z + 1)));
  add(mb('roof', -1, box(1, 6, -7.5, 15.5, 6.5, 7.5)));
  add(
    mb('crate', -1, box(-12, 0, 10, -9, 2.4, 13)),
    mb('crate', -1, box(-12, 0, -13, -9, 2.4, -10)),
    mb('tank', -1, box(18, 0, 22, 23, 6, 27)),
    mb('tank', -1, box(18, 0, -27, 23, 6, -22)),
    mb('crate', -1, box(4, 0, 16, 7, 1.6, 19)),
    mb('crate', -1, box(4, 0, -19, 7, 1.6, -16)),
    mb('crate', -1, box(23, 0, 8, 26, 2.2, 11)),
    mb('crate', -1, box(23, 0, -11, 26, 2.2, -8)),
    mb('cover', -1, box(-4, 0, 24, 0, 1.2, 25)),
    mb('cover', -1, box(-4, 0, -25, 0, 1.2, -24)),
  );

  // ---- The hall (x 30..62, z -18..18, 8 m), walled off from the rear corners.
  const H = 8;
  for (const [z0, z1] of [
    [-HZ, -13],
    [-9, -3],
    [3, 9],
    [13, 34],
    [38, HZ],
  ])
    add(mb('wall', -1, box(30, 0, z0, 31, H, z1)));
  // The service door (z 34..38) into the hall's north side yard: a shield gate
  // until the generator falls, then the attackers' way round to the power relay.
  add(mb('door', -1, box(30, 3.5, 34, 31, H, 38)));
  for (const [z0, z1] of [
    [-13, -9],
    [-3, 3],
    [9, 13],
  ])
    add(mb('door', -1, box(30, 3.5, z0, 31, H, z1)));
  add(mb('wall', -1, box(31, 0, 17, 62, H, 18)), mb('wall', -1, box(31, 0, -18, 62, H, -17)));
  for (const [z0, z1] of [
    [-17, -12],
    [-8, 8],
    [12, 17],
  ])
    add(mb('wall', -1, box(61, 0, z0, 62, H, z1)));
  add(mb('door', -1, box(61, 3.5, -12, 62, H, -8)), mb('door', -1, box(61, 3.5, 8, 62, H, 12)));
  add(mb('roof', -1, box(30, H, -18, 62, H + 0.5, 18)));
  // Console dais (1 m) with steps on three sides.
  add(mb('deck', -1, box(50, 0, -6, 58, 1, 6)));
  add(...stairs(-1, 'x', 50, -1, -3, 3, 2, 0.5, 0.8));
  add(...stairs(-1, 'z', 6, 1, 52, 56, 2, 0.5, 0.8));
  add(...stairs(-1, 'z', -6, -1, 52, 56, 2, 0.5, 0.8));
  const con = box(55, 1, -1.2, 56.2, 2.3, 1.2);
  add(mb('console', -1, con));
  // Galleries (4 m) along both long walls, stairs down into the middle of the hall.
  add(mb('catwalk', -1, box(31, 3.6, 12, 56, 4, 17)), mb('catwalk', -1, box(31, 3.6, -17, 56, 4, -12)));
  add(...stairs(-1, 'z', 12, -1, 42, 45, 8, 0.5, 0.8), ...stairs(-1, 'z', -12, 1, 42, 45, 8, 0.5, 0.8));
  add(mb('cover', -1, box(40, 4, 13, 41, 5.1, 15)), mb('cover', -1, box(40, 4, -15, 41, 5.1, -13)));
  for (const [x, z] of [
    [38, -7],
    [38, 6],
    [46, -7],
    [46, 6],
  ])
    add(mb('pillar', -1, box(x, 0, z, x + 1, H, z + 1)));
  add(mb('crate', -1, box(35, 0, -12, 37, 1.6, -10)), mb('crate', -1, box(35, 0, 10, 37, 1.6, 12)), mb('cover', -1, box(42, 0, -2, 43, 1.2, 2)));

  // ---- Base systems (assault.ts): spawn tubes and turrets, powered by the generator.
  // Courtyard tubes (stage 1) in the back corners, wall turrets (stage 1) in merlon gaps
  // on the walkway, gallery tubes and dais turrets (stage 2: only if the power's rebuilt).
  const tubeN = box(27, 0, 29, 29, 2.8, 31);
  const tubeS = box(27, 0, -31, 29, 2.8, -29);
  const tubeGN = box(54, 4, 14, 56, 6.8, 16);
  const tubeGS = box(54, 4, -16, 56, 6.8, -14);
  // Tall enough that the gun housing clears the parapet (wall top y 4): what shoots over it can be shot.
  const turWN = box(-22, 3, 10.75, -20.8, 5.2, 12.25);
  const turWS = box(-22, 3, -19.25, -20.8, 5.2, -17.75);
  const turDN = box(56.6, 1, 4, 57.8, 2.3, 5.2);
  const turDS = box(56.6, 1, -5.2, 57.8, 2.3, -4);
  for (const b of [tubeN, tubeS, tubeGN, tubeGS]) add(mb('tube', -1, b));
  for (const b of [turWN, turWS, turDN, turDS]) add(mb('turret', -1, b));
  // Stage 2 runs on a power relay in the north side yard, against the hall's outer wall:
  // reached through the service door (attackers) or round from the rear yard (defenders).
  const relay = box(44, 0, 18, 47, 2.4, 20.5);
  add(mb('relay', -1, relay));
  add(mb('crate', -1, box(36, 0, 30, 38.5, 1.8, 32.5)), mb('cover', -1, box(52, 0, 24, 56, 1.2, 25)));
  // The side yard is fenced off from the rear yard (the defenders' spawn) by a wall
  // with one defenders-only gate (z 28..32).
  add(mb('wall', -1, box(62, 0, 17, 63, 4, 28)), mb('wall', -1, box(62, 0, 32, 63, 4, HZ)), mb('door', -1, box(62, 3.5, 28, 63, 4, 32)));

  // ---- Rear yard (defenders' ground).
  add(
    mb('crate', -1, box(68, 0, -4, 71, 2.6, 4)),
    mb('tank', -1, box(80, 0, 22, 85, 7, 27)),
    mb('tank', -1, box(80, 0, -27, 85, 7, -22)),
    mb('crate', -1, box(66, 0, 26, 69, 2.2, 29)),
    mb('crate', -1, box(66, 0, -29, 69, 2.2, -26)),
    mb('crate', -1, box(46, 0, 28, 49, 1.6, 31)),
    mb('crate', -1, box(46, 0, -31, 49, 1.6, -28)),
  );

  const att = (x: number, z: number): SpawnPoint => ({ pos: { x, y: 0, z }, yaw: -Math.PI / 2 });
  const def = (x: number, y: number, z: number): SpawnPoint => ({ pos: { x, y, z }, yaw: Math.PI / 2 });
  const staging = [...[-12, -6, 0, 6, 12].flatMap((z) => [att(-106, z), att(-101, z)]), att(-98, 18), att(-98, -18)];
  // Stage 2: the attackers' forward spawn is round the fallen generator in the courtyard they just took, ~50 m from the console.
  const forward = [att(-3, -3), att(-3, 3), att(-3, -9), att(-3, 9), att(4, -10), att(4, 10), att(10, -10), att(10, 10), att(-6, -15), att(-6, 15)];
  const tubeNDef = [def(25.5, 0, 24), def(25.5, 0, 30), def(25.5, 0, 36), def(28, 0, 33.5)];
  const tubeSDef = [def(25.5, 0, -24), def(25.5, 0, -30), def(25.5, 0, -36), def(28, 0, -33.5)];
  const galNDef = [def(52, 4, 13.5), def(52, 4, 15.5), def(49, 4, 14.5)];
  const galSDef = [def(52, 4, -13.5), def(52, 4, -15.5), def(49, 4, -14.5)];
  const rearDef = [def(78, 0, -12), def(78, 0, -6), def(78, 0, 6), def(78, 0, 12), def(84, 0, -8), def(84, 0, 0), def(84, 0, 8), def(72, 0, 28), def(72, 0, -28), def(88, 0, 16), def(88, 0, -16)];

  const assault: AssaultDef = {
    stages: [
      {
        name: 'Courtyard',
        time: 345,
        objective: { kind: 'generator', name: 'Shield generator', box: gen, pos: { x: 8, y: 0, z: 3.5 } },
        attackSpawns: staging,
        // Fallback: with both courtyard tubes down, the defenders come from the rear yard.
        defendSpawns: rearDef,
      },
      {
        name: 'Control hall',
        time: 295,
        objective: { kind: 'console', name: 'Control console', box: con, pos: { x: 53.5, y: 1, z: 0 } },
        attackSpawns: forward,
        defendSpawns: rearDef,
      },
    ],
    gates: [
      { box: box(30, 0, -13, 31, 3.5, -9), opensAt: 1 },
      { box: box(30, 0, -3, 31, 3.5, 3), opensAt: 1 },
      { box: box(30, 0, 9, 31, 3.5, 13), opensAt: 1 },
      { box: box(30, 0, 34, 31, 3.5, 38), opensAt: 1 },
      // The back doors to the rear yard never open to attackers.
      { box: box(61, 0, -12, 62, 3.5, -8), opensAt: 99 },
      { box: box(61, 0, 8, 62, 3.5, 12), opensAt: 99 },
      { box: box(62, 0, 28, 63, 3.5, 32), opensAt: 99 },
    ],
    tubes: [
      { name: 'North tube', box: tubeN, spawns: tubeNDef, stages: [0] },
      { name: 'South tube', box: tubeS, spawns: tubeSDef, stages: [0] },
      { name: 'North gallery tube', box: tubeGN, spawns: galNDef, stages: [1] },
      { name: 'South gallery tube', box: tubeGS, spawns: galSDef, stages: [1] },
    ],
    turrets: [
      { name: 'North wall turret', box: turWN, stages: [0] },
      { name: 'South wall turret', box: turWS, stages: [0] },
      { name: 'North dais turret', box: turDN, stages: [1] },
      { name: 'South dais turret', box: turDS, stages: [1] },
    ],
    relays: [{ name: 'Power relay', box: relay, stages: [1] }],
  };

  const pickups: PickupDef[] = [];
  const pk = (kind: PickupKind, x: number, y: number, z: number, respawn: number) => pickups.push({ kind, pos: { x, y, z }, respawn });
  pk('ammo', -98, 0, 26, 15);
  pk('plating', -98, 0, -26, 20);
  pk('hydra', -56, 2.5, 34, 20);
  pk('health', -58, 2.5, 24, 15);
  pk('health', -70, 0, -18, 15);
  pk('ammo', -46, 0, 2, 15);
  pk('plating', -38, 0, -28, 20);
  pk('armour', -20.5, 3, 37, 25);
  pk('plating', -20.5, 3, -37, 20);
  pk('hydra', 0, 0, -20, 20);
  pk('health', 12, 0, 20, 15);
  pk('ammo', 20, 0, -12, 15);
  pk('plating', -6, 0, 14, 20);
  pk('shield', 44, 4, -15, 45);
  pk('armour', 44, 4, 15, 25);
  pk('ammo', 38, 0, -11, 15);
  pk('ammo', 76, 0, 18, 15);
  pk('health', 76, 0, -18, 15);
  pk('plating', 74, 0, 0, 20);
  pk('rail', 1, 0, 29, 30);
  pk('mortar', -47, 0, -21, 25);
  pk('overload', -71, 2.5, 29, 25);
  pk('haze', -31, 0, 9, 25);
  pk('shard', -81, 0, -11, 20);
  pk('shard', 29, 0, -35, 20);
  pk('mine', 59, 0, -31, 30);

  const lamps: V3[] = [
    { x: -100, y: 8, z: 0 },
    { x: -60, y: 9, z: 0 },
    { x: -30, y: 9, z: 22 },
    { x: -30, y: 9, z: -22 },
    { x: 8, y: 5.5, z: 0 },
    { x: 46, y: 7, z: 0 },
    { x: 76, y: 9, z: 0 },
  ];
  return {
    id: 'deepcut',
    name: 'Deepcut Station',
    boxes,
    spawns: [
      [...staging, ...forward],
      [...tubeNDef, ...tubeSDef, ...galNDef, ...galSDef, ...rearDef],
    ],
    pads: [],
    pickups,
    killY: -20,
    roamX: 60,
    lamps,
    teamSize: 8,
    scoreLimit: 2,
    assault,
  };
}

/**
 * "Firing Range": the practice map (practice.ts), 104 x 170 m, not a match map
 * (not in MAPS). +z is behind the firing line, the targets are downrange (-z).
 *
 * - Target lanes (middle, x ±22): a firing line with a bench at z 38; dummy
 *   posts at 10, 20, 35, 50, 75 and 100 m, staggered so none hides another;
 *   distance boards down both sides.
 * - Kill house (west, x -52..-28): three open-topped rooms joined by doors,
 *   with crates and half walls to clear with the blade, Scatter or SMG.
 * - Movement course (east, x 28..50): slalom, crate climb, a gap jump at 3 m,
 *   a jump pad up a 7 m tower, then a sprint to the finish.
 * - Duel arena (north, behind the 8 m backstop at z -72): pillars, crates and a
 *   central platform; bots spawn at its far end.
 */
export function firingRange(): GameMap {
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  add(mb('floor', -1, box(-52, -1, -118, 52, 0, 52)));
  add(
    mb('wall', -1, box(-53, 0, -119, -52, 12, 53)),
    mb('wall', -1, box(52, 0, -119, 53, 12, 53)),
    mb('wall', -1, box(-53, 0, -119, 53, 12, -118)),
    mb('wall', -1, box(-53, 0, 52, 53, 12, 53)),
  );

  // ---- Target lanes. Firing line at z 40, bench (jumpable) with a gap in the middle.
  const LINE = 40;
  add(mb('cover', 0, box(-20, 0, 37.5, -2, 1.1, 38.5)), mb('cover', 0, box(2, 0, 37.5, 20, 1.1, 38.5)));
  const lanePosts: PracticePost[] = [];
  const markers: { pos: V3; text: string }[] = [];
  for (const [d, x] of [
    [10, -4],
    [20, 5],
    [35, -7],
    [50, 10],
    [75, -12],
    [100, 3],
  ]) {
    const z = LINE - d;
    lanePosts.push({ pos: { x, y: 0, z }, label: `${d} m`, sway: 4 });
    // Distance boards: a post each side of the lanes.
    for (const sx of [-1, 1]) {
      add(mb('pillar', -1, box(sx * 22.5 - 0.4, 0, z - 0.4, sx * 22.5 + 0.4, 1.6, z + 0.4)));
      markers.push({ pos: { x: sx * 22.5, y: 2.2, z }, text: `${d} m` });
    }
  }

  // ---- Kill house (west): the outer wall is its west side. Walls 3.5 m, open top.
  const KH = 3.5;
  add(mb('wall', -1, box(-52, 0, -26.5, -28, KH, -26)), mb('wall', -1, box(-52, 0, 26, -28, KH, 26.5)));
  // East wall with a door into each room.
  for (const [z0, z1] of [
    [-26.5, -18.2],
    [-15.8, -1.2],
    [1.2, 15.8],
    [18.2, 26.5],
  ])
    add(mb('wall', -1, box(-28.5, 0, z0, -28, KH, z1)));
  // Room dividers, each with a door.
  for (const z of [-9, 9]) add(mb('wall', -1, box(-52, 0, z - 0.25, -42, KH, z + 0.25)), mb('wall', -1, box(-39.6, 0, z - 0.25, -28.5, KH, z + 0.25)));
  add(
    // North room.
    mb('crate', -1, box(-47, 0, -23, -45, 1.0, -21)),
    mb('cover', -1, box(-36, 0, -21, -35, 1.6, -15)),
    mb('pillar', -1, box(-48, 0, -15, -47, KH, -14)),
    // Middle room.
    mb('crate', -1, box(-47, 0, -4, -45, 1.2, -2)),
    mb('crate', -1, box(-35, 0, 2, -33, 2.2, 4)),
    mb('cover', -1, box(-41, 0, -1, -40, 1.6, 4)),
    // South room.
    mb('crate', -1, box(-48, 0, 15, -46, 2.2, 17)),
    mb('cover', -1, box(-38, 0, 18, -32, 1.6, 19)),
    mb('crate', -1, box(-34, 0, 11, -32, 1.0, 13)),
  );
  const cqbPosts: PracticePost[] = [
    { pos: { x: -44, y: 0, z: -18 }, label: 'North A', sway: 2 },
    { pos: { x: -32, y: 0, z: -23 }, label: 'North B', sway: 2 },
    { pos: { x: -49, y: 0, z: 5 }, label: 'Middle A', sway: 2 },
    { pos: { x: -37, y: 0, z: -5 }, label: 'Middle B', sway: 2 },
    { pos: { x: -31, y: 0, z: 7 }, label: 'Middle C', sway: 1.5 },
    { pos: { x: -43, y: 0, z: 21 }, label: 'South A', sway: 2 },
    { pos: { x: -35, y: 0, z: 14 }, label: 'South B', sway: 2 },
    { pos: { x: -49, y: 0, z: 12 }, label: 'South C', sway: 1.5 },
  ];

  // ---- Movement course (east), run from z 36 north to z -64.
  // Slalom pillars.
  for (const [x, z] of [
    [33, 24],
    [43, 18],
    [33, 12],
    [43, 6],
  ])
    add(mb('pillar', -1, box(x - 0.5, 0, z - 0.5, x + 0.5, 4, z + 0.5)));
  // Crate climb: 1 m, 2 m, then a 3 m deck, a 4 m gap and a second deck.
  add(
    mb('crate', -1, box(36, 0, -6, 42, 1.0, -2)),
    mb('crate', -1, box(36, 0, -10, 42, 2.0, -6)),
    mb('deck', -1, box(34, 0, -18, 44, 3, -10)),
    mb('deck', -1, box(34, 0, -26, 44, 3, -22)),
  );
  // Jump pad up the 7 m tower.
  const pads: JumpPad[] = [{ zone: box(37, -0.1, -35, 41, 0.3, -31), launch: { x: 0, y: 18.5, z: -10 } }];
  add(mb('tower', -1, box(34, 0, -50, 44, 7, -42)));
  const course = {
    start: { pos: { x: 39, y: 0, z: 41 }, yaw: 0 },
    startZone: box(30, -0.5, 38, 48, 3, 44),
    checkpoints: [
      { name: 'Slalom', zone: box(28, -0.5, 0, 50, 4, 2) },
      { name: 'Gap jump', zone: box(34, 2.5, -26, 44, 6, -22) },
      { name: 'Tower', zone: box(34, 6.5, -50, 44, 10, -42) },
    ],
    finish: box(28, -0.5, -66, 50, 4, -60),
  };

  // ---- Duel arena (north), behind an 8 m backstop with a door at each end.
  add(mb('wall', -1, box(-52, 0, -74, -48, 8, -72)), mb('wall', -1, box(-44, 0, -74, 44, 8, -72)), mb('wall', -1, box(48, 0, -74, 52, 8, -72)));
  add(mb('tower', -1, box(-6, 0, -102, 6, 3, -90)));
  add(...stairs(-1, 'z', -90, 1, -2, 2, 6, 0.5, 0.8), ...stairs(-1, 'z', -102, -1, -2, 2, 6, 0.5, 0.8));
  for (const sx of [-1, 1]) {
    add(
      mb('pillar', -1, box(sx * 18 - 1, 0, -97, sx * 18 + 1, 6, -95)),
      mb('pillar', -1, box(sx * 30 - 1, 0, -85, sx * 30 + 1, 6, -83)),
      mb('pillar', -1, box(sx * 30 - 1, 0, -109, sx * 30 + 1, 6, -107)),
      mb('crate', -1, box(sx * 12 - 1.2, 0, -83.2, sx * 12 + 1.2, 1.2, -80.8)),
      mb('crate', -1, box(sx * 12 - 1.2, 0, -111.2, sx * 12 + 1.2, 2.2, -108.8)),
      mb('cover', -1, box(sx * 41 - 0.5, 0, -99, sx * 41 + 0.5, 1.6, -93)),
    );
  }
  add(mb('hauler', -1, box(-27, 0, -89, -17, 2.5, -87)), mb('hauler', -1, box(17, 0, -105, 27, 2.5, -103)));
  const pickups: PickupDef[] = [
    { kind: 'armour', pos: { x: 0, y: 3, z: -96 }, respawn: 25 },
    { kind: 'health', pos: { x: -24, y: 0, z: -90 }, respawn: 15 },
    { kind: 'health', pos: { x: 24, y: 0, z: -90 }, respawn: 15 },
    { kind: 'plating', pos: { x: -36, y: 0, z: -112 }, respawn: 20 },
    { kind: 'plating', pos: { x: 36, y: 0, z: -112 }, respawn: 20 },
  ];

  const facing = (yaw: number) => (p: V3): SpawnPoint => ({ pos: p, yaw });
  const spawns: SpawnPoint[][] = [
    [{ x: 0, y: 0, z: 44 }, { x: -6, y: 0, z: 46 }, { x: 6, y: 0, z: 46 }].map(facing(0)),
    // Duel bots: the far end of the arena, facing the door (+z).
    [
      { x: -30, y: 0, z: -114 },
      { x: 0, y: 0, z: -114 },
      { x: 30, y: 0, z: -114 },
      { x: -44, y: 0, z: -104 },
      { x: 44, y: 0, z: -104 },
    ].map(facing(Math.PI)),
  ];
  const lamps: V3[] = [
    { x: 0, y: 9, z: 30 },
    { x: 0, y: 9, z: -10 },
    { x: 0, y: 9, z: -50 },
    { x: -40, y: 9, z: 0 },
    { x: 39, y: 9, z: 10 },
    { x: 39, y: 9, z: -40 },
    { x: -25, y: 9, z: -96 },
    { x: 25, y: 9, z: -96 },
  ];
  const practice: PracticeDef = {
    lanes: { start: { pos: { x: 0, y: 0, z: 40 }, yaw: 0 }, line: { x: 0, y: 0, z: LINE }, posts: lanePosts },
    cqb: { start: { pos: { x: -24, y: 0, z: 0 }, yaw: Math.PI / 2 }, posts: cqbPosts },
    duel: { start: { pos: { x: 0, y: 0, z: -77 }, yaw: 0 } },
    course,
    free: { start: { pos: { x: 0, y: 0, z: 46 }, yaw: 0 } },
    markers,
  };
  return { id: 'range', name: 'Firing Range', boxes, spawns, pads, pickups, killY: -20, roamX: 40, lamps, teamSize: 8, scoreLimit: 1e9, practice };
}

/** Lightweight metadata for built-in maps so menus don't have to construct every map (and Basin's terrain) on boot. */
export const MAP_META: Record<string, { name: string; assault?: boolean }> = {
  terminal: { name: 'Ore Terminal' },
  yard: { name: 'Refinery Yard' },
  deepcut: { name: 'Deepcut Station', assault: true },
  smelter: { name: 'Smelter Nine' },
  railhead: { name: 'Railhead' },
  basin: { name: 'Tailings Basin' },
};

/** Every arena by id (the ?map= query value). The first is the default. */
export const MAPS: Record<string, () => GameMap> = {
  terminal: oreTerminal,
  yard: refineryYard,
  deepcut: deepcutStation,
  smelter: smelterNine,
  railhead: railhead,
  basin: tailingsBasin,
};
export const DEFAULT_MAP = 'terminal';

/** Practice maps (practice.ts): built like arenas, but never listed with them (map picker, lab, editor). */
export const PRACTICE_MAPS: Record<string, () => GameMap> = {
  range: firingRange,
};

/**
 * Add (or replace) a map at runtime, e.g. a custom map from the map designer
 * (ids "custom:<name>"). Call `forgetMap(id)` in match.ts after replacing one
 * so its cached nav graph is rebuilt.
 */
export function registerMap(id: string, make: () => GameMap): void {
  MAPS[id] = make;
}

/** Build a map by id; unknown or missing ids give the default. */
export function makeMap(id?: string | null): GameMap {
  return (MAPS[id ?? DEFAULT_MAP] ?? MAPS[DEFAULT_MAP])();
}
