// Live tuning: one registry of every number a designer might want to turn,
// keyed by a stable dotted path ("move.run", "carbine.emp.radius",
// "bots.hard.aimError", "weapons.carbine.maxAmmo"...).
//
// The tunable objects (MOVE, RULES, weapon blocks, BOT_DIFF, WEAPONS) are plain
// mutable objects that the sim reads at use, so writing a value here takes
// effect on the next tick. Two caveats:
//  - bot skill (bots.*) is read when a bot's profile is made: it applies to
//    bots created after the change (restart the match);
//  - move.gravity / move.run / move.jump are also baked into the bot nav graph
//    when it's built: big changes need a nav rebuild (new match/map load).
//
// Overrides are plain JSON ({ path: value }) so they can be saved, shared,
// pasted into a bot-match run or posted to a worker.

import { OBJECTIVES } from './assault.ts';
import { BOT_DIFF, PERCEPTION } from './bot.ts';
import { MOVE } from './physics.ts';
import { ADS, BLADE, CARBINE, HYDRA, MORTAR, PISTOL, RAIL, RULES, SCATTER, SMG, THROW, WEAPONS } from './weapons.ts';

export type Overrides = Record<string, number>;

export interface Tunable {
  /** Dotted path, e.g. "carbine.emp.radius". */
  path: string;
  /** Top-level group ("move", "rules", "carbine", "bots", "weapons"...). */
  group: string;
  /** Default value (what the code ships with). */
  def: number;
  /** Suggested slider range and step. */
  min: number;
  max: number;
  step: number;
}

type Obj = Record<string, unknown>;

const ROOTS: [string, Obj][] = [
  ['move', MOVE],
  ['rules', RULES],
  ['carbine', CARBINE],
  ['scatter', SCATTER],
  ['hydra', HYDRA],
  ['pistol', PISTOL],
  ['blade', BLADE],
  ['smg', SMG],
  ['rail', RAIL],
  ['mortar', MORTAR],
  ['throw', THROW],
  ['ads', ADS],
  ['bots', BOT_DIFF as unknown as Obj],
  ['perception', PERCEPTION],
  ['assault', OBJECTIVES],
  ['weapons', Object.fromEntries(WEAPONS.map((w) => [w.id, w])) as Obj],
];

/** Fields that are numbers but not tuning (none yet; add paths here to hide them). */
const HIDDEN = new Set<string>([]);

function walk(prefix: string, o: Obj, out: [string, Obj, string][]): void {
  for (const [k, v] of Object.entries(o)) {
    const path = `${prefix}.${k}`;
    if (typeof v === 'number') {
      if (!HIDDEN.has(path)) out.push([path, o, k]);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) walk(path, v as Obj, out);
  }
}

const slots: [string, Obj, string][] = [];
for (const [name, o] of ROOTS) walk(name, o, slots);
const byPath = new Map(slots.map(([p, o, k]) => [p, { o, k }]));

function niceStep(v: number): number {
  const a = Math.abs(v);
  if (a === 0) return 0.01;
  if (Number.isInteger(v) && a >= 2) return 1;
  const mag = 10 ** Math.floor(Math.log10(a));
  return mag / 10;
}

/** Every tunable number with its default and a suggested range. */
export const TUNABLES: readonly Tunable[] = slots.map(([path, o, k]) => {
  const def = o[k] as number;
  const step = niceStep(def);
  const max = def === 0 ? 1 : def > 0 ? def * 3 : 0;
  const min = def < 0 ? def * 3 : 0;
  return { path, group: path.split('.')[0], def, min, max: Math.max(max, step), step };
});

const DEFAULTS: Overrides = Object.fromEntries(TUNABLES.map((t) => [t.path, t.def]));

export function getValue(path: string): number | undefined {
  const s = byPath.get(path);
  return s ? (s.o[s.k] as number) : undefined;
}

/** Set one value. Unknown paths are ignored (returns false), so old presets keep loading. */
export function setValue(path: string, v: number): boolean {
  const s = byPath.get(path);
  if (!s || !Number.isFinite(v)) return false;
  s.o[s.k] = v;
  return true;
}

/** Reset everything to the shipped defaults, then apply `over`. */
export function applyTuning(over: Overrides = {}): void {
  for (const [p, v] of Object.entries(DEFAULTS)) setValue(p, v);
  for (const [p, v] of Object.entries(over)) setValue(p, v);
}

export function resetTuning(): void {
  applyTuning({});
}

/** The values that differ from the defaults right now. */
export function diffTuning(): Overrides {
  const out: Overrides = {};
  for (const t of TUNABLES) {
    const v = getValue(t.path)!;
    if (v !== t.def) out[t.path] = v;
  }
  return out;
}

export function defaultValue(path: string): number | undefined {
  return DEFAULTS[path];
}
