/**
 * CoD: Advanced Warfare Energy-Conserving Bloom (Jimenez, SIGGRAPH 2014) ported from Render Lab.
 * 13-tap Karis-weighted downsample + 9-tap tent upsample mip pyramid with built-in NaN/Inf/firefly clamp,
 * keeping HDR visors, rail beams, muzzle flashes, sodium strips & molten slag crisp without haze bloat.
 */
import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const DOWNSAMPLE_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexelSize;
  uniform float uThreshold;
  uniform float uKnee;
  uniform float uFirstPass;
  uniform float uMaxLuma;
  varying vec2 vUv;

  vec3 safeColor(vec3 c) {
    vec3 clean = vec3(
      c.r >= 0.0 ? c.r : 0.0,
      c.g >= 0.0 ? c.g : 0.0,
      c.b >= 0.0 ? c.b : 0.0
    );
    return min(clean, vec3(uMaxLuma));
  }

  vec3 softThreshold(vec3 c) {
    float br = max(c.r, max(c.g, c.b));
    float rq = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    rq = (rq * rq) / max(4.0 * uKnee, 1e-4);
    float w = max(rq, br - uThreshold) / max(br, 1e-4);
    return c * max(w, 0.0);
  }

  float karisWeight(vec3 c) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    return 1.0 / (1.0 + max(l, 0.0));
  }

  vec3 tap(vec2 off) {
    vec3 c = safeColor(texture2D(tDiffuse, clamp(vUv + off * uTexelSize, vec2(0.001), vec2(0.999))).rgb);
    return uFirstPass > 0.5 ? softThreshold(c) : c;
  }

  void main() {
    vec3 a = tap(vec2(-2.0,  2.0));
    vec3 b = tap(vec2( 0.0,  2.0));
    vec3 c = tap(vec2( 2.0,  2.0));
    vec3 d = tap(vec2(-2.0,  0.0));
    vec3 e = tap(vec2( 0.0,  0.0));
    vec3 f = tap(vec2( 2.0,  0.0));
    vec3 g = tap(vec2(-2.0, -2.0));
    vec3 h = tap(vec2( 0.0, -2.0));
    vec3 i = tap(vec2( 2.0, -2.0));
    vec3 j = tap(vec2(-1.0,  1.0));
    vec3 k = tap(vec2( 1.0,  1.0));
    vec3 l = tap(vec2(-1.0, -1.0));
    vec3 m = tap(vec2( 1.0, -1.0));

    if (uFirstPass > 0.5) {
      vec3 g0 = (a + b + d + e) * 0.25;
      vec3 g1 = (b + c + e + f) * 0.25;
      vec3 g2 = (d + e + g + h) * 0.25;
      vec3 g3 = (e + f + h + i) * 0.25;
      vec3 g4 = (j + k + l + m) * 0.25;
      float w0 = karisWeight(g0) * 0.125;
      float w1 = karisWeight(g1) * 0.125;
      float w2 = karisWeight(g2) * 0.125;
      float w3 = karisWeight(g3) * 0.125;
      float w4 = karisWeight(g4) * 0.5;
      vec3 col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / max(w0 + w1 + w2 + w3 + w4, 1e-5);
      gl_FragColor = vec4(col, 1.0);
    } else {
      vec3 col = e * 0.125
        + (a + c + g + i) * 0.03125
        + (b + d + f + h) * 0.0625
        + (j + k + l + m) * 0.125;
      gl_FragColor = vec4(col, 1.0);
    }
  }
`;

const UPSAMPLE_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexelSize;
  uniform float uRadius;
  varying vec2 vUv;

  void main() {
    vec2 r = uTexelSize * uRadius;
    vec3 col = texture2D(tDiffuse, vUv + vec2(-r.x,  r.y)).rgb * 1.0;
    col     += texture2D(tDiffuse, vUv + vec2( 0.0,  r.y)).rgb * 2.0;
    col     += texture2D(tDiffuse, vUv + vec2( r.x,  r.y)).rgb * 1.0;
    col     += texture2D(tDiffuse, vUv + vec2(-r.x,  0.0)).rgb * 2.0;
    col     += texture2D(tDiffuse, vUv).rgb * 4.0;
    col     += texture2D(tDiffuse, vUv + vec2( r.x,  0.0)).rgb * 2.0;
    col     += texture2D(tDiffuse, vUv + vec2(-r.x, -r.y)).rgb * 1.0;
    col     += texture2D(tDiffuse, vUv + vec2( 0.0, -r.y)).rgb * 2.0;
    col     += texture2D(tDiffuse, vUv + vec2( r.x, -r.y)).rgb * 1.0;
    gl_FragColor = vec4(col * (1.0 / 16.0), 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uStrength;
  varying vec2 vUv;

  void main() {
    vec4 scene = texture2D(tScene, vUv);
    vec3 bloom = texture2D(tBloom, vUv).rgb;
    gl_FragColor = vec4(scene.rgb + bloom * uStrength, scene.a);
  }
`;

export class EnergyBloomPass extends Pass {
  strength: number;
  radius: number;
  threshold: number;
  knee = 0.45;
  maxLuma = 32.0;
  private readonly mipCount: number;
  private mips: THREE.WebGLRenderTarget[] = [];
  private readonly downMat: THREE.ShaderMaterial;
  private readonly upMat: THREE.ShaderMaterial;
  private readonly compMat: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private width = 0;
  private height = 0;

  constructor(size: THREE.Vector2, strength = 0.45, radius = 1.15, threshold = 1.1, mipCount = 6) {
    super();
    this.strength = strength;
    this.radius = radius;
    this.threshold = threshold;
    this.mipCount = mipCount;
    this.needsSwap = true;

    this.downMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DOWNSAMPLE_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
        uThreshold: { value: this.threshold },
        uKnee: { value: this.knee },
        uFirstPass: { value: 1.0 },
        uMaxLuma: { value: this.maxLuma },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.upMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: UPSAMPLE_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
        uRadius: { value: this.radius },
      },
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    this.compMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        tScene: { value: null },
        tBloom: { value: null },
        uStrength: { value: this.strength },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.quad = new FullScreenQuad(this.downMat);
    this.setSize(size.x, size.y);
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));
    if (w === this.width && h === this.height && this.mips.length > 0) return;
    this.width = w;
    this.height = h;
    for (const rt of this.mips) rt.dispose();
    this.mips = [];

    let mw = Math.max(2, Math.floor(w / 2));
    let mh = Math.max(2, Math.floor(h / 2));
    for (let i = 0; i < this.mipCount; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(mw, mh, {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      }));
      mw = Math.max(2, Math.floor(mw / 2));
      mh = Math.max(2, Math.floor(mh / 2));
    }
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    if (readBuffer.width !== this.width || readBuffer.height !== this.height) {
      this.setSize(readBuffer.width, readBuffer.height);
    }

    const oldAutoClear = renderer.autoClear;
    const oldTone = renderer.toneMapping;
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;

    this.quad.material = this.downMat;
    this.downMat.uniforms.uThreshold.value = this.threshold;
    this.downMat.uniforms.uKnee.value = this.knee;
    this.downMat.uniforms.uMaxLuma.value = this.maxLuma;

    let srcTex: THREE.Texture = readBuffer.texture;
    let srcW = readBuffer.width;
    let srcH = readBuffer.height;
    for (let i = 0; i < this.mips.length; i++) {
      const dst = this.mips[i];
      this.downMat.uniforms.tDiffuse.value = srcTex;
      this.downMat.uniforms.uTexelSize.value.set(1 / srcW, 1 / srcH);
      this.downMat.uniforms.uFirstPass.value = i === 0 ? 1.0 : 0.0;
      renderer.setRenderTarget(dst);
      renderer.clear(true, false, false);
      this.quad.render(renderer);
      srcTex = dst.texture;
      srcW = dst.width;
      srcH = dst.height;
    }

    this.quad.material = this.upMat;
    this.upMat.uniforms.uRadius.value = this.radius;
    for (let i = this.mips.length - 1; i > 0; i--) {
      const src = this.mips[i];
      const dst = this.mips[i - 1];
      this.upMat.uniforms.tDiffuse.value = src.texture;
      this.upMat.uniforms.uTexelSize.value.set(1 / src.width, 1 / src.height);
      renderer.setRenderTarget(dst);
      this.quad.render(renderer);
    }

    this.quad.material = this.compMat;
    this.compMat.uniforms.tScene.value = readBuffer.texture;
    this.compMat.uniforms.tBloom.value = this.mips[0].texture;
    this.compMat.uniforms.uStrength.value = this.strength;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    renderer.clear(true, false, false);
    this.quad.render(renderer);

    renderer.toneMapping = oldTone;
    renderer.autoClear = oldAutoClear;
  }

  override dispose(): void {
    for (const rt of this.mips) rt.dispose();
    this.mips = [];
    this.downMat.dispose();
    this.upMat.dispose();
    this.compMat.dispose();
    this.quad.dispose();
  }
}
