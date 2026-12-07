// Inspector (selected entities) and Map (document properties) tabs.

import type { BoxKind, PickupKind } from '../sim/map.ts';
import { BOX_KINDS, PICKUP_KINDS } from '../sim/mapio.ts';
import type { V3 } from '../sim/math.ts';
import { Collider } from '../sim/physics.ts';
import { buildMap, findEnt, isGhost, setMirror, type EBox, type EditorDoc, type ELamp, type EntKey, type EPad, type EPickup, type ESpawn } from './doc.ts';
import { fmt, padFlight } from './geom.ts';
import type { EditorState } from './state.ts';
import { checkSymmetry, wrapAngle } from './symmetry.ts';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const r3 = (n: number) => String(Math.round(n * 1000) / 1000);

export interface PanelHooks {
  duplicate(): void;
  remove(): void;
  frame(): void;
  toast(msg: string, bad?: boolean): void;
}

/** Number input bound to a field of the selected entity (one undo step per change). */
function numInput(st: EditorState, key: EntKey, get: (e: unknown) => number, set: (e: unknown, v: number) => void, step = 0.1): HTMLInputElement {
  const el = document.createElement('input');
  el.type = 'number';
  el.step = String(step);
  const ent = findEnt(st.doc, key);
  el.value = ent ? r3(get(ent)) : '';
  el.addEventListener('change', () => {
    const v = Number(el.value);
    if (!Number.isFinite(v) || el.value.trim() === '') return;
    st.change((d) => {
      const e = findEnt(d, key);
      if (e) set(e, v);
    });
  });
  return el;
}

function selectInput<T extends string | number>(options: [T, string][], value: T, onChange: (v: T) => void): HTMLSelectElement {
  const el = document.createElement('select');
  for (const [v, label] of options) {
    const o = document.createElement('option');
    o.value = String(v);
    o.textContent = label;
    el.append(o);
  }
  el.value = String(value);
  el.addEventListener('change', () => onChange((typeof value === 'number' ? Number(el.value) : el.value) as T));
  return el;
}

const TEAMS: [number, string][] = [
  [-1, 'neutral'],
  [0, '0 · Union (−x)'],
  [1, '1 · Company (+x)'],
];

function el(tag: string, cls = '', html = ''): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

/** min/max (or x/y/z) grid of number inputs. */
function vecGrid(st: EditorState, key: EntKey, rows: { label: string; get: (e: unknown) => V3 }[], fix?: (e: unknown) => void): HTMLElement {
  const g = el('div', 'grid3', '<span></span><span class="h">x</span><span class="h">y</span><span class="h">z</span>');
  for (const row of rows) {
    g.append(el('span', 'k', row.label));
    for (const ax of ['x', 'y', 'z'] as const) {
      g.append(
        numInput(
          st,
          key,
          (e) => row.get(e)[ax],
          (e, v) => {
            row.get(e)[ax] = v;
            fix?.(e);
          },
        ),
      );
    }
  }
  return g;
}

/** Keep a box's min < max after an edit (swap if crossed, keep 0.05 m minimum). */
function fixBox(b: { min: V3; max: V3 }): void {
  for (const ax of ['x', 'y', 'z'] as const) {
    if (b.max[ax] < b.min[ax]) [b.min[ax], b.max[ax]] = [b.max[ax], b.min[ax]];
    if (b.max[ax] - b.min[ax] < 0.05) b.max[ax] = b.min[ax] + 0.05;
  }
}

export function renderInspector(root: HTMLElement, st: EditorState, hooks: PanelHooks): void {
  root.innerHTML = '';
  const sel = st.selected();
  if (!sel.length) {
    root.append(
      el(
        'div',
        'note',
        `Nothing selected. Click to select (faded mirror copies select their source), drag on empty space to box-select.<br><br>
         <b>Box</b> (B): drag a rectangle; it sits on the surface under it with the default height for its kind.<br>
         <b>Spawn</b> (S), <b>Pickup</b> (P), <b>Lamp</b> (L): click to place. <b>Pad</b> (J): click or drag.<br><br>
         Press <kbd>?</kbd> for all shortcuts.`,
      ),
    );
    return;
  }
  const head = el('div', 'row');
  const ghostNote = sel.length === 1 && st.doc.mirrorX ? ' (+ mirror)' : '';
  head.append(el('h3', '', sel.length === 1 ? `${sel[0].type}${ghostNote}` : `${sel.length} selected`));
  const sp = el('span');
  sp.style.flex = '1';
  head.append(sp);
  for (const [label, fn, title] of [
    ['Duplicate', hooks.duplicate, 'Ctrl+D'],
    ['Delete', hooks.remove, 'Del'],
    ['Frame', hooks.frame, 'F'],
  ] as const) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', fn);
    head.append(b);
  }
  root.append(head);

  if (sel.length > 1) {
    const counts: Record<string, number> = {};
    for (const s of sel) counts[s.type] = (counts[s.type] ?? 0) + 1;
    root.append(el('div', 'note', Object.entries(counts).map(([t, n]) => `${n} ${t}${n > 1 ? (t === 'box' ? 'es' : 's') : ''}`).join(', ')));
    const boxes = sel.filter((s) => s.type === 'box').map((s) => s.key);
    if (boxes.length) {
      const kv = el('div', 'kv');
      const apply = (fn: (b: EBox) => void) =>
        st.change((d) => {
          for (const k of boxes) {
            const b = findEnt(d, k) as EBox | undefined;
            if (b) {
              fn(b);
              fixBox(b);
            }
          }
        });
      kv.append(el('span', '', 'Kind'), selectInput<string>([['', '(mixed)'], ...BOX_KINDS.map((k) => [k, k] as [string, string])], '', (v) => v && apply((b) => (b.kind = v as BoxKind))));
      kv.append(el('span', '', 'Team'), selectInput<number>([[-9, '(mixed)'], ...TEAMS], -9, (v) => v > -9 && apply((b) => (b.team = v))));
      for (const [label, f] of [
        ['Min y (all)', (b: EBox, v: number) => (b.min.y = v)],
        ['Max y (all)', (b: EBox, v: number) => (b.max.y = v)],
        ['Height (all)', (b: EBox, v: number) => (b.max.y = b.min.y + Math.max(0.05, v))],
      ] as const) {
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.step = '0.1';
        inp.placeholder = '—';
        inp.addEventListener('change', () => {
          const v = Number(inp.value);
          if (inp.value.trim() !== '' && Number.isFinite(v)) apply((b) => f(b, v));
        });
        kv.append(el('span', '', label), inp);
      }
      root.append(kv);
    }
    return;
  }

  const { key, type, ent } = sel[0];
  if (type === 'box') {
    const b = ent as EBox;
    const kv = el('div', 'kv');
    kv.append(
      el('span', '', 'Kind'),
      selectInput<string>(
        BOX_KINDS.map((k) => [k, k]),
        b.kind,
        (v) => st.change((d) => ((findEnt(d, key) as EBox).kind = v as BoxKind)),
      ),
    );
    kv.append(el('span', '', 'Team colours'), selectInput<number>(TEAMS, b.team, (v) => st.change((d) => ((findEnt(d, key) as EBox).team = v))));
    root.append(kv);
    root.append(
      vecGrid(
        st,
        key,
        [
          { label: 'min', get: (e) => (e as EBox).min },
          { label: 'max', get: (e) => (e as EBox).max },
        ],
        (e) => fixBox(e as EBox),
      ),
    );
    root.append(el('div', 'note', `Size ${fmt(b.max.x - b.min.x)} × ${fmt(b.max.y - b.min.y)} × ${fmt(b.max.z - b.min.z)} m (x · y · z). Top at ${fmt(b.max.y)} m${b.min.y > 0.05 ? `, ${fmt(b.min.y)} m clear underneath` : ''}.`));
    if (b.max.y - b.min.y <= 0.55 && b.min.y < 0.05) root.append(el('div', 'note', 'Low enough to step onto (step height 0.55 m).'));
  } else if (type === 'spawn') {
    const s = ent as ESpawn;
    const kv = el('div', 'kv');
    kv.append(el('span', '', 'Team'), selectInput<number>(TEAMS.slice(1), s.team, (v) => st.change((d) => ((findEnt(d, key) as ESpawn).team = v))));
    const yaw = document.createElement('input');
    yaw.type = 'number';
    yaw.step = '15';
    yaw.value = String(Math.round((s.yaw * 180) / Math.PI * 10) / 10);
    yaw.addEventListener('change', () => {
      const v = Number(yaw.value);
      if (Number.isFinite(v)) st.change((d) => ((findEnt(d, key) as ESpawn).yaw = wrapAngle((v * Math.PI) / 180)));
    });
    kv.append(el('span', '', 'Yaw (°)'), yaw);
    root.append(kv);
    root.append(vecGrid(st, key, [{ label: 'pos', get: (e) => (e as ESpawn).pos }]));
    root.append(el('div', 'note', 'Yaw 90° faces −x (towards the Union end), −90° faces +x, 0° faces −z.'));
  } else if (type === 'pickup') {
    const p = ent as EPickup;
    const kv = el('div', 'kv');
    kv.append(
      el('span', '', 'Kind'),
      selectInput<string>(
        PICKUP_KINDS.map((k) => [k, k]),
        p.kind,
        (v) => st.change((d) => ((findEnt(d, key) as EPickup).kind = v as PickupKind)),
      ),
    );
    kv.append(
      el('span', '', 'Respawn (s)'),
      numInput(
        st,
        key,
        (e) => (e as EPickup).respawn,
        (e, v) => ((e as EPickup).respawn = Math.max(1, v)),
        1,
      ),
    );
    root.append(kv);
    root.append(vecGrid(st, key, [{ label: 'pos', get: (e) => (e as EPickup).pos }]));
    root.append(el('div', 'note', 'y is the surface it sits on (frames collect it within 1.1 m).'));
  } else if (type === 'pad') {
    const p = ent as EPad;
    root.append(
      vecGrid(
        st,
        key,
        [
          { label: 'zone min', get: (e) => (e as EPad).zone.min },
          { label: 'zone max', get: (e) => (e as EPad).zone.max },
          { label: 'launch', get: (e) => (e as EPad).launch },
        ],
        (e) => fixBox((e as EPad).zone),
      ),
    );
    // Flight of the source pad (in the built map, which includes it).
    const m = st.built.map;
    const i = st.built.pads.findIndex((r) => r.uid === p.uid && !isGhost(r));
    if (i >= 0) {
      const f = padFlight(m, m.pads[i], new Collider(m));
      const hs = Math.hypot(p.launch.x, p.launch.z);
      root.append(
        el(
          'div',
          f.end === 'landed' ? 'note' : 'note warn',
          f.end === 'landed'
            ? `Lands at y ${fmt(f.land.y, 1)} (${fmt(f.land.x, 1)}, ${fmt(f.land.z, 1)}) after ${fmt(f.time, 2)} s, ${fmt(Math.hypot(f.land.x - f.points[0].x, f.land.z - f.points[0].z), 1)} m away; apex ${fmt(f.apex, 1)} m. Horizontal ${fmt(hs, 1)} m/s.`
            : f.end === 'fell'
              ? 'Falls out of the world!'
              : 'Still in the air after 6 s.',
        ),
      );
    }
    root.append(el('div', 'note', 'The zone must contain the ground (default y −0.1..0.3). Drag the cyan dot on the plan to aim; launch y sets the height (apex ≈ y²/40 m). The renderer draws pads at ground level.'));
  } else {
    root.append(vecGrid(st, key, [{ label: 'pos', get: (e) => (e as ELamp).pos }]));
    root.append(el('div', 'note', 'Sodium work light (renderer only, no effect on play).'));
  }
  if (st.doc.mirrorX || st.doc.mirrorZ) root.append(el('div', 'note', 'Mirror on: the generated copy follows this one.'));
}

export function renderMapTab(root: HTMLElement, st: EditorState, hooks: PanelHooks): void {
  const d = st.doc;
  const m = st.built.map;
  root.innerHTML = '';
  root.append(el('h3', '', 'Map'));
  const kv = el('div', 'kv');
  const name = document.createElement('input');
  name.value = d.name;
  name.addEventListener('change', () => {
    const v = name.value.trim();
    if (v) st.change((x) => (x.name = v.slice(0, 60)));
  });
  kv.append(el('span', '', 'Name'), name);
  kv.append(el('span', '', 'Id'), el('span', '', `<code>${esc(d.id)}</code>${st.savedId ? '' : ' <span class="hint">(set on first save)</span>'}`));
  const num = (label: string, get: (x: EditorDoc) => number, set: (x: EditorDoc, v: number) => void, step: number, title = '') => {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.step = String(step);
    inp.value = String(get(d));
    inp.title = title;
    inp.addEventListener('change', () => {
      const v = Number(inp.value);
      if (Number.isFinite(v)) st.change((x) => set(x, v));
    });
    kv.append(el('span', '', label), inp);
  };
  num('Team size', (x) => x.teamSize, (x, v) => (x.teamSize = Math.max(1, Math.min(16, Math.round(v)))), 1, 'Frames per team matches default to');
  num('Score limit', (x) => x.scoreLimit, (x, v) => (x.scoreLimit = Math.max(1, Math.round(v))), 5, 'Default score limit for matches on this map (about 8 min at bot pace)');
  num('Kill y', (x) => x.killY, (x, v) => (x.killY = v), 1, 'Below this a frame is lost');
  num('Roam |x| <', (x) => x.roamX, (x, v) => (x.roamX = Math.max(1, v)), 1, 'Bots roaming for a fight pick spots with |x| below this');
  root.append(kv);

  root.append(el('h3', '', 'Symmetry'));
  const sym = el('div', 'kv');
  for (const axis of ['x', 'z'] as const) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = axis === 'x' ? d.mirrorX : d.mirrorZ;
    cb.addEventListener('change', () => toggleMirror(st, axis, cb.checked, hooks));
    sym.append(el('span', '', `Mirror ${axis}`), cb);
  }
  root.append(sym);
  root.append(
    el(
      'div',
      'note',
      'Mirror x: you edit freely, the other x half is generated with team colours and team spawns swapped (like <code>mx()</code> in map.ts). Turning it on keeps the +x half (and anything on the axis) and regenerates the rest; turning it off bakes the copies into real boxes.',
    ),
  );

  root.append(el('h3', '', 'Contents'));
  const src = (n: number, all: number) => (all !== n ? `${all} <span class="hint">(${n} edited)</span>` : String(all));
  const c = el('div', 'kv');
  const bb = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, top: 0 };
  for (const b of m.boxes) {
    bb.x0 = Math.min(bb.x0, b.min.x);
    bb.x1 = Math.max(bb.x1, b.max.x);
    bb.z0 = Math.min(bb.z0, b.min.z);
    bb.z1 = Math.max(bb.z1, b.max.z);
    if (b.kind !== 'wall') bb.top = Math.max(bb.top, b.max.y);
  }
  c.append(el('span', '', 'Size'), el('span', '', `${fmt(bb.x1 - bb.x0)} × ${fmt(bb.z1 - bb.z0)} m, highest walkable top ${fmt(bb.top)} m`));
  c.append(el('span', '', 'Boxes'), el('span', '', src(d.boxes.length, m.boxes.length)));
  c.append(el('span', '', 'Spawns'), el('span', '', `${m.spawns[0].length} Union · ${m.spawns[1].length} Company`));
  c.append(el('span', '', 'Pickups'), el('span', '', src(d.pickups.length, m.pickups.length)));
  c.append(el('span', '', 'Jump pads'), el('span', '', src(d.pads.length, m.pads.length)));
  c.append(el('span', '', 'Lamps'), el('span', '', src(d.lamps.length, m.lamps.length)));
  root.append(c);
  const kinds: Record<string, number> = {};
  for (const p of m.pickups) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
  root.append(el('div', 'note', `Pickups: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}`));
}

/** Mirror on/off with a confirmation when entities get dropped. */
export function toggleMirror(st: EditorState, axis: 'x' | 'z', on: boolean, hooks: PanelHooks): void {
  if (on) {
    const trial = structuredClone(st.doc);
    const dropped = setMirror(trial, axis, true);
    const lopsided = checkSymmetry(buildMap(st.doc).map, { x: axis === 'x', z: axis === 'z' }).length;
    if (dropped && lopsided && !confirm(`Mirror ${axis}: the −${axis} half (${dropped} entities) will be replaced by a mirror image of the +${axis} half (${lopsided} things don't match now). Continue?`)) {
      st.emit('doc');
      return;
    }
  }
  st.change((d) => setMirror(d, axis, on));
  st.selection.clear();
  st.emit('select');
  hooks.toast(on ? `Mirror ${axis} on: editing the + half` : `Mirror ${axis} off: the mirrored half is now editable`);
}
