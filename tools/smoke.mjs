// Browser smoke test of the human path: menu → deploy → move/shoot → no errors.
// `npx -y -p playwright@1.63.0 node tools/smoke.mjs` with the dev server up (or TETHER_URL).
import { mkdirSync } from 'node:fs';
import { launch } from './pw.mjs';

const base = process.env.TETHER_URL ?? 'http://localhost:5178';
mkdirSync('shots', { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(base + '/');
await page.waitForTimeout(3000);
await page.click('.team-btn.t1');
await page.waitForTimeout(1500);
const state = () =>
  page.evaluate(() => {
    const m = window.__tether.match;
    const p = m.world.players[m.human];
    // The held weapon's ammo (a role can spawn you with something other than the Carbine).
    return { team: p.team, x: p.pos.x, z: p.pos.z, weapon: p.weapon, ammo: p.ammo[p.weapon], alive: p.alive, time: m.world.time };
  });
const s0 = await state();
await page.keyboard.down('KeyW');
await page.mouse.down();
await page.waitForTimeout(2500);
await page.mouse.up();
await page.keyboard.up('KeyW');
await page.keyboard.down('Tab');
await page.waitForTimeout(400);
await page.screenshot({ path: 'shots/smoke.png' });
await page.keyboard.up('Tab');
const s1 = await state();
await browser.close();
const moved = Math.hypot(s1.x - s0.x, s1.z - s0.z);
const fired = s1.weapon === s0.weapon ? s0.ammo - s1.ammo : 1; // switched (ran dry): it fired
console.log(JSON.stringify({ s0, s1, moved: moved.toFixed(1), fired }));
const ok = s0.team === 1 && s1.time > s0.time && (moved > 3 || !s1.alive) && (fired > 0 || !s1.alive) && errors.length === 0;
if (!ok) {
  console.error('SMOKE FAILED', errors);
  process.exit(1);
}
console.log('smoke ok');
