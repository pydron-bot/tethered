// Movement feel: things that used to feel sticky.
import { describe, expect, it } from 'vitest';
import { accelerate, Collider, DODGE_SPEED, RUN_SPEED, SLIDE_SPEED, type Body } from '../src/sim/physics.ts';
import { box } from '../src/sim/math.ts';
import { Dodge, idleInput, World, type Input } from '../src/sim/world.ts';
import { flatMap } from './flatmap.ts';

const map = flatMap();
const testMap = (b: ReturnType<typeof box>) => flatMap(b);

function solo(x = -20, z = 6) {
  const w = new World(map, { seed: 1 });
  const p = w.addPlayer('Test', 0, false);
  p.pos = { x, y: 0, z };
  const run = (inp: Partial<Input>, ticks: number) => {
    for (let i = 0; i < ticks; i++) w.step([{ ...idleInput(p.yaw, p.pitch), ...inp }]);
  };
  return { w, p, run };
}

const hs = (b: Body) => Math.hypot(b.vel.x, b.vel.z);

describe('movement feel', () => {
  it('holding forward in the air does not brake a dodge', () => {
    const body: Body = { pos: { x: 0, y: 5, z: 0 }, vel: { x: DODGE_SPEED, y: 0, z: 0 }, onGround: false, height: 1.8 };
    for (let i = 0; i < 30; i++) accelerate(body, RUN_SPEED, 0, 1 / 60, false);
    expect(hs(body)).toBeGreaterThan(DODGE_SPEED - 1);
    // ...but steering against it still slows you down.
    for (let i = 0; i < 30; i++) accelerate(body, -RUN_SPEED, 0, 1 / 60, false);
    expect(hs(body)).toBeLessThan(DODGE_SPEED - 3);
  });

  it('a jump pressed just before landing still jumps (buffer)', () => {
    const { p, run, w } = solo();
    run({}, 5);
    run({ jump: true }, 1);
    run({ jump: false }, 1);
    expect(p.onGround).toBe(false);
    // Fall back down, tapping jump once a few ticks before touchdown.
    let pressed = false;
    let jumped = false;
    for (let i = 0; i < 120 && !jumped; i++) {
      const press = !pressed && !p.onGround && p.vel.y < 0 && p.pos.y < 0.25;
      if (press) pressed = true;
      w.step([{ ...idleInput(p.yaw, 0), jump: press }]);
      if (w.events.some((e) => e.type === 'jump')) jumped = true;
    }
    expect(pressed).toBe(true);
    expect(jumped).toBe(true);
  });

  it('can still jump just after running off a ledge (coyote time)', () => {
    // Run east off a 1 m block.
    const m = testMap(box(-10, 0, -2, 0, 1, 2));
    const w = new World(m, { seed: 1 });
    const p = w.addPlayer('t', 0, false);
    p.pos = { x: -2, y: 1, z: 0 };
    const yaw = -Math.PI / 2;
    let jumped = false;
    for (let i = 0; i < 60 && !jumped; i++) {
      const off = !p.onGround && p.pos.x > 0.4;
      w.step([{ ...idleInput(yaw, 0), mz: 1, jump: off }]);
      if (w.events.some((e) => e.type === 'jump')) jumped = true;
    }
    expect(jumped).toBe(true);
  });

  it('a crouch held through landing turns into a slide that keeps the speed', () => {
    const { p, run } = solo();
    p.yaw = -Math.PI / 2;
    run({ yaw: -Math.PI / 2 }, 5);
    run({ yaw: -Math.PI / 2, dodge: Dodge.Forward }, 1);
    run({ yaw: -Math.PI / 2, crouch: true, mz: 1 }, 4);
    expect(p.onGround).toBe(false);
    let slid = false;
    for (let i = 0; i < 60; i++) {
      run({ yaw: -Math.PI / 2, crouch: true, mz: 1 }, 1);
      if (p.onGround && p.slideT > 0) slid = true;
    }
    expect(slid).toBe(true);
  });

  it('a slide eases out instead of stopping dead', () => {
    const { p, run } = solo();
    p.yaw = -Math.PI / 2;
    run({ yaw: -Math.PI / 2, mz: 1 }, 40);
    run({ yaw: -Math.PI / 2, mz: 1, crouch: true }, 1);
    expect(hs(p)).toBeGreaterThanOrEqual(SLIDE_SPEED - 0.5);
    // A few ticks after the slide ends you are still moving well above crouch-walk speed.
    run({ yaw: -Math.PI / 2, mz: 1, crouch: true }, 42);
    expect(p.slideT).toBeLessThanOrEqual(0);
    const end = hs(p);
    expect(end).toBeGreaterThan(5.5);
    // ...and it eases down to crouch-walk speed over a few ticks rather than in one.
    run({ yaw: -Math.PI / 2, mz: 1, crouch: true }, 2);
    expect(hs(p)).toBeGreaterThan(end - 1.2);
  });

  it('jumping into the lip of a step lands on it instead of stopping dead', () => {
    // A 0.5 m step 2 m ahead (+x). Jump towards it so the feet clip the edge while rising.
    const m = testMap(box(2, 0, -3, 6, 0.5, 3));
    const col = new Collider(m);
    const body: Body = { pos: { x: 1.1, y: 0.15, z: 0 }, vel: { x: RUN_SPEED, y: 1.0, z: 0 }, onGround: false, height: 1.8 };
    col.move(body, 1 / 60);
    for (let i = 0; i < 10; i++) {
      body.vel.y -= 20 / 60;
      col.move(body, 1 / 60);
    }
    expect(body.pos.x).toBeGreaterThan(2.2);
    expect(body.pos.y).toBeCloseTo(0.5, 2);
    expect(body.vel.x).toBeCloseTo(RUN_SPEED, 3);
  });

  it('a wall well above step height still stops you in the air', () => {
    const m = testMap(box(2, 0, -3, 6, 3, 3));
    const col = new Collider(m);
    const body: Body = { pos: { x: 1.1, y: 0.15, z: 0 }, vel: { x: RUN_SPEED, y: 1.0, z: 0 }, onGround: false, height: 1.8 };
    for (let i = 0; i < 10; i++) {
      body.vel.y -= 20 / 60;
      col.move(body, 1 / 60);
    }
    expect(body.pos.x).toBeLessThanOrEqual(2 - 0.4 + 1e-6);
  });
});
