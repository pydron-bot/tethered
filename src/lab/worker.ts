// Balance lab worker: runs headless bot matches (src/sim/report.ts) one job at a
// time. Each worker keeps its maps and nav graphs between jobs (match.ts caches
// them; report.ts rebuilds a graph only when movement tuning changes it).

import { forgetMap } from '../sim/match.ts';
import { registerMap, type GameMap } from '../sim/map.ts';
import { runReport, type ReportOptions } from '../sim/report.ts';

export interface LabJob {
  id: number;
  opts: ReportOptions;
  /** A map the worker can't build itself (custom maps), as JSON. */
  mapJson?: string;
}

export type LabReply = { type: 'done'; id: number; report: ReturnType<typeof runReport> } | { type: 'error'; id: number; message: string };

const custom = new Map<string, string>();

self.onmessage = (e: MessageEvent<LabJob>) => {
  const job = e.data;
  try {
    if (job.mapJson && job.opts.map && custom.get(job.opts.map) !== job.mapJson) {
      const json = job.mapJson;
      registerMap(job.opts.map, () => JSON.parse(json) as GameMap);
      forgetMap(job.opts.map);
      custom.set(job.opts.map, json);
    }
    const report = runReport(job.opts);
    (self as unknown as Worker).postMessage({ type: 'done', id: job.id, report } satisfies LabReply);
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: 'error', id: job.id, message: String((err as Error)?.stack ?? err) } satisfies LabReply);
  }
};
