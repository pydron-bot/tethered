// Synthesised sound effects (Web Audio, no files): positional by distance and
// stereo pan relative to the listener.

import { W } from '../sim/weapons.ts';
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
    const g = ctx.createGain();
    let level = gain;
    const pan = ctx.createStereoPanner();
    if (pos) {
      const dx = pos.x - this.listener.x;
      const dz = pos.z - this.listener.z;
      const d = Math.hypot(dx, pos.y - this.listener.y, dz);
      level *= 1 / (1 + d / 9);
      if (d > 0.5) {
        // Right vector of the listener: (cos yaw, -sin yaw).
        const rx = Math.cos(this.listener.yaw);
        const rz = -Math.sin(this.listener.yaw);
        pan.pan.value = Math.max(-0.85, Math.min(0.85, (dx * rx + dz * rz) / d));
      }
    }
    if (level < 0.01) return null;
    g.gain.value = level;
    g.connect(pan).connect(this.master);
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
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  consume(events: GameEvent[], world: World, me: number): void {
    if (!this.ctx) return;
    for (const e of events) {
      switch (e.type) {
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
          if (e.kind === 'rocket') {
            this.hiss(o, 'lowpass', 1600, 80, 1.1, 1.4);
            this.tone(o, 'sine', 70, 30, 0.7, 1.2);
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
        case 'bounce': {
          const o = this.out(e.pos, 0.3);
          if (o) this.tone(o, 'triangle', 900, 700, 0.05, 0.5);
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
  }
}
