// Aim down sights: the blend, the movement slow, the tighter carbine, and no ADS with the blade.
import { describe, expect, it } from 'vitest';
import { MOVE } from '../src/sim/physics.ts';
import { ADS, W } from '../src/sim/weapons.ts';
import { idleInput, World, type Input } from '../src/sim/world.ts';
import { flatMap } from './flatmap.ts';

function solo() {
  const w = new World(flatMap(), { seed: 1 });
  const p = w.addPlayer('Test', 0, false);
  p.pos = { x: -20, y: 0, z: 6 };
  const run = (inp: Partial<Input>, ticks: number) => {
    for (let i = 0; i < ticks; i++) w.step([{ ...idleInput(p.yaw, p.pitch), ...inp }]);
  };
  return { w, p, run };
}

describe('aim down sights', () => {
  it('eases in while held and back out when released', () => {
    const { p, run } = solo();
    run({ ads: true }, 3);
    expect(p.ads).toBeGreaterThan(0);
    expect(p.ads).toBeLessThan(1);
    run({ ads: true }, Math.ceil(ADS.inTime * 60) + 2);
    expect(p.ads).toBe(1);
    run({}, Math.ceil(ADS.outTime * 60) + 2);
    expect(p.ads).toBe(0);
  });

  it('slows movement while aimed', () => {
    const { p, run } = solo();
    run({ mz: 1 }, 90);
    const hip = Math.hypot(p.vel.x, p.vel.z);
    expect(hip).toBeCloseTo(MOVE.run, 0);
    run({ mz: 1, ads: true }, 90);
    expect(Math.hypot(p.vel.x, p.vel.z)).toBeCloseTo(MOVE.run * ADS.moveMult, 0);
  });

  it('builds carbine bloom more slowly', () => {
    const hip = solo();
    hip.run({ fire: true }, 30);
    const aimed = solo();
    aimed.run({ ads: true }, 20);
    aimed.run({ ads: true, fire: true }, 30);
    expect(aimed.p.bloom).toBeLessThan(hip.p.bloom);
  });

  it('the blade cannot aim', () => {
    const { p, run } = solo();
    run({ weapon: W.Blade }, 1);
    run({ ads: true }, 30);
    expect(p.weapon).toBe(W.Blade);
    expect(p.ads).toBe(0);
  });
});
