// The night sky over the ore field, the refinery skyline round the arena, and
// the environment map (reflections + soft fill light) baked from the same sky.
// Night, a warm sodium haze on the horizon from the works, the gas giant low
// in the -x/-z quarter (the sun light comes from there too).

import * as THREE from 'three';
import { Rng } from '../sim/rng.ts';
import { gasGiant, softDot } from './textures.ts';

/** Sky colours (linear). Fog uses the horizon so distant walls fade into the haze, not into black. */
export const SKY = {
  zenith: new THREE.Color(0.004, 0.006, 0.016),
  mid: new THREE.Color(0.03, 0.03, 0.055),
  horizon: new THREE.Color(0.15, 0.085, 0.055),
  /** Extra glow towards the gas giant. */
  planetGlow: new THREE.Color(0.06, 0.05, 0.055),
  planetDir: new THREE.Vector3(-230, 120, -380).normalize(),
};

/** The fog colour: the sky just above the horizon (sRGB hex for THREE.Fog). */
export function fogColor(): THREE.Color {
  return SKY.horizon.clone().lerp(SKY.mid, 0.35);
}

const skyVert = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }`;

const skyFrag = /* glsl */ `
  uniform vec3 zenith, mid, horizon, planetGlow, planetDir;
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    // Haze band hugging the horizon, a slower falloff to the mid sky, then zenith.
    float band = exp(-max(h, 0.0) * 7.0);
    float up = smoothstep(0.05, 0.9, h);
    vec3 c = mix(mid, zenith, up);
    c = mix(c, horizon, band);
    // Below the horizon: dark ground haze (never seen much, but the env map is).
    c = mix(c, horizon * 0.35, smoothstep(0.0, -0.25, h));
    // The gas giant lights up its side of the sky.
    float pg = max(dot(d, planetDir), 0.0);
    c += planetGlow * (pow(pg, 6.0) * 1.4 + band * pow(pg, 2.0) * 0.8);
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

function skyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      zenith: { value: SKY.zenith },
      mid: { value: SKY.mid },
      horizon: { value: SKY.horizon },
      planetGlow: { value: SKY.planetGlow },
      planetDir: { value: SKY.planetDir },
    },
    vertexShader: skyVert,
    fragmentShader: skyFrag,
  });
}

/** Planet with a terminator (lit from the far star, upper left) and a hazy rim. */
function planet(dot: THREE.Texture): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    fog: false,
    uniforms: { map: { value: gasGiant() }, light: { value: new THREE.Vector3(0.75, 0.45, 0.5).normalize() } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() {
        vUv = uv;
        vN = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vV = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map; uniform vec3 light;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 base = texture2D(map, vUv).rgb;
        float lit = smoothstep(-0.15, 0.45, dot(vN, light));
        float rim = pow(1.0 - max(dot(vN, vV), 0.0), 3.0);
        vec3 c = base * (0.06 + 0.9 * lit) + vec3(0.9, 0.6, 0.45) * rim * (0.15 + 0.6 * lit);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(110, 48, 32), mat);
  body.rotation.z = 0.35;
  g.add(body);
  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: dot, color: new THREE.Color(0.5, 0.32, 0.25), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false, opacity: 0.5 }),
  );
  halo.scale.setScalar(330);
  halo.renderOrder = -1;
  g.add(halo);
  g.position.copy(SKY.planetDir).multiplyScalar(470);
  return g;
}

function stars(): THREE.Points {
  const rng = new Rng(7);
  const pts: number[] = [];
  const cols: number[] = [];
  for (let i = 0; i < 2200; i++) {
    const u = rng.next();
    const th = rng.next() * Math.PI * 2;
    // Fewer stars near the horizon (haze).
    const y = 0.08 + u * 0.92;
    const r = Math.sqrt(1 - y * y);
    pts.push(Math.cos(th) * r * 560, y * 560, Math.sin(th) * r * 560);
    const b = (0.35 + rng.next() * 0.65) * (0.3 + 0.7 * y);
    const warm = rng.next();
    cols.push(b * (0.85 + warm * 0.15), b * 0.9, b * (1 - warm * 0.15));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ size: 1.5, sizeAttenuation: false, vertexColors: true, fog: false, depthWrite: false }));
}

/**
 * The refinery works beyond the arena walls: stacks, gantry cranes, tank farms,
 * cooling towers — dark silhouettes against the horizon haze, with lit windows,
 * red aviation lights and slow smoke. Pure decoration, far outside play.
 */
export class Skyline {
  readonly group = new THREE.Group();
  private blinkers: { mat: THREE.SpriteMaterial; phase: number; rate: number }[] = [];
  private plumes: { s: THREE.Sprite; base: THREE.Vector3; t: number; life: number; size: number }[] = [];

  constructor(dot: THREE.Texture, radius: number, touch: boolean) {
    const rng = new Rng(31);
    const dark = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.012, 0.012, 0.016), fog: false });
    const windowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.8, 0.32), fog: false });
    const parts: THREE.BufferGeometry[] = [];
    const lit: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.rotateY(yaw);
      g.translate(x, y + h / 2, z);
      parts.push(g);
    };
    const cyl = (x: number, y: number, z: number, r0: number, r1: number, h: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(r1, r0, h, seg);
      g.translate(x, y + h / 2, z);
      parts.push(g);
    };
    const windows = (x: number, y: number, z: number, w: number, h: number, yaw: number, n: number) => {
      for (let i = 0; i < n; i++) {
        if (rng.next() < 0.45) continue;
        const g = new THREE.PlaneGeometry(rng.range(0.8, 2.2), 0.6);
        const ox = rng.range(-w / 2, w / 2);
        const oy = rng.range(0.15, 0.9) * h;
        g.translate(ox, oy, 0);
        g.rotateY(yaw);
        g.translate(x, y, z);
        lit.push(g);
      }
    };
    const blink = (pos: THREE.Vector3, color: number, size: number) => {
      const mat = new THREE.SpriteMaterial({ map: dot, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
      const s = new THREE.Sprite(mat);
      s.position.copy(pos);
      s.scale.setScalar(size);
      this.group.add(s);
      this.blinkers.push({ mat, phase: rng.next() * 10, rate: rng.range(0.6, 1.1) });
    };

    const n = 34;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rng.range(-0.06, 0.06);
      const r = radius + rng.range(10, 70);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const face = Math.atan2(-x, -z); // windows face the arena
      const kind = rng.next();
      if (kind < 0.25) {
        // Smoke stack(s).
        const h = rng.range(35, 70);
        cyl(x, 0, z, rng.range(2.2, 3.2), rng.range(1.4, 2), h);
        blink(new THREE.Vector3(x, h + 1, z), 0xff2a1a, 4);
        if (!touch || i % 2 === 0) this.plumes.push(...this.plumeAt(dot, new THREE.Vector3(x, h, z), rng));
      } else if (kind < 0.45) {
        // Gantry crane: two legs, a long boom, a cab.
        const h = rng.range(26, 40);
        const yaw = a + Math.PI / 2;
        const ox = Math.cos(yaw) * 6;
        const oz = -Math.sin(yaw) * 6;
        box(x - ox, 0, z - oz, 1.2, h, 1.2);
        box(x + ox, 0, z + oz, 1.2, h, 1.2);
        box(x + Math.cos(a) * 10, h, z + Math.sin(a) * 10, 2, 1.6, 36, -a + Math.PI / 2);
        box(x, h - 4, z, 4, 3.5, 4, face);
        windows(x + Math.sin(face) * 2.05, h - 4, z + Math.cos(face) * 2.05, 3, 3, face, 3);
        blink(new THREE.Vector3(x + Math.cos(a) * 27, h + 2, z + Math.sin(a) * 27), 0xff3020, 3);
      } else if (kind < 0.7) {
        // Tank farm.
        for (let k = 0; k < 3; k++) {
          const tx = x + rng.range(-12, 12);
          const tz = z + rng.range(-12, 12);
          cyl(tx, 0, tz, rng.range(5, 8), rng.range(5, 8), rng.range(8, 16), 16);
        }
      } else if (kind < 0.85) {
        // Processing block with lit windows.
        const w = rng.range(18, 34);
        const h = rng.range(14, 28);
        const d = rng.range(10, 18);
        box(x, 0, z, w, h, d, face);
        windows(x + Math.sin(face) * (d / 2 + 0.1), 0, z + Math.cos(face) * (d / 2 + 0.1), w, h, face, 14);
        blink(new THREE.Vector3(x, h + 0.5, z), 0xff3020, 2.5);
      } else {
        // Cooling tower: hyperbolic-ish.
        const h = rng.range(30, 45);
        cyl(x, 0, z, 13, 8, h * 0.6, 20);
        cyl(x, h * 0.6, z, 8, 9.5, h * 0.4, 20);
        if (!touch) this.plumes.push(...this.plumeAt(dot, new THREE.Vector3(x, h, z), rng, 3));
      }
    }
    // A low wall of junk between buildings so the horizon line is never bare.
    for (let i = 0; i < 70; i++) {
      const a = rng.next() * Math.PI * 2;
      const r = radius + rng.range(0, 25);
      box(Math.cos(a) * r, 0, Math.sin(a) * r, rng.range(6, 20), rng.range(4, 12), rng.range(6, 14), rng.next() * Math.PI);
    }
    const merge = (gs: THREE.BufferGeometry[]) => {
      // Strip to position only so differently-built geometries merge.
      const out = new THREE.BufferGeometry();
      let n2 = 0;
      for (const g of gs) n2 += (g.index ? g.index.count : g.getAttribute('position').count) * 3;
      const arr = new Float32Array(n2);
      let o = 0;
      for (const g of gs) {
        const ng = g.index ? g.toNonIndexed() : g;
        const p = ng.getAttribute('position').array as Float32Array;
        arr.set(p, o);
        o += p.length;
        g.dispose();
      }
      out.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      out.computeBoundingSphere();
      return out;
    };
    const sil = new THREE.Mesh(merge(parts), dark);
    sil.userData.noAO = true;
    this.group.add(sil);
    if (lit.length) {
      const w = new THREE.Mesh(merge(lit), windowMat);
      w.userData.noAO = true;
      (windowMat as THREE.MeshBasicMaterial).side = THREE.DoubleSide;
      this.group.add(w);
    }
  }

  private plumeAt(dot: THREE.Texture, top: THREE.Vector3, rng: Rng, n = 5): { s: THREE.Sprite; base: THREE.Vector3; t: number; life: number; size: number }[] {
    const out = [];
    for (let i = 0; i < n; i++) {
      const mat = new THREE.SpriteMaterial({ map: dot, color: new THREE.Color(0.16, 0.11, 0.085), transparent: true, depthWrite: false, fog: false, opacity: 0 });
      const s = new THREE.Sprite(mat);
      this.group.add(s);
      const life = rng.range(14, 22);
      out.push({ s, base: top.clone(), t: (i / n) * life, life, size: rng.range(14, 22) });
    }
    return out;
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) (m.material as THREE.Material).dispose();
    });
  }

  update(dt: number, time: number): void {
    for (const b of this.blinkers) b.mat.opacity = Math.sin(time * b.rate * 3 + b.phase) > 0.7 ? 1 : 0.08;
    for (const p of this.plumes) {
      p.t = (p.t + dt) % p.life;
      const u = p.t / p.life;
      // Rise and drift downwind (+x), swelling, fading in then out.
      p.s.position.set(p.base.x + u * 40, p.base.y + u * 30, p.base.z + u * 8);
      p.s.scale.setScalar(p.size * (0.5 + u * 1.6));
      p.s.material.opacity = Math.min(1, u * 6) * (1 - u) * 0.35;
    }
  }
}

/** Sky dome, stars, planet: added to `scene`. Returns what needs per-frame updates. */
export function buildSky(scene: THREE.Scene): void {
  const dot = softDot();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), skyMaterial());
  sky.renderOrder = -2;
  sky.userData.noAO = true;
  scene.add(sky);
  const st = stars();
  st.renderOrder = -1;
  scene.add(st);
  const pl = planet(dot);
  pl.traverse((o) => (o.userData.noAO = true));
  scene.add(pl);
}

/**
 * Bake an environment map from the same sky, plus the light sources a frame's
 * plating should catch: sodium floods round the walls, the planet, a dark
 * ground. Used for reflections and soft fill (scene.environment).
 */
export function buildEnvironment(gl: THREE.WebGLRenderer): THREE.Texture {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMaterialLinear()));
  const lamp = (x: number, y: number, z: number, w: number, h: number, c: THREE.Color) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  // Ring of warm floods above the walls, brighter on the planet side.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.3;
    lamp(Math.cos(a) * 60, 22, Math.sin(a) * 60, 14, 5, new THREE.Color(2.2, 1.3, 0.6));
  }
  // The planet's reflected light.
  const pd = SKY.planetDir.clone().multiplyScalar(80);
  lamp(pd.x, pd.y, pd.z, 40, 40, new THREE.Color(0.5, 0.36, 0.32));
  // Ground: dark concrete catching a little lamp light.
  const ground = new THREE.Mesh(new THREE.CircleGeometry(95, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.03, 0.026, 0.022) }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -4;
  env.add(ground);
  const pmrem = new THREE.PMREMGenerator(gl);
  const rt = pmrem.fromScene(env, 0.02);
  pmrem.dispose();
  env.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });
  return rt.texture;
}

/** Same sky for the env bake: linear output, no tone mapping (PMREM keeps HDR). */
function skyMaterialLinear(): THREE.ShaderMaterial {
  const m = skyMaterial();
  m.fragmentShader = skyFrag.replace('#include <tonemapping_fragment>', '').replace('#include <colorspace_fragment>', '');
  return m;
}
