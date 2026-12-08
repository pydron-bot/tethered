import { describe, expect, it } from 'vitest';
import { BTN, dodgeDir, lookRate, Pad, PAD, PadRepeat, radial, type PadLike } from '../src/client/gamepad.ts';

function fakePad(): PadLike & { axes: number[]; buttons: { pressed: boolean; value: number }[] } {
  return { connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
}

const hold = (g: ReturnType<typeof fakePad>, b: number, on = true) => (g.buttons[b] = { pressed: on, value: on ? 1 : 0 });

describe('gamepad', () => {
  it('ignores stick drift inside the dead zone and rescales the rest', () => {
    expect(radial(0.1, -0.1, 0.2)).toEqual({ x: 0, y: 0 });
    const full = radial(1, 0, 0.2);
    expect(full.x).toBeCloseTo(1);
    const half = radial(0.6, 0, 0.2);
    expect(half.x).toBeCloseTo(0.5);
  });

  it('aims finely near the centre, turns fast at full tilt and boosts a held turn', () => {
    const small = lookRate({ x: 0.3, y: 0 }, 0).yaw;
    const full = lookRate({ x: 1, y: 0 }, 0).yaw;
    expect(full).toBeCloseTo(PAD.yawSpeed);
    expect(small).toBeLessThan(full * 0.3 * 0.5); // the curve: well under linear
    expect(lookRate({ x: 1, y: 0 }, 2).yaw).toBeCloseTo(PAD.yawSpeed * PAD.boost);
    expect(lookRate({ x: 0, y: 1 }, 2).pitch).toBeCloseTo(PAD.pitchSpeed); // no boost on pitch
  });

  it('dodges where the stick points, forward when it is centred', () => {
    expect(dodgeDir({ x: 0, y: 0 })).toBe(1);
    expect(dodgeDir({ x: 0, y: -1 })).toBe(1);
    expect(dodgeDir({ x: 0, y: 1 })).toBe(2);
    expect(dodgeDir({ x: -0.9, y: 0.2 })).toBe(3);
    expect(dodgeDir({ x: 0.8, y: -0.3 })).toBe(4);
  });

  it('tracks held, pressed and released buttons; triggers count past their threshold', () => {
    const g = fakePad();
    const pad = new Pad(() => [null, g]);
    expect(pad.poll()).toBe(true);
    hold(g, BTN.A);
    pad.poll();
    expect(pad.pressed(BTN.A)).toBe(true);
    expect(pad.down(BTN.A)).toBe(true);
    pad.poll();
    expect(pad.pressed(BTN.A)).toBe(false);
    expect(pad.down(BTN.A)).toBe(true);
    hold(g, BTN.A, false);
    pad.poll();
    expect(pad.released(BTN.A)).toBe(true);
    g.buttons[BTN.RT] = { pressed: true, value: 0.2 };
    pad.poll();
    expect(pad.down(BTN.RT)).toBe(false);
    g.buttons[BTN.RT] = { pressed: true, value: 0.8 };
    pad.poll();
    expect(pad.down(BTN.RT)).toBe(true);
  });

  it('still sees a tap that starts and ends between two frames', () => {
    const g = fakePad();
    const pad = new Pad(() => [g]);
    pad.poll();
    hold(g, BTN.Back);
    pad.sample();
    hold(g, BTN.Back, false);
    pad.sample();
    pad.poll();
    expect(pad.pressed(BTN.Back)).toBe(true);
    pad.poll();
    expect(pad.down(BTN.Back)).toBe(false);
    expect(pad.released(BTN.Back)).toBe(true);
  });

  it('swallows a held press until it is let go (A to deploy is not a jump)', () => {
    const g = fakePad();
    const pad = new Pad(() => [g]);
    hold(g, BTN.A);
    pad.poll();
    pad.swallow();
    pad.poll();
    expect(pad.down(BTN.A)).toBe(false);
    hold(g, BTN.A, false);
    pad.poll();
    hold(g, BTN.A);
    pad.poll();
    expect(pad.pressed(BTN.A)).toBe(true);
  });

  it('reports no controller when none is connected, and prefers a standard-mapped one', () => {
    const pad = new Pad(() => [null]);
    expect(pad.poll()).toBe(false);
    expect(pad.present).toBe(false);
    const odd = { ...fakePad(), mapping: '' };
    const std = fakePad();
    std.axes[0] = 1;
    const p2 = new Pad(() => [odd, std]);
    p2.poll();
    expect(p2.move().x).toBeCloseTo(1);
  });

  it('repeats a held menu direction after a pause', () => {
    const g = fakePad();
    const pad = new Pad(() => [g]);
    const rep = new PadRepeat();
    hold(g, BTN.Down);
    pad.poll();
    expect(rep.step(pad, 0.016)).toBe('down');
    let n = 0;
    for (let i = 0; i < 60; i++) if (rep.step(pad, 1 / 60)) n++; // one second held
    expect(n).toBeGreaterThanOrEqual(4);
    expect(n).toBeLessThanOrEqual(6);
    hold(g, BTN.Down, false);
    g.axes[0] = -0.9;
    pad.poll();
    expect(rep.step(pad, 0.016)).toBe('left');
  });
});
