import { describe, expect, it } from 'vitest';
import { OBJECTIVES, stopwatchWinner, type AssaultDef, type RoundResult } from '../src/sim/assault.ts';
import { makeMap, type GameMap } from '../src/sim/map.ts';
import { mapToJSON, parseMap } from '../src/sim/mapio.ts';
import { box } from '../src/sim/math.ts';
import { Match } from '../src/sim/match.ts';
import { buildNav, findPath, markGates, nearestNode } from '../src/sim/nav.ts';
import { TICK, World, idleInput, type Input, type Player } from '../src/sim/world.ts';
import { walledFlat } from './flatmap.ts';

/**
 * A small attack/defend test map: generator at x 10, a wall at x 20 with a
 * shield gate (opens at stage 1), console at x 30 behind it.
 */
function testMap(): GameMap {
  const m = walledFlat(40, true);
  const gen = box(9, 0, -1, 11, 2, 1);
  const con = box(31, 0, -0.5, 32, 1.2, 0.5);
  m.boxes.push({ ...gen, kind: 'generator', team: -1 }, { ...con, kind: 'console', team: -1 });
  m.boxes.push({ ...box(20, 0, -40, 21, 4, -2), kind: 'wall', team: -1 }, { ...box(20, 0, 2, 21, 4, 40), kind: 'wall', team: -1 });
  const att = (x: number, z: number) => ({ pos: { x, y: 0, z }, yaw: -Math.PI / 2 });
  const def = (x: number, z: number) => ({ pos: { x, y: 0, z }, yaw: Math.PI / 2 });
  const assault: AssaultDef = {
    stages: [
      { name: 'One', time: 60, objective: { kind: 'generator', name: 'Gen', box: gen, pos: { x: 10, y: 0, z: 2 } }, attackSpawns: [att(-30, 0)], defendSpawns: [def(15, 10)] },
      { name: 'Two', time: 45, objective: { kind: 'console', name: 'Console', box: con, pos: { x: 29.5, y: 0, z: 0 } }, attackSpawns: [att(0, 0)], defendSpawns: [def(35, 10)] },
    ],
    gates: [{ box: box(20, 0, -2, 21, 4, 2), opensAt: 1 }],
  };
  m.spawns = [assault.stages.flatMap((s) => s.attackSpawns), assault.stages.flatMap((s) => s.defendSpawns)];
  m.assault = assault;
  m.id = 'test-assault';
  return m;
}

function setup(): { w: World; atk: Player; def: Player; run: (ticks: number, a?: Partial<Input>, d?: Partial<Input>) => void } {
  const w = new World(testMap(), { seed: 1 });
  const atk = w.addPlayer('A', 0, false);
  const def = w.addPlayer('D', 1, false);
  const run = (ticks: number, a: Partial<Input> = {}, d: Partial<Input> = {}) => {
    for (let i = 0; i < ticks; i++) w.step([{ ...idleInput(atk.yaw, atk.pitch), ...a }, { ...idleInput(def.yaw, def.pitch), ...d }]);
  };
  return { w, atk, def, run };
}

describe('attack / defend', () => {
  it('spawns each side at its stage spawns; Local 9 attacks first', () => {
    const { w, atk, def } = setup();
    expect(w.assault!.attackers).toBe(0);
    expect(atk.pos.x).toBe(-30);
    expect(def.pos.x).toBe(15);
    expect(w.timeLeft()).toBe(60);
  });

  it('only attackers damage the generator; explosives and EMP hit it harder; defenders repair it', () => {
    const { w, atk, def, run } = setup();
    const a = w.assault!;
    // Attacker at x 0 facing +x (yaw -PI/2) shoots the generator.
    atk.pos = { x: 0, y: 0, z: 0 };
    run(30, { yaw: -Math.PI / 2, fire: true });
    const afterShots = a.genHealth;
    expect(afterShots).toBeLessThan(a.genMax);
    // The defender's shots do nothing to it.
    def.pos = { x: 4, y: 0, z: 0 };
    atk.pos = { x: -30, y: 0, z: 20 };
    run(30, {}, { yaw: -Math.PI / 2, fire: true });
    expect(a.genHealth).toBeGreaterThanOrEqual(afterShots);
    // Blast on the generator counts extra.
    const before = a.genHealth;
    w.explode({ x: 8.9, y: 1, z: 0 }, 'rocket', atk);
    expect(before - a.genHealth).toBeGreaterThan(100 * OBJECTIVES.blastMult * 0.95);
    expect(before - a.genHealth).toBeLessThanOrEqual(100 * OBJECTIVES.blastMult);
    // A defender next to it repairs once it's quiet.
    def.pos = { x: 12, y: 0, z: 0 };
    const low = a.genHealth;
    run(Math.round((OBJECTIVES.repairDelay + 1) / TICK));
    expect(a.genHealth).toBeGreaterThan(low);
  });

  it('the generator falling opens the gate, adds time and moves the spawns', () => {
    const { w, atk, run } = setup();
    const a = w.assault!;
    a.genHealth = 1;
    atk.pos = { x: 0, y: 0, z: 0 };
    const clock = a.clock;
    run(5, { yaw: -Math.PI / 2, fire: true });
    expect(a.stage).toBe(1);
    expect(w.score[0]).toBe(1);
    expect(a.gates[0].closed).toBe(false);
    expect(a.clock).toBeGreaterThan(clock + 40);
    expect(a.spawnPoints(0)[0].pos.x).toBe(0);
  });

  it('a closed gate stops attackers and shots, lets defenders through', () => {
    const { w, atk, def, run } = setup();
    atk.pos = { x: 18, y: 0, z: 0 };
    def.pos = { x: 23, y: 0, z: 0 };
    run(90, { yaw: -Math.PI / 2, mz: 1 }, { yaw: -Math.PI / 2, mz: -1 });
    expect(atk.pos.x).toBeLessThan(20);
    expect(def.pos.x).toBeLessThan(20); // walked back through it
    // Shots stop at it.
    expect(w.col.clear({ x: 18, y: 1, z: 0 }, { x: 24, y: 1, z: 0 })).toBe(false);
  });

  it('hacking: uncontested progress, contest pauses it, done completes the round', () => {
    const { w, atk, def, run } = setup();
    const a = w.assault!;
    a.genHealth = 1;
    atk.pos = { x: 0, y: 0, z: 0 };
    run(5, { yaw: -Math.PI / 2, fire: true });
    expect(a.stage).toBe(1);
    atk.pos = { x: 29.5, y: 0, z: 1 };
    def.pos = { x: 38, y: 0, z: 10 };
    run(Math.round(3 / TICK));
    const p3 = a.hack;
    expect(p3).toBeCloseTo(3 / OBJECTIVES.hackTime, 1);
    def.pos = { x: 29.5, y: 0, z: -1 };
    run(60);
    expect(a.hack).toBeCloseTo(p3, 3);
    def.pos = { x: 38, y: 0, z: 10 };
    run(Math.round(OBJECTIVES.hackTime / TICK));
    expect(a.results.length).toBe(1);
    expect(a.results[0]).toMatchObject({ attackers: 0, stages: 2, done: true });
    expect(a.phase).toBe('intermission');
    expect(atk.alive).toBe(false);
  });

  it('swaps sides after the break; round 2 ends early once it is decided', () => {
    const { w, atk, def, run } = setup();
    const a = w.assault!;
    a.genHealth = 1;
    atk.pos = { x: 0, y: 0, z: 0 };
    run(5, { yaw: -Math.PI / 2, fire: true });
    // Run out the clock on stage 2: round 1 = 1 stage.
    run(Math.round((a.clock + 0.5) / TICK));
    expect(a.results[0]).toMatchObject({ attackers: 0, stages: 1, done: false });
    run(Math.round((OBJECTIVES.intermission + 0.5) / TICK));
    expect(a.round).toBe(1);
    expect(a.attackers).toBe(1);
    expect(def.alive && atk.alive).toBe(true);
    expect(def.pos.x).toBe(-30); // Cassius Ore at the attack spawn
    expect(atk.pos.x).toBe(15);
    expect(a.gates[0].closed).toBe(true);
    expect(a.gates[0].pass).toBe(0);
    // Cassius takes the generator and then gets the console: more stages, they win as soon as it falls.
    a.genHealth = 1;
    def.pos = { x: 0, y: 0, z: 0 };
    run(5, {}, { yaw: -Math.PI / 2, fire: true });
    expect(a.stage).toBe(1);
    expect(w.over).toBe(false);
    a.hack = 0.999;
    def.pos = { x: 29.5, y: 0, z: 0 };
    atk.pos = { x: 38, y: 0, z: 10 };
    run(5);
    expect(w.over).toBe(true);
    expect(w.winner).toBe(1);
  });

  it('stopwatch: stages, then time, then progress', () => {
    const r = (attackers: number, stages: number, progress: number, time: number, done = false): RoundResult => ({ attackers, stages, progress, time, done });
    expect(stopwatchWinner(r(0, 1, 0.5, 300), r(1, 2, 0, 200, true))).toBe(1);
    expect(stopwatchWinner(r(0, 2, 0, 250, true), r(1, 2, 0, 260, true))).toBe(0);
    expect(stopwatchWinner(r(0, 1, 0.4, 540), r(1, 1, 0.2, 540))).toBe(0);
    expect(stopwatchWinner(r(0, 0, 0, 300), r(1, 0, 0, 300))).toBe(-1);
  });

  it('kills count for the frames but not the team score', () => {
    const { w, atk, def } = setup();
    w.damage(def, 500, atk, 'carbine', false);
    expect(atk.kills).toBe(1);
    expect(w.score).toEqual([0, 0]);
    expect(def.respawnAt - w.time).toBeGreaterThan(OBJECTIVES.defenderDelay);
  });

  it('nav: gate links are tagged and closed to attackers only', () => {
    const map = testMap();
    const nav = buildNav(map);
    markGates(nav, map.assault!.gates);
    const from = nearestNode(nav, { x: 0, y: 0, z: 0 });
    const to = nearestNode(nav, { x: 30, y: 0, z: 0 });
    expect(findPath(nav, from, to, undefined, () => true)).toBeNull();
    expect(findPath(nav, from, to, undefined, () => false)).not.toBeNull();
  });

  it('map JSON keeps the assault definition', () => {
    const m = makeMap('deepcut');
    const back = parseMap(mapToJSON(m));
    expect(back.assault?.stages.length).toBe(2);
    expect(back.assault?.gates.length).toBe(m.assault!.gates.length);
    expect(mapToJSON(back)).toBe(mapToJSON(m));
    expect(() => parseMap({ ...JSON.parse(mapToJSON(m)), assault: { stages: [] } })).toThrow(/stage/);
  });
});

describe('Deepcut Station (attack/defend)', () => {
  const map = makeMap('deepcut');
  const nav = buildNav(map);
  markGates(nav, map.assault!.gates);
  const a = map.assault!;

  it('every stage: attackers reach the objective with the gates as they are; defenders too', () => {
    a.stages.forEach((st, si) => {
      const closed = (l: { gate?: number }) => a.gates[l.gate!].opensAt > si;
      const obj = nearestNode(nav, st.objective.pos);
      for (const sp of st.attackSpawns) expect(findPath(nav, nearestNode(nav, sp.pos), obj, undefined, closed), `stage ${si} attack spawn ${sp.pos.x},${sp.pos.z}`).not.toBeNull();
      for (const sp of st.defendSpawns) expect(findPath(nav, nearestNode(nav, sp.pos), obj), `stage ${si} defend spawn ${sp.pos.x},${sp.pos.z}`).not.toBeNull();
      // The defenders' rear yard stays shut to attackers.
      expect(findPath(nav, nearestNode(nav, st.attackSpawns[0].pos), nearestNode(nav, { x: 80, y: 0, z: 0 }), undefined, closed)).toBeNull();
    });
  });

  it('a bot match plays out both rounds and someone works the objectives', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 2, map: 'deepcut' });
    const w = m.world;
    let objHits = 0;
    // Two full rounds run ~21 min of clock (5:45 + 4:35 a round) plus breaks.
    while (!w.over && w.time < 1500) {
      m.step();
      for (const e of w.events) if (e.type === 'objHit') objHits++;
    }
    expect(w.over).toBe(true);
    expect(w.assault!.results.length).toBe(2);
    expect(objHits).toBeGreaterThan(20);
  }, 90_000);
});
