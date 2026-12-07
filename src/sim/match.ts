// A match: the World plus the bots filling every slot a human isn't in.
// Runs headless (tests, tools/botmatch.ts) or under the renderer.

import { Bot, COMPANY_NAMES, makeProfile, TeamBoard, UNION_NAMES, type Difficulty } from './bot.ts';
import { DEFAULT_MAP, makeMap, MAPS, PRACTICE_MAPS, type GameMap } from './map.ts';
import { buildNav, markGates, type NavGraph } from './nav.ts';
import { Radio } from './radio.ts';
import { Rng } from './rng.ts';
import { TICK, World, type Input, type MatchSettings } from './world.ts';

export interface MatchOptions extends Partial<MatchSettings> {
  difficulty: Difficulty;
  /** Team the human plays on, or -1 for an all-bot match (spectate / attract mode). */
  humanTeam: number;
  humanName?: string;
  /** Map id (see MAPS); defaults to the one set with setDefaultMap. */
  map?: string;
  /** Per-team bot skill (balance lab: hard vs normal); defaults to `difficulty` for both. */
  teamDifficulty?: [Difficulty, Difficulty];
  /** Frames per team when the teams differ (practice: you alone against the dummies); default teamSize each. */
  teamSizes?: [number, number];
}

// Maps and their nav graphs are built once per id and shared by every match.
const cache = new Map<string, { map: GameMap; nav: NavGraph }>();
let defaultMap = DEFAULT_MAP;

/** Pick the map new matches use when they don't name one (e.g. from ?map=). Unknown ids are ignored. */
export function setDefaultMap(id: string | null | undefined): void {
  if (id && MAPS[id]) defaultMap = id;
}

/** Drop a map's cached map + nav graph (after editing or re-registering it). */
export function forgetMap(id: string): void {
  cache.delete(id);
}

function mapAndNav(id: string): { map: GameMap; nav: NavGraph } {
  let c = cache.get(id);
  if (!c) {
    const map = PRACTICE_MAPS[id] ? PRACTICE_MAPS[id]() : makeMap(id);
    const nav = buildNav(map);
    if (map.assault) markGates(nav, map.assault.gates);
    c = { map, nav };
    cache.set(id, c);
  }
  return c;
}

export class Match {
  readonly world: World;
  readonly bots: Bot[] = [];
  readonly human: number;
  readonly nav: NavGraph;
  /** Bot radio chatter (flavour only; its own Rng, never touches the fight). */
  readonly radio: Radio;

  constructor(opts: MatchOptions) {
    const { map, nav } = mapAndNav(opts.map && (MAPS[opts.map] || PRACTICE_MAPS[opts.map]) ? opts.map : defaultMap);
    this.nav = nav;
    // The map sets the default team size and score limit; options left undefined don't override them.
    const given = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
    this.world = new World(map, { teamSize: map.teamSize, scoreLimit: map.scoreLimit, ...given });
    const rng = new Rng((opts.seed ?? 1) * 7919 + 17);
    const boards = [new TeamBoard(), new TeamBoard()];
    const size = this.world.settings.teamSize;
    const names = [rng.shuffled(UNION_NAMES), rng.shuffled(COMPANY_NAMES)];
    let human = -1;
    const sizes = opts.teamSizes ?? [size, size];
    // Interleave teams so spawn order is fair.
    for (let i = 0; i < Math.max(...sizes); i++) {
      for (const team of [0, 1]) {
        if (i >= sizes[team]) continue;
        if (human < 0 && team === opts.humanTeam) {
          human = this.world.addPlayer(opts.humanName ?? 'You', team, false).id;
          continue;
        }
        const name = names[team][i % names[team].length];
        const p = this.world.addPlayer(name, team, true);
        this.bots.push(new Bot(this.world, this.nav, boards[team], p.id, makeProfile(name, opts.teamDifficulty?.[team] ?? opts.difficulty, rng), rng.int(1e9)));
      }
    }
    this.human = human;
    this.radio = new Radio(opts.seed ?? 1);
  }

  /** One fixed tick. */
  step(humanInput?: Input): void {
    const inputs: (Input | undefined)[] = [];
    // Dev "freeze bots": brains skipped, frames stand idle.
    if (!this.world.dev.freezeBots) for (const b of this.bots) inputs[b.id] = b.think(TICK);
    if (this.human >= 0) inputs[this.human] = humanInput;
    this.world.step(inputs);
    this.radio.process(this.world);
  }
}
