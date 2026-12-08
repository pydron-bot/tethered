import { describe, expect, it } from 'vitest';
import { OBJECTIVES, stopwatchWinner, type AssaultDef, type RoundResult } from '../src/sim/assault.ts';
import { makeMap, type GameMap } from '../src/sim/map.ts';
import { Role } from '../src/sim/roles.ts';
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

  it('hacking: uncontested progress, contest pauses it; hacked, then held, completes the round', () => {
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
    // Hacked: now the hold.
    expect(a.held).toBe(true);
    expect(a.results.length).toBe(0);
    expect(a.progress()).toBeGreaterThanOrEqual(0.5);
    run(Math.round((OBJECTIVES.holdTime + 0.2) / TICK));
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
    a.held = true;
    a.holdT = OBJECTIVES.holdTime - 0.01;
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

/** The test map plus base systems: a spawn tube by the defenders' stage-1 spawn, a turret facing the attackers. */
function systemsMap(): GameMap {
  const m = testMap();
  const a = m.assault!;
  const tube = box(16, 0, 12, 18, 2.8, 14);
  const tur = box(12, 0, -9, 13, 1.4, -8);
  m.boxes.push({ ...tube, kind: 'tube', team: -1 }, { ...tur, kind: 'turret', team: -1 });
  const tubeSpawn = { pos: { x: 15, y: 0, z: 16 }, yaw: Math.PI / 2 };
  a.tubes = [{ name: 'Tube', box: tube, spawns: [tubeSpawn], stages: [0] }];
  a.turrets = [{ name: 'Turret', box: tur, stages: [0, 1] }];
  m.spawns[1].push(tubeSpawn);
  return m;
}

function sysSetup(roles = false) {
  const w = new World(systemsMap(), { seed: 1, roles });
  const atk = w.addPlayer('A', 0, false);
  const def = w.addPlayer('D', 1, false, Role.Engineer);
  const run = (ticks: number, a: Partial<Input> = {}, d: Partial<Input> = {}) => {
    for (let i = 0; i < ticks; i++) w.step([{ ...idleInput(atk.yaw, atk.pitch), ...a }, { ...idleInput(def.yaw, def.pitch), ...d }]);
  };
  run(1);
  return { w, a: w.assault!, atk, def, run };
}

describe('base systems (spawn tubes, turrets, power)', () => {
  it('defenders re-tether at a live tube; with it shot out, at the stage fallback; an Engineer brings it back', () => {
    const { w, a, atk, def, run } = sysSetup(true);
    const tube = a.systems.find((s) => s.kind === 'tube')!;
    expect(def.pos).toMatchObject({ x: 15, z: 16 });
    // The attacker shoots it out from the side (yaw 0 = facing -z).
    atk.pos = { x: 17, y: 0, z: 24 };
    run(Math.round(4 / TICK), { yaw: 0, pitch: -0.05, fire: true });
    expect(tube.down).toBe(true);
    expect(a.spawnPoints(def.team)[0].pos).toMatchObject({ x: 15, z: 10 });
    w.damage(def, 500, atk, 'carbine', false);
    run(Math.round((def.respawnAt - w.time + 0.1) / TICK));
    expect(def.alive).toBe(true);
    expect(def.pos).toMatchObject({ x: 15, z: 10 });
    // Engineers repair it; back online at onlineAt.
    atk.pos = { x: -30, y: 0, z: -30 };
    def.pos = { x: 15.5, y: 0, z: 13 };
    run(Math.round((OBJECTIVES.repairDelay + (OBJECTIVES.systems.onlineAt * tube.max) / OBJECTIVES.systems.repairRate + 0.5) / TICK));
    expect(tube.down).toBe(false);
    expect(a.spawnPoints(def.team)[0].pos).toMatchObject({ x: 15, z: 16 });
  });

  it('only Engineers repair systems when roles are on', () => {
    const w = new World(systemsMap(), { seed: 1, roles: true });
    w.addPlayer('A', 0, false);
    const def = w.addPlayer('D', 1, false, Role.Assault);
    w.step([]);
    const tube = w.assault!.systems[0];
    tube.health = 10;
    tube.down = true;
    def.pos = { x: 15.5, y: 0, z: 13 };
    for (let i = 0; i < Math.round(8 / TICK); i++) w.step([]);
    expect(tube.health).toBe(10);
  });

  it('a turret fires on attackers in its field of fire, not behind it, and stops when shot out', () => {
    const { w, a, atk, run } = sysSetup();
    const tur = a.systems.find((s) => s.kind === 'turret')!;
    const shots = () => {
      let n = 0;
      for (let i = 0; i < Math.round(3 / TICK); i++) {
        run(1);
        for (const e of w.events) if (e.type === 'turretShot') n++;
      }
      return n;
    };
    // Behind it (east): nothing.
    atk.pos = { x: 25, y: 0, z: -8.5 };
    expect(shots()).toBe(0);
    // In front (west): it opens up, and the hits are base-turret damage.
    atk.pos = { x: 0, y: 0, z: -8.5 };
    let hits = 0;
    for (let i = 0; i < Math.round(3 / TICK); i++) {
      run(1);
      for (const e of w.events) if (e.type === 'hit' && e.kind === 'turret') hits++;
    }
    expect(hits).toBeGreaterThan(0);
    // Blasts hurt it; shot out, it's silent.
    w.explode({ x: 11.8, y: 0.7, z: -8.5 }, 'rocket', atk);
    expect(tur.health).toBeLessThan(tur.max);
    tur.health = 1;
    w.explode({ x: 11.8, y: 0.7, z: -8.5 }, 'rocket', atk);
    expect(tur.down).toBe(true);
    atk.health = 100;
    expect(shots()).toBe(0);
  });

  it('power: the generator falling darks the base; defenders rebuild the wreck; attackers can cut it again', () => {
    const { w, a, atk, def, run } = sysSetup();
    const tur = a.systems.find((s) => s.kind === 'turret')!;
    expect(a.powered).toBe(true);
    a.genHealth = 1;
    atk.pos = { x: 0, y: 0, z: 0 };
    run(5, { yaw: -Math.PI / 2, fire: true });
    expect(a.stage).toBe(1);
    expect(a.powered).toBe(false);
    expect(a.genFallen).toBe(true);
    expect(a.systemActive(tur)).toBe(false);
    // A defender at the wreck rebuilds it: power's back at restoreAt.
    atk.pos = { x: -30, y: 0, z: 30 };
    def.pos = { x: 12, y: 0, z: 0 };
    const need = OBJECTIVES.repairDelay + (OBJECTIVES.restoreAt * a.genMax) / OBJECTIVES.repairRate + 0.5;
    run(Math.round(need / TICK));
    expect(a.powered).toBe(true);
    expect(a.systemActive(tur)).toBe(true);
    expect(a.stage).toBe(1);
    // Shooting the rebuilt generator out again cuts the power (and takes no stage).
    def.pos = { x: 30, y: 0, z: 30 };
    a.genHealth = 1;
    atk.pos = { x: 0, y: 0, z: 0 };
    run(5, { yaw: -Math.PI / 2, fire: true });
    expect(a.powered).toBe(false);
    expect(a.stage).toBe(1);
    expect(w.score[0]).toBe(1);
  });

  it('relay power: a later stage runs on its relays; shot out, the base goes dark; repaired, it comes back', () => {
    const m = systemsMap();
    const rb = box(36, 0, -12, 38, 2, -10);
    m.boxes.push({ ...rb, kind: 'relay', team: -1 });
    m.assault!.relays = [{ name: 'Relay', box: rb, stages: [1] }];
    const w = new World(m, { seed: 1 });
    const atk = w.addPlayer('A', 0, false);
    const def = w.addPlayer('D', 1, false);
    const ev: string[] = [];
    const run = (ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        w.step([idleInput(atk.yaw, atk.pitch), idleInput(def.yaw, def.pitch)]);
        for (const e of w.events) if (e.type === 'assault') ev.push(e.what);
      }
    };
    run(1);
    const a = w.assault!;
    const relay = a.systems.find((s) => s.kind === 'relay')!;
    const tur = a.systems.find((s) => s.kind === 'turret')!;
    expect(a.relayPowered).toBe(false);
    // The generator falls: stage 2 has its own power.
    a.genHealth = 1;
    a.damageGen(w, atk, 10, 'shot', { x: 10, y: 1, z: 0 });
    expect(a.stage).toBe(1);
    expect(a.relayPowered).toBe(true);
    expect(a.powered).toBe(true);
    expect(a.systemActive(tur)).toBe(true);
    expect(a.shootable(atk.team)).toBeNull();
    // Shoot the relay out: dark.
    a.damageSystem(w, relay, atk, relay.max + 1, 'shot', { x: 37, y: 1, z: -11 });
    expect(relay.down).toBe(true);
    expect(a.powered).toBe(false);
    expect(a.systemActive(tur)).toBe(false);
    expect(w.events.some((e) => e.type === 'assault' && e.what === 'powerDown')).toBe(true);
    // A defender repairs it: power's back.
    atk.pos = { x: -30, y: 0, z: 30 };
    def.pos = { x: 37, y: 0, z: -8.5 };
    run(Math.round((OBJECTIVES.repairDelay + (OBJECTIVES.systems.onlineAt * relay.max) / OBJECTIVES.systems.repairRate + 0.5) / TICK));
    expect(relay.down).toBe(false);
    expect(a.powered).toBe(true);
    expect(ev).toContain('powerUp');
  });

  it('hold: defenders resecure a hacked console; attackers in the zone wind it back; overtime plays on', () => {
    const { w, a, atk, def, run } = sysSetup();
    a.genHealth = 1;
    atk.pos = { x: 0, y: 0, z: 0 };
    run(5, { yaw: -Math.PI / 2, fire: true });
    a.hack = 0.999;
    atk.pos = { x: 29.5, y: 0, z: 1 };
    def.pos = { x: 38, y: 0, z: 10 };
    run(3);
    expect(a.held).toBe(true);
    // Defender alone in the zone: resecure builds...
    atk.pos = { x: 0, y: 0, z: 20 };
    def.pos = { x: 29.5, y: 0, z: -1 };
    run(Math.round((OBJECTIVES.resecureTime * 0.5) / TICK));
    const r = a.resecure;
    expect(r).toBeGreaterThan(0.4);
    // ...an attacker alone winds it back.
    def.pos = { x: 38, y: 0, z: 10 };
    atk.pos = { x: 29.5, y: 0, z: 1 };
    run(Math.round(1 / TICK));
    expect(a.resecure).toBeLessThan(r);
    // The clock runs out mid-hold: overtime.
    a.clock = 0.05;
    run(10);
    expect(a.overtime).toBe(true);
    expect(a.results.length).toBe(0);
    // Defenders re-tether slower while it's held.
    w.damage(def, 500, atk, 'carbine', false);
    expect(def.respawnAt - w.time).toBeGreaterThan(OBJECTIVES.defenderDelay + OBJECTIVES.holdDelay);
    // Resecured in overtime: the round ends there.
    run(Math.round((def.respawnAt - w.time + 0.1) / TICK));
    a.holdT = 0;
    atk.pos = { x: 0, y: 0, z: 20 };
    def.pos = { x: 29.5, y: 0, z: -1 };
    run(Math.round((OBJECTIVES.resecureTime + 1) / TICK));
    expect(a.held).toBe(false);
    expect(a.results.length).toBe(1);
    expect(a.results[0]).toMatchObject({ stages: 1, done: false });
  });

  it('map JSON keeps tubes and turrets (and rejects bad stage lists)', () => {
    const m = systemsMap();
    m.assault!.turrets![0].arc = 60;
    const back = parseMap(mapToJSON(m));
    expect(back.assault!.tubes!.length).toBe(1);
    expect(back.assault!.turrets![0].arc).toBe(60);
    expect(mapToJSON(back)).toBe(mapToJSON(m));
    const bad = JSON.parse(mapToJSON(m));
    bad.assault.turrets[0].stages = [-1];
    expect(() => parseMap(bad)).toThrow(/stage/);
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
      for (const t of a.tubes ?? []) {
        if (!t.stages.includes(si)) continue;
        for (const sp of t.spawns) expect(findPath(nav, nearestNode(nav, sp.pos), obj), `stage ${si} ${t.name} ${sp.pos.x},${sp.pos.z}`).not.toBeNull();
      }
      // Power relays: attackers can get at them through the gates as they are, defenders can repair them.
      for (const r of a.relays ?? []) {
        if (!r.stages.includes(si)) continue;
        const rn = nearestNode(nav, { x: (r.box.min.x + r.box.max.x) / 2, y: 0, z: r.box.max.z + 1 });
        expect(findPath(nav, nearestNode(nav, st.attackSpawns[0].pos), rn, undefined, closed), `stage ${si} attackers to ${r.name}`).not.toBeNull();
        expect(findPath(nav, nearestNode(nav, st.defendSpawns[0].pos), rn), `stage ${si} defenders to ${r.name}`).not.toBeNull();
      }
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
