// A growable batch of coloured line segments for the debug overlays: one draw
// call, buffers reused frame to frame (they only grow, by doubling).

import * as THREE from 'three';

export class Lines {
  readonly obj: THREE.LineSegments;
  private pos: Float32Array;
  private col: Float32Array;
  private n = 0;
  private cap: number;
  private r = 1;
  private g = 1;
  private b = 1;

  constructor(cap: number, depthTest: boolean, opacity = 1) {
    this.cap = cap;
    this.pos = new Float32Array(cap * 3);
    this.col = new Float32Array(cap * 3);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, depthTest, depthWrite: false, transparent: opacity < 1 || !depthTest, opacity, fog: false, toneMapped: false });
    this.obj = new THREE.LineSegments(this.makeGeo(), mat);
    this.obj.frustumCulled = false;
    this.obj.renderOrder = depthTest ? 5 : 1000;
  }

  private makeGeo(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    return g;
  }

  clear(): void {
    this.n = 0;
  }

  /** Current colour (0xRRGGBB) times a brightness factor (fades). */
  color(hex: number, k = 1): this {
    this.r = (((hex >> 16) & 255) / 255) * k;
    this.g = (((hex >> 8) & 255) / 255) * k;
    this.b = ((hex & 255) / 255) * k;
    return this;
  }

  private vert(x: number, y: number, z: number): void {
    if (this.n >= this.cap) this.grow();
    const i = this.n * 3;
    this.pos[i] = x;
    this.pos[i + 1] = y;
    this.pos[i + 2] = z;
    this.col[i] = this.r;
    this.col[i + 1] = this.g;
    this.col[i + 2] = this.b;
    this.n++;
  }

  private grow(): void {
    this.cap *= 2;
    const p = new Float32Array(this.cap * 3);
    const c = new Float32Array(this.cap * 3);
    p.set(this.pos);
    c.set(this.col);
    this.pos = p;
    this.col = c;
    const old = this.obj.geometry;
    this.obj.geometry = this.makeGeo();
    old.dispose();
  }

  seg(ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    this.vert(ax, ay, az);
    this.vert(bx, by, bz);
  }

  /** A segment fading from the current colour at a to `k` × it at b (shows direction). */
  segFade(ax: number, ay: number, az: number, bx: number, by: number, bz: number, k: number): void {
    this.vert(ax, ay, az);
    const { r, g, b } = this;
    this.r *= k;
    this.g *= k;
    this.b *= k;
    this.vert(bx, by, bz);
    this.r = r;
    this.g = g;
    this.b = b;
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    this.seg(x0, y0, z0, x1, y0, z0);
    this.seg(x1, y0, z0, x1, y0, z1);
    this.seg(x1, y0, z1, x0, y0, z1);
    this.seg(x0, y0, z1, x0, y0, z0);
    this.seg(x0, y1, z0, x1, y1, z0);
    this.seg(x1, y1, z0, x1, y1, z1);
    this.seg(x1, y1, z1, x0, y1, z1);
    this.seg(x0, y1, z1, x0, y1, z0);
    this.seg(x0, y0, z0, x0, y1, z0);
    this.seg(x1, y0, z0, x1, y1, z0);
    this.seg(x1, y0, z1, x1, y1, z1);
    this.seg(x0, y0, z1, x0, y1, z1);
  }

  /** Small 3-axis cross. */
  cross(x: number, y: number, z: number, s: number): void {
    this.seg(x - s, y, z, x + s, y, z);
    this.seg(x, y - s, z, x, y + s, z);
    this.seg(x, y, z - s, x, y, z + s);
  }

  /** Circle in a plane: axis 'y' = horizontal, 'x' / 'z' = vertical. Arc from a0 to a1 (radians). */
  circle(cx: number, cy: number, cz: number, r: number, axis: 'x' | 'y' | 'z' = 'y', segs = 24, a0 = 0, a1 = Math.PI * 2): void {
    let px = 0;
    let py = 0;
    let pz = 0;
    for (let i = 0; i <= segs; i++) {
      const a = a0 + ((a1 - a0) * i) / segs;
      const c = Math.cos(a) * r;
      const s = Math.sin(a) * r;
      const x = axis === 'x' ? cx : cx + c;
      const y = axis === 'y' ? cy : cy + (axis === 'x' ? c : s);
      const z = axis === 'z' ? cz : axis === 'x' ? cz + s : cz + s;
      if (i > 0) this.seg(px, py, pz, x, y, z);
      px = x;
      py = y;
      pz = z;
    }
  }

  /** Upload what was drawn since clear(). */
  flush(): void {
    const g = this.obj.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    g.setDrawRange(0, this.n);
  }

  get count(): number {
    return this.n;
  }

  dispose(): void {
    this.obj.geometry.dispose();
    (this.obj.material as THREE.Material).dispose();
  }
}
