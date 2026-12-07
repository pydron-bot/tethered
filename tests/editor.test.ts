import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import { mapToTS } from '../src/editor/codegen.ts';
import { blankMap, buildMap, docFromMap, setMirror } from '../src/editor/doc.ts';
import { padFlight, snap } from '../src/editor/geom.ts';
import { History } from '../src/editor/history.ts';
import { runPlaytest } from '../src/editor/playtest.ts';
import { boxKey, checkSymmetry, flipYaw, padKey, pickupKey, pointKey, spawnKey } from '../src/editor/symmetry.ts';
import { quickChecks, validateMap } from '../src/editor/validate.ts';
import { makeMap, MAPS, type GameMap, type MapBox } from '../src/sim/map.ts';
import { box } from '../src/sim/math.ts';
import { MOVE } from '../src/sim/physics.ts';

/** Order-independent fingerprint of everything in a map. */
function fingerprint(m: GameMap): Record<string, string[]> {
  return {
    boxes: m.boxes.map(boxKey).sort(),
    spawns: m.spawns.flatMap((t, i) => t.map((s) => spawnKey(i, s.pos, s.yaw))).sort(),
    pickups: m.pickups.map(pickupKey).sort(),
    pads: m.pads.map(padKey).sort(),
    lamps: m.lamps.map(pointKey).sort(),
  };
}

const mb = (kind: MapBox['kind'], team: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): MapBox => ({ kind, team, ...box(x0, y0, z0, x1, y1, z1) });

describe('editor doc + mirroring', () => {
  for (const id of Object.keys(MAPS)) {
    it(`folds built-in ${id} to one half and rebuilds the same map`, () => {
      const m = makeMap(id);
      const d = docFromMap(m);
      if (m.assault) {
        // Attack/defend maps aren't folded, and keep their stages through the designer.
        expect(d.mirrorX).toBe(false);
        const built = buildMap(d).map;
        expect(fingerprint(built)).toEqual(fingerprint(m));
        expect(built.assault).toEqual(m.assault);
        return;
      }
      expect(d.mirrorX).toBe(true);
      expect(d.boxes.length).toBeLessThan(m.boxes.length * 0.6);
      expect(fingerprint(buildMap(d).map)).toEqual(fingerprint(m));
      // Every source is on the + side or straddles x = 0.
      for (const b of d.boxes) expect(b.min.x + b.max.x).toBeGreaterThanOrEqual(-1e-9);
    });
  }

  it('detects z symmetry on Refinery Yard (quad-mirrored)', () => {
    const d = docFromMap(makeMap('yard'));
    expect(d.mirrorZ).toBe(true);
    expect(fingerprint(buildMap(d).map)).toEqual(fingerprint(makeMap('yard')));
  });

  it('generates the other half with teams swapped, like mx()', () => {
    const d = docFromMap(blankMap('custom:t', 'T'));
    expect(d.mirrorX).toBe(true);
    d.boxes.push({ uid: d.nextUid++, ...mb('deck', 1, 20, 0, -4, 30, 3, 4) });
    d.spawns.push({ uid: d.nextUid++, team: 1, pos: { x: 25, y: 3, z: 2 }, yaw: Math.PI / 2 });
    d.pickups.push({ uid: d.nextUid++, kind: 'armour', pos: { x: 12, y: 0, z: 5 }, respawn: 25 });
    d.pickups.push({ uid: d.nextUid++, kind: 'shield', pos: { x: 0, y: 0, z: 0 }, respawn: 45 });
    d.pads.push({ uid: d.nextUid++, zone: box(8, -0.1, -1, 10, 0.3, 1), launch: { x: -7, y: 14, z: 2 } });
    const { map, boxes } = buildMap(d);
    expect(map.boxes).toContainEqual(mb('deck', 0, -30, 0, -4, -20, 3, 4));
    expect(boxes.filter((r) => r.flip.x).length).toBeGreaterThan(0);
    expect(map.spawns[0]).toContainEqual({ pos: { x: -25, y: 3, z: 2 }, yaw: -Math.PI / 2 });
    expect(map.pickups.filter((p) => p.kind === 'shield').length).toBe(1); // on the axis: no twin
    expect(map.pickups).toContainEqual({ kind: 'armour', pos: { x: -12, y: 0, z: 5 }, respawn: 25 });
    expect(map.pads).toContainEqual({ zone: box(-10, -0.1, -1, -8, 0.3, 1), launch: { x: 7, y: 14, z: 2 } });
    expect(checkSymmetry(map)).toEqual([]);

    // z mirror on top: four copies, teams kept across z.
    d.mirrorZ = true;
    const q = buildMap(d).map;
    expect(q.boxes.filter((b) => b.kind === 'deck').length).toBe(2); // the deck straddles z = 0 symmetrically
    expect(q.pickups.filter((p) => p.kind === 'armour').length).toBe(4);
    expect(q.spawns[1]).toContainEqual({ pos: { x: 25, y: 3, z: -2 }, yaw: Math.PI / 2 });
    expect(checkSymmetry(q, { x: true, z: false })).toEqual([]);
    expect(checkSymmetry(q, { x: false, z: true })).toEqual([]);
  });

  it('yaw flips: x mirror negates, z mirror reflects', () => {
    expect(flipYaw(Math.PI / 2, { x: true, z: false })).toBeCloseTo(-Math.PI / 2);
    expect(flipYaw(0, { x: false, z: true })).toBeCloseTo(Math.PI);
    expect(flipYaw(Math.PI / 4, { x: false, z: true })).toBeCloseTo((3 * Math.PI) / 4);
  });

  it('switching mirror x off bakes the generated half; on again folds it', () => {
    const m = makeMap('terminal');
    const d = docFromMap(m);
    setMirror(d, 'x', false);
    expect(d.mirrorX).toBe(false);
    expect(d.boxes.length).toBe(m.boxes.length);
    expect(fingerprint(buildMap(d).map)).toEqual(fingerprint(m));
    // Make it lopsided, then mirror again: the - half is regenerated from the + half.
    d.boxes.push({ uid: d.nextUid++, ...mb('crate', -1, -20, 0, 30, -18, 2, 32) });
    expect(checkSymmetry(buildMap(d).map).length).toBe(1);
    const dropped = setMirror(d, 'x', true);
    expect(dropped).toBeGreaterThan(10);
    expect(fingerprint(buildMap(d).map)).toEqual(fingerprint(m));
  });

  it('checkSymmetry reports lone entities', () => {
    const m = makeMap('yard');
    m.boxes.push(mb('crate', -1, 3, 0, 3, 4, 1, 4));
    m.pickups.push({ kind: 'ammo', pos: { x: 7, y: 0, z: 7 }, respawn: 15 });
    const issues = checkSymmetry(m);
    expect(issues.map((i) => i.type).sort()).toEqual(['box', 'pickup']);
  });
});

describe('history + snapping', () => {
  it('undo / redo restores snapshots, and a new change clears redo', () => {
    const h = new History<{ v: number }>();
    let s = { v: 0 };
    for (let i = 1; i <= 3; i++) {
      h.push(s);
      s = { v: i };
    }
    s = h.undo(s)!;
    expect(s.v).toBe(2);
    s = h.undo(s)!;
    expect(s.v).toBe(1);
    s = h.redo(s)!;
    expect(s.v).toBe(2);
    h.push(s);
    s = { v: 9 };
    expect(h.canRedo).toBe(false);
    expect(h.undo(s)!.v).toBe(2);
    const e = new History<number>(undefined, 2);
    e.push(1);
    e.push(2);
    e.push(3);
    expect(e.undo(4)).toBe(3);
    expect(e.undo(3)).toBe(2);
    expect(e.undo(2)).toBeNull();
  });

  it('snaps to 0.5 / 1 / 2 m without float noise', () => {
    expect(snap(1.26, 0.5)).toBe(1.5);
    expect(snap(-0.2, 0.5)).toBe(0);
    expect(Object.is(snap(-0.2, 0.5), -0)).toBe(false);
    expect(snap(2.9, 1)).toBe(3);
    expect(snap(4.9, 2)).toBe(4);
    expect(snap(0.1 + 0.2, 0.1)).toBe(0.3);
    expect(snap(1.234, 0)).toBe(1.234);
  });
});

describe('jump pad flight', () => {
  it('Ore Terminal pads land on the higher level they are built for', () => {
    const m = makeMap('terminal');
    for (const pd of m.pads) {
      const f = padFlight(m, pd);
      expect(f.end).toBe('landed');
      expect(f.land.y).toBeGreaterThan(3.5);
      // Apex is the ballistic one from MOVE.gravity.
      expect(f.apex).toBeLessThanOrEqual((pd.launch.y * pd.launch.y) / (2 * MOVE.gravity) + 0.05);
    }
  });
});

describe('codegen', () => {
  it('Copy as TypeScript gives a function that rebuilds the same map', () => {
    const m = makeMap('terminal');
    const ts = mapToTS(m);
    expect(ts).toContain('export function oreTerminal(): GameMap {');
    expect(ts).toContain('both(');
    const js = stripTypeScriptTypes(ts.replace('export function', 'function')) + '\nreturn oreTerminal();';
    const mbF = (kind: string, team: number, b: object) => ({ ...b, kind, team });
    const mxF = (b: MapBox): MapBox => ({ ...box(-b.max.x, b.min.y, b.min.z, -b.min.x, b.max.y, b.max.z), kind: b.kind, team: b.team < 0 ? -1 : 1 - b.team });
    const out = new Function('mb', 'mx', 'box', js)(mbF, mxF, box) as GameMap;
    expect(fingerprint(out)).toEqual(fingerprint(m));
    expect(out.name).toBe('Ore Terminal');
    expect(out.teamSize).toBe(8);
  });
});

describe('validation', () => {
  it('built-in maps pass the quick checks without errors', () => {
    for (const id of Object.keys(MAPS)) {
      const errs = quickChecks(makeMap(id)).filter((i) => i.sev === 'error');
      expect(errs, id).toEqual([]);
    }
  });

  it('finds broken spawns, pickups and pads', () => {
    const m = blankMap('custom:bad', 'Bad');
    m.boxes.push(mb('crate', -1, 30, 0, -2, 36, 3, 2)); // on top of the Company spawn (34, 0, 0)
    m.pickups.push({ kind: 'health', pos: { x: 0, y: 2, z: 10 }, respawn: 15 }); // floating
    m.pickups.push({ kind: 'ammo', pos: { x: 31, y: 0.5, z: 0 }, respawn: 15 }); // buried
    m.pads.push({ zone: box(-1, -0.1, -20, 1, 0.3, -18), launch: { x: 0, y: 30, z: -30 } }); // over the wall...
    m.pads.push({ zone: box(-1, 2, 18, 1, 3, 20), launch: { x: 0, y: 10, z: 0 } }); // zone above the floor: never fires
    const codes = quickChecks(m).map((i) => i.code);
    expect(codes).toContain('spawn-inside');
    expect(codes).toContain('pickup-floating');
    expect(codes).toContain('pickup-buried');
    expect(codes).toContain('pad-dead');
    expect(codes).toContain('asymmetric');
  });

  it('nav checks find unreachable pickups on a tall crate, and pass Refinery Yard', () => {
    const m = blankMap('custom:crate', 'Crate');
    m.boxes.push(mb('crate', -1, -2, 0, -2, 2, 4, 2));
    m.pickups.push({ kind: 'shield', pos: { x: 0, y: 4, z: 0 }, respawn: 45 });
    const r = validateMap(m);
    expect(r.issues.some((i) => i.code === 'unreachable' && i.ref?.type === 'pickup')).toBe(true);
    expect(r.nav.pos.length).toBe(r.nodes * 3);
    const y = validateMap(makeMap('yard'));
    expect(y.issues.filter((i) => i.sev === 'error')).toEqual([]);
  });
});

describe('playtest', () => {
  it('runs a short headless bot match on a map object', () => {
    const m = makeMap('yard');
    const r = runPlaytest({ ...m, id: 'custom:whatever' }, { seconds: 30, seed: 3, difficulty: 'normal', teamSize: 3 });
    expect(r.deaths.length).toBeGreaterThan(0);
    expect(r.score[0] + r.score[1]).toBeLessThanOrEqual(r.deaths.length);
    expect(r.pickups.length).toBe(m.pickups.length);
    expect(r.pickups.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });
});

