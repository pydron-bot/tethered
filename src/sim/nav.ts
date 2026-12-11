// Bot navigation graph. Nodes are sampled on the walkable tops of the map's
// boxes (plus every pickup and spawn point); a link A→B exists only if a frame
// steering from A towards B with the real movement code actually arrives.
// Drops off ledges and jump-pad flights become one-way links for free.

import type { GameMap } from './map.ts';
import { heightAt } from './terrain.ts';
import { distXZ, rayBoxT, type Box, type V3 } from './math.ts';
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
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const k = cellKey(Math.floor(n.pos.x / CELL_N), Math.floor(n.pos.z / CELL_N));
    let list = grid.get(k);
    if (!list) grid.set(k, (list = []));
    list.push(i);
  }
  const near: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const r = a.pad ? 2 : 1; // pads reach 12 m, everything else 4.5 m
    const cx = Math.floor(a.pos.x / CELL_N);
    const cz = Math.floor(a.pos.z / CELL_N);
    near.length = 0;
    for (let ix = cx - r; ix <= cx + r; ix++) {
      for (let iz = cz - r; iz <= cz + r; iz++) {
        const list = grid.get(cellKey(ix, iz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) near.push(list[k]);
      }
    }
    near.sort((x, y) => x - y);
    for (let ni = 0; ni < near.length; ni++) {
      const j = near[ni];
      if (i === j) continue;
      const b = nodes[j];
      const dx = a.pos.x - b.pos.x;
      const dz = a.pos.z - b.pos.z;
      const h = Math.sqrt(dx * dx + dz * dz);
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
  const start = nearestNodeLinear(nodes, map.spawns[0][0].pos);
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
  for (let i = 0; i < nodes.length; i++) nodes[i].dead = !reach[i];
  const g: NavGraph = { nodes };
  getAccel(g);
  return g;
}

const NAV_CELL = 8;

interface NavAccel {
  n: number;
  liveCount: number;
  gx0: number;
  gz0: number;
  gx1: number;
  gz1: number;
  gnx: number;
  gnz: number;
  grid: (Int32Array | null)[];
  // Reusable A* search buffers (stamped so findPath does zero allocations and zero O(V) fills).
  gScore: Float64Array;
  fScore: Float64Array;
  came: Int32Array;
  seen: Uint32Array;
  closed: Uint32Array;
  heap: Int32Array;
  heapPos: Int32Array;
  stamp: number;
}

const accelCache = new WeakMap<NavGraph, NavAccel>();

function getAccel(g: NavGraph): NavAccel {
  let acc = accelCache.get(g);
  const nodes = g.nodes;
  if (acc && acc.n === nodes.length) return acc;
  let gx0 = Infinity;
  let gz0 = Infinity;
  let gx1 = -Infinity;
  let gz1 = -Infinity;
  let liveCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].dead) continue;
    liveCount++;
    const p = nodes[i].pos;
    const cx = Math.floor(p.x / NAV_CELL);
    const cz = Math.floor(p.z / NAV_CELL);
    if (cx < gx0) gx0 = cx;
    if (cx > gx1) gx1 = cx;
    if (cz < gz0) gz0 = cz;
    if (cz > gz1) gz1 = cz;
  }
  let gnx = 0;
  let gnz = 0;
  let grid: (Int32Array | null)[] = [];
  if (liveCount > 0) {
    gnx = gx1 - gx0 + 1;
    gnz = gz1 - gz0 + 1;
    const tmp: (number[] | null)[] = new Array(gnx * gnz).fill(null);
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].dead) continue;
      const p = nodes[i].pos;
      const idx = (Math.floor(p.z / NAV_CELL) - gz0) * gnx + (Math.floor(p.x / NAV_CELL) - gx0);
      let list = tmp[idx];
      if (!list) tmp[idx] = list = [];
      list.push(i);
    }
    grid = tmp.map((list) => (list ? Int32Array.from(list) : null));
  } else {
    gx0 = gz0 = 0;
    gx1 = gz1 = -1;
  }
  const n = nodes.length;
  acc = {
    n,
    liveCount,
    gx0,
    gz0,
    gx1,
    gz1,
    gnx,
    gnz,
    grid,
    gScore: new Float64Array(n),
    fScore: new Float64Array(n),
    came: new Int32Array(n),
    seen: new Uint32Array(n),
    closed: new Uint32Array(n),
    heap: new Int32Array(n),
    heapPos: new Int32Array(n),
    stamp: 0,
  };
  accelCache.set(g, acc);
  return acc;
}

function nearestNodeLinear(nodes: NavNode[], p: V3): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].dead) continue;
    const n = nodes[i].pos;
    const dy = p.y - n.y;
    const dx = p.x - n.x;
    const dz = p.z - n.z;
    const d = Math.sqrt(dx * dx + dz * dz) + (dy < -0.6 ? 8 - dy * 2 : Math.abs(dy) * 2);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Visit every live nav node whose spatial cell overlaps the square [x-r, x+r] × [z-r, z+r]. */
export function forEachNavNear(g: NavGraph, x: number, z: number, radius: number, fn: (node: NavNode, index: number) => boolean | void): void {
  const acc = getAccel(g);
  if (!acc.gnx) return;
  const x0 = Math.max(acc.gx0, Math.floor((x - radius) / NAV_CELL));
  const x1 = Math.min(acc.gx1, Math.floor((x + radius) / NAV_CELL));
  const z0 = Math.max(acc.gz0, Math.floor((z - radius) / NAV_CELL));
  const z1 = Math.min(acc.gz1, Math.floor((z + radius) / NAV_CELL));
  if (x0 > x1 || z0 > z1) return;
  const { grid, gx0, gz0, gnx } = acc;
  const nodes = g.nodes;
  for (let iz = z0; iz <= z1; iz++) {
    const row = (iz - gz0) * gnx;
    for (let ix = x0; ix <= x1; ix++) {
      const list = grid[row + (ix - gx0)];
      if (!list) continue;
      for (let k = 0; k < list.length; k++) {
        const idx = list[k];
        if (fn(nodes[idx], idx) === false) return;
      }
    }
  }
}

/** Nearest node to a position (prefers nodes at a similar height). */
export function nearestNode(g: NavGraph, p: V3): number {
  const acc = getAccel(g);
  if (!acc.liveCount) return 0;
  const { grid, gx0, gz0, gx1, gz1, gnx } = acc;
  const nodes = g.nodes;
  const px = p.x;
  const py = p.y;
  const pz = p.z;
  let cx = Math.floor(px / NAV_CELL);
  let cz = Math.floor(pz / NAV_CELL);
  if (cx < gx0) cx = gx0;
  else if (cx > gx1) cx = gx1;
  if (cz < gz0) cz = gz0;
  else if (cz > gz1) cz = gz1;

  let best = 0;
  let bestD = Infinity;

  const checkCell = (ix: number, iz: number) => {
    const list = grid[(iz - gz0) * gnx + (ix - gx0)];
    if (!list) return;
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      const n = nodes[i].pos;
      const dy = py - n.y;
      const dx = px - n.x;
      const dz = pz - n.z;
      const d = Math.sqrt(dx * dx + dz * dz) + (dy < -0.6 ? 8 - dy * 2 : Math.abs(dy) * 2);
      if (d < bestD || (d === bestD && i < best)) {
        bestD = d;
        best = i;
      }
    }
  };

  for (let r = 0; ; r++) {
    if (r === 0) {
      checkCell(cx, cz);
    } else {
      // Lower bound on XZ distance from (px, pz) to any cell at Chebyshev ring >= r.
      const dxLo = px - (cx - r + 1) * NAV_CELL;
      const dxHi = (cx + r) * NAV_CELL - px;
      const dzLo = pz - (cz - r + 1) * NAV_CELL;
      const dzHi = (cz + r) * NAV_CELL - pz;
      const minD = Math.min(dxLo > 0 ? dxLo : 0, dxHi > 0 ? dxHi : 0, dzLo > 0 ? dzLo : 0, dzHi > 0 ? dzHi : 0);
      if (minD > bestD) break;
      const x0 = cx - r;
      const x1 = cx + r;
      const z0 = cz - r;
      const z1 = cz + r;
      if (x0 < gx0 && x1 > gx1 && z0 < gz0 && z1 > gz1) break;
      const ixMin = x0 < gx0 ? gx0 : x0;
      const ixMax = x1 > gx1 ? gx1 : x1;
      if (z0 >= gz0 && z0 <= gz1) {
        for (let ix = ixMin; ix <= ixMax; ix++) checkCell(ix, z0);
      }
      if (z1 >= gz0 && z1 <= gz1) {
        for (let ix = ixMin; ix <= ixMax; ix++) checkCell(ix, z1);
      }
      const izMin = z0 + 1 < gz0 ? gz0 : z0 + 1;
      const izMax = z1 - 1 > gz1 ? gz1 : z1 - 1;
      if (x0 >= gx0 && x0 <= gx1) {
        for (let iz = izMin; iz <= izMax; iz++) checkCell(x0, iz);
      }
      if (x1 >= gx0 && x1 <= gx1) {
        for (let iz = izMin; iz <= izMax; iz++) checkCell(x1, iz);
      }
    }
  }
  return best;
}

/**
 * Tag every link that passes through a shield gate (the graph is built with the
 * gates open; bots skip tagged links while their gate is closed to them).
 */
export function markGates(g: NavGraph, gates: readonly { box: Box }[]): void {
  const nodes = g.nodes;
  for (let gi = 0; gi < gates.length; gi++) {
    const gb = gates[gi].box;
    const minX = gb.min.x - RADIUS;
    const minY = gb.min.y - HEIGHT;
    const minZ = gb.min.z - RADIUS;
    const maxX = gb.max.x + RADIUS;
    const maxY = gb.max.y;
    const maxZ = gb.max.z + RADIUS;
    for (let ai = 0; ai < nodes.length; ai++) {
      const a = nodes[ai];
      const ax = a.pos.x;
      const ay = a.pos.y + 0.5;
      const az = a.pos.z;
      const aIn = ax > minX && ax < maxX && az > minZ && az < maxZ && ay > minY && ay < maxY;
      const links = a.links;
      for (let li = 0; li < links.length; li++) {
        const l = links[li];
        const b = nodes[l.to].pos;
        const bx = b.x;
        const by = b.y + 0.5;
        const bz = b.z;
        // Fast segment AABB rejection before computing length / ray slab test.
        if (!aIn) {
          if ((ax < minX && bx < minX) || (ax > maxX && bx > maxX)) continue;
          if ((az < minZ && bz < minZ) || (az > maxZ && bz > maxZ)) continue;
          if ((ay < minY && by < minY) || (ay > maxY && by > maxY)) continue;
        }
        const dx = bx - ax;
        const dy = by - ay;
        const dz = bz - az;
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-6) continue;
        const bIn = bx > minX && bx < maxX && bz > minZ && bz < maxZ && by > minY && by < maxY;
        if (aIn || bIn) {
          l.gate = gi;
          continue;
        }
        const invL = 1 / len;
        const ux = dx * invL;
        const uy = dy * invL;
        const uz = dz * invL;
        const invX = Math.abs(ux) < 1e-12 ? 0 : 1 / ux;
        const invY = Math.abs(uy) < 1e-12 ? 0 : 1 / uy;
        const invZ = Math.abs(uz) < 1e-12 ? 0 : 1 / uz;
        if (rayBoxT(ax, ay, az, invX, invY, invZ, minX, minY, minZ, maxX, maxY, maxZ, len) >= 0) l.gate = gi;
      }
    }
  }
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
  const acc = getAccel(g);
  let stamp = ++acc.stamp;
  if (stamp === 0) {
    acc.seen.fill(0);
    acc.closed.fill(0);
    stamp = acc.stamp = 1;
  }
  const { gScore, fScore, came, seen, closed, heap, heapPos } = acc;
  const nodes = g.nodes;
  const target = nodes[to].pos;
  const tx = target.x;
  const tz = target.z;
  const run = MOVE.run;

  let heapLen = 0;
  const better = (a: number, b: number) => {
    const fa = fScore[a];
    const fb = fScore[b];
    return fa < fb || (fa === fb && gScore[a] > gScore[b]);
  };
  const siftUp = (i: number) => {
    const node = heap[i];
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pn = heap[p];
      if (!better(node, pn)) break;
      heap[i] = pn;
      heapPos[pn] = i;
      i = p;
    }
    heap[i] = node;
    heapPos[node] = i;
  };
  const siftDown = (i: number) => {
    const node = heap[i];
    const half = heapLen >> 1;
    while (i < half) {
      let c = (i << 1) + 1;
      let cn = heap[c];
      const r = c + 1;
      if (r < heapLen) {
        const rn = heap[r];
        if (better(rn, cn)) {
          c = r;
          cn = rn;
        }
      }
      if (!better(cn, node)) break;
      heap[i] = cn;
      heapPos[cn] = i;
      i = c;
    }
    heap[i] = node;
    heapPos[node] = i;
  };

  seen[from] = stamp;
  came[from] = -1;
  gScore[from] = 0;
  const fdx = nodes[from].pos.x - tx;
  const fdz = nodes[from].pos.z - tz;
  fScore[from] = Math.sqrt(fdx * fdx + fdz * fdz) / run;
  heap[0] = from;
  heapPos[from] = 0;
  heapLen = 1;

  while (heapLen > 0) {
    const cur = heap[0];
    const last = heap[--heapLen];
    if (heapLen > 0) {
      heap[0] = last;
      heapPos[last] = 0;
      siftDown(0);
    }
    if (cur === to) {
      const path = [cur];
      let c = cur;
      while (came[c] >= 0) {
        c = came[c];
        path.push(c);
      }
      return path.reverse();
    }
    closed[cur] = stamp;
    const links = nodes[cur].links;
    const curG = gScore[cur];
    for (let li = 0; li < links.length; li++) {
      const l = links[li];
      const nxt = l.to;
      if (closed[nxt] === stamp) continue;
      if (blocked && l.gate !== undefined && blocked(l)) continue;
      const cost = curG + l.cost + (extraCost ? extraCost(nxt) : 0);
      const isSeen = seen[nxt] === stamp;
      if (!isSeen || cost < gScore[nxt]) {
        came[nxt] = cur;
        gScore[nxt] = cost;
        const np = nodes[nxt].pos;
        const dx = np.x - tx;
        const dz = np.z - tz;
        fScore[nxt] = cost + Math.sqrt(dx * dx + dz * dz) / run;
        if (!isSeen) {
          seen[nxt] = stamp;
          heap[heapLen] = nxt;
          heapPos[nxt] = heapLen;
          siftUp(heapLen++);
        } else {
          siftUp(heapPos[nxt]);
        }
      }
    }
  }
  return null;
}
