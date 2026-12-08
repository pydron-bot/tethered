// Keyboard + mouse (and game controllers, via padFrame) → sim Input. Pointer lock for mouse look.
// Mouse: left fire, right aim down sights (held), middle alt-fire (or E).
// Dodge: double-tap a direction, or Shift + direction. Crouch is C, never Ctrl
// (Ctrl+W closes the browser tab).

import { clamp, wrapAngle } from '../sim/math.ts';
import { SPAWN_HAS, W, WEAPONS } from '../sim/weapons.ts';
import { BTN, dodgeDir, lookRate, turning, type Pad } from './gamepad.ts';
import { Dodge, idleInput, type Input } from '../sim/world.ts';

const DOUBLE_TAP = 0.25;

export class InputState {
  yaw = 0;
  pitch = 0;
  sensitivity = 1;
  invertY = false;
  /** Look-speed scale while aiming down sights (the renderer sets it from the zoom). */
  aimScale = 1;
  private keys = new Set<string>();
  private buttons = 0;
  private dodgeQueued = 0;
  private weaponQueued = -1;
  /** Role ability (F), pressed since the last sample. */
  private abilityQueued = false;
  /**
   * Vehicles: main.ts sets `canUse` each frame (a free vehicle in reach, or riding).
   * Then E (pad X) gets on / off instead of alt-fire (reload); `eUse` keeps that
   * press from also firing the alt while E stays held.
   */
  canUse = false;
  private useQueued = false;
  private eUse = false;
  private lastTap: Record<string, number> = {};
  private lastWeapon = 0;
  currentWeapon = 0;
  scoreboard = false;
  enabled = false;
  private skipMoves = 0;
  /** Your frame is down in a match with roles: D-pad ← → pick the next role (main.ts) instead of weapons. */
  downed = false;
  /** Right-stick look speed (menu setting "Stick"). */
  stickSens = 1;
  /** The player's last input came from a controller (hints show pad buttons; no pointer lock needed). */
  padActive = false;
  /** What the controller holds this frame (padFrame), merged with the keyboard in sample(). */
  private pad = { mx: 0, mz: 0, fire: false, alt: false, ads: false, jump: false, crouch: false, reload: false, throw: false, throwAlt: false, board: false };
  private boostT = 0;

  constructor(private target: HTMLElement) {
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.buttons = 0;
    });
    target.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      this.padActive = false;
      this.buttons |= 1 << e.button;
      e.preventDefault();
    });
    window.addEventListener('mouseup', (e) => {
      this.buttons &= ~(1 << e.button);
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    // Middle click: no autoscroll / paste.
    target.addEventListener('auxclick', (e) => e.preventDefault());
    // Chrome sends a mousemove with a bogus, huge delta right as pointer lock engages
    // (and occasionally later): skip the first one and any absurd jump.
    document.addEventListener('pointerlockchange', () => (this.skipMoves = 1));
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || document.pointerLockElement !== this.target) return;
      if (this.skipMoves > 0) {
        this.skipMoves--;
        return;
      }
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
      this.padActive = false;
      const k = 0.0022 * this.sensitivity * this.aimScale;
      this.yaw = wrapAngle(this.yaw - e.movementX * k);
      this.pitch = clamp(this.pitch - e.movementY * k * (this.invertY ? -1 : 1), -1.5, 1.5);
    });
    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled) return;
        this.cycleWeapon(e.deltaY > 0 ? 1 : -1);
      },
      { passive: true },
    );
  }

  /** Which weapons the player holds with ammo (kept up to date by the game loop). */
  owned = [...SPAWN_HAS];

  /** Next (1) or previous (−1) weapon you actually have. */
  private cycleWeapon(dir: number): void {
    let w = this.weaponQueued >= 0 ? this.weaponQueued : this.currentWeapon;
    const n = WEAPONS.length;
    for (let i = 0; i < n; i++) {
      w = (((w + dir) % n) + n) % n;
      if (this.owned[w]) break;
    }
    this.weaponQueued = w;
  }

  /**
   * Controller, once per rendered frame (look is integrated over `dt` like mouse
   * look). LS move · RS look · L3 dodge · R3 Arc Blade · RT fire · LT aim ·
   * RB alt-fire · LB throw (hold to cook) · D-pad ↓ alt throw · A jump ·
   * B crouch/slide · X reload · Y role ability · D-pad ↑ last weapon ·
   * D-pad ← → weapons (roles while down) · Back scores.
   */
  padFrame(pad: Pad, dt: number, live = true): void {
    const P = this.pad;
    if (!live || !this.enabled || !pad.present) {
      P.mx = P.mz = 0;
      P.fire = P.alt = P.ads = P.jump = P.crouch = P.reload = P.throw = P.throwAlt = P.board = false;
      this.boostT = 0;
      return;
    }
    if (pad.active()) this.padActive = true;
    const m = pad.move();
    P.mx = m.x;
    P.mz = -m.y;
    const look = pad.look();
    this.boostT = turning(look) ? this.boostT + dt : 0;
    const rate = lookRate(look, this.boostT);
    const k = this.stickSens * this.aimScale * dt;
    this.yaw = wrapAngle(this.yaw - rate.yaw * k);
    this.pitch = clamp(this.pitch - rate.pitch * k * (this.invertY ? -1 : 1), -1.5, 1.5);
    P.fire = pad.down(BTN.RT);
    P.ads = pad.down(BTN.LT);
    P.alt = pad.down(BTN.RB);
    P.jump = pad.down(BTN.A);
    P.crouch = pad.down(BTN.B);
    P.reload = pad.down(BTN.X) && !this.canUse;
    if (pad.pressed(BTN.X) && this.canUse) this.useQueued = true;
    P.throw = pad.down(BTN.LB);
    P.throwAlt = pad.down(BTN.Down);
    P.board = pad.down(BTN.Back);
    if (pad.pressed(BTN.LS)) this.dodgeQueued = dodgeDir(m);
    if (pad.pressed(BTN.Y)) this.abilityQueued = true;
    if (pad.pressed(BTN.Up)) this.weaponQueued = this.lastWeapon;
    if (pad.pressed(BTN.RS)) this.weaponQueued = W.Blade;
    if (!this.downed && pad.pressed(BTN.Left)) this.cycleWeapon(-1);
    if (!this.downed && pad.pressed(BTN.Right)) this.cycleWeapon(1);
  }

  /** Scores held (Tab, or Back on a controller). */
  get board(): boolean {
    return this.scoreboard || (this.enabled && this.pad.board);
  }

  lock(): void {
    // Returns a promise in newer browsers; a refusal (e.g. too soon after Esc) just means click again.
    const r = this.target.requestPointerLock?.() as unknown as Promise<void> | undefined;
    r?.catch?.(() => {});
  }

  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (!this.enabled) return;
    this.padActive = false;
    const c = e.code;
    if (c === 'Tab') {
      this.scoreboard = down;
      e.preventDefault();
      return;
    }
    if (['Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(c)) e.preventDefault();
    if (down && !e.repeat) {
      const now = performance.now() / 1000;
      const dir = this.dirOf(c);
      if (dir) {
        if (now - (this.lastTap[c] ?? -9) < DOUBLE_TAP) this.dodgeQueued = dir;
        this.lastTap[c] = now;
        if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) this.dodgeQueued = dir;
      }
      if (c === 'ShiftLeft' || c === 'ShiftRight') this.dodgeQueued = this.heldDir() || Dodge.Forward;
      if (c === 'Digit1') this.weaponQueued = 0;
      if (c === 'Digit2') this.weaponQueued = 1;
      if (c === 'Digit3') this.weaponQueued = 2;
      if (c === 'Digit4') this.weaponQueued = 3;
      if (c === 'Digit5') this.weaponQueued = 4;
      if (c === 'Digit6') this.weaponQueued = 5;
      if (c === 'Digit7') this.weaponQueued = 6;
      if (c === 'Digit8') this.weaponQueued = 7;
      if (c === 'KeyQ') this.weaponQueued = this.lastWeapon;
      if (c === 'KeyF') this.abilityQueued = true;
      if (c === 'KeyE' && this.canUse) {
        this.useQueued = true;
        this.eUse = true;
      }
    }
    if (!down && c === 'KeyE') this.eUse = false;
    if (down) this.keys.add(c);
    else this.keys.delete(c);
  }

  private dirOf(c: string): number {
    if (c === 'KeyW' || c === 'ArrowUp') return Dodge.Forward;
    if (c === 'KeyS' || c === 'ArrowDown') return Dodge.Back;
    if (c === 'KeyA' || c === 'ArrowLeft') return Dodge.Left;
    if (c === 'KeyD' || c === 'ArrowRight') return Dodge.Right;
    return 0;
  }

  private heldDir(): number {
    const k = this.keys;
    if (k.has('KeyA') || k.has('ArrowLeft')) return Dodge.Left;
    if (k.has('KeyD') || k.has('ArrowRight')) return Dodge.Right;
    if (k.has('KeyS') || k.has('ArrowDown')) return Dodge.Back;
    if (k.has('KeyW') || k.has('ArrowUp')) return Dodge.Forward;
    return 0;
  }

  /** Input for one sim tick (consumes queued dodge / weapon switch). */
  sample(): Input {
    const inp = idleInput(this.yaw, this.pitch);
    if (!this.enabled) return inp;
    const k = this.keys;
    const P = this.pad;
    inp.mz = clamp((k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + P.mz, -1, 1);
    inp.mx = clamp((k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + P.mx, -1, 1);
    inp.jump = k.has('Space') || P.jump;
    inp.crouch = k.has('KeyC') || P.crouch;
    // Button bits: 1 left, 2 middle, 4 right.
    inp.fire = (this.buttons & 1) !== 0 || P.fire;
    inp.alt = (this.buttons & 2) !== 0 || (k.has('KeyE') && !this.eUse) || P.alt;
    inp.ads = (this.buttons & 4) !== 0 || P.ads;
    inp.reload = k.has('KeyR') || P.reload;
    inp.throw = k.has('KeyG') || P.throw;
    inp.throwAlt = k.has('KeyB') || P.throwAlt;
    inp.dodge = this.dodgeQueued;
    this.dodgeQueued = 0;
    inp.ability = this.abilityQueued;
    this.abilityQueued = false;
    inp.use = this.useQueued;
    this.useQueued = false;
    if (this.weaponQueued >= 0) {
      if (this.weaponQueued !== this.currentWeapon) this.lastWeapon = this.currentWeapon;
      inp.weapon = this.weaponQueued;
      this.weaponQueued = -1;
    }
    return inp;
  }

  reset(yaw: number): void {
    this.yaw = yaw;
    this.pitch = 0;
    this.keys.clear();
    this.buttons = 0;
    this.dodgeQueued = 0;
    this.weaponQueued = -1;
    this.boostT = 0;
    this.abilityQueued = false;
    this.useQueued = false;
    this.eUse = false;
  }
}
