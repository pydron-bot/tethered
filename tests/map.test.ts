import { describe, expect, it } from 'vitest';
import { DEFAULT_MAP, makeMap, MAPS, type GameMap } from '../src/sim/map.ts';
import { Match } from '../src/sim/match.ts';
import { distXZ, type V3 } from '../src/sim/math.ts';
import { buildNav, findPath, nearestNode, type NavGraph } from '../src/sim/nav.ts';

function onPad(map: GameMap, p: V3): boolean {
  return map.pads.some((pd) => p.x >= pd.zone.min.x && p.x <= pd.zone.max.x && p.z >= pd.zone.min.z && p.z <= pd.zone.max.z);
}

/** Nodes that can get back to `to` (reverse reachability). */
function canReach(nav: NavGraph, to: number): Uint8Array {
  const rev: number[][] = nav.nodes.map(() => []);
  nav.nodes.forEach((n, i) => n.links.forEach((l) => rev[l.to].push(i)));
  const ok = new Uint8Array(nav.nodes.length);
  ok[to] = 1;
  const stack = [to];
  while (stack.length) {
    const c = stack.pop()!;
    for (const p of rev[c]) {
      if (!ok[p]) {
        ok[p] = 1;
        stack.push(p);
      }
    }
  }
  return ok;
}

for (const id of Object.keys(MAPS)) {
  describe(`map ${id}`, () => {
    const map = makeMap(id);
    const nav = buildNav(map);
    const key = (p: V3) => `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;

    // Attack/defend maps are lopsided on purpose (fairness comes from swapping sides).
    it.skipIf(!!map.assault)('is mirrored in x (fair for both teams)', () => {
      const boxes = new Set(map.boxes.map((b) => `${b.kind}|${b.team}|${key(b.min)}|${key(b.max)}`));
      for (const b of map.boxes) {
        const team = b.team < 0 ? -1 : 1 - b.team;
        const m = `${b.kind}|${team}|${key({ x: -b.max.x, y: b.min.y, z: b.min.z })}|${key({ x: -b.min.x, y: b.max.y, z: b.max.z })}`;
        expect(boxes.has(m), `mirror of ${b.kind} ${key(b.min)}`).toBe(true);
      }
      const picks = new Set(map.pickups.map((p) => `${p.kind}|${key(p.pos)}|${p.respawn}`));
      for (const p of map.pickups) expect(picks.has(`${p.kind}|${key({ ...p.pos, x: -p.pos.x })}|${p.respawn}`)).toBe(true);
      expect(map.spawns[0].length).toBe(map.spawns[1].length);
      const s1 = new Set(map.spawns[1].map((s) => key(s.pos)));
      for (const s of map.spawns[0]) expect(s1.has(key({ ...s.pos, x: -s.pos.x }))).toBe(true);
      const pads = new Set(map.pads.map((p) => `${key(p.zone.min)}|${key(p.launch)}`));
      for (const p of map.pads) expect(pads.has(`${key({ ...p.zone.min, x: -p.zone.max.x })}|${key({ ...p.launch, x: -p.launch.x })}`)).toBe(true);
    });

    it('nav: no traps — every reachable node can get back to both bases', () => {
      for (const team of [0, 1]) {
        const home = nearestNode(nav, map.spawns[team][0].pos);
        const back = canReach(nav, home);
        const traps = nav.nodes.filter((n, i) => !n.dead && !back[i]).map((n) => key(n.pos));
        expect(traps).toEqual([]);
      }
    });

    it('nav: no walled-off ground (every floor-level spot is reachable)', () => {
      const lost = nav.nodes.filter((n) => n.dead && n.pos.y < 0.01 && !onPad(map, n.pos)).map((n) => key(n.pos));
      expect(lost).toEqual([]);
    });

    it('nav: every pickup and spawn is on the graph and reachable from both bases', () => {
      const spots = [...map.pickups.map((p) => ({ what: p.kind, pos: p.pos })), ...map.spawns.flat().map((s) => ({ what: 'spawn', pos: s.pos }))];
      for (const team of [0, 1]) {
        const home = nearestNode(nav, map.spawns[team][0].pos);
        for (const s of spots) {
          const n = nearestNode(nav, s.pos);
          const at = nav.nodes[n].pos;
          const label = `${s.what} at ${key(s.pos)}`;
          expect(distXZ(at, s.pos) + Math.abs(at.y - s.pos.y), label).toBeLessThan(0.5);
          expect(findPath(nav, home, n), label).not.toBeNull();
          expect(findPath(nav, n, home), label).not.toBeNull();
        }
      }
    });
  });
}

describe('Ore Terminal (default 8v8 map)', () => {
  const map = makeMap();
  const area = (m: GameMap) => {
    const f = m.boxes.find((b) => b.kind === 'floor')!;
    return (f.max.x - f.min.x) * (f.max.z - f.min.z);
  };

  it('is the default, much bigger than Refinery Yard, with enough spawns for 8 a side', () => {
    expect(DEFAULT_MAP).toBe('terminal');
    expect(map.id).toBe('terminal');
    expect(area(map)).toBeGreaterThan(area(makeMap('yard')) * 2.5);
    for (const team of map.spawns) expect(team.length).toBeGreaterThanOrEqual(10);
    expect(makeMap('nope').id).toBe('terminal');
  });

  it('has upper levels the bots can use: every jump pad launches onto something higher', () => {
    const nav = buildNav(map);
    for (const pd of map.pads) {
      const pads = nav.nodes.filter((n) => !n.dead && n.pad && onPad(map, n.pos) && n.pos.x >= pd.zone.min.x && n.pos.x <= pd.zone.max.x && n.pos.z >= pd.zone.min.z && n.pos.z <= pd.zone.max.z);
      const up = pads.some((n) => n.links.some((l) => nav.nodes[l.to].pos.y > 3.5));
      expect(up, `pad at ${pd.zone.min.x},${pd.zone.min.z}`).toBe(true);
    }
  });

  it('an 8v8 bot match plays out: kills on both sides, every bot moves', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 5, scoreLimit: 999 });
    const w = m.world;
    expect(w.map.id).toBe('terminal');
    expect(w.players.length).toBe(16);
    const travelled = new Array(w.players.length).fill(0);
    for (let i = 0; i < 60 * 60; i++) {
      const before = w.players.map((p) => ({ ...p.pos }));
      m.step();
      w.players.forEach((p, j) => {
        if (p.alive) travelled[j] += distXZ(p.pos, before[j]);
      });
    }
    expect(w.score[0]).toBeGreaterThan(5);
    expect(w.score[1]).toBeGreaterThan(5);
    for (const t of travelled) expect(t).toBeGreaterThan(50);
    // A minute of 8v8 takes ~3-5 s; more when the box is busy.
  }, 20000);
});
