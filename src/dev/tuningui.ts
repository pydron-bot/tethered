// Dev panel "Tuning" tab: every TUNABLE as slider + number, grouped and
// filterable, plus presets (save / load / import / export / copy as code).
// Changes apply live and auto-save to localStorage (tethered.tuning).

import { forgetMap } from '../sim/match.ts';
import { applyTuning, defaultValue, diffTuning, getValue, setValue, TUNABLES, type Overrides, type Tunable } from '../sim/tuning.ts';
import type { DevPanel } from './panel.ts';
import {
  copyAsCode,
  fmtNum,
  loadPresets,
  needsRestart,
  parseTuning,
  saveOverrides,
  savePresets,
  serialise,
  sourceOf,
} from './presets.ts';
import { button, copyText, download, el, flash, row, select, setOptions } from './ui.ts';

interface Row {
  t: Tunable;
  root: HTMLDivElement;
  slider: HTMLInputElement;
  num: HTMLInputElement;
  shown: number;
}

export function buildTuningTab(panel: DevPanel, body: HTMLElement): () => void {
  const rows: Row[] = [];
  const groups = new Map<string, { det: HTMLDetailsElement; count: HTMLSpanElement; rows: Row[] }>();
  const status = el('div', { class: 'dv-status' });

  // --- presets
  const presetSel = select([], '');
  const nameIn = el('input');
  nameIn.placeholder = 'preset name';
  const out = el('textarea', { class: 'dv-out hidden' });
  out.readOnly = true;
  const paste = el('textarea', { class: 'dv-out hidden' });
  paste.placeholder = 'Paste tuning JSON ({ "move.run": 10 }) or presets, then Apply';
  const file = el('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.className = 'hidden';

  const refreshPresets = (pick?: string) => {
    const names = Object.keys(loadPresets()).sort();
    setOptions(presetSel, names.length ? names.map((n) => [n, n]) : [['', '(no presets)']], pick);
  };
  const show = (text: string) => {
    out.value = text;
    out.classList.remove('hidden');
  };
  const changed = () => {
    saveOverrides(diffTuning());
    panel.markDirty = true;
    update();
  };
  const importText = (text: string) => {
    try {
      const p = parseTuning(text);
      const warn = p.unknown.length ? ` (${p.unknown.length} unknown ignored: ${p.unknown.slice(0, 3).join(', ')})` : '';
      if (p.presets) {
        savePresets({ ...loadPresets(), ...p.presets });
        refreshPresets(Object.keys(p.presets)[0]);
        flash(status, `Imported ${Object.keys(p.presets).length} preset(s)${warn}`);
      } else {
        applyTuning(p.overrides!);
        changed();
        flash(status, `Applied ${Object.keys(p.overrides!).length} value(s)${warn}`);
      }
    } catch (e) {
      flash(status, `Import failed: ${(e as Error).message}`, true);
    }
  };
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (f) importText(await f.text());
    file.value = '';
  });

  const presets = el('details', { class: 'dv-sec' });
  presets.append(
    el('summary', { text: 'Presets' }),
    el(
      'div',
      { class: 'dv-sec-body' },
      row(
        presetSel,
        button('Load', () => {
          const p = loadPresets()[presetSel.value];
          if (!p) return;
          applyTuning(p);
          changed();
          flash(status, `Loaded "${presetSel.value}"`);
        }),
        button('Delete', () => {
          const all = loadPresets();
          if (!all[presetSel.value]) return;
          delete all[presetSel.value];
          savePresets(all);
          refreshPresets();
        }),
      ),
      row(
        nameIn,
        button('Save as', () => {
          const n = nameIn.value.trim();
          if (!n) return flash(status, 'Name the preset first', true);
          savePresets({ ...loadPresets(), [n]: diffTuning() });
          refreshPresets(n);
          flash(status, `Saved "${n}" (${Object.keys(diffTuning()).length} values)`);
        }),
      ),
      row(
        button('Export ↓', () => download('tether-tuning.json', serialise(diffTuning())), 'Download the current tuning as JSON'),
        button('Copy JSON', async () => {
          const t = serialise(diffTuning());
          show(t);
          flash(status, (await copyText(t)) ? 'Copied JSON' : 'Copy blocked: select the text below');
        }),
        button('Copy as code', async () => {
          const t = copyAsCode(diffTuning());
          show(t);
          flash(status, (await copyText(t)) ? 'Copied the source edits' : 'Copy blocked: select the text below');
        }, 'The changed values as source edits, to commit a tune'),
      ),
      row(
        button('Import file…', () => file.click()),
        button('Paste…', () => paste.classList.toggle('hidden')),
        button('Apply paste', () => importText(paste.value)),
        button('Export presets', () => download('tether-presets.json', serialise(loadPresets()))),
      ),
      paste,
      out,
      file,
    ),
  );
  refreshPresets();

  // --- filter bar and restart notice
  const search = el('input', { class: 'dv-search' });
  search.type = 'search';
  search.placeholder = 'filter (e.g. carbine dmg, bots.hard)';
  const onlyChanged = el('input');
  onlyChanged.type = 'checkbox';
  const restartNote = el('div', { class: 'dv-note hidden' });
  const restartBtn = button('Restart match with this tuning', () => restart());
  restartNote.append(el('span'), restartBtn);

  const restart = () => {
    const h = panel.host!;
    // Movement numbers are baked into the (cached) nav graph: rebuild it.
    if (['move.gravity', 'move.run', 'move.jump'].some((p) => getValue(p) !== panel.builtWith[p])) forgetMap(h.match.world.map.id);
    h.newMatch({ ...h.options });
  };

  body.append(
    presets,
    row(search, el('label', { class: 'dv-check' }, onlyChanged, 'changed'), button('Reset all', () => {
      applyTuning({});
      changed();
    })),
    restartNote,
    status,
  );

  // --- the tunables
  for (const t of TUNABLES) {
    let g = groups.get(t.group);
    if (!g) {
      const det = el('details', { class: 'dv-sec dv-group' });
      const count = el('span', { class: 'dv-count' });
      det.append(el('summary', {}, t.group, count), el('div', { class: 'dv-sec-body' }));
      body.append(det);
      g = { det, count, rows: [] };
      groups.set(t.group, g);
    }
    const slider = el('input');
    slider.type = 'range';
    slider.min = String(t.min);
    slider.max = String(t.max);
    slider.step = String(t.step);
    const num = el('input', { class: 'dv-num' });
    num.type = 'number';
    num.step = 'any';
    const name = el('span', { class: 'dv-name', text: t.path.slice(t.group.length + 1) });
    name.title = `${t.path}\n${sourceOf(t.path)}\ndefault ${fmtNum(t.def)}${needsRestart(t.path) ? '\napplies to new bots / nav: restart the match' : ''}`;
    if (needsRestart(t.path)) name.append(el('i', { class: 'dv-badge', text: 'restart', title: 'Takes effect on a new match' }));
    const reset = button('↺', () => {
      setValue(t.path, t.def);
      changed();
    }, `Reset to ${fmtNum(t.def)}`, 'dv-reset');
    const root = el('div', { class: 'dv-tun' }, name, slider, num, reset);
    const r: Row = { t, root, slider, num, shown: NaN };
    slider.addEventListener('input', () => {
      setValue(t.path, Number(slider.value));
      changed();
    });
    num.addEventListener('change', () => {
      if (num.value.trim() === '') return;
      setValue(t.path, Number(num.value));
      changed();
    });
    g.det.querySelector('.dv-sec-body')!.append(root);
    g.rows.push(r);
    rows.push(r);
  }

  const applyFilter = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const [, g] of groups) {
      let any = false;
      for (const r of g.rows) {
        const v = getValue(r.t.path)!;
        const ok = words.every((w) => r.t.path.toLowerCase().includes(w)) && (!onlyChanged.checked || v !== r.t.def);
        r.root.classList.toggle('hidden', !ok);
        any ||= ok;
      }
      g.det.classList.toggle('hidden', !any);
      if (words.length || onlyChanged.checked) g.det.open = any;
    }
  };
  search.addEventListener('input', applyFilter);
  onlyChanged.addEventListener('change', applyFilter);

  function update(): void {
    for (const r of rows) {
      const v = getValue(r.t.path)!;
      if (v === r.shown) continue;
      r.shown = v;
      if (v < Number(r.slider.min)) r.slider.min = String(v);
      if (v > Number(r.slider.max)) r.slider.max = String(v);
      r.slider.value = String(v);
      if (document.activeElement !== r.num) r.num.value = fmtNum(v);
      r.root.classList.toggle('mod', v !== defaultValue(r.t.path));
    }
    const diff: Overrides = diffTuning();
    for (const [, g] of groups) {
      const n = g.rows.filter((r) => r.t.path in diff).length;
      g.count.textContent = n ? ` · ${n} changed` : '';
    }
    const pending = Object.keys(panel.builtWith).filter((p) => getValue(p) !== panel.builtWith[p]);
    restartNote.classList.toggle('hidden', pending.length === 0);
    restartNote.firstElementChild!.textContent = `${pending.length} change${pending.length === 1 ? ' applies' : 's apply'} to a new match only (${pending.slice(0, 2).join(', ')}${pending.length > 2 ? '…' : ''})`;
    if (onlyChanged.checked) applyFilter();
  }
  update();
  return update;
}
