// The Firing Range's practice menu (P in practice mode): pick a drill, set up
// the dummies or duel bots, your switches, and read the session's numbers.
// Settings persist in localStorage `tethered.practice` (menu toggles only, no
// URL parameters).

import type { Difficulty } from '../sim/bot.ts';
import {
  accuracy,
  DEFAULT_PRACTICE,
  DRILLS,
  DUMMY_FACES,
  DUMMY_KITS,
  DUMMY_MOVES,
  MAX_DUEL_BOTS,
  THROW_ROW,
  type Practice,
  type PracticeSettings,
} from '../sim/practice.ts';
import type { KillWeapon } from '../sim/world.ts';
import { THROWABLES, WEAPONS } from '../sim/weapons.ts';
import { KILL_LABEL } from './hud.ts';
import { fmtTime } from './practicehud.ts';

const KEY = 'tethered.practice';

/** What the range remembers between visits. */
export interface PracticePrefs {
  settings: PracticeSettings;
  damageNumbers: boolean;
  courseBest: number | null;
  /** Movement pace the best time was set at (`COURSE_PACE`); a best from another pace is dropped. */
  coursePace?: number;
}

/** Bump when movement speeds change, so an old course record doesn't stand forever. 2 = the 0.16 calmer pace. */
const COURSE_PACE = 2;

export function loadPrefs(): PracticePrefs {
  const out: PracticePrefs = { settings: { ...DEFAULT_PRACTICE }, damageNumbers: true, courseBest: null, coursePace: COURSE_PACE };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PracticePrefs>;
    if (s.settings) Object.assign(out.settings, s.settings);
    if (typeof s.damageNumbers === 'boolean') out.damageNumbers = s.damageNumbers;
    if (typeof s.courseBest === 'number' && s.coursePace === COURSE_PACE) out.courseBest = s.courseBest;
  } catch {
    // ignore bad saved prefs
  }
  if (!DRILLS.some((d) => d.id === out.settings.drill)) out.settings.drill = DEFAULT_PRACTICE.drill;
  return out;
}

export function savePrefs(p: PracticePrefs): void {
  localStorage.setItem(KEY, JSON.stringify(p));
}

export interface PracticeMenuHost {
  readonly practice: Practice | null;
  /** Settings changed (already applied to the Practice). `moved`: your frame was put back at the drill start. */
  changed(moved: boolean): void;
  damageNumbers(on: boolean): void;
  close(): void;
  leave(): void;
}

const el = (tag: string, cls = '', html = ''): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

type Choice<T> = { id: T; name: string; note?: string };

export class PracticeMenu {
  readonly root: HTMLElement;
  open = false;
  private body: HTMLElement;
  private stats: HTMLElement;
  private refreshT = 0;

  constructor(
    parent: HTMLElement,
    private host: PracticeMenuHost,
    private prefs: PracticePrefs,
  ) {
    this.root = el('div', 'panel practice-menu hidden');
    this.root.id = 'practice-menu';
    parent.appendChild(this.root);
    const head = el('div', 'pm-head');
    head.append(el('div', 'logo small', 'FIRING RANGE'), el('div', 'pm-keys', '<span class="kb"><b>P</b> or <b>Esc</b> back to the range</span><span class="gp"><b>B</b> back to the range</span>'));
    this.root.append(head);
    this.body = el('div', 'pm-body');
    this.stats = el('div', 'pm-stats');
    this.root.append(this.body, this.stats);
    const btns = el('div', 'pm-btns');
    const btn = (text: string, title: string, fn: () => void, cls = '') => {
      const b = el('button', cls, text) as HTMLButtonElement;
      b.title = title;
      b.addEventListener('click', fn);
      btns.append(b);
      return b;
    };
    btn('Back to the range', 'Close this menu (P / Esc)', () => this.host.close(), 'big pm-resume');
    btn('Back to start', 'Put your frame back at the drill start', () => {
      this.host.practice?.toStart();
      this.host.changed(true);
    });
    btn('Restart drill', 'Stand every dummy back up and go back to the start', () => {
      this.host.practice?.restartDrill();
      this.host.changed(true);
    });
    btn('Reset stats', 'Zero the numbers below', () => {
      this.host.practice?.resetStats();
      this.render();
    });
    btn('Leave range', 'Back to the main menu', () => this.host.leave());
    this.root.append(btns);
    this.render();
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.classList.toggle('hidden', !on);
    if (on) this.render();
  }

  /** Once per rendered frame: keep the numbers fresh while it's open. */
  update(dt: number): void {
    if (!this.open) return;
    this.refreshT -= dt;
    if (this.refreshT <= 0) {
      this.refreshT = 0.3;
      this.renderStats();
    }
  }

  private set(s: Partial<PracticeSettings>): void {
    const pr = this.host.practice;
    const drillBefore = this.prefs.settings.drill;
    Object.assign(this.prefs.settings, s);
    savePrefs(this.prefs);
    const restarts = s.drill !== undefined && s.drill !== drillBefore;
    const duelReset = pr?.settings.drill === 'duel' && (s.duelBots !== undefined || s.duelSkill !== undefined);
    pr?.apply(s);
    this.host.changed(restarts || duelReset);
    this.render();
  }

  private seg<T extends string | number>(label: string, choices: Choice<T>[], cur: T, pick: (v: T) => void, note?: string): HTMLElement {
    const row = el('div', 'pm-row');
    row.append(el('div', 'pm-label', label));
    const g = el('div', 'pm-seg');
    for (const c of choices) {
      const b = el('button', c.id === cur ? 'on' : '', c.name) as HTMLButtonElement;
      if (c.note) b.title = c.note;
      b.addEventListener('click', () => pick(c.id));
      g.append(b);
    }
    row.append(g);
    if (note) row.append(el('div', 'pm-note', note));
    return row;
  }

  private slider(label: string, min: number, max: number, step: number, cur: number, fmt: (v: number) => string, pick: (v: number) => void): HTMLElement {
    const row = el('div', 'pm-row');
    row.append(el('div', 'pm-label', label));
    const wrap = el('label', 'pm-slider');
    const inp = document.createElement('input');
    inp.type = 'range';
    inp.min = String(min);
    inp.max = String(max);
    inp.step = String(step);
    inp.value = String(cur);
    const out = el('output', '', fmt(cur));
    inp.addEventListener('input', () => (out.textContent = fmt(Number(inp.value))));
    inp.addEventListener('change', () => pick(Number(inp.value)));
    wrap.append(inp, out);
    row.append(wrap);
    return row;
  }

  private check(label: string, cur: boolean, pick: (v: boolean) => void, title = ''): HTMLElement {
    const l = el('label', 'pm-check');
    if (title) l.title = title;
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = cur;
    c.addEventListener('change', () => pick(c.checked));
    l.append(c, document.createTextNode(` ${label}`));
    return l;
  }

  render(): void {
    const s = this.prefs.settings;
    const b = this.body;
    b.replaceChildren();
    const drill = DRILLS.find((d) => d.id === s.drill)!;
    b.append(this.seg('Drill', DRILLS, s.drill, (v) => this.set({ drill: v }), drill.note));

    if (s.drill === 'lanes' || s.drill === 'cqb') {
      const sec = el('div', 'pm-sec');
      sec.append(el('h4', '', 'Targets'));
      sec.append(this.seg('Movement', DUMMY_MOVES, s.move, (v) => this.set({ move: v })));
      sec.append(this.seg('Facing', DUMMY_FACES, s.face, (v) => this.set({ face: v }), s.face === 'away' ? 'Arc Blade from behind cuts the uplink spine: one hit.' : undefined));
      sec.append(this.seg('Protection', DUMMY_KITS, s.kit, (v) => this.set({ kit: v }), DUMMY_KITS.find((k) => k.id === s.kit)!.note));
      sec.append(this.slider('Stand back up', 0.2, 5, 0.1, s.respawn, (v) => `${v.toFixed(1)} s`, (v) => this.set({ respawn: v })));
      sec.append(this.slider('Heal when left', 0, 10, 0.5, s.regen, (v) => (v ? `${v.toFixed(1)} s` : 'never'), (v) => this.set({ regen: v })));
      b.append(sec);
    } else if (s.drill === 'duel') {
      const sec = el('div', 'pm-sec');
      sec.append(el('h4', '', 'Duel'));
      const counts: Choice<number>[] = Array.from({ length: MAX_DUEL_BOTS }, (_, i) => ({ id: i + 1, name: i ? `${i + 1} bots` : '1 bot' }));
      sec.append(this.seg('Opponents', counts, s.duelBots, (v) => this.set({ duelBots: v })));
      const skills: Choice<Difficulty>[] = [
        { id: 'easy', name: 'Easy' },
        { id: 'normal', name: 'Normal' },
        { id: 'hard', name: 'Hard' },
      ];
      sec.append(this.seg('Skill', skills, s.duelSkill, (v) => this.set({ duelSkill: v }), 'Changing these restarts the duel.'));
      b.append(sec);
    } else if (s.drill === 'course') {
      const sec = el('div', 'pm-sec');
      sec.append(el('h4', '', 'Course'));
      const best = this.prefs.courseBest;
      const row = el('div', 'pm-row');
      row.append(el('div', 'pm-label', 'Best time'), el('div', 'pm-big', best !== null ? fmtTime(best) : '—'));
      const clear = el('button', 'pm-small', 'Clear') as HTMLButtonElement;
      clear.addEventListener('click', () => {
        this.prefs.courseBest = null;
        savePrefs(this.prefs);
        if (this.host.practice) this.host.practice.course.best = Infinity;
        this.render();
      });
      if (best !== null) row.append(clear);
      sec.append(row);
      sec.append(el('div', 'pm-note', 'Leave the green start zone to start the clock, touch the gold checkpoints in order, then the finish. Dodge (double-tap), slide (C while running) and wall-dodge all help.'));
      b.append(sec);
    }

    const you = el('div', 'pm-sec');
    you.append(el('h4', '', 'You'));
    const nades: Choice<number>[] = THROWABLES.map((t, i) => ({ id: i, name: t.name.replace(' Grenade', '').replace(' Canister', '') }));
    you.append(this.seg('Throwable (G / B)', nades, s.nade, (v) => this.set({ nade: v })));
    const checks = el('div', 'pm-checks');
    checks.append(
      this.check('Infinite ammo', s.infiniteAmmo, (v) => this.set({ infiniteAmmo: v })),
      this.check('Invulnerable', s.invulnerable, (v) => this.set({ invulnerable: v }), 'No damage from bots or your own blasts (falling out still counts)'),
      this.check('Damage numbers', this.prefs.damageNumbers, (v) => {
        this.prefs.damageNumbers = v;
        savePrefs(this.prefs);
        this.host.damageNumbers(v);
      }),
    );
    you.append(checks);
    b.append(you);
    this.renderStats();
  }

  private renderStats(): void {
    const pr = this.host.practice;
    if (!pr) {
      this.stats.replaceChildren();
      return;
    }
    const st = pr.stats;
    const rows = st.rows
      .map((r, i) => ({ r, name: i === THROW_ROW ? 'Throwables' : WEAPONS[i].name }))
      .filter(({ r }) => r.shots + r.hits > 0);
    const time = Math.max(0, pr.world.time - st.since);
    let html = `<h4>This session <span class="dim">· ${Math.floor(time / 60)} min ${Math.floor(time % 60)} s</span></h4>`;
    if (!rows.length) html += '<div class="pm-note">Shoot something: shots, hits, accuracy, headshots and time-to-kill per weapon show up here.</div>';
    else {
      html += '<table><tr><th>Weapon</th><th>Shots</th><th>Hits</th><th>Acc</th><th>Head</th><th>Damage</th><th>Kills</th><th>TTK avg</th><th>best</th></tr>';
      for (const { r, name } of rows) {
        html += `<tr><td>${name}</td><td>${r.shots}</td><td>${r.hits}</td><td>${r.shots ? Math.round(accuracy(r) * 100) + '%' : '—'}</td><td>${r.hits ? Math.round((r.head / r.hits) * 100) + '%' : '—'}</td><td>${Math.round(r.damage)}</td><td>${r.kills}</td><td>${r.ttkN ? (r.ttkSum / r.ttkN).toFixed(2) + ' s' : '—'}</td><td>${r.ttkN ? r.ttkBest.toFixed(2) + ' s' : '—'}</td></tr>`;
      }
      html += '</table>';
      const atk = (Object.entries(st.attacks) as [KillWeapon, NonNullable<(typeof st.attacks)[KillWeapon]>][]).filter(([, a]) => a.hits || a.kills);
      if (atk.length) {
        html += '<div class="pm-attacks">';
        for (const [k, a] of atk) html += `<span><b>${KILL_LABEL[k]}</b> ${a.hits} hit${a.hits === 1 ? '' : 's'}${a.head ? ` · ${a.head} head` : ''}${a.kills ? ` · ${a.kills} kill${a.kills === 1 ? '' : 's'}` : ''}</span>`;
        html += '</div>';
      }
    }
    this.stats.innerHTML = html;
  }
}
