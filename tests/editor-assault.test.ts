// Map designer: attack/defend stages, objectives, spawns per stage and shield gates.

import { describe, expect, it } from 'vitest';
import { addStage, blankMap, buildMap, docFromMap, moveStage, removeEnts, setMirror, setMode, upgradeDoc, type EBox, type EditorDoc } from '../src/editor/doc.ts';
import { runPlaytest } from '../src/editor/playtest.ts';
import { stageChecks, validateMap } from '../src/editor/validate.ts';
import { makeMap, type MapBox } from '../src/sim/map.ts';
import { mapToJSON, parseMap } from '../src/sim/mapio.ts';
import { box } from '../src/sim/math.ts';

const mb = (kind: MapBox['kind'], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): MapBox => ({ kind, team: -1, ...box(x0, y0, z0, x1, y1, z1) });
const add = (d: EditorDoc, b: MapBox): EBox => {
  const e = { uid: d.nextUid++, ...b };
  d.boxes.push(e);
  return e;
};

/**
 * Blank arena turned attack/defend: generator in the middle, a wall across
 * x = 20 with one doorway (a gate that opens at stage 2), the console behind it.
 */
function smallAssault(): { d: EditorDoc; gate: number; s1: number; s2: number } {
  const d = docFromMap(blankMap('custom:ad', 'AD'));
  expect(d.mirrorX).toBe(true);
  setMode(d, 'assault');
  const gen = add(d, mb('generator', 0, 0, -1, 2, 3.2, 1));
  const con = add(d, mb('console', 30, 0, -1, 31, 1.3, 1));
  add(d, mb('wall', 20, 0, -26, 21, 8, -2));
  add(d, mb('wall', 20, 0, 2, 21, 8, 26));
  const s1 = addStage(d, gen.uid);
  const s2 = addStage(d, con.uid);
  for (const s of d.spawns) s.stages = [s1, s2];
  const gate = d.nextUid++;
  d.gates.push({ uid: gate, ...box(20, 0, -2, 21, 3.5, 2), opens: s2 });
  return { d, gate, s1, s2 };
}

describe('attack/defend in the map designer', () => {
  it('Deepcut opens as stages linked to its boxes and spawns, and saves back unchanged', () => {
    const m = makeMap('deepcut');
    const d = docFromMap(m);
    expect(d.mode).toBe('assault');
    expect(d.stages.map((s) => s.name)).toEqual(['Courtyard', 'Control hall']);
    expect(d.gates.length).toBe(7);
    // Objectives are the map's own generator / console boxes, not copies.
    expect(d.boxes.find((b) => b.uid === d.stages[0].box)?.kind).toBe('generator');
    expect(d.boxes.find((b) => b.uid === d.stages[1].box)?.kind).toBe('console');
    expect(d.boxes.length).toBe(m.boxes.length);
    // Every spawn serves a stage (the rear yard is the defenders' fallback in both); the back gates never open.
    expect(d.spawns.every((s) => s.stages?.length)).toBe(true);
    // Tubes and turrets are the map's own boxes, named; tube spawns are the defender spawns next to them.
    expect(d.boxes.filter((b) => b.kind === 'tube').map((b) => b.name)).toEqual(['North tube', 'South tube', 'North gallery tube', 'South gallery tube']);
    expect(d.boxes.filter((b) => b.kind === 'turret').length).toBe(4);
    // The power relay is the map's own box; it powers stage 2, its default (after the generator), so no list of its own.
    const relay = d.boxes.find((b) => b.kind === 'relay')!;
    expect(relay.name).toBe('Power relay');
    expect(relay.stages).toBeUndefined();
    expect(d.gates.filter((g) => g.opens === 0).length).toBe(3);
    expect(d.gates.filter((g) => g.opens === d.stages[1].uid).length).toBe(4);
    expect(mapToJSON(buildMap(d).map)).toBe(mapToJSON(m));
  });

  it('switching a map to attack/defend bakes the mirror and makes a stage per objective box', () => {
    const d = docFromMap(blankMap('custom:x', 'X'));
    add(d, mb('console', 30, 0, -1, 31, 1.3, 1)); // mirrored: a console at each end
    setMode(d, 'assault');
    expect(d.mirrorX).toBe(false);
    expect(d.stages.length).toBe(2);
    // West to east, the attackers' direction.
    const xs = d.stages.map((s) => d.boxes.find((b) => b.uid === s.box)!.min.x);
    expect(xs).toEqual([-31, 30]);
    expect(d.spawns.every((s) => s.stages?.length === 2)).toBe(true);
    // No mirroring while it's attack/defend.
    expect(setMirror(d, 'x', true)).toBe(0);
    expect(d.mirrorX).toBe(false);
  });

  it('builds the sim definition: objectives, spawns per side and stage, gate stages', () => {
    const { d, s1 } = smallAssault();
    const a = buildMap(d).map.assault!;
    expect(a.stages.map((s) => s.objective.kind)).toEqual(['generator', 'console']);
    expect(a.stages[1].objective.pos).toEqual({ x: 28.5, y: 0, z: 0 });
    expect(a.stages[0].attackSpawns.length).toBe(1);
    expect(a.stages[0].defendSpawns.length).toBe(1);
    expect(a.gates[0].opensAt).toBe(1);
    // The JSON loader accepts it.
    expect(parseMap(mapToJSON(buildMap(d).map)).assault?.stages.length).toBe(2);
    // Reordering keeps the gate on its stage; deleting the stage leaves it shut for good.
    moveStage(d, s1, 1);
    expect(buildMap(d).map.assault!.gates[0].opensAt).toBe(0);
    removeEnts(d, [`stage:${d.stages[0].uid}`]);
    expect(d.gates[0].opens).toBe(0);
    expect(d.spawns.every((s) => s.stages?.length === 1)).toBe(true);
    expect(buildMap(d).map.assault!.gates[0].opensAt).toBe(99);
  });

  it('plays as team deathmatch with no stages, or in tdm mode', () => {
    const { d } = smallAssault();
    setMode(d, 'tdm');
    expect(buildMap(d).map.assault).toBeUndefined();
    setMode(d, 'assault');
    expect(buildMap(d).map.assault?.stages.length).toBe(2);
    d.stages = [];
    expect(buildMap(d).map.assault).toBeUndefined();
    expect(stageChecks(d, buildMap(d)).map((i) => i.code)).toEqual(['no-stages']);
  });

  it('stage checks: missing objective, spawns, buried work spot, low gate, unused spawn', () => {
    const { d, gate } = smallAssault();
    expect(stageChecks(d, buildMap(d)).filter((i) => i.sev !== 'info')).toEqual([]);
    removeEnts(d, [`box:${d.stages[0].box}`]);
    expect(d.stages[0].box).toBe(0);
    d.stages[1].pos = { x: 30.5, y: 0, z: 0 }; // inside the console
    d.spawns[0].stages = [d.stages[1].uid]; // stage 1 loses its attacker spawn...
    d.spawns.push({ uid: d.nextUid++, team: 0, pos: { x: -30, y: 0, z: 10 }, yaw: 0, stages: [] }); // ...and this one serves nothing
    d.gates.find((g) => g.uid === gate)!.max.y = 1;
    const codes = stageChecks(d, buildMap(d)).map((i) => i.code);
    expect(codes).toContain('obj-none');
    expect(codes).toContain('obj-buried');
    expect(codes).toContain('stage-spawns');
    expect(codes).toContain('spawn-nostage');
    expect(codes).toContain('gate-low');
  });

  it('nav checks: attackers must reach each objective through the gates open at that stage', () => {
    const { d, gate } = smallAssault();
    const ok = validateMap(buildMap(d).map, null);
    expect(ok.issues.filter((i) => i.sev === 'error')).toEqual([]);
    // A gate that never opens shuts the attackers out of the console.
    d.gates.find((g) => g.uid === gate)!.opens = 0;
    const bad = validateMap(buildMap(d).map, null).issues.filter((i) => i.code === 'obj-unreachable');
    expect(bad.length).toBe(1);
    expect(bad[0].msg).toMatch(/Stage 2.*attackers/);
    expect(bad[0].ref).toEqual({ type: 'stage', index: 1 });
    // Deepcut is clean.
    expect(validateMap(makeMap('deepcut'), null).issues.filter((i) => i.sev === 'error')).toEqual([]);
  });

  it('upgrades an autosaved doc from before stage editing (assault carried as-is)', () => {
    const m = makeMap('deepcut');
    const cur = docFromMap(m);
    const legacy = structuredClone(cur) as Partial<EditorDoc> & { assault?: unknown };
    delete legacy.mode;
    delete legacy.stages;
    delete legacy.gates;
    for (const s of legacy.spawns!) delete s.stages;
    legacy.assault = structuredClone(m.assault);
    const up = upgradeDoc(legacy as EditorDoc);
    expect(up.stages.length).toBe(2);
    expect(mapToJSON(buildMap(up).map)).toBe(mapToJSON(m));
    // Plain tdm docs just gain the fields.
    const t = structuredClone(docFromMap(makeMap('yard'))) as Partial<EditorDoc>;
    delete t.mode;
    delete t.stages;
    delete t.gates;
    const tu = upgradeDoc(t as EditorDoc);
    expect(tu.mode).toBe('tdm');
    expect(tu.mirrorX).toBe(true);
  });

  it('a test match on the designer map reports how far the attackers got', () => {
    const { d } = smallAssault();
    const r = runPlaytest({ ...buildMap(d).map, id: 'custom:ad' }, { seconds: 40, seed: 1, difficulty: 'normal', teamSize: 3 });
    expect(r.assault).toBeDefined();
    expect(r.assault!.round).toBe(0);
    expect(r.assault!.stage).toBeGreaterThanOrEqual(0);
    expect(r.seconds).toBe(40);
  });
});
