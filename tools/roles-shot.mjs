// Roles in the browser: pick Engineer on the menu, deploy, drop a Sentry (F),
// then a free-camera look at a Sentry and a cloaked Infiltrator, and the
// death screen's role picker. node tools/roles-shot.mjs [outDir]
// Needs a dev server (TETHER_URL, default :5178). SwiftShader: slow.
import { launch } from './pw.mjs';

const [dir = 'shots'] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${base}/?map=yard&seed=4`);
await page.waitForTimeout(3000);
await page.selectOption('#set-role', 'engineer');
const note = await page.textContent('#role-note');
await page.screenshot({ path: `${dir}/roles-menu.png`, timeout: 90000 });
await page.click('.team-btn.t0');
await page.waitForTimeout(2500);
await page.keyboard.press('f');
await page.waitForTimeout(1500);
const live = await page.evaluate(() => {
  const w = window.__tether.match.world;
  const me = w.players[window.__tether.match.human];
  return { role: me.role, roles: w.settings.roles, has: me.has, sentries: w.sentries.length, cd: me.abilityCd.toFixed(1), hud: document.querySelector('.wability')?.textContent };
});
await page.screenshot({ path: `${dir}/roles-sentry-fp.png`, timeout: 90000 });

// Free camera: a Sentry and a cloaked Infiltrator side by side.
await page.evaluate(() => {
  const t = window.__tether;
  const w = t.match.world;
  const me = w.players[t.match.human];
  const s = w.sentries[0];
  const inf = w.players.find((p) => p.bot && p.team === me.team && p.alive) ?? w.players[1];
  if (s) {
    inf.pos = { x: s.pos.x + 1.6, y: s.pos.y, z: s.pos.z };
    inf.prevPos = { ...inf.pos };
  }
  inf.cloakT = 30;
  t.dev.clock.paused = true;
  t.dev.setFreecam(true);
  const fc = t.dev.freecam;
  const at = s ? s.pos : me.pos;
  fc.pos = { x: at.x + 0.8, y: at.y + 2.2, z: at.z + 4 };
  fc.yaw = 0.15;
  fc.pitch = -0.35;
});
await page.waitForTimeout(2500);
await page.screenshot({ path: `${dir}/roles-sentry-cloak.png`, timeout: 90000 });

// The death screen: pick a role for the next frame with 1-4.
await page.evaluate(() => {
  const t = window.__tether;
  t.dev.setFreecam(false);
  t.dev.clock.paused = false;
  t.match.world.devKill(t.match.world.players[t.match.human]);
});
await page.waitForTimeout(400);
await page.keyboard.press('3');
await page.waitForTimeout(800);
const dead = await page.evaluate(() => {
  const t = window.__tether;
  const me = t.match.world.players[t.match.human];
  return { nextRole: me.nextRole, pick: document.querySelector('.rolepick')?.textContent };
});
await page.screenshot({ path: `${dir}/roles-dead.png`, timeout: 90000 });
console.log(JSON.stringify({ note, live, dead }));
console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
