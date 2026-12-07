// Screenshots of the full arsenal in first person: live bot play, then (sim
// paused) the viewed frame posed with each weapon, a Haze cloud, a Tripmine
// wire and a cooking grenade. node tools/arsenal-shot.mjs <outDir> [liveSeconds]
// Needs a dev server (TETHER_URL, default :5178). SwiftShader: slow.
import { launch } from './pw.mjs';

const [dir = 'shots', live = '14'] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${base}/?autoplay&seed=3`);
await page.waitForTimeout(Number(live) * 1000);
await page.screenshot({ path: `${dir}/arsenal-live.png` });
const stats = await page.evaluate(() => {
  const w = window.__tether.match.world;
  return { t: w.time.toFixed(0), proj: w.projectiles.map((p) => p.kind), mines: w.mines.length, clouds: w.clouds.length, nades: w.players.map((p) => p.nade + ':' + p.nades).join(' ') };
});
console.log('live', JSON.stringify(stats));

// Pause and pose whoever we're looking through.
const poses = [
  ['smg', { weapon: 5 }],
  ['rail-charging', { weapon: 6, railCharge: 0.7 }],
  ['rail-scoped', { weapon: 6, railCharge: 1, ads: 1 }],
  ['mortar', { weapon: 7 }],
  ['cook-shard', { weapon: 0, cookT: 0.6, nade: 0, nades: 2 }],
  ['blinded', { weapon: 0, blindT: 0.9 }],
];
await page.evaluate(() => {
  const t = window.__tether;
  t.dev.clock.paused = true;
  const w = t.match.world;
  const r = t.renderer;
  const me = w.players.find((p, i) => p.alive && r.frames[i] && !r.frames[i].root.visible) ?? w.players[0];
  window.__me = me.id;
  // A Haze cloud ahead and a wired Tripmine to the side.
  const d = { x: -Math.sin(me.yaw), z: -Math.cos(me.yaw) };
  w.blast({ x: me.pos.x + d.x * 8 + d.z * 3, y: me.pos.y + 0.3, z: me.pos.z + d.z * 8 - d.x * 3 }, 'haze', me);
  me.nade = 3;
  me.nades = 2;
  const yaw = me.yaw;
  me.pitch = -0.6;
  me.yaw = yaw + 0.25;
  w.plantMine(me, false);
  me.yaw = yaw - 0.9;
  me.pitch = 0;
  w.plantMine(me, true);
  // The sim is paused: age the cloud and arm the mines by hand.
  for (const c of w.clouds) c.born -= 2;
  for (const m of w.mines) m.armAt -= 2;
  window.__placed = { mines: w.mines.length, clouds: w.clouds.length };
  me.yaw = yaw;
  me.pitch = 0;
});
console.log('placed', JSON.stringify(await page.evaluate(() => window.__placed)));
for (const [name, pose] of poses) {
  await page.evaluate((pose) => {
    const w = window.__tether.match.world;
    const me = w.players[window.__me];
    Object.assign(me, { switchT: 0, ads: 0, railCharge: 0, cookT: -1, blindT: 0, alive: true }, pose);
    me.has = me.has.map(() => true);
    me.ammo = me.ammo.map((a) => Math.max(a, 10));
  }, pose);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${dir}/arsenal-${name}.png` });
  console.log(name);
}
console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
