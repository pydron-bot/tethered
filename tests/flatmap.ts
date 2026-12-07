// A flat test floor (plus optional blocks), so feel, weapon and bot tests don't
// depend on the arena's layout.
import type { GameMap, MapBox } from '../src/sim/map.ts';
import { box, type Box } from '../src/sim/math.ts';

export function flatMap(...blocks: Box[]): GameMap {
  return walledFlat(60, false, ...blocks);
}

/** A square floor of half-size `half`, optionally walled in (small enough for a quick nav build). */
export function walledFlat(half: number, walls: boolean, ...blocks: Box[]): GameMap {
  const boxes: MapBox[] = [{ ...box(-half, -1, -half, half, 0, half), kind: 'floor', team: -1 }];
  if (walls) {
    boxes.push({ ...box(-half - 1, 0, -half - 1, half + 1, 4, -half), kind: 'wall', team: -1 });
    boxes.push({ ...box(-half - 1, 0, half, half + 1, 4, half + 1), kind: 'wall', team: -1 });
    boxes.push({ ...box(-half - 1, 0, -half, -half, 4, half), kind: 'wall', team: -1 });
    boxes.push({ ...box(half, 0, -half, half + 1, 4, half), kind: 'wall', team: -1 });
  }
  for (const b of blocks) boxes.push({ ...b, kind: 'crate', team: -1 });
  const sx = half / 2;
  return {
    id: 'test',
    name: 'test',
    boxes,
    spawns: [[{ pos: { x: -sx, y: 0, z: 0 }, yaw: -Math.PI / 2 }], [{ pos: { x: sx, y: 0, z: 0 }, yaw: Math.PI / 2 }]],
    pads: [],
    pickups: [],
    killY: -20,
    roamX: sx,
    lamps: [],
    teamSize: 4,
    scoreLimit: 80,
  };
}
