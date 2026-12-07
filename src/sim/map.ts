// Arenas. Everything is axis-aligned boxes so collision, line of sight and bot
// navigation stay simple. Union (team 0) holds the -x end, the Company (team 1)
// the +x end; every layout is mirrored in x so neither side has an advantage.
//
// - "Ore Terminal" (default, 8v8): 128 x 84 m colony freight terminal with three
//   lanes and upper routes.
// - "Refinery Yard" (?map=yard, the original 4v4 prototype arena): 72 x 44 m.

import { box, type Box, type V3 } from './math.ts';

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
  | 'door';

export interface MapBox extends Box {
  kind: BoxKind;
  /** Which side's colours to dress it in (-1 neutral). */
  team: number;
}

export type PickupKind = 'health' | 'armour' | 'plating' | 'shield' | 'hydra' | 'ammo';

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
}

function mb(kind: BoxKind, team: number, b: Box): MapBox {
  return { ...b, kind, team };
}

/** Mirror in x (the other team's half). */
function mx(b: MapBox): MapBox {
  return mb(b.kind, b.team < 0 ? -1 : 1 - b.team, box(-b.max.x, b.min.y, b.min.z, -b.min.x, b.max.y, b.max.z));
}
function mz(b: MapBox): MapBox {
  return mb(b.kind, b.team, box(b.min.x, b.min.y, -b.max.z, b.max.x, b.max.y, -b.min.z));
}

/**
 * Stairs climbing from height 0 to `steps * rise`. Each step is a solid block
 * running up to the top edge (blocks overlap; collision doesn't care).
 * `x0..x1` / `z0..z1` is the footprint across; the stairs run along `axis`
 * from `start` (top edge) in direction `dir` (where the bottom step ends).
 */
function stairs(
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
  return { id: 'yard', name: 'Refinery Yard', boxes, spawns, pads, pickups, killY: -20, roamX: 22, lamps, teamSize: 4, scoreLimit: 120 };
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
  return { id: 'terminal', name: 'Ore Terminal', boxes, spawns, pads, pickups, killY: -20, roamX: 40, lamps, teamSize: 8, scoreLimit: 160 };
}

/** Every arena by id (the ?map= query value). The first is the default. */
export const MAPS: Record<string, () => GameMap> = {
  terminal: oreTerminal,
  yard: refineryYard,
};
export const DEFAULT_MAP = 'terminal';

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
