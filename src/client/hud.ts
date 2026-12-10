// DOM heads-up display. Damage reads as signal loss (static, tearing), not blood:
// you're an operator watching a remote frame's feed.

import { ROLES } from '../sim/roles.ts';
import { VEHICLES } from '../sim/vehicles.ts';
import { W, WEAPONS, CARBINE, PISTOL, BLADE, RULES, SMG, MORTAR, T, THROW, THROWABLES } from '../sim/weapons.ts';
import { TEAM_NAMES, type GameEvent, type KillWeapon, type Player, type World } from '../sim/world.ts';
import type { V3 } from '../sim/math.ts';
import { renderDebrief } from './debrief.ts';
import { baseLine, orders, progressLine, resultLines, roundLine, toBeatLine } from './objective.ts';
import { TEAM_COLORS } from './models.ts';

export const KILL_LABEL: Record<KillWeapon, string> = {
  carbine: 'PULSE',
  emp: 'EMP',
  scatter: 'SCATTER',
  slug: 'SLUG',
  hydra: 'HYDRA',
  fall: 'FELL',
  pistol: 'COIL',
  fan: 'FAN FIRE',
  blade: 'BLADE',
  lunge: 'LUNGE',
  spine: 'SPINE CUT',
  smg: 'FLECHETTE',
  ricochet: 'RICOCHET',
  rail: 'RAIL',
  mortar: 'MORTAR',
  sticky: 'STICKY',
  shard: 'SHARD',
  mine: 'TRIPMINE',
  sentry: 'SENTRY',
  turret: 'BASE TURRET',
  roadkill: 'ROADKILL',
  wreck: 'WRECK',
  apcgun: 'BASTION',
};

const PICKUP_LABEL: Record<string, string> = {
  health: '+25 INTEGRITY',
  armour: '+50 PLATING',
  plating: '+25 PLATING',
  shield: 'OVERSHIELD',
  hydra: 'HYDRA LAUNCHER',
  ammo: 'AMMO',
  rail: 'RAIL RIFLE',
  mortar: 'ARC MORTAR',
  shard: 'SHARD GRENADES',
  overload: 'OVERLOAD GRENADES',
  haze: 'HAZE CANISTERS',
  mine: 'TRIPMINES',
};

/** Alt throw (B) per throwable. */
const NADE_ALT = ['ROLL', 'ROLL', 'CHAFF', 'WIRE'];

const h = (tag: string, cls: string, parent: HTMLElement, html = ''): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  parent.appendChild(e);
  return e;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export class Hud {
  /** The player is on a controller: hints name pad buttons instead of keys. */
  pad = false;
  readonly root: HTMLElement;
  private hit: HTMLElement;
  private cross: HTMLElement;
  private scoreL: HTMLElement;
  private scoreR: HTMLElement;
  private timer: HTMLElement;
  private feed: HTMLElement;
  private hpNum: HTMLElement;
  private hpBar: HTMLElement;
  private arNum: HTMLElement;
  private arBar: HTMLElement;
  private shRow: HTMLElement;
  private shBar: HTMLElement;
  private wName: HTMLElement;
  private wAmmo: HTMLElement;
  private wAlt: HTMLElement;
  private slots: HTMLElement[] = [];
  private wNade: HTMLElement;
  private wAbility: HTMLElement;
  /** Vehicles: the ride prompt, or the bike's health and speed while riding. */
  private vPanel: HTMLElement;
  private blind: HTMLElement;
  private scope: HTMLElement;
  private center: HTMLElement;
  private toast: HTMLElement;
  private board: HTMLElement;
  private dmgArcs: HTMLElement;
  /** Attack/defend: objective panel under the top bar, and the objective marker. */
  private obj: HTMLElement;
  private objMarker: HTMLElement;
  /** World → screen (set by main.ts from the camera): x, y in CSS px, or null if behind. */
  project: ((p: V3) => { x: number; y: number } | null) | null = null;
  private noise: HTMLCanvasElement;
  private noiseCtx: CanvasRenderingContext2D;
  private noiseImg: ImageData;
  private hitT = 0;
  /** Directional damage arcs: they keep pointing at whoever hit you as you turn. */
  private arcs: { el: HTMLElement; from: number; x: number; z: number; t: number }[] = [];
  private toastT = 0;
  private hurtFlash = 0;
  private killedBy = '';
  private streak = 0;
  private lastKillT = -9;
  private multi = 0;

  constructor(parent: HTMLElement) {
    const root = h('div', 'hud hidden', parent);
    this.root = root;
    this.noise = document.createElement('canvas');
    this.noise.className = 'static';
    this.noise.width = 192;
    this.noise.height = 108;
    root.appendChild(this.noise);
    this.noiseCtx = this.noise.getContext('2d')!;
    this.noiseImg = this.noiseCtx.createImageData(192, 108);
    h('div', 'scanlines', root);
    // Rail Rifle optics, and the Overload white-out (over everything but the static).
    this.scope = h('div', 'scope', root);
    this.blind = h('div', 'blind', root);

    this.cross = h('div', 'crosshair', root);
    this.vPanel = h('div', 'vpanel', root);
    this.hit = h('div', 'hitmarker', root);
    this.dmgArcs = h('div', 'dmg-arcs', root);

    const top = h('div', 'topbar', root);
    this.scoreL = h('div', 'score union', top);
    this.timer = h('div', 'timer', top);
    this.scoreR = h('div', 'score company', top);
    this.obj = h('div', 'objective hidden', root);
    this.objMarker = h('div', 'obj-marker hidden', root);
    this.feed = h('div', 'killfeed', root);

    const vit = h('div', 'vitals', root);
    const row = (label: string, cls: string) => {
      const r = h('div', `vrow ${cls}`, vit);
      h('span', 'vlabel', r, label);
      const num = h('span', 'vnum', r);
      const bar = h('div', 'vbar', r);
      const fill = h('div', 'vfill', bar);
      return { r, num, fill };
    };
    const sh = row('SHIELD', 'shield');
    this.shRow = sh.r;
    this.shBar = sh.fill;
    const ar = row('PLATING', 'armour');
    this.arNum = ar.num;
    this.arBar = ar.fill;
    const hp = row('INTEGRITY', 'health');
    this.hpNum = hp.num;
    this.hpBar = hp.fill;

    const wp = h('div', 'weapon', root);
    this.wName = h('div', 'wname', wp);
    this.wAmmo = h('div', 'wammo', wp);
    this.wAlt = h('div', 'walt', wp);
    const slots = h('div', 'slots', wp);
    WEAPONS.forEach((w, i) => this.slots.push(h('div', 'slot', slots, `<b>${i + 1}</b> ${w.short}<i></i>`)));
    this.wNade = h('div', 'wnade', wp);
    this.wAbility = h('div', 'wability', wp);

    this.center = h('div', 'center-msg', root);
    this.toast = h('div', 'toast', root);
    this.board = h('div', 'scoreboard hidden', root);
  }

  show(on: boolean): void {
    this.root.classList.toggle('hidden', !on);
  }

  reset(): void {
    this.feed.innerHTML = '';
    this.streak = 0;
    this.killedBy = '';
    this.center.innerHTML = '';
    this.dmgArcs.innerHTML = '';
    this.arcs = [];
  }

  consume(events: GameEvent[], world: World, me: number): void {
    for (const e of events) {
      if (e.type === 'kill') {
        const k = e.killer >= 0 ? world.players[e.killer] : null;
        const v = world.players[e.victim];
        this.addFeed(k, v, e.weapon, e.head);
        if (e.victim === me) {
          this.killedBy = k && k.id !== me ? `${esc(k.name)} · ${KILL_LABEL[e.weapon]}${e.head ? ' · HEADSHOT' : ''}` : 'Self-inflicted';
          this.streak = 0;
        } else if (e.killer === me) {
          // Kill confirm: a bigger, longer marker than a hit.
          this.hitT = 0.4;
          this.hit.classList.add('kill');
          this.hit.classList.toggle('head', e.head);
          this.streak++;
          const now = world.time;
          this.multi = now - this.lastKillT < 3 ? this.multi + 1 : 1;
          this.lastKillT = now;
          // Streaks, multi-kills and headshots get the announcer (callouts.ts).
          this.flashToast(`LINK SEVERED: ${esc(v.name)}`, '');
        }
      } else if (e.type === 'hit') {
        if (e.attacker === me && e.victim !== me && !this.hit.classList.contains('kill')) {
          this.hitT = 0.15;
          this.hit.classList.toggle('head', e.head);
        }
        if (e.victim === me) {
          this.hurtFlash = Math.min(1, this.hurtFlash + e.damage / 60);
          if (e.attacker >= 0 && e.attacker !== me) this.addArc(world.players[e.attacker], e.damage);
        }
      } else if (e.type === 'pickup' && e.p === me) {
        this.flashToast(PICKUP_LABEL[e.kind], 'pickup');
      } else if (e.type === 'spawn' && e.p === me) {
        this.killedBy = '';
        this.dmgArcs.innerHTML = '';
        this.arcs = [];
      }
    }
  }

  private addFeed(k: Player | null, v: Player, weapon: KillWeapon, head: boolean): void {
    const name = (p: Player) => `<span style="color:${TEAM_COLORS[p.team].css}">${esc(p.name)}</span>`;
    const row = document.createElement('div');
    row.className = 'feedrow';
    row.dataset.killer = String(k ? k.id : -1);
    row.innerHTML =
      k && k !== v
        ? `${name(k)} <em>${KILL_LABEL[weapon]}${head ? ' ◎' : ''}</em> ${name(v)}`
        : weapon === 'turret'
          ? `<em>${KILL_LABEL.turret}${head ? ' ◎' : ''}</em> ${name(v)}`
          : `${name(v)} <em>${weapon === 'fall' ? 'FELL' : 'SELF'}</em>`;
    this.feed.prepend(row);
    while (this.feed.children.length > 6) this.feed.lastChild!.remove();
    setTimeout(() => row.classList.add('fade'), 5000);
    setTimeout(() => row.remove(), 6000);
  }

  private addArc(from: Player, damage: number): void {
    // One arc per attacker: a fresh hit refreshes it.
    let arc = this.arcs.find((a) => a.from === from.id);
    if (!arc) {
      const el = document.createElement('div');
      el.className = 'arc';
      this.dmgArcs.appendChild(el);
      arc = { el, from: from.id, x: 0, z: 0, t: 0 };
      this.arcs.push(arc);
    }
    arc.x = from.pos.x;
    arc.z = from.pos.z;
    arc.t = 1.1;
    arc.el.style.borderTopWidth = `${Math.round(4 + Math.min(1, damage / 50) * 6)}px`;
  }

  private updateArcs(world: World, me: Player | null, dt: number): void {
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.t -= dt;
      if (a.t <= 0 || !me) {
        a.el.remove();
        this.arcs.splice(i, 1);
        continue;
      }
      // Follow the attacker while they're alive (you know roughly where the shots come from).
      const src = world.players[a.from];
      if (src && src.alive) {
        a.x = src.pos.x;
        a.z = src.pos.z;
      }
      const rel = Math.atan2(-(a.x - me.pos.x), -(a.z - me.pos.z)) - me.yaw;
      a.el.style.transform = `translate(-50%,-50%) rotate(${-rel}rad)`;
      a.el.style.opacity = Math.min(1, a.t / 0.5).toFixed(2);
    }
  }

  private flashToast(msg: string, cls: string): void {
    this.toast.innerHTML = msg;
    this.toast.className = `toast show ${cls}`;
    this.toastT = 1.6;
  }

  update(world: World, me: Player | null, dt: number, scoreboard: boolean): void {
    // Top bar.
    const s = world.score;
    this.scoreL.innerHTML = `<span>${TEAM_NAMES[0]}</span><b>${s[0]}</b>`;
    this.scoreR.innerHTML = `<b>${s[1]}</b><span>${TEAM_NAMES[1]}</span>`;
    const t = Math.ceil(world.timeLeft());
    this.timer.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    this.timer.title = world.assault ? 'Attackers\' clock' : `First to ${world.settings.scoreLimit}`;
    this.updateObjective(world, me);

    this.hitT -= dt;
    this.hit.classList.toggle('show', this.hitT > 0);
    if (this.hitT <= 0) this.hit.classList.remove('kill');
    this.updateArcs(world, me, dt);
    this.toastT -= dt;
    if (this.toastT <= 0) this.toast.classList.remove('show');

    let staticLevel = 0;
    if (me) {
      this.root.classList.toggle('scrambled', me.scrambleT > 0);
      if (me.alive) {
        this.center.innerHTML = '';
        this.hpNum.textContent = String(Math.max(0, Math.ceil(me.health)));
        this.hpBar.style.width = `${Math.max(0, me.health)}%`;
        this.hpBar.parentElement!.parentElement!.classList.toggle('low', me.health <= 35);
        this.arNum.textContent = String(Math.ceil(me.armour));
        this.arBar.style.width = `${me.armour}%`;
        this.shRow.style.display = me.shield > 0 ? '' : 'none';
        this.shBar.style.width = `${me.shield}%`;
        const wd = WEAPONS[me.weapon];
        this.wName.textContent = wd.name.toUpperCase();
        this.wAmmo.textContent = me.weapon === W.Blade ? '∞' : me.weapon === W.Pistol ? `${me.ammo[W.Pistol]}/${PISTOL.mag}` : String(me.ammo[me.weapon]);
        if (me.weapon === W.Carbine) this.wAlt.textContent = me.empT > 0 ? `EMP ${me.empT.toFixed(1)}s` : me.ammo[W.Carbine] >= CARBINE.emp.cost ? 'EMP READY' : 'EMP —';
        else if (me.weapon === W.Scatter) this.wAlt.textContent = 'ALT: BREACH SLUG';
        else if (me.weapon === W.Pistol) this.wAlt.textContent = me.reloadT > 0 ? 'RELOADING…' : 'ALT: FAN FIRE · R RELOAD';
        else if (me.weapon === W.Blade) this.wAlt.textContent = me.lungeCd > 0 ? `LUNGE ${me.lungeCd.toFixed(1)}s` : 'ALT: LUNGE · BACKSTAB KILLS';
        else if (me.weapon === W.Smg)
          this.wAlt.textContent = me.ricochetT > 0 ? `RICOCHET ${me.ricochetT.toFixed(1)}s` : me.ricochetCd > 0 ? `RICOCHET ${me.ricochetCd.toFixed(1)}s` : me.ammo[W.Smg] >= SMG.ricochet.cost ? 'ALT: RICOCHET DARTS' : 'RICOCHET —';
        else if (me.weapon === W.Rail) {
          const n = Math.round(me.railCharge * 8);
          this.wAlt.textContent = me.railCharge > 0 ? `CHARGE ${'▮'.repeat(n)}${'▯'.repeat(8 - n)}${me.railCharge >= 1 ? ' FULL' : ''}` : this.pad ? 'HOLD RT TO CHARGE · LT OPTICS' : 'HOLD FIRE TO CHARGE · ALT/RMB OPTICS';
        } else if (me.weapon === W.Mortar) {
          const out = world.projectiles.some((pr) => pr.kind === 'sticky' && pr.owner === me.id);
          this.wAlt.textContent = out ? 'ALT: DETONATE STICKY' : me.ammo[W.Mortar] >= MORTAR.sticky.cost ? 'ALT: STICKY CHARGE' : 'STICKY —';
        } else this.wAlt.textContent = me.load > 0 ? `LOADED ${'▮'.repeat(me.load)}${'▯'.repeat(3 - me.load)}` : 'ALT: HOLD TO LOAD';
        // Throwable: kind, count, and the fuse while cooking.
        const [throwKey, altKey] = this.pad ? ['LB', '▼'] : ['G', 'B'];
        if (me.nade < 0 || me.nades <= 0) this.wNade.textContent = `${throwKey} —`;
        else {
          const t = THROWABLES[me.nade];
          const fuse = me.nade === T.Shard ? THROW.shard.fuse : me.nade === T.Overload ? THROW.overload.fuse : 0;
          const cook = me.cookT >= 0 && fuse > 0 ? ` · FUSE ${Math.max(0, fuse - me.cookT).toFixed(1)}s` : '';
          this.wNade.textContent = `${throwKey} ${t.short} ×${me.nades} · ${altKey} ${NADE_ALT[me.nade]}${cook}`;
          this.wNade.classList.toggle('cooking', me.cookT >= 0);
        }
        // Role ability (F).
        const role = world.settings.roles ? ROLES[me.role] : null;
        this.wAbility.style.display = role ? '' : 'none';
        if (role) {
          const name = role.abilityName.toUpperCase();
          const ready = me.abilityCd <= 0;
          this.wAbility.textContent =
            me.cloakT > 0 ? `CLOAKED ${me.cloakT.toFixed(1)}s · ${this.pad ? 'Y' : 'F'} DROP` : ready ? `${this.pad ? 'Y' : 'F'} ${name} READY` : `${name} ${Math.ceil(me.abilityCd)}s`;
          this.wAbility.classList.toggle('ready', ready || me.cloakT > 0);
        }
        this.root.classList.toggle('cloaked', me.cloakT > 0);
        // Vehicles: riding (health, speed, how to get off), or a free one in reach.
        const key = this.pad ? 'X' : 'E';
        const ride = me.vehicle >= 0 ? world.vehicleById(me.vehicle) : null;
        const near = ride ? null : world.vehicleInReach(me);
        const gunning = !!ride && me.seat === 1;
        this.root.classList.toggle('riding', !!ride && !gunning);
        this.root.classList.toggle('gunning', gunning);
        if (ride) {
          const T = VEHICLES[ride.kind];
          const hp = Math.max(0, ride.health / T.health);
          const bars = Math.round(hp * 10);
          const kmh = Math.round(Math.hypot(ride.vel.x, ride.vel.z) * 3.6);
          const fk = this.pad ? 'Y' : 'F';
          let extra = `${kmh} km/h`;
          if (gunning) {
            // The gun's heat: a bar that turns red, OVERHEAT while it cools off.
            const heat = Math.round(ride.heat * 10);
            extra = ride.overheated ? '<span class="vheat hot">OVERHEAT</span>' : `GUN <span class="vheat${ride.heat > 0.7 ? ' hot' : ''}">${'▮'.repeat(heat)}${'▯'.repeat(10 - heat)}</span>`;
          } else if (ride.deployed) extra = `<span class="vdep">DEPLOYED · SPAWN POINT</span> · <i>${fk}</i> PACK UP`;
          else if (T.deploys) extra += Math.hypot(ride.vel.x, ride.vel.z) < 1.5 ? ` · <i>${fk}</i> DEPLOY` : ' · STOP TO DEPLOY';
          this.vPanel.innerHTML = `<b>${T.name.toUpperCase()}${T.gun ? (gunning ? ' GUNNER' : ' DRIVER') : ''}</b> <span class="vhp${hp < 0.3 ? ' low' : ''}">${'▮'.repeat(bars)}${'▯'.repeat(10 - bars)}</span> ${extra} · <i>${key}</i> GET OFF`;
          this.vPanel.style.display = 'block';
        } else if (near) {
          const seat = world.freeSeat(near, me);
          const verb = near.kind === 'apc' ? (seat === 1 ? 'MAN THE GUN ON' : 'DRIVE') : 'RIDE';
          this.vPanel.innerHTML = `<i>${key}</i> ${verb} ${VEHICLES[near.kind].name.toUpperCase()}${near.team !== me.team && near.team >= 0 ? ' (ENEMY)' : ''}`;
          this.vPanel.style.display = 'block';
        } else this.vPanel.style.display = 'none';
        // Blade: the crosshair lights up in reach, red when the spine is exposed to a lunge.
        const inReach = me.weapon === W.Blade ? world.meleeTarget(me, BLADE.range) : null;
        const lungeAt = me.weapon === W.Blade && !inReach && me.lungeCd <= 0 ? world.meleeTarget(me, BLADE.lunge.range + BLADE.lunge.speed * BLADE.lunge.time) : null;
        const tgt = inReach ?? lungeAt;
        this.cross.classList.toggle('reach', !!tgt);
        this.cross.classList.toggle('ads', me.ads > 0.5);
        this.cross.classList.toggle('spine', !!tgt && me.lungeCd <= 0 && world.behind(me, tgt));
        this.slots.forEach((el, i) => {
          el.classList.toggle('active', i === me.weapon);
          el.classList.toggle('none', !me.has[i]);
          el.querySelector('i')!.textContent = me.has[i] && i !== W.Blade ? String(me.ammo[i]) : '';
        });
        if (me.health < 40) staticLevel += ((40 - me.health) / 40) * 0.28;
        if (me.scrambleT > 0) staticLevel += 0.45;
        // Overload: optics white out, then fill with static; the HUD drops out while it's bad.
        this.blind.style.opacity = String(Math.min(1, me.blindT / 1.2));
        this.root.classList.toggle('blinded', me.blindT > 0.5);
        if (me.blindT > 0) staticLevel += Math.min(0.5, me.blindT * 0.3);
        this.scope.style.opacity = me.weapon === W.Rail ? String(Math.max(0, me.ads * 2 - 1)) : '0';
        this.root.classList.remove('dead');
      } else if (world.assault?.phase === 'intermission' || (world.assault && world.over)) {
        // Between rounds: the swap, not a death.
        this.root.classList.remove('dead');
        const a = world.assault;
        const last = a.results[a.results.length - 1];
        this.center.innerHTML = world.over
          ? ''
          : `<div class="round-over">ROUND ${a.round + 1} OVER</div><div class="by">${last ? roundLine(a, last) : ''}</div><div class="retether">SIDES SWAP · RE-TETHERING IN ${Math.max(0, a.phaseEnd - world.time).toFixed(0)}</div>`;
      } else {
        this.root.classList.add('dead');
        const left = Math.max(0, me.respawnAt - world.time);
        // Roles: pick the next frame's role with 1-4 while down.
        const pickRole = world.settings.roles
          ? `<div class="rolepick">${ROLES.map((r, i) => `<span class="${me.nextRole === i ? 'on' : ''}">${this.pad ? '' : `<b>${i + 1}</b> `}${r.name.toUpperCase()}</span>`).join('')}${this.pad ? '<span class="pad-hint"><b>◀ ▶</b> ROLE</span>' : ''}</div>`
          : '';
        this.center.innerHTML = `<div class="severed">LINK SEVERED</div><div class="by">${this.killedBy}</div><div class="retether">RE-TETHERING… ${left.toFixed(1)}</div>${pickRole}`;
        this.root.classList.remove('cloaked');
        staticLevel += 0.25 + 0.4 * Math.max(0, left / RULES.respawnTime - 0.5);
      }
    }
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 2.2);
    staticLevel += this.hurtFlash * 0.35;
    this.drawStatic(Math.min(0.9, staticLevel));

    this.board.classList.toggle('hidden', !(scoreboard || world.over));
    if (scoreboard || world.over) this.drawBoard(world, me);
  }

  /** Attack/defend: the round, the orders, the objective's state, the target to beat, and its marker. */
  private updateObjective(world: World, me: Player | null): void {
    const a = world.assault;
    const on = !!a && !world.over && a.phase === 'play';
    this.obj.classList.toggle('hidden', !on);
    this.root.classList.toggle('obj-on', on);
    if (!a || !on) {
      this.objMarker.classList.add('hidden');
      return;
    }
    const viewer = me ? me.team : -1;
    const pr = progressLine(a);
    const n = a.def.stages.length;
    const beat = toBeatLine(a);
    let html =
      `<div class="obj-top">ROUND ${a.round + 1}/2 · STAGE ${Math.min(a.stage + 1, n)}/${n} · ${a.stageDef.name.toUpperCase()}${beat ? ` · <span class="beat">${beat}</span>` : ''}</div>` +
      `<div class="obj-orders t${viewer < 0 ? a.attackers : viewer}">${orders(a, viewer)}</div>` +
      `<div class="obj-bar ${pr.state}"><i style="width:${(pr.value * 100).toFixed(1)}%"></i><span>${pr.label}</span></div>`;
    const base = baseLine(a, viewer);
    if (base) html += `<div class="obj-base">${base}</div>`;
    if (this.obj.innerHTML !== html) this.obj.innerHTML = html;
    this.obj.classList.toggle('attack', viewer >= 0 && a.isAttacker(viewer));
    this.obj.classList.toggle('defend', viewer >= 0 && !a.isAttacker(viewer));
    // Marker over the objective (through walls), with the distance.
    const o = a.objective;
    const b = o.box;
    const at = { x: (b.min.x + b.max.x) / 2, y: b.max.y + 1.2, z: (b.min.z + b.max.z) / 2 };
    const sp = a.phase === 'play' && this.project ? this.project(at) : null;
    this.objMarker.classList.toggle('hidden', !sp);
    if (sp) {
      const d = me ? Math.round(Math.hypot(me.pos.x - at.x, me.pos.z - at.z)) : -1;
      this.objMarker.style.transform = `translate(${sp.x.toFixed(0)}px, ${sp.y.toFixed(0)}px)`;
      const label = `${o.kind === 'generator' ? 'GEN' : 'CONSOLE'}${d >= 0 ? ` ${d} m` : ''}`;
      if (this.objMarker.textContent !== label) this.objMarker.textContent = label;
      this.objMarker.classList.toggle('attack', viewer >= 0 && a.isAttacker(viewer));
      this.objMarker.classList.toggle('alert', pr.state === 'hacking' || pr.state === 'contested' || pr.state === 'resecuring' || (o.kind === 'generator' && world.time - a.genHitT < 1));
    }
  }

  private drawStatic(level: number): void {
    this.noise.style.opacity = level.toFixed(3);
    if (level < 0.01) return;
    const d = this.noiseImg.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.random() * 255;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    this.noiseCtx.putImageData(this.noiseImg, 0, 0);
    // Tearing bands.
    if (level > 0.2) {
      const y = Math.random() * 108;
      this.noiseCtx.fillStyle = 'rgba(255,255,255,0.6)';
      this.noiseCtx.fillRect(0, y, 192, 1 + Math.random() * 3);
    }
  }

  private drawBoard(world: World, me: Player | null): void {
    if (world.over) return renderDebrief(this.board, world, me, document.body.classList.contains('watching'));
    const team = (t: number) => {
      const rows = world.players
        .filter((p) => p.team === t)
        .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
        .map((p) => `<tr class="${me && p.id === me.id ? 'me' : ''}"><td>${esc(p.name)}${p.bot ? '' : ' ★'}${world.settings.roles ? ` <i class="role">${p.loadout === 1 && ROLES[p.role]?.alt ? 'MRK' : (ROLES[p.role]?.name.slice(0, 3).toUpperCase() ?? '')}</i>` : ''}</td><td>${p.kills}</td><td>${p.deaths}</td></tr>`)
        .join('');
      return `<div class="team t${t}"><h3><span>${TEAM_NAMES[t]}</span><b>${world.score[t]}</b></h3><table><tr><th>Operator</th><th>K</th><th>D</th></tr>${rows}</table></div>`;
    };
    let head = '';
    if (world.over) {
      const wn = world.winner;
      const mine = me ? me.team : -1;
      head = `<div class="result">${wn < 0 ? 'DRAW' : wn === mine ? 'VICTORY' : mine >= 0 ? 'DEFEAT' : `${TEAM_NAMES[wn]} WINS`}</div>`;
    }
    const rounds = resultLines(world);
    const ad = world.assault ? `<div class="rounds">${[...rounds, world.assault.round === 1 && !world.over ? toBeatLine(world.assault) : ''].filter(Boolean).map((l) => `<div>${l}</div>`).join('')}</div>` : '';
    this.board.innerHTML = `${head}${ad}<div class="teams">${team(0)}${team(1)}</div>${world.over ? '<div class="hint"><span class="kb">Press <b>Enter</b> to play again · <b>Esc</b> for menu</span><span class="gp">Press <b>A</b> to play again · <b>B</b> for menu</span></div>' : ''}`;
  }
}
