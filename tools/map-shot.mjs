// Overview screenshots of an arena from the dev free camera while bots play it:
// node tools/map-shot.mjs <mapId> [outDir] [x,y,z,yawDeg,pitchDeg ...]
// Without camera poses it shoots four high corner views and one from above the
// middle. Needs a dev server (TETHER_URL, default :5178). SwiftShader: slow.
import { launch } from './pw.mjs';

const [map = 'terminal', dir = 'shots', ...given] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${base}/?map=${encodeURIComponent(map)}&autoplay&seed=2`);
await page.waitForTimeout(12000);

const bounds = await page.evaluate(() => {
  const b = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  const t = window.__tether.match.world.map.terrain;
  if (t) return { x0: t.x0, x1: t.x0 + (t.nx - 1) * t.cell, z0: t.z0, z1: t.z0 + (t.nz - 1) * t.cell };
  for (const q of window.__tether.match.world.map.boxes) {
    if (q.kind !== 'floor') continue;
    b.x0 = Math.min(b.x0, q.min.x);
    b.x1 = Math.max(b.x1, q.max.x);
    b.z0 = Math.min(b.z0, q.min.z);
    b.z1 = Math.max(b.z1, q.max.z);
  }
  return b;
});
const deg = Math.PI / 180;
// yaw 0 looks along -z; yaw +90° looks along -x.
const poses = given.length
  ? given.map((s, i) => {
      const [x, y, z, yaw, pitch] = s.split(',').map(Number);
      return { name: `view${i + 1}`, x, y, z, yaw: yaw * deg, pitch: pitch * deg };
    })
  : (() => {
      const { x0, x1, z0, z1 } = bounds;
      const h = Math.max(x1 - x0, z1 - z0) * 0.32;
      const corner = (name, x, z) => ({ name, x, y: h, z, yaw: Math.atan2(x, z), pitch: -0.55 });
      return [
        corner('ne', x1 * 0.92, z0 * 0.92),
        corner('nw', x0 * 0.92, z0 * 0.92),
        corner('se', x1 * 0.92, z1 * 0.92),
        corner('sw', x0 * 0.92, z1 * 0.92),
        { name: 'top', x: 0, y: h * 2.2, z: (z1 - z0) * 0.35, yaw: 0, pitch: -1.15 },
      ];
    })();

for (const p of poses) {
  await page.evaluate((p) => {
    const t = window.__tether;
    t.dev.setFreecam?.(true);
    const fc = t.dev.freecam;
    if (!fc.on) fc.enable(t.renderer.camera);
    fc.pos = { x: p.x, y: p.y, z: p.z };
    fc.yaw = p.yaw;
    fc.pitch = p.pitch;
  }, p);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${dir}/${map}-${p.name}.png`, timeout: 90000 });
  console.log(`${dir}/${map}-${p.name}.png`);
}
console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
