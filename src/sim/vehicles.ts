// Vehicles (Planetside step 2). Data, tuning and hit geometry; World (world.ts)
// owns the list and steps them. No three.js, no DOM.
//
// The Runner (`bike`) is a one-seat hover bike for crossing open maps: fast,
// no gun, its rider sits up top in the open (shoot the rider or the bike).
// Steering follows where the rider looks (Halo-style): W throttle, S brake and
// reverse, E gets on and off. It runs down enemy frames at speed.
//
// Hits: hitscan takes `smallArms` of its damage on a vehicle, blasts
// `blastMult`, Tripmines `mineMult`. At 0 health it wrecks (a blast of its own,
// credited to whoever did it), and its pad builds a new one after `respawn`.
// Left alone away from its pad for `abandon` seconds, it's recalled.
//
// The Bastion (`apc`) is a two-seat armoured carrier: a driver and a gunner on
// the roof autocannon (hitscan, heats up). Its crew is enclosed (shots stop on
// the hull). Stopped, the driver deploys it (F / pad Y): then it can't move and
// it's a spawn point for its side (World.spawn) until it's packed up or wrecked.

import { clamp, rayBox, type Box, type RayHit, type V3 } from './math.ts';

export type VehicleKind = 'bike' | 'apc';

/** Where a vehicle is built (GameMap.vehicles): one vehicle per pad. */
export interface VehiclePad {
  kind: VehicleKind;
  /** Owning side (-1 neutral). Anyone can take an empty vehicle; it changes sides with its driver. */
  team: number;
  /** Ground under the vehicle's centre. */
  pos: V3;
  yaw: number;
}

export interface Vehicle {
  id: number;
  kind: VehicleKind;
  /** Pad index it was built at. */
  pad: number;
  team: number;
  /** Ground contact under its centre (the Collider moves it like a frame, with `radius`). */
  pos: V3;
  prevPos: V3;
  vel: V3;
  onGround: boolean;
  height: number;
  radius: number;
  yaw: number;
  prevYaw: number;
  /** Visual only: nose up/down to the ground, lean into turns (rad). */
  pitch: number;
  roll: number;
  health: number;
  /** Player id driving, or -1. */
  driver: number;
  /** Player id on the gun (vehicles with a gunner seat), or -1. */
  gunner: number;
  /** Turret aim (world yaw / pitch), its refire clock and heat (0..1; `overheated` locks it until it cools). */
  gunYaw: number;
  gunPitch: number;
  gunT: number;
  heat: number;
  overheated: boolean;
  /** Deployed as a spawn point (can't move). */
  deployed: boolean;
  /** When the driver last got off (the abandon clock). */
  leftAt: number;
  /** Throttle this tick (-1..1), for the engine sound and the thrusters' glow. */
  throttle: number;
  dead: boolean;
}

/** The gunner's weapon (kinds with a gunner seat). */
export interface VehicleGun {
  /** Gunner seat (feet) above the vehicle's ground point and behind its centre; the muzzle height. */
  seatUp: number;
  seatBack: number;
  muzzleUp: number;
  damage: number;
  headMult: number;
  refire: number;
  spread: number;
  range: number;
  /** Damage × against vehicles (an anti-vehicle gun as much as anti-frame). */
  vsVehicle: number;
  /** Heat per shot, cooling per second; overheated it locks until heat is below `resume`. */
  heatPer: number;
  cool: number;
  resume: number;
  /** Turret turn rate (rad/s). */
  turn: number;
}

export interface VehicleTuning {
  name: string;
  /** Collision: half-width (the Collider's square body) and height; the hull is `length` long (nose/tail checked too). */
  radius: number;
  height: number;
  length: number;
  width: number;
  hitHeight: number;
  health: number;
  maxSpeed: number;
  reverse: number;
  accel: number;
  brake: number;
  /** Speed lost per second with no throttle (m/s²). */
  coast: number;
  /** Turn rate (rad/s) standing still, and at top speed. */
  turn: number;
  turnFast: number;
  /** Sideways slip removed per second on the ground (1/s): high = grippy. */
  grip: number;
  /** Driver: feet this far above the vehicle's ground point, and how tall they sit. */
  seat: number;
  riderHeight: number;
  /** Crew inside: shots and blasts stop on the hull, never reach them. */
  enclosed: boolean;
  /** Damage taken, × the hit's: bullets, blasts, Tripmines. */
  smallArms: number;
  blastMult: number;
  mineMult: number;
  /** Runs a frame down above this speed (m/s); damage = speed × ramDamage. */
  ramSpeed: number;
  ramDamage: number;
  /** Hitting a wall losing more than crashSpeed (m/s) hurts it: × crashDamage per m/s over. */
  crashSpeed: number;
  crashDamage: number;
  /** Wreck blast. */
  wreckRadius: number;
  wreckDamage: number;
  /** Seconds until the pad builds a new one; seconds left alone before it's recalled. */
  respawn: number;
  abandon: number;
  /** How close (m) to the hull you must be to get in. */
  reach: number;
  gun?: VehicleGun;
  /** Can deploy as a spawn point. */
  deploys?: boolean;
  /** Damage × taken while deployed (anchored, the spawn bay open). */
  deployedMult?: number;
}

/** Tuning per kind (read at use: the dev panel can change it). */
export const VEHICLES: Record<VehicleKind, VehicleTuning> = {
  bike: {
    name: 'Runner',
    radius: 0.7,
    height: 1.0,
    length: 2.6,
    width: 1.1,
    hitHeight: 1.15,
    health: 420,
    maxSpeed: 25,
    reverse: 7,
    accel: 11,
    brake: 28,
    coast: 2.5,
    turn: 2.8,
    turnFast: 1.5,
    grip: 9,
    seat: 0.55,
    riderHeight: 1.25,
    enclosed: false,
    smallArms: 0.55,
    blastMult: 1.6,
    mineMult: 3,
    ramSpeed: 9,
    ramDamage: 7,
    crashSpeed: 11,
    crashDamage: 14,
    wreckRadius: 5,
    wreckDamage: 75,
    respawn: 20,
    abandon: 40,
    reach: 2.6,
  },
  apc: {
    name: 'Bastion',
    radius: 1.45,
    height: 2.1,
    length: 5.6,
    width: 2.9,
    hitHeight: 2.5,
    health: 1400,
    maxSpeed: 15,
    reverse: 6,
    accel: 5.5,
    brake: 16,
    coast: 2,
    turn: 1.5,
    turnFast: 0.9,
    grip: 7,
    seat: 0.6,
    riderHeight: 1.25,
    enclosed: true,
    smallArms: 0.35,
    blastMult: 1.3,
    mineMult: 2.2,
    ramSpeed: 6,
    ramDamage: 13,
    crashSpeed: 9,
    crashDamage: 25,
    wreckRadius: 8,
    wreckDamage: 110,
    respawn: 45,
    abandon: 60,
    reach: 3.4,
    gun: {
      seatUp: 1.6,
      seatBack: 0.9,
      muzzleUp: 3.0,
      damage: 16,
      headMult: 1.5,
      refire: 0.14,
      spread: 0.012,
      range: 160,
      vsVehicle: 3,
      heatPer: 0.08,
      cool: 0.3,
      resume: 0.35,
      turn: 4,
    },
    deploys: true,
    deployedMult: 1.8,
  },
};

/** Seats a vehicle of this kind has (driver, and a gunner if it has a gun). */
export function seatsOf(v: { kind: VehicleKind }): number {
  return VEHICLES[v.kind].gun ? 2 : 1;
}

/** Where the gun fires from (world), turned with the hull. */
export function muzzleOf(v: Vehicle): V3 {
  const g = VEHICLES[v.kind].gun!;
  const f = forwardOf(v.yaw);
  return { x: v.pos.x - f.x * g.seatBack, y: v.pos.y + g.muzzleUp, z: v.pos.z - f.z * g.seatBack };
}

export function tuningOf(v: { kind: VehicleKind }): VehicleTuning {
  return VEHICLES[v.kind];
}

/** Nose direction (yaw 0 faces -z, like frames). */
export function forwardOf(yaw: number): { x: number; z: number } {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/** Right-hand direction. */
export function rightOf(yaw: number): { x: number; z: number } {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) };
}

/** Axis-aligned box around the (yawed) hull: blasts, mines, ramming broadphase. */
export function vehicleBox(v: Vehicle): Box {
  const T = tuningOf(v);
  const s = Math.abs(Math.sin(v.yaw));
  const c = Math.abs(Math.cos(v.yaw));
  const hx = (s * T.length + c * T.width) / 2;
  const hz = (c * T.length + s * T.width) / 2;
  return { min: { x: v.pos.x - hx, y: v.pos.y + 0.1, z: v.pos.z - hz }, max: { x: v.pos.x + hx, y: v.pos.y + T.hitHeight, z: v.pos.z + hz } };
}

/** A ray against the hull as an oriented box (turned with the vehicle). */
export function rayVehicle(o: V3, d: V3, v: Vehicle, maxT: number, pad = 0): RayHit | null {
  const T = tuningOf(v);
  // Into the hull's frame: rotate by -yaw around its centre, so the nose runs along -z.
  const c = Math.cos(v.yaw);
  const s = Math.sin(v.yaw);
  const rx = o.x - v.pos.x;
  const rz = o.z - v.pos.z;
  const lo = { x: c * rx - s * rz, y: o.y - v.pos.y, z: s * rx + c * rz };
  const ld = { x: c * d.x - s * d.z, y: d.y, z: s * d.x + c * d.z };
  const hw = T.width / 2 + pad;
  const hl = T.length / 2 + pad;
  const hit = rayBox(lo, ld, { min: { x: -hw, y: 0.1 - pad, z: -hl }, max: { x: hw, y: T.hitHeight + pad, z: hl } }, maxT);
  if (!hit) return null;
  // Normal back to the world.
  const n = hit.normal;
  return { t: hit.t, normal: { x: c * n.x + s * n.z, y: n.y, z: -s * n.x + c * n.z } };
}

/** Distance (XZ) from a point to the hull's centre line, and whether it's alongside it. */
export function hullDistXZ(v: Vehicle, p: V3): number {
  const T = tuningOf(v);
  const f = forwardOf(v.yaw);
  const dx = p.x - v.pos.x;
  const dz = p.z - v.pos.z;
  const along = clamp(dx * f.x + dz * f.z, -T.length / 2, T.length / 2);
  return Math.hypot(dx - f.x * along, dz - f.z * along);
}
