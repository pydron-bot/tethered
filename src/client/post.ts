// Post-processing: the world and the viewmodel go into an HDR target, then
// ambient occlusion (world only), motion blur (world only), bloom and a final
// grade (tone map, colour grade, vignette). Three quality levels, picked in the menu:
//   high   — MSAA HDR target, GTAO, motion blur, bloom, grade (desktop default)
//   medium — HDR target, motion blur, bloom, grade (phones/tablets default)
// Motion blur has its own menu slider (off = the pass is skipped).
//   low    — straight to the screen like before post existed (weak devices)

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { EnergyBloomPass } from './energyBloom.ts';
import { MotionBlurPass, WorldPass } from './motionblur.ts';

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
  /** Motion blur exposure in 60 Hz frames at full strength (the menu slider scales it): 1 = a 1/60 s shutter. */
  blurShutter: 0.75,
  /** Share of the blur that comes from turning the camera (the rest is from moving): low keeps flicks readable. */
  blurTurn: 0.35,
  /** Longest smear, as a fraction of the screen height. */
  blurMax: 0.06,
};

/** Combined AgX Filmic tone mapping (Render Lab) + sRGB transfer + colour grade + vignette in one final pass. */
const ToneGradeShader = {
  name: 'TetherToneGrade',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    toneMappingExposure: { value: 1.05 },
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
    vec3 agxContrast(vec3 x) {
      vec3 x2 = x * x;
      vec3 x4 = x2 * x2;
      return + 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
    }
    vec3 agxToneMap(vec3 col) {
      const mat3 mIn = mat3(
        0.842479062253094, 0.0423282422610123, 0.0423756549057051,
        0.0784335999999992, 0.878468636469772, 0.0784336,
        0.0792237451477643, 0.0791661274605434, 0.879142973793104
      );
      const mat3 mOut = mat3(
        1.19687900512017, -0.0528968517574562, -0.0529716355144438,
        -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
        -0.0990297440797205, -0.0989611768448433, 1.15107367264116
      );
      vec3 v = max(col * toneMappingExposure, vec3(0.0));
      v = mIn * v;
      v = clamp(log2(max(v, vec3(1e-6))), -12.47393, 4.026069);
      v = (v + 12.47393) * (1.0 / 16.5);
      v = agxContrast(v);
      return clamp(mOut * v, 0.0, 1.0);
    }
    void main() {
      vec4 t = texture2D(tDiffuse, vUv);
      t.rgb = agxToneMap(t.rgb);
      t = sRGBTransferOETF(t);
      vec3 c = t.rgb;
      c = (c - 0.5) * (contrast * 1.06) + 0.5;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, saturation * 1.08);
      c = c * gain + lift * (1.0 - l);
      vec2 d = (vUv - 0.5) * vec2(aspect, 1.0);
      c *= 1.0 - vignette * smoothstep(0.35, 1.05, length(d));
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), t.a);
    }`,
};

/**
 * GTAO that leaves out sprites, points, lines and see-through meshes (particles, beams, glows, gates)
 * and runs its GBuffer + AO + denoise passes at half resolution (4× fewer AO pixels, smooth bilinear blend).
 */
class SolidGTAOPass extends GTAOPass {
  private hidden: THREE.Object3D[] = [];
  setSize(width: number, height: number): void {
    super.setSize(Math.max(1, Math.round(width * 0.5)), Math.max(1, Math.round(height * 0.5)));
  }
  _overrideVisibility(): void {
    this.hidden.length = 0;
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
    for (let i = 0; i < this.hidden.length; i++) this.hidden[i].visible = true;
    this.hidden.length = 0;
  }
  // Its depth/normal pass renders the scene again: don't redraw the shadow maps for it.
  _renderOverride(renderer: THREE.WebGLRenderer, ...rest: unknown[]): void {
    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    (GTAOPass.prototype as unknown as { _renderOverride: (...a: unknown[]) => void })._renderOverride.call(this, renderer, ...rest);
    renderer.shadowMap.autoUpdate = auto;
  }
}

export class Post {
  readonly quality: Quality;
  private composer: EffectComposer | null = null;
  private worldPass!: WorldPass;
  private vmPass!: RenderPass;
  private ao: SolidGTAOPass | null = null;
  private blur: MotionBlurPass | null = null;
  /** Motion blur strength, 0 (off) … 1 (the menu slider). */
  motionBlur = 0;
  /** Roots of the things that move by themselves (frames, bikes, projectiles) for the blur. */
  movers: () => Iterable<THREE.Object3D> = () => [];
  private bloom!: EnergyBloomPass;
  private grade!: ShaderPass;
  private pr = 1;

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
    const pr = gl.getPixelRatio();
    this.pr = pr;
    const size = gl.getDrawingBufferSize(new THREE.Vector2());
    const logW = Math.max(1, Math.round(size.x / pr));
    const logH = Math.max(1, Math.round(size.y / pr));
    const target = new THREE.WebGLRenderTarget(logW, logH, {
      type: THREE.HalfFloatType,
      samples: quality === 'high' ? 4 : 0,
      // Medium's motion blur reads the world's depth from here (High uses the AO pass's).
      // Leave the key out on High: an explicit undefined breaks three's null default.
      ...(quality === 'medium' ? { depthTexture: new THREE.DepthTexture(logW, logH) } : {}),
    });
    const composer = new EffectComposer(gl, target);
    // Size the composer targets once at logical * pr before adding passes (avoids DPR² over-allocation).
    composer.setPixelRatio(pr);
    composer.setSize(logW, logH);
    this.worldPass = new WorldPass(scene, camera);
    composer.addPass(this.worldPass);
    if (quality === 'high') {
      this.ao = new SolidGTAOPass(scene, camera, Math.max(1, Math.round(size.x * 0.5)), Math.max(1, Math.round(size.y * 0.5)));
      this.ao.updateGtaoMaterial({ radius: LOOK.aoRadius, distanceExponent: 1.5, thickness: 1.5, scale: 1, samples: 12 });
      this.ao.updatePdMaterial({ radius: 6, rings: 2, samples: 12 });
      this.ao.blendIntensity = LOOK.aoIntensity;
      composer.addPass(this.ao);
    }
    const ao = this.ao;
    this.blur = new MotionBlurPass(scene, camera, () => (ao ? ao.depthTexture : (this.worldPass.target?.depthTexture ?? null)), quality === 'high' ? 12 : 8);
    this.blur.movers = () => this.movers();
    composer.addPass(this.blur);
    this.vmPass = new RenderPass(vmScene, vmCam);
    this.vmPass.clear = false;
    this.vmPass.clearDepth = true;
    composer.addPass(this.vmPass);
    // CoD:AW Energy-conserving bloom pyramid (crisp Karis-weighted HDR glow on visors, rail beams & slag).
    const bw = Math.max(2, Math.round(size.x));
    const bh = Math.max(2, Math.round(size.y));
    this.bloom = new EnergyBloomPass(new THREE.Vector2(bw, bh), LOOK.bloomStrength * 0.85, 1.15, LOOK.bloomThreshold, quality === 'high' ? 6 : 5);
    composer.addPass(this.bloom);
    this.grade = new ShaderPass(ToneGradeShader);
    this.grade.uniforms.aspect.value = logW / Math.max(1, logH);
    composer.addPass(this.grade);
    this.composer = composer;
  }

  /** A camera cut (respawn, a new view): don't blur from the old picture. */
  cut(): void {
    this.blur?.reset();
  }

  /** Has its own pipeline (false = the renderer draws straight to the screen). */
  get active(): boolean {
    return this.composer !== null;
  }

  setSize(w: number, h: number): void {
    if (!this.composer) return;
    const pr = this.gl.getPixelRatio();
    if (pr !== this.pr) {
      this.pr = pr;
      this.composer.setPixelRatio(pr);
    }
    this.composer.setSize(w, h);
    this.grade.uniforms.aspect.value = w / Math.max(1, h);
  }

  /** Draw a frame; `viewmodel` = draw the first-person gun on top. */
  render(dt: number, viewmodel: boolean, aimScale = 1): void {
    if (!this.composer) return;
    this.vmPass.enabled = viewmodel;
    if (this.blur) {
      const on = this.motionBlur > 0;
      if (on && !this.blur.enabled) this.blur.reset();
      this.blur.enabled = on;
      this.blur.strength = this.motionBlur;
      this.blur.shutter = LOOK.blurShutter;
      this.blur.turn = LOOK.blurTurn;
      this.blur.maxLen = LOOK.blurMax;
      this.blur.aimScale = aimScale;
    }
    this.bloom.strength = LOOK.bloomStrength * 0.85;
    this.bloom.radius = 0.7 + LOOK.bloomRadius;
    this.bloom.threshold = LOOK.bloomThreshold;
    const u = this.grade.uniforms;
    u.toneMappingExposure.value = this.gl.toneMappingExposure;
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
    this.blur?.dispose();
    this.bloom?.dispose();
    this.grade?.dispose();
  }
}
