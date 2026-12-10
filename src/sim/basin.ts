// "Tailings Basin" (8v8): the first open-ground map. 320 x 200 m of heightfield
// terrain (terrain.ts) in a mining valley, mirrored in x. Built for infantry
// now and for vehicles next (the haul road and the base gates are wide enough).
//
// - Bases (x ±126..154) on raised plateaus: a spawn deck, low perimeter walls
//   with a wide gate, yard crates.
// - The Rise (centre): a hill with the relay outpost on its flat top, the
//   overshield inside its walls and the Arc Mortar beside the mast.
// - Pump stations (x ±72, z 30): small roofed bunkers, armour inside.
// - The ridge (north, z ~78): high ground along the whole valley with a pass in
//   the middle; Rail Rifles up top on each side.
// - The cut (south): a dry canyon winding across the valley, 5-6 m deep: a
//   covered route between the bases, a Hydra at its bottom on each side.
// - Rock outcrops everywhere for cover between the landmarks.

import { stairs, mb, mx, type GameMap, type MapBox, type PickupDef, type PickupKind, type SpawnPoint } from './map.ts';
import { box, type V3 } from './math.ts';
import { Rng } from './rng.ts';
import type { VehiclePad } from './vehicles.ts';
import { fbm, heightAt, rectFalloff, sampleTerrain, type Terrain } from './terrain.ts';

const HX = 160;
const HZ = 100;

/** The cut's centre line (z at x); symmetric in x. */
const cutZ = (x: number) => -52 + 10 * Math.cos(x / 32);

/** Flat pads: [cx, cz, half x, half z, height, blend]. Mirrored in x. */
const PADS: [number, number, number, number, number, number][] = [
  [140, 0, 15, 27, 7, 22], // base plateau
  [0, 0, 11, 11, 9, 14], // the Rise
  [72, 30, 8, 7, 3, 12], // pump station
];

function groundFn(): (x: number, z: number) => number {
  const n = fbm(11, 55, 4);
  const fine = fbm(23, 14, 2);
  return (x, z) => {
    // Symmetric in x without a crease: average the noise with its mirror.
    let h = 1.5 + 2.6 * (n(x, z) + n(-x, z)) + 0.35 * (fine(x, z) + fine(-x, z));
    const ax = Math.abs(x);
    // The ridge along the north, low at the pass in the middle.
    const ridge = 13 * Math.exp(-(((z - 78) / 12) ** 2)) * (1 - 0.8 * Math.exp(-((x / 16) ** 2)));
    h += ridge;
    // Rims: the valley walls rise beyond the map edges.
    const rim = (u: number) => Math.max(0, Math.min(1, u)) ** 2;
    h += 7 * rim((z - 88) / 12) + 6 * rim((-z - 86) / 14) + 9 * rim((ax - 150) / 10);
    // The Rise.
    h += 7.5 * Math.exp(-((x * x + z * z) / (32 * 32)));
    // The cut: a channel 5-6 m deep, fading out before the base plateaus.
    const fade = 1 - Math.max(0, Math.min(1, (ax - 100) / 20));
    h -= 6 * fade * Math.exp(-(((z - cutZ(x)) / 6.5) ** 2));
    // Flat pads for the structures.
    for (const [cx, cz, hx, hz, ph, bl] of PADS) {
      for (const sx of cx === 0 ? [0] : [cx, -cx]) {
        const f = rectFalloff(x, z, sx, cz, hx, hz, bl);
        h = ph + (h - ph) * f;
      }
    }
    return h;
  };
}

export function tailingsBasin(): GameMap {
  const terrain: Terrain = sampleTerrain(-HX, -HZ, HX, HZ, 4, groundFn());
  const H = (x: number, z: number) => heightAt(terrain, x, z);
  const boxes: MapBox[] = [];
  const add = (...bs: MapBox[]) => boxes.push(...bs);
  const both = (...bs: MapBox[]) => {
    for (const b of bs) add(b, mx(b));
  };
  // Boundary walls (tall: the rims rise up to them).
  const WALL = 30;
  add(
    mb('wall', -1, box(-HX - 1, -10, -HZ - 1, -HX, WALL, HZ + 1)),
    mb('wall', -1, box(HX, -10, -HZ - 1, HX + 1, WALL, HZ + 1)),
    mb('wall', -1, box(-HX - 1, -10, -HZ - 1, HX + 1, WALL, -HZ)),
    mb('wall', -1, box(-HX - 1, -10, HZ, HX + 1, WALL, HZ + 1)),
  );

  // ---- Bases (Company at +x): plateau at 7 m.
  const B = 7;
  both(mb('deck', 1, box(142, B - 1, -12, 154, B + 3, 12)));
  both(...stairs(1, 'x', 142, -1, -2, 2, 6, 0.5, 0.8, B));
  both(...stairs(1, 'z', 12, 1, 145, 148, 6, 0.5, 0.8, B));
  both(...stairs(1, 'z', -12, -1, 145, 148, 6, 0.5, 0.8, B));
  both(mb('cover', 1, box(142.4, B + 3, -8, 143.4, B + 4.2, -4)), mb('cover', 1, box(142.4, B + 3, 4, 143.4, B + 4.2, 8)));
  // Perimeter wall at x 128 with a wide gate in the middle (z -7..7), and along the sides.
  both(
    mb('wall', 1, box(127, B - 1, -27, 128, B + 3, -7)),
    mb('wall', 1, box(127, B - 1, 7, 128, B + 3, 27)),
    mb('wall', 1, box(127, B - 1, 26, 140, B + 3, 27)),
    mb('wall', 1, box(127, B - 1, -27, 140, B + 3, -26)),
  );
  both(
    mb('crate', -1, box(132, B, 15, 135, B + 2.6, 18)),
    mb('crate', -1, box(150, B, 18, 153, B + 1.4, 21)),
    mb('crate', -1, box(132, B, -18, 135, B + 2.6, -15)),
    mb('crate', -1, box(150, B, -21, 153, B + 1.4, -18)),
    mb('cover', -1, box(133, B, -3, 134, B + 1.2, 3)),
  );

  // ---- The Rise: relay outpost on the hilltop (9 m).
  const R = 9;
  add(mb('pillar', -1, box(-1.5, R - 0.5, -1.5, 1.5, R + 16, 1.5))); // the relay mast
  for (const sz of [1, -1]) {
    // Corner walls (L shapes) with openings on every side.
    both(mb('wall', -1, box(4, R - 0.5, 8 * sz - (sz > 0 ? 0 : 1), 10, R + 2.6, 8 * sz + (sz > 0 ? 1 : 0))));
    both(mb('wall', -1, box(9, R - 0.5, sz > 0 ? 3 : -9, 10, R + 2.6, sz > 0 ? 9 : -3)));
  }
  both(mb('crate', -1, box(4, R, -1.5, 6, R + 1.3, 1.5)));

  // ---- Pump stations (x ±72, z 30, 3 m): roof on pillars, back wall, pumps.
  const P = 3;
  both(
    mb('roof', -1, box(66, P + 3.6, 25, 78, P + 4.1, 35)),
    mb('pillar', -1, box(66, P - 0.5, 25, 67, P + 3.6, 26)),
    mb('pillar', -1, box(77, P - 0.5, 25, 78, P + 3.6, 26)),
    mb('pillar', -1, box(66, P - 0.5, 34, 67, P + 3.6, 35)),
    mb('pillar', -1, box(77, P - 0.5, 34, 78, P + 3.6, 35)),
    mb('wall', -1, box(67, P - 0.5, 34, 77, P + 3.6, 35)),
    mb('tank', -1, box(73, P, 30, 76, P + 2.4, 33)),
    mb('cover', -1, box(68, P, 27, 71, P + 1.1, 28)),
  );

  const pickups: PickupDef[] = [
    { kind: 'shield', pos: { x: 0, y: R, z: 5 }, respawn: 45 },
    { kind: 'mortar', pos: { x: 0, y: R, z: -5 }, respawn: 25 },
  ];
  const at = (x: number, z: number): V3 => ({ x, y: H(x, z), z });
  const pick = (kind: PickupKind, p: V3, respawn: number) => {
    pickups.push({ kind, pos: p, respawn }, { kind, pos: { ...p, x: -p.x }, respawn });
  };
  pick('armour', { x: 72, y: P, z: 31 }, 25); // pump station
  pick('plating', { x: 148, y: B + 3, z: 0 }, 20); // base deck
  pick('plating', at(40, 14), 20);
  pick('plating', at(100, -30), 20);
  pick('rail', at(40, 77), 35); // up on the ridge
  pick('hydra', at(46, cutZ(46)), 22); // down in the cut
  pick('health', at(26, -20), 15);
  pick('health', at(58, 58), 15);
  pick('health', at(90, -60), 15);
  pick('health', at(110, 40), 15);
  pick('ammo', at(118, -12), 15);
  pick('ammo', at(84, 12), 15);
  pick('ammo', at(28, 46), 15);
  pick('ammo', at(70, cutZ(70)), 15);
  pick('ammo', at(46, -28), 15);
  pick('shard', at(60, -24), 20);
  pick('overload', at(20, -38), 25);
  pick('haze', at(96, 66), 25);
  pick('mine', at(116, 20), 30);

  // ---- Rock outcrops: seeded, mirrored, kept off the pads, the pickups and the cut's floor.
  // Each is a main block with one or two lower shoulders, so it reads as a lump
  // of rock (and gives a step to climb) rather than a crate.
  const rng = new Rng(907);
  const placed: { x: number; z: number; r: number }[] = [];
  const rock = (x: number, z: number, w: number, d: number, tall: number) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const [px, pz] of [[x - w, z - d], [x + w, z - d], [x - w, z + d], [x + w, z + d], [x, z]]) {
      lo = Math.min(lo, H(px, pz));
      hi = Math.max(hi, H(px, pz));
    }
    both(mb('rock', -1, box(x - w, lo - 1, z - d, x + w, hi + tall, z + d)));
  };
  for (let i = 0; i < 400 && placed.length < 26; i++) {
    const x = rng.range(14, 122);
    const z = rng.range(-92, 88);
    const r = rng.range(1.6, 3.6);
    const nearPad = PADS.some(([cx, cz, hx, hz]) => Math.abs(x - cx) < hx + r + 5 && Math.abs(z - cz) < hz + r + 5);
    const nearPickup = pickups.some((p) => Math.hypot(Math.abs(p.pos.x) - x, p.pos.z - z) < r * 1.5 + 6);
    if (nearPad || nearPickup || Math.abs(z - cutZ(x)) < 5 || placed.some((p) => Math.hypot(p.x - x, p.z - z) < p.r + r + 12)) continue;
    placed.push({ x, z, r });
    const w = r * rng.range(0.7, 1.3);
    const d = r * rng.range(0.7, 1.3);
    const tall = rng.range(1.6, 4.2);
    rock(x, z, w, d, tall);
    const shoulders = 1 + (rng.next() < 0.5 ? 1 : 0);
    for (let k = 0; k < shoulders; k++) {
      const a = rng.range(0, Math.PI * 2);
      rock(x + Math.cos(a) * w * 0.9, z + Math.sin(a) * d * 0.9, w * rng.range(0.45, 0.7), d * rng.range(0.45, 0.7), tall * rng.range(0.35, 0.6));
    }
  }

  const companySpawns: V3[] = [
    { x: 148, y: B + 3, z: -8 },
    { x: 148, y: B + 3, z: 0 },
    { x: 148, y: B + 3, z: 8 },
    { x: 152, y: B + 3, z: -4 },
    { x: 152, y: B + 3, z: 4 },
    { x: 138, y: B, z: 20 },
    { x: 146, y: B, z: 22 },
    { x: 138, y: B, z: -20 },
    { x: 146, y: B, z: -22 },
    { x: 136, y: B, z: 8 },
    { x: 136, y: B, z: -8 },
  ];
  const spawns: SpawnPoint[][] = [
    companySpawns.map((p) => ({ pos: { x: -p.x, y: p.y, z: p.z }, yaw: -Math.PI / 2 })),
    companySpawns.map((p) => ({ pos: { ...p }, yaw: Math.PI / 2 })),
  ];
  const lamps: V3[] = [
    { x: 0, y: R + 8, z: 0 },
    { x: -72, y: P + 6, z: 30 },
    { x: 72, y: P + 6, z: 30 },
    { x: -136, y: B + 8, z: 0 },
    { x: 136, y: B + 8, z: 0 },
  ];
  // Runner bikes: four per side lined up along the inside of the yard wall, off the
  // spawn points, noses towards the gate.
  const vehicles: VehiclePad[] = [];
  for (const z of [-21, -11, 11, 21]) {
    const yaw = z > 0 ? 0 : Math.PI; // facing -z / +z: towards the gate at z 0
    vehicles.push({ kind: 'bike', team: 1, pos: { x: 130.5, y: B, z }, yaw });
    vehicles.push({ kind: 'bike', team: 0, pos: { x: -130.5, y: B, z }, yaw });
  }
  // A Bastion APC per side, parked deep in the yard on the gate's lane (south of the
  // cover slab), nose to the gate.
  vehicles.push({ kind: 'apc', team: 1, pos: { x: 138.5, y: B, z: -5 }, yaw: Math.PI / 2 });
  vehicles.push({ kind: 'apc', team: 0, pos: { x: -138.5, y: B, z: -5 }, yaw: -Math.PI / 2 });

  return { id: 'basin', name: 'Tailings Basin', boxes, spawns, pads: [], pickups, killY: -30, roamX: 110, lamps, teamSize: 8, scoreLimit: 100, terrain, vehicles };
}
