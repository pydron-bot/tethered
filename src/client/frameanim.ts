// Procedural animation for third-person frames. Pure presentation: reads a
// few numbers off a player (or the animation lab's puppet) and poses the
// FrameModel pivots. Nothing here feeds back into the sim.
//
// Layers, blended every render frame:
//   gait      thigh swing + knee flex in the direction of travel, feet planted
//             (the pelvis drops to keep the supporting foot on the floor)
//   balance   lean into acceleration and strafes, shoulders counter the hips,
//             legs lag behind fast turns and shuffle to catch up
//   stances   crouch, slide, airborne tuck (rising) / reach (falling)
//   reactions springs: landing squash, jump push, weapon recoil, hit flinch,
//             blade slash
//   arms      the cannon arm holds aim (corrected for the lean); the claw arm
//             braces the cannon while fighting and pumps when sprinting

import type { FrameModel } from './models.ts';

/** What the animator needs to know about a frame's owner this render frame. */
export interface AnimInput {
  vel: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  onGround: boolean;
  /** 0 standing .. 1 fully crouched. */
  crouch: number;
  sliding: boolean;
  /** Arc Blade lunge in progress. */
  lunging: boolean;
}

interface Spring {
  x: number;
  v: number;
}

export interface AnimState {
  t: number;
  seed: number;
  phase: number;
  /** Smoothed velocity in the frame's own space (m/s): forward, right. */
  fwd: number;
  side: number;
  accF: number;
  accS: number;
  air: number;
  rise: number;
  crouch: number;
  slide: number;
  lunge: number;
  legYaw: number;
  /** Legs trailing behind the aim after a turn (rad). */
  lag: number;
  shuffle: number;
  prevYaw: number | null;
  pitch: number;
  /** Seconds left of "fighting" (claw arm braces the cannon). */
  aimHold: number;
  pump: number;
  wasGround: boolean;
  lastVy: number;
  recoil: Spring;
  rock: Spring;
  twist: Spring;
  squash: Spring;
  slash: Spring;
  slashSide: number;
  headSnap: Spring;
}

const spring = (): Spring => ({ x: 0, v: 0 });

export function newAnim(): AnimState {
  return {
    t: 0,
    seed: Math.random() * 100,
    phase: 0,
    fwd: 0,
    side: 0,
    accF: 0,
    accS: 0,
    air: 0,
    rise: 0,
    crouch: 0,
    slide: 0,
    lunge: 0,
    legYaw: 0,
    lag: 0,
    shuffle: 0,
    prevYaw: null,
    pitch: 0,
    aimHold: 0,
    pump: 0,
    wasGround: true,
    lastVy: 0,
    recoil: spring(),
    rock: spring(),
    twist: spring(),
    squash: spring(),
    slash: spring(),
    slashSide: 1,
    headSnap: spring(),
  };
}

/** Tunables, grouped so the animation lab can show them as sliders. */
export const ANIM = {
  /** Metres covered per full stride cycle: base + per m/s of speed. */
  strideBase: 1.4,
  stridePerSpeed: 0.27,
  /** Thigh swing (rad): at walking pace and extra at full run speed. */
  swingWalk: 0.22,
  swingRun: 0.4,
  /** Knee flex through the swing phase: walk / extra at run. */
  kneeWalk: 0.3,
  kneeRun: 1.05,
  /** Forward lean at a full run (rad), and per m/s² of acceleration. */
  runLean: 0.13,
  accelLean: 0.011,
  /** Sideways lean at full strafe speed and per m/s² of sideways acceleration. */
  strafeLean: 0.07,
  accelRoll: 0.009,
  /** Shoulders against hips at a full run (rad). */
  counterTwist: 0.09,
  /** How far the legs turn towards the direction of travel. */
  legTurn: 0.75,
  /** How quickly the legs catch up after the aim turns: moving / standing (1/s). */
  lagCatchMove: 10,
  lagCatchIdle: 3.5,
  /** Gun-arm recoil, scaled by the weapon's kick. */
  recoil: 1,
  /** Hit flinch strength. */
  flinch: 1,
  /** Landing squash strength. */
  squash: 1,
};

const TAU = Math.PI * 2;
const THIGH = 0.47;
const SHIN = 0.4;
const LEG = THIGH + SHIN;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Frame-rate independent exponential approach. */
const damp = (cur: number, target: number, rate: number, dt: number) => target + (cur - target) * Math.exp(-rate * dt);
const wrapPi = (a: number) => a - TAU * Math.round(a / TAU);

function stepSpring(s: Spring, k: number, c: number, dt: number): void {
  // Semi-implicit Euler in small steps: stable for stiff springs at 30 fps.
  const n = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    s.v += (-k * s.x - c * s.v) * h;
    s.x += s.v * h;
  }
}

/** Vertical reach of a leg from the hip to the sole. */
const reach = (hip: number, knee: number) => THIGH * Math.cos(hip) + SHIN * Math.cos(hip + knee);

// ------------------------------------------------------------------ reactions

/** Recoil kick per weapon (index = W id; blade handled separately). */
const KICK = [0.35, 1, 0.85, 0.6, 0];

export function animFire(s: AnimState, weapon: number, alt: boolean): void {
  s.aimHold = 1.4;
  if (weapon === 4) {
    // Arc Blade: a horizontal slash, alternating sides.
    s.slashSide = -s.slashSide;
    s.slash.v += (alt ? 16 : 11) * s.slashSide;
    s.twist.v += 2.5 * s.slashSide;
    return;
  }
  const k = (KICK[weapon] ?? 0.5) * (alt ? 1.3 : 1) * ANIM.recoil;
  s.recoil.v += 14 * k;
  s.rock.v += 1.6 * k;
}

export function animHit(s: AnimState, damage: number, head: boolean): void {
  const k = clamp(damage / 40, 0.25, 1.6) * ANIM.flinch;
  s.rock.v += 11 * k;
  s.twist.v += (Math.random() < 0.5 ? -1 : 1) * 7 * k;
  if (head) s.headSnap.v += 10 * k;
}

/** A respawned frame starts from rest (no landing thump, no leftover lag). */
export function animReset(s: AnimState): void {
  Object.assign(s, newAnim(), { seed: s.seed });
}

// ------------------------------------------------------------------- animate

export function animateFrame(f: FrameModel, inp: AnimInput, dtIn: number): void {
  const s = f.anim;
  const dt = Math.min(dtIn, 0.05);
  if (dt <= 0) return;
  s.t += dt;

  // --- motion in the frame's own space
  const sy = Math.sin(inp.yaw);
  const cy = Math.cos(inp.yaw);
  const fwdRaw = -inp.vel.x * sy - inp.vel.z * cy;
  const sideRaw = inp.vel.x * cy - inp.vel.z * sy;
  const pf = s.fwd;
  const ps = s.side;
  s.fwd = damp(s.fwd, fwdRaw, 14, dt);
  s.side = damp(s.side, sideRaw, 14, dt);
  s.accF = damp(s.accF, clamp((s.fwd - pf) / dt, -60, 60), 7, dt);
  s.accS = damp(s.accS, clamp((s.side - ps) / dt, -60, 60), 7, dt);
  const speed = Math.hypot(s.fwd, s.side);
  const run = clamp(speed / 9, 0, 1);
  const moving = clamp(speed / 2.5, 0, 1);

  // --- ground contact: landing and take-off reactions
  if (inp.onGround && !s.wasGround) {
    const impact = clamp(-s.lastVy / 12, 0.15, 1.3) * ANIM.squash;
    s.squash.v += 6.5 * impact;
    s.rock.v -= 2.5 * impact;
  } else if (!inp.onGround && s.wasGround && inp.vel.y > 2) {
    s.rock.v += 1.8;
  }
  s.wasGround = inp.onGround;
  s.lastVy = inp.vel.y;
  s.air = damp(s.air, inp.onGround ? 0 : 1, inp.onGround ? 20 : 7, dt);
  s.rise = damp(s.rise, clamp(inp.vel.y / 6, -1, 1), 6, dt);
  s.crouch = damp(s.crouch, inp.crouch, 12, dt);
  s.slide = damp(s.slide, inp.sliding ? 1 : 0, inp.sliding ? 14 : 6, dt);
  s.lunge = damp(s.lunge, inp.lunging ? 1 : 0, 18, dt);
  s.pitch = damp(s.pitch, inp.pitch, 25, dt);
  s.aimHold = Math.max(0, s.aimHold - dt);

  // --- legs point along the direction of travel (backpedals stride backwards)
  let strideSign = 1;
  let legTarget = 0;
  if (speed > 0.5) {
    let a = Math.atan2(s.side, s.fwd); // 0 = ahead, + = to the right
    if (Math.abs(a) > Math.PI / 2) {
      a -= Math.PI * Math.sign(a);
      strideSign = -1;
    }
    legTarget = -clamp(a, -ANIM.legTurn, ANIM.legTurn) * moving;
  } else if (s.fwd < 0) strideSign = -1;
  s.legYaw = damp(s.legYaw, legTarget, 9, dt);

  // Legs trail fast turns and shuffle to catch up.
  if (s.prevYaw === null) s.prevYaw = inp.yaw;
  s.lag = clamp(s.lag - wrapPi(inp.yaw - s.prevYaw), -0.9, 0.9);
  s.prevYaw = inp.yaw;
  const lagBefore = s.lag;
  s.lag = damp(s.lag, 0, speed > 1 ? ANIM.lagCatchMove : ANIM.lagCatchIdle, dt);
  const caught = Math.abs(lagBefore - s.lag);
  s.shuffle = damp(s.shuffle, clamp(Math.abs(s.lag) * 5, 0, 1) * (1 - moving), 10, dt);

  // --- gait phase: distance-driven so feet don't skate
  const grounded = 1 - s.air;
  const cycle = ANIM.strideBase + ANIM.stridePerSpeed * speed;
  s.phase = (s.phase + ((TAU * speed) / cycle) * dt * grounded + caught * 7) % (TAU * 64);
  const ph = s.phase;
  const gait = Math.max(moving, s.shuffle * 0.5) * grounded;
  const swingAmp = (ANIM.swingWalk + ANIM.swingRun * run) * gait;
  const kneeAmp = (ANIM.kneeWalk + ANIM.kneeRun * run) * gait;

  const legPose = (p: number): [number, number] => {
    let hip = Math.sin(p) * swingAmp * strideSign;
    // Knee folds through the swing (peaks just after toe-off) and gives a little on contact.
    let knee = -0.08 - kneeAmp * Math.max(0, Math.cos(p + 0.4)) - 0.22 * run * gait * Math.max(0, Math.cos(p - 2.1));
    // Crouch (plus landing squash): hips forward, knees folded.
    const c = clamp(s.crouch + Math.max(0, s.squash.x), 0, 1.4);
    hip += 0.95 * c;
    knee -= 1.6 * c;
    return [hip, knee];
  };
  let [hipL, kneeL] = legPose(ph);
  let [hipR, kneeR] = legPose(ph + Math.PI);

  // Slide: lead leg out straight, trailing leg folded under.
  if (s.slide > 0.001) {
    hipL = lerp(hipL, 1.25, s.slide);
    kneeL = lerp(kneeL, -0.15, s.slide);
    hipR = lerp(hipR, 0.25, s.slide);
    kneeR = lerp(kneeR, -1.75, s.slide);
  }

  // Airborne: tuck while rising, reach for the floor while falling.
  if (s.air > 0.001) {
    const fall = clamp(-s.rise, 0, 1);
    hipL = lerp(hipL, 0.75 - 0.45 * fall, s.air);
    kneeL = lerp(kneeL, -1.3 + 0.85 * fall, s.air);
    hipR = lerp(hipR, -0.3 + 0.2 * fall, s.air);
    kneeR = lerp(kneeR, -0.75 + 0.35 * fall, s.air);
  }

  // --- pelvis: drop until the supporting foot is on the floor
  const support = Math.max(reach(hipL, kneeL), reach(hipR, kneeR));
  const drop = (LEG - support) * grounded;
  const turn = s.legYaw + s.lag;
  const pelvisTwist = -Math.sin(ph) * 0.05 * run * gait * strideSign;
  f.body.position.y = -drop;
  f.body.rotation.set(0, turn * 0.5 + pelvisTwist, -Math.sin(ph) * 0.03 * run * gait);

  f.hipL.rotation.set(hipL, turn * 0.5, 0);
  f.hipR.rotation.set(hipR, turn * 0.5, 0);
  f.kneeL.rotation.x = kneeL;
  f.kneeR.rotation.x = kneeR;

  // --- chest
  stepSpring(s.recoil, 320, 24, dt);
  stepSpring(s.rock, 110, 13, dt);
  stepSpring(s.twist, 120, 12, dt);
  stepSpring(s.squash, 95, 12, dt);
  stepSpring(s.slash, 130, 15, dt);
  stepSpring(s.headSnap, 180, 14, dt);

  const breathe = Math.sin(s.t * 1.7 + s.seed) * 0.014 * (1 - run);
  let lean =
    -ANIM.runLean * clamp(s.fwd / 9, -0.6, 1) * grounded -
    clamp(s.accF * ANIM.accelLean, -0.22, 0.22) +
    breathe +
    s.rock.x * 0.16 -
    0.32 * clamp(s.crouch + Math.max(0, s.squash.x) * 0.6, 0, 1.3) +
    0.32 * s.slide +
    s.air * (0.08 * clamp(s.rise, 0, 1) - 0.06 * clamp(-s.rise, 0, 1)) -
    0.22 * s.lunge;
  lean = clamp(lean, -0.75, 0.5);
  const roll = clamp(
    -ANIM.strafeLean * clamp(s.side / 9, -1, 1) - s.accS * ANIM.accelRoll + Math.sin(ph) * 0.03 * run * gait,
    -0.3,
    0.3,
  );
  const counter = Math.sin(ph) * ANIM.counterTwist * run * gait * strideSign;
  const chestYawWorld = counter + s.twist.x * 0.22 + s.slash.x * 0.35;
  f.chest.rotation.set(lean, chestYawWorld - f.body.rotation.y, roll);
  // How far the shoulders are pitched/turned from the aim, for the arms to undo.
  const chestPitch = lean;

  // --- head: follows the aim, steadied against the torso
  f.head.rotation.set(s.pitch * 0.55 - chestPitch * 0.6 + s.headSnap.x * 0.08, -chestYawWorld * 0.6, -roll * 0.5);

  // --- cannon arm: on target, with recoil, gait bob and the blade slash
  const bob = Math.sin(ph * 2) * 0.03 * run * gait;
  f.armR.rotation.order = 'YXZ';
  f.armR.rotation.set(
    1.5 + s.pitch - chestPitch + bob - s.recoil.x * 0.05 + 0.3 * s.lunge,
    -chestYawWorld * 0.85 + s.slash.x * 0.9,
    0,
  );
  f.elbowR.rotation.x = s.recoil.x * 0.16 + Math.abs(s.slash.x) * 0.5;

  // --- claw arm: braces the cannon while fighting, pumps while sprinting
  s.pump = damp(s.pump, run * run * (s.aimHold > 0 ? 0 : 1) * grounded * (1 - s.slide), 5, dt);
  const braceX = 1.3 + s.pitch - chestPitch + bob * 0.8;
  const pumpX = 0.15 - Math.sin(ph) * 0.6 * strideSign;
  let lx = lerp(braceX, pumpX, s.pump);
  let lz = lerp(0.5, 0.12, s.pump);
  let le = lerp(0.25, 1.15, s.pump);
  // Out for balance in the air and on a slide.
  lx = lerp(lx, 0.7, s.air * 0.5);
  lz += 0.4 * s.air + 0.3 * s.slide;
  lx = lerp(lx, 0.25, s.slide * 0.8);
  f.armL.rotation.order = 'YXZ';
  f.armL.rotation.set(lx - s.recoil.x * 0.02, -chestYawWorld * 0.5 * (1 - s.pump), lz);
  f.elbowL.rotation.x = le + s.recoil.x * 0.04;
}

/** The old single-sine animation, kept for side-by-side comparison in the animation lab. */
export function animateLegacy(f: FrameModel, inp: AnimInput, dt: number): void {
  const s = f.anim;
  const sp = Math.hypot(inp.vel.x, inp.vel.z);
  s.phase += dt * sp * 1.25;
  const swing = inp.onGround ? Math.sin(s.phase) * Math.min(1, sp / 9) * 0.75 : 0.35;
  for (const o of [f.body, f.chest, f.hipL, f.hipR, f.kneeL, f.kneeR, f.armL, f.armR, f.elbowL, f.elbowR, f.head]) o.rotation.set(0, 0, 0);
  f.hipL.rotation.x = swing;
  f.hipR.rotation.x = inp.onGround ? -swing : -0.5;
  f.body.position.y = -inp.crouch * 0.6 * 0.55;
  if (inp.crouch > 0) {
    f.hipL.rotation.x -= 0.9;
    f.hipR.rotation.x -= 0.9;
  }
  f.head.rotation.x = inp.pitch * 0.6;
  f.armR.rotation.x = 1.5 + inp.pitch;
  f.armL.rotation.x = 1.3 + inp.pitch;
  f.armL.rotation.z = 0.5;
  f.body.rotation.z = Math.sin(s.phase * 0.5) * 0.02 * Math.min(1, sp / 9);
  if (inp.lunging) f.armR.rotation.x = 1.75 + inp.pitch;
}
