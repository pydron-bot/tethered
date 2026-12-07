import { describe, expect, it } from 'vitest';
import { makeMap, MAPS, type GameMap } from '../src/sim/map.ts';
import { MapFormatError, mapToJSON, parseMap, slugify } from '../src/sim/mapio.ts';

/** Deep compare with a tolerance for numbers (the serializer tidies to 1e-6). */
function close(a: unknown, b: unknown, path = ''): string | null {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-5 ? null : `${path}: ${a} vs ${b}`;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} vs ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const r = close(a[i], b[i], `${path}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.join() !== kb.join()) return `${path}: keys ${ka} vs ${kb}`;
    for (const k of ka) {
      const r = close((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
      if (r) return r;
    }
    return null;
  }
  return a === b ? null : `${path}: ${String(a)} vs ${String(b)}`;
}

const tiny = (): GameMap => ({
  id: 'custom:tiny',
  name: 'Tiny',
  boxes: [{ kind: 'floor', team: -1, min: { x: -10, y: -1, z: -10 }, max: { x: 10, y: 0, z: 10 } }],
  spawns: [[{ pos: { x: -5, y: 0, z: 0 }, yaw: -Math.PI / 2 }], [{ pos: { x: 5, y: 0, z: 0 }, yaw: Math.PI / 2 }]],
  pads: [],
  pickups: [{ kind: 'health', pos: { x: 0, y: 0, z: 0 }, respawn: 15 }],
  killY: -20,
  roamX: 5,
  lamps: [],
  teamSize: 1,
  scoreLimit: 20,
});

function rejects(mut: (m: Record<string, unknown>) => void, path: RegExp): void {
  const m = JSON.parse(JSON.stringify(tiny())) as Record<string, unknown>;
  mut(m);
  let err: unknown;
  try {
    parseMap(m);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(MapFormatError);
  expect((err as Error).message).toMatch(path);
}

describe('mapio', () => {
  for (const id of Object.keys(MAPS)) {
    it(`round-trips built-in map ${id}`, () => {
      const m = makeMap(id);
      const json = mapToJSON(m);
      const back = parseMap(json);
      expect(close(back, m)).toBeNull();
      // Stable: serialising again gives the same text.
      expect(mapToJSON(back)).toBe(json);
      // And it's plain JSON.
      expect(close(parseMap(JSON.parse(json)), m)).toBeNull();
    });
  }

  it('normalises swapped corners and fills defaults', () => {
    const raw = {
      name: 'My Map!',
      boxes: [{ kind: 'floor', min: { x: 10, y: 0, z: 10 }, max: { x: -10, y: -1, z: -10 } }],
      spawns: [[{ pos: { x: -5, y: 0, z: 0 } }], [{ pos: { x: 5, y: 0, z: 0 }, yaw: 1 }]],
    };
    const m = parseMap(raw);
    expect(m.id).toBe('custom:my-map');
    expect(m.boxes[0]).toEqual({ kind: 'floor', team: -1, min: { x: -10, y: -1, z: -10 }, max: { x: 10, y: 0, z: 10 } });
    expect(m.spawns[0][0].yaw).toBe(0);
    expect(m.pads).toEqual([]);
    expect(m.pickups).toEqual([]);
    expect(m.lamps).toEqual([]);
    expect(m.killY).toBe(-20);
    expect(m.teamSize).toBe(1);
    expect(m.scoreLimit).toBe(15); // teamSize × 15 when missing
    expect(m.roamX).toBeGreaterThan(0);
  });

  it('rejects bad data with a path', () => {
    expect(() => parseMap('{nope')).toThrow(MapFormatError);
    expect(() => parseMap(42)).toThrow(MapFormatError);
    rejects((m) => ((m.boxes as { kind: string }[])[0].kind = 'lava'), /boxes\[0\]\.kind: unknown kind/);
    rejects((m) => ((m.boxes as { max: { y: unknown } }[])[0].max.y = 'high'), /boxes\[0\]\.max\.y: not a finite number/);
    rejects((m) => ((m.boxes as { max: { y: unknown } }[])[0].max.y = -1), /boxes\[0\]: zero size in y/);
    rejects((m) => ((m.boxes as { team: unknown }[])[0].team = 2), /boxes\[0\]\.team/);
    rejects((m) => (m.boxes = []), /boxes: a map needs at least one box/);
    rejects((m) => (m.spawns = [[]]), /spawns: expected two teams/);
    rejects((m) => (m.spawns = [[], []]), /spawns\[0\]: each team needs/);
    rejects((m) => ((m.pickups as { kind: string }[])[0].kind = 'cake'), /pickups\[0\]\.kind/);
    rejects((m) => ((m.pickups as { respawn: number }[])[0].respawn = 0), /pickups\[0\]\.respawn/);
    rejects((m) => ((m.pickups as { pos: { x: number } }[])[0].pos.x = 1e9), /pickups\[0\]\.pos\.x: out of range/);
    rejects((m) => (m.id = 'Has Spaces'), /^id:/);
    rejects((m) => (m.teamSize = 2.5), /teamSize/);
    rejects((m) => (m.scoreLimit = 0), /scoreLimit/);
    rejects((m) => (m.pads = [{ zone: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, launch: { x: 0, y: Infinity, z: 0 } }]), /pads\[0\]\.launch\.y/);
    // JSON can't hold NaN/Infinity, but objects from code can.
    rejects((m) => (m.killY = NaN), /killY/);
  });

  it('slugify', () => {
    expect(slugify('Ore Terminal 2')).toBe('ore-terminal-2');
    expect(slugify('  ---  ')).toBe('untitled');
    expect(slugify('Ünïcode Yard')).toBe('unicode-yard');
  });
});
