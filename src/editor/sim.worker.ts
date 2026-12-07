// Map designer worker: nav-graph validation and headless bot matches off the
// UI thread.

import type { GameMap } from '../sim/map.ts';
import { runPlaytest, type PlaytestOptions } from './playtest.ts';
import type { Flip } from './symmetry.ts';
import { validateMap } from './validate.ts';

export type WorkerRequest =
  | { id: number; type: 'validate'; map: GameMap; symmetry: Flip | null }
  | { id: number; type: 'playtest'; map: GameMap; opts: PlaytestOptions };

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'validate') {
      const r = validateMap(req.map, req.symmetry);
      post({ id: req.id, type: 'validate', result: r }, [r.nav.pos.buffer, r.nav.state.buffer, r.nav.links.buffer, r.nav.jump.buffer]);
    } else {
      const r = runPlaytest(req.map, req.opts, (t) => post({ id: req.id, type: 'progress', t }));
      post({ id: req.id, type: 'playtest', result: r });
    }
  } catch (e) {
    post({ id: req.id, type: 'error', error: String((e as Error)?.stack ?? e) });
  }
};
