// Custom maps in localStorage: key "tethered.maps", value Record<id, GameMap JSON>
// with ids "custom:<slug>". The game calls registerStoredMaps() on boot so
// ?map=custom:<slug> works. Kept tiny: the game bundle imports it.

import { registerMap, type GameMap } from '../sim/map.ts';
import { mapToData, parseMap } from '../sim/mapio.ts';

export const STORAGE_KEY = 'tethered.maps';
export const CUSTOM_PREFIX = 'custom:';

function readRaw(): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Every stored map that parses (bad entries are skipped and reported). */
export function loadStoredMaps(): { maps: Record<string, GameMap>; bad: string[] } {
  const maps: Record<string, GameMap> = {};
  const bad: string[] = [];
  for (const [id, raw] of Object.entries(readRaw())) {
    try {
      maps[id] = { ...parseMap(raw), id };
    } catch (e) {
      bad.push(`${id}: ${(e as Error).message}`);
    }
  }
  return { maps, bad };
}

export function storeMap(map: GameMap): void {
  const all = readRaw();
  all[map.id] = mapToData(map);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function deleteStoredMap(id: string): void {
  const all = readRaw();
  delete all[id];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

/**
 * Register every stored custom map with the sim's map registry (call before
 * setDefaultMap). Returns the ids registered. Never throws.
 */
export function registerStoredMaps(): string[] {
  try {
    const { maps, bad } = loadStoredMaps();
    for (const msg of bad) console.warn('Skipping stored map', msg);
    for (const [id, map] of Object.entries(maps)) registerMap(id, () => structuredClone(map));
    return Object.keys(maps);
  } catch {
    return [];
  }
}
