// Inspector (selected entities) and Map (document properties) tabs.

import type { BoxKind, PickupKind } from '../sim/map.ts';
import { BOX_KINDS, PICKUP_KINDS } from '../sim/mapio.ts';
import type { V3 } from '../sim/math.ts';
import { Collider, HEIGHT } from '../sim/physics.ts';
import { OBJECTIVES } from '../sim/assault.ts';
import {
  addStage,
  buildMap,
  defaultWorkSpot,
  entKey,
  findEnt,
  isGhost,
  isObjectiveKind,
  moveStage,
  setMirror,
  setMode,
  stageBox,
  stageSpawns,
  type EBox,
  type EditorDoc,
  type EGate,
  type ELamp,
  type EntKey,
  type EPad,
  type EPickup,
  type ESpawn,
  type EStage,
  relayDefaultStages,
  spawnTube,
  TUBE_REACH,
} from './doc.ts';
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
  /** Show a tab of the side panel. */
  showTab(tab: string): void;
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
/** Attack/defend spawn sides (team 0 attacks first, then the sides swap). */
const SIDES: [number, string][] = [
  [0, '0 · Attackers'],
  [1, '1 · Defenders'],
];

/** "Courtyard (1)" style label for a stage. */
const stageLabel = (d: EditorDoc, uid: number) => {
  const i = d.stages.findIndex((s) => s.uid === uid);
  return i < 0 ? '?' : `${i + 1} · ${d.stages[i].name}`;
};

/**
 * A row of stage toggles for some spawns (or turret boxes): on when every one of them serves that stage.
 * `allByDefault`: no stage list means every stage (turrets).
 */
function stageToggles(st: EditorState, keys: EntKey[], byDefault: boolean | ((d: EditorDoc) => number[]) = false): HTMLElement {
  const d = st.doc;
  const wrap = el('div', 'stage-toggles');
  type Staged = { stages?: number[] };
  /** The stage uids an entity with no list of its own is in. */
  const defaults = (x: EditorDoc): number[] => (typeof byDefault === 'function' ? byDefault(x) : byDefault ? x.stages.map((s) => s.uid) : []);
  const spawns = keys.map((k) => findEnt(d, k) as Staged | undefined).filter((x): x is Staged => !!x);
  const has = (p: Staged, uid: number) => (p.stages ?? defaults(d)).includes(uid);
  d.stages.forEach((sg, i) => {
    const all = spawns.every((p) => has(p, sg.uid));
    const some = spawns.some((p) => has(p, sg.uid));
    const lab = el('label', 'check');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = all;
    cb.indeterminate = some && !all;
    cb.addEventListener('change', () =>
      st.change((x) => {
        for (const k of keys) {
          const p = findEnt(x, k) as Staged | undefined;
          if (!p) continue;
          const set = new Set(p.stages ?? defaults(x));
          if (cb.checked) set.add(sg.uid);
          else set.delete(sg.uid);
          // Keep doc order so the built spawn lists are stable.
          p.stages = x.stages.map((s) => s.uid).filter((u) => set.has(u));
        }
      }),
    );
    lab.append(cb, document.createTextNode(` ${i + 1} ${sg.name}`));
    wrap.append(lab);
  });
  if (!d.stages.length) wrap.append(el('span', 'hint', 'No stages yet (Stages tab).'));
  return wrap;
}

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
    const spawns = sel.filter((s) => s.type === 'spawn').map((s) => s.key);
    if (spawns.length && st.doc.mode === 'assault') {
      root.append(el('div', 'label', `Stages of the ${spawns.length} spawn${spawns.length > 1 ? 's' : ''}`));
      root.append(stageToggles(st, spawns));
      const kv = el('div', 'kv');
      kv.append(
        el('span', '', 'Side (all)'),
        selectInput<number>([[-9, '(mixed)'], ...SIDES], -9, (v) =>
          v > -9 &&
          st.change((d) => {
            for (const k of spawns) {
              const p = findEnt(d, k) as ESpawn | undefined;
              if (p) p.team = v;
            }
          }),
        ),
      );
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
    if (st.doc.mode === 'assault') {
      const used = st.doc.stages.findIndex((sg) => sg.box === b.uid);
      if (used >= 0) root.append(el('div', 'note', `Objective of stage ${used + 1} (${esc(st.doc.stages[used].name)}).`));
      else if (isObjectiveKind(b.kind)) {
        const btn = document.createElement('button');
        btn.textContent = 'Make it a stage objective';
        btn.addEventListener('click', () => {
          let uid = 0;
          st.change((d) => (uid = addStage(d, b.uid)));
          st.select([entKey('stage', uid)]);
        });
        root.append(el('div', 'note', `A ${b.kind} that no stage uses yet.`), btn);
      }
      if (b.kind === 'tube' || b.kind === 'turret' || b.kind === 'relay') {
        const kv2 = el('div', 'kv');
        const name = document.createElement('input');
        name.type = 'text';
        name.maxLength = 40;
        name.placeholder = b.kind === 'tube' ? 'Tube' : b.kind === 'relay' ? 'Power relay' : 'Turret';
        name.value = b.name ?? '';
        name.addEventListener('change', () => st.change((d) => ((findEnt(d, key) as EBox).name = name.value.trim() || undefined)));
        kv2.append(el('span', '', 'Name'), name);
        root.append(kv2);
      }
      if (b.kind === 'tube') {
        const mine = st.doc.spawns.filter((p) => spawnTube(st.doc, p) === b);
        const stages = [...new Set(mine.flatMap((p) => p.stages ?? []))].map((u) => stageLabel(st.doc, u));
        root.append(
          mine.length
            ? el('div', 'note', `Spawn tube: ${mine.length} defender spawn${mine.length === 1 ? '' : 's'} within ${TUBE_REACH} m re-tether here while it stands and has power (stages ${stages.join(', ') || 'none'}). Shot out, the defenders fall back to their other spawns of the stage.`)
            : el('div', 'note warn', `Spawn tube with no defender spawns within ${TUBE_REACH} m: it does nothing. Put defender spawns next to it.`),
        );
      } else if (b.kind === 'turret') {
        root.append(el('div', 'label', 'Fights in stages'));
        root.append(stageToggles(st, [key], true));
        root.append(el('div', 'note', 'Base turret: fires on attackers in front of it (facing the attackers\' spawns of its first stage) while it has power. Attackers shoot it out; defending Engineers repair it.'));
      } else if (b.kind === 'relay') {
        root.append(el('div', 'label', 'Powers stages'));
        root.append(stageToggles(st, [key], relayDefaultStages));
        root.append(el('div', 'note', 'Power relay: in its stages the base runs on relays instead of the generator. While one stands, that stage\'s tubes and turrets work; attackers shoot them all out to black the base out, defending Engineers repair them.'));
      }
    }
  } else if (type === 'spawn') {
    const s = ent as ESpawn;
    const asl = st.doc.mode === 'assault';
    const kv = el('div', 'kv');
    kv.append(el('span', '', asl ? 'Side' : 'Team'), selectInput<number>(asl ? SIDES : TEAMS.slice(1), s.team, (v) => st.change((d) => ((findEnt(d, key) as ESpawn).team = v))));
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
    if (asl) {
      root.append(el('div', 'label', 'Used in stages'));
      root.append(stageToggles(st, [key]));
      if (!s.stages?.length) root.append(el('div', 'note warn', 'Not used by any stage: nobody spawns here in attack/defend.'));
    }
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
  } else if (type === 'gate') {
    const g = ent as EGate;
    const kv = el('div', 'kv');
    kv.append(
      el('span', '', 'Opens at'),
      selectInput<number>(
        [...st.doc.stages.map((sg, i) => [sg.uid, `stage ${i + 1} · ${sg.name}`] as [number, string]), [0, 'never (defenders only)']],
        st.doc.stages.some((sg) => sg.uid === g.opens) ? g.opens : 0,
        (v) => st.change((d) => ((findEnt(d, key) as EGate).opens = v)),
      ),
    );
    root.append(kv);
    root.append(
      vecGrid(
        st,
        key,
        [
          { label: 'min', get: (e) => (e as EGate).min },
          { label: 'max', get: (e) => (e as EGate).max },
        ],
        (e) => fixBox(e as EGate),
      ),
    );
    root.append(
      el(
        'div',
        'note',
        `Shield gate ${fmt(g.max.x - g.min.x)} × ${fmt(g.max.y - g.min.y)} × ${fmt(g.max.z - g.min.z)} m. Defenders walk through; attackers and every shot (both ways) are stopped until the stage it opens at begins. "Never" keeps the defenders' rear closed all round. Fill a doorway with it, taller than a frame (${fmt(HEIGHT)} m).`,
      ),
    );
  } else if (type === 'stage') {
    renderStageForm(root, st, ent as EStage, hooks);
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
  if (on && st.doc.mode === 'assault') {
    hooks.toast('Attack/defend maps are one-sided: no mirroring (switch the mode on the Stages tab first)', true);
    st.emit('doc');
    return;
  }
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

/** Inspector form for one stage (also used by the Stages tab's selection). */
function renderStageForm(root: HTMLElement, st: EditorState, sg: EStage, hooks: PanelHooks): void {
  const d = st.doc;
  const key = entKey('stage', sg.uid);
  const i = d.stages.findIndex((x) => x.uid === sg.uid);
  const b = stageBox(d, sg);
  const kv = el('div', 'kv');
  const text = (label: string, value: string, set: (x: EStage, v: string) => void) => {
    const inp = document.createElement('input');
    inp.value = value;
    inp.addEventListener('change', () => {
      const v = inp.value.trim();
      if (v) st.change((x) => set(findEnt(x, key) as EStage, v.slice(0, 40)));
    });
    kv.append(el('span', '', label), inp);
  };
  kv.append(el('span', '', 'Stage'), el('span', '', `${i + 1} of ${d.stages.length}`));
  text('Name', sg.name, (x, v) => (x.name = v));
  kv.append(el('span', '', 'Time (s)'), numInput(st, key, (e) => (e as EStage).time, (e, v) => ((e as EStage).time = Math.max(10, Math.min(3600, Math.round(v)))), 10));
  // Objective box: any generator / console box (this stage's own one listed even if its kind changed).
  const boxes = d.boxes.filter((x) => isObjectiveKind(x.kind) || x.uid === sg.box);
  const used = (uid: number) => d.stages.find((x) => x.uid !== sg.uid && x.box === uid);
  kv.append(
    el('span', '', 'Objective'),
    selectInput<number>(
      [
        [0, '(none)'],
        ...boxes.map((x) => {
          const other = used(x.uid);
          return [x.uid, `${x.kind} at ${fmt((x.min.x + x.max.x) / 2, 1)}, ${fmt((x.min.z + x.max.z) / 2, 1)}${other ? ` (also stage ${d.stages.indexOf(other) + 1})` : ''}`] as [number, string];
        }),
      ],
      sg.box,
      (v) =>
        st.change((x) => {
          const s = findEnt(x, key) as EStage;
          s.box = v;
          const nb = x.boxes.find((bx) => bx.uid === v);
          // Move the work spot next to the new box when it was left far away.
          if (nb && Math.hypot(s.pos.x - (nb.min.x + nb.max.x) / 2, s.pos.z - (nb.min.z + nb.max.z) / 2) > 8) s.pos = defaultWorkSpot(nb);
        }),
    ),
  );
  text('Objective name', sg.objName, (x, v) => (x.objName = v));
  root.append(kv);
  root.append(vecGrid(st, key, [{ label: 'work spot', get: (e) => (e as EStage).pos }]));
  const na = stageSpawns(d, sg, 0).length;
  const nd = stageSpawns(d, sg, 1).length;
  root.append(
    el(
      'div',
      na && nd ? 'note' : 'note warn',
      `Spawns: ${na} attackers · ${nd} defenders. Select spawns and tick this stage in the Inspector, or show this stage on the Stages tab and place new ones.`,
    ),
  );
  root.append(
    el(
      'div',
      b ? 'note' : 'note warn',
      !b
        ? 'Pick the objective: a <b>generator</b> or <b>console</b> box (draw one with the Box tool).'
        : b.kind === 'generator'
          ? `Generator: attackers shoot it down (${OBJECTIVES.genHealth} integrity; explosives ×${OBJECTIVES.blastMult}, EMP ×${OBJECTIVES.empMult}). Defenders within ${OBJECTIVES.repairRange} m repair it. The diamond is where bots stand to work it.`
          : `Console: attackers hack it by holding the zone (${OBJECTIVES.hackRadius} m around the diamond) for ${OBJECTIVES.hackTime} s; any defender in it freezes the hack.`,
    ),
  );
  const row = el('div', 'row');
  for (const [label, fn] of [
    ['↑ Earlier', () => st.change((x) => moveStage(x, sg.uid, -1))],
    ['↓ Later', () => st.change((x) => moveStage(x, sg.uid, 1))],
    ['Stages tab', () => hooks.showTab('stages')],
  ] as const) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.addEventListener('click', fn);
    row.append(btn);
  }
  root.append(row);
}

/** The Stages tab: game mode, the stage list (order, objective, spawns, time) and gates. */
export function renderStagesTab(root: HTMLElement, st: EditorState, hooks: PanelHooks): void {
  const d = st.doc;
  root.innerHTML = '';
  root.append(el('h3', '', 'Game mode'));
  const kv = el('div', 'kv');
  kv.append(
    el('span', '', 'Mode'),
    selectInput<string>(
      [
        ['tdm', 'Team deathmatch'],
        ['assault', 'Attack / Defend'],
      ],
      d.mode,
      (v) => {
        if (v === 'assault' && (d.mirrorX || d.mirrorZ) && !confirm('Attack/defend maps are one-sided: the mirrored half becomes real, editable boxes. Continue?')) return st.emit('doc');
        st.change((x) => setMode(x, v as 'tdm' | 'assault'));
        hooks.toast(v === 'assault' ? `Attack/Defend: ${st.doc.stages.length} stage${st.doc.stages.length === 1 ? '' : 's'}` : 'Team deathmatch (the stages are kept, unused)');
      },
    ),
  );
  root.append(kv);
  if (d.mode !== 'assault') {
    root.append(
      el(
        'div',
        'note',
        'Attack / Defend: two rounds with a side swap. Team 0 attacks a chain of stages (destroy a <b>generator</b> box, hack a <b>console</b> box), team 1 defends; then they swap and the second attackers try to beat that. Shield gates hold the defenders\' ground until a stage opens them. Switching on makes a stage for every generator / console box (west to east) using every spawn.',
      ),
    );
    return;
  }

  root.append(el('h3', '', 'Stages'));
  const view = el('div', 'kv');
  view.append(
    el('span', '', 'Show'),
    selectInput<number>(
      [[0, 'all stages'], ...d.stages.map((sg, i) => [sg.uid, `stage ${i + 1} · ${sg.name}`] as [number, string])],
      st.stageView,
      (v) => {
        st.stageView = v;
        st.emit('view');
        st.emit('doc');
      },
    ),
  );
  root.append(view);
  root.append(el('div', 'hint', 'Spawns of other stages fade on the plan; new spawns (S) join the stage shown (all stages when "all").'));
  const list = el('div', 'stage-list');
  if (!d.stages.length) list.append(el('div', 'note warn', 'No stages: the map plays as team deathmatch until it has one. Draw a generator or console box, then add a stage.'));
  let total = 0;
  d.stages.forEach((sg, i) => {
    total += sg.time;
    const b = stageBox(d, sg);
    const na = stageSpawns(d, sg, 0).length;
    const nd = stageSpawns(d, sg, 1).length;
    const row = el('div', `stage-row${st.selection.has(entKey('stage', sg.uid)) ? ' on' : ''}${st.stageView === sg.uid ? ' viewing' : ''}`);
    row.append(
      el(
        'div',
        'stage-main',
        `<b>${i + 1}</b> ${esc(sg.name)} <span class="hint">${sg.time} s</span><br>
         <span class="${b ? '' : 'bad'}">${b ? `${esc(sg.objName)} (${b.kind})` : 'no objective box'}</span> ·
         <span class="${na && nd ? '' : 'bad'}">${na} att · ${nd} def spawns</span>`,
      ),
    );
    const btns = el('div', 'stage-btns');
    for (const [label, title, fn] of [
      ['↑', 'Earlier', () => st.change((x) => moveStage(x, sg.uid, -1))],
      ['↓', 'Later', () => st.change((x) => moveStage(x, sg.uid, 1))],
      ['Spawns', 'Select this stage\'s spawns', () => st.select(d.spawns.filter((p) => p.stages?.includes(sg.uid)).map((p) => entKey('spawn', p.uid)))],
      ['✕', 'Delete stage', () => {
        st.change((x) => {
          x.stages = x.stages.filter((s) => s.uid !== sg.uid);
          for (const p of x.spawns) if (p.stages) p.stages = p.stages.filter((u) => u !== sg.uid);
          for (const g of x.gates) if (g.opens === sg.uid) g.opens = 0;
        });
        st.select([]);
      }],
    ] as const) {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      btns.append(btn);
    }
    row.append(btns);
    row.addEventListener('click', () => {
      st.select([entKey('stage', sg.uid)]);
      hooks.frame();
    });
    list.append(row);
  });
  root.append(list);
  const add = el('div', 'row');
  const free = d.boxes.filter((b) => isObjectiveKind(b.kind) && !d.stages.some((sg) => sg.box === b.uid));
  const btn = document.createElement('button');
  btn.className = 'accent';
  btn.textContent = free.length ? `Add stage (${free[0].kind} at ${fmt((free[0].min.x + free[0].max.x) / 2, 1)}, ${fmt((free[0].min.z + free[0].max.z) / 2, 1)})` : 'Add stage';
  btn.addEventListener('click', () => {
    let uid = 0;
    st.change((x) => (uid = addStage(x, free[0]?.uid ?? 0)));
    st.select([entKey('stage', uid)]);
    hooks.showTab('inspect');
  });
  add.append(btn);
  root.append(add);
  if (d.stages.length) root.append(el('div', 'note', `Attackers' clock: ${d.stages.map((s) => s.time).join(' + ')} = ${total} s if they take every objective. Round 2 has to beat round 1's result.`));

  root.append(el('h3', '', 'Shield gates'));
  const byStage = new Map<number, number>();
  for (const g of d.gates) byStage.set(g.opens, (byStage.get(g.opens) ?? 0) + 1);
  const parts = [...byStage.entries()].map(([u, n]) => `${n} open at ${u && d.stages.some((s) => s.uid === u) ? `stage ${stageLabel(d, u)}` : 'never'}`);
  root.append(el('div', 'note', d.gates.length ? `${d.gates.length} gate${d.gates.length > 1 ? 's' : ''}: ${parts.join(', ')}. Click one on the plan to edit it.` : 'No gates.'));
  root.append(el('div', 'hint', 'Draw gates with the Gate tool (E) across doorways: defenders pass, attackers and shots don\'t until the gate\'s stage begins (purple on the plan; "→2" = opens at stage 2, "⊘" = never).'));
}
