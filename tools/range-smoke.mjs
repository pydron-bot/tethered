// Browser smoke test of the Firing Range (practice mode): menu → Firing Range →
// shoot the 10 m dummy (stats, damage numbers) → P menu → kill house, facing away
// → movement course → leave. Needs the dev server (or TETHER_URL).
// `npx -y -p playwright@1.63.0 node tools/range-smoke.mjs` — leaves shots/range-*.png.
import { mkdirSync } from 'node:fs';
import { launch } from './pw.mjs';

const base = process.env.TETHER_URL ?? 'http://localhost:5178';
mkdirSync('shots', { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
// Start fresh (no saved practice settings).
await page.addInitScript(() => localStorage.removeItem('tethered.practice'));
await page.goto(base + '/');
await page.waitForTimeout(2500);
await page.click('#btn-range');
await page.waitForTimeout(1500);

const fails = [];
const check = (ok, what) => {
  if (!ok) fails.push(what);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const info = () =>
  page.evaluate(() => {
    const m = window.__tether.match;
    const p = m.world.players[m.human];
    return {
      map: m.world.map.id,
      drill: m.settings?.drill,
      dummies: m.activeDummies?.().filter((d) => d.alive).map((d) => d.name),
      pos: p.pos,
      hits: m.stats?.rows.reduce((n, r) => n + r.hits, 0),
      kills: p.kills,
    };
  });

let s = await info();
check(s.map === 'range' && s.drill === 'lanes', `on the range, target lanes (${s.map}, ${s.drill})`);
check(s.dummies?.length === 6, `six lane dummies up (${s.dummies})`);
check(await page.isVisible('.pr-card'), 'practice HUD card shows');

// Aim at the 10 m dummy's chest and hold fire.
const aim = () =>
  page.evaluate(() => {
    const t = window.__tether;
    const m = t.match;
    const me = m.world.players[m.human];
    const d = m.activeDummies()[0];
    const e = m.world.eye(me);
    const c = m.world.center(d);
    const dx = c.x - e.x;
    const dy = c.y - e.y;
    const dz = c.z - e.z;
    t.input.yaw = Math.atan2(-dx, -dz);
    t.input.pitch = Math.atan2(dy, Math.hypot(dx, dz));
  });
for (let i = 0; i < 10; i++) {
  await aim();
  await page.mouse.down();
  await page.waitForTimeout(120);
  if (i === 6) await page.screenshot({ path: 'shots/range-lanes.png' });
}
await page.mouse.up();
s = await info();
check(s.hits > 0, `hits counted (${s.hits})`);
check(s.kills > 0, `the 10 m dummy went down (${s.kills} kills)`);
await page.waitForTimeout(300);

// Practice menu: P frees the mouse and opens it (or Pause → Practice menu when the lock was refused).
await page.keyboard.press('KeyP');
await page.waitForTimeout(300);
if (!(await page.isVisible('#practice-menu'))) {
  if (await page.isVisible('#btn-practice-menu')) await page.click('#btn-practice-menu');
  await page.waitForTimeout(300);
}
check(await page.isVisible('#practice-menu'), 'practice menu opens');
check((await page.textContent('.pm-stats')).includes('Pulse Carbine'), 'stats table lists the carbine');
await page.screenshot({ path: 'shots/range-menu.png' });

await page.click('.pm-seg button:has-text("Close quarters")');
await page.waitForTimeout(200);
await page.click('.pm-seg button:has-text("Face away")');
await page.waitForTimeout(500);
s = await info();
check(s.drill === 'cqb' && s.pos.x > -26 && s.pos.x < -20, `kill house drill, you at its door (${s.drill}, x ${s.pos.x.toFixed(1)})`);
check(s.dummies?.length === 8, `eight kill house dummies (${s.dummies})`);
await page.click('.pm-resume');
await page.waitForTimeout(800);
check(!(await page.isVisible('#practice-menu')), 'menu closes');
await page.screenshot({ path: 'shots/range-cqb.png' });

// Duel: two live bots in the arena behind the backstop.
const openMenu = async () => {
  await page.keyboard.press('KeyP');
  await page.waitForTimeout(300);
  if (!(await page.isVisible('#practice-menu')) && (await page.isVisible('#btn-practice-menu'))) await page.click('#btn-practice-menu');
  await page.waitForTimeout(200);
};
await openMenu();
await page.click('.pm-seg button:has-text("Duel")');
await page.waitForTimeout(200);
await page.click('.pm-seg button:has-text("2 bots")');
await page.click('.pm-resume');
await page.waitForTimeout(1500);
const duel = await page.evaluate(() => {
  const m = window.__tether.match;
  return { drill: m.settings.drill, bots: m.activeDummies().map((b) => ({ alive: b.alive, z: b.pos.z })), you: m.world.players[m.human].pos.z };
});
check(duel.drill === 'duel' && duel.bots.length === 2 && duel.bots.every((b) => b.alive && b.z < -72) && duel.you < -72, `duel: 2 bots and you in the arena (${JSON.stringify(duel)})`);
await page.screenshot({ path: 'shots/range-duel.png' });

// Movement course.
await page.keyboard.press('KeyP');
await page.waitForTimeout(300);
if (!(await page.isVisible('#practice-menu')) && (await page.isVisible('#btn-practice-menu'))) await page.click('#btn-practice-menu');
await page.click('.pm-seg button:has-text("Movement course")');
await page.waitForTimeout(200);
await page.click('.pm-resume');
await page.waitForTimeout(600);
s = await info();
check(s.drill === 'course' && s.dummies.length === 0, 'movement course, no dummies');
// Chrome may refuse to re-lock the mouse right after it was freed: then the game pauses (click Resume).
if (await page.isVisible('#pause')) {
  await page.waitForTimeout(1200);
  await page.click('#btn-resume');
  await page.waitForTimeout(300);
}
await page.keyboard.down('KeyW');
await page.waitForTimeout(1500);
await page.keyboard.up('KeyW');
const clock = await page.textContent('.pr-clock');
check(/^\d+\.\d\d$/.test(clock ?? ''), `course clock running (${clock})`);
await page.screenshot({ path: 'shots/range-course.png' });

await page.evaluate(() => window.__tether.match.world.time); // still alive
check(errors.length === 0, `no page errors ${errors.length ? JSON.stringify(errors) : ''}`);
await browser.close();
if (fails.length) {
  console.error('RANGE SMOKE FAILED', fails);
  process.exit(1);
}
console.log('range smoke ok');
