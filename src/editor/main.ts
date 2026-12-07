// Map designer entry (editor.html). See CLAUDE.md "Map designer".

import '../style.css';
import './editor.css';
import { makeMap, MAPS } from '../sim/map.ts';
import { mapToJSON, MapFormatError, parseMap, slugify } from '../sim/mapio.ts';
import { BOX_KINDS, PICKUP_KINDS } from '../sim/mapio.ts';
import type { BoxKind, PickupKind } from '../sim/map.ts';
import type { Difficulty } from '../sim/bot.ts';
import { TEAM_NAMES } from '../sim/world.ts';
import { mapToTS } from './codegen.ts';
import { blankMap, buildMap, cloneEnt, docFromMap, entBounds, entKey, findEnt, parseKey, removeEnts, translate, upgradeDoc, type AnyEnt, type EditorDoc, type EntKey, type EntType, type EPad, type ESpawn, type GenRef } from './doc.ts';
import { fmt, heightColor, snap } from './geom.ts';
import { renderInspector, renderMapTab, renderStagesTab, toggleMirror, type PanelHooks } from './panels.ts';
import { PlanView } from './plan.ts';
import type { PlaytestOptions, PlaytestResult } from './playtest.ts';
import { Preview } from './preview.ts';
import { EditorState, type Tool } from './state.ts';
import { CUSTOM_PREFIX, deleteStoredMap, loadStoredMaps, storeMap } from './storage.ts';
import { checkSymmetry, wrapAngle } from './symmetry.ts';
import { stageChecks, type Issue, type ValidationResult } from './validate.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const AUTOSAVE = 'tethered.editor.autosave';

// ---------------------------------------------------------------- boot

function initialDoc(): { doc: EditorDoc; savedId: string | null; note: string; dirty?: boolean } {
  const q = new URLSearchParams(location.search).get('map');
  if (q) {
    const r = openMapId(q);
    if (r) return r;
  }
  try {
    const raw = localStorage.getItem(AUTOSAVE);
    if (raw) {
      const a = JSON.parse(raw) as { doc: EditorDoc; savedId: string | null; dirty: boolean };
      const doc = upgradeDoc(a.doc);
      // Validate it by round-tripping the built map through the loader.
      parseMap(buildMap(doc).map);
      return { doc, savedId: a.savedId, dirty: a.dirty, note: 'Restored your last session' };
    }
  } catch {
    // fall through
  }
  return openMapId('terminal')!;
}

/** A doc for a stored custom map, or an editable copy of a built-in one. */
function openMapId(id: string): { doc: EditorDoc; savedId: string | null; note: string } | null {
  if (id.startsWith(CUSTOM_PREFIX)) {
    const m = loadStoredMaps().maps[id];
    return m ? { doc: docFromMap(m), savedId: id, note: `Opened ${m.name}` } : null;
  }
  if (!MAPS[id]) return null;
  const m = makeMap(id);
  const copy = { ...m, id: `${CUSTOM_PREFIX}${slugify(m.name)}`, name: `${m.name} copy` };
  return { doc: docFromMap(copy), savedId: null, note: `Built-in maps are read-only: editing a copy of ${m.name}` };
}

const init = initialDoc();
const st = new EditorState(init.doc);
st.savedId = init.savedId;
st.dirty = !!init.dirty;
const plan = new PlanView($<HTMLCanvasElement>('plan'), st);
const preview = new Preview($('preview'), st);
// Nothing to re-render until the doc changes: show it.
requestAnimationFrame(() => plan.fit());

let toastT = 0;
function toast(msg: string, bad = false): void {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = window.setTimeout(() => t.classList.remove('show'), bad ? 5000 : 2600);
}
if (init.note) setTimeout(() => toast(init.note), 300);

// ---------------------------------------------------------------- worker

type WorkerReply =
  | { id: number; type: 'validate'; result: ValidationResult }
  | { id: number; type: 'playtest'; result: PlaytestResult }
  | { id: number; type: 'progress'; t: number }
  | { id: number; type: 'error'; error: string };

let worker: Worker | null = null;
let reqId = 0;
const pending = new Map<number, { resolve: (r: WorkerReply) => void; progress?: (t: number) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
      const r = ev.data;
      const p = pending.get(r.id);
      if (!p) return;
      if (r.type === 'progress') p.progress?.(r.t);
      else {
        pending.delete(r.id);
        p.resolve(r);
      }
    };
    worker.onerror = (e) => {
      toast(`Worker failed: ${e.message}`, true);
      for (const [id, p] of pending) p.resolve({ id, type: 'error', error: e.message });
      pending.clear();
      worker = null;
    };
  }
  return worker;
}

function ask(msg: Record<string, unknown>, progress?: (t: number) => void): Promise<WorkerReply> {
  const id = ++reqId;
  return new Promise((resolve) => {
    pending.set(id, { resolve, progress });
    getWorker().postMessage({ ...msg, id });
  });
}

// ---------------------------------------------------------------- top bar

function refreshMapSelect(): void {
  const sel = $<HTMLSelectElement>('map-select');
  sel.innerHTML = '';
  const add = (parent: HTMLElement, value: string, label: string) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    parent.append(o);
    return o;
  };
  const cur = add(sel, '', st.savedId ? `● ${st.doc.name}` : `● ${st.doc.name} (unsaved)`);
  cur.disabled = true;
  const custom = document.createElement('optgroup');
  custom.label = 'My maps (this browser)';
  const { maps } = loadStoredMaps();
  for (const [id, m] of Object.entries(maps).sort((a, b) => a[1].name.localeCompare(b[1].name))) add(custom, id, `${m.name}  [${id.slice(CUSTOM_PREFIX.length)}]`);
  if (!custom.children.length) add(custom, '', '(none saved yet)').disabled = true;
  sel.append(custom);
  const built = document.createElement('optgroup');
  built.label = 'Built-in (opens a copy)';
  for (const id of Object.keys(MAPS)) {
    if (id.startsWith(CUSTOM_PREFIX)) continue;
    add(built, id, makeMap(id).name);
  }
  sel.append(built);
  sel.value = '';
}

function updateTitle(): void {
  $('doc-title').innerHTML = `<b>${st.doc.name.replace(/</g, '&lt;')}</b> ${st.savedId ? `<code>${st.savedId}</code>` : '<span class="hint">not saved</span>'} ${st.dirty ? '<span class="dirty">● modified</span>' : ''}`;
  ($('btn-undo') as HTMLButtonElement).disabled = !st.history.canUndo;
  ($('btn-redo') as HTMLButtonElement).disabled = !st.history.canRedo;
  ($('btn-delete') as HTMLButtonElement).disabled = !st.savedId;
}

function confirmDiscard(): boolean {
  return !st.dirty || confirm('Discard unsaved changes to this map?');
}

function loadDoc(doc: EditorDoc, savedId: string | null): void {
  st.savedId = savedId;
  st.selection.clear();
  st.issues = [];
  st.nav = null;
  st.test = null;
  st.setDoc(doc);
  st.dirty = false;
  updateTitle();
  refreshMapSelect();
  renderChecks();
  renderTest();
  requestAnimationFrame(() => plan.fit());
  preview.lookAt({ x: 0, y: 0, z: 0 });
}

$<HTMLSelectElement>('map-select').addEventListener('change', (e) => {
  const id = (e.target as HTMLSelectElement).value;
  (e.target as HTMLSelectElement).value = '';
  if (!id || !confirmDiscard()) return refreshMapSelect();
  const r = openMapId(id);
  if (!r) return toast(`Can't open ${id}`, true);
  loadDoc(r.doc, r.savedId);
  toast(r.note);
});

$('btn-new').addEventListener('click', () => {
  if (!confirmDiscard()) return;
  const name = prompt('Name for the new map:', 'New Map');
  if (!name?.trim()) return;
  const id = CUSTOM_PREFIX + slugify(name);
  loadDoc(docFromMap(blankMap(id, name.trim())), null);
  toast('New map: mirror x is on, so build the +x (Company) half');
});

/** Save under a (new) name; asks when the doc has never been saved. Returns the id or null. */
function save(asNew = false): string | null {
  let id = st.savedId;
  if (!id || asNew) {
    const name = prompt(asNew ? 'Save a copy as:' : 'Save map as:', asNew ? `${st.doc.name} 2` : st.doc.name);
    if (!name?.trim()) return null;
    id = CUSTOM_PREFIX + slugify(name);
    const exists = loadStoredMaps().maps[id];
    if (exists && id !== st.savedId && !confirm(`Overwrite your map "${exists.name}" (${id})?`)) return null;
    st.doc.name = name.trim().slice(0, 60);
  }
  st.doc.id = id;
  const map = { ...buildMap(st.doc).map, id };
  try {
    parseMap(mapToJSON(map)); // never store something the game can't load
    storeMap(map);
  } catch (e) {
    toast(`Save failed: ${(e as Error).message}`, true);
    return null;
  }
  st.savedId = id;
  st.dirty = false;
  updateTitle();
  refreshMapSelect();
  st.emit('doc');
  toast(`Saved ${map.name} (${id})`);
  return id;
}

$('btn-save').addEventListener('click', () => save());
$('btn-dup').addEventListener('click', () => save(true));
$('btn-delete').addEventListener('click', () => {
  if (!st.savedId || !confirm(`Delete "${st.doc.name}" (${st.savedId}) from this browser?`)) return;
  deleteStoredMap(st.savedId);
  toast(`Deleted ${st.savedId}`);
  st.savedId = null;
  st.dirty = true;
  updateTitle();
  refreshMapSelect();
});

$('btn-export').addEventListener('click', () => {
  const map = buildMap(st.doc).map;
  const blob = new Blob([mapToJSON(map)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${slugify(map.name)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('btn-import').addEventListener('click', () => $<HTMLInputElement>('file-import').click());
$<HTMLInputElement>('file-import').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f || !confirmDiscard()) return;
  try {
    const m = parseMap(await f.text());
    const id = m.id.startsWith(CUSTOM_PREFIX) ? m.id : CUSTOM_PREFIX + slugify(m.name);
    loadDoc(docFromMap({ ...m, id }), null);
    st.dirty = true;
    updateTitle();
    toast(`Imported ${m.name}: save to keep it`);
  } catch (err) {
    toast(err instanceof MapFormatError ? `Bad map file: ${err.message}` : `Import failed: ${(err as Error).message}`, true);
  }
});

$('btn-ts').addEventListener('click', async () => {
  const ts = mapToTS(buildMap(st.doc).map);
  try {
    await navigator.clipboard.writeText(ts);
    toast('TypeScript copied: paste into src/sim/map.ts and add it to MAPS');
  } catch {
    // No clipboard permission: show it for manual copying.
    const w = window.open('', '_blank');
    if (w) {
      w.document.title = 'map.ts snippet';
      const pre = w.document.createElement('pre');
      pre.textContent = ts;
      w.document.body.append(pre);
    } else toast('Clipboard blocked', true);
  }
});

$('btn-undo').addEventListener('click', () => st.undo());
$('btn-redo').addEventListener('click', () => st.redo());

function gameUrl(id: string, watch: boolean): string {
  const u = new URL('./', location.href);
  u.searchParams.set('map', id);
  if (watch) u.searchParams.set('watch', '');
  return u.toString().replace('watch=', 'watch');
}

for (const [btn, watch] of [
  ['btn-play', false],
  ['btn-watch', true],
] as const) {
  $(btn).addEventListener('click', () => {
    const id = st.dirty || !st.savedId ? save() : st.savedId;
    if (!id) return;
    window.open(gameUrl(id, watch), 'tether-playtest');
  });
}

$('btn-help').addEventListener('click', () => $('help').classList.toggle('hidden'));
$('help').addEventListener('click', (e) => {
  if (e.target === $('help')) $('help').classList.add('hidden');
});

// ---------------------------------------------------------------- tools panel

function fillSelect(id: string, values: string[]): void {
  const s = $<HTMLSelectElement>(id);
  for (const v of values) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v;
    s.append(o);
  }
}
fillSelect('new-kind', BOX_KINDS);
fillSelect('new-pickup', PICKUP_KINDS);
$<HTMLSelectElement>('new-kind').value = st.newKind;
$<HTMLSelectElement>('new-kind').addEventListener('change', (e) => {
  st.newKind = (e.target as HTMLSelectElement).value as BoxKind;
  setTool('box');
});
$<HTMLSelectElement>('new-team').addEventListener('change', (e) => (st.newTeam = Number((e.target as HTMLSelectElement).value)));
$<HTMLSelectElement>('new-pickup').addEventListener('change', (e) => {
  st.newPickup = (e.target as HTMLSelectElement).value as PickupKind;
  setTool('pickup');
});

function setTool(t: Tool): void {
  if (t === 'gate' && st.doc.mode !== 'assault') {
    toast('Shield gates are for Attack/Defend maps: switch the mode on the Stages tab', true);
    showTab('stages');
    return;
  }
  st.tool = t;
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  plan.invalidate();
  status();
}
document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool as Tool)));
setTool('select');

function setSnap(v: number): void {
  st.snapStep = v;
  document.querySelectorAll<HTMLButtonElement>('[data-snap]').forEach((b) => b.classList.toggle('on', Number(b.dataset.snap) === v));
  plan.invalidate();
  status();
}
document.querySelectorAll<HTMLButtonElement>('[data-snap]').forEach((b) => b.addEventListener('click', () => setSnap(Number(b.dataset.snap))));
setSnap(1);

function setLayer(lo: number, hi: number): void {
  st.layers.lo = lo;
  st.layers.hi = hi;
  $<HTMLInputElement>('layer-lo').value = String(lo);
  $<HTMLInputElement>('layer-hi').value = String(hi);
  document.querySelectorAll<HTMLButtonElement>('#layer-presets button').forEach((b) => b.classList.toggle('on', Number(b.dataset.lo) === lo && Number(b.dataset.hi) === hi));
  st.emit('view');
}
document.querySelectorAll<HTMLButtonElement>('#layer-presets button').forEach((b) => b.addEventListener('click', () => setLayer(Number(b.dataset.lo), Number(b.dataset.hi))));
for (const id of ['layer-lo', 'layer-hi'])
  $<HTMLInputElement>(id).addEventListener('change', () => setLayer(Number($<HTMLInputElement>('layer-lo').value) || 0, Number($<HTMLInputElement>('layer-hi').value) || 0));
setLayer(-2, 40);

document.querySelectorAll<HTMLInputElement>('[data-show]').forEach((cb) =>
  cb.addEventListener('change', () => {
    st.layers.show[cb.dataset.show as EntType] = cb.checked;
    st.emit('view');
  }),
);
const flag = (id: string, key: 'nav' | 'heat' | 'arcs' | 'labels') => {
  const cb = $<HTMLInputElement>(id);
  cb.checked = st.layers[key];
  cb.addEventListener('change', () => {
    st.layers[key] = cb.checked;
    st.emit('view');
    if (key === 'nav' && cb.checked && !st.nav) toast('Run Validate to build the nav graph');
  });
};
flag('show-nav', 'nav');
flag('show-heat', 'heat');
flag('show-arcs', 'arcs');
flag('show-labels', 'labels');
function toggleFlag(id: string): void {
  const cb = $<HTMLInputElement>(id);
  cb.checked = !cb.checked;
  cb.dispatchEvent(new Event('change'));
}

for (const axis of ['x', 'z'] as const) $<HTMLInputElement>(`mirror-${axis}`).addEventListener('change', (e) => toggleMirror(st, axis, (e.target as HTMLInputElement).checked, hooks));
function syncMirror(): void {
  $<HTMLInputElement>('mirror-x').checked = st.doc.mirrorX;
  $<HTMLInputElement>('mirror-z').checked = st.doc.mirrorZ;
  $('mirror-hint').textContent = st.doc.mirrorX || st.doc.mirrorZ ? `Editing the +${st.doc.mirrorX ? 'x' : ''}${st.doc.mirrorZ ? 'z' : ''} side; shaded = generated.` : 'Off: every box is edited by hand.';
}

// Height legend.
{
  const stops = [0, 2, 4, 6, 8, 10, 12];
  $('legend').innerHTML = `<div class="label">Height of top</div><div class="ramp" style="background:linear-gradient(90deg,${stops.map((y) => heightColor(y)).join(',')})"></div><div class="ticks">${stops.map((y) => `<span>${y}</span>`).join('')}</div>`;
}

/** A text-like field has focus (checkboxes don't count: shortcuts still work after ticking one). */
function isTyping(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'range'].includes(el.type);
}

// ---------------------------------------------------------------- tabs

let tab = 'inspect';
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    tab = b.dataset.tab!;
    document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    for (const t of ['inspect', 'map', 'stages', 'check', 'test']) $(`tab-${t}`).classList.toggle('hidden', t !== tab);
    renderTabs(true);
  }),
);
const showTab = (t: string) => document.querySelector<HTMLButtonElement>(`.tabs button[data-tab="${t}"]`)!.click();

function renderTabs(force = false): void {
  // Don't rebuild a form while the user is typing in it.
  const active = document.activeElement;
  const root = $(`tab-${tab}`);
  if (!force && active && root.contains(active) && isTyping(active)) return;
  if (tab === 'inspect') renderInspector($('tab-inspect'), st, hooks);
  else if (tab === 'map') renderMapTab($('tab-map'), st, hooks);
  else if (tab === 'stages') renderStagesTab($('tab-stages'), st, hooks);
}

// ---------------------------------------------------------------- editing commands

let clipboard: { type: EntType; ent: AnyEnt }[] = [];

function selectionBounds(items = st.selected()): { x0: number; z0: number; x1: number; z1: number } | null {
  if (!items.length) return null;
  const b = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const s of items) {
    const bb = entBounds(s.type, s.ent);
    b.x0 = Math.min(b.x0, bb.min.x);
    b.z0 = Math.min(b.z0, bb.min.z);
    b.x1 = Math.max(b.x1, bb.max.x);
    b.z1 = Math.max(b.z1, bb.max.z);
  }
  return b;
}

function insert(items: { type: EntType; ent: AnyEnt }[], dx: number, dz: number): void {
  const keys: EntKey[] = [];
  st.change((d) => {
    for (const it of items) {
      const c = cloneEnt(d, it.ent);
      translate(it.type, c, dx, 0, dz);
      (d[listName(it.type)] as AnyEnt[]).push(c);
      keys.push(entKey(it.type, c.uid));
    }
  });
  st.select(keys);
}

function listName(t: EntType): 'boxes' | 'spawns' | 'pickups' | 'pads' | 'lamps' | 'gates' | 'stages' {
  return t === 'box' ? 'boxes' : (`${t}s` as 'spawns' | 'pickups' | 'pads' | 'lamps' | 'gates' | 'stages');
}

function duplicate(): void {
  const sel = st.selected();
  if (!sel.length) return;
  const off = Math.max(1, st.snapStep) * 2;
  insert(
    sel.map((s) => ({ type: s.type, ent: s.ent })),
    off,
    off,
  );
}

function remove(): void {
  if (!st.selection.size) return;
  const keys = [...st.selection];
  st.change((d) => removeEnts(d, keys));
  st.select([]);
}

function copy(): void {
  clipboard = st.selected().map((s) => ({ type: s.type, ent: structuredClone(s.ent) }));
  if (clipboard.length) toast(`Copied ${clipboard.length}`);
}

function paste(): void {
  if (!clipboard.length) return;
  const b = selectionBounds(clipboard.map((c) => ({ key: '', type: c.type, ent: c.ent })))!;
  let dx = 2;
  let dz = 2;
  if (plan.cursor) {
    // Centre on the cursor, snapped.
    dx = snap(plan.cursor.x - (b.x0 + b.x1) / 2, st.snapStep);
    dz = snap(plan.cursor.z - (b.z0 + b.z1) / 2, st.snapStep);
  }
  insert(clipboard, dx, dz);
}

function nudge(dx: number, dy: number, dz: number): void {
  const sel = st.selected();
  if (!sel.length) return;
  st.change(() => {
    for (const s of sel) translate(s.type, s.ent, dx, dy, dz);
  });
}

/** Rotate the selection 90° clockwise (on the plan) about its centre. */
function rotate(): void {
  const sel = st.selected();
  const b = selectionBounds(sel);
  if (!b) return;
  const cx = snap((b.x0 + b.x1) / 2, 0.5);
  const cz = snap((b.z0 + b.z1) / 2, 0.5);
  const r = (x: number, z: number) => ({ x: cx - (z - cz), z: cz + (x - cx) });
  const t = (n: number) => Math.round(n * 1e6) / 1e6;
  st.change(() => {
    for (const s of sel) {
      if (s.type === 'box' || s.type === 'pad' || s.type === 'gate') {
        const bx = entBounds(s.type, s.ent);
        const a = r(bx.min.x, bx.min.z);
        const c = r(bx.max.x, bx.max.z);
        bx.min.x = t(Math.min(a.x, c.x));
        bx.max.x = t(Math.max(a.x, c.x));
        bx.min.z = t(Math.min(a.z, c.z));
        bx.max.z = t(Math.max(a.z, c.z));
        if (s.type === 'pad') {
          const p = s.ent as EPad;
          [p.launch.x, p.launch.z] = [-p.launch.z, p.launch.x];
        }
      } else {
        const p = (s.ent as ESpawn).pos;
        const q = r(p.x, p.z);
        p.x = t(q.x);
        p.z = t(q.z);
        if (s.type === 'spawn') (s.ent as ESpawn).yaw = wrapAngle((s.ent as ESpawn).yaw - Math.PI / 2);
      }
    }
  });
}

function frame(): void {
  const sel = st.selected();
  const b = selectionBounds(sel);
  if (!b) {
    plan.fit();
    preview.lookAt({ x: 0, y: 0, z: 0 }, 90);
    return;
  }
  const pad = 6;
  plan.fit({ min: { x: b.x0 - pad, y: 0, z: b.z0 - pad }, max: { x: b.x1 + pad, y: 0, z: b.z1 + pad } });
  const y = Math.max(...sel.map((s) => entBounds(s.type, s.ent).max.y));
  preview.lookAt({ x: (b.x0 + b.x1) / 2, y, z: (b.z0 + b.z1) / 2 }, Math.max(14, Math.hypot(b.x1 - b.x0, b.z1 - b.z0) * 1.6));
}

const hooks: PanelHooks = { duplicate, remove, frame, toast, showTab: (t) => showTab(t) };

// ---------------------------------------------------------------- validation

let validating = false;
function refOf(r: Issue['ref']): GenRef | undefined {
  if (!r) return undefined;
  const b = st.built;
  if (r.type === 'spawn') return b.spawns.flat()[r.index];
  return { box: b.boxes, pickup: b.pickups, pad: b.pads, lamp: b.lamps, gate: b.gates, stage: b.stages }[r.type][r.index];
}

async function validate(): Promise<void> {
  if (validating) return;
  validating = true;
  showTab('check');
  const gen = st.gen;
  const map = buildMap(st.doc).map;
  const docIssues = stageChecks(st.doc, st.built);
  $('validate-status').innerHTML = '<span class="spinner"></span> building the nav graph…';
  ($('btn-validate') as HTMLButtonElement).disabled = true;
  const t0 = performance.now();
  const sym = st.doc.mirrorX ? null : { x: true, z: false };
  const r = await ask({ type: 'validate', map, symmetry: sym });
  validating = false;
  ($('btn-validate') as HTMLButtonElement).disabled = false;
  if (r.type !== 'validate') {
    $('validate-status').textContent = '';
    toast(`Validation failed: ${r.type === 'error' ? r.error.split('\n')[0] : '?'}`, true);
    return;
  }
  const rank = { error: 0, warn: 1, info: 2 };
  st.issues = [...docIssues, ...r.result.issues].sort((a, b) => rank[a.sev] - rank[b.sev]);
  st.nav = r.result.nav;
  st.resultsGen = gen;
  $('validate-status').textContent = `${r.result.nodes} nav nodes · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
  renderChecks();
  st.emit('results');
}

function symmetryOnly(): void {
  showTab('check');
  const m = st.built.map;
  const issues: Issue[] = [];
  for (const f of [
    { x: true, z: false },
    ...(st.doc.mirrorZ ? [{ x: false, z: true }] : []),
  ])
    for (const s of checkSymmetry(m, f)) issues.push({ sev: 'warn', code: 'asymmetric', msg: s.msg, pos: s.pos, ref: { type: s.type, index: s.index } });
  st.issues = issues;
  st.resultsGen = st.gen;
  $('validate-status').textContent = issues.length ? `${issues.length} asymmetric` : 'Symmetric in x';
  renderChecks();
  st.emit('results');
  if (!issues.length) toast('Symmetric: every box, spawn, pickup, pad and lamp has a mirror twin');
}

function renderChecks(): void {
  const root = $('issues');
  root.innerHTML = '';
  if (st.resultsStale && st.issues.length) root.append(Object.assign(document.createElement('div'), { className: 'stale', textContent: 'Map changed since this check: run it again.' }));
  if (!st.issues.length) {
    root.append(
      Object.assign(document.createElement('div'), {
        className: st.resultsGen === st.gen ? 'ok' : 'note',
        textContent: st.resultsGen === st.gen ? '✔ No problems found.' : 'Validate builds the bot nav graph with the real movement code (~1 s on a big map, in a worker) and checks reachability, traps, pads, spawns, pickups and symmetry.',
      }),
    );
    return;
  }
  const counts = { error: 0, warn: 0, info: 0 };
  for (const i of st.issues) counts[i.sev]++;
  root.append(Object.assign(document.createElement('div'), { className: 'note', textContent: `${counts.error} errors · ${counts.warn} warnings · ${counts.info} notes — click one to find it` }));
  for (const is of st.issues) {
    const row = document.createElement('div');
    row.className = `issue ${is.sev}`;
    row.innerHTML = `<span class="sev">${is.sev}</span><span></span>`;
    (row.lastChild as HTMLElement).textContent = is.msg;
    row.addEventListener('click', () => {
      const ref = refOf(is.ref);
      if (ref && findEnt(st.doc, st.refKey(ref))) st.select([st.refKey(ref)]);
      if (is.pos) {
        plan.focus(is.pos, true);
        preview.lookAt(is.pos, 18);
      }
    });
    root.append(row);
  }
}

$('btn-validate').addEventListener('click', () => void validate());
$('btn-symmetry').addEventListener('click', symmetryOnly);

// ---------------------------------------------------------------- headless test

let testing = false;
async function runTest(): Promise<void> {
  if (testing) return;
  testing = true;
  showTab('test');
  const gen = st.gen;
  const map = buildMap(st.doc).map;
  const opts: PlaytestOptions = {
    seconds: Number($<HTMLSelectElement>('test-secs').value),
    difficulty: $<HTMLSelectElement>('test-diff').value as Difficulty,
    seed: Number($<HTMLInputElement>('test-seed').value) || 1,
    teamSize: Math.max(1, Math.min(16, Number($<HTMLInputElement>('test-size').value) || map.teamSize)),
  };
  const bar = $('test-bar');
  bar.style.width = '0';
  $('test-status').innerHTML = '<span class="spinner"></span> building nav + simulating…';
  ($('btn-test') as HTMLButtonElement).disabled = true;
  // "Full match": until it ends (attack/defend: both rounds, about twice the stage clock at most).
  const expect = opts.seconds || (map.assault ? map.assault.stages.reduce((n, s) => n + s.time, 0) * 2 + 10 : 1500);
  const r = await ask({ type: 'playtest', map, opts }, (t) => {
    bar.style.width = `${Math.min(100, Math.round((t / expect) * 100))}%`;
    $('test-status').innerHTML = `<span class="spinner"></span> ${t.toFixed(0)} / ${opts.seconds ? `${opts.seconds} s` : `≤${Math.round(expect)} s`}`;
  });
  testing = false;
  ($('btn-test') as HTMLButtonElement).disabled = false;
  bar.style.width = '100%';
  if (r.type !== 'playtest') {
    $('test-status').textContent = '';
    toast(`Bot match failed: ${r.type === 'error' ? r.error.split('\n')[0] : '?'}`, true);
    return;
  }
  st.test = r.result;
  if (st.gen === gen) st.resultsGen = gen;
  $('test-status').textContent = `${(r.result.ms / 1000).toFixed(1)} s real time`;
  renderTest();
  st.layers.heat = true;
  $<HTMLInputElement>('show-heat').checked = true;
  st.emit('results');
}

function renderTest(): void {
  const root = $('test-results');
  $<HTMLInputElement>('test-size').placeholder = String(st.doc.teamSize);
  const t = st.test;
  if (!t) {
    root.innerHTML = `<div class="note">Runs an all-bot match on the current map in a worker and shows the score, a death heatmap on the plan (blue = Union deaths, red = Company deaths), pickup use (×N next to each pickup) and the longest a bot stood still (magenta square when over 6 s: a stuck bot).</div>`;
    return;
  }
  const m = st.built.map;
  const total = t.score[0] + t.score[1];
  const kd = Object.entries(t.byWeapon).sort((a, b) => b[1] - a[1]);
  const kpm = ((t.deaths.length / t.seconds) * 60).toFixed(1);
  let html = `<div class="score"><span class="t0">${TEAM_NAMES[0]} ${t.score[0]}</span> – <span class="t1">${t.score[1]} ${TEAM_NAMES[1]}</span></div>`;
  const a = t.assault;
  const sa = m.assault;
  if (a && sa) {
    // Attack/defend: how far each round's attackers got (score = objectives taken).
    const n = sa.stages.length;
    const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const stageName = (i: number) => sa.stages[Math.min(i, n - 1)]?.name ?? '?';
    const line = (r: { attackers: number; stages: number; progress: number; time: number; done: boolean }, i: number) =>
      `<div>Round ${i + 1}: <span class="t${r.attackers}">${TEAM_NAMES[r.attackers]}</span> ${r.done ? `took all ${n} in ${clock(r.time)}` : `took ${r.stages}/${n}, held at ${stageName(r.stages)} (${Math.round(r.progress * 100)}%) after ${clock(r.time)}`}</div>`;
    let rows = a.rounds.map(line).join('');
    if (!a.over) rows += `<div>Round ${a.round + 1} (running): <span class="t${a.attackers}">${TEAM_NAMES[a.attackers]}</span> on stage ${a.stage + 1}/${n} ${stageName(a.stage)}, ${Math.round(a.progress * 100)}% · <span class="hint">pick "full match" to play both rounds out</span></div>`;
    else rows += `<div><b>${a.winner < 0 ? 'Draw' : `${TEAM_NAMES[a.winner]} win`}</b> (stopwatch)</div>`;
    const takes = a.taken.map(([r, s, tm]) => `R${r + 1} ${stageName(s)} at ${clock(tm)}`).join(' · ');
    html += `<div class="note assault-test">${rows}${takes ? `<div class="hint">Objectives down: ${takes}</div>` : ''}</div>`;
  }
  html += `<div class="note">${t.deaths.length} deaths in ${t.seconds} s (${kpm}/min) · ${total ? `Union share ${Math.round((t.score[0] / total) * 100)}%` : 'no kills'} · jump pads used ${t.padUses}× · longest idle ${t.maxIdle.toFixed(1)} s</div>`;
  if (st.resultsStale) html += `<div class="stale">Map changed since this run.</div>`;
  html += `<table class="stats"><tr><th>Kills by weapon</th><th class="n"></th></tr>${kd.map(([w, n]) => `<tr><td>${w}</td><td class="n">${n}</td></tr>`).join('')}</table>`;
  const rows = m.pickups
    .map((p, i) => ({ p, i, n: t.pickups[i] ?? 0 }))
    .sort((a, b) => a.n - b.n)
    .map(
      ({ p, i, n }) =>
        `<tr class="clickable" data-i="${i}"><td>${p.kind}</td><td>${fmt(p.pos.x, 1)}, ${fmt(p.pos.y, 1)}, ${fmt(p.pos.z, 1)}</td><td class="n" style="color:${n ? 'inherit' : '#ff4d4d'}">${n}×</td></tr>`,
    )
    .join('');
  html += `<table class="stats"><tr><th>Pickup</th><th>at</th><th class="n">taken</th></tr>${rows}</table>`;
  root.innerHTML = html;
  root.querySelectorAll<HTMLTableRowElement>('tr[data-i]').forEach((tr) =>
    tr.addEventListener('click', () => {
      const i = Number(tr.dataset.i);
      const p = m.pickups[i];
      if (!p) return;
      const ref = st.built.pickups[i];
      if (ref) st.select([st.refKey(ref)]);
      plan.focus(p.pos, true);
      preview.lookAt(p.pos, 18);
    }),
  );
}

$('btn-test').addEventListener('click', () => void runTest());

// ---------------------------------------------------------------- keyboard

window.addEventListener('keydown', (e) => {
  const tgt = e.target as HTMLElement;
  if (isTyping(tgt) || tgt instanceof HTMLSelectElement) {
    if (e.key === 'Escape') tgt.blur();
    return;
  }
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (!$('help').classList.contains('hidden') && (e.key === 'Escape' || e.key === '?')) {
    $('help').classList.add('hidden');
    return;
  }
  let handled = true;
  if (ctrl && k === 'z') e.shiftKey ? st.redo() : st.undo();
  else if (ctrl && k === 'y') st.redo();
  else if (ctrl && k === 's') save();
  else if (ctrl && k === 'c') copy();
  else if (ctrl && k === 'v') paste();
  else if (ctrl && k === 'x') {
    copy();
    remove();
  } else if (ctrl && k === 'd') duplicate();
  else if (ctrl && k === 'a') st.select(st.allKeys().filter((key) => st.layers.show[parseKey(key).type]));
  else if (ctrl) handled = false;
  else if (e.key === 'Delete' || e.key === 'Backspace') remove();
  else if (e.key === 'Escape') {
    if (st.tool !== 'select') setTool('select');
    else st.select([]);
  } else if (e.key === '?') $('help').classList.toggle('hidden');
  else if (e.shiftKey && k === 'v') void validate();
  else if (e.shiftKey && k === 't') void runTest();
  else if (k === 'v') setTool('select');
  else if (k === 'b') setTool('box');
  else if (k === 's') setTool('spawn');
  else if (k === 'p') setTool('pickup');
  else if (k === 'j') setTool('pad');
  else if (k === 'l') setTool('lamp');
  else if (k === 'e') setTool('gate');
  else if (k === 'g') setSnap(st.snapStep === 0.5 ? 1 : st.snapStep === 1 ? 2 : 0.5);
  else if (k === 'n') toggleFlag('show-nav');
  else if (k === 'h') toggleFlag('show-heat');
  else if (k === 'm') toggleMirror(st, 'x', !st.doc.mirrorX, hooks);
  else if (k === 'f') frame();
  else if (e.key === 'Home') {
    plan.fit();
    preview.lookAt({ x: 0, y: 0, z: 0 }, 90);
  } else if (k === 'r') rotate();
  else if (['1', '2', '3', '4'].includes(e.key)) {
    const b = document.querySelectorAll<HTMLButtonElement>('#layer-presets button')[Number(e.key) - 1];
    b.click();
  } else if (e.key.startsWith('Arrow')) {
    const s = (st.snapStep || 0.5) * (e.shiftKey ? 4 : 1);
    nudge(e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, 0, e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0);
  } else if (e.key === 'PageUp' || e.key === 'PageDown') {
    const s = e.shiftKey ? 0.1 : 0.5;
    nudge(0, e.key === 'PageUp' ? s : -s, 0);
  } else handled = false;
  if (handled) e.preventDefault();
});

// ---------------------------------------------------------------- layout, status, autosave

{
  const split = $('splitter');
  let drag = false;
  split.addEventListener('pointerdown', (e) => {
    drag = true;
    split.setPointerCapture(e.pointerId);
  });
  split.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const w = Math.min(window.innerWidth - 420, Math.max(280, window.innerWidth - e.clientX));
    document.body.style.setProperty('--side-w', `${w}px`);
  });
  split.addEventListener('pointerup', () => (drag = false));
}

$('btn-preview-toggle').addEventListener('click', () => {
  const p = $('preview');
  const hidden = p.classList.toggle('collapsed');
  $('btn-preview-toggle').textContent = hidden ? 'Show' : 'Hide';
  preview.setVisible(!hidden);
});

function status(): void {
  const c = plan.cursor;
  const sel = st.selection.size;
  const ground = c ? plan.groundAt(c.x, c.z) : 0;
  $('status').textContent = `${c ? `x ${fmt(c.x, 1)}  z ${fmt(c.z, 1)}  top ${fmt(ground, 1)}  ·  ` : ''}${fmt(plan.scale, 1)} px/m  ·  snap ${st.snapStep || 'off'}  ·  ${st.tool}${sel ? `  ·  ${sel} selected` : ''}`;
}
plan.onCursor = status;
plan.onLook = (p) => preview.lookAt(p, Math.min(preview.dist, 40));

let autosaveT = 0;
st.on('doc', () => {
  updateTitle();
  syncMirror();
  renderTabs();
  if (st.resultsStale) {
    if (st.issues.length) renderChecks();
    if (st.test) renderTest();
  }
  clearTimeout(autosaveT);
  autosaveT = window.setTimeout(() => {
    try {
      localStorage.setItem(AUTOSAVE, JSON.stringify({ doc: st.doc, savedId: st.savedId, dirty: st.dirty }));
    } catch {
      // storage full: ignore
    }
  }, 800);
});
st.on('select', () => {
  renderTabs(true);
  status();
});
st.on('view', status);

window.addEventListener('beforeunload', (e) => {
  if (st.dirty) e.preventDefault();
});

updateTitle();
syncMirror();
refreshMapSelect();
renderTabs(true);
renderChecks();
renderTest();
status();
preview.rebuild();

// For tools/editor-smoke.mjs and the console.
(window as unknown as { __editor: unknown }).__editor = { st, plan, preview, save, validate, runTest, buildMap: () => buildMap(st.doc).map };
