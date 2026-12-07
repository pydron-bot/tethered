// The map designer's document: the map's *source* entities (each with a stable
// uid) plus mirror settings. With mirror x on, only one half is stored and the
// other half is generated on build (team colours / team spawns swapped, like
// mx() in src/sim/map.ts); mirror z does the same across z = 0.
// Pure data + functions (no DOM), so it's unit-tested in Node.

import type { BoxKind, GameMap, JumpPad, MapBox, PickupDef, PickupKind } from '../sim/map.ts';
import type { AssaultDef } from '../sim/assault.ts';
import type { Box, V3 } from '../sim/math.ts';
import { boxKey, flipMapBox, flipPad, flipPickup, flipPoint, flipTeam, flipYaw, pairUp, padKey, pickupKey, pointKey, spawnKey, type Flip } from './symmetry.ts';

export type EntType = 'box' | 'spawn' | 'pickup' | 'pad' | 'lamp';

export interface EBox extends MapBox {
  uid: number;
}
export interface ESpawn {
  uid: number;
  team: number;
  pos: V3;
  yaw: number;
}
export interface EPickup extends PickupDef {
  uid: number;
}
export interface EPad extends JumpPad {
  uid: number;
}
export interface ELamp {
  uid: number;
  pos: V3;
}

export interface EditorDoc {
  id: string;
  name: string;
  teamSize: number;
  scoreLimit: number;
  killY: number;
  roamX: number;
  /** Store one x half; generate the other (teams swapped). */
  mirrorX: boolean;
  /** Store one z half; generate the other. */
  mirrorZ: boolean;
  boxes: EBox[];
  spawns: ESpawn[];
  pickups: EPickup[];
  pads: EPad[];
  lamps: ELamp[];
  nextUid: number;
  /**
   * Attack/defend definition (stages, objectives, gates), carried through as-is:
   * the designer doesn't edit it yet, but keeps it when the boxes are edited.
   */
  assault?: AssaultDef;
}

/** Selection / reference key: `${type}:${uid}`. */
export type EntKey = string;
export const entKey = (type: EntType, uid: number): EntKey => `${type}:${uid}`;
export function parseKey(k: EntKey): { type: EntType; uid: number } {
  const i = k.indexOf(':');
  return { type: k.slice(0, i) as EntType, uid: Number(k.slice(i + 1)) };
}

/** Where a generated map entity came from. */
export interface GenRef {
  type: EntType;
  uid: number;
  /** The transform applied to the source (no flip = the source itself). */
  flip: Flip;
}
export const isGhost = (r: GenRef) => r.flip.x || r.flip.z;

export interface Built {
  map: GameMap;
  boxes: GenRef[];
  /** Parallel to map.spawns. */
  spawns: GenRef[][];
  pickups: GenRef[];
  pads: GenRef[];
  lamps: GenRef[];
}

// ------------------------------------------------------------------ build

const FLIPS = (d: EditorDoc): Flip[] => {
  const out: Flip[] = [{ x: false, z: false }];
  if (d.mirrorZ) out.push({ x: false, z: true });
  if (d.mirrorX) for (const f of [...out]) out.push({ x: true, z: f.z });
  return out;
};

/** Copies of a source under each mirror transform, skipping ones identical to an earlier copy (on the axis). */
function expand<T>(d: EditorDoc, src: T, flip: (t: T, f: Flip) => T, key: (t: T) => string): { item: T; flip: Flip }[] {
  const out: { item: T; flip: Flip }[] = [];
  const seen = new Set<string>();
  for (const f of FLIPS(d)) {
    const item = f.x || f.z ? flip(src, f) : src;
    const kk = key(item);
    if (seen.has(kk)) continue;
    seen.add(kk);
    out.push({ item, flip: f });
  }
  return out;
}

/** The full GameMap (mirrored halves generated) plus where each entity came from. */
export function buildMap(d: EditorDoc): Built {
  const boxes: MapBox[] = [];
  const boxRefs: GenRef[] = [];
  for (const b of d.boxes) {
    const src: MapBox = { kind: b.kind, team: b.team, min: { ...b.min }, max: { ...b.max } };
    for (const { item, flip } of expand(d, src, flipMapBox, boxKey)) {
      boxes.push(item);
      boxRefs.push({ type: 'box', uid: b.uid, flip });
    }
  }
  const spawns: { pos: V3; yaw: number }[][] = [[], []];
  const spawnRefs: GenRef[][] = [[], []];
  for (const s of d.spawns) {
    type S = { team: number; pos: V3; yaw: number };
    const src: S = { team: s.team, pos: { ...s.pos }, yaw: s.yaw };
    const fl = (t: S, f: Flip): S => ({ team: flipTeam(t.team, f), pos: flipPoint(t.pos, f), yaw: flipYaw(t.yaw, f) });
    for (const { item, flip } of expand(d, src, fl, (t) => spawnKey(t.team, t.pos, t.yaw))) {
      spawns[item.team].push({ pos: item.pos, yaw: item.yaw });
      spawnRefs[item.team].push({ type: 'spawn', uid: s.uid, flip });
    }
  }
  const pickups: PickupDef[] = [];
  const pickupRefs: GenRef[] = [];
  for (const p of d.pickups) {
    for (const { item, flip } of expand(d, { kind: p.kind, pos: { ...p.pos }, respawn: p.respawn }, flipPickup, pickupKey)) {
      pickups.push(item);
      pickupRefs.push({ type: 'pickup', uid: p.uid, flip });
    }
  }
  const pads: JumpPad[] = [];
  const padRefs: GenRef[] = [];
  for (const p of d.pads) {
    const src: JumpPad = { zone: { min: { ...p.zone.min }, max: { ...p.zone.max } }, launch: { ...p.launch } };
    for (const { item, flip } of expand(d, src, flipPad, padKey)) {
      pads.push(item);
      padRefs.push({ type: 'pad', uid: p.uid, flip });
    }
  }
  const lamps: V3[] = [];
  const lampRefs: GenRef[] = [];
  for (const l of d.lamps) {
    for (const { item, flip } of expand(d, { ...l.pos }, flipPoint, pointKey)) {
      lamps.push(item);
      lampRefs.push({ type: 'lamp', uid: l.uid, flip });
    }
  }
  const teamSize = d.teamSize;
  const map: GameMap = { id: d.id, name: d.name, boxes, spawns, pads, pickups, killY: d.killY, roamX: d.roamX, lamps, teamSize, scoreLimit: d.scoreLimit };
  if (d.assault) map.assault = structuredClone(d.assault);
  return { map, boxes: boxRefs, spawns: spawnRefs, pickups: pickupRefs, pads: padRefs, lamps: lampRefs };
}

// ------------------------------------------------------------------ fold

/**
 * Keep one representative per mirror group. Returns null if any item lacks a
 * twin (the map isn't symmetric under f). The kept item is the one `prefer`
 * likes (e.g. the +x one), so folding then building gives the same set back.
 */
function fold<T>(items: T[], key: (t: T) => string, flip: (t: T) => T, prefer: (a: T, b: T) => boolean): T[] | null {
  const twin = pairUp(items, key, flip);
  if (twin.some((t) => t < 0)) return null;
  const out: T[] = [];
  twin.forEach((t, i) => {
    if (t === i) out.push(items[i]);
    else if (t > i) out.push(prefer(items[i], items[t]) ? items[i] : items[t]);
  });
  return out;
}

interface Raw {
  boxes: MapBox[];
  spawns: { team: number; pos: V3; yaw: number }[];
  pickups: PickupDef[];
  pads: JumpPad[];
  lamps: V3[];
}

const cx = (b: Box) => b.min.x + b.max.x;
const cz = (b: Box) => b.min.z + b.max.z;

function foldAll(r: Raw, f: Flip): Raw | null {
  const ax = f.x ? 'x' : 'z';
  // Prefer the + side (x: the Company half, like map.ts; z: the south half).
  const pb = (a: Box, b: Box) => (ax === 'x' ? cx(a) >= cx(b) : cz(a) >= cz(b));
  const pp = (a: V3, b: V3) => (ax === 'x' ? a.x >= b.x : a.z >= b.z);
  type S = Raw['spawns'][number];
  const boxes = fold(r.boxes, boxKey, (b) => flipMapBox(b, f), pb);
  const spawns = fold(
    r.spawns,
    (s: S) => spawnKey(s.team, s.pos, s.yaw),
    (s: S) => ({ team: flipTeam(s.team, f), pos: flipPoint(s.pos, f), yaw: flipYaw(s.yaw, f) }),
    (a, b) => (a.pos.x === b.pos.x && a.pos.z === b.pos.z ? a.team >= b.team : pp(a.pos, b.pos)),
  );
  const pickups = fold(r.pickups, pickupKey, (p) => flipPickup(p, f), (a, b) => pp(a.pos, b.pos));
  const pads = fold(r.pads, padKey, (p) => flipPad(p, f), (a, b) => pb(a.zone, b.zone));
  const lamps = fold(r.lamps, pointKey, (p) => flipPoint(p, f), pp);
  if (!boxes || !spawns || !pickups || !pads || !lamps) return null;
  return { boxes, spawns, pickups, pads, lamps };
}

/**
 * A document for a map. Mirror x / z are switched on when the map is
 * symmetric that way (`detect`), and then only the source half is kept.
 */
export function docFromMap(map: GameMap, detect = true): EditorDoc {
  let raw: Raw = {
    boxes: map.boxes.map((b) => ({ kind: b.kind, team: b.team, min: { ...b.min }, max: { ...b.max } })),
    spawns: map.spawns.flatMap((team, t) => team.map((s) => ({ team: t, pos: { ...s.pos }, yaw: s.yaw }))),
    pickups: map.pickups.map((p) => ({ kind: p.kind, pos: { ...p.pos }, respawn: p.respawn })),
    pads: map.pads.map((p) => ({ zone: { min: { ...p.zone.min }, max: { ...p.zone.max } }, launch: { ...p.launch } })),
    lamps: map.lamps.map((l) => ({ ...l })),
  };
  let mirrorX = false;
  let mirrorZ = false;
  // Attack/defend maps are lopsided on purpose.
  if (detect && !map.assault) {
    const fx = foldAll(raw, { x: true, z: false });
    if (fx) {
      mirrorX = true;
      raw = fx;
      const fz = foldAll(raw, { x: false, z: true });
      if (fz) {
        mirrorZ = true;
        raw = fz;
      }
    }
  }
  let uid = 1;
  return {
    id: map.id,
    name: map.name,
    teamSize: map.teamSize,
    scoreLimit: map.scoreLimit,
    killY: map.killY,
    roamX: map.roamX,
    mirrorX,
    mirrorZ,
    boxes: raw.boxes.map((b) => ({ ...b, uid: uid++ })),
    spawns: raw.spawns.map((s) => ({ ...s, uid: uid++ })),
    pickups: raw.pickups.map((p) => ({ ...p, uid: uid++ })),
    pads: raw.pads.map((p) => ({ ...p, uid: uid++ })),
    lamps: raw.lamps.map((pos) => ({ pos, uid: uid++ })),
    nextUid: uid,
    ...(map.assault ? { assault: structuredClone(map.assault) } : {}),
  };
}

/**
 * Switch a mirror axis on or off. Turning one on keeps only the + half (and
 * anything straddling the axis); turning it off bakes the generated half into
 * real, editable entities. Returns how many source entities were dropped.
 */
export function setMirror(d: EditorDoc, axis: 'x' | 'z', on: boolean): number {
  const cur = axis === 'x' ? d.mirrorX : d.mirrorZ;
  if (cur === on) return 0;
  if (!on) {
    // Bake: rebuild the docs from the built map with only the other axis folded.
    const other = axis === 'x' ? d.mirrorZ : d.mirrorX;
    const built = buildMap(d).map;
    const nd = docFromMap(built, false);
    if (other) {
      // Re-fold along the axis that stays on.
      const f: Flip = axis === 'x' ? { x: false, z: true } : { x: true, z: false };
      const raw = foldAll(rawOf(nd), f);
      if (raw) replaceRaw(nd, raw);
    }
    Object.assign(d, { ...nd, id: d.id, name: d.name, teamSize: d.teamSize, scoreLimit: d.scoreLimit, killY: d.killY, roamX: d.roamX, mirrorX: axis === 'x' ? false : d.mirrorX, mirrorZ: axis === 'z' ? false : d.mirrorZ });
    renumber(d);
    return 0;
  }
  // On: drop everything entirely on the - side of the axis.
  const neg = (v: number) => v < -1e-6;
  const before = count(d);
  const k = axis;
  d.boxes = d.boxes.filter((b) => !neg(b.min[k] + b.max[k]));
  d.spawns = d.spawns.filter((s) => !neg(s.pos[k]) && !(k === 'x' && s.pos.x === 0 && s.team === 0));
  d.pickups = d.pickups.filter((p) => !neg(p.pos[k]));
  d.pads = d.pads.filter((p) => !neg(p.zone.min[k] + p.zone.max[k]));
  d.lamps = d.lamps.filter((l) => !neg(l.pos[k]));
  if (axis === 'x') d.mirrorX = true;
  else d.mirrorZ = true;
  return before - count(d);
}

function rawOf(d: EditorDoc): Raw {
  return {
    boxes: d.boxes.map(({ uid: _u, ...b }) => (void _u, b)),
    spawns: d.spawns.map(({ uid: _u, ...s }) => (void _u, s)),
    pickups: d.pickups.map(({ uid: _u, ...p }) => (void _u, p)),
    pads: d.pads.map(({ uid: _u, ...p }) => (void _u, p)),
    lamps: d.lamps.map((l) => l.pos),
  };
}
function replaceRaw(d: EditorDoc, r: Raw): void {
  d.boxes = r.boxes.map((b) => ({ ...b, uid: 0 }));
  d.spawns = r.spawns.map((s) => ({ ...s, uid: 0 }));
  d.pickups = r.pickups.map((p) => ({ ...p, uid: 0 }));
  d.pads = r.pads.map((p) => ({ ...p, uid: 0 }));
  d.lamps = r.lamps.map((pos) => ({ pos, uid: 0 }));
}
function renumber(d: EditorDoc): void {
  let uid = 1;
  for (const list of [d.boxes, d.spawns, d.pickups, d.pads, d.lamps] as { uid: number }[][]) for (const e of list) e.uid = uid++;
  d.nextUid = uid;
}
function count(d: EditorDoc): number {
  return d.boxes.length + d.spawns.length + d.pickups.length + d.pads.length + d.lamps.length;
}

// ------------------------------------------------------------------ entities

export type AnyEnt = EBox | ESpawn | EPickup | EPad | ELamp;

export function listOf(d: EditorDoc, type: EntType): AnyEnt[] {
  switch (type) {
    case 'box':
      return d.boxes;
    case 'spawn':
      return d.spawns;
    case 'pickup':
      return d.pickups;
    case 'pad':
      return d.pads;
    case 'lamp':
      return d.lamps;
  }
}

export function findEnt(d: EditorDoc, key: EntKey): AnyEnt | undefined {
  const { type, uid } = parseKey(key);
  return listOf(d, type).find((e) => e.uid === uid);
}

/** Footprint / position of an entity: a box (points get a zero-size box). */
export function entBounds(type: EntType, e: AnyEnt): Box {
  switch (type) {
    case 'box':
      return e as EBox;
    case 'pad':
      return (e as EPad).zone;
    default: {
      const p = (e as ESpawn).pos;
      return { min: { ...p }, max: { ...p } };
    }
  }
}

/** Move an entity by (dx, dy, dz). */
export function translate(type: EntType, e: AnyEnt, dx: number, dy: number, dz: number): void {
  const mv = (p: V3) => {
    p.x += dx;
    p.y += dy;
    p.z += dz;
  };
  if (type === 'box') {
    mv((e as EBox).min);
    mv((e as EBox).max);
  } else if (type === 'pad') {
    mv((e as EPad).zone.min);
    mv((e as EPad).zone.max);
  } else mv((e as ESpawn).pos);
}

/** Deep copy of an entity with a new uid. */
export function cloneEnt<T extends AnyEnt>(d: EditorDoc, e: T): T {
  const c = structuredClone(e);
  c.uid = d.nextUid++;
  return c;
}

export function addEnt(d: EditorDoc, type: EntType, e: AnyEnt): EntKey {
  (listOf(d, type) as AnyEnt[]).push(e);
  return entKey(type, e.uid);
}

export function removeEnts(d: EditorDoc, keys: Iterable<EntKey>): void {
  const del = new Set(keys);
  d.boxes = d.boxes.filter((e) => !del.has(entKey('box', e.uid)));
  d.spawns = d.spawns.filter((e) => !del.has(entKey('spawn', e.uid)));
  d.pickups = d.pickups.filter((e) => !del.has(entKey('pickup', e.uid)));
  d.pads = d.pads.filter((e) => !del.has(entKey('pad', e.uid)));
  d.lamps = d.lamps.filter((e) => !del.has(entKey('lamp', e.uid)));
}

/** Default heights for new boxes, by kind: [base, top] (base null = sit on whatever is below). */
export const KIND_HEIGHTS: Record<BoxKind, [number | null, number]> = {
  floor: [-1, 1],
  wall: [null, 8],
  deck: [null, 3],
  step: [null, 0.5],
  tower: [null, 4],
  catwalk: [3.6, 0.4],
  crate: [null, 2.2],
  pillar: [null, 6],
  cover: [null, 1.2],
  hauler: [null, 3],
  tank: [null, 8],
  roof: [5.5, 0.5],
  door: [3.5, 2],
  rock: [null, 3],
  generator: [null, 3.2],
  console: [null, 1.3],
};

export const PICKUP_RESPAWN: Record<PickupKind, number> = { health: 15, armour: 25, plating: 20, shield: 45, hydra: 20, ammo: 15 };

/** A small empty arena to start from: floor, walls, one spawn a side. */
export function blankMap(id: string, name: string): GameMap {
  const HX = 40;
  const HZ = 26;
  const W = 10;
  const mbx = (kind: BoxKind, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): MapBox => ({
    kind,
    team: -1,
    min: { x: x0, y: y0, z: z0 },
    max: { x: x1, y: y1, z: z1 },
  });
  return {
    id,
    name,
    boxes: [
      mbx('floor', -HX, -1, -HZ, HX, 0, HZ),
      mbx('wall', -HX - 1, 0, -HZ - 1, -HX, W, HZ + 1),
      mbx('wall', HX, 0, -HZ - 1, HX + 1, W, HZ + 1),
      mbx('wall', -HX - 1, 0, -HZ - 1, HX + 1, W, -HZ),
      mbx('wall', -HX - 1, 0, HZ, HX + 1, W, HZ + 1),
    ],
    spawns: [[{ pos: { x: -34, y: 0, z: 0 }, yaw: -Math.PI / 2 }], [{ pos: { x: 34, y: 0, z: 0 }, yaw: Math.PI / 2 }]],
    pads: [],
    pickups: [],
    killY: -20,
    roamX: 24,
    lamps: [{ x: 0, y: 8, z: 0 }],
    teamSize: 4,
    scoreLimit: 60,
  };
}
