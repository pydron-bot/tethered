// Vehicles in the browser: deploy on Tailings Basin, walk up to a Runner bike,
// E to get on (chase camera), ride out of the gate, then a free-camera look at
// a parked bike and a bot riding one. node tools/vehicle-shot.mjs [outDir]
// Needs a dev server (TETHER_URL, default :5178). SwiftShader: slow.
import { launch } from './pw.mjs';

const [dir = 'shots'] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${base}/?map=basin&seed=4`);
await page.waitForTimeout(3000);
await page.click('.team-btn.t0');
await page.waitForTimeout(2500);
// Stand beside a bike, looking along it towards the gate.
const near = await page.evaluate(() => {
  const t = window.__tether;
  const w = t.match.world;
  const me = w.players[t.match.human];
  const v = w.vehicles.find((x) => x.team === me.team && x.driver < 0);
  me.pos = { x: v.pos.x - 1.4, y: v.pos.y, z: v.pos.z + 1.7 };
  me.prevPos = { ...me.pos };
  t.input.yaw = v.yaw - 0.5;
  t.input.pitch = -0.25;
  return { bike: v.id };
});
await page.waitForTimeout(800);
const prompt = await page.evaluate(() => document.querySelector('.vpanel')?.textContent);
await page.screenshot({ path: `${dir}/vehicle-prompt.png`, timeout: 90000 });
await page.keyboard.press('e');
// Software WebGL runs the sim slowly: wait on the game, not the clock.
await page.waitForFunction(() => window.__tether.match.world.players[window.__tether.match.human].vehicle >= 0, null, { timeout: 60000, polling: 500 }).catch(() => {});
// Software WebGL runs the sim too slowly to drive in real time: pause the clock and
// step the match from here (same inputs a player would give: look to steer, W).
const riding = await page.evaluate(() => window.__tether.match.world.players[window.__tether.match.human].vehicle);
const ride = await page.evaluate(() => {
  const t = window.__tether;
  const m = t.match;
  const w = m.world;
  const me = w.players[m.human];
  t.dev.clock.paused = true;
  for (let i = 0; i < 60 * 5; i++) {
    const v = w.vehicleById(me.vehicle);
    if (!v) break;
    const yaw = v.pos.x < -126 && Math.abs(v.pos.z) > 1.5 ? Math.atan2(-(-132 - v.pos.x), -(0 - v.pos.z)) : -Math.PI / 2 + Math.max(-0.4, Math.min(0.4, v.pos.z * 0.1));
    t.input.yaw = yaw;
    t.input.pitch = -0.12;
    // Slow in the yard (tight turn to the gate), flat out once through it.
    const mz = v.pos.x < -126 && Math.hypot(v.vel.x, v.vel.z) > 7 ? 0 : 1;
    m.step({ mx: 0, mz, yaw, pitch: -0.12, jump: false, crouch: false, fire: false, alt: false, ads: false, dodge: 0, weapon: -1, reload: false, throw: false, throwAlt: false });
    if (v.pos.x > -95) break;
  }
  const v = w.vehicleById(me.vehicle);
  return v ? { x: v.pos.x.toFixed(1), z: v.pos.z.toFixed(1), speed: Math.hypot(v.vel.x, v.vel.z).toFixed(1) } : null;
});
await page.waitForTimeout(2500);
const rideHud = await page.evaluate(() => document.querySelector('.vpanel')?.textContent);
await page.screenshot({ path: `${dir}/vehicle-ride.png`, timeout: 90000 });

// Free camera: a parked bike close up.
await page.evaluate(() => {
  const t = window.__tether;
  const w = t.match.world;
  const v = w.vehicles.find((x) => x.driver < 0) ?? w.vehicles[0];
  t.dev.setFreecam(true);
  const fc = t.dev.freecam;
  fc.pos = { x: v.pos.x + 2.6, y: v.pos.y + 1.6, z: v.pos.z + 2.6 };
  fc.yaw = Math.atan2(2.6, 2.6);
  fc.pitch = -0.3;
});
await page.waitForTimeout(2500);
await page.screenshot({ path: `${dir}/vehicle-parked.png`, timeout: 90000 });
console.log(JSON.stringify({ near, prompt, riding, ride, rideHud, errors }, null, 1));
await browser.close();
