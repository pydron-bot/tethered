// "Copy as TypeScript": a map as a function in the style of the built-ins in
// src/sim/map.ts (mb / box / mx helpers, `both` for mirrored pairs), ready to
// paste into map.ts and add to MAPS.

import type { GameMap, MapBox } from '../sim/map.ts';
import type { V3 } from '../sim/math.ts';
import { tidy } from '../sim/mapio.ts';
import { boxKey, flipMapBox, pairUp } from './symmetry.ts';

const n = (v: number) => String(tidy(v));
const v3 = (p: V3) => `{ x: ${n(p.x)}, y: ${n(p.y)}, z: ${n(p.z)} }`;
const boxArgs = (b: { min: V3; max: V3 }) => `${n(b.min.x)}, ${n(b.min.y)}, ${n(b.min.z)}, ${n(b.max.x)}, ${n(b.max.y)}, ${n(b.max.z)}`;
const str = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const mbs = (b: MapBox) => `mb('${b.kind}', ${b.team}, box(${boxArgs(b)}))`;

function yaw(y: number): string {
  const q = y / (Math.PI / 4);
  const r = Math.round(q);
  if (Math.abs(q - r) > 1e-6) return n(y);
  const map: Record<number, string> = { 0: '0', 1: 'Math.PI / 4', 2: 'Math.PI / 2', 3: '(3 * Math.PI) / 4', 4: 'Math.PI', '-1': '-Math.PI / 4', '-2': '-Math.PI / 2', '-3': '(-3 * Math.PI) / 4', '-4': '-Math.PI' };
  return map[r] ?? n(y);
}

/** Lower camel-case function name from a map name ("Ore Terminal" -> "oreTerminal"). */
export function fnName(name: string): string {
  const words = name.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const s = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join('');
  return /^[a-z]/.test(s) ? s : `map${s[0]?.toUpperCase() ?? ''}${s.slice(1)}`;
}

export function mapToTS(map: GameMap, id = map.id.replace(/^custom:/, '')): string {
  const L: string[] = [];
  const name = fnName(map.name);
  L.push(`/** "${map.name.replace(/"/g, "'")}" (made in the map designer). */`);
  L.push(`export function ${name}(): GameMap {`);
  L.push('  const boxes: MapBox[] = [];');
  L.push('  const add = (...bs: MapBox[]) => boxes.push(...bs);');
  L.push('  // Both halves: the + x box and its mirror image (teams swapped).');
  L.push('  const both = (...bs: MapBox[]) => {');
  L.push('    for (const b of bs) add(b, mx(b));');
  L.push('  };');
  L.push('');

  // Boxes: pair up mirror images; keep the +x one of each pair for both().
  const twin = pairUp(map.boxes, boxKey, (b) => flipMapBox(b, { x: true, z: false }));
  const single: MapBox[] = [];
  const pairs: MapBox[] = [];
  twin.forEach((t, i) => {
    const b = map.boxes[i];
    if (t < 0 || t === i) single.push(b);
    else if (t > i) {
      const o = map.boxes[t];
      pairs.push(b.min.x + b.max.x >= o.min.x + o.max.x ? b : o);
    }
  });
  const block = (fn: string, list: MapBox[]) => {
    if (!list.length) return;
    if (list.length === 1) {
      L.push(`  ${fn}(${mbs(list[0])});`);
      return;
    }
    L.push(`  ${fn}(`);
    for (const b of list) L.push(`    ${mbs(b)},`);
    L.push('  );');
  };
  block('add', single);
  block('both', pairs);
  L.push('');

  L.push('  const pads: JumpPad[] = [');
  for (const p of map.pads) L.push(`    { zone: box(${boxArgs(p.zone)}), launch: ${v3(p.launch)} },`);
  L.push('  ];');
  L.push('  const pickups: PickupDef[] = [');
  for (const p of map.pickups) L.push(`    { kind: '${p.kind}', pos: ${v3(p.pos)}, respawn: ${n(p.respawn)} },`);
  L.push('  ];');
  L.push('  const spawns: SpawnPoint[][] = [');
  for (const team of map.spawns) {
    L.push('    [');
    for (const s of team) L.push(`      { pos: ${v3(s.pos)}, yaw: ${yaw(s.yaw)} },`);
    L.push('    ],');
  }
  L.push('  ];');
  L.push('  const lamps: V3[] = [');
  for (const l of map.lamps) L.push(`    ${v3(l)},`);
  L.push('  ];');
  if (map.assault) {
    // Attack/defend: the stages and gates go across as data (the designer doesn't edit them yet).
    L.push(`  const assault: AssaultDef = ${JSON.stringify(map.assault)};`);
  }
  L.push(
    `  return { id: ${str(id)}, name: ${str(map.name)}, boxes, spawns, pads, pickups, killY: ${n(map.killY)}, roamX: ${n(map.roamX)}, lamps, teamSize: ${map.teamSize}, scoreLimit: ${map.scoreLimit}${map.assault ? ', assault' : ''} };`,
  );
  L.push('}');
  return L.join('\n') + '\n';
}
