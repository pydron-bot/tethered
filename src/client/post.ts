// Post-processing: the world and the viewmodel go into an HDR target, then
// ambient occlusion (world only), bloom and a final grade (tone map, colour
// grade, vignette). Three quality levels, picked in the menu:
//   high   — MSAA HDR target, GTAO, bloom, grade (desktop default)
//   medium — HDR target, bloom, grade (phones/tablets default)
//   low    — straight to the screen like before post existed (weak devices)

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

export type Quality = 'high' | 'medium' | 'low';
export const QUALITIES: Quality[] = ['high', 'medium', 'low'];

/** Look tunables (bloom and grade), shared by every quality level that has them. */
export const LOOK = {
  bloomStrength: 0.45,
  bloomRadius: 0.45,
  /** Linear HDR level where bloom starts: lit surfaces stay under it, emissives and flashes go over. */
  bloomThreshold: 1.1,
  /** Grade: contrast around mid grey, saturation, a cool lift in the shadows, warm gain in the highlights. */
  contrast: 1.08,
  saturation: 1.06,
  lift: new THREE.Vector3(0.006, 0.01, 0.022),
  gain: new THREE.Vector3(1.03, 1.0, 0.96),
  vignette: 0.32,
  aoRadius: 0.9,
  aoIntensity: 0.85,
};

/** Tone-mapped sRGB in → graded sRGB out (runs after OutputPass). */
const GradeShader = {
  name: 'TetherGrade',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    contrast: { value: LOOK.contrast },
    saturation: { value: LOOK.saturation },
    lift: { value: LOOK.lift },
    gain: { value: LOOK.gain },
    vignette: { value: LOOK.vignette },
    aspect: { value: 16 / 9 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float contrast, saturation, vignette, aspect;
    uniform vec3 lift, gain;
    varying vec2 vUv;
    void main() {
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 c = t.rgb;
      c = (c - 0.5) * contrast + 0.5;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, saturation);
      c = c * gain + lift * (1.0 - l);
      vec2 d = (vUv - 0.5) * vec2(aspect, 1.0);
      c *= 1.0 - vignette * smoothstep(0.35, 1.05, length(d));
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), t.a);
    }`,
};

/** GTAO that leaves out sprites, points, lines and see-through meshes (particles, beams, glows, gates). */
class SolidGTAOPass extends GTAOPass {
  private hidden: THREE.Object3D[] = [];
  _overrideVisibility(): void {
    this.hidden = [];
    this.scene.traverse((o) => {
      if (!o.visible) return;
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      const seeThrough = m && (Array.isArray(m) ? m.some((x) => x.transparent) : m.transparent);
      if ((o as THREE.Sprite).isSprite || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || seeThrough || o.userData.noAO) {
        o.visible = false;
        this.hidden.push(o);
      }
    });
  }
  _restoreVisibility(): void {
    for (const o of this.hidden) o.visible = true;
    this.hidden = [];
  }
}

export class Post {
  readonly quality: Quality;
  private composer: EffectComposer | null = null;
  private worldPass!: RenderPass;
  private vmPass!: RenderPass;
  private ao: SolidGTAOPass | null = null;
  private bloom!: UnrealBloomPass;
  private grade!: ShaderPass;

  constructor(
    private gl: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    vmScene: THREE.Scene,
    vmCam: THREE.PerspectiveCamera,
    quality: Quality,
  ) {
    this.quality = quality;
    if (quality === 'low') return;
    const size = gl.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: quality === 'high' ? 4 : 0,
    });
    const composer = new EffectComposer(gl, target);
    this.worldPass = new RenderPass(scene, camera);
    composer.addPass(this.worldPass);
    if (quality === 'high') {
      this.ao = new SolidGTAOPass(scene, camera, size.x, size.y);
      this.ao.updateGtaoMaterial({ radius: LOOK.aoRadius, distanceExponent: 1.5, thickness: 1.5, scale: 1, samples: 12 });
      this.ao.updatePdMaterial({ radius: 6, rings: 2, samples: 12 });
      this.ao.blendIntensity = LOOK.aoIntensity;
      composer.addPass(this.ao);
    }
    this.vmPass = new RenderPass(vmScene, vmCam);
    this.vmPass.clear = false;
    this.vmPass.clearDepth = true;
    composer.addPass(this.vmPass);
    // Bloom at half resolution is plenty (it's all blur) and much cheaper.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), LOOK.bloomStrength, LOOK.bloomRadius, LOOK.bloomThreshold);
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    composer.addPass(this.grade);
    this.composer = composer;
  }

  /** Has its own pipeline (false = the renderer draws straight to the screen). */
  get active(): boolean {
    return this.composer !== null;
  }

  setSize(w: number, h: number): void {
    if (!this.composer) return;
    const pr = this.gl.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.bloom.resolution.set((w * pr) / 2, (h * pr) / 2);
    this.grade.uniforms.aspect.value = w / Math.max(1, h);
  }

  /** Draw a frame; `viewmodel` = draw the first-person gun on top. */
  render(dt: number, viewmodel: boolean): void {
    if (!this.composer) return;
    this.vmPass.enabled = viewmodel;
    this.bloom.strength = LOOK.bloomStrength;
    this.bloom.radius = LOOK.bloomRadius;
    this.bloom.threshold = LOOK.bloomThreshold;
    const u = this.grade.uniforms;
    u.contrast.value = LOOK.contrast;
    u.saturation.value = LOOK.saturation;
    u.vignette.value = LOOK.vignette;
    this.composer.render(dt);
  }

  dispose(): void {
    this.composer?.renderTarget1.dispose();
    this.composer?.renderTarget2.dispose();
    this.composer?.dispose();
    this.ao?.dispose();
    this.bloom?.dispose();
  }
}
