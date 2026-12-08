// The announcer and the radio: big centred callouts for the viewed frame's feats
// (streaks, multi-kills, OPTICS POPPED...), match-wide banners (sprees, lead
// changes, final minute), kill-feed tags, bot radio chatter, the killcam card
// ("the dead frame's last camera feed") and the boot-up sequence on re-tether.
// Reads sim events and state only. Works the same for a human and in watch mode.

import { MULTI_WINDOW } from '../sim/feats.ts';
import { callName } from '../sim/radio.ts';
import { objectiveNoun, roundLine, toBeatLine } from './objective.ts';
import { TEAM_NAMES, type GameEvent, type Player, type World } from '../sim/world.ts';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const who = (p: Player) => `<b class="t${p.team}">${esc(p.name)}</b>`;

const MULTI = ['', '', 'DOUBLE SEVER', 'MULTI SEVER', 'MEGA SEVER', 'ULTRA SEVER', 'MONSTER SEVER'];
const multiName = (n: number) => MULTI[Math.min(n, MULTI.length - 1)];
const SPREE = ['KILLING SPREE', 'RAMPAGE', 'DOMINATING', 'UNSTOPPABLE', 'GODLIKE'];
const spreeName = (n: number) => SPREE[Math.min(SPREE.length, Math.max(1, Math.floor(n / 5))) - 1];
/** Spree subtitles in each faction's voice: [Union, Company]. */
const SPREE_SUB = [
  ['double shift', 'hazard pay earned', "the whole crew's watching", "they'll write songs about this", 'patron saint of Local 9'],
  ['quota exceeded', 'performance review: outstanding', 'promoted to middle management', 'the board has noticed you', 'employee of the century'],
];
const spreeSub = (team: number, n: number) => SPREE_SUB[team][Math.min(5, Math.max(1, Math.floor(n / 5))) - 1];

/** Weapon names for the killcam and debrief (unknown kinds fall back to their id). */
export function weaponLabel(kind: string): string {
  const known: Record<string, string> = {
    carbine: 'Pulse Carbine',
    emp: 'EMP charge',
    scatter: 'Scatter Cannon',
    slug: 'Breach slug',
    hydra: 'Hydra Launcher',
    fall: 'Gravity',
    pistol: 'Coil Pistol',
    fan: 'Coil Pistol fan fire',
    blade: 'Arc Blade',
    lunge: 'Arc Blade lunge',
    spine: 'Arc Blade · uplink spine',
    smg: 'Flechette SMG',
    ricochet: 'Flechette SMG · ricochet',
    rail: 'Rail Rifle',
    mortar: 'Arc Mortar',
    sticky: 'Arc Mortar · sticky charge',
    shard: 'Shard Grenade',
    mine: 'Tripmine',
  };
  return known[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}

type FeatEvent = Extract<GameEvent, { type: 'feat' }>;

/** Bigger number = bigger moment: the headline when several land at once. */
function weight(f: FeatEvent): number {
  switch (f.feat) {
    case 'spree':
      return 60 + f.n;
    case 'endSpree':
      return 55;
    case 'multi':
      return f.n >= 3 ? 50 + f.n : 30;
    case 'firstBlood':
      return 40;
    case 'spine':
      return 35;
    case 'payback':
      return 25;
    case 'gravity':
      return 20;
    case 'headshot':
      return 15;
  }
}

/** Headline and subtitle for a feat by `p`. */
function featText(w: World, p: Player, f: FeatEvent): [string, string] {
  const other = f.other >= 0 ? w.players[f.other] : null;
  switch (f.feat) {
    case 'spree':
      return [spreeName(f.n), `${f.n} links severed · ${spreeSub(p.team, f.n)}`];
    case 'endSpree':
      return ['LOCKOUT / TAGOUT', `ended ${other ? esc(callName(other, p)) : 'a'}'s ${f.n}-link spree`];
    case 'multi':
      return [multiName(f.n), `${f.n} links in ${MULTI_WINDOW} seconds`];
    case 'firstBlood':
      return ['FIRST OIL', 'first link severed this shift'];
    case 'payback':
      return ['PAYBACK', `grievance settled with ${other ? esc(callName(other, p)) : 'them'}`];
    case 'gravity':
      return ['GRAVITY ASSIST', 'off the edge'];
    case 'spine':
      return ['SPINE CUT', 'uplink severed from behind'];
    case 'headshot':
      return ['OPTICS POPPED', 'sensor package destroyed'];
  }
}

const FEED_TAG: Record<FeatEvent['feat'], (f: FeatEvent) => string> = {
  spree: (f) => `SPREE ${f.n}`,
  endSpree: () => 'LOCKOUT',
  multi: (f) => `×${f.n}`,
  firstBlood: () => 'FIRST OIL',
  payback: () => 'PAYBACK',
  gravity: () => '',
  spine: () => '',
  headshot: () => '',
};

/** 0..1: how close the match is to its end (drives the tension drone and timer). */
export function tension(w: World): number {
  if (w.over) return 0;
  const a = w.assault;
  if (a) {
    // Attack/defend: the attackers' clock, a hack well under way, a generator nearly down.
    if (a.phase !== 'play') return 0;
    let t = 0;
    const left = w.timeLeft();
    if (left < 60) t = 0.45 + 0.55 * (1 - left / 60);
    if (a.objective.kind === 'console' && a.hack > 0.4) t = Math.max(t, 0.3 + 0.6 * a.hack);
    if (a.objective.kind === 'generator') t = Math.max(t, 0.7 * (1 - a.genHealth / Math.max(1, a.genMax)) - 0.1);
    return Math.min(1, t);
  }
  let t = 0;
  const left = w.timeLeft();
  if (w.settings.timeLimit >= 120 && left < 60) t = 0.45 + 0.55 * (1 - left / 60);
  const lim = w.settings.scoreLimit;
  const top = Math.max(w.score[0], w.score[1]);
  if (lim >= 15 && top >= lim - 5) t = Math.max(t, 0.4 + 0.12 * (top - (lim - 5)));
  return Math.min(1, t);
}

/** Security-camera style timestamp of match time. */
const stamp = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;

interface Killcam {
  killer: Player;
  weapon: string;
  head: boolean;
  health: number;
  armour: number;
  shield: number;
  dist: number;
  times: number;
}

export class Callouts {
  private root: HTMLElement;
  private hud: HTMLElement;
  private callout: HTMLElement;
  private banner: HTMLElement;
  private radio: HTMLElement;
  private killcam: HTMLElement;
  private calloutT = 0;
  private bannerT = 0;
  private banners: string[] = [];
  private kc: Killcam | null = null;
  private kcFor = -1;
  /** Who severed the viewed frame's link, and how often (nemesis). */
  private killedBy = new Map<string, number>();

  constructor(hud: HTMLElement) {
    this.hud = hud;
    this.root = document.createElement('div');
    this.root.className = 'callouts';
    hud.appendChild(this.root);
    const el = (cls: string) => {
      const e = document.createElement('div');
      e.className = cls;
      this.root.appendChild(e);
      return e;
    };
    this.radio = el('radio');
    this.banner = el('banner');
    this.callout = el('callout');
    this.killcam = el('killcam');
  }

  reset(): void {
    this.radio.innerHTML = '';
    this.callout.className = 'callout';
    this.banner.className = 'banner';
    this.banners = [];
    this.kc = null;
    this.kcFor = -1;
    this.killcam.className = 'killcam';
    this.killedBy.clear();
    this.root.querySelector('.boot')?.remove();
  }

  /**
   * One tick's events. `viewId` = the frame being followed (-1 none);
   * `eyes` = seeing through its optics (boot-up sequence on re-tether).
   */
  consume(events: GameEvent[], w: World, viewId: number, eyes: boolean): void {
    const mine: FeatEvent[] = [];
    for (const e of events) {
      if (e.type === 'feat') {
        if (e.p === viewId) mine.push(e);
        else this.othersFeat(w, e, viewId);
        this.tagFeed(e);
      } else if (e.type === 'announce') {
        this.announce(w, e);
      } else if (e.type === 'assault') {
        this.assault(w, e, viewId);
      } else if (e.type === 'radio') {
        this.addRadio(w, w.players[e.p], e.text);
      } else if (e.type === 'kill' && e.victim === viewId && e.killer >= 0 && e.killer !== e.victim) {
        const k = w.players[e.killer];
        const v = w.players[e.victim];
        const key = `${viewId}:${k.id}`;
        const times = (this.killedBy.get(key) ?? 0) + 1;
        this.killedBy.set(key, times);
        this.kc = {
          killer: k,
          weapon: e.weapon,
          head: e.head,
          health: Math.max(0, Math.ceil(k.health)),
          armour: Math.ceil(k.armour),
          shield: Math.ceil(k.shield),
          dist: Math.hypot(k.pos.x - v.pos.x, k.pos.y - v.pos.y, k.pos.z - v.pos.z),
          times,
        };
        this.kcFor = viewId;
        this.showKillcam(w);
      } else if (e.type === 'spawn' && e.p === viewId) {
        this.kc = null;
        this.killcam.className = 'killcam';
        if (eyes) this.boot(w.players[e.p]);
      }
    }
    if (mine.length) this.showMine(w, w.players[viewId], mine);
  }

  update(w: World, viewId: number, dt: number): void {
    this.calloutT -= dt;
    if (this.calloutT <= 0) this.callout.classList.remove('show');
    this.bannerT -= dt;
    if (this.bannerT <= 0) {
      const next = this.banners.shift();
      if (next) {
        this.banner.innerHTML = next;
        this.banner.className = 'banner';
        void this.banner.offsetWidth; // restart the animation
        this.banner.className = 'banner show';
        this.bannerT = 2.6;
      } else this.banner.classList.remove('show');
    }
    if (this.kc && (viewId !== this.kcFor || w.players[viewId]?.alive)) {
      this.kc = null;
      this.killcam.className = 'killcam';
    }
    this.hud.classList.toggle('tense', tension(w) > 0.3);
    // Debrief time: the announcer steps aside, the radio moves below the report.
    this.root.classList.toggle('over', w.over);
  }

  // -------------------------------------------------------------- callouts

  private showMine(w: World, p: Player, feats: FeatEvent[]): void {
    feats.sort((a, b) => weight(b) - weight(a));
    const [title, sub] = featText(w, p, feats[0]);
    const chips = feats
      .slice(1)
      .map((f) => `<span>${featText(w, p, f)[0]}</span>`)
      .join('');
    const tier = weight(feats[0]) >= 50 ? 'huge' : weight(feats[0]) >= 25 ? 'big' : '';
    this.callout.innerHTML = `<div class="co-title" data-text="${title}">${title}</div><div class="co-sub">${sub}</div>${chips ? `<div class="co-chips">${chips}</div>` : ''}`;
    this.callout.className = `callout ${tier}`;
    void this.callout.offsetWidth;
    this.callout.className = `callout show ${tier}`;
    this.calloutT = tier === 'huge' ? 2.6 : 1.9;
  }

  private othersFeat(w: World, f: FeatEvent, viewId: number): void {
    const p = w.players[f.p];
    const o = f.other >= 0 ? w.players[f.other] : null;
    if (f.feat === 'spree') this.queueBanner(`${who(p)} · ${spreeName(f.n)} <i>${f.n}</i>`);
    else if (f.feat === 'endSpree' && o) this.queueBanner(`${who(p)} ended ${who(o)}'s spree · LOCKOUT / TAGOUT`);
    else if (f.feat === 'firstBlood') this.queueBanner(`FIRST OIL · ${who(p)}`);
    else if (f.feat === 'multi' && f.n >= 3) this.queueBanner(`${who(p)} · ${multiName(f.n)}`);
    else if (f.feat === 'payback' && f.other === viewId) this.queueBanner(`${who(p)} settled the score`);
  }

  private announce(w: World, e: Extract<GameEvent, { type: 'announce' }>): void {
    const team = e.team >= 0 ? `<b class="t${e.team}">${TEAM_NAMES[e.team].toUpperCase()}</b>` : '';
    const score = `<i>${w.score[0]}–${w.score[1]}</i>`;
    if (e.what === 'lead') this.queueBanner(`${team} TAKES THE LEAD ${score}`, true);
    else if (e.what === 'finalMinute') this.queueBanner('FINAL MINUTE', true);
    else if (e.what === 'nearLimit') this.queueBanner(`${team} · ${e.n} TO WIN`);
    else if (e.what === 'matchPoint') this.queueBanner(`MATCH POINT · ${team}`, true);
  }

  private hackBannerT = -99;
  private gateBannerT = -99;
  /** Attack/defend banners, worded for the viewer's side (attackers by default when spectating). */
  private assault(w: World, e: Extract<GameEvent, { type: 'assault' }>, viewId: number): void {
    const a = w.assault;
    if (!a) return;
    const viewer = w.players[viewId]?.team ?? -1;
    const attacking = viewer < 0 || viewer === e.team;
    const atk = `<b class="t${e.team}">${TEAM_NAMES[e.team].toUpperCase()}</b>`;
    const def = `<b class="t${1 - e.team}">${TEAM_NAMES[1 - e.team].toUpperCase()}</b>`;
    const stages = a.def.stages;
    switch (e.what) {
      case 'roundStart': {
        const beat = toBeatLine(a);
        this.queueBanner(`ROUND ${a.round + 1} · ${atk} ATTACK${beat ? ` · <i>${beat}</i>` : ''}`, true);
        break;
      }
      case 'genAttacked':
        if (!attacking) this.queueBanner(`${objectiveNoun(a)} UNDER ATTACK`);
        break;
      case 'objectiveDown': {
        const name = stages[Math.min(e.stage, stages.length - 1)].objective.name.toUpperCase();
        const what = stages[Math.min(e.stage, stages.length - 1)].objective.kind === 'generator' ? 'DESTROYED' : 'HACKED';
        this.queueBanner(`${name} ${what} · ${atk}`, true);
        break;
      }
      case 'gateOpen':
        if (w.time - this.gateBannerT > 2) {
          this.gateBannerT = w.time;
          this.queueBanner(attacking ? 'SHIELDS DOWN · PUSH IN' : 'SHIELDS DOWN · FALL BACK');
        }
        break;
      case 'stage':
        this.queueBanner(`STAGE ${e.stage + 1} · ${stages[e.stage].name.toUpperCase()} · ${attacking ? 'ATTACK' : 'DEFEND'} THE ${objectiveNoun(a).toUpperCase()}`);
        break;
      case 'hackStart':
        if (w.time - this.hackBannerT > 6) {
          this.hackBannerT = w.time;
          this.queueBanner(attacking ? `${atk} HACKING THE ${objectiveNoun(a)}` : `${objectiveNoun(a)} BEING HACKED · ${def} STOP IT`, !attacking);
        }
        break;
      case 'hackStop':
        break;
      case 'hacked':
        this.queueBanner(attacking ? `${objectiveNoun(a)} HACKED · HOLD THE ZONE` : `${objectiveNoun(a)} HACKED · ${def} RESECURE IT`, true);
        break;
      case 'resecured':
        this.queueBanner(`${objectiveNoun(a)} RESECURED · ${def}`, true);
        break;
      case 'sysDown': {
        const s = a.systems[e.sys];
        // A relay that takes the power with it gets the power banner instead.
        if (s?.kind === 'relay' && !a.powered) break;
        if (s) this.queueBanner(`${s.name.toUpperCase()} DESTROYED${s.kind === 'tube' && !a.systems.some((x) => x.kind === 'tube' && a.systemActive(x)) && a.systems.some((x) => x.kind === 'tube' && x.stages.includes(a.stage)) ? ' · DEFENDERS FALL BACK' : ''}`);
        break;
      }
      case 'sysUp': {
        const s = a.systems[e.sys];
        if (s && !attacking && !(s.kind === 'relay' && a.powered)) this.queueBanner(`${s.name.toUpperCase()} BACK ONLINE`);
        break;
      }
      case 'powerDown':
        this.queueBanner(`BASE POWER CUT · ${atk}`, true);
        break;
      case 'powerUp':
        this.queueBanner(`BASE POWER RESTORED · ${def}`, true);
        break;
      case 'roundEnd': {
        const r = a.results[a.results.length - 1];
        if (r) this.queueBanner(`ROUND ${a.results.length} OVER · ${roundLine(a, r)}`, true);
        break;
      }
    }
  }

  private queueBanner(html: string, urgent = false): void {
    if (urgent) this.banners.unshift(html);
    else this.banners.push(html);
    if (this.banners.length > 3) this.banners.length = 3;
    if (urgent) this.bannerT = Math.min(this.bannerT, 0.6);
  }

  private tagFeed(f: FeatEvent): void {
    const tag = FEED_TAG[f.feat](f);
    if (!tag) return;
    const row = this.hud.querySelector<HTMLElement>(`.killfeed .feedrow[data-killer="${f.p}"]`);
    if (!row) return;
    const s = document.createElement('span');
    s.className = `feedtag ${f.feat}`;
    s.textContent = tag;
    row.appendChild(s);
  }

  // ----------------------------------------------------------------- radio

  private addRadio(w: World, p: Player, text: string): void {
    const row = document.createElement('div');
    row.className = `rrow t${p.team}`;
    row.innerHTML = `<span class="ch">${p.team === 0 ? 'L9' : 'CO'}</span>${who(p)} <span class="rt">${esc(text)}</span>`;
    this.radio.appendChild(row);
    while (this.radio.children.length > 4) this.radio.firstElementChild!.remove();
    setTimeout(() => row.classList.add('fade'), 7500);
    setTimeout(() => row.remove(), 8500);
    void w;
  }

  // --------------------------------------------------------------- killcam

  private showKillcam(w: World): void {
    const k = this.kc!;
    const v = w.players[this.kcFor];
    const bar = (val: number, cls: string, label: string) =>
      `<div class="kc-bar ${cls}"><span>${label}</span><div><i style="width:${Math.min(100, val)}%"></i></div><b>${val}</b></div>`;
    const nemesis = k.times >= 3 ? `<span class="kc-nem">NEMESIS · ${k.times}×</span>` : k.times === 2 ? `<span class="kc-nem">AGAIN</span>` : '';
    const streak = w.stats.of(k.killer.id).streak;
    this.killcam.innerHTML = `
      <div class="kc-head"><span class="rec">●</span> LAST FEED · ${v.bot ? esc(v.name.toUpperCase()) : 'YOUR FRAME'} <span class="kc-t">${stamp(w.time)}</span></div>
      <div class="kc-who">${who(k.killer)} <em>${weaponLabel(k.weapon)}</em>${k.head ? ' <span class="kc-op">OPTICS POPPED</span>' : ''}${nemesis}</div>
      ${bar(k.health, 'hp', 'INTEGRITY')}${bar(k.armour, 'ar', 'PLATING')}${k.shield > 0 ? bar(k.shield, 'sh', 'SHIELD') : ''}
      <div class="kc-foot">${Math.round(k.dist)} m${streak >= 2 ? ` · on a ${streak}-link streak` : ''}</div>`;
    this.killcam.className = 'killcam';
    void this.killcam.offsetWidth;
    this.killcam.className = 'killcam show';
  }

  // ------------------------------------------------------------------ boot

  private boot(p: Player): void {
    this.root.querySelector('.boot')?.remove();
    const b = document.createElement('div');
    b.className = 'boot';
    const lines = [
      'TETHER UPLINK ........ OK',
      'OPTICS ............. ONLINE',
      'ACTUATORS / HYDRAULICS .. OK',
      `FRAME ${esc(p.name.toUpperCase())} · ${TEAM_NAMES[p.team].toUpperCase()} · ARMED`,
    ];
    b.innerHTML = `<div class="boot-lines">${lines.map((l, i) => `<div style="animation-delay:${0.06 + i * 0.09}s">${l}</div>`).join('')}</div>`;
    this.root.appendChild(b);
    setTimeout(() => b.remove(), 1300);
  }
}
