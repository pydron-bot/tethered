// 3D preview with the game's own renderer (src/client/render.ts): same
// materials, lights, sky and pickups. Rebuilt (debounced) when the map changes;
// an orbit camera (drag to orbit, right/middle-drag or shift-drag to pan, wheel
// to zoom, double-click to look at a spot). Editor helpers (spawn arrows, pad
// flights, lamps, selection) are drawn on top.

import * as THREE from 'three';
import { Renderer } from '../client/render.ts';
import type { GameMap } from '../sim/map.ts';
import type { V3 } from '../sim/math.ts';
import { Collider } from '../sim/physics.ts';
import { World } from '../sim/world.ts';
import { entBounds, isGhost } from './doc.ts';
import { padFlight } from './geom.ts';
import type { EditorState } from './state.ts';

export class Preview {
  private renderer: Renderer | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private helpers = new THREE.Group();
  private selGroup = new THREE.Group();
  private builtGen = -1;
  private rebuildTimer = 0;
  private queued = false;
  /** Orbit camera. */
  target = new THREE.Vector3(0, 0, 0);
  yaw = 0.6;
  pitch = 0.75;
  dist = 90;
  private drag: { x: number; y: number; mode: 'orbit' | 'pan' } | null = null;
  visible = true;
  error = '';

  constructor(
    readonly host: HTMLElement,
    readonly st: EditorState,
  ) {
    st.on('doc', () => this.scheduleRebuild());
    st.on('select', () => {
      this.updateSelection();
      this.invalidate();
    });
    new ResizeObserver(() => {
      this.resize();
      this.invalidate();
    }).observe(host);
    host.addEventListener('pointerdown', (e) => {
      if (!this.canvas || e.target !== this.canvas) return;
      host.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, mode: e.button === 0 && !e.shiftKey ? 'orbit' : 'pan' };
    });
    host.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      d.x = e.clientX;
      d.y = e.clientY;
      if (d.mode === 'orbit') {
        this.yaw -= dx * 0.008;
        this.pitch = Math.min(1.5, Math.max(0.05, this.pitch + dy * 0.006));
      } else {
        const k = this.dist * 0.0018;
        const r = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
        const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
        this.target.addScaledVector(r, -dx * k).addScaledVector(f, dy * k);
      }
      this.invalidate();
    });
    host.addEventListener('pointerup', (e) => {
      this.drag = null;
      if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
    });
    host.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.dist = Math.min(400, Math.max(3, this.dist * Math.exp(e.deltaY * 0.0012)));
        this.invalidate();
      },
      { passive: false },
    );
    host.addEventListener('dblclick', (e) => {
      const r = this.renderer;
      if (!r || !this.canvas) return;
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, r.camera);
      const hit = ray.intersectObjects(r.scene.children.filter((o) => o instanceof THREE.Mesh && o.geometry.type === 'BufferGeometry'), false)[0];
      if (hit) {
        this.target.copy(hit.point);
        this.invalidate();
      }
    });
    host.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Point the camera at a spot (keeps the angle). */
  lookAt(p: V3, dist?: number): void {
    this.target.set(p.x, p.y, p.z);
    if (dist) this.dist = dist;
    this.invalidate();
  }

  setVisible(v: boolean): void {
    this.visible = v;
    if (v) {
      this.resize();
      if (this.builtGen !== this.st.gen) this.rebuild();
      this.invalidate();
    }
  }

  private scheduleRebuild(): void {
    clearTimeout(this.rebuildTimer);
    // Quick follow-up while dragging; the full rebuild is a few hundred ms on big maps.
    this.rebuildTimer = window.setTimeout(() => {
      if (this.visible) this.rebuild();
    }, 450);
  }

  rebuild(): void {
    const map = this.st.built.map;
    this.builtGen = this.st.gen;
    try {
      if (this.renderer) {
        this.renderer.gl.dispose();
        this.renderer.gl.forceContextLoss();
        this.canvas?.remove();
      }
      const canvas = document.createElement('canvas');
      canvas.className = 'preview-canvas';
      this.host.prepend(canvas);
      this.canvas = canvas;
      const r = new Renderer(canvas, new World(map, { teamSize: 0 }));
      r.fov = 60;
      r.camera.fov = 60;
      this.renderer = r;
      this.helpers = this.makeHelpers(map);
      r.scene.add(this.helpers);
      this.selGroup = new THREE.Group();
      r.scene.add(this.selGroup);
      this.updateSelection();
      this.error = '';
    } catch (e) {
      this.error = `3D preview unavailable: ${(e as Error).message}`;
      this.renderer = null;
    }
    this.resize();
    this.invalidate();
  }

  private makeHelpers(map: GameMap): THREE.Group {
    const g = new THREE.Group();
    const teamCol = [0x4f8cff, 0xff5a5a];
    // Spawns: a post and an arrow showing the look direction.
    map.spawns.forEach((team, t) => {
      const mat = new THREE.MeshBasicMaterial({ color: teamCol[t], transparent: true, opacity: 0.85 });
      for (const s of team) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.08, 16), mat);
        post.position.set(s.pos.x, s.pos.y + 0.05, s.pos.z);
        g.add(post);
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.9, 10), mat);
        arrow.rotation.order = 'YXZ';
        arrow.rotation.y = s.yaw;
        arrow.rotation.x = -Math.PI / 2;
        arrow.position.set(s.pos.x - Math.sin(s.yaw) * 0.6, s.pos.y + 1.0, s.pos.z - Math.cos(s.yaw) * 0.6);
        g.add(arrow);
      }
    });
    // Pad flights.
    const col = new Collider(map);
    for (const pd of map.pads) {
      const f = padFlight(map, pd, col);
      const pts = f.points.map((p) => new THREE.Vector3(p.x, p.y + 0.9, p.z));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: f.end === 'landed' ? 0x3fe0ff : 0xff4d4d, dashSize: 0.6, gapSize: 0.4 }));
      line.computeLineDistances();
      g.add(line);
    }
    // Lamps.
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffb060 });
    for (const l of map.lamps) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.25, 8, 6), lampMat);
      m.position.set(l.x, l.y, l.z);
      g.add(m);
    }
    return g;
  }

  private updateSelection(): void {
    this.selGroup.clear();
    const st = this.st;
    for (const s of st.selected()) {
      const b = entBounds(s.type, s.ent);
      const solid = s.type === 'box' || s.type === 'gate';
      const pad = solid || s.type === 'pad' ? 0.03 : 0.5;
      const box = new THREE.Box3(new THREE.Vector3(b.min.x - pad, b.min.y - (solid ? pad : 0), b.min.z - pad), new THREE.Vector3(b.max.x + pad, b.max.y + (solid ? pad : 2), b.max.z + pad));
      this.selGroup.add(new THREE.Box3Helper(box, new THREE.Color(0xffb347)));
    }
    // Mirror ghosts of the selection, fainter.
    const m = st.built;
    m.boxes.forEach((r, i) => {
      if (!isGhost(r) || !st.selection.has(st.refKey(r))) return;
      const b = m.map.boxes[i];
      const h = new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(b.min.x, b.min.y, b.min.z), new THREE.Vector3(b.max.x, b.max.y, b.max.z)), new THREE.Color(0x806030));
      this.selGroup.add(h);
    });
  }

  private resize(): void {
    if (!this.renderer || !this.canvas) return;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.resize(w, h);
  }

  invalidate(): void {
    if (this.queued || !this.visible) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.render();
    });
  }

  private render(): void {
    const r = this.renderer;
    if (!r) return;
    const cam = r.camera;
    const cp = Math.cos(this.pitch);
    cam.position.set(this.target.x + Math.sin(this.yaw) * cp * this.dist, this.target.y + Math.sin(this.pitch) * this.dist, this.target.z + Math.cos(this.yaw) * cp * this.dist);
    cam.lookAt(this.target);
    cam.updateMatrixWorld();
    r.gl.clear();
    r.gl.render(r.scene, cam);
  }
}
