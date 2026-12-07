// Headless all-bot match: `npm run botmatch -- [seconds] [difficulty] [seed] [map] [--tuning file.json] [--map file.json]`.
// Prints the score, per-bot stats and how kills were made: a quick balance and
// bot-behaviour check without a browser. `--tuning` applies a dev-panel tune
// (Export / Copy JSON: `{ "move.run": 10, ... }`) before the match is built.
// [map] is a map id (yard) or a map JSON file from the map designer (path
// ending in .json); `--map file.json` works too.
// `--json` prints the balance report (src/sim/report.ts, the same numbers the
// balance lab aggregates) instead.

import { readFileSync } from 'node:fs';
import { parseTuning, serialise } from '../src/dev/presets.ts';
import type { Difficulty } from '../src/sim/bot.ts';
import { accuracy, computeAwards, favouriteWeapon } from '../src/sim/feats.ts';
import { registerMap } from '../src/sim/map.ts';
import { parseMap } from '../src/sim/mapio.ts';
import { Match } from '../src/sim/match.ts';
import { runReport } from '../src/sim/report.ts';
import { WEAPONS } from '../src/sim/weapons.ts';
import { applyTuning, diffTuning } from '../src/sim/tuning.ts';
import { TEAM_NAMES, TICK } from '../src/sim/world.ts';

const json = process.argv.includes('--json');
const args = process.argv.slice(2).filter((a) => a !== '--json');
const ti = args.indexOf('--tuning');
if (ti >= 0) {
  const file = args[ti + 1];
  args.splice(ti, 2);
  if (!file) throw new Error('--tuning needs a JSON file');
  const parsed = parseTuning(readFileSync(file, 'utf8'));
  if (!parsed.overrides) throw new Error(`${file} holds named presets: export a single tune (Copy JSON / Export)`);
  if (parsed.unknown.length) console.warn(`unknown tuning paths ignored: ${parsed.unknown.join(', ')}`);
  applyTuning(parsed.overrides);
  (json ? console.error : console.log)(`tuning from ${file}: ${serialise(diffTuning()).replace(/\s+/g, ' ')}`);
}
const mapFlag = args.indexOf('--map');
const mapArg = mapFlag >= 0 ? args.splice(mapFlag, 2)[1] : undefined;
const secs = Number(args[0] ?? 180);
const diff = (args[1] ?? 'normal') as Difficulty;
const seed = Number(args[2] ?? 1);
let map = mapArg ?? args[3]; // e.g. yard (default: the default map) or path/to/map.json
if (map?.endsWith('.json')) {
  const file = map;
  const m = parseMap(readFileSync(file, 'utf8'));
  registerMap(m.id, () => parseMap(readFileSync(file, 'utf8')));
  map = m.id;
}
if (json) {
  console.log(JSON.stringify(runReport({ seconds: secs, difficulty: diff, seed, map }), null, 1));
  process.exit(0);
}

const t0 = performance.now();
const m = new Match({ difficulty: diff, humanTeam: -1, seed, timeLimit: secs + 10, scoreLimit: 999, map });
const w = m.world;
const byWeapon: Record<string, number> = {};
let heads = 0;
const pickups: Record<string, number> = {};
let dodges = 0;
let shots = 0;
let hits = 0;
let maxIdle = 0;
const fired: Record<string, number> = {};
const dmg: Record<string, number> = {};
const idle = new Map<number, number>();
const feats: Record<string, number> = {};
const radio: string[] = [];
const ticks = Math.round(secs / TICK);
for (let i = 0; i < ticks; i++) {
  m.step();
  for (const e of w.events) {
    if (e.type === 'kill') {
      byWeapon[e.weapon] = (byWeapon[e.weapon] ?? 0) + 1;
      if (e.head) heads++;
    } else if (e.type === 'pickup') pickups[e.kind] = (pickups[e.kind] ?? 0) + 1;
    else if (e.type === 'dodge') dodges++;
    else if (e.type === 'fire') {
      shots++;
      const k = WEAPONS[e.weapon].id + (e.alt ? '-alt' : '');
      fired[k] = (fired[k] ?? 0) + 1;
    } else if (e.type === 'hit') {
      hits++;
      dmg[e.kind] = (dmg[e.kind] ?? 0) + e.damage;
    } else if (e.type === 'feat') {
      const k = e.feat + (e.feat === 'multi' || e.feat === 'spree' ? e.n : '');
      feats[k] = (feats[k] ?? 0) + 1;
    } else if (e.type === 'announce') feats[e.what] = (feats[e.what] ?? 0) + 1;
    else if (e.type === 'radio') radio.push(`${w.time.toFixed(0).padStart(4)}s ${w.players[e.p].name}: ${e.text}`);
  }
  // Longest time any bot spent standing still while alive.
  for (const p of w.players) {
    const moving = Math.hypot(p.vel.x, p.vel.z) > 0.5 || !p.alive;
    const t = moving ? 0 : (idle.get(p.id) ?? 0) + TICK;
    idle.set(p.id, t);
    maxIdle = Math.max(maxIdle, t);
  }
}
const ms = performance.now() - t0;
console.log(`${w.map.name} ${w.settings.teamSize}v${w.settings.teamSize} ${secs}s ${diff} seed ${seed}: ${TEAM_NAMES[0]} ${w.score[0]} - ${w.score[1]} ${TEAM_NAMES[1]}  (sim ${ms.toFixed(0)} ms, ${((ms / ticks) * 1000).toFixed(0)} µs/tick)`);
for (const p of w.players) {
  const s = w.stats.of(p.id);
  const extra = `best spree ${String(s.bestStreak).padStart(2)}  acc ${String(Math.round(accuracy(s) * 100)).padStart(2)}%  dmg ${String(Math.round(s.damage)).padStart(5)}  fav ${favouriteWeapon(s)}`;
  console.log(`  ${TEAM_NAMES[p.team].padEnd(11)} ${p.name.padEnd(10)} K ${String(p.kills).padStart(3)}  D ${String(p.deaths).padStart(3)}  ${extra}`);
}
console.log('kills by weapon', byWeapon, 'headshot kills', heads);
console.log('pickups', pickups);
console.log('fired', fired);
console.log('damage dealt', Object.fromEntries(Object.entries(dmg).map(([k, v]) => [k, Math.round(v)])));
console.log('feats', feats);
console.log('awards', computeAwards(w, w.stats).map((a) => `${a.title}: ${w.players[a.player].name} (${a.blurb})`));
console.log(`radio ${radio.length} lines, e.g.\n${radio.slice(0, 12).join('\n')}`);
console.log(`dodges ${dodges}, shots ${shots}, hits ${hits}, longest idle ${maxIdle.toFixed(1)}s`);
