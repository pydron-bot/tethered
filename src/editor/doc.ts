// The map designer's document: the map's *source* entities (each with a stable
// uid) plus mirror settings. With mirror x on, only one half is stored and the
// other half is generated on build (team colours / team spawns swapped, like
// mx() in src/sim/map.ts); mirror z does the same across z = 0.
// Attack/defend maps (mode 'assault') also hold stages (objective box + work
// spot + time; spawns say which stages they serve) and shield gates; they are
// never mirrored.
// Pure data + functions (no DOM), so it's unit-tested in Node.

import type { BoxKind, GameMap, JumpPad, MapBox, PickupDef, PickupKind, SpawnPoint } from '../sim/map.ts';
import type { AssaultDef, ObjectiveKind, TubeDef, TurretDef, RelayDef } from '../sim/assault.ts';
import type { Box, V3 } from '../sim/math.ts';
import { boxKey, flipMapBox, flipPad, flipPickup, flipPoint, flipTeam, flipYaw, pairUp, padKey, pickupKey, pointKey, spawnKey, type Flip } from './symmetry.ts';

export type EntType = 'box' | 'spawn' | 'pickup' | 'pad' | 'lamp' | 'gate' | 'stage';
export const ENT_TYPES: EntType[] = ['box', 'spawn', 'pickup', 'pad', 'lamp', 'gate', 'stage'];

export interface EBox extends MapBox {
  uid: number;
  /** Attack/defend turret boxes: uids of the stages it fights in (undefined: every stage); relay boxes: the stages it powers (undefined: `relayDefaultStages`). */
  stages?: number[];
  /** Attack/defend tube / turret / relay boxes: the name the HUD uses ("North tube"). */
  name?: string;
}

/** Attack/defend: defender spawns within this many m (sideways, and 3 m up or down) of a `tube` box re-tether at that tube. */
export const TUBE_REACH = 6;

/** Distance from a spawn to a tube box, sideways (Infinity if it's more than 3 m above or below it). */
export function tubeReach(p: V3, b: Box): number {
  if (p.y < b.min.y - 3 || p.y > b.max.y + 3) return Infinity;
  return Math.hypot(Math.max(b.min.x - p.x, 0, p.x - b.max.x), Math.max(b.min.z - p.z, 0, p.z - b.max.z));
}

/**
 * A relay box with no stage list of its own powers the stages after the first
 * generator stage (the base runs on the generator until it falls); every stage
 * when no stage has a generator.
 */
export function relayDefaultStages(d: EditorDoc): number[] {
  const g = d.stages.findIndex((s) => stageBox(d, s)?.kind === 'generator');
  return d.stages.filter((_s, i) => g < 0 || i > g).map((s) => s.uid);
}

/** The tube box a defender spawn belongs to (the nearest within TUBE_REACH), or undefined. */
export function spawnTube(d: EditorDoc, p: ESpawn): EBox | undefined {
  if (p.team !== 1) return undefined;
  let best: EBox | undefined;
  let bestD = TUBE_REACH;
  for (const b of d.boxes) {
    if (b.kind !== 'tube') continue;
    const r = tubeReach(p.pos, b);
    if (r <= bestD) {
      best = b;
      bestD = r;
    }
  }
  return best;
}
export interface ESpawn {
  uid: number;
  /** Attack/defend: 0 = attackers, 1 = defenders. */
  team: number;
  pos: V3;
  yaw: number;
  /** Attack/defend: uids of the stages this spawn is used in. */
  stages?: number[];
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
/** Attack/defend stage. Its order in `EditorDoc.stages` is the play order. */
export interface EStage {
  uid: number;
  /** HUD name ("Courtyard"). */
  name: string;
  /** Seconds it adds to the attackers' clock. */
  time: number;
  /** uid of the objective's box (kind generator or console); 0 = none yet. */
  box: number;
  /** The objective's name ("Shield generator"). */
  objName: string;
  /** Work spot: where frames stand to repair / hack (the console's hack zone centre). */
  pos: V3;
}
/** Shield gate: defenders pass, attackers (and shots) don't until it opens. */
export interface EGate extends Box {
  uid: number;
  /** uid of the stage it opens at (for the attackers); 0 = never. */
  opens: number;
}

export type GameMode = 'tdm' | 'assault';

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
  /** Team deathmatch, or attack/defend (stages + gates; then team 0 = attackers). */
  mode: GameMode;
  /** Attack/defend stages, in play order (kept while the mode is tdm, but unused). */
  stages: EStage[];
  gates: EGate[];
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
  /** Parallel to map.assault.gates / .stages (empty when the map isn't attack/defend). */
  gates: GenRef[];
  stages: GenRef[];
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
  const gateRefs: GenRef[] = [];
  const stageRefs: GenRef[] = [];
  const a = buildAssault(d);
  if (a) {
    map.assault = a;
    for (const s of d.stages) stageRefs.push({ type: 'stage', uid: s.uid, flip: NO_FLIP });
    for (const g of d.gates) gateRefs.push({ type: 'gate', uid: g.uid, flip: NO_FLIP });
  }
  return { map, boxes: boxRefs, spawns: spawnRefs, pickups: pickupRefs, pads: padRefs, lamps: lampRefs, gates: gateRefs, stages: stageRefs };
}

const NO_FLIP: Flip = { x: false, z: false };

/** Stage index a gate opens at (never: past the last stage). */
export const NEVER = 99;

/** The objective box of a stage (undefined if it has none or it's gone). */
export function stageBox(d: EditorDoc, s: EStage): EBox | undefined {
  return s.box ? d.boxes.find((b) => b.uid === s.box) : undefined;
}

export const isObjectiveKind = (k: BoxKind): k is ObjectiveKind => k === 'generator' || k === 'console';

/** Spawns of a stage for one side (0 attackers, 1 defenders), in doc order. */
export function stageSpawns(d: EditorDoc, s: EStage, team: number): ESpawn[] {
  return d.spawns.filter((p) => p.team === team && p.stages?.includes(s.uid));
}

/**
 * The sim's AssaultDef for an attack/defend doc (null: not attack/defend, or no
 * stages yet). A stage without a proper objective box still builds (a small
 * generator at its work spot) so previews and test matches work; validation
 * reports it.
 */
export function buildAssault(d: EditorDoc): AssaultDef | null {
  if (d.mode !== 'assault' || !d.stages.length) return null;
  const sp = (p: ESpawn): SpawnPoint => ({ pos: { ...p.pos }, yaw: p.yaw });
  const stageIndex = (uids: number[]) => d.stages.map((s, i) => (uids.includes(s.uid) ? i : -1)).filter((i) => i >= 0);
  // Base systems: a tube serves the defender spawns next to it, in their stages; a turret its own stage list.
  const tubeOf = new Map<ESpawn, EBox>();
  for (const p of d.spawns) {
    const t = spawnTube(d, p);
    if (t) tubeOf.set(p, t);
  }
  const tubes: TubeDef[] = [];
  const turrets: TurretDef[] = [];
  const relays: RelayDef[] = [];
  let nTube = 0;
  let nTurret = 0;
  let nRelay = 0;
  for (const b of d.boxes) {
    const box: Box = { min: { ...b.min }, max: { ...b.max } };
    if (b.kind === 'tube') {
      const mine = d.spawns.filter((p) => tubeOf.get(p) === b);
      nTube++;
      if (!mine.length) continue;
      const uids = [...new Set(mine.flatMap((p) => p.stages ?? []))];
      tubes.push({ name: b.name ?? `Tube ${nTube}`, box, spawns: mine.map(sp), stages: stageIndex(uids) });
    } else if (b.kind === 'turret') {
      nTurret++;
      turrets.push({ name: b.name ?? `Turret ${nTurret}`, box, stages: b.stages ? stageIndex(b.stages) : d.stages.map((_s, i) => i) });
    } else if (b.kind === 'relay') {
      nRelay++;
      relays.push({ name: b.name ?? (nRelay > 1 ? `Power relay ${nRelay}` : 'Power relay'), box, stages: stageIndex(b.stages ?? relayDefaultStages(d)) });
    }
  }
  const out: AssaultDef = {
    stages: d.stages.map((s) => {
      const b = stageBox(d, s);
      const kind: ObjectiveKind = b?.kind === 'console' ? 'console' : 'generator';
      const box: Box = b
        ? { min: { ...b.min }, max: { ...b.max } }
        : { min: { x: s.pos.x - 0.5, y: s.pos.y, z: s.pos.z - 0.5 }, max: { x: s.pos.x + 0.5, y: s.pos.y + 1, z: s.pos.z + 0.5 } };
      return {
        name: s.name,
        time: s.time,
        objective: { kind, name: s.objName, box, pos: { ...s.pos } },
        attackSpawns: stageSpawns(d, s, 0).map(sp),
        // The fallback: defender spawns that aren't at a tube (all of them if every one is).
        defendSpawns: (() => {
          const all = stageSpawns(d, s, 1);
          const loose = all.filter((p) => !tubeOf.has(p));
          return (loose.length ? loose : all).map(sp);
        })(),
      };
    }),
    gates: d.gates.map((g) => {
      const i = d.stages.findIndex((s) => s.uid === g.opens);
      return { box: { min: { ...g.min }, max: { ...g.max } }, opensAt: i < 0 ? NEVER : i };
    }),
  };
  if (tubes.length) out.tubes = tubes;
  if (turrets.length) out.turrets = turrets;
  if (relays.length) out.relays = relays;
  return out;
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
  const doc: EditorDoc = {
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
    mode: map.assault ? 'assault' : 'tdm',
    stages: [],
    gates: [],
  };
  if (map.assault) assaultIntoDoc(doc, map.assault);
  return doc;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const sameBox = (a: Box, b: Box) => (['x', 'y', 'z'] as const).every((k) => near(a.min[k], b.min[k]) && near(a.max[k], b.max[k]));

/** Turn a map's AssaultDef into doc stages / gates, linking objective boxes and spawns by position. */
function assaultIntoDoc(d: EditorDoc, a: AssaultDef): void {
  for (const st of a.stages) {
    const o = st.objective;
    // The objective is (meant to be) one of the map's boxes too; add it if it isn't.
    let b = d.boxes.find((x) => x.kind === o.kind && sameBox(x, o.box)) ?? d.boxes.find((x) => sameBox(x, o.box));
    if (!b) {
      b = { uid: d.nextUid++, kind: o.kind, team: -1, min: { ...o.box.min }, max: { ...o.box.max } };
      d.boxes.push(b);
    }
    const stage: EStage = { uid: d.nextUid++, name: st.name, time: st.time, box: b.uid, objName: o.name, pos: { ...o.pos } };
    d.stages.push(stage);
    ([st.attackSpawns, st.defendSpawns] as SpawnPoint[][]).forEach((list, team) => {
      for (const p of list) {
        const match = (x: ESpawn) => x.team === team && near(x.pos.x, p.pos.x) && near(x.pos.y, p.pos.y) && near(x.pos.z, p.pos.z) && near(x.yaw, p.yaw);
        let e = d.spawns.find((x) => match(x) && !x.stages?.includes(stage.uid));
        if (!e) {
          e = { uid: d.nextUid++, team, pos: { ...p.pos }, yaw: p.yaw };
          d.spawns.push(e);
        }
        (e.stages ??= []).push(stage.uid);
      }
    });
  }
  for (const g of a.gates) d.gates.push({ uid: d.nextUid++, min: { ...g.box.min }, max: { ...g.box.max }, opens: d.stages[g.opensAt]?.uid ?? 0 });
  // Base systems: tube, turret and relay boxes (added if the map lacks them), tube spawns in the tube's stages.
  const sysBox = (kind: 'tube' | 'turret' | 'relay', box: Box): EBox => {
    let b = d.boxes.find((x) => x.kind === kind && sameBox(x, box));
    if (!b) {
      b = { uid: d.nextUid++, kind, team: -1, min: { ...box.min }, max: { ...box.max } };
      d.boxes.push(b);
    }
    return b;
  };
  const uidsOf = (stages: number[]) => stages.map((i) => d.stages[i]?.uid).filter((u): u is number => u !== undefined);
  for (const t of a.tubes ?? []) {
    sysBox('tube', t.box).name = t.name;
    for (const p of t.spawns) {
      const match = (x: ESpawn) => x.team === 1 && near(x.pos.x, p.pos.x) && near(x.pos.y, p.pos.y) && near(x.pos.z, p.pos.z) && near(x.yaw, p.yaw);
      let e = d.spawns.find(match);
      if (!e) {
        e = { uid: d.nextUid++, team: 1, pos: { ...p.pos }, yaw: p.yaw };
        d.spawns.push(e);
      }
      const set = new Set([...(e.stages ?? []), ...uidsOf(t.stages)]);
      e.stages = d.stages.map((s) => s.uid).filter((u) => set.has(u));
    }
  }
  for (const t of a.turrets ?? []) {
    const b = sysBox('turret', t.box);
    b.name = t.name;
    if (t.stages.length !== a.stages.length || t.stages.some((s, i) => s !== i)) b.stages = uidsOf(t.stages);
  }
  for (const r of a.relays ?? []) {
    const b = sysBox('relay', r.box);
    b.name = r.name;
    const uids = uidsOf(r.stages);
    const def = relayDefaultStages(d);
    if (uids.length !== def.length || uids.some((u, i) => u !== def[i])) b.stages = uids;
  }
}

/**
 * Bring an older autosaved doc up to date: before stage editing, docs carried
 * the map's AssaultDef as-is in `assault`.
 */
export function upgradeDoc(raw: EditorDoc & { assault?: AssaultDef }): EditorDoc {
  if ((raw.mode === 'tdm' || raw.mode === 'assault') && Array.isArray(raw.stages) && Array.isArray(raw.gates)) return raw;
  const legacy = raw.assault;
  delete raw.assault;
  raw.mode = 'tdm';
  raw.stages = [];
  raw.gates = [];
  if (!legacy) return raw;
  const map = buildMap(raw).map;
  map.assault = legacy;
  return docFromMap(map, false);
}

/** Where frames stand to work an objective box by default: 1.5 m off its −x (attackers') side. */
export function defaultWorkSpot(b: Box): V3 {
  return { x: b.min.x - 1.5, y: b.min.y, z: (b.min.z + b.max.z) / 2 };
}

/**
 * Switch the game mode. Attack/defend maps aren't mirrored (the copies are
 * baked first) and, the first time, get a stage per generator / console box
 * (ordered along +x, the attackers' direction) using every spawn.
 */
export function setMode(d: EditorDoc, mode: GameMode): void {
  if (d.mode === mode) return;
  d.mode = mode;
  if (mode !== 'assault') return;
  // Baking rebuilds the doc from its built map (which has no assault part without stages).
  if (d.mirrorX) setMirror(d, 'x', false);
  if (d.mirrorZ) setMirror(d, 'z', false);
  d.mode = 'assault';
  if (d.stages.length) return;
  const objs = d.boxes.filter((b) => isObjectiveKind(b.kind)).sort((a, b) => a.min.x + a.max.x - (b.min.x + b.max.x));
  for (const b of objs) addStage(d, b.uid);
  for (const s of d.spawns) s.stages = d.stages.map((x) => x.uid);
}

/** Append a stage for an objective box (0: none yet; work spot at the map centre). Returns its uid. */
export function addStage(d: EditorDoc, box = 0): number {
  const b = box ? d.boxes.find((x) => x.uid === box) : undefined;
  const n = d.stages.length + 1;
  const uid = d.nextUid++;
  d.stages.push({
    uid,
    name: `Stage ${n}`,
    time: n === 1 ? 300 : 240,
    box: b ? b.uid : 0,
    objName: b?.kind === 'console' ? 'Control console' : 'Shield generator',
    pos: b ? defaultWorkSpot(b) : { x: 0, y: 0, z: 0 },
  });
  return uid;
}

/** Move a stage one place earlier (-1) or later (+1). */
export function moveStage(d: EditorDoc, uid: number, dir: -1 | 1): void {
  const i = d.stages.findIndex((s) => s.uid === uid);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= d.stages.length) return;
  [d.stages[i], d.stages[j]] = [d.stages[j], d.stages[i]];
}

/**
 * Switch a mirror axis on or off. Turning one on keeps only the + half (and
 * anything straddling the axis); turning it off bakes the generated half into
 * real, editable entities. Returns how many source entities were dropped.
 */
export function setMirror(d: EditorDoc, axis: 'x' | 'z', on: boolean): number {
  const cur = axis === 'x' ? d.mirrorX : d.mirrorZ;
  if (cur === on) return 0;
  // Attack/defend maps are lopsided on purpose: no mirroring.
  if (on && d.mode === 'assault') return 0;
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
  const boxUid = new Map<number, number>();
  const stageUid = new Map<number, number>();
  for (const b of d.boxes) {
    boxUid.set(b.uid, uid);
    b.uid = uid++;
  }
  for (const list of [d.spawns, d.pickups, d.pads, d.lamps] as { uid: number }[][]) for (const e of list) e.uid = uid++;
  for (const s of d.stages) {
    stageUid.set(s.uid, uid);
    s.uid = uid++;
    s.box = boxUid.get(s.box) ?? 0;
  }
  for (const g of d.gates) {
    g.uid = uid++;
    g.opens = stageUid.get(g.opens) ?? 0;
  }
  for (const sp of [...d.spawns, ...d.boxes]) if (sp.stages) sp.stages = sp.stages.map((u) => stageUid.get(u)).filter((u): u is number => u !== undefined);
  d.nextUid = uid;
}
function count(d: EditorDoc): number {
  return d.boxes.length + d.spawns.length + d.pickups.length + d.pads.length + d.lamps.length + d.gates.length + d.stages.length;
}

// ------------------------------------------------------------------ entities

export type AnyEnt = EBox | ESpawn | EPickup | EPad | ELamp | EGate | EStage;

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
    case 'gate':
      return d.gates;
    case 'stage':
      return d.stages;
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
    case 'gate':
      return e as EGate;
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
  if (type === 'box' || type === 'gate') {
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
  d.gates = d.gates.filter((e) => !del.has(entKey('gate', e.uid)));
  d.stages = d.stages.filter((e) => !del.has(entKey('stage', e.uid)));
  // Drop references to what's gone (undo brings them back with the rest).
  const stages = new Set(d.stages.map((s) => s.uid));
  const boxes = new Set(d.boxes.map((b) => b.uid));
  for (const sp of [...d.spawns, ...d.boxes]) if (sp.stages) sp.stages = sp.stages.filter((u) => stages.has(u));
  for (const g of d.gates) if (g.opens && !stages.has(g.opens)) g.opens = 0;
  for (const s of d.stages) if (s.box && !boxes.has(s.box)) s.box = 0;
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
  tube: [null, 2.8],
  turret: [null, 1.3],
  relay: [null, 2.4],
  slag: [-6, 2.4],
};

export const PICKUP_RESPAWN: Record<PickupKind, number> = {
  health: 15,
  armour: 25,
  plating: 20,
  shield: 45,
  hydra: 20,
  ammo: 15,
  rail: 30,
  mortar: 25,
  shard: 20,
  overload: 25,
  haze: 25,
  mine: 30,
};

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
