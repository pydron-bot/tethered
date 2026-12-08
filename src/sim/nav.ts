// Bot navigation graph. Nodes are sampled on the walkable tops of the map's
// boxes (plus every pickup and spawn point); a link A→B exists only if a frame
// steering from A towards B with the real movement code actually arrives.
// Drops off ledges and jump-pad flights become one-way links for free.

import type { GameMap } from './map.ts';
import { heightAt } from './terrain.ts';
import { distXZ, rayBox, type Box, type V3 } from './math.ts';
import { accelerate, applyPads, bodyBox, Collider, HEIGHT, RADIUS, type Body, MOVE } from './physics.ts';

export interface NavNode {
  pos: V3;
  links: NavLink[];
  /** Node sits on a jump pad. */
  pad: boolean;
  /** Can't be reached from the spawns (e.g. the top of a tall crate). */
  dead: boolean;
}

export interface NavLink {
  to: number;
  cost: number;
  /** Jump at the start of this link. */
  jump: boolean;
  /** Attack/defend: the shield gate this link passes through (index into the map's gates), if any. */
  gate?: number;
}

export interface NavGraph {
  nodes: NavNode[];
}

const SPACING = 2;
const SIM_DT = 1 / 30;

function onPad(map: GameMap, p: V3): boolean {
  return map.pads.some((pd) => p.x >= pd.zone.min.x && p.x <= pd.zone.max.x && p.z >= pd.zone.min.z && p.z <= pd.zone.max.z && p.y < 0.5);
}

/** Can a frame steering from a reach b? Returns travel time or -1. */
export function walkTest(map: GameMap, col: Collider, a: V3, b: V3, jump = false): number {
  const body: Body = { pos: { ...a }, vel: { x: 0, y: jump ? MOVE.jump : 0, z: 0 }, onGround: !jump, height: HEIGHT };
  const d0 = distXZ(a, b);
  const maxT = (d0 / MOVE.run) * 1.8 + 1.4 + Math.max(0, a.y - b.y) * 0.15;
  let launched = false;
  for (let t = 0; t < maxT; t += SIM_DT) {
    const dx = b.x - body.pos.x;
    const dz = b.z - body.pos.z;
    const dd = Math.hypot(dx, dz);
    // Arrival steering: slow down near the target so drops don't overshoot.
    const sp = Math.min(MOVE.run, dd * 4);
    const wx = dd > 1e-3 ? (dx / dd) * sp : 0;
    const wz = dd > 1e-3 ? (dz / dd) * sp : 0;
    accelerate(body, wx, wz, SIM_DT, false);
    if (!body.onGround) body.vel.y -= MOVE.gravity * SIM_DT;
    col.move(body, SIM_DT);
    if (body.pos.y < map.killY) return -1;
    // Height tolerance just over one step: on a staircase the frame stands on the next step up.
    if (body.onGround && distXZ(body.pos, b) < 0.6 && Math.abs(body.pos.y - b.y) < 0.6) return t;
    if (applyPads(map, body)) launched = true;
    // Gave up: stuck against something, not making progress.
    if (!launched && !jump && body.onGround && t > 0.6 && distXZ(body.pos, b) > d0 + 1) return -1;
  }
  return -1;
}

export function buildNav(map: GameMap, col = new Collider(map)): NavGraph {
  const nodes: NavNode[] = [];
  const seen = new Set<string>();
  const valid = (p: V3) => !col.overlaps(bodyBox({ x: p.x, y: p.y + 0.02, z: p.z }, HEIGHT - 0.05, 0.12));
  const addNode = (p: V3) => {
    const k = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;
    if (seen.has(k) || !valid(p)) return;
    // Must be standing on something.
    if (col.groundBelow({ x: p.x, y: p.y + 0.01, z: p.z }, 0.05) === null) return;
    seen.add(k);
    nodes.push({ pos: p, links: [], pad: onPad(map, p), dead: false });
  };

  for (const b of map.boxes) {
    const y = b.max.y;
    if (b.kind === 'wall' || b.kind === 'slag') continue;
    const x0 = Math.ceil((b.min.x + 0.15 - 1) / SPACING) * SPACING + 1;
    const z0 = Math.ceil((b.min.z + 0.15 - 1) / SPACING) * SPACING + 1;
    for (let x = x0; x <= b.max.x - 0.15; x += SPACING) {
      for (let z = z0; z <= b.max.z - 0.15; z += SPACING) addNode({ x, y, z });
    }
  }
  // Open ground: a node every SPACING on the terrain (where nothing stands on it).
  if (map.terrain) {
    const t = map.terrain;
    const x1 = t.x0 + (t.nx - 1) * t.cell;
    const z1 = t.z0 + (t.nz - 1) * t.cell;
    for (let x = Math.ceil((t.x0 - 1) / SPACING) * SPACING + 1; x <= x1; x += SPACING) {
      for (let z = Math.ceil((t.z0 - 1) / SPACING) * SPACING + 1; z <= z1; z += SPACING) addNode({ x, y: heightAt(t, x, z), z });
    }
  }
  for (const pk of map.pickups) addNode({ ...pk.pos });
  for (const team of map.spawns) for (const s of team) addNode({ ...s.pos });
  for (const pd of map.pads) addNode({ x: (pd.zone.min.x + pd.zone.max.x) / 2, y: 0, z: (pd.zone.min.z + pd.zone.max.z) / 2 });

  // Bucket nodes into ground cells so each node only looks at nearby ones.
  const CELL_N = 6;
  const grid = new Map<number, number[]>();
  const cellKey = (cx: number, cz: number) => (cx + 1000) * 2000 + (cz + 1000);
  nodes.forEach((n, i) => {
    const k = cellKey(Math.floor(n.pos.x / CELL_N), Math.floor(n.pos.z / CELL_N));
    let list = grid.get(k);
    if (!list) grid.set(k, (list = []));
    list.push(i);
  });
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const r = a.pad ? 2 : 1; // pads reach 12 m, everything else 4.5 m
    const cx = Math.floor(a.pos.x / CELL_N);
    const cz = Math.floor(a.pos.z / CELL_N);
    const near: number[] = [];
    for (let ix = cx - r; ix <= cx + r; ix++) for (let iz = cz - r; iz <= cz + r; iz++) near.push(...(grid.get(cellKey(ix, iz)) ?? []));
    near.sort((x, y) => x - y);
    for (const j of near) {
      if (i === j) continue;
      const b = nodes[j];
      const h = distXZ(a.pos, b.pos);
      const dy = b.pos.y - a.pos.y;
      // Up to 2 m: two grid nodes on a staircase can be that far apart in height.
      let candidate = h <= 2.9 && dy <= 2;
      if (!candidate && dy < -1 && h <= 4.5) candidate = true;
      if (!candidate && a.pad && dy > 1 && h <= 12) candidate = true;
      if (!candidate) continue;
      const t = walkTest(map, col, a.pos, b.pos);
      if (t >= 0) {
        a.links.push({ to: j, cost: t + 0.05, jump: false });
      } else if (dy > 0.3 && dy <= 1.2 && h <= 2.9) {
        // Up onto something too tall to step: try a jump.
        const tj = walkTest(map, col, a.pos, b.pos, true);
        if (tj >= 0) a.links.push({ to: j, cost: tj + 0.25, jump: true });
      }
    }
  }
  // Anything a frame can't get to from a spawn point is off-limits.
  const start = nearestNode({ nodes }, map.spawns[0][0].pos);
  const reach = new Uint8Array(nodes.length);
  const stack = [start];
  reach[start] = 1;
  while (stack.length) {
    const c = stack.pop()!;
    for (const l of nodes[c].links) {
      if (!reach[l.to]) {
        reach[l.to] = 1;
        stack.push(l.to);
      }
    }
  }
  nodes.forEach((n, i) => (n.dead = !reach[i]));
  return { nodes };
}

/** Nearest node to a position (prefers nodes at a similar height). */
export function nearestNode(g: NavGraph, p: V3): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < g.nodes.length; i++) {
    if (g.nodes[i].dead) continue;
    const n = g.nodes[i].pos;
    const dy = p.y - n.y;
    const d = distXZ(p, n) + (dy < -0.6 ? 8 - dy * 2 : Math.abs(dy) * 2);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * Tag every link that passes through a shield gate (the graph is built with the
 * gates open; bots skip tagged links while their gate is closed to them).
 */
export function markGates(g: NavGraph, gates: readonly { box: Box }[]): void {
  gates.forEach((gate, gi) => {
    const fat: Box = {
      min: { x: gate.box.min.x - RADIUS, y: gate.box.min.y - HEIGHT, z: gate.box.min.z - RADIUS },
      max: { x: gate.box.max.x + RADIUS, y: gate.box.max.y, z: gate.box.max.z + RADIUS },
    };
    for (const a of g.nodes) {
      for (const l of a.links) {
        const b = g.nodes[l.to].pos;
        const o = { x: a.pos.x, y: a.pos.y + 0.5, z: a.pos.z };
        const dx = b.x - a.pos.x;
        const dy = b.y - a.pos.y;
        const dz = b.z - a.pos.z;
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-6) continue;
        const inside = (p: V3) => p.x > fat.min.x && p.x < fat.max.x && p.z > fat.min.z && p.z < fat.max.z && p.y + 0.5 > fat.min.y && p.y + 0.5 < fat.max.y;
        if (inside(a.pos) || inside(b) || rayBox(o, { x: dx / len, y: dy / len, z: dz / len }, fat, len)) l.gate = gi;
      }
    }
  });
}

/**
 * A* path (node indices, start first) or null. `extraCost` lets bots avoid
 * danger; `blocked` rules links out (a shield gate closed to this bot).
 */
export function findPath(
  g: NavGraph,
  from: number,
  to: number,
  extraCost?: (node: number) => number,
  blocked?: (link: NavLink) => boolean,
): number[] | null {
  if (from === to) return [from];
  const n = g.nodes.length;
  const gScore = new Float64Array(n).fill(Infinity);
  const fScore = new Float64Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open: number[] = [from];
  const target = g.nodes[to].pos;
  gScore[from] = 0;
  fScore[from] = distXZ(g.nodes[from].pos, target) / MOVE.run;
  while (open.length) {
    // Small graph: a linear scan beats maintaining a heap.
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (fScore[open[i]] < fScore[open[bi]]) bi = i;
    const cur = open[bi];
    open[bi] = open[open.length - 1];
    open.pop();
    if (cur === to) {
      const path = [cur];
      let c = cur;
      while (came[c] >= 0) {
        c = came[c];
        path.push(c);
      }
      return path.reverse();
    }
    closed[cur] = 1;
    for (const l of g.nodes[cur].links) {
      if (closed[l.to]) continue;
      if (blocked && l.gate !== undefined && blocked(l)) continue;
      const cost = gScore[cur] + l.cost + (extraCost ? extraCost(l.to) : 0);
      if (cost < gScore[l.to]) {
        if (gScore[l.to] === Infinity) open.push(l.to);
        came[l.to] = cur;
        gScore[l.to] = cost;
        fScore[l.to] = cost + distXZ(g.nodes[l.to].pos, target) / MOVE.run;
      }
    }
  }
  return null;
}
