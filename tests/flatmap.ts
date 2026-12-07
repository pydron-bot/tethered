// A flat test floor (plus optional blocks), so feel and weapon tests don't depend
// on the arena's layout.
import type { GameMap, MapBox } from '../src/sim/map.ts';
import { box, type Box } from '../src/sim/math.ts';

export function flatMap(...blocks: Box[]): GameMap {
  const boxes: MapBox[] = [{ ...box(-60, -1, -60, 60, 0, 60), kind: 'floor', team: -1 }];
  for (const b of blocks) boxes.push({ ...b, kind: 'crate', team: -1 });
  return {
    name: 'test',
    boxes,
    spawns: [[{ pos: { x: -30, y: 0, z: 0 }, yaw: -Math.PI / 2 }], [{ pos: { x: 30, y: 0, z: 0 }, yaw: Math.PI / 2 }]],
    pads: [],
    pickups: [],
    killY: -20,
  };
}
