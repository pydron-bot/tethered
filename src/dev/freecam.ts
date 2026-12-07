// Dev free-fly camera: detached from every frame. WASD fly along the view,
// Space up, C down, Shift fast. Mouse look while the pointer is locked
// (playing), or drag on the view with the panel open / in watch mode.
// Client only: the sim never sees it (your own frame stands idle meanwhile).

import { clamp, wrapAngle, type V3 } from '../sim/math.ts';

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyC', 'ShiftLeft', 'ShiftRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export class FreeCam {
  on = false;
  pos: V3 = { x: 0, y: 10, z: 0 };
  yaw = 0;
  pitch = 0;
  speed = 14;
  private keys = new Set<string>();
  private drag = false;
  private skip = 0;

  constructor(private canvas: HTMLCanvasElement) {
    document.addEventListener('pointerlockchange', () => (this.skip = 1));
    canvas.addEventListener('mousedown', (e) => {
      if (this.on && document.pointerLockElement !== canvas && e.button === 0) this.drag = true;
    });
    window.addEventListener('mouseup', () => (this.drag = false));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('mousemove', (e) => {
      if (!this.on) return;
      const locked = document.pointerLockElement === this.canvas;
      if (!locked && !this.drag) return;
      if (locked && this.skip > 0) {
        this.skip--;
        return;
      }
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
      const k = locked ? 0.0022 : 0.004;
      this.yaw = wrapAngle(this.yaw - e.movementX * k);
      this.pitch = clamp(this.pitch - e.movementY * k, -1.55, 1.55);
    });
  }

  /** Start flying from where a camera is now. */
  enable(from: { position: V3; rotation: { x: number; y: number } }): void {
    this.on = true;
    this.pos = { x: from.position.x, y: from.position.y, z: from.position.z };
    this.yaw = from.rotation.y;
    this.pitch = clamp(from.rotation.x, -1.55, 1.55);
    this.keys.clear();
  }

  disable(): void {
    this.on = false;
    this.keys.clear();
    this.drag = false;
  }

  /** A key went down / up. True if the free camera took it (so nobody else should). */
  key(code: string, down: boolean): boolean {
    if (!this.on || !KEYS.has(code)) return false;
    if (down) this.keys.add(code);
    else this.keys.delete(code);
    return true;
  }

  /** Move by real time (flies the same with the sim paused or slowed). */
  update(dt: number): void {
    if (!this.on) return;
    const k = this.keys;
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const r = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const u = (k.has('Space') ? 1 : 0) - (k.has('KeyC') ? 1 : 0);
    const v = this.speed * (k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1) * dt;
    const cp = Math.cos(this.pitch);
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    this.pos.x += (-sy * cp * f + cy * r) * v;
    this.pos.y += (Math.sin(this.pitch) * f + u) * v;
    this.pos.z += (-cy * cp * f - sy * r) * v;
  }
}
