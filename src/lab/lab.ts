// Balance lab (lab.html): run batches of headless all-bot matches in Web
// Workers and turn them into balance numbers: fairness, pace, weapons,
// time-to-kill, pickups, feats, bot skill and a death heatmap. Optional A/B:
// two tuning presets over the same seeds.

import './lab.css';
import type { Difficulty } from '../sim/bot.ts';
import { makeMap, MAPS, type GameMap } from '../sim/map.ts';
import { KILL_WEAPONS, LIFE_BIN, TTK_BIN, type MatchReport, type ReportOptions } from '../sim/report.ts';
import { TUNABLES, type Overrides } from '../sim/tuning.ts';
import {
  abText,
  binHeat,
  compare,
  fmt,
  matchesCSV,
  summarize,
  TEAM_LABELS,
  textSummary,
  WEAPON_LABELS,
  type Bounds,
  type Dist,
  type Summary,
} from './aggregate.ts';
import type { LabJob, LabReply } from './worker.ts';

// Maps the workers can build themselves; anything registered later (custom maps
// from the map designer) is sent to them as JSON.
const BUILTIN = new Set(Object.keys(MAPS));
// Custom maps: register them here (as the game does at boot) before fillMaps().

const TUNING_KEY = 'tethered.tuning';
const PRESETS_KEY = 'tethered.tuning.presets';
const FORM_KEY = 'tethered.lab';
const KNOWN = new Set(TUNABLES.map((t) => t.path));

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// ------------------------------------------------------------------ form

const f = {
  map: $<HTMLSelectElement>('f-map'),
  size: $<HTMLInputElement>('f-size'),
  d0: $<HTMLSelectElement>('f-d0'),
  d1: $<HTMLSelectElement>('f-d1'),
  len: $<HTMLInputElement>('f-len'),
  limit: $<HTMLInputElement>('f-limit'),
  n: $<HTMLInputElement>('f-n'),
  seed: $<HTMLInputElement>('f-seed'),
  workers: $<HTMLInputElement>('f-workers'),
  ta: $<HTMLSelectElement>('f-ta'),
  ja: $<HTMLTextAreaElement>('f-ja'),
  ia: $('f-ia'),
  ab: $<HTMLInputElement>('f-ab'),
  tb: $<HTMLSelectElement>('f-tb'),
  jb: $<HTMLTextAreaElement>('f-jb'),
  ib: $('f-ib'),
};

const mapCache = new Map<string, GameMap>();
function mapOf(id: string): GameMap {
  let m = mapCache.get(id);
  if (!m) mapCache.set(id, (m = makeMap(id)));
  return m;
}

function fillMaps(): void {
  f.map.innerHTML = Object.keys(MAPS)
    .map((id) => `<option value="${esc(id)}">${esc(mapOf(id).name)} (${esc(id)})</option>`)
    .join('');
}

function readJSON<T>(key: string, def: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : def;
  } catch {
    return def;
  }
}

function presets(): Record<string, Overrides> {
  const p = readJSON<Record<string, Overrides>>(PRESETS_KEY, {});
  return p && typeof p === 'object' ? p : {};
}

function fillTuning(sel: HTMLSelectElement): void {
  const keep = sel.value;
  const cur = readJSON<Overrides>(TUNING_KEY, {});
  const opts = [
    `<option value="none">Defaults (no tuning)</option>`,
    `<option value="current">Current dev-panel tuning (${Object.keys(cur ?? {}).length} changes)</option>`,
    ...Object.keys(presets()).map((n) => `<option value="preset:${esc(n)}">Preset: ${esc(n)}</option>`),
    `<option value="json">Paste JSON…</option>`,
  ];
  sel.innerHTML = opts.join('');
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

/** The overrides a tuning select (+ its JSON box) stands for, and anything wrong with them. */
function resolveTuning(sel: HTMLSelectElement, json: HTMLTextAreaElement): { tuning: Overrides; label: string; error: string } {
  const v = sel.value;
  let raw: unknown = {};
  let label = 'defaults';
  try {
    if (v === 'current') {
      raw = readJSON<Overrides>(TUNING_KEY, {});
      label = 'current tuning';
    } else if (v.startsWith('preset:')) {
      label = v.slice(7);
      raw = presets()[label] ?? {};
    } else if (v === 'json') {
      label = 'pasted JSON';
      raw = json.value.trim() ? JSON.parse(json.value) : {};
    }
  } catch (e) {
    return { tuning: {}, label, error: `bad JSON: ${(e as Error).message}` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { tuning: {}, label, error: 'tuning must be an object of { "path": number }' };
  const tuning: Overrides = {};
  const bad: string[] = [];
  for (const [k, n] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof n !== 'number' || !Number.isFinite(n)) bad.push(`${k} (not a number)`);
    else {
      tuning[k] = n;
      if (!KNOWN.has(k)) bad.push(`${k} (unknown path, ignored by the sim)`);
    }
  }
  return { tuning, label, error: bad.length ? bad.join(', ') : '' };
}

function showTuning(sel: HTMLSelectElement, json: HTMLTextAreaElement, info: HTMLElement): void {
  json.classList.toggle('hidden', sel.value !== 'json');
  const r = resolveTuning(sel, json);
  const items = Object.entries(r.tuning).map(([k, v]) => `${esc(k)}=${v}`);
  info.innerHTML = (items.length ? items.join(' · ') : 'no changes') + (r.error ? `<div class="bad">${esc(r.error)}</div>` : '');
}

function refreshForm(): void {
  showTuning(f.ta, f.ja, f.ia);
  showTuning(f.tb, f.jb, f.ib);
  $('ab-b').classList.toggle('hidden', !f.ab.checked);
}

function saveForm(): void {
  const s: Record<string, string | boolean> = {};
  for (const [k, el] of Object.entries(f)) {
    if (el instanceof HTMLInputElement && el.type === 'checkbox') s[k] = el.checked;
    else if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) s[k] = el.value;
  }
  localStorage.setItem(FORM_KEY, JSON.stringify(s));
}

function loadForm(): void {
  const s = readJSON<Record<string, string | boolean>>(FORM_KEY, {});
  for (const [k, v] of Object.entries(s)) {
    const el = (f as Record<string, HTMLElement>)[k];
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v;
    else if (el instanceof HTMLSelectElement) {
      if ([...el.options].some((o) => o.value === v)) el.value = String(v);
    } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.value = String(v);
  }
}

// ------------------------------------------------------------------- run

interface Variant {
  name: 'A' | 'B';
  label: string;
  tuning: Overrides;
  reports: (MatchReport | null)[];
}

interface Run {
  config: { map: string; teamSize: number; difficulty: [Difficulty, Difficulty]; seconds: number; scoreLimit?: number; seeds: number[] };
  variants: Variant[];
  started: number;
  done: number;
  total: number;
  errors: string[];
  finished: boolean;
  cancelled: boolean;
}

let run: Run | null = null;
let workers: Worker[] = [];
let renderQueued = false;

function defaultWorkers(): number {
  return Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 2) - 1));
}

function startRun(): void {
  if (run && !run.finished) return;
  const mapId = f.map.value;
  const map = mapOf(mapId);
  const n = Math.max(1, Math.min(1000, Math.floor(Number(f.n.value) || 1)));
  const seed0 = Math.floor(Number(f.seed.value) || 0);
  const seconds = Math.max(10, Number(f.len.value) || 180);
  const limit = Number(f.limit.value);
  const teamSize = Math.max(1, Math.min(16, Math.floor(Number(f.size.value) || map.teamSize)));
  const difficulty: [Difficulty, Difficulty] = [f.d0.value as Difficulty, f.d1.value as Difficulty];
  const seeds = Array.from({ length: n }, (_, i) => seed0 + i);
  const ta = resolveTuning(f.ta, f.ja);
  const variants: Variant[] = [{ name: 'A', label: ta.label, tuning: ta.tuning, reports: seeds.map(() => null) }];
  if (f.ab.checked) {
    const tb = resolveTuning(f.tb, f.jb);
    variants.push({ name: 'B', label: tb.label, tuning: tb.tuning, reports: seeds.map(() => null) });
  }
  saveForm();
  run = {
    config: { map: mapId, teamSize, difficulty, seconds, scoreLimit: limit > 0 ? limit : undefined, seeds },
    variants,
    started: performance.now(),
    done: 0,
    total: seeds.length * variants.length,
    errors: [],
    finished: false,
    cancelled: false,
  };
  // Jobs interleave A and B so both fill in evenly.
  const jobs: { job: LabJob; v: number; s: number }[] = [];
  const mapJson = BUILTIN.has(mapId) ? undefined : JSON.stringify(map);
  seeds.forEach((seed, s) =>
    variants.forEach((vr, v) => {
      const opts: ReportOptions = { seconds, seed, map: mapId, teamSize, difficulty, tuning: vr.tuning, scoreLimit: run!.config.scoreLimit };
      jobs.push({ job: { id: jobs.length, opts, mapJson }, v, s });
    }),
  );
  const nw = Math.max(1, Math.min(jobs.length, Math.floor(Number(f.workers.value) || defaultWorkers())));
  let next = 0;
  const current = run;
  const feed = (w: Worker) => {
    if (next >= jobs.length || current.cancelled) return;
    w.postMessage(jobs[next++].job);
  };
  workers = [];
  for (let i = 0; i < nw; i++) {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<LabReply>) => {
      if (run !== current) return;
      const msg = e.data;
      const j = jobs[msg.id];
      if (msg.type === 'done') current.variants[j.v].reports[j.s] = msg.report;
      else current.errors.push(`seed ${j.job.opts.seed} (${current.variants[j.v].name}): ${msg.message.split('\n')[0]}`);
      current.done++;
      if (current.done >= current.total) finish(false);
      else feed(w);
      queueRender();
    };
    w.onerror = (e) => {
      current.errors.push(`worker error: ${e.message}`);
      queueRender();
    };
    workers.push(w);
    feed(w);
  }
  setRunning(true);
  updateProgress();
}

function finish(cancelled: boolean): void {
  if (!run) return;
  run.finished = true;
  run.cancelled = cancelled;
  for (const w of workers) w.terminate();
  workers = [];
  setRunning(false);
  queueRender();
}

function setRunning(on: boolean): void {
  $<HTMLButtonElement>('b-run').disabled = on;
  $<HTMLButtonElement>('b-cancel').disabled = !on;
  const has = !!run && run.done > 0;
  for (const id of ['b-json', 'b-csv', 'b-copy']) $<HTMLButtonElement>(id).disabled = on || !has;
}

function updateProgress(): void {
  if (!run) return;
  const r = run;
  const el = (performance.now() - r.started) / 1000;
  $('p-bar').style.width = `${(100 * r.done) / r.total}%`;
  let t = `${r.done}/${r.total} matches · ${el.toFixed(0)} s`;
  if (!r.finished && r.done > 0) t += ` · ~${Math.ceil((el / r.done) * (r.total - r.done))} s left`;
  if (!r.finished && r.done === 0) t += ' · building nav graphs…';
  if (r.finished) t += r.cancelled ? ' · cancelled (partial results)' : ' · done';
  if (r.errors.length) t += `<div class="warn">${r.errors.length} failed: ${esc(r.errors[0])}</div>`;
  $('p-text').innerHTML = t;
}

function queueRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    updateProgress();
    render();
    setRunning(!!run && !run.finished);
  }, 250);
}

setInterval(() => run && !run.finished && updateProgress(), 1000);

// --------------------------------------------------------------- results

const doneReports = (v: Variant) => v.reports.filter((r): r is MatchReport => r !== null);

function summaries(): { v: Variant; s: Summary; reports: MatchReport[] }[] {
  if (!run) return [];
  return run.variants.map((v) => ({ v, reports: doneReports(v), s: summarize(doneReports(v)) })).filter((x) => x.reports.length > 0);
}

const pct = (v: number) => fmt(v, 'pct');
const num = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '–');
const sec = (v: number) => fmt(v, 'sec');
const tag = (n: string) => `<span class="vtag ${n}">${n}</span>`;
const bar = (v: number, max: number, cls = '') => `<span class="bar ${cls}"><i style="width:${Number.isFinite(v) && max > 0 ? Math.max(0, Math.min(100, (100 * v) / max)) : 0}%"></i></span>`;

function render(): void {
  const S = summaries();
  const out = $('results');
  if (!run || S.length === 0) {
    if (run) out.innerHTML = '<p class="empty">Running… the first results appear when a match finishes.</p>';
    $('heat-sec').classList.add('hidden');
    return;
  }
  const ab = S.length === 2;
  const parts: string[] = [];
  parts.push(headline(S));
  if (ab) parts.push(abCard(S[0].s, S[1].s));
  parts.push(`<div class="grid2">${spreadCard(S)}${diffCard(S)}</div>`);
  parts.push(weaponsCard(S));
  parts.push(`<div class="grid2">${histCard('Time to kill', 'from the victim’s first hit in an engagement to its death', S.map((x) => x.s.ttk), (i) => `${(i * TTK_BIN).toFixed(1)}`, 's')}${histCard('Lifetimes', 'spawn to death', S.map((x) => x.s.life), (i) => `${i * LIFE_BIN}`, 's')}</div>`);
  parts.push(`<div class="grid2">${pickupsCard(S)}${featsCard(S)}</div>`);
  parts.push(matchesCard(S));
  out.innerHTML = parts.join('');
  $('heat-sec').classList.remove('hidden');
  fillHeatVariants(S.map((x) => x.v));
  drawHeat();
}

function headline(S: { v: Variant; s: Summary }[]): string {
  const s = S[0].s;
  const cfg = run!.config;
  const rows = S.map(({ v, s }) => {
    const w0 = s.winRate[0] * 100;
    const wd = s.drawRate * 100;
    const w1 = s.winRate[1] * 100;
    return `<div class="${S.length > 1 ? 'winrow' : ''}">${S.length > 1 ? tag(v.name) : ''}<div class="winbar" title="${s.wins[0]} / ${s.draws} / ${s.wins[1]} of ${s.matches}">
      <div class="w0" style="flex:${w0 || 0.001}">${TEAM_LABELS[0]} ${pct(s.winRate[0])}</div>
      ${s.draws ? `<div class="wd" style="flex:${wd}">draw ${pct(s.drawRate)}</div>` : ''}
      <div class="w1" style="flex:${w1 || 0.001}">${pct(s.winRate[1])} ${TEAM_LABELS[1]}</div></div></div>`;
  }).join('');
  const tile = (k: string, v: (s: Summary) => string, sub: (s: Summary) => string) =>
    `<div class="tile"><div class="k">${k}</div>${S.map(({ v: vr, s }) => `<div class="v">${S.length > 1 ? tag(vr.name) + ' ' : ''}${v(s)}</div><div class="s">${sub(s)}</div>`).join('')}</div>`;
  const fair = Math.abs(s.winRate[0] - s.winRate[1]) > s.winRateCI ? `<span class="warn">outside the ±${(s.winRateCI * 100).toFixed(0)} pt noise band</span>` : `within ±${(s.winRateCI * 100).toFixed(0)} pt noise (${s.matches} matches)`;
  return `<section class="card"><h2>${esc(s.mapName)} · ${cfg.teamSize}v${cfg.teamSize} · <span class="t0">${cfg.difficulty[0]}</span> vs <span class="t1">${cfg.difficulty[1]}</span> <small>${s.matches} matches × ${cfg.seconds} s · seeds ${cfg.seeds[0]}–${cfg.seeds[cfg.seeds.length - 1]} · ${s.minutes.toFixed(0)} min simulated · ~${(s.simMsMean / 1000).toFixed(1)} s CPU per match</small></h2>
    ${rows}<div class="dim" style="font-size:12px;margin:2px 0 10px">Fairness: ${fair}</div>
    <div class="tiles">
      ${tile('Score', (s) => `${num(s.scoreMean[0], 1)} – ${num(s.scoreMean[1], 1)}`, (s) => `diff ${num(s.diffMean, 1)} ± ${num(s.diffSd, 1)}`)}
      ${tile('Kills / min', (s) => num(s.killsPerMin), (s) => `± ${num(s.killsPerMinSd)} between matches`)}
      ${tile('Time to kill', (s) => sec(s.ttk.mean), (s) => `median ${sec(s.ttk.median)} · n ${s.ttk.n}`)}
      ${tile('Avg lifetime', (s) => sec(s.life.mean), (s) => `median ${sec(s.life.median)}`)}
      ${tile('Accuracy', (s) => pct(s.accuracy), (s) => `headshot kills ${pct(s.headKillPct)}`)}
      ${tile('Movement', (s) => `${num(s.dodgesPerMin, 1)}`, (s) => `dodges/min · max idle ${s.maxIdle.toFixed(1)} s`)}
    </div></section>`;
}

function abCard(a: Summary, b: Summary): string {
  const ra = run!.variants[0];
  const rb = run!.variants[1];
  // The change: every path where A and B differ.
  const keys = [...new Set([...Object.keys(ra.tuning), ...Object.keys(rb.tuning)])].sort();
  const changes = keys
    .filter((k) => ra.tuning[k] !== rb.tuning[k])
    .map((k) => {
      const def = TUNABLES.find((t) => t.path === k)?.def;
      return `${esc(k)}: ${ra.tuning[k] ?? def ?? '–'} → ${rb.tuning[k] ?? def ?? '–'}`;
    });
  const rows = compare(a, b)
    .map((d) => {
      const f = d.metric.fmt;
      const cls = d.notable ? 'notable' : '';
      return `<tr><td>${esc(d.metric.label)}</td><td>${fmt(d.a, f)}</td><td>${fmt(d.b, f)}</td><td class="${cls}">${fmt(d.delta, f, true)}</td><td class="${cls}">${Number.isFinite(d.rel) && f !== 'pct' ? fmt(d.rel, 'pct', true).replace(' pt', '%') : ''}</td></tr>`;
    })
    .join('');
  return `<section class="card"><h2>A/B <small>${tag('A')} ${esc(ra.label)} vs ${tag('B')} ${esc(rb.label)} · same seeds · amber = notable (≥ 5 pt or ≥ 10%)</small></h2>
    <div class="change">${changes.length ? changes.join('<br>') : 'A and B have the same tuning'}</div>
    <table><tr><th>metric</th><th>A</th><th>B</th><th>Δ</th><th>Δ %</th></tr>${rows}</table></section>`;
}

/** Score difference per match, one dot each (strip plot). */
function spreadCard(S: { v: Variant; s: Summary; reports: MatchReport[] }[]): string {
  const all = S.flatMap((x) => x.reports.map((r) => r.score[0] - r.score[1]));
  const m = Math.max(5, ...all.map(Math.abs));
  const W = 460;
  const rowH = 34;
  const H = 30 + rowH * S.length;
  const x = (d: number) => 30 + ((d + m) / (2 * m)) * (W - 60);
  let svg = `<line class="zero" x1="${x(0)}" y1="6" x2="${x(0)}" y2="${H - 18}"/>`;
  S.forEach(({ v, reports }, i) => {
    const y = 18 + i * rowH + rowH / 2;
    svg += `<line class="axis" x1="30" y1="${y}" x2="${W - 30}" y2="${y}"/>`;
    if (S.length > 1) svg += `<text x="4" y="${y + 4}">${v.name}</text>`;
    // Stack equal differences upwards so every match shows.
    const seen = new Map<number, number>();
    for (const r of reports) {
      const d = r.score[0] - r.score[1];
      const k = seen.get(d) ?? 0;
      seen.set(d, k + 1);
      const col = d > 0 ? 'var(--union)' : d < 0 ? 'var(--company)' : '#9aa3b0';
      svg += `<circle cx="${x(d)}" cy="${y - k * 5}" r="4.5" fill="${col}" stroke="#14161b" stroke-width="2"><title>seed ${r.seed}: ${r.score[0]} – ${r.score[1]}</title></circle>`;
    }
  });
  svg += `<text x="${x(-m) - 4}" y="${H - 4}" text-anchor="start">← ${TEAM_LABELS[1]} by ${m}</text><text x="${x(0)}" y="${H - 4}" text-anchor="middle">0</text><text x="${x(m) + 4}" y="${H - 4}" text-anchor="end">${TEAM_LABELS[0]} by ${m} →</text>`;
  return `<section class="card"><h2>Score spread <small>score difference per match, dot = one match</small></h2><svg viewBox="0 0 ${W} ${H}" width="100%">${svg}</svg></section>`;
}

/** Bot skill comparison (by difficulty) and per-team numbers. */
function diffCard(S: { v: Variant; s: Summary; reports: MatchReport[] }[]): string {
  const rows = S.flatMap(({ v, s }) =>
    s.difficulties.map(
      (d) => `<tr><td>${S.length > 1 ? tag(v.name) + ' ' : ''}${d.difficulty} <span class="dim">(${d.bots.toFixed(0)}/match)</span></td><td>${num(d.kd)}</td><td>${num(d.killsPerMin)}</td><td>${num(d.damagePerMin, 0)}</td><td>${pct(d.accuracy)}</td><td>${pct(d.headHitPct)}</td><td>${sec(d.lifeMean)}</td></tr>`,
    ),
  );
  const teams = S.flatMap(({ v, reports }) =>
    [0, 1].map((t) => {
      const k = reports.reduce((a, r) => a + r.teamKills[t], 0);
      const dmg = reports.reduce((a, r) => a + r.teamDamage[t], 0);
      const mins = reports.reduce((a, r) => a + r.seconds / 60, 0);
      const ps = reports.flatMap((r) => r.players.filter((p) => p.team === t));
      const deaths = ps.reduce((a, p) => a + p.deaths, 0);
      const shots = ps.reduce((a, p) => a + p.shots, 0);
      const landed = ps.reduce((a, p) => a + p.landed, 0);
      return `<tr><td>${S.length > 1 ? tag(v.name) + ' ' : ''}<span class="t${t}">${TEAM_LABELS[t]}</span></td><td>${num(k / Math.max(1, deaths))}</td><td>${num(k / mins)}</td><td>${num(dmg / mins, 0)}</td><td>${pct(landed / Math.max(1, shots))}</td><td></td><td></td></tr>`;
    }),
  );
  return `<section class="card"><h2>Bots <small>by difficulty, and by team</small></h2><table><tr><th></th><th>K/D</th><th>kills/min</th><th>dmg/min</th><th>accuracy</th><th>head hits</th><th>lifetime</th></tr>${rows.join('')}${teams.join('')}</table></section>`;
}

function weaponsCard(S: { v: Variant; s: Summary }[]): string {
  const kinds = KILL_WEAPONS.filter((k) => S.some(({ s }) => s.weapons.some((w) => w.kind === k)));
  const maxShare = Math.max(0.01, ...S.flatMap(({ s }) => s.weapons.flatMap((w) => [w.killShare || 0, w.damageShare || 0])));
  const rows = kinds
    .map((k) => {
      const cells = S.map(({ v, s }) => {
        const w = s.weapons.find((x) => x.kind === k);
        const cls = S.length > 1 ? v.name : '';
        if (!w) return `<td></td><td></td><td></td><td></td><td></td>`;
        return `<td>${bar(w.killShare, maxShare, cls)}${pct(w.killShare)} <span class="dim">(${w.kills})</span></td><td>${bar(w.damageShare, maxShare, cls)}${pct(w.damageShare)}</td><td>${pct(w.headKillPct)}</td><td>${pct(w.headHitPct)}</td><td>${sec(w.ttk)}</td>`;
      });
      if (S.length === 1) return `<tr><td>${esc(WEAPON_LABELS[k] ?? k)}</td>${cells[0]}</tr>`;
      return S.map((x, i) => `<tr><td>${i === 0 ? esc(WEAPON_LABELS[k] ?? k) : ''} ${tag(x.v.name)}</td>${cells[i]}</tr>`).join('');
    })
    .join('');
  return `<section class="card"><h2>Weapons <small>kills and damage by how the damage was dealt · TTK = mean time to kill for kills finished with it</small></h2>
    <table><tr><th>weapon</th><th>kill share</th><th>damage share</th><th>headshot kills</th><th>head hits</th><th>TTK</th></tr>${rows}</table></section>`;
}

function histCard(title: string, sub: string, ds: Dist[], tick: (i: number) => string, unit: string): string {
  const W = 460;
  const H = 150;
  const nb = ds[0].bins.length;
  // Shares, so A and B compare even with different counts.
  const shares = ds.map((d) => d.bins.map((b) => (d.n ? b / d.n : 0)));
  const max = Math.max(0.01, ...shares.flat());
  const bw = (W - 40) / nb;
  const colors = ['var(--a)', 'var(--b)'];
  let svg = `<line class="axis" x1="30" y1="${H - 20}" x2="${W - 6}" y2="${H - 20}"/>`;
  shares.forEach((sh, v) => {
    const w = (bw - 2) / shares.length;
    sh.forEach((s, i) => {
      if (s <= 0) return;
      const h = (s / max) * (H - 36);
      const x = 30 + i * bw + 1 + v * w;
      const last = i === nb - 1 ? '+' : '';
      svg += `<rect x="${x.toFixed(1)}" y="${(H - 20 - h).toFixed(1)}" width="${Math.max(1, w - 0.5).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${ds.length > 1 ? colors[v] : '#9aa3b0'}"><title>${tick(i)}${last}–${i < nb - 1 ? tick(i + 1) : ''} ${unit}: ${(s * 100).toFixed(1)}%${ds.length > 1 ? (v ? ' (B)' : ' (A)') : ''}</title></rect>`;
    });
  });
  const every = Math.ceil(nb / 8);
  for (let i = 0; i <= nb; i += every) svg += `<text x="${30 + i * bw}" y="${H - 6}" text-anchor="middle">${i < nb ? tick(i) : ''}</text>`;
  svg += `<text x="${W - 6}" y="${H - 6}" text-anchor="end">${unit}</text><text x="2" y="14">${(max * 100).toFixed(0)}%</text>`;
  const stats = ds.map((d, v) => `${ds.length > 1 ? tag(v ? 'B' : 'A') + ' ' : ''}mean ${sec(d.mean)} · median ${sec(d.median)} · n ${d.n}`).join(' &nbsp; ');
  return `<section class="card"><h2>${title} <small>${sub}</small></h2><div class="legend">${stats}</div><svg viewBox="0 0 ${W} ${H}" width="100%">${svg}</svg></section>`;
}

function pickupsCard(S: { v: Variant; s: Summary }[]): string {
  const base = S[0].s.pickups;
  const maxTaken = Math.max(1, ...S.flatMap(({ s }) => s.pickups.map((p) => p.takenPerMatch || 0)));
  const rows = base
    .map((p, i) =>
      S.map(({ v, s }, j) => {
        const q = s.pickups[i];
        const split = Number.isFinite(q.teamShare[0]) ? `<span class="split" title="${TEAM_LABELS[0]} ${pct(q.teamShare[0])} · ${TEAM_LABELS[1]} ${pct(q.teamShare[1])}"><i class="s0" style="flex:${q.teamShare[0]}"></i><i class="s1" style="flex:${q.teamShare[1]}"></i></span>` : '';
        const name = j === 0 ? `<b>${i + 1}</b> ${p.kind} <span class="dim">(${p.pos[0]}, ${p.pos[2]}) · ${p.respawn}s</span>` : '';
        return `<tr><td>${name} ${S.length > 1 ? tag(v.name) : ''}</td><td>${bar(q.takenPerMatch, maxTaken, S.length > 1 ? v.name : '')}${num(q.takenPerMatch, 1)}</td><td>${sec(q.idleMean)}</td><td>${split}</td></tr>`;
      }).join(''),
    )
    .join('');
  return `<section class="card"><h2>Pickups <small>numbers match the heatmap · idle = time it sat ready before someone took it</small></h2>
    <table><tr><th>spot</th><th>taken / match</th><th>idle after respawn</th><th>by team</th></tr>${rows}</table></section>`;
}

function featsCard(S: { v: Variant; s: Summary }[]): string {
  const keys = [...new Set(S.flatMap(({ s }) => Object.keys(s.feats)))].sort((a, b) => (S[0].s.feats[b] ?? 0) - (S[0].s.feats[a] ?? 0));
  const rows = keys.map((k) => `<tr><td>${esc(k)}</td>${S.map(({ s }) => `<td>${num(s.feats[k] ?? 0, 2)}</td>`).join('')}</tr>`).join('');
  return `<section class="card"><h2>Feats &amp; sprees <small>per match</small></h2><table><tr><th>feat</th>${S.map(({ v }) => `<th>${S.length > 1 ? tag(v.name) : 'count'}</th>`).join('')}</tr>${rows}</table></section>`;
}

function matchesCard(S: { v: Variant; s: Summary; reports: MatchReport[] }[]): string {
  const rows = S.flatMap(({ v, reports }) =>
    reports.map((r) => {
      const k = r.teamKills[0] + r.teamKills[1];
      const win = r.winner < 0 ? 'draw' : `<span class="t${r.winner}">${TEAM_LABELS[r.winner]}</span>`;
      return `<tr><td>${S.length > 1 ? tag(v.name) + ' ' : ''}${r.seed}</td><td>${r.score[0]} – ${r.score[1]}</td><td>${win}</td><td>${num(k / (r.seconds / 60))}</td><td>${r.ttk.n ? sec(r.ttk.sum / r.ttk.n) : '–'}</td><td>${r.life.n ? sec(r.life.sum / r.life.n) : '–'}</td><td>${r.maxIdle.toFixed(1)} s</td><td>${(r.simMs / 1000).toFixed(1)} s</td></tr>`;
    }),
  );
  return `<section class="card"><h2>Matches <small>longest idle = longest any frame stood still (stuck bots show up here)</small></h2><table><tr><th>seed</th><th>score</th><th>winner</th><th>kills/min</th><th>TTK</th><th>lifetime</th><th>longest idle</th><th>CPU</th></tr>${rows.join('')}</table></section>`;
}

// --------------------------------------------------------------- heatmap

const heat = {
  canvas: $<HTMLCanvasElement>('heat'),
  what: $<HTMLSelectElement>('h-what'),
  team: $<HTMLSelectElement>('h-team'),
  variant: $<HTMLSelectElement>('h-var'),
  weapon: $<HTMLSelectElement>('h-weapon'),
  cell: $<HTMLSelectElement>('h-cell'),
  info: $('h-info'),
  tip: $('h-tip'),
  grid: null as ReturnType<typeof binHeat> | null,
  scale: 1,
};
heat.weapon.innerHTML += KILL_WEAPONS.map((k, i) => `<option value="${i}">${esc(WEAPON_LABELS[k] ?? k)}</option>`).join('');

function fillHeatVariants(vs: Variant[]): void {
  const want = vs.map((v) => v.name).join();
  if (heat.variant.dataset.v === want) return;
  heat.variant.dataset.v = want;
  heat.variant.innerHTML = vs.map((v, i) => `<option value="${i}">${v.name}: ${esc(v.label)}</option>`).join('');
  heat.variant.classList.toggle('hidden', vs.length < 2);
}

function mapBounds(map: GameMap): Bounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const b of map.boxes) {
    minX = Math.min(minX, b.min.x);
    maxX = Math.max(maxX, b.max.x);
    minZ = Math.min(minZ, b.min.z);
    maxZ = Math.max(maxZ, b.max.z);
  }
  return { minX, maxX, minZ, maxZ };
}

function drawHeat(): void {
  if (!run) return;
  const S = summaries();
  const vi = Math.min(Number(heat.variant.value) || 0, run.variants.length - 1);
  const reports = doneReports(run.variants[vi]);
  const map = mapOf(run.config.map);
  const b = mapBounds(map);
  const cv = heat.canvas;
  const cssW = Math.min(1100, cv.parentElement!.clientWidth || 900);
  const scale = cssW / (b.maxX - b.minX);
  const cssH = (b.maxZ - b.minZ) * scale;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(cssW * dpr);
  cv.height = Math.round(cssH * dpr);
  cv.style.width = `${cssW}px`;
  cv.style.height = `${cssH}px`;
  heat.scale = scale;
  const g = cv.getContext('2d')!;
  g.setTransform(dpr * scale, 0, 0, dpr * scale, -b.minX * dpr * scale, -b.minZ * dpr * scale);
  g.fillStyle = '#0d0e12';
  g.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
  // Plan: boxes by height, low first; roofs and door lintels only as outlines (they'd hide what's under them).
  const solid = map.boxes.filter((x) => x.kind !== 'roof' && x.kind !== 'door').sort((p, q) => p.max.y - q.max.y);
  const top = Math.max(1, ...solid.filter((x) => x.kind !== 'wall').map((x) => x.max.y));
  for (const x of solid) {
    const t = Math.max(0, Math.min(1, x.max.y / top));
    const l = x.kind === 'wall' ? 52 : Math.round(26 + t * 58);
    g.fillStyle = `rgb(${l}, ${l + 2}, ${l + 6})`;
    g.fillRect(x.min.x, x.min.z, x.max.x - x.min.x, x.max.z - x.min.z);
    g.strokeStyle = 'rgba(0,0,0,0.5)';
    g.lineWidth = 1 / scale;
    g.strokeRect(x.min.x, x.min.z, x.max.x - x.min.x, x.max.z - x.min.z);
  }
  g.setLineDash([4 / scale, 3 / scale]);
  g.strokeStyle = 'rgba(200, 200, 210, 0.35)';
  for (const x of map.boxes) if (x.kind === 'roof') g.strokeRect(x.min.x, x.min.z, x.max.x - x.min.x, x.max.z - x.min.z);
  g.setLineDash([]);
  // Heat.
  const cell = Number(heat.cell.value) || 2;
  const team = Number(heat.team.value);
  const wi = Number(heat.weapon.value);
  const pts = reports.flatMap((r) => (heat.what.value === 'kill' ? r.killPts : r.deathPts));
  const grid = binHeat(pts, b, cell, (p) => (team < 0 || p[3] === team) && (wi < 0 || p[4] === wi));
  heat.grid = grid;
  const rgb = heat.what.value === 'kill' ? '51, 140, 237' : '255, 120, 40';
  for (let z = 0; z < grid.rows; z++) {
    for (let x = 0; x < grid.cols; x++) {
      const c = grid.cells[z * grid.cols + x];
      if (!c) continue;
      g.fillStyle = `rgba(${rgb}, ${(0.18 + 0.82 * Math.sqrt(c / grid.max)).toFixed(3)})`;
      g.fillRect(b.minX + x * cell, b.minZ + z * cell, cell, cell);
    }
  }
  // Spawns and pickups on top.
  map.spawns.forEach((list, t) => {
    g.fillStyle = t === 0 ? '#4f8cff' : '#ff5a5a';
    for (const s of list) {
      g.beginPath();
      g.arc(s.pos.x, s.pos.z, 0.6, 0, Math.PI * 2);
      g.fill();
    }
  });
  g.font = `${11 / scale}px sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  map.pickups.forEach((p, i) => {
    g.fillStyle = '#ffe14a';
    g.beginPath();
    g.arc(p.pos.x, p.pos.z, 1.1, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#0b0c10';
    g.fillText(String(i + 1), p.pos.x, p.pos.z + 0.05);
  });
  const what = heat.what.value === 'kill' ? 'kills' : 'deaths';
  heat.info.textContent = `${grid.total} ${what} · ${reports.length} matches · ${cell} m cells · darkest cell ${grid.max} · blue/red dots = spawns, yellow = pickups${S.length > 1 ? '' : ''}`;
}

heat.canvas.addEventListener('mousemove', (e) => {
  const gr = heat.grid;
  if (!gr) return;
  const r = heat.canvas.getBoundingClientRect();
  const wx = gr.bounds.minX + (e.clientX - r.left) / heat.scale;
  const wz = gr.bounds.minZ + (e.clientY - r.top) / heat.scale;
  const cx = Math.floor((wx - gr.bounds.minX) / gr.cell);
  const cz = Math.floor((wz - gr.bounds.minZ) / gr.cell);
  const c = cx >= 0 && cz >= 0 && cx < gr.cols && cz < gr.rows ? gr.cells[cz * gr.cols + cx] : 0;
  heat.tip.classList.remove('hidden');
  heat.tip.style.left = `${e.clientX - r.left + 12}px`;
  heat.tip.style.top = `${e.clientY - r.top + 12}px`;
  heat.tip.textContent = `x ${wx.toFixed(0)} z ${wz.toFixed(0)} · ${c} ${heat.what.value === 'kill' ? 'kills' : 'deaths'}${gr.total ? ` (${((100 * c) / gr.total).toFixed(1)}%)` : ''}`;
});
heat.canvas.addEventListener('mouseleave', () => heat.tip.classList.add('hidden'));
for (const el of [heat.what, heat.team, heat.variant, heat.weapon, heat.cell]) el.addEventListener('change', drawHeat);
window.addEventListener('resize', () => run && drawHeat());

// ---------------------------------------------------------------- export

function download(name: string, text: string, type: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

$('b-json').addEventListener('click', () => {
  if (!run) return;
  const S = summaries();
  const data = {
    config: run.config,
    variants: run.variants.map((v) => ({ name: v.name, label: v.label, tuning: v.tuning, summary: S.find((x) => x.v === v)?.s ?? null, reports: doneReports(v) })),
  };
  download(`tether-lab-${run.config.map}-${stamp()}.json`, JSON.stringify(data), 'application/json');
});
$('b-csv').addEventListener('click', () => {
  if (!run) return;
  download(`tether-lab-${run.config.map}-${stamp()}.csv`, matchesCSV(run.variants.flatMap((v) => doneReports(v).map((report) => ({ variant: v.name, report })))), 'text/csv');
});
$('b-copy').addEventListener('click', async () => {
  const S = summaries();
  if (!S.length) return;
  let t = S.map(({ v, s }) => textSummary(s, S.length > 1 ? `${v.name} (${v.label})` : '', v.tuning)).join('\n\n');
  if (S.length === 2) t += '\n\n' + abText(S[0].s, S[1].s, [S[0].v.label, S[1].v.label]);
  try {
    await navigator.clipboard.writeText(t);
    $('b-copy').textContent = 'Copied';
  } catch {
    console.log(t);
    $('b-copy').textContent = 'See console';
  }
  setTimeout(() => ($('b-copy').textContent = 'Copy summary'), 1500);
});

// ------------------------------------------------------------------ boot

fillMaps();
fillTuning(f.ta);
fillTuning(f.tb);
f.workers.value = String(defaultWorkers());
f.map.value = Object.keys(MAPS).includes('yard') ? 'yard' : f.map.value;
loadForm();
if (!f.size.value) f.size.value = String(mapOf(f.map.value).teamSize);
f.map.addEventListener('change', () => (f.size.value = String(mapOf(f.map.value).teamSize)));
for (const el of [f.ta, f.tb, f.ja, f.jb, f.ab]) el.addEventListener('input', refreshForm);
// Presets may change in the game tab: re-read them when this tab comes back.
window.addEventListener('focus', () => {
  fillTuning(f.ta);
  fillTuning(f.tb);
  refreshForm();
});
refreshForm();
$('cfg').addEventListener('submit', (e) => {
  e.preventDefault();
  startRun();
});
$('b-cancel').addEventListener('click', () => finish(true));
// Debugging / automation (tools): the current run.
(window as unknown as { __lab: unknown }).__lab = { get run() { return run; }, summaries };
