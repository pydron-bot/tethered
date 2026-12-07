// Tuning persistence: the live overrides (auto-saved), named presets, JSON
// import/export and "copy as code" (the source edits that make a tune the new
// default). No DOM beyond an optional Storage, so it runs in tests and in
// tools/botmatch.ts.

import { applyTuning, defaultValue, TUNABLES, type Overrides } from '../sim/tuning.ts';

export const TUNING_KEY = 'tethered.tuning';
export const PRESETS_KEY = 'tethered.tuning.presets';

export type Presets = Record<string, Overrides>;

/** localStorage when there is one (browser), else null (Node). */
function store(s?: Storage | null): Storage | null {
  if (s !== undefined) return s;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Keep only finite numbers (anything else in a hand-edited file is dropped). */
export function cleanOverrides(v: unknown): Overrides {
  const out: Overrides = {};
  if (!isObj(v)) return out;
  for (const [k, x] of Object.entries(v)) if (typeof x === 'number' && Number.isFinite(x)) out[k] = x;
  return out;
}

function sortKeys(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(o).sort()) out[k] = isObj(o[k]) ? sortKeys(o[k]) : o[k];
  return out;
}

/** Overrides (or a set of presets) as pretty JSON, keys sorted (stable diffs). */
export function serialise(o: Overrides | Presets): string {
  return JSON.stringify(sortKeys(o), null, 2);
}

export interface Parsed {
  /** A single tune (plain `{ path: value }`), or null if the text held presets. */
  overrides: Overrides | null;
  /** Named presets (`{ name: { path: value } }`), or null. */
  presets: Presets | null;
  /** Paths that don't name a tunable (ignored when applied). */
  unknown: string[];
}

/** Parse pasted / imported JSON: one tune or a set of named presets. Throws on bad JSON. */
export function parseTuning(text: string): Parsed {
  const v: unknown = JSON.parse(text);
  if (!isObj(v)) throw new Error('expected a JSON object');
  const known = new Set(TUNABLES.map((t) => t.path));
  const vals = Object.values(v);
  if (vals.length > 0 && vals.every(isObj)) {
    const presets: Presets = {};
    const unknown = new Set<string>();
    for (const [name, o] of Object.entries(v)) {
      presets[name] = cleanOverrides(o);
      for (const k of Object.keys(presets[name])) if (!known.has(k)) unknown.add(k);
    }
    return { overrides: null, presets, unknown: [...unknown] };
  }
  const overrides = cleanOverrides(v);
  return { overrides, presets: null, unknown: Object.keys(overrides).filter((k) => !known.has(k)) };
}

function readJson(key: string, s?: Storage | null): unknown {
  try {
    const raw = store(s)?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The auto-saved live overrides (`tethered.tuning`). */
export function loadOverrides(s?: Storage | null): Overrides {
  return cleanOverrides(readJson(TUNING_KEY, s));
}

export function saveOverrides(o: Overrides, s?: Storage | null): void {
  const st = store(s);
  try {
    if (Object.keys(o).length === 0) st?.removeItem(TUNING_KEY);
    else st?.setItem(TUNING_KEY, JSON.stringify(o));
  } catch {
    // storage full or blocked: the tuning still applies for this session
  }
}

/** Boot: apply the saved overrides before the first Match is made. Returns them. */
export function applyStoredTuning(s?: Storage | null): Overrides {
  const o = loadOverrides(s);
  applyTuning(o);
  return o;
}

/** Named presets (`tethered.tuning.presets`). */
export function loadPresets(s?: Storage | null): Presets {
  const v = readJson(PRESETS_KEY, s);
  const out: Presets = {};
  if (isObj(v)) for (const [k, o] of Object.entries(v)) if (isObj(o)) out[k] = cleanOverrides(o);
  return out;
}

export function savePresets(p: Presets, s?: Storage | null): void {
  try {
    store(s)?.setItem(PRESETS_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

/**
 * Tunables read when a match is built, not every tick: bot skill (read when a
 * bot is made) and the movement numbers baked into the nav graph.
 */
export function needsRestart(path: string): boolean {
  return path.startsWith('bots.') || path === 'move.gravity' || path === 'move.run' || path === 'move.jump';
}

// ------------------------------------------------------------ copy as code

/** Where each tuning group lives in the source (src/sim/). */
const SOURCES: Record<string, [file: string, obj: string]> = {
  move: ['physics.ts', 'MOVE'],
  rules: ['weapons.ts', 'RULES'],
  carbine: ['weapons.ts', 'CARBINE'],
  scatter: ['weapons.ts', 'SCATTER'],
  hydra: ['weapons.ts', 'HYDRA'],
  pistol: ['weapons.ts', 'PISTOL'],
  blade: ['weapons.ts', 'BLADE'],
  bots: ['bot.ts', 'BOT_DIFF'],
  weapons: ['weapons.ts', 'WEAPONS'],
};

/** A number without float noise (0.30000000000000004 → 0.3). */
export function fmtNum(v: number): string {
  return String(Number(v.toPrecision(6)));
}

/** "weapons.ts CARBINE.emp.radius" for the tuning path "carbine.emp.radius". */
export function sourceOf(path: string): string {
  const [group, ...rest] = path.split('.');
  const src = SOURCES[group];
  if (!src) return path;
  const [file, obj] = src;
  // WEAPONS is an array of defs keyed by id.
  if (group === 'weapons') return `${file} ${obj}[id '${rest[0]}'].${rest.slice(1).join('.')}`;
  return `${file} ${obj}.${rest.join('.')}`;
}

/**
 * The changes as the source edits that make them the shipped defaults, one per
 * line, sorted by file: `weapons.ts CARBINE.damage: 10 → 14`.
 */
export function copyAsCode(o: Overrides): string {
  const lines = Object.entries(o)
    .filter(([p, v]) => defaultValue(p) !== undefined && defaultValue(p) !== v)
    .map(([p, v]) => `${sourceOf(p)}: ${fmtNum(defaultValue(p)!)} → ${fmtNum(v)}`)
    .sort();
  if (lines.length === 0) return '// TETHER tuning: no changes from the shipped defaults';
  return [`// TETHER tuning: ${lines.length} change${lines.length === 1 ? '' : 's'} to make in src/sim/`, ...lines].join('\n');
}
