// The Bastion APC in the browser (Tailings Basin): the parked carrier, driving it
// out of the yard (driver chase camera), deployed (legs down, beacon), and the
// gunner's view over the turret, firing. node tools/apc-shot.mjs [outDir]
// Needs a dev server (TETHER_URL, default :5178). SwiftShader is slow, so the
// tool pauses the clock and steps the match itself.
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
const shot = async (name) => {
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${dir}/${name}.png`, timeout: 90000 });
};
const idle = `{ mx: 0, mz: 0, yaw: 0, pitch: 0, jump: false, crouch: false, fire: false, alt: false, ads: false, dodge: 0, weapon: -1, reload: false, throw: false, throwAlt: false }`;

// Stand by the carrier, looking at it: the prompt.
const near = await page.evaluate(() => {
  const t = window.__tether;
  const w = t.match.world;
  const me = w.players[t.match.human];
  const v = w.vehicles.find((x) => x.team === me.team && x.kind === 'apc');
  t.dev.clock.paused = true;
  // A bot may have taken it already: everyone out, back on its pad.
  for (const id of [v.driver, v.gunner]) if (id >= 0) w.exitVehicle(w.players[id], true);
  const pad = w.map.vehicles[v.pad];
  v.pos = { ...pad.pos };
  v.prevPos = { ...pad.pos };
  v.yaw = v.prevYaw = pad.yaw;
  v.vel = { x: 0, y: 0, z: 0 };
  v.deployed = false;
  me.pos = { x: v.pos.x + 2, y: v.pos.y, z: v.pos.z + 3.2 };
  me.prevPos = { ...me.pos };
  t.input.yaw = Math.atan2(-(v.pos.x - me.pos.x), -(v.pos.z - me.pos.z));
  t.input.pitch = -0.15;
  return { apc: v.id, pos: v.pos };
});
await page.evaluate((idle) => {
  const t = window.__tether;
  for (let i = 0; i < 3; i++) t.match.step({ ...eval(`(${idle})`), yaw: t.input.yaw, pitch: t.input.pitch });
}, idle);
const prompt = await page.evaluate(() => document.querySelector('.vpanel')?.textContent);
await shot('apc-prompt');

// Get in, drive out of the gate towards the middle.
const drive = await page.evaluate((idle) => {
  const t = window.__tether;
  const m = t.match;
  const w = m.world;
  const me = w.players[m.human];
  const I = () => eval(`(${idle})`);
  m.step({ ...I(), use: true, yaw: t.input.yaw });
  const v = w.vehicleById(me.vehicle);
  if (!v) {
    const a = w.vehicles.find((x) => x.kind === 'apc' && x.team === me.team);
    return { notIn: true, me: me.pos, alive: me.alive, apc: a && a.pos, reach: !!w.vehicleInReach(me), driver: a && a.driver };
  }
  for (let i = 0; i < 60 * 9; i++) {
    const yaw = -Math.PI / 2 + Math.max(-0.3, Math.min(0.3, (v.pos.z + 5) * 0.08));
    t.input.yaw = yaw;
    t.input.pitch = -0.1;
    m.step({ ...I(), mz: 1, yaw, pitch: -0.1 });
    if (v.pos.x > -100) break;
  }
  return { x: v.pos.x.toFixed(1), z: v.pos.z.toFixed(1), speed: Math.hypot(v.vel.x, v.vel.z).toFixed(1), hp: v.health };
}, idle);
console.log(JSON.stringify(drive));
const driveHud = await page.evaluate(() => document.querySelector('.vpanel')?.textContent);
await shot('apc-drive');

// Stop and deploy.
const dep = await page.evaluate((idle) => {
  const t = window.__tether;
  const m = t.match;
  const w = m.world;
  const me = w.players[m.human];
  const v = w.vehicleById(me.vehicle);
  if (!v) return 'not in';
  const I = () => eval(`(${idle})`);
  for (let i = 0; i < 60 * 6 && Math.hypot(v.vel.x, v.vel.z) > 0.5; i++) m.step({ ...I(), mz: -1, yaw: v.yaw });
  for (let i = 0; i < 4; i++) m.step({ ...I(), yaw: v.yaw });
  m.step({ ...I(), ability: true, yaw: v.yaw });
  for (let i = 0; i < 60; i++) m.step({ ...I(), yaw: v.yaw });
  return v.deployed;
}, idle);
const depHud = await page.evaluate(() => document.querySelector('.vpanel')?.textContent);
await shot('apc-deployed-hud');
await page.evaluate(() => {
  const t = window.__tether;
  const w = t.match.world;
  const v = w.vehicles.find((x) => x.kind === 'apc' && x.deployed);
  t.dev.setFreecam(true);
  const fc = t.dev.freecam;
  fc.pos = { x: v.pos.x + 6, y: v.pos.y + 3.2, z: v.pos.z + 7 };
  fc.yaw = Math.atan2(6, 7);
  fc.pitch = -0.25;
});
await shot('apc-deployed');

// The gunner's seat: over the turret, firing down the valley.
const gun = await page.evaluate((idle) => {
  const t = window.__tether;
  t.dev.setFreecam(false);
  const m = t.match;
  const w = m.world;
  const me = w.players[m.human];
  const v = w.vehicles.find((x) => x.kind === 'apc' && x.deployed);
  const I = () => eval(`(${idle})`);
  m.step({ ...I(), use: true, yaw: v.yaw }); // out of the driver's seat
  v.deployed = false;
  me.vehicle = v.id;
  me.seat = 1;
  v.gunner = me.id;
  const yaw = v.yaw + 0.25;
  t.input.yaw = yaw;
  t.input.pitch = -0.04;
  for (let i = 0; i < 60; i++) m.step({ ...I(), yaw, pitch: -0.04 });
  for (let i = 0; i < 40; i++) m.step({ ...I(), yaw, pitch: -0.04, fire: true });
  return { heat: v.heat.toFixed(2), gunYaw: v.gunYaw.toFixed(2) };
}, idle);
const gunHud = await page.evaluate(() => document.querySelector('.vpanel')?.textContent);
await page.evaluate(() => (window.__tether.dev.clock.paused = false));
await page.waitForTimeout(300);
await page.evaluate(() => (window.__tether.dev.clock.paused = true));
await shot('apc-gunner');
console.log(JSON.stringify(drive));
console.log(JSON.stringify({ near, prompt, drive, driveHud, dep, depHud, gun, gunHud, errors }, null, 1));
await browser.close();
