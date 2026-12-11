// Motion blur for the world (the viewmodel is drawn after it, so the gun stays sharp).
//
// Two sources of velocity per pixel:
//   - movers (player frames, bikes, projectiles): a small extra pass draws only their
//     meshes with a velocity shader that knows each mesh's matrix last frame, so a
//     frame running past smears and an enemy you track with the crosshair stays sharp;
//   - everything else: reprojected from the scene depth with last frame's camera.
// Camera turn and camera movement are split so turning can blur less than moving
// (`turn`): flicking the mouse shouldn't smear the target you flick to. FOV changes
// (aiming down sights) never blur: last frame is reprojected with this frame's lens.
// The length is per second of exposure (`shutter` 60 Hz frames), so 60 and 144 fps
// look alike, and is capped (`maxLen`) so cuts and teleports don't streak the screen.

import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';

/** Render layer the velocity pass draws (movers' meshes join it as well as layer 0). */
const MOVER_LAYER = 7;

/** RenderPass that remembers which target it drew the world into (for its depth texture). */
export class WorldPass extends RenderPass {
  target: THREE.WebGLRenderTarget | null = null;
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, deltaTime: number, maskActive: boolean): void {
    this.target = readBuffer;
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

// Shared by every MotionBlurPass (one is rebuilt whenever the graphics level changes):
// the frame counter that stamps each mesh's previous matrix, and the pass drawing now.
let frameNo = 0;
let drawing: MotionBlurPass | null = null;

interface MoverData {
  mbPrev?: THREE.Matrix4;
  mbFrame?: number;
  mbHooked?: boolean;
}

/** Installed once per mover mesh: hands the velocity shader that mesh's last matrix. */
function moverHook(this: THREE.Mesh): void {
  drawing?.prepareMesh(this);
}

// Screen motion with the camera's turn damped: vT = motion without the turn, vF = full motion.
// Never more than the full motion: whatever you track with the view (an enemy you follow,
// the spot you circle-strafe round) stays sharp, as it would to your eye.
const DAMP = /* glsl */ `
  vec2 damp(vec2 vT, vec2 vF, float turn) {
    vec2 vW = vT + turn * (vF - vT);
    float r = length(vF) / max(length(vW), 1e-6);
    return mix(vF, vW, smoothstep(0.8, 1.25, r));
  }`;

const VelocityShader = {
  vertexShader: /* glsl */ `
    uniform mat4 prevModel, prevVP, prevTVP;
    varying vec4 vCur, vPrev, vPrevT;
    void main() {
      vCur = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      vec4 pw = prevModel * vec4(position, 1.0);
      vPrev = prevVP * pw;
      vPrevT = prevTVP * pw;
      gl_Position = vCur;
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDepth;
    uniform vec2 resolution;
    uniform float near, far, turn;
    varying vec4 vCur, vPrev, vPrevT;
    ${DAMP}
    float dist(float d) { return (near * far) / (far - (far - near) * d); }
    void main() {
      // Hidden behind the world (the scene depth): leave the pixel to the camera path.
      float zs = dist(texture2D(tDepth, gl_FragCoord.xy / resolution).x);
      float zf = dist(gl_FragCoord.z);
      if (zf > zs + 0.05 + zs * 0.01) discard;
      vec2 c = vCur.xy / vCur.w;
      vec2 vT = c - vPrevT.xy / max(vPrevT.w, 1e-4);
      vec2 vF = c - vPrev.xy / max(vPrev.w, 1e-4);
      gl_FragColor = vec4(damp(vT, vF, turn) * 0.5, 0.0, 1.0);
    }`,
};

function blurShader(samples: number) {
  return {
    uniforms: {
      tDiffuse: { value: null as THREE.Texture | null },
      tDepth: { value: null as THREE.Texture | null },
      tVel: { value: null as THREE.Texture | null },
      invVP: { value: new THREE.Matrix4() },
      prevVP: { value: new THREE.Matrix4() },
      prevTVP: { value: new THREE.Matrix4() },
      turn: { value: 0.35 },
      scale: { value: 1 },
      maxLen: { value: 0.06 },
      aspect: { value: 16 / 9 },
      resolution: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      #define SAMPLES ${samples}
      uniform sampler2D tDiffuse, tDepth, tVel;
      uniform mat4 invVP, prevVP, prevTVP;
      uniform float turn, scale, maxLen, aspect;
      uniform vec2 resolution;
      varying vec2 vUv;
      ${DAMP}
      // Screen motion (uv) of the world point under uv since last frame.
      vec2 cameraVel(vec2 uv) {
        float d = texture2D(tDepth, uv).x;
        vec4 wp = invVP * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        wp /= wp.w;
        vec4 a = prevVP * wp;
        vec4 b = prevTVP * wp;
        vec2 c = uv * 2.0 - 1.0;
        vec2 vT = c - b.xy / max(b.w, 1e-4);
        vec2 vF = c - a.xy / max(a.w, 1e-4);
        return damp(vT, vF, turn) * 0.5;
      }
      void main() {
        vec4 base = texture2D(tDiffuse, vUv);
        vec4 mv = texture2D(tVel, vUv);
        bool mover = mv.a > 0.5;
        vec2 v = (mover ? mv.xy : cameraVel(vUv)) * scale;
        float len = length(v * vec2(aspect, 1.0));
        if (len > maxLen) { v *= maxLen / len; len = maxLen; }
        if (len * resolution.y < 1.0) { gl_FragColor = base; return; }
        // Interleaved gradient noise jitters the taps: a fine grain instead of banded copies.
        float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec2 lo = 0.5 / resolution, hi = 1.0 - lo;
        vec3 sum = base.rgb;
        float wsum = 1.0;
        for (int i = 0; i < SAMPLES; i++) {
          vec2 uv = clamp(vUv + v * ((float(i) + j) / float(SAMPLES) - 0.5), lo, hi);
          // The background doesn't drag a (sharper) mover across itself.
          float w = (!mover && texture2D(tVel, uv).a > 0.5) ? 0.0 : 1.0;
          sum += texture2D(tDiffuse, uv).rgb * w;
          wsum += w;
        }
        gl_FragColor = vec4(sum / wsum, base.a);
      }`,
  };
}

const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const tmpM = new THREE.Matrix4();
const tmpColor = new THREE.Color();
const tmpFwd = new THREE.Vector3();
const tmpPrevFwd = new THREE.Vector3();

export class MotionBlurPass extends Pass {
  /** 0 = off … 1 = full (the menu slider). */
  strength = 0.5;
  /** Exposure in 60 Hz frames at full strength. */
  shutter = 0.75;
  /** Share of the camera-turn blur kept (camera movement is always kept). */
  turn = 0.35;
  /** Longest smear (fraction of the screen height). */
  maxLen = 0.06;
  /** 1 / ADS zoom: aiming through optics turns the view faster on screen, so it blurs less. */
  aimScale = 1;
  /** Roots of everything that moves by itself (frames, bikes, projectiles). */
  movers: () => Iterable<THREE.Object3D> = () => [];

  private velTarget: THREE.WebGLRenderTarget;
  private velMat: THREE.ShaderMaterial;
  private mat: THREE.ShaderMaterial;
  private quad: FullScreenQuad;
  private meshes: THREE.Mesh[] = [];
  private prevView = new THREE.Matrix4();
  private prevPos = new THREE.Vector3();
  private hasPrev = false;
  private lastT = 0;

  constructor(
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    /** The scene depth for this frame (the world pass's target, or the AO pass's depth). */
    private depth: () => THREE.Texture | null,
    samples: number,
  ) {
    super();
    this.velTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.velMat = new THREE.ShaderMaterial({
      uniforms: {
        prevModel: { value: new THREE.Matrix4() },
        prevVP: { value: new THREE.Matrix4() },
        prevTVP: { value: new THREE.Matrix4() },
        tDepth: { value: null },
        resolution: { value: new THREE.Vector2(1, 1) },
        near: { value: 0.05 },
        far: { value: 900 },
        turn: { value: 0.35 },
      },
      vertexShader: VelocityShader.vertexShader,
      fragmentShader: VelocityShader.fragmentShader,
      side: THREE.FrontSide,
    });
    this.mat = new THREE.ShaderMaterial(blurShader(samples));
    this.mat.depthTest = false;
    this.mat.depthWrite = false;
    this.quad = new FullScreenQuad(this.mat);
  }

  setSize(w: number, h: number): void {
    const vw = Math.max(1, Math.round(w * 0.5));
    const vh = Math.max(1, Math.round(h * 0.5));
    this.velTarget.setSize(vw, vh);
    this.velMat.uniforms.resolution.value.set(vw, vh);
    this.mat.uniforms.resolution.value.set(w, h);
    this.mat.uniforms.aspect.value = w / Math.max(1, h);
  }

  /** Forget last frame (a cut: respawn, new view, the blur turned back on). */
  reset(): void {
    this.hasPrev = false;
  }

  /** Called from a mover mesh's onBeforeRender while the velocity pass draws. */
  prepareMesh(mesh: THREE.Mesh): void {
    const ud = mesh.userData as MoverData;
    this.velMat.uniforms.prevModel.value = ud.mbFrame === frameNo - 1 && ud.mbPrev ? ud.mbPrev : mesh.matrixWorld;
    this.velMat.uniformsNeedUpdate = true;
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const now = performance.now();
    const dt = this.lastT ? (now - this.lastT) / 1000 : 1 / 60;
    this.lastT = now;
    const cam = this.camera;
    const depth = this.depth();
    const camPos = tmpPos.setFromMatrixPosition(cam.matrixWorld);
    // A long frame (tab in the background, a hitch) or a jump or snap of the camera is a cut.
    const fwd = tmpFwd.set(-cam.matrixWorld.elements[8], -cam.matrixWorld.elements[9], -cam.matrixWorld.elements[10]);
    const pfwd = tmpPrevFwd.set(this.prevView.elements[2], this.prevView.elements[6], this.prevView.elements[10]).negate();
    if (!this.hasPrev || dt > 0.2 || camPos.distanceToSquared(this.prevPos) > 9 || fwd.dot(pfwd) < 0.64 * fwd.length() * pfwd.length()) {
      this.prevView.copy(cam.matrixWorldInverse);
      this.prevPos.copy(camPos);
    }
    this.hasPrev = true;
    const turn = this.turn * Math.min(1, this.aimScale);
    // Last frame through this frame's lens; and last frame's position with this frame's rotation.
    const prevVP = this.mat.uniforms.prevVP.value.multiplyMatrices(cam.projectionMatrix, this.prevView);
    cam.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
    tmpM.compose(this.prevPos, tmpQuat, tmpScale.set(1, 1, 1)).invert();
    const prevTVP = this.mat.uniforms.prevTVP.value.multiplyMatrices(cam.projectionMatrix, tmpM);
    this.mat.uniforms.invVP.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
    this.mat.uniforms.turn.value = turn;
    this.mat.uniforms.maxLen.value = this.maxLen;
    this.mat.uniforms.scale.value = Math.min(3, (this.shutter * this.strength) / (60 * Math.max(dt, 1 / 500)));

    this.drawVelocity(renderer, depth, prevVP, prevTVP, turn);

    this.mat.uniforms.tDiffuse.value = readBuffer.texture;
    this.mat.uniforms.tDepth.value = depth;
    this.mat.uniforms.tVel.value = this.velTarget.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);

    this.prevView.copy(cam.matrixWorldInverse);
    this.prevPos.setFromMatrixPosition(cam.matrixWorld);
    frameNo++;
  }

  /** Draw the movers' screen velocities into velTarget (alpha 1 where a mover is in front). */
  private drawVelocity(renderer: THREE.WebGLRenderer, depth: THREE.Texture | null, prevVP: THREE.Matrix4, prevTVP: THREE.Matrix4, turn: number): void {
    const meshes = this.meshes;
    meshes.length = 0;
    for (const root of this.movers()) {
      root.traverseVisible((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh || (m as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
        const ud = m.userData as MoverData;
        if (!ud.mbHooked) {
          ud.mbHooked = true;
          m.layers.enable(MOVER_LAYER);
          m.onBeforeRender = moverHook;
        }
        meshes.push(m);
      });
    }
    const gl = renderer;
    const clearAlpha = gl.getClearAlpha();
    gl.getClearColor(tmpColor);
    gl.setRenderTarget(this.velTarget);
    gl.setClearColor(0x000000, 0);
    gl.clear(true, true, false);
    if (meshes.length && depth) {
      const u = this.velMat.uniforms;
      u.prevVP.value.copy(prevVP);
      u.prevTVP.value.copy(prevTVP);
      u.tDepth.value = depth;
      u.near.value = this.camera.near;
      u.far.value = this.camera.far;
      u.turn.value = turn;
      const scene = this.scene;
      const override = scene.overrideMaterial;
      const background = scene.background;
      const mask = this.camera.layers.mask;
      const shadows = gl.shadowMap.autoUpdate;
      const autoClear = gl.autoClear;
      scene.overrideMaterial = this.velMat;
      scene.background = null;
      this.camera.layers.set(MOVER_LAYER);
      gl.shadowMap.autoUpdate = false;
      gl.autoClear = false;
      drawing = this;
      gl.render(scene, this.camera);
      drawing = null;
      gl.autoClear = autoClear;
      gl.shadowMap.autoUpdate = shadows;
      this.camera.layers.mask = mask;
      scene.background = background;
      scene.overrideMaterial = override;
    }
    gl.setClearColor(tmpColor, clearAlpha);
    // Remember where every mover mesh was this frame.
    for (const m of meshes) {
      const ud = m.userData as MoverData;
      (ud.mbPrev ??= new THREE.Matrix4()).copy(m.matrixWorld);
      ud.mbFrame = frameNo;
    }
  }

  dispose(): void {
    this.velTarget.dispose();
    this.velMat.dispose();
    this.mat.dispose();
    this.quad.dispose();
  }
}
