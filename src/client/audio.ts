// Synthesised sound effects (Web Audio, no files): positional by distance and
// stereo pan relative to the listener.

import { W } from '../sim/weapons.ts';
import type { FeatKind } from '../sim/feats.ts';
import type { GameEvent, World } from '../sim/world.ts';

export class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  volume = 0.7;
  listener = { x: 0, y: 0, z: 0, yaw: 0 };

  /** Must be called from a user gesture. */
  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.value = v;
  }

  /** Output node for a sound at a position (or the listener's head if none). */
  private out(pos: { x: number; y: number; z: number } | null, gain: number): AudioNode | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    let level = gain;
    let panVal = 0;
    let panned = false;
    if (pos) {
      const dx = pos.x - this.listener.x;
      const dz = pos.z - this.listener.z;
      const d = Math.hypot(dx, pos.y - this.listener.y, dz);
      level *= 1 / (1 + d / 9);
      if (level < 0.01) return null;
      if (d > 0.5) {
        // Right vector of the listener: (cos yaw, -sin yaw).
        const rx = Math.cos(this.listener.yaw);
        const rz = -Math.sin(this.listener.yaw);
        panVal = Math.max(-0.85, Math.min(0.85, (dx * rx + dz * rz) / d));
        panned = true;
      }
    } else if (level < 0.01) return null;
    const g = ctx.createGain();
    g.gain.value = level;
    if (panned) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = panVal;
      g.connect(pan).connect(this.master);
    } else {
      g.connect(this.master);
    }
    return g;
  }

  private tone(dest: AudioNode, type: OscillatorType, f0: number, f1: number, dur: number, vol = 1, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(dest);
    o.onended = () => {
      o.disconnect();
      g.disconnect();
    };
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private hiss(dest: AudioNode, filter: BiquadFilterType, f0: number, f1: number, dur: number, vol = 1, q = 0.7, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(dest);
    s.onended = () => {
      s.disconnect();
      f.disconnect();
      g.disconnect();
    };
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  private objHitT = -1;
  private gateT = -9;

  consume(events: GameEvent[], world: World, me: number): void {
    if (!this.ctx) return;
    // The viewed frame's biggest feat this tick gets the announcer sting.
    let feat: { feat: FeatKind; n: number; rank: number } | null = null;
    for (const e of events) {
      switch (e.type) {
        case 'feat': {
          if (e.p === me) {
            const rank = FEAT_RANK[e.feat] + (e.feat === 'multi' ? e.n * 0.1 : 0);
            if (!feat || rank > feat.rank) feat = { feat: e.feat, n: e.n, rank };
          } else if (e.feat === 'spree' || e.feat === 'endSpree' || e.feat === 'firstBlood' || (e.feat === 'multi' && e.n >= 3)) {
            this.chime(false, 0.18);
          }
          break;
        }
        case 'announce':
          this.chime(e.what !== 'nearLimit', e.what === 'lead' ? 0.3 : 0.4);
          break;
        case 'radio':
          this.squelch();
          break;
        case 'fire': {
          const p = world.players[e.p];
          const o = this.out(e.p === me ? null : p.pos, e.p === me ? 0.5 : 0.6);
          if (!o) break;
          if (e.weapon === W.Pistol) {
            // Coil Pistol: a magnetic snap with a rising coil whine; fan fire is a quicker, rougher crack.
            this.tone(o, 'sawtooth', e.alt ? 900 : 700, e.alt ? 300 : 180, e.alt ? 0.06 : 0.09, 0.35);
            this.tone(o, 'sine', 1800, 4200, e.alt ? 0.04 : 0.07, 0.25);
            this.hiss(o, 'highpass', 4500, 2500, e.alt ? 0.04 : 0.06, 0.45);
          } else if (e.weapon === W.Blade) {
            // Arc Blade: an energy whoosh; the lunge is longer with a charged hum under it.
            this.hiss(o, 'bandpass', e.alt ? 500 : 900, e.alt ? 2600 : 3200, e.alt ? 0.3 : 0.16, e.alt ? 0.9 : 0.7, 2.5);
            this.tone(o, 'sawtooth', e.alt ? 110 : 160, e.alt ? 220 : 120, e.alt ? 0.3 : 0.14, 0.2);
          } else if (e.weapon === W.Carbine && !e.alt) {
            this.tone(o, 'square', 1100, 260, 0.07, 0.25);
            this.hiss(o, 'highpass', 3000, 2000, 0.05, 0.3);
          } else if (e.weapon === W.Carbine) {
            this.tone(o, 'sine', 180, 700, 0.25, 0.6);
            this.hiss(o, 'bandpass', 800, 3000, 0.2, 0.4, 2);
          } else if (e.weapon === W.Scatter && !e.alt) {
            this.hiss(o, 'lowpass', 3500, 400, 0.32, 1.1);
            this.tone(o, 'sine', 120, 45, 0.25, 0.9);
          } else if (e.weapon === W.Scatter) {
            this.hiss(o, 'lowpass', 5000, 300, 0.45, 1.2);
            this.tone(o, 'sawtooth', 160, 40, 0.35, 0.7);
          } else if (e.weapon === W.Smg && !e.alt) {
            // Flechette SMG: a light dry tick.
            this.tone(o, 'square', 1600, 700, 0.035, 0.16);
            this.hiss(o, 'highpass', 5000, 3000, 0.03, 0.25);
          } else if (e.weapon === W.Smg) {
            // Ricochet darts arming: a rising metallic shimmer.
            this.tone(o, 'triangle', 900, 2600, 0.25, 0.35);
          } else if (e.weapon === W.Rail) {
            // Rail Rifle: a hard crack with a long violet ring (full charge rings longer).
            this.tone(o, 'sawtooth', 2400, 200, e.alt ? 0.5 : 0.35, 0.5);
            this.tone(o, 'sine', 3200, 2600, e.alt ? 1.1 : 0.7, 0.2);
            this.hiss(o, 'highpass', 6000, 1500, 0.3, 0.8);
          } else if (e.weapon === W.Mortar) {
            // Arc Mortar: a hollow thoomp (sticky: a wetter, higher plunk).
            this.tone(o, 'sine', e.alt ? 260 : 180, e.alt ? 120 : 70, 0.22, 0.8);
            this.hiss(o, 'lowpass', 1200, 300, 0.18, 0.5);
          } else {
            this.hiss(o, 'bandpass', 400, 2400, 0.45, 0.9, 1.2);
            this.tone(o, 'sine', 90, 50, 0.3, 0.6);
          }
          break;
        }
        case 'load': {
          if (e.p !== me) break;
          const o = this.out(null, 0.4);
          if (o) this.tone(o, 'square', 300 + e.n * 160, 300 + e.n * 160, 0.06, 0.4);
          break;
        }
        case 'explode': {
          const o = this.out(e.pos, 1.2);
          if (!o) break;
          if (e.kind === 'wreck' || e.kind === 'bigwreck') {
            // A vehicle going up: a deep boom, then rattling debris.
            this.hiss(o, 'lowpass', 1200, 60, 1.8, 1.8);
            this.tone(o, 'sine', 55, 22, 1.2, 1.6);
            this.hiss(o, 'bandpass', 2500, 900, 0.9, 0.6, 2, 0.15);
          } else if (e.kind === 'rocket' || e.kind === 'shard' || e.kind === 'mine') {
            this.hiss(o, 'lowpass', 1600, 80, 1.1, 1.4);
            this.tone(o, 'sine', 70, 30, 0.7, 1.2);
            if (e.kind !== 'rocket') this.hiss(o, 'highpass', 5000, 2000, 0.3, 0.5);
          } else if (e.kind === 'mortar' || e.kind === 'sticky') {
            this.hiss(o, 'lowpass', 2400, 120, 0.8, 1.2);
            this.tone(o, 'sawtooth', 900, 90, 0.35, 0.45);
          } else if (e.kind === 'overload') {
            // Sensor overload: a piercing burst of noise.
            this.hiss(o, 'highpass', 3000, 6000, 1.2, 1.1);
            this.tone(o, 'square', 3500, 3300, 0.9, 0.3);
          } else if (e.kind === 'haze') {
            this.hiss(o, 'bandpass', 1500, 500, 1.6, 0.7, 0.8);
          } else {
            this.tone(o, 'sawtooth', 1400, 120, 0.4, 0.5);
            this.hiss(o, 'highpass', 4000, 800, 0.5, 0.5);
          }
          break;
        }
        case 'hit': {
          const blade = e.kind === 'blade' || e.kind === 'lunge' || e.kind === 'spine';
          if (blade) {
            // The edge biting plating, heard by everyone nearby.
            const v = world.players[e.victim];
            const ob = this.out(e.victim === me ? null : v.pos, 0.6);
            if (ob) {
              this.hiss(ob, 'bandpass', 2400, 900, 0.22, 1, 4);
              this.tone(ob, 'square', 220, 90, 0.12, 0.35);
            }
          }
          if (e.attacker === me && e.victim !== me) {
            const o = this.out(null, 0.35);
            if (!o) break;
            if (e.head) {
              this.tone(o, 'sine', 2200, 2200, 0.05, 0.8);
              this.tone(o, 'sine', 3000, 3000, 0.07, 0.6, 0.05);
            } else this.tone(o, 'triangle', 1500, 1300, 0.04, 0.6);
          } else if (e.victim === me) {
            const o = this.out(null, 0.5);
            if (!o) break;
            this.tone(o, 'sine', 140, 60, 0.15, 0.7);
            this.hiss(o, 'bandpass', 2500, 1200, 0.18, 0.5, 3);
          }
          break;
        }
        case 'kill': {
          if (e.killer === me && e.victim !== me) {
            const o = this.out(null, 0.4);
            if (o) {
              this.tone(o, 'triangle', 660, 660, 0.09, 0.6);
              this.tone(o, 'triangle', 990, 990, 0.14, 0.6, 0.08);
              if (e.head) this.tone(o, 'triangle', 1320, 1320, 0.16, 0.5, 0.16);
            }
          }
          if (e.weapon === 'spine') {
            // Uplink spine cut: the link snaps with a falling data screech.
            const o = this.out(e.victim === me ? null : world.players[e.victim].pos, 0.8);
            if (o) {
              this.tone(o, 'square', 2400, 80, 0.5, 0.35);
              this.hiss(o, 'highpass', 6000, 1500, 0.4, 0.6);
            }
          }
          const v = world.players[e.victim];
          if (e.victim === me) {
            const o = this.out(null, 0.7);
            if (o) {
              this.tone(o, 'sawtooth', 600, 40, 1.0, 0.5);
              this.hiss(o, 'bandpass', 3000, 300, 1.4, 0.6, 1);
            }
          } else {
            const o = this.out(v.pos, 0.8);
            if (o) {
              this.hiss(o, 'lowpass', 2500, 200, 0.6, 1);
              this.tone(o, 'square', 300, 50, 0.3, 0.3);
            }
          }
          break;
        }
        case 'pickup': {
          const o = this.out(e.p === me ? null : e.pos, 0.4);
          if (!o) break;
          const base = e.kind === 'shield' ? 520 : e.kind === 'hydra' ? 300 : e.kind === 'health' ? 700 : 440;
          this.tone(o, 'triangle', base, base, 0.08, 0.6);
          this.tone(o, 'triangle', base * 1.5, base * 1.5, 0.12, 0.6, 0.07);
          if (e.kind === 'shield') this.tone(o, 'sine', base * 2, base * 3, 0.5, 0.4, 0.12);
          break;
        }
        case 'ability': {
          // Roles: a rising charge (Bulwark), a soft deploy clank (Sentry), a falling shimmer (Cloak), a bright chord (Nanite pulse).
          const o = this.out(e.p === me ? null : e.pos, e.kind === 'cloak' && e.p !== me ? 0.15 : 0.5);
          if (!o) break;
          if (e.kind === 'bulwark') {
            this.tone(o, 'sawtooth', 160, 640, 0.35, 0.35);
            this.tone(o, 'sine', 640, 1280, 0.4, 0.3, 0.1);
          } else if (e.kind === 'sentry') {
            this.tone(o, 'square', 220, 140, 0.08, 0.45);
            this.hiss(o, 'bandpass', 2000, 900, 0.12, 0.5, 2, 0.05);
            this.tone(o, 'square', 880, 880, 0.05, 0.3, 0.35);
          } else if (e.kind === 'cloak') {
            this.tone(o, 'sine', 2400, 300, 0.6, 0.35);
            this.hiss(o, 'highpass', 6000, 2000, 0.5, 0.3);
          } else {
            for (const [i, f] of [523, 659, 784].entries()) this.tone(o, 'triangle', f, f * 1.01, 0.45, 0.35, i * 0.05);
          }
          break;
        }
        case 'sentryShot': {
          const o = this.out(e.from, 0.35);
          if (o) {
            this.tone(o, 'square', 1400, 500, 0.04, 0.35);
            this.hiss(o, 'highpass', 3000, 1500, 0.03, 0.4);
          }
          break;
        }
        case 'turretShot': {
          const o = this.out(e.from, 0.45);
          if (o) {
            this.tone(o, 'square', 900, 300, 0.05, 0.4);
            this.hiss(o, 'highpass', 2200, 1200, 0.04, 0.45);
          }
          break;
        }
        case 'enter':
        case 'exit': {
          const p = world.players[e.p];
          const o = this.out(e.p === me ? null : p.pos, 0.4);
          if (o) {
            this.tone(o, 'square', e.type === 'enter' ? 140 : 220, e.type === 'enter' ? 260 : 110, 0.12, 0.4);
            this.hiss(o, 'bandpass', 900, 400, 0.15, 0.4, 2);
          }
          break;
        }
        case 'vehicleHit': {
          const v = world.vehicles.find((x) => x.id === e.id);
          if (!v || e.attacker < 0) break;
          const inside = v.driver === me || v.gunner === me;
          const o = this.out(inside ? null : v.pos, inside ? 0.35 : 0.25);
          if (o) {
            if (v.kind === 'apc') this.tone(o, 'triangle', 700 + Math.random() * 300, 300, 0.12, 0.6);
            else this.tone(o, 'triangle', 1800 + Math.random() * 600, 900, 0.08, 0.5);
          }
          break;
        }
        case 'vehicleShot': {
          // The autocannon: a hard, heavy thump.
          const o = this.out(e.p === me ? null : e.from, e.p === me ? 0.55 : 0.8);
          if (o) {
            this.tone(o, 'square', 160, 55, 0.12, 0.7);
            this.hiss(o, 'lowpass', 3000, 400, 0.18, 0.7);
          }
          break;
        }
        case 'deploy': {
          // Stabilisers: hydraulic hiss and a clunk (rising when it deploys, falling when it packs up).
          const v = world.vehicleById(e.id);
          if (!v) break;
          const o = this.out(v.driver === me ? null : v.pos, 0.6);
          if (o) {
            this.hiss(o, 'bandpass', e.on ? 600 : 1500, e.on ? 1500 : 600, 0.7, 0.5, 3);
            this.tone(o, 'sine', e.on ? 70 : 110, e.on ? 45 : 70, 0.3, 0.8);
          }
          break;
        }
        case 'sentryDown': {
          const o = this.out(e.pos, 0.6);
          if (o) {
            this.hiss(o, 'lowpass', 1800, 200, 0.5, 0.8);
            this.tone(o, 'sawtooth', 300, 60, 0.4, 0.5);
          }
          break;
        }
        case 'spawn': {
          if (e.p !== me) break;
          const o = this.out(null, 0.35);
          if (!o) break;
          for (let i = 0; i < 3; i++) this.tone(o, 'square', 440 * (i + 2), 440 * (i + 2), 0.05, 0.3, i * 0.09);
          break;
        }
        case 'pad': {
          const o = this.out(e.p === me ? null : world.players[e.p].pos, 0.5);
          if (o) this.tone(o, 'sine', 180, 900, 0.4, 0.6);
          break;
        }
        case 'dodge': {
          const o = this.out(e.p === me ? null : world.players[e.p].pos, 0.4);
          if (o) this.hiss(o, 'bandpass', 600, 1800, 0.18, 0.6, 1.5);
          break;
        }
        case 'jump': {
          if (e.p !== me) break;
          const o = this.out(null, 0.2);
          if (o) this.tone(o, 'sine', 120, 200, 0.08, 0.4);
          break;
        }
        case 'land': {
          const o = this.out(e.p === me ? null : world.players[e.p].pos, 0.5);
          if (o) {
            this.tone(o, 'sine', 90, 40, 0.15, Math.min(1, e.speed / 14));
            this.hiss(o, 'lowpass', 700, 200, 0.12, 0.4);
          }
          break;
        }
        case 'reload': {
          const o = this.out(e.p === me ? null : world.players[e.p].pos, 0.35);
          if (!o) break;
          this.tone(o, 'square', 500, 380, 0.04, 0.4);
          this.tone(o, 'sine', 300, 1500, 0.5, 0.15, 0.1);
          this.tone(o, 'square', 700, 900, 0.05, 0.4, 0.95);
          break;
        }
        case 'throw': {
          const o = this.out(e.p === me ? null : world.players[e.p].pos, 0.35);
          if (o) this.hiss(o, 'bandpass', 700, 1600, 0.15, 0.5, 1.5);
          break;
        }
        case 'plant': {
          const o = this.out(e.p === me ? null : e.pos, 0.4);
          if (o) {
            this.tone(o, 'square', 400, 400, 0.04, 0.4);
            this.tone(o, 'sine', 1800, 1800, 0.06, 0.3, 0.25);
          }
          break;
        }
        case 'stick': {
          const o = this.out(e.frame === me ? null : e.pos, 0.4);
          if (o) this.tone(o, 'triangle', 500, 300, 0.08, 0.6);
          break;
        }
        case 'blind': {
          if (e.p !== me) break;
          // The optics feed dropping out: a ringing tone that fades.
          const o = this.out(null, 0.5);
          if (o) this.tone(o, 'sine', 4200, 4000, Math.min(2.5, e.amount), 0.25);
          break;
        }
        case 'bounce': {
          const o = this.out(e.pos, 0.3);
          if (o) this.tone(o, 'triangle', 900, 700, 0.05, 0.5);
          break;
        }
        case 'objHit': {
          // Rounds ringing off the generator's casing (throttled: a burst sounds like one hum).
          if (world.time - this.objHitT < 0.12) break;
          this.objHitT = world.time;
          const o = this.out(e.pos, 0.5);
          if (o) this.tone(o, 'square', 220 + Math.random() * 40, 160, 0.09, 0.35);
          break;
        }
        case 'assault': {
          const a = world.assault;
          if (!a) break;
          if (e.what === 'objectiveDown') {
            // The objective going: a deep boom at it, then the PA.
            const ob = a.def.stages[Math.min(e.stage, a.def.stages.length - 1)].objective;
            const o = this.out(ob.pos, 3);
            if (o) {
              this.hiss(o, 'lowpass', 2000, 60, 2.2, 1.4);
              this.tone(o, 'sine', 60, 22, 1.6, 1.5);
              this.tone(o, 'sawtooth', 300, 40, 1.2, 0.4);
            }
            this.chime(true, 0.45);
          } else if (e.what === 'roundStart' || e.what === 'roundEnd') this.chime(true, 0.4);
          else if (e.what === 'stage') this.chime(false, 0.35);
          else if (e.what === 'gateOpen') {
            if (world.time - this.gateT < 1) break;
            this.gateT = world.time;
            const o = this.out(null, 0.35);
            if (o) {
              this.tone(o, 'sawtooth', 900, 90, 0.9, 0.4);
              this.hiss(o, 'bandpass', 3000, 300, 0.8, 0.5, 2);
            }
          } else if (e.what === 'hackStart' || e.what === 'genAttacked') {
            // Alarm: two-tone klaxon, louder for the side losing ground.
            const mine = world.players[me]?.team;
            const losing = mine !== undefined && mine !== e.team;
            const o = this.out(null, losing ? 0.3 : 0.15);
            if (o) for (let i = 0; i < 3; i++) this.tone(o, 'square', i % 2 ? 620 : 830, i % 2 ? 620 : 830, 0.18, 0.4, i * 0.2);
          } else if (e.what === 'hackStop') {
            const o = this.out(null, 0.15);
            if (o) this.tone(o, 'triangle', 600, 300, 0.25, 0.4);
          } else if (e.what === 'hacked' || e.what === 'resecured') {
            // Hacked: a rising sweep then the klaxon; resecured: falling.
            const up = e.what === 'hacked';
            const o = this.out(null, 0.3);
            if (o) {
              this.tone(o, 'sawtooth', up ? 300 : 1200, up ? 1200 : 300, 0.5, 0.35);
              for (let i = 0; i < 4; i++) this.tone(o, 'square', i % 2 ? 620 : 830, i % 2 ? 620 : 830, 0.16, 0.3, 0.5 + i * 0.18);
            }
          } else if (e.what === 'sysDown') {
            const s = world.assault?.systems[e.sys];
            const o = this.out(s ? s.head : null, 0.7);
            if (o) {
              this.hiss(o, 'lowpass', 2400, 120, 0.9, 1);
              this.tone(o, 'sawtooth', 220, 40, 0.7, 0.6);
            }
          } else if (e.what === 'sysUp') {
            const s = world.assault?.systems[e.sys];
            const o = this.out(s ? s.head : null, 0.4);
            if (o) this.tone(o, 'sine', 200, 900, 0.5, 0.4);
          } else if (e.what === 'powerDown' || e.what === 'powerUp') {
            // The base spooling down / up.
            const down = e.what === 'powerDown';
            const o = this.out(null, 0.35);
            if (o) {
              this.tone(o, 'sawtooth', down ? 220 : 50, down ? 40 : 220, 1.6, 0.5);
              this.hiss(o, 'lowpass', down ? 1500 : 200, down ? 100 : 1500, 1.4, 0.4);
            }
          }
          break;
        }
        case 'matchEnd': {
          const o = this.out(null, 0.5);
          if (o) for (let i = 0; i < 4; i++) this.tone(o, 'triangle', 330 * [1, 1.25, 1.5, 2][i], 330 * [1, 1.25, 1.5, 2][i], 0.3, 0.5, i * 0.15);
          break;
        }
        default:
          break;
      }
    }
    if (feat) this.sting(feat.feat, feat.n);
  }

  // ------------------------------------------------------------- announcer

  /** A short synth chord: `freqs` together, through a sweeping lowpass. */
  private stab(dest: AudioNode, freqs: number[], dur: number, vol: number, delay = 0, f0 = 600, f1 = 3200, type: OscillatorType = 'sawtooth'): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 4;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(f1, t + Math.min(0.08, dur * 0.3));
    f.frequency.exponentialRampToValueAtTime(Math.max(80, f0 * 0.6), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    f.connect(g).connect(dest);
    for (const fr of freqs) {
      for (const det of [-6, 6]) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = fr;
        o.detune.value = det;
        o.connect(f);
        o.start(t);
        o.stop(t + dur + 0.02);
      }
    }
  }

  /** Announcer sting for the viewed frame's feat. */
  sting(feat: FeatKind, n: number): void {
    const o = this.out(null, 0.55);
    if (!o) return;
    const A = 220;
    switch (feat) {
      case 'headshot':
        // Optics popping: a glassy crack and a falling ping.
        this.hiss(o, 'highpass', 6000, 2500, 0.12, 0.9, 1);
        this.tone(o, 'sine', 2900, 1500, 0.22, 0.5);
        this.tone(o, 'square', 1800, 1800, 0.03, 0.15, 0.05);
        break;
      case 'multi': {
        // One rising note per link, the last one held.
        const steps = [0, 4, 7, 12, 16, 19, 24];
        const k = Math.min(n, steps.length);
        for (let i = 0; i < k; i++) {
          const fr = A * 2 ** (steps[i] / 12);
          this.stab(o, [fr, fr * 1.5], i === k - 1 ? 0.5 : 0.1, 0.22, i * 0.075);
        }
        this.tone(o, 'sine', 90, 40, 0.4, 0.6, (k - 1) * 0.075);
        break;
      }
      case 'spree': {
        // A big brassy chord stab with a sub boom; climbs with the spree.
        const root = A * 2 ** (Math.min(4, Math.floor(n / 5) - 1) / 12) * 0.5;
        this.stab(o, [root, root * 1.26, root * 1.5, root * 2], 0.9, 0.22, 0, 300, 3800);
        this.stab(o, [root * 2, root * 3], 0.7, 0.12, 0.18, 800, 5000, 'square');
        this.tone(o, 'sine', 70, 30, 0.8, 0.9);
        this.hiss(o, 'bandpass', 600, 4000, 0.6, 0.35, 0.8);
        break;
      }
      case 'endSpree':
        // Lockout: power-down, clunk, two-tone lock beep.
        this.tone(o, 'sawtooth', 700, 50, 0.6, 0.35);
        this.hiss(o, 'lowpass', 900, 100, 0.25, 1, 0.7, 0.35);
        this.tone(o, 'sine', 85, 40, 0.3, 0.9, 0.35);
        this.tone(o, 'square', 880, 880, 0.07, 0.2, 0.55);
        this.tone(o, 'square', 660, 660, 0.12, 0.2, 0.64);
        break;
      default:
        // First oil, payback, gravity assist: a two-step stab up.
        this.stab(o, [A, A * 1.5], 0.14, 0.22);
        this.stab(o, [A * 1.335, A * 2], 0.45, 0.22, 0.11);
        break;
    }
  }

  /** PA chime for match-wide announcements; urgent adds a third, higher tone. */
  chime(urgent: boolean, vol: number): void {
    const o = this.out(null, vol);
    if (!o) return;
    const notes = urgent ? [659, 523, 784] : [659, 523];
    notes.forEach((f, i) => {
      this.tone(o, 'sine', f, f, 0.7, 0.5, i * 0.22);
      this.tone(o, 'sine', f * 2, f * 2, 0.3, 0.12, i * 0.22);
    });
  }

  /** Radio key-up: a click and a burst of band-limited static. */
  squelch(): void {
    const o = this.out(null, 0.12);
    if (!o) return;
    this.hiss(o, 'bandpass', 1900, 1500, 0.09, 0.8, 3);
    this.tone(o, 'square', 1200, 1200, 0.015, 0.3);
  }

  /**
   * Engine hum: one voice for the vehicle you ride (or watch), one for the
   * nearest other moving one. Pitch follows speed, loudness the throttle and
   * distance. Call every frame.
   */
  private engines: { gain: GainNode; oscs: OscillatorNode[]; filter: BiquadFilterNode; pan: StereoPannerNode; silent: boolean; lastF: number; lastFilt: number; lastLevel: number; lastPan: number }[] = [];
  setEngines(world: World, me: number, on = true): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!world.vehicles.length && !this.engines.length) return;
    while (this.engines.length < 2) {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 500;
      filter.Q.value = 2;
      const pan = ctx.createStereoPanner();
      const oscs = (['sawtooth', 'square', 'sine'] as const).map((type, i) => {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = 50;
        const g = ctx.createGain();
        g.gain.value = [0.35, 0.12, 0.6][i];
        o.connect(g).connect(filter);
        o.start();
        return o;
      });
      filter.connect(gain).connect(pan).connect(this.master);
      this.engines.push({ gain, oscs, filter, pan, silent: true, lastF: 50, lastFilt: 500, lastLevel: 0, lastPan: 0 });
    }
    const mine = on ? (world.vehicles.find((v) => v.driver === me || v.gunner === me) ?? null) : null;
    let other = null;
    let otherD = 70;
    if (on) {
      for (const v of world.vehicles) {
        if (v === mine || v.driver < 0) continue;
        const d = Math.hypot(v.pos.x - this.listener.x, v.pos.z - this.listener.z);
        if (d < otherD) {
          other = v;
          otherD = d;
        }
      }
    }
    const t = ctx.currentTime;
    const voices = [mine, other];
    for (let i = 0; i < 2; i++) {
      const v = voices[i];
      const e = this.engines[i];
      if (!v) {
        if (!e.silent) {
          e.gain.gain.setTargetAtTime(0, t, 0.15);
          e.silent = true;
          e.lastLevel = 0;
        }
        continue;
      }
      e.silent = false;
      const sp = Math.hypot(v.vel.x, v.vel.z) / 25;
      // The Bastion: a deeper diesel growl (and it idles even while parked crewed).
      const f = v.kind === 'apc' ? 26 + sp * 55 + Math.max(0, v.throttle) * 6 : 42 + sp * 70 + Math.max(0, v.throttle) * 8;
      if (Math.abs(f - e.lastF) > 0.4) {
        e.oscs[0].frequency.setTargetAtTime(f, t, 0.08);
        e.oscs[1].frequency.setTargetAtTime(f * 2.01, t, 0.08);
        e.oscs[2].frequency.setTargetAtTime(f * 0.5, t, 0.08);
        e.lastF = f;
      }
      const filt = 350 + sp * 900 + Math.max(0, v.throttle) * 300;
      if (Math.abs(filt - e.lastFilt) > 10) {
        e.filter.frequency.setTargetAtTime(filt, t, 0.1);
        e.lastFilt = filt;
      }
      let level = 0.1 + sp * 0.12 + Math.max(0, v.throttle) * 0.06;
      let panVal = 0;
      if (i === 1) {
        level *= 1 / (1 + otherD / 12);
        const dx = v.pos.x - this.listener.x;
        const dz = v.pos.z - this.listener.z;
        const d = Math.max(0.5, Math.hypot(dx, dz));
        panVal = Math.max(-0.85, Math.min(0.85, (dx * Math.cos(this.listener.yaw) - dz * Math.sin(this.listener.yaw)) / d));
      }
      if (Math.abs(panVal - e.lastPan) > 0.02) {
        e.pan.pan.setTargetAtTime(panVal, t, 0.1);
        e.lastPan = panVal;
      }
      const gainVal = level * 0.6;
      if (Math.abs(gainVal - e.lastLevel) > 0.005) {
        e.gain.gain.setTargetAtTime(gainVal, t, 0.1);
        e.lastLevel = gainVal;
      }
    }
  }

  private drone: { gain: GainNode; level: number; nextPulse: number } | null = null;

  /** Tension bed for the final minute / near the score limit (0 = off). Call every frame. */
  setTension(level: number): void {
    const ctx = this.ctx;
    if (!ctx || (level <= 0 && !this.drone)) return;
    if (!this.drone) {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 260;
      f.Q.value = 3;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.18;
      const lfoAmt = ctx.createGain();
      lfoAmt.gain.value = 120;
      lfo.connect(lfoAmt).connect(f.frequency);
      lfo.start();
      for (const [fr, type, v] of [
        [55, 'sawtooth', 0.5],
        [55.35, 'sawtooth', 0.5],
        [82.4, 'triangle', 0.35],
        [27.5, 'sine', 0.9],
      ] as const) {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.value = fr;
        const g = ctx.createGain();
        g.gain.value = v;
        osc.connect(g).connect(f);
        osc.start();
      }
      f.connect(gain).connect(this.master);
      this.drone = { gain, level: 0, nextPulse: 0 };
    }
    const d = this.drone;
    const target = Math.max(0, Math.min(1, level)) * 0.2;
    if (Math.abs(target - d.level) > 0.004) {
      d.gain.gain.setTargetAtTime(target, ctx.currentTime, target > d.level ? 1.2 : 0.4);
      d.level = target;
    }
    // A heartbeat thump that quickens as it gets closer.
    if (level > 0.3 && ctx.currentTime >= d.nextPulse) {
      const o = this.out(null, 0.25 + level * 0.3);
      if (o) {
        this.tone(o, 'sine', 62, 34, 0.22, 0.9);
        this.tone(o, 'sine', 58, 32, 0.2, 0.6, 0.16);
      }
      d.nextPulse = ctx.currentTime + 1.25 - level * 0.5;
    }
  }
}

const FEAT_RANK: Record<FeatKind, number> = { spree: 6, endSpree: 5, multi: 4, firstBlood: 3, payback: 2, gravity: 2, spine: 3, headshot: 1 };
