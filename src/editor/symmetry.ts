// Mirror transforms and symmetry checks for maps (pure; no DOM).
//
// Mirroring in x swaps the two halves of the arena, so team colours and team
// spawns swap too (like mx() in src/sim/map.ts). Mirroring in z keeps teams.
// A spawn's yaw follows its look direction (-sin yaw, -cos yaw): an x mirror
// gives -yaw, a z mirror gives PI - yaw.

import type { GameMap, JumpPad, MapBox, PickupDef } from '../sim/map.ts';
import type { Box, V3 } from '../sim/math.ts';

export interface Flip {
  x: boolean;
  z: boolean;
}

export const NO_FLIP: Flip = { x: false, z: false };

export function wrapAngle(a: number): number {
  let r = Math.atan2(Math.sin(a), Math.cos(a));
  if (r <= -Math.PI + 1e-9) r = Math.PI;
  return r === 0 ? 0 : r;
}

export function flipPoint(p: V3, f: Flip): V3 {
  return { x: f.x ? -p.x || 0 : p.x, y: p.y, z: f.z ? -p.z || 0 : p.z };
}

export function flipBox<T extends Box>(b: T, f: Flip): T {
  return {
    ...b,
    min: { x: f.x ? -b.max.x || 0 : b.min.x, y: b.min.y, z: f.z ? -b.max.z || 0 : b.min.z },
    max: { x: f.x ? -b.min.x || 0 : b.max.x, y: b.max.y, z: f.z ? -b.min.z || 0 : b.max.z },
  };
}

export function flipTeam(team: number, f: Flip): number {
  return f.x && team >= 0 ? 1 - team : team;
}

export function flipYaw(yaw: number, f: Flip): number {
  let y = yaw;
  if (f.x) y = -y;
  if (f.z) y = Math.PI - y;
  return wrapAngle(y);
}

export function flipMapBox(b: MapBox, f: Flip): MapBox {
  return { ...flipBox(b, f), kind: b.kind, team: flipTeam(b.team, f) };
}

export function flipPad(p: JumpPad, f: Flip): JumpPad {
  return { zone: flipBox(p.zone, f), launch: flipPoint(p.launch, f) };
}

export function flipPickup(p: PickupDef, f: Flip): PickupDef {
  return { kind: p.kind, pos: flipPoint(p.pos, f), respawn: p.respawn };
}

// ---------------------------------------------------------------- keys

const k = (n: number) => (Math.round(n * 100) / 100).toFixed(2).replace('-0.00', '0.00');
export const pointKey = (p: V3) => `${k(p.x)},${k(p.y)},${k(p.z)}`;
export const boxKey = (b: MapBox) => `${b.kind}|${b.team}|${pointKey(b.min)}|${pointKey(b.max)}`;
export const padKey = (p: JumpPad) => `${pointKey(p.zone.min)}|${pointKey(p.zone.max)}|${pointKey(p.launch)}`;
export const pickupKey = (p: PickupDef) => `${p.kind}|${pointKey(p.pos)}|${k(p.respawn)}`;
export const spawnKey = (team: number, pos: V3, yaw: number) => `${team}|${pointKey(pos)}|${k(Math.sin(yaw))},${k(Math.cos(yaw))}`;

/**
 * Pair every item with its mirror image. Returns, per item, the index of its
 * twin (itself if it is its own mirror image) or -1 if it has none.
 */
export function pairUp<T>(items: T[], key: (t: T) => string, flip: (t: T) => T): number[] {
  const byKey = new Map<string, number[]>();
  items.forEach((t, i) => {
    const kk = key(t);
    const l = byKey.get(kk);
    if (l) l.push(i);
    else byKey.set(kk, [i]);
  });
  const twin = new Array<number>(items.length).fill(-1);
  for (let i = 0; i < items.length; i++) {
    if (twin[i] >= 0) continue;
    const mk = key(flip(items[i]));
    if (mk === key(items[i])) {
      twin[i] = i;
      continue;
    }
    const cands = byKey.get(mk);
    const j = cands?.find((c) => twin[c] < 0 && c !== i);
    if (j !== undefined) {
      twin[i] = j;
      twin[j] = i;
    }
  }
  return twin;
}

export interface SymmetryIssue {
  type: 'box' | 'spawn' | 'pickup' | 'pad' | 'lamp';
  /** Index in the map's list (spawns: index in map.spawns.flat()). */
  index: number;
  pos: V3;
  msg: string;
}

const centre = (b: Box): V3 => ({ x: (b.min.x + b.max.x) / 2, y: b.max.y, z: (b.min.z + b.max.z) / 2 });

/** Everything in the map that has no mirror twin under `f` (empty = symmetric). */
export function checkSymmetry(map: GameMap, f: Flip = { x: true, z: false }): SymmetryIssue[] {
  const out: SymmetryIssue[] = [];
  const axis = f.x && f.z ? 'x and z' : f.x ? 'x' : 'z';
  const lone = (type: SymmetryIssue['type'], twins: number[], pos: (i: number) => V3, what: (i: number) => string) =>
    twins.forEach((t, i) => {
      if (t < 0) out.push({ type, index: i, pos: pos(i), msg: `${what(i)} has no mirror twin in ${axis}` });
    });
  const bt = pairUp(map.boxes, boxKey, (b) => flipMapBox(b, f));
  lone('box', bt, (i) => centre(map.boxes[i]), (i) => `${map.boxes[i].kind} box`);
  const sp = map.spawns.flatMap((team, t) => team.map((s) => ({ team: t, pos: s.pos, yaw: s.yaw })));
  const st = pairUp(
    sp,
    (s) => spawnKey(s.team, s.pos, s.yaw),
    (s) => ({ team: flipTeam(s.team, f), pos: flipPoint(s.pos, f), yaw: flipYaw(s.yaw, f) }),
  );
  lone('spawn', st, (i) => sp[i].pos, (i) => `team ${sp[i].team} spawn`);
  const pt = pairUp(map.pickups, pickupKey, (p) => flipPickup(p, f));
  lone('pickup', pt, (i) => map.pickups[i].pos, (i) => `${map.pickups[i].kind} pickup`);
  const dt = pairUp(map.pads, padKey, (p) => flipPad(p, f));
  lone('pad', dt, (i) => centre(map.pads[i].zone), () => 'jump pad');
  const lt = pairUp(map.lamps, pointKey, (p) => flipPoint(p, f));
  lone('lamp', lt, (i) => map.lamps[i], () => 'lamp');
  if (f.x && map.spawns[0].length !== map.spawns[1].length) {
    out.push({ type: 'spawn', index: 0, pos: map.spawns[0][0].pos, msg: `teams have different spawn counts (${map.spawns[0].length} vs ${map.spawns[1].length})` });
  }
  return out;
}
