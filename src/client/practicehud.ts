// Firing Range HUD (practice mode): a stats card where the score bar sits, a
// rangefinder under the crosshair, floating damage numbers, the movement
// course's clock and splits, and the range's in-world dressing (distance boards,
// course zones). Reads the Practice controller; never changes it.

import * as THREE from 'three';
import { DRILLS, accuracy, type Practice, type PracticeEvent } from '../sim/practice.ts';
import { dirFromAngles, rayBox, type Box, type V3 } from '../sim/math.ts';
import { THROWABLES, WEAPONS } from '../sim/weapons.ts';
import { headBox, torsoBox, type GameEvent } from '../sim/world.ts';
import { KILL_LABEL } from './hud.ts';

const h = (tag: string, cls: string, parent: HTMLElement, html = ''): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  parent.appendChild(e);
  return e;
};

/** 12.34 / 1:02.34 */
export function fmtTime(s: number): string {
  if (!Number.isFinite(s)) return '—';
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return m > 0 ? `${m}:${r.toFixed(2).padStart(5, '0')}` : r.toFixed(2);
}

interface DamageNumber {
  el: HTMLElement;
  pos: V3;
  age: number;
  victim: number;
  tick: number;
  amount: number;
  /** Sideways drift (px) so stacked numbers don't overlap. */
  dx: number;
}

export class PracticeHud {
  readonly root: HTMLElement;
  /** Floating damage numbers (menu setting). */
  damageNumbers = true;
  private title: HTMLElement;
  private weaponLine: HTMLElement;
  private lastLine: HTMLElement;
  private clock: HTMLElement;
  private splits: HTMLElement;
  private range: HTMLElement;
  private toast: HTMLElement;
  private toastT = 0;
  private nums: DamageNumber[] = [];
  private numLayer: HTMLElement;
  private v = new THREE.Vector3();
  private fx: THREE.Object3D[] = [];
  private zoneMats: { cp: number; mat: THREE.MeshBasicMaterial; edge: THREE.LineBasicMaterial }[] = [];
  private builtFor: Practice | null = null;

  constructor(parent: HTMLElement, private scene: THREE.Scene, private camera: THREE.Camera) {
    this.root = h('div', 'practice-hud hidden', parent);
    const card = h('div', 'pr-card', this.root);
    const top = h('div', 'pr-top', card);
    this.title = h('div', 'pr-title', top);
    h('div', 'pr-key', top, '<b>P</b> practice menu');
    this.clock = h('div', 'pr-clock hidden', card);
    this.splits = h('div', 'pr-splits hidden', card);
    this.weaponLine = h('div', 'pr-line', card);
    this.lastLine = h('div', 'pr-line dim', card);
    this.range = h('div', 'pr-range', this.root);
    this.toast = h('div', 'pr-toast', this.root);
    this.numLayer = h('div', 'pr-nums', this.root);
  }

  show(on: boolean, pr: Practice | null): void {
    this.root.classList.toggle('hidden', !on);
    if (!on || !pr) {
      this.clearFx();
      this.clearNums();
      return;
    }
    if (this.builtFor !== pr) this.buildFx(pr);
  }

  /** World events + practice events of one tick. */
  consume(events: GameEvent[], pevents: PracticeEvent[], pr: Practice, me: number): void {
    const w = pr.world;
    for (const e of events) {
      if (e.type === 'hit' && e.attacker === me && e.victim !== me && this.damageNumbers) {
        const v = w.players[e.victim];
        const same = this.nums.find((n) => n.victim === e.victim && n.tick === w.tick);
        if (same) {
          same.amount += e.damage;
          same.el.textContent = String(Math.round(same.amount));
          if (e.head) same.el.classList.add('head');
          continue;
        }
        const el = h('div', `pr-num${e.head ? ' head' : ''}`, this.numLayer, String(Math.round(e.damage)));
        const recent = this.nums.filter((n) => n.victim === e.victim && n.age < 0.3).length;
        this.nums.push({ el, pos: { x: v.pos.x, y: v.pos.y + v.height + 0.25, z: v.pos.z }, age: 0, victim: e.victim, tick: w.tick, amount: e.damage, dx: ((recent % 3) - 1) * 26 });
      } else if (e.type === 'kill' && e.killer === me && e.victim !== me && this.damageNumbers) {
        const v = w.players[e.victim];
        const el = h('div', 'pr-num kill', this.numLayer, e.weapon === 'spine' ? 'SPINE CUT' : e.head ? 'HEADSHOT' : 'SEVERED');
        this.nums.push({ el, pos: { x: v.pos.x, y: v.pos.y + v.height + 0.7, z: v.pos.z }, age: 0, victim: -1, tick: -1, amount: 0, dx: 0 });
      }
    }
    for (const e of pevents) {
      if (e.type !== 'course') continue;
      if (e.what === 'start') this.say('GO', true);
      else if (e.what === 'checkpoint') this.say(`${e.n} · ${e.name.toUpperCase()} · ${fmtTime(e.time)}`);
      else if (e.what === 'finish') {
        const pb = e.time < e.best;
        this.say(pb ? `FINISH ${fmtTime(e.time)} · NEW BEST${Number.isFinite(e.best) ? ` (−${(e.best - e.time).toFixed(2)})` : ''}` : `FINISH ${fmtTime(e.time)} · best ${fmtTime(e.best)}`, true);
      } else if (e.what === 'reset') this.say('RUN RESET');
      else if (e.what === 'armed') this.say('LEAVE THE START ZONE TO GO');
    }
  }

  private say(text: string, big = false): void {
    this.toast.textContent = text;
    this.toast.classList.toggle('big', big);
    this.toast.classList.add('show');
    this.toastT = big ? 2.4 : 1.8;
  }

  /** Once per rendered frame. `yaw`/`pitch`: where you're looking. */
  update(pr: Practice, yaw: number, pitch: number, dt: number): void {
    const w = pr.world;
    const me = pr.me;
    const st = pr.settings;
    const drill = DRILLS.find((d) => d.id === st.drill)!;
    let title = `FIRING RANGE · ${drill.name.toUpperCase()}`;
    if (st.drill === 'duel') {
      const n = pr.activeDummies().length;
      title += ` · ${n} ${st.duelSkill.toUpperCase()} BOT${n > 1 ? 'S' : ''} · YOU <b>${pr.duel[0]}</b> – <b>${pr.duel[1]}</b>`;
    }
    if (this.title.dataset.last !== title) {
      this.title.dataset.last = title;
      this.title.innerHTML = title;
    }

    // Course clock.
    const course = st.drill === 'course';
    this.clock.classList.toggle('hidden', !course);
    this.splits.classList.toggle('hidden', !course);
    if (course) {
      const c = pr.course;
      const t = pr.courseTime();
      const clockStr = c.phase === 'idle' ? 'TO THE START' : c.phase === 'armed' ? 'READY' : fmtTime(t);
      if (this.clock.textContent !== clockStr) this.clock.textContent = clockStr;
      this.clock.classList.toggle('done', c.phase === 'done');
      const cps = pr.def.course.checkpoints;
      const parts = cps.map((cp, i) => `<span class="${i < c.splits.length ? 'got' : i === c.next && c.phase === 'running' ? 'next' : ''}">${cp.name} ${i < c.splits.length ? fmtTime(c.splits[i]) : ''}</span>`);
      parts.push(`<span class="${c.phase === 'running' && c.next >= cps.length ? 'next' : ''}">Finish</span>`);
      const splitHtml = `${parts.join(' › ')} <em>best ${fmtTime(c.best)}</em>`;
      if (this.splits.dataset.last !== splitHtml) {
        this.splits.dataset.last = splitHtml;
        this.splits.innerHTML = splitHtml;
      }
    }

    // The weapon in hand (or the throwable while cooking).
    const row = me.cookT >= 0 ? pr.stats.rows[WEAPONS.length] : pr.stats.rows[me.weapon];
    const name = me.cookT >= 0 ? THROWABLES[me.nade]?.name ?? 'Throwables' : WEAPONS[me.weapon].name;
    let wHtml: string;
    if (row.shots + row.hits > 0) {
      const ttk = row.ttkN ? ` · TTK <b>${(row.ttkSum / row.ttkN).toFixed(2)} s</b> (best ${row.ttkBest.toFixed(2)})` : '';
      const head = row.hits ? ` · head ${Math.round((row.head / row.hits) * 100)}%` : '';
      wHtml = `<b>${name.toUpperCase()}</b> ${row.hits}/${row.shots} hits · <b>${Math.round(accuracy(row) * 100)}%</b>${head} · ${Math.round(row.damage)} dmg · ${row.kills} kills${ttk}`;
    } else wHtml = `<b>${name.toUpperCase()}</b> <span class="dim">no shots yet</span>`;
    if (this.weaponLine.dataset.last !== wHtml) {
      this.weaponLine.dataset.last = wHtml;
      this.weaponLine.innerHTML = wHtml;
    }
    const lh = pr.stats.lastHit;
    const lk = pr.stats.lastKill;
    const parts: string[] = [];
    if (lh) parts.push(`last hit <b>${Math.round(lh.damage)}</b>${lh.head ? ' HEAD' : ''} ${KILL_LABEL[lh.kind]} at ${lh.dist.toFixed(1)} m`);
    if (lk) parts.push(`last kill <b>${lk.ttk < 0.02 ? 'one hit' : `${lk.ttk.toFixed(2)} s`}</b> · ${lk.hits} hit${lk.hits === 1 ? '' : 's'} · ${KILL_LABEL[lk.kind]}${lk.head ? ' ◎' : ''}`);
    const lastHtml = parts.join(' &nbsp;·&nbsp; ');
    if (this.lastLine.dataset.last !== lastHtml) {
      this.lastLine.dataset.last = lastHtml;
      this.lastLine.innerHTML = lastHtml;
    }

    // Rangefinder: what's under the crosshair, and how far.
    if (me.alive) {
      const o = w.eye(me);
      const d = dirFromAngles(yaw, pitch);
      const hit = w.col.ray(o, d, 400);
      let t = hit ? hit.t : Infinity;
      let who = '';
      for (const q of w.players) {
        if (!q.alive || q.id === me.id) continue;
        const r1 = rayBox(o, d, headBox(q), t);
        if (r1 && r1.t < t) {
          t = r1.t;
          who = q.name;
        }
        const r2 = rayBox(o, d, torsoBox(q), t);
        if (r2 && r2.t < t) {
          t = r2.t;
          who = q.name;
        }
      }
      const rangeStr = Number.isFinite(t) ? `${t.toFixed(1)} m${who ? ` · ${who}` : ''}` : '';
      if (this.range.textContent !== rangeStr) this.range.textContent = rangeStr;
      this.range.classList.toggle('on-target', !!who);
    } else if (this.range.textContent !== '') this.range.textContent = '';

    if (this.toastT > 0) {
      this.toastT -= dt;
      if (this.toastT <= 0) this.toast.classList.remove('show');
    }
    this.updateNums(dt);
    this.updateFx(pr);
  }

  private updateNums(dt: number): void {
    if (!this.nums.length) return;
    // Use window dimensions instead of reading #view clientWidth/clientHeight (avoids forced reflow after DOM writes).
    const W = innerWidth;
    const H = innerHeight;
    let anyExpired = false;
    for (const n of this.nums) {
      n.age += dt;
      const life = n.victim < 0 ? 1.3 : 0.9;
      if (n.age > life) {
        n.el.remove();
        anyExpired = true;
        continue;
      }
      const v = this.v.set(n.pos.x, n.pos.y + n.age * 0.9, n.pos.z).project(this.camera);
      if (v.z > 1 || v.z < -1) {
        n.el.style.opacity = '0';
        continue;
      }
      n.el.style.opacity = String(Math.min(1, (life - n.age) / 0.35));
      n.el.style.transform = `translate(${(v.x * 0.5 + 0.5) * W + n.dx}px, ${(-v.y * 0.5 + 0.5) * H}px) translate(-50%, -50%) scale(${1 + Math.max(0, 0.15 - n.age) * 3})`;
    }
    if (anyExpired) this.nums = this.nums.filter((n) => n.age <= (n.victim < 0 ? 1.3 : 0.9));
  }

  private clearNums(): void {
    for (const n of this.nums) n.el.remove();
    this.nums = [];
  }

  // ----------------------------------------------------------- 3D dressing

  private label(text: string, color: string, pos: V3, scale = 1): void {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = 'rgba(10, 11, 14, 0.75)';
    ctx.fillRect(0, 0, 256, 96);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 256, 6);
    ctx.font = 'bold 54px "Arial Narrow", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 54);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, fog: false }));
    s.scale.set(2.4 * scale, 0.9 * scale, 1);
    s.position.set(pos.x, pos.y, pos.z);
    this.add(s);
  }

  private zone(b: Box, color: number, cp: number): void {
    const size = new THREE.Vector3(b.max.x - b.min.x, Math.min(3, b.max.y - Math.max(0, b.min.y)), b.max.z - b.min.z);
    const geo = new THREE.BoxGeometry(size.x, size.y, size.z);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide });
    const m = new THREE.Mesh(geo, mat);
    const y0 = Math.max(0, b.min.y + (b.min.y > 0 ? 0.5 : 0));
    m.position.set((b.min.x + b.max.x) / 2, y0 + size.y / 2, (b.min.z + b.max.z) / 2);
    this.add(m);
    const edge = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 });
    const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edge);
    lines.position.copy(m.position);
    this.add(lines);
    this.zoneMats.push({ cp, mat, edge });
  }

  private add(o: THREE.Object3D): void {
    this.scene.add(o);
    this.fx.push(o);
  }

  private clearFx(): void {
    for (const o of this.fx) {
      this.scene.remove(o);
      o.traverse((c) => {
        const m = c as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material & { map?: THREE.Texture };
        mat?.map?.dispose();
        mat?.dispose?.();
      });
    }
    this.fx = [];
    this.zoneMats = [];
    this.builtFor = null;
  }

  private buildFx(pr: Practice): void {
    this.clearFx();
    this.builtFor = pr;
    const def = pr.def;
    for (const m of def.markers) this.label(m.text, '#ffb347', m.pos);
    const c = def.course;
    this.zone(c.startZone, 0x52e08a, -1);
    this.label('START', '#52e08a', { x: (c.startZone.min.x + c.startZone.max.x) / 2, y: 3.6, z: c.startZone.min.z });
    c.checkpoints.forEach((cp, i) => {
      this.zone(cp.zone, 0xffb347, i);
      this.label(`${i + 1} ${cp.name.toUpperCase()}`, '#ffb347', { x: (cp.zone.min.x + cp.zone.max.x) / 2, y: Math.max(0, cp.zone.min.y) + 3.4, z: (cp.zone.min.z + cp.zone.max.z) / 2 }, 1.2);
    });
    this.zone(c.finish, 0xffffff, c.checkpoints.length);
    this.label('FINISH', '#ffffff', { x: (c.finish.min.x + c.finish.max.x) / 2, y: 3.6, z: (c.finish.min.z + c.finish.max.z) / 2 }, 1.3);
    // Signs over each station.
    this.label('TARGET LANES', '#ffb347', { x: 0, y: 5, z: def.lanes.line.z - 2 }, 2);
    this.label('KILL HOUSE', '#ffb347', { x: -28, y: 5, z: 0 }, 2);
    this.label('MOVEMENT COURSE', '#52e08a', { x: 39, y: 5.5, z: 36 }, 2);
    this.label('DUEL ARENA', '#ff6a5a', { x: 0, y: 9.5, z: -72 }, 2.4);
  }

  /** Light up the next checkpoint while a run is on. */
  private updateFx(pr: Practice): void {
    const c = pr.course;
    const on = pr.settings.drill === 'course';
    for (const z of this.zoneMats) {
      const done = c.phase === 'running' && z.cp >= 0 && z.cp < c.next;
      const next = c.phase === 'running' && z.cp === c.next;
      z.mat.opacity = !on ? 0.03 : next ? 0.2 + 0.08 * Math.sin(performance.now() / 150) : done ? 0.02 : 0.08;
      z.edge.opacity = !on ? 0.15 : done ? 0.15 : next ? 1 : 0.6;
    }
  }
}
