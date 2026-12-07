// Map validation for the designer (pure sim code: runs in a Worker or Node).
// The nav checks are the same ones tests/map.test.ts runs on the built-in maps.

import type { GameMap } from '../sim/map.ts';
import { distXZ, type V3 } from '../sim/math.ts';
import { buildNav, findPath, nearestNode, type NavGraph } from '../sim/nav.ts';
import { bodyBox, Collider, HEIGHT } from '../sim/physics.ts';
import { padFlight } from './geom.ts';
import { checkSymmetry, type Flip } from './symmetry.ts';

export type Severity = 'error' | 'warn' | 'info';

export interface Issue {
  sev: Severity;
  /** Short machine-readable category. */
  code: string;
  msg: string;
  pos?: V3;
  /** Generated-map entity (spawns: index into map.spawns.flat()). */
  ref?: { type: 'box' | 'spawn' | 'pickup' | 'pad' | 'lamp'; index: number };
}

const at = (p: V3) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`;

function onPad(map: GameMap, p: V3): boolean {
  return map.pads.some((pd) => p.x >= pd.zone.min.x && p.x <= pd.zone.max.x && p.z >= pd.zone.min.z && p.z <= pd.zone.max.z);
}

/** Nodes that can get back to `to` (reverse reachability). */
export function canReach(nav: NavGraph, to: number): Uint8Array {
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

/** Fast checks that need no nav graph: placement, pads, symmetry. */
export function quickChecks(map: GameMap, symmetry: Flip | null = { x: true, z: false }): Issue[] {
  const out: Issue[] = [];
  const col = new Collider(map);
  const spawns = map.spawns.flat();

  // Spawns: inside geometry, floating, overlapping, below killY, enough for the team size.
  spawns.forEach((s, i) => {
    const ref = { type: 'spawn' as const, index: i };
    const p = s.pos;
    const hit = col.overlaps(bodyBox({ x: p.x, y: p.y + 0.02, z: p.z }, HEIGHT - 0.05));
    if (hit) out.push({ sev: 'error', code: 'spawn-inside', msg: `Spawn ${at(p)} is inside a ${hit.kind} box`, pos: p, ref });
    else if (col.groundBelow({ x: p.x, y: p.y + 0.01, z: p.z }, 0.05) === null) {
      const g = col.groundBelow({ x: p.x, y: p.y + 0.01, z: p.z }, 50);
      out.push({ sev: 'warn', code: 'spawn-floating', msg: `Spawn ${at(p)} isn't standing on anything${g !== null ? ` (ground ${(p.y - g).toFixed(2)} m below)` : ''}`, pos: p, ref });
    }
    if (p.y < map.killY) out.push({ sev: 'error', code: 'spawn-kill', msg: `Spawn ${at(p)} is below killY`, pos: p, ref });
    for (let j = 0; j < i; j++) {
      const q = spawns[j].pos;
      if (distXZ(p, q) < 0.9 && Math.abs(p.y - q.y) < HEIGHT) out.push({ sev: 'warn', code: 'spawn-overlap', msg: `Spawns overlap at ${at(p)}`, pos: p, ref });
    }
  });
  map.spawns.forEach((team, t) => {
    if (team.length < map.teamSize)
      out.push({ sev: 'info', code: 'spawn-count', msg: `Team ${t} has ${team.length} spawns for ${map.teamSize} frames (spawns get shared)`, pos: team[0].pos, ref: { type: 'spawn', index: t === 0 ? 0 : map.spawns[0].length } });
  });

  // Pickups: buried in a box, or floating above the surface.
  map.pickups.forEach((pk, i) => {
    const ref = { type: 'pickup' as const, index: i };
    const p = pk.pos;
    const hit = col.overlaps(bodyBox({ x: p.x, y: p.y + 0.02, z: p.z }, 0.8, 0.3));
    if (hit) out.push({ sev: 'error', code: 'pickup-buried', msg: `${pk.kind} pickup ${at(p)} is buried in a ${hit.kind} box`, pos: p, ref });
    else {
      const g = col.groundBelow({ x: p.x, y: p.y + 0.01, z: p.z }, 0.05);
      if (g === null) {
        const below = col.groundBelow({ x: p.x, y: p.y + 0.01, z: p.z }, 50);
        out.push({ sev: 'warn', code: 'pickup-floating', msg: `${pk.kind} pickup ${at(p)} floats${below !== null ? ` ${(p.y - below).toFixed(2)} m above the surface` : ' over nothing'}`, pos: p, ref });
      }
    }
  });

  // Jump pads: must trigger (zone spans the ground there) and land somewhere useful.
  map.pads.forEach((pd, i) => {
    const ref = { type: 'pad' as const, index: i };
    const c = { x: (pd.zone.min.x + pd.zone.max.x) / 2, y: pd.zone.max.y, z: (pd.zone.min.z + pd.zone.max.z) / 2 };
    const g = col.groundBelow(c, pd.zone.max.y - pd.zone.min.y + 0.01);
    if (g === null || g < pd.zone.min.y || g > pd.zone.max.y) {
      out.push({ sev: 'error', code: 'pad-dead', msg: `Jump pad ${at(c)}: its zone (y ${pd.zone.min.y}..${pd.zone.max.y}) doesn't contain the ground, so it never fires`, pos: c, ref });
      return;
    }
    const f = padFlight(map, pd, col);
    if (f.end === 'fell') out.push({ sev: 'error', code: 'pad-fall', msg: `Jump pad ${at(c)} throws frames out of the world`, pos: f.land, ref });
    else if (f.end === 'timeout') out.push({ sev: 'error', code: 'pad-nowhere', msg: `Jump pad ${at(c)}: still in the air after 6 s`, pos: f.land, ref });
    else if (onPad(map, f.land) && distXZ(f.land, c) < 3) out.push({ sev: 'warn', code: 'pad-self', msg: `Jump pad ${at(c)} lands back on itself`, pos: f.land, ref });
    else if (f.land.y < g + 0.5) out.push({ sev: 'info', code: 'pad-flat', msg: `Jump pad ${at(c)} lands at about the same height (${f.land.y.toFixed(1)} m), ${f.time.toFixed(1)} s flight`, pos: f.land, ref });
  });

  // Boxes overlapping a spawn's head room were covered above; boxes that can't
  // be seen (fully inside another box) are just waste.
  map.boxes.forEach((b, i) => {
    for (let j = 0; j < map.boxes.length; j++) {
      if (i === j) continue;
      const o = map.boxes[j];
      if (b.min.x >= o.min.x && b.max.x <= o.max.x && b.min.y >= o.min.y && b.max.y <= o.max.y && b.min.z >= o.min.z && b.max.z <= o.max.z && (j < i || !(o.min.x >= b.min.x && o.max.x <= b.max.x && o.min.y >= b.min.y && o.max.y <= b.max.y && o.min.z >= b.min.z && o.max.z <= b.max.z))) {
        out.push({ sev: 'info', code: 'box-hidden', msg: `${b.kind} box at ${at(b.min)} is entirely inside a ${o.kind} box`, pos: { x: (b.min.x + b.max.x) / 2, y: b.max.y, z: (b.min.z + b.max.z) / 2 }, ref: { type: 'box', index: i } });
        break;
      }
    }
  });

  // Attack/defend maps are lopsided on purpose.
  if (symmetry && !map.assault) {
    for (const s of checkSymmetry(map, symmetry)) out.push({ sev: 'warn', code: 'asymmetric', msg: s.msg, pos: s.pos, ref: { type: s.type, index: s.index } });
  }
  return out;
}

/** Nav-graph checks: traps, walled-off ground, unreachable pickups/spawns, useless pads. */
export function navChecks(map: GameMap, nav: NavGraph): Issue[] {
  const out: Issue[] = [];
  if (!nav.nodes.length) return [{ sev: 'error', code: 'nav-empty', msg: 'No nav nodes at all (nothing to stand on?)' }];
  const homes = [0, 1].map((t) => nearestNode(nav, map.spawns[t][0].pos));
  const back = homes.map((h) => canReach(nav, h));

  // Traps: reachable spots you can't get back to a base from.
  const traps = nav.nodes.map((n, i) => (!n.dead && (!back[0][i] || !back[1][i]) ? i : -1)).filter((i) => i >= 0);
  for (const i of clusters(nav, traps)) out.push({ sev: 'error', code: 'nav-trap', msg: `Trap: frames can get to ${at(nav.nodes[i].pos)} but not back to a base`, pos: nav.nodes[i].pos });

  // Walled-off floor.
  const lost = nav.nodes.map((n, i) => (n.dead && n.pos.y < 0.01 && !onPad(map, n.pos) ? i : -1)).filter((i) => i >= 0);
  for (const i of clusters(nav, lost)) out.push({ sev: 'warn', code: 'nav-walled', msg: `Walled-off ground near ${at(nav.nodes[i].pos)} (no way in)`, pos: nav.nodes[i].pos });

  // Pickups and spawns must be on the graph and reachable both ways from both bases.
  const spots = [
    ...map.pickups.map((p, i) => ({ what: `${p.kind} pickup`, pos: p.pos, ref: { type: 'pickup' as const, index: i } })),
    ...map.spawns.flat().map((s, i) => ({ what: 'spawn', pos: s.pos, ref: { type: 'spawn' as const, index: i } })),
  ];
  for (const s of spots) {
    const n = nearestNode(nav, s.pos);
    const np = nav.nodes[n].pos;
    if (distXZ(np, s.pos) + Math.abs(np.y - s.pos.y) > 0.5) {
      out.push({ sev: 'error', code: 'unreachable', msg: `${s.what} ${at(s.pos)} is unreachable (not on the nav graph)`, pos: s.pos, ref: s.ref });
      continue;
    }
    for (const t of [0, 1]) {
      const there = findPath(nav, homes[t], n) !== null;
      const ret = back[t][n] === 1;
      if (!there || !ret) {
        out.push({ sev: 'error', code: 'unreachable', msg: `${s.what} ${at(s.pos)}: team ${t} ${!there ? "can't get there" : "can't get back"}`, pos: s.pos, ref: s.ref });
        break;
      }
    }
  }

  // Pads the bots can't use to go anywhere.
  map.pads.forEach((pd, i) => {
    const on = nav.nodes.filter((n) => !n.dead && n.pad && n.pos.x >= pd.zone.min.x && n.pos.x <= pd.zone.max.x && n.pos.z >= pd.zone.min.z && n.pos.z <= pd.zone.max.z);
    const c = { x: (pd.zone.min.x + pd.zone.max.x) / 2, y: 0, z: (pd.zone.min.z + pd.zone.max.z) / 2 };
    if (!on.length) out.push({ sev: 'warn', code: 'pad-nonav', msg: `Jump pad ${at(c)} has no reachable nav node on it (bots never use it)`, pos: c, ref: { type: 'pad', index: i } });
    else if (!on.some((n) => n.links.some((l) => nav.nodes[l.to].pos.y > n.pos.y + 1))) out.push({ sev: 'info', code: 'pad-noup', msg: `Jump pad ${at(c)}: bots find no route up from it`, pos: c, ref: { type: 'pad', index: i } });
  });

  // The contested middle bots roam to.
  if (!nav.nodes.some((n) => !n.dead && Math.abs(n.pos.x) < map.roamX)) out.push({ sev: 'warn', code: 'roam', msg: `No reachable nav node with |x| < roamX (${map.roamX})` });
  return out;
}

/** One representative node per connected clump (8 m) of flagged nodes, so one trap isn't 40 issues. */
function clusters(nav: NavGraph, idx: number[]): number[] {
  const reps: number[] = [];
  for (const i of idx) {
    const p = nav.nodes[i].pos;
    if (!reps.some((r) => distXZ(nav.nodes[r].pos, p) < 8 && Math.abs(nav.nodes[r].pos.y - p.y) < 2)) reps.push(i);
  }
  return reps;
}

export interface NavSummary {
  /** x, y, z per node. */
  pos: Float32Array;
  /** 0 live, 1 dead (unreachable), 2 trap. */
  state: Uint8Array;
  /** Pairs of node indices (from, to). */
  links: Uint32Array;
  /** 1 if the link is a jump. */
  jump: Uint8Array;
}

/** Compact, transferable copy of the graph for drawing. */
export function summariseNav(map: GameMap, nav: NavGraph): NavSummary {
  const n = nav.nodes.length;
  const pos = new Float32Array(n * 3);
  const state = new Uint8Array(n);
  let nl = 0;
  for (const nd of nav.nodes) nl += nd.links.length;
  const links = new Uint32Array(nl * 2);
  const jump = new Uint8Array(nl);
  const back = n ? [0, 1].map((t) => canReach(nav, nearestNode(nav, map.spawns[t][0].pos))) : [];
  let k = 0;
  nav.nodes.forEach((nd, i) => {
    pos[i * 3] = nd.pos.x;
    pos[i * 3 + 1] = nd.pos.y;
    pos[i * 3 + 2] = nd.pos.z;
    state[i] = nd.dead ? 1 : !back[0][i] || !back[1][i] ? 2 : 0;
    for (const l of nd.links) {
      links[k * 2] = i;
      links[k * 2 + 1] = l.to;
      jump[k] = l.jump ? 1 : 0;
      k++;
    }
  });
  return { pos, state, links, jump };
}

export interface ValidationResult {
  issues: Issue[];
  nav: NavSummary;
  ms: number;
  nodes: number;
}

/** Everything: quick checks + nav build + nav checks. ~1 s on a big map. */
export function validateMap(map: GameMap, symmetry: Flip | null = { x: true, z: false }): ValidationResult {
  const t0 = performance.now();
  const issues = quickChecks(map, symmetry);
  let navIssues: Issue[];
  let nav: NavGraph;
  try {
    nav = buildNav(map);
    navIssues = navChecks(map, nav);
  } catch (e) {
    nav = { nodes: [] };
    navIssues = [{ sev: 'error', code: 'nav-crash', msg: `Nav build failed: ${(e as Error).message}` }];
  }
  const all = [...issues, ...navIssues];
  const rank: Record<Severity, number> = { error: 0, warn: 1, info: 2 };
  all.sort((a, b) => rank[a.sev] - rank[b.sev]);
  return { issues: all, nav: summariseNav(map, nav), ms: performance.now() - t0, nodes: nav.nodes.length };
}
