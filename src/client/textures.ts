// Procedural canvas textures for the grey-box: chunky industrial without any
// image files. All tile in world space (the renderer sets UVs in metres).

import * as THREE from 'three';
import { Rng } from '../sim/rng.ts';

const texCache = new Map<string, THREE.CanvasTexture>();
function cached(key: string, make: () => THREE.CanvasTexture): THREE.CanvasTexture {
  let t = texCache.get(key);
  if (!t) {
    t = make();
    texCache.set(key, t);
  }
  return t;
}

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')!];
}

function tex(c: HTMLCanvasElement, repeat = 1): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.repeat.set(repeat, repeat);
  return t;
}

function grime(ctx: CanvasRenderingContext2D, size: number, rng: Rng, amount: number, dark = true): void {
  for (let i = 0; i < amount; i++) {
    const x = rng.next() * size;
    const y = rng.next() * size;
    const r = rng.range(2, size * 0.12);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const a = rng.range(0.03, 0.12);
    g.addColorStop(0, dark ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a * 0.6})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function speckle(ctx: CanvasRenderingContext2D, size: number, rng: Rng, n: number, alpha: number): void {
  for (let i = 0; i < n; i++) {
    const v = rng.next() < 0.5 ? 0 : 255;
    ctx.fillStyle = `rgba(${v},${v},${v},${rng.next() * alpha})`;
    ctx.fillRect(rng.next() * size, rng.next() * size, 1 + rng.next() * 2, 1 + rng.next() * 2);
  }
}

/** Poured concrete pad with expansion joints, 4 m per tile. */
export function concrete(): THREE.CanvasTexture {
  return cached('concrete', () => {
    const S = 512;
    const [c, ctx] = canvas(S);
    const rng = new Rng(11);
    ctx.fillStyle = '#6b6a66';
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, rng, 9000, 0.12);
    grime(ctx, S, rng, 60);
    // Oil stains.
    for (let i = 0; i < 4; i++) {
      const x = rng.next() * S;
      const y = rng.next() * S;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rng.range(20, 60));
      g.addColorStop(0, 'rgba(20,18,15,0.35)');
      g.addColorStop(1, 'rgba(20,18,15,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
    }
    ctx.strokeStyle = 'rgba(30,30,28,0.8)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, S - 3, S - 3);
    ctx.strokeStyle = 'rgba(30,30,28,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(S / 2, 0);
    ctx.lineTo(S / 2, S);
    ctx.moveTo(0, S / 2);
    ctx.lineTo(S, S / 2);
    ctx.stroke();
    return tex(c, 0.25);
  });
}

/** Riveted steel wall panels, 2 m per tile. */
export function steelPanels(base: string, seed = 3): THREE.CanvasTexture {
  return cached(`steel:${base}:${seed}`, () => {
    const S = 256;
    const [c, ctx] = canvas(S);
    const rng = new Rng(seed);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, rng, 3000, 0.08);
    grime(ctx, S, rng, 30);
    // Streaks running down.
    for (let i = 0; i < 25; i++) {
      const x = rng.next() * S;
      const g = ctx.createLinearGradient(x, 0, x, S);
      g.addColorStop(0, 'rgba(40,25,10,0.12)');
      g.addColorStop(1, 'rgba(40,25,10,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x, rng.next() * S * 0.5, rng.range(1, 4), S);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(3, 3, S - 6, S - 6);
    ctx.fillStyle = 'rgba(20,20,20,0.7)';
    for (const x of [10, S / 2, S - 10]) for (const y of [10, S - 10]) {
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    return tex(c, 0.5);
  });
}

/** Yellow/black hazard stripes, 1 m per tile. */
export function hazard(): THREE.CanvasTexture {
  return cached('hazard', () => {
    const S = 128;
    const [c, ctx] = canvas(S);
    const rng = new Rng(5);
    ctx.fillStyle = '#d9a400';
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = '#1b1a18';
    for (let i = -2; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 64, 0);
      ctx.lineTo(i * 64 + 32, 0);
      ctx.lineTo(i * 64 + 32 + S, S);
      ctx.lineTo(i * 64 + S, S);
      ctx.fill();
    }
    grime(ctx, S, rng, 30);
    speckle(ctx, S, rng, 800, 0.2);
    return tex(c, 1);
  });
}

/** Steel deck grating, 1 m per tile. */
export function grating(): THREE.CanvasTexture {
  return cached('grating', () => {
    const S = 128;
    const [c, ctx] = canvas(S);
    const rng = new Rng(7);
    ctx.fillStyle = '#2a2b2c';
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = '#5c5e60';
    for (let i = 0; i < 8; i++) ctx.fillRect(i * 16, 0, 4, S);
    ctx.fillStyle = '#4a4c4e';
    for (let i = 0; i < 4; i++) ctx.fillRect(0, i * 32, S, 3);
    grime(ctx, S, rng, 12);
    return tex(c, 1);
  });
}

/** Ribbed cargo container side, 2.5 m per tile. */
export function container(base: string, seed = 9): THREE.CanvasTexture {
  return cached(`container:${base}:${seed}`, () => {
    const S = 256;
    const [c, ctx] = canvas(S);
    const rng = new Rng(seed);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, S, S);
    for (let x = 0; x < S; x += 16) {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(x, 0, 3, S);
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(x + 8, 0, 3, S);
    }
    grime(ctx, S, rng, 40);
    speckle(ctx, S, rng, 1500, 0.15);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 6;
    ctx.strokeRect(0, 0, S, S);
    return tex(c, 0.4);
  });
}

/** A soft round dot for sprites (sparks, smoke, glows). */
export function softDot(): THREE.CanvasTexture {
  return cached('softDot', () => {
    const S = 64;
    const [c, ctx] = canvas(S);
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.6)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  });
}

/** Banded gas giant hanging in the sky. */
export function gasGiant(): THREE.CanvasTexture {
  return cached('gasGiant', () => {
    const W = 512;
    const H = 256;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    const rng = new Rng(21);
    const bands = ['#b9875a', '#d9b48a', '#8f5f3c', '#c79a6c', '#e3c7a2', '#9a6a45', '#cfa77b'];
    let y = 0;
    while (y < H) {
      const h = rng.range(6, 28);
      ctx.fillStyle = rng.pick(bands);
      ctx.fillRect(0, y, W, h);
      y += h;
    }
    ctx.filter = 'blur(3px)';
    ctx.drawImage(c, 0, 0);
    ctx.filter = 'none';
    for (let i = 0; i < 300; i++) {
      ctx.fillStyle = `rgba(255,240,220,${rng.next() * 0.08})`;
      ctx.fillRect(rng.next() * W, rng.next() * H, rng.range(20, 120), rng.range(1, 3));
    }
    // A storm.
    ctx.fillStyle = 'rgba(150,70,40,0.6)';
    ctx.beginPath();
    ctx.ellipse(W * 0.3, H * 0.62, 22, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  });
}

/** Tailings ground: grit, pebbles and dried crust cracks, near-white so vertex colours tint it. 8 m per tile. */
export function ground(): THREE.CanvasTexture {
  return cached('ground', () => {
    const S = 512;
    const [c, ctx] = canvas(S);
    const rng = new Rng(23);
    ctx.fillStyle = '#d8d4cc';
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, rng, 14000, 0.16);
    grime(ctx, S, rng, 40);
    grime(ctx, S, rng, 25, false);
    // Pebbles.
    for (let i = 0; i < 260; i++) {
      const x = rng.next() * S;
      const y = rng.next() * S;
      const r = rng.range(1.5, 5);
      ctx.fillStyle = `rgba(${rng.next() < 0.5 ? '40,34,28' : '235,228,215'},${rng.range(0.15, 0.4)})`;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * rng.range(0.5, 1), rng.next() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    // Dried crust cracks: short random walks.
    ctx.strokeStyle = 'rgba(40,32,26,0.22)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 40; i++) {
      let x = rng.next() * S;
      let y = rng.next() * S;
      let a = rng.next() * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let k = 0; k < 8; k++) {
        a += rng.range(-0.8, 0.8);
        x += Math.cos(a) * 9;
        y += Math.sin(a) * 9;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    return tex(c, 1);
  });
}
