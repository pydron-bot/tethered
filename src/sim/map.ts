// Grey-box arena for the prototype: "Refinery Yard". Everything is axis-aligned
// boxes so collision, line of sight and bot navigation stay simple.
// Union (team 0) holds the -x end, the Company (team 1) the +x end; the layout
// is mirrored in x so neither side has an advantage.

import { box, type Box, type V3 } from './math.ts';

export type BoxKind = 'floor' | 'wall' | 'deck' | 'step' | 'tower' | 'catwalk' | 'crate' | 'pillar' | 'cover';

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
  name: string;
  boxes: MapBox[];
  spawns: SpawnPoint[][];
  pads: JumpPad[];
  pickups: PickupDef[];
  /** Below this a frame is lost (falls out of the world). */
  killY: number;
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
): MapBox[] {
  const out: MapBox[] = [];
  for (let i = 1; i <= steps; i++) {
    const h = rise * i;
    const far = start + dir * run * (steps + 1 - i);
    if (axis === 'x') out.push(mb('step', team, box(start, 0, a0, far, h, a1)));
    else out.push(mb('step', team, box(a0, 0, start, a1, h, far)));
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

  return { name: 'Refinery Yard', boxes, spawns, pads, pickups, killY: -20 };
}
