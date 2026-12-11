// Combat effects that outlive a particle: wall marks (bullet pits that cool
// from hot orange to soot, blast scorches), streaking sparks and expanding
// shockwave rings. Pooled; nothing here touches the sim.

import * as THREE from 'three';

/** HDR multiplier for additive effects so they cross the bloom threshold (post.ts LOOK.bloomThreshold). */
export const HDR = 2.4;

function markTexture(kind: 'pit' | 'scorch'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  if (kind === 'pit') {
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.18, 'rgba(10,8,6,0.95)');
    g.addColorStop(0.4, 'rgba(25,20,16,0.55)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    // Chipped rays.
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * Math.PI * 2;
      ctx.lineWidth = 1 + Math.random() * 2;
      ctx.beginPath();
      ctx.moveTo(64, 64);
      ctx.lineTo(64 + Math.cos(a) * (25 + Math.random() * 25), 64 + Math.sin(a) * (25 + Math.random() * 25));
      ctx.stroke();
    }
  } else {
    g.addColorStop(0, 'rgba(0,0,0,0.92)');
    g.addColorStop(0.35, 'rgba(8,6,5,0.75)');
    g.addColorStop(0.7, 'rgba(15,12,10,0.3)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 20 + Math.random() * 40;
      ctx.fillStyle = `rgba(0,0,0,${0.15 + Math.random() * 0.25})`;
      ctx.beginPath();
      ctx.arc(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, 2 + Math.random() * 6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Mark {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  glow: THREE.Mesh | null;
  glowMat: THREE.MeshBasicMaterial | null;
  age: number;
  life: number;
  hot: number;
}

const up = new THREE.Vector3(0, 0, 1);
const tmpN = new THREE.Vector3();
const tmpColor = new THREE.Color();

/** Decals on the map: oldest are recycled once the pool is full. */
export class Marks {
  private pits: Mark[] = [];
  private scorches: Mark[] = [];
  private next = { pit: 0, scorch: 0 };
  private plane = new THREE.PlaneGeometry(1, 1);

  constructor(
    scene: THREE.Scene,
    dot: THREE.Texture,
    touch: boolean,
  ) {
    const pitTex = markTexture('pit');
    const scorchTex = markTexture('scorch');
    const make = (tex: THREE.Texture, n: number, glow: boolean): Mark[] => {
      const out: Mark[] = [];
      for (let i = 0; i < n; i++) {
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, opacity: 0 });
        const mesh = new THREE.Mesh(this.plane, mat);
        mesh.visible = false;
        mesh.renderOrder = 1;
        scene.add(mesh);
        let g: THREE.Mesh | null = null;
        let gm: THREE.MeshBasicMaterial | null = null;
        if (glow) {
          gm = new THREE.MeshBasicMaterial({ map: dot, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
          g = new THREE.Mesh(this.plane, gm);
          g.scale.setScalar(0.55);
          g.position.z = 0.002;
          mesh.add(g);
        }
        out.push({ mesh, mat, glow: g, glowMat: gm, age: 0, life: 0, hot: 0 });
      }
      return out;
    };
    this.pits = make(pitTex, touch ? 60 : 160, true);
    this.scorches = make(scorchTex, touch ? 12 : 30, true);
  }

  /** A bullet pit at `pos` on a surface facing `normal`; `hot` 0..1 = how bright the fresh rim glows. */
  pit(pos: THREE.Vector3, normal: THREE.Vector3, size: number, hot: number, life = 14): void {
    this.place(this.pits[this.next.pit], pos, normal, size, hot, life);
    this.next.pit = (this.next.pit + 1) % this.pits.length;
  }

  scorch(pos: THREE.Vector3, normal: THREE.Vector3, size: number, life = 22): void {
    this.place(this.scorches[this.next.scorch], pos, normal, size, 1, life);
    this.next.scorch = (this.next.scorch + 1) % this.scorches.length;
  }

  private place(m: Mark, pos: THREE.Vector3, normal: THREE.Vector3, size: number, hot: number, life: number): void {
    tmpN.copy(normal).normalize();
    m.mesh.position.copy(pos).addScaledVector(tmpN, 0.012);
    m.mesh.quaternion.setFromUnitVectors(up, tmpN);
    m.mesh.rotateZ(Math.random() * Math.PI * 2);
    m.mesh.scale.setScalar(size * (0.8 + Math.random() * 0.4));
    m.mesh.visible = true;
    m.age = 0;
    m.life = life;
    m.hot = hot;
    m.mat.opacity = 0.9;
    if (m.glow && m.glowMat) {
      m.glow.visible = hot > 0.001;
      m.glowMat.color.setRGB(0, 0, 0);
    }
  }

  /** Wipe every mark (new match). */
  clear(): void {
    for (let i = 0; i < this.pits.length; i++) this.pits[i].mesh.visible = false;
    for (let i = 0; i < this.scorches.length; i++) this.scorches[i].mesh.visible = false;
  }

  private updateList(list: Mark[], dt: number): void {
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m.mesh.visible) continue;
      m.age += dt;
      if (m.age >= m.life) {
        m.mesh.visible = false;
        continue;
      }
      m.mat.opacity = 0.9 * Math.min(1, (m.life - m.age) / 2);
      if (m.glow && m.glowMat) {
        // Hot metal: white-orange, cooling to dull red, then hidden (about a second and a half).
        const k = Math.max(0, 1 - m.age / 1.5) * m.hot;
        if (k <= 0.001) {
          m.glow.visible = false;
        } else {
          m.glow.visible = true;
          m.glowMat.color.setRGB(3 * k * k + 1.2 * k, 0.9 * k * k * k + 0.25 * k * k, 0.25 * k * k * k).multiplyScalar(HDR * 0.6);
        }
      }
    }
  }

  update(dt: number): void {
    this.updateList(this.pits, dt);
    this.updateList(this.scorches, dt);
  }
}

interface Spark {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  max: number;
  r: number;
  g: number;
  b: number;
  len: number;
}

/** Fast streaks (one line segment each, stretched along their velocity): bullet sparks, shrapnel. */
export class Sparks {
  private sparks: Spark[] = [];
  private free: Spark[] = [];
  private geo = new THREE.BufferGeometry();
  private pos: Float32Array;
  private col: Float32Array;
  private lines: THREE.LineSegments;

  constructor(
    scene: THREE.Scene,
    private max = 400,
  ) {
    this.pos = new Float32Array(max * 6);
    this.col = new Float32Array(max * 6);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.lines = new THREE.LineSegments(this.geo, new THREE.LineBasicMaterial({ vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    this.lines.frustumCulled = false;
    scene.add(this.lines);
  }

  /** `n` sparks from `pos`, thrown mostly along `dir` (a surface normal) in a cone of `spread`. */
  emit(pos: THREE.Vector3, dir: THREE.Vector3, n: number, speed: number, color: number, spread = 0.8, life = 0.35, len = 0.03): void {
    const c = tmpColor.setHex(color).multiplyScalar(HDR * 1.3);
    for (let i = 0; i < n; i++) {
      if (this.sparks.length >= this.max) return;
      const s = this.free.pop() ?? { pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, max: 0, r: 0, g: 0, b: 0, len: 0 };
      s.pos.copy(pos);
      s.vel
        .set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
        .multiplyScalar(spread)
        .add(dir)
        .normalize()
        .multiplyScalar(speed * (0.4 + Math.random() * 0.8));
      s.life = s.max = life * (0.5 + Math.random() * 0.8);
      s.r = c.r;
      s.g = c.g;
      s.b = c.b;
      s.len = len;
      this.sparks.push(s);
    }
  }

  update(dt: number): void {
    let n = 0;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks[i] = this.sparks[this.sparks.length - 1];
        this.sparks.pop();
        this.free.push(s);
        continue;
      }
      s.vel.y -= 14 * dt;
      s.vel.multiplyScalar(Math.max(0, 1 - 1.2 * dt));
      s.pos.addScaledVector(s.vel, dt);
      const k = s.life / s.max;
      const o = n * 6;
      this.pos[o] = s.pos.x;
      this.pos[o + 1] = s.pos.y;
      this.pos[o + 2] = s.pos.z;
      this.pos[o + 3] = s.pos.x - s.vel.x * s.len;
      this.pos[o + 4] = s.pos.y - s.vel.y * s.len;
      this.pos[o + 5] = s.pos.z - s.vel.z * s.len;
      // Head bright, tail dimmer; cools (loses blue, then green) as it dies.
      this.col[o] = s.r * k;
      this.col[o + 1] = s.g * k * k;
      this.col[o + 2] = s.b * k * k * k;
      this.col[o + 3] = s.r * k * 0.25;
      this.col[o + 4] = s.g * k * k * 0.2;
      this.col[o + 5] = s.b * k * k * k * 0.15;
      n++;
    }
    this.geo.setDrawRange(0, n * 2);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.lines.visible = n > 0;
  }
}

interface Ring {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  size: number;
}

/** Expanding flat shockwave rings for blasts (lying on the ground or facing the camera). */
export class Shockwaves {
  private rings: Ring[] = [];

  constructor(scene: THREE.Scene) {
    const geo = new THREE.RingGeometry(0.82, 1, 48);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.rings.push({ mesh, mat, age: 0, life: 1, size: 1 });
    }
  }

  emit(pos: THREE.Vector3, radius: number, color: number, life = 0.35): void {
    const r = this.rings.reduce((a, b) => (a.age / a.life > b.age / b.life || !a.mesh.visible ? a : b));
    const ring = this.rings.find((x) => !x.mesh.visible) ?? r;
    ring.mesh.position.copy(pos);
    ring.mesh.rotation.set(-Math.PI / 2, 0, 0);
    ring.mesh.visible = true;
    ring.age = 0;
    ring.life = life;
    ring.size = radius;
    ring.mat.color.setHex(color).multiplyScalar(HDR);
  }

  update(dt: number): void {
    for (const r of this.rings) {
      if (!r.mesh.visible) continue;
      r.age += dt;
      const u = r.age / r.life;
      if (u >= 1) {
        r.mesh.visible = false;
        continue;
      }
      const e = 1 - (1 - u) * (1 - u) * (1 - u);
      r.mesh.scale.setScalar(0.2 + r.size * e);
      r.mat.opacity = (1 - u) * 0.8;
    }
  }
}
