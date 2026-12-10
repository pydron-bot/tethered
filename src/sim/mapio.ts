// Map (de)serialisation: GameMap <-> JSON. `parseMap` validates and normalises
// untrusted JSON (a file, localStorage, the map designer) into a GameMap so the
// sim, the browser game and Node tools (tools/botmatch.ts --map file.json) can
// all load custom maps. No DOM, no three.js.

import type { AssaultDef, ObjectiveKind, TurretDef } from './assault.ts';
import type { BoxKind, GameMap, JumpPad, MapBox, PickupDef, PickupKind, SpawnPoint } from './map.ts';
import type { Box, V3 } from './math.ts';
import type { VehicleKind } from './vehicles.ts';
import type { Terrain } from './terrain.ts';

// Record<Kind, true> makes the compiler insist every kind is listed (and no extras).
const BOX_KIND_SET: Record<BoxKind, true> = {
  floor: true,
  wall: true,
  deck: true,
  step: true,
  tower: true,
  catwalk: true,
  crate: true,
  pillar: true,
  cover: true,
  hauler: true,
  tank: true,
  roof: true,
  door: true,
  rock: true,
  generator: true,
  console: true,
  tube: true,
  turret: true,
  relay: true,
  slag: true,
};
const PICKUP_KIND_SET: Record<PickupKind, true> = {
  health: true,
  armour: true,
  plating: true,
  shield: true,
  hydra: true,
  ammo: true,
  rail: true,
  mortar: true,
  shard: true,
  overload: true,
  haze: true,
  mine: true,
};

export const BOX_KINDS = Object.keys(BOX_KIND_SET) as BoxKind[];
export const PICKUP_KINDS = Object.keys(PICKUP_KIND_SET) as PickupKind[];

/** Largest map the loader accepts (sanity limit against junk files). */
const MAX_BOXES = 5000;
const MAX_ITEMS = 1000;
/** Coordinates beyond this are rejected (the renderer's sky sphere is 600 m). */
const MAX_COORD = 400;

export class MapFormatError extends Error {
  /** Where in the JSON, e.g. "boxes[3].max.y" ('' for the whole file). */
  readonly path: string;
  constructor(path: string, msg: string) {
    super(path ? `${path}: ${msg}` : msg);
    this.name = 'MapFormatError';
    this.path = path;
  }
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, path: string, def?: number): number {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new MapFormatError(path, 'not a finite number');
  return v;
}

function coord(v: unknown, path: string): number {
  const n = num(v, path);
  if (Math.abs(n) > MAX_COORD) throw new MapFormatError(path, `out of range (|v| > ${MAX_COORD})`);
  return n === 0 ? 0 : n; // no -0
}

function vec(v: unknown, path: string): V3 {
  if (!isObj(v)) throw new MapFormatError(path, 'expected {x, y, z}');
  return { x: coord(v.x, `${path}.x`), y: coord(v.y, `${path}.y`), z: coord(v.z, `${path}.z`) };
}

function arr(v: unknown, path: string, max: number, optional = false): unknown[] {
  if (v === undefined && optional) return [];
  if (!Array.isArray(v)) throw new MapFormatError(path, 'expected an array');
  if (v.length > max) throw new MapFormatError(path, `too many entries (${v.length} > ${max})`);
  return v;
}

/** A box with min < max on every axis (swapped corners are fixed, flat boxes rejected). */
function boxOf(v: unknown, path: string): Box {
  if (!isObj(v)) throw new MapFormatError(path, 'expected {min, max}');
  const a = vec(v.min, `${path}.min`);
  const b = vec(v.max, `${path}.max`);
  const min = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) };
  const max = { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) };
  for (const k of ['x', 'y', 'z'] as const) {
    if (max[k] - min[k] < 1e-4) throw new MapFormatError(path, `zero size in ${k}`);
  }
  return { min, max };
}

/** Lower-case slug for map ids: "Ore Terminal 2" -> "ore-terminal-2". */
export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'untitled'
  );
}

const ID_RE = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

/**
 * Validate and normalise a map from JSON (a string or an already parsed value).
 * Throws MapFormatError (with a path like "boxes[3].max.y") on bad data.
 * Optional fields get defaults: pads/pickups/lamps [], killY -20, roamX from
 * the map's size, teamSize from the spawn count (max 8).
 */
export function parseMap(input: unknown): GameMap {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch (e) {
      throw new MapFormatError('', `not JSON (${(e as Error).message})`);
    }
  }
  if (!isObj(v)) throw new MapFormatError('', 'expected a map object');

  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 60) : typeof v.id === 'string' ? v.id : '';
  if (!name) throw new MapFormatError('name', 'missing (need a name or an id)');
  let id: string;
  if (v.id === undefined) id = `custom:${slugify(name)}`;
  else if (typeof v.id !== 'string' || !ID_RE.test(v.id)) throw new MapFormatError('id', 'expected a lower-case id like "custom:my-map"');
  else id = v.id;

  const boxes: MapBox[] = arr(v.boxes, 'boxes', MAX_BOXES).map((raw, i) => {
    const p = `boxes[${i}]`;
    const b = boxOf(raw, p);
    const o = raw as Obj;
    if (typeof o.kind !== 'string' || !(o.kind in BOX_KIND_SET)) throw new MapFormatError(`${p}.kind`, `unknown kind ${JSON.stringify(o.kind)} (one of ${BOX_KINDS.join(', ')})`);
    const team = num(o.team, `${p}.team`, -1);
    if (team !== -1 && team !== 0 && team !== 1) throw new MapFormatError(`${p}.team`, 'expected -1 (neutral), 0 or 1');
    return { min: b.min, max: b.max, kind: o.kind as BoxKind, team };
  });
  if (!boxes.length) throw new MapFormatError('boxes', 'a map needs at least one box');

  const spawnsRaw = arr(v.spawns, 'spawns', 2);
  if (spawnsRaw.length !== 2) throw new MapFormatError('spawns', 'expected two teams of spawn points');
  const spawns: SpawnPoint[][] = spawnsRaw.map((team, t) => {
    const list = arr(team, `spawns[${t}]`, MAX_ITEMS);
    if (!list.length) throw new MapFormatError(`spawns[${t}]`, 'each team needs at least one spawn point');
    return list.map((s, i) => {
      const p = `spawns[${t}][${i}]`;
      if (!isObj(s)) throw new MapFormatError(p, 'expected {pos, yaw}');
      return { pos: vec(s.pos, `${p}.pos`), yaw: num(s.yaw, `${p}.yaw`, 0) };
    });
  });

  const pads: JumpPad[] = arr(v.pads, 'pads', MAX_ITEMS, true).map((raw, i) => {
    const p = `pads[${i}]`;
    if (!isObj(raw)) throw new MapFormatError(p, 'expected {zone, launch}');
    const launch = vec(raw.launch, `${p}.launch`);
    if (Math.hypot(launch.x, launch.y, launch.z) > 80) throw new MapFormatError(`${p}.launch`, 'faster than 80 m/s');
    return { zone: boxOf(raw.zone, `${p}.zone`), launch };
  });

  const pickups: PickupDef[] = arr(v.pickups, 'pickups', MAX_ITEMS, true).map((raw, i) => {
    const p = `pickups[${i}]`;
    if (!isObj(raw)) throw new MapFormatError(p, 'expected {kind, pos, respawn}');
    if (typeof raw.kind !== 'string' || !(raw.kind in PICKUP_KIND_SET)) throw new MapFormatError(`${p}.kind`, `unknown kind ${JSON.stringify(raw.kind)} (one of ${PICKUP_KINDS.join(', ')})`);
    const respawn = num(raw.respawn, `${p}.respawn`, 15);
    if (respawn <= 0 || respawn > 600) throw new MapFormatError(`${p}.respawn`, 'expected 0 < respawn <= 600 s');
    return { kind: raw.kind as PickupKind, pos: vec(raw.pos, `${p}.pos`), respawn };
  });

  const lamps: V3[] = arr(v.lamps, 'lamps', MAX_ITEMS, true).map((l, i) => vec(l, `lamps[${i}]`));

  const killY = num(v.killY, 'killY', -20);
  let maxX = 0;
  for (const b of boxes) maxX = Math.max(maxX, Math.abs(b.min.x), Math.abs(b.max.x));
  const roamX = num(v.roamX, 'roamX', Math.round(maxX * 0.6));
  if (roamX <= 0) throw new MapFormatError('roamX', 'expected > 0');
  const teamSize = num(v.teamSize, 'teamSize', Math.min(8, spawns[0].length, spawns[1].length));
  if (!Number.isInteger(teamSize) || teamSize < 1 || teamSize > 16) throw new MapFormatError('teamSize', 'expected a whole number 1..16');

  const scoreLimit = num(v.scoreLimit, 'scoreLimit', teamSize * 15);
  if (!Number.isInteger(scoreLimit) || scoreLimit < 1) throw new MapFormatError('scoreLimit', 'expected a whole number ≥ 1');

  const map: GameMap = { id, name, boxes, spawns, pads, pickups, killY, roamX, lamps, teamSize, scoreLimit };
  if (v.assault !== undefined) map.assault = parseAssault(v.assault);
  if (v.terrain !== undefined) map.terrain = parseTerrain(v.terrain);
  if (v.vehicles !== undefined) {
    map.vehicles = arr(v.vehicles, 'vehicles', MAX_ITEMS, true).map((raw, i) => {
      const p = `vehicles[${i}]`;
      if (!isObj(raw)) throw new MapFormatError(p, 'expected {kind, team, pos, yaw}');
      if (raw.kind !== 'bike' && raw.kind !== 'apc') throw new MapFormatError(`${p}.kind`, 'unknown kind (one of bike, apc)');
      const team = num(raw.team, `${p}.team`, -1);
      if (team !== -1 && team !== 0 && team !== 1) throw new MapFormatError(`${p}.team`, 'expected -1 (neutral), 0 or 1');
      return { kind: raw.kind as VehicleKind, team, pos: vec(raw.pos, `${p}.pos`), yaw: num(raw.yaw, `${p}.yaw`, 0) };
    });
  }
  return map;
}

function parseTerrain(v: unknown): Terrain {
  if (!isObj(v)) throw new MapFormatError('terrain', 'expected {x0, z0, cell, nx, nz, h}');
  const x0 = num(v.x0, 'terrain.x0');
  const z0 = num(v.z0, 'terrain.z0');
  const cell = num(v.cell, 'terrain.cell');
  const nx = num(v.nx, 'terrain.nx');
  const nz = num(v.nz, 'terrain.nz');
  if (!(cell > 0) || !Number.isInteger(nx) || !Number.isInteger(nz) || nx < 2 || nz < 2 || nx * nz > 400_000) throw new MapFormatError('terrain', 'bad grid size');
  if (!Array.isArray(v.h) || v.h.length !== nx * nz || !v.h.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new MapFormatError('terrain.h', `expected ${nx * nz} heights`);
  return { x0, z0, cell, nx, nz, h: v.h as number[] };
}

function spawnList(v: unknown, path: string): SpawnPoint[] {
  const list = arr(v, path, MAX_ITEMS);
  if (!list.length) throw new MapFormatError(path, 'needs at least one spawn point');
  return list.map((s, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(s)) throw new MapFormatError(p, 'expected {pos, yaw}');
    return { pos: vec(s.pos, `${p}.pos`), yaw: num(s.yaw, `${p}.yaw`, 0) };
  });
}

const OBJECTIVE_KINDS: ObjectiveKind[] = ['generator', 'console'];

/** The attack/defend part of a map: stages (objective, spawns, time) and shield gates. */
function parseAssault(v: unknown): AssaultDef {
  if (!isObj(v)) throw new MapFormatError('assault', 'expected {stages, gates}');
  const stages = arr(v.stages, 'assault.stages', 16).map((raw, i) => {
    const p = `assault.stages[${i}]`;
    if (!isObj(raw)) throw new MapFormatError(p, 'expected a stage');
    const o = raw.objective;
    if (!isObj(o)) throw new MapFormatError(`${p}.objective`, 'expected {kind, name, box, pos}');
    if (typeof o.kind !== 'string' || !OBJECTIVE_KINDS.includes(o.kind as ObjectiveKind)) throw new MapFormatError(`${p}.objective.kind`, `expected ${OBJECTIVE_KINDS.join(' or ')}`);
    const time = num(raw.time, `${p}.time`, 240);
    if (time <= 0 || time > 3600) throw new MapFormatError(`${p}.time`, 'expected 0 < time <= 3600 s');
    return {
      name: typeof raw.name === 'string' ? raw.name.slice(0, 40) : `Stage ${i + 1}`,
      time,
      objective: {
        kind: o.kind as ObjectiveKind,
        name: typeof o.name === 'string' ? o.name.slice(0, 40) : o.kind === 'generator' ? 'Shield generator' : 'Control console',
        box: boxOf(o.box, `${p}.objective.box`),
        pos: vec(o.pos, `${p}.objective.pos`),
      },
      attackSpawns: spawnList(raw.attackSpawns, `${p}.attackSpawns`),
      defendSpawns: spawnList(raw.defendSpawns, `${p}.defendSpawns`),
    };
  });
  if (!stages.length) throw new MapFormatError('assault.stages', 'needs at least one stage');
  const gates = arr(v.gates, 'assault.gates', 64, true).map((raw, i) => {
    const p = `assault.gates[${i}]`;
    if (!isObj(raw)) throw new MapFormatError(p, 'expected {box, opensAt}');
    const opensAt = num(raw.opensAt, `${p}.opensAt`, 1);
    if (!Number.isInteger(opensAt) || opensAt < 0) throw new MapFormatError(`${p}.opensAt`, 'expected a stage number');
    return { box: boxOf(raw.box, `${p}.box`), opensAt };
  });
  // Base systems (optional): spawn tubes, turrets and power relays, each with the stages it works in.
  const stageList = (raw: unknown, p: string): number[] => {
    const list = arr(raw, p, 16, true).map((x, k) => num(x, `${p}[${k}]`));
    if (!list.every((x) => Number.isInteger(x) && x >= 0)) throw new MapFormatError(p, 'expected stage numbers');
    return list;
  };
  const named = (raw: Record<string, unknown>, fallback: string) => (typeof raw.name === 'string' ? raw.name.slice(0, 40) : fallback);
  const out: AssaultDef = { stages, gates };
  if (v.tubes !== undefined) {
    out.tubes = arr(v.tubes, 'assault.tubes', 32, true).map((raw, i) => {
      const p = `assault.tubes[${i}]`;
      if (!isObj(raw)) throw new MapFormatError(p, 'expected {name, box, spawns, stages}');
      return { name: named(raw, `Tube ${i + 1}`), box: boxOf(raw.box, `${p}.box`), spawns: spawnList(raw.spawns, `${p}.spawns`), stages: stageList(raw.stages, `${p}.stages`) };
    });
  }
  if (v.turrets !== undefined) {
    out.turrets = arr(v.turrets, 'assault.turrets', 32, true).map((raw, i) => {
      const p = `assault.turrets[${i}]`;
      if (!isObj(raw)) throw new MapFormatError(p, 'expected {name, box, stages}');
      const t: TurretDef = { name: named(raw, `Turret ${i + 1}`), box: boxOf(raw.box, `${p}.box`), stages: stageList(raw.stages, `${p}.stages`) };
      if (raw.arc !== undefined) {
        const arc = num(raw.arc, `${p}.arc`);
        if (!(arc > 0 && arc <= 180)) throw new MapFormatError(`${p}.arc`, 'expected 0 < arc <= 180 degrees');
        t.arc = arc;
      }
      return t;
    });
  }
  if (v.relays !== undefined) {
    out.relays = arr(v.relays, 'assault.relays', 16, true).map((raw, i) => {
      const p = `assault.relays[${i}]`;
      if (!isObj(raw)) throw new MapFormatError(p, 'expected {name, box, stages}');
      return { name: named(raw, `Relay ${i + 1}`), box: boxOf(raw.box, `${p}.box`), stages: stageList(raw.stages, `${p}.stages`) };
    });
  }
  return out;
}

/** Round away float noise (47.199999999999996 -> 47.2) and -0. */
export function tidy(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

const j = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'number' ? tidy(x) : x));
const v3s = (p: V3) => j({ x: p.x, y: p.y, z: p.z });
const boxs = (b: Box) => `"min":${v3s(b.min)},"max":${v3s(b.max)}`;

/** A plain GameMap object holding only the known fields (for JSON / localStorage). */
export function mapToData(map: GameMap): GameMap {
  return JSON.parse(mapToJSON(map)) as GameMap;
}

/**
 * Map -> JSON text, one box / spawn / pickup per line so files diff well.
 * `parseMap(mapToJSON(m))` gives back the same map (numbers tidied to 1e-6).
 */
export function mapToJSON(map: GameMap): string {
  const lines = (items: string[], indent: string) => (items.length ? `[\n${items.map((s) => indent + s).join(',\n')}\n${indent.slice(2)}]` : '[]');
  const out = [
    `  "id": ${j(map.id)}`,
    `  "name": ${j(map.name)}`,
    `  "teamSize": ${j(map.teamSize)}`,
    `  "scoreLimit": ${j(map.scoreLimit)}`,
    `  "killY": ${j(map.killY)}`,
    `  "roamX": ${j(map.roamX)}`,
    `  "boxes": ${lines(
      map.boxes.map((b) => `{"kind":${j(b.kind)},"team":${j(b.team)},${boxs(b)}}`),
      '    ',
    )}`,
    `  "spawns": [\n${map.spawns.map((team) => `    ${lines(team.map((s) => `{"pos":${v3s(s.pos)},"yaw":${j(s.yaw)}}`), '      ')}`).join(',\n')}\n  ]`,
    `  "pads": ${lines(
      map.pads.map((p) => `{"zone":{${boxs(p.zone)}},"launch":${v3s(p.launch)}}`),
      '    ',
    )}`,
    `  "pickups": ${lines(
      map.pickups.map((p) => `{"kind":${j(p.kind)},"pos":${v3s(p.pos)},"respawn":${j(p.respawn)}}`),
      '    ',
    )}`,
    `  "lamps": ${lines(map.lamps.map(v3s), '    ')}`,
  ];
  if (map.terrain) {
    const t = map.terrain;
    out.push(`  "terrain": {"x0":${j(t.x0)},"z0":${j(t.z0)},"cell":${j(t.cell)},"nx":${t.nx},"nz":${t.nz},"h":${j(t.h)}}`);
  }
  if (map.vehicles?.length) {
    out.push(`  "vehicles": ${lines(map.vehicles.map((v) => `{"kind":${j(v.kind)},"team":${j(v.team)},"pos":${v3s(v.pos)},"yaw":${j(v.yaw)}}`), '    ')}`);
  }
  if (map.assault) {
    const a = map.assault;
    const sp = (list: SpawnPoint[]) => lines(list.map((s) => `{"pos":${v3s(s.pos)},"yaw":${j(s.yaw)}}`), '          ');
    const stages = a.stages.map(
      (st) =>
        `{\n        "name": ${j(st.name)},\n        "time": ${j(st.time)},\n        "objective": {"kind":${j(st.objective.kind)},"name":${j(st.objective.name)},"box":{${boxs(st.objective.box)}},"pos":${v3s(st.objective.pos)}},\n        "attackSpawns": ${sp(st.attackSpawns)},\n        "defendSpawns": ${sp(st.defendSpawns)}\n      }`,
    );
    const parts = [
      `    "stages": ${lines(stages, '      ')}`,
      `    "gates": ${lines(
        a.gates.map((g) => `{"box":{${boxs(g.box)}},"opensAt":${j(g.opensAt)}}`),
        '      ',
      )}`,
    ];
    if (a.tubes) {
      const tubes = a.tubes.map((t) => `{\n        "name": ${j(t.name)},\n        "box": {${boxs(t.box)}},\n        "stages": ${j(t.stages)},\n        "spawns": ${sp(t.spawns)}\n      }`);
      parts.push(`    "tubes": ${lines(tubes, '      ')}`);
    }
    if (a.turrets) parts.push(`    "turrets": ${lines(a.turrets.map((t) => `{"name":${j(t.name)},"box":{${boxs(t.box)}},"stages":${j(t.stages)}${t.arc !== undefined ? `,"arc":${j(t.arc)}` : ''}}`), '      ')}`);
    if (a.relays) parts.push(`    "relays": ${lines(a.relays.map((t) => `{"name":${j(t.name)},"box":{${boxs(t.box)}},"stages":${j(t.stages)}}`), '      ')}`);
    out.push(`  "assault": {\n${parts.join(',\n')}\n  }`);
  }
  return `{\n${out.join(',\n')}\n}\n`;
}
