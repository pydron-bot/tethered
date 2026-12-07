// A match: the World plus the bots filling every slot a human isn't in.
// Runs headless (tests, tools/botmatch.ts) or under the renderer.

import { Bot, COMPANY_NAMES, makeProfile, TeamBoard, UNION_NAMES, type Difficulty } from './bot.ts';
import { refineryYard, type GameMap } from './map.ts';
import { buildNav, type NavGraph } from './nav.ts';
import { Radio } from './radio.ts';
import { Rng } from './rng.ts';
import { TICK, World, type Input, type MatchSettings } from './world.ts';

export interface MatchOptions extends Partial<MatchSettings> {
  difficulty: Difficulty;
  /** Team the human plays on, or -1 for an all-bot match (spectate / attract mode). */
  humanTeam: number;
  humanName?: string;
}

let cachedNav: { map: GameMap; nav: NavGraph } | null = null;

export class Match {
  readonly world: World;
  readonly bots: Bot[] = [];
  readonly human: number;
  readonly nav: NavGraph;
  /** Bot radio chatter (flavour only; its own Rng, never touches the fight). */
  readonly radio: Radio;

  constructor(opts: MatchOptions) {
    const map = cachedNav?.map ?? refineryYard();
    if (!cachedNav) cachedNav = { map, nav: buildNav(map) };
    this.nav = cachedNav.nav;
    this.world = new World(map, opts);
    const rng = new Rng((opts.seed ?? 1) * 7919 + 17);
    const boards = [new TeamBoard(), new TeamBoard()];
    const size = this.world.settings.teamSize;
    const names = [rng.shuffled(UNION_NAMES), rng.shuffled(COMPANY_NAMES)];
    let human = -1;
    // Interleave teams so spawn order is fair.
    for (let i = 0; i < size; i++) {
      for (const team of [0, 1]) {
        if (human < 0 && team === opts.humanTeam) {
          human = this.world.addPlayer(opts.humanName ?? 'You', team, false).id;
          continue;
        }
        const name = names[team][i % names[team].length];
        const p = this.world.addPlayer(name, team, true);
        this.bots.push(new Bot(this.world, this.nav, boards[team], p.id, makeProfile(name, opts.difficulty, rng), rng.int(1e9)));
      }
    }
    this.human = human;
    this.radio = new Radio(opts.seed ?? 1);
  }

  /** One fixed tick. */
  step(humanInput?: Input): void {
    const inputs: (Input | undefined)[] = [];
    for (const b of this.bots) inputs[b.id] = b.think(TICK);
    if (this.human >= 0) inputs[this.human] = humanInput;
    this.world.step(inputs);
    this.radio.process(this.world);
  }
}
