// Browser smoke test of playing with a game controller, on a desktop and on a phone
// (touch, landscape): a simulated standard-mapping pad is plugged in, then the menu is
// driven with it (highlight, slider, deploy), the match is played (move, look, fire),
// paused with Start, resumed with B, left from the pause menu, and watch mode is cycled.
// `npx -y -p playwright@1.63.0 node tools/pad-smoke.mjs` with the dev server up (or TETHER_URL).
// Leaves shots/pad-desktop.png and shots/pad-phone.png.
import { mkdirSync } from 'node:fs';
import { launch } from './pw.mjs';

const base = process.env.TETHER_URL ?? 'http://localhost:5178';
mkdirSync('shots', { recursive: true });
const browser = await launch();
const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, Back: 8, Start: 9, LS: 10, RS: 11, Up: 12, Down: 13, Left: 14, Right: 15 };
let failed = false;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${info}`);
  if (!ok) failed = true;
};

async function run(label, ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  await ctx.addInitScript(() => {
    const pad = { id: 'Simulated pad', index: 0, connected: false, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
    window.__pad = pad;
    Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad.connected ? pad : null, null, null, null] });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const set = (b, v) => page.evaluate(([b, v]) => (window.__pad.buttons[b] = { pressed: v > 0, touched: v > 0, value: v }), [b, v]);
  const press = async (b, ms = 120) => {
    await set(b, 1);
    await page.waitForTimeout(ms);
    await set(b, 0);
    await page.waitForTimeout(150);
  };
  const axes = (a) => page.evaluate((a) => (window.__pad.axes = a), a);
  // Software WebGL can render a frame every few hundred ms: wait for results instead of checking at a fixed time.
  const until = async (fn, ms = 8000) => {
    const t0 = Date.now();
    for (;;) {
      if (await fn()) return true;
      if (Date.now() - t0 > ms) return false;
      await page.waitForTimeout(100);
    }
  };
  const gameTime = () => page.evaluate(() => window.__tether.match.world.time);
  const focus = () => page.evaluate(() => {
    const el = document.querySelector('.pad-focus');
    return el ? el.id || el.className : '';
  });
  /** Press a menu direction and wait for the highlight to move. */
  const step = async (b) => {
    const f = await focus();
    await press(b, 60);
    await until(async () => (await focus()) !== f, 3000);
  };
  const ui = () => page.evaluate(() => ({
    menu: !document.getElementById('menu').classList.contains('hidden'),
    paused: !document.getElementById('pause').classList.contains('hidden'),
    inGame: document.body.classList.contains('in-game'),
    watching: document.body.classList.contains('watching'),
    pad: document.body.classList.contains('pad'),
    deployShown: getComputedStyle(document.querySelector('.deploy')).display !== 'none',
  }));
  const me = () => page.evaluate(() => {
    const m = window.__tether.match;
    const p = m.world.players[m.human];
    return p ? { team: p.team, x: p.pos.x, z: p.pos.z, yaw: p.yaw, ammo: p.ammo[p.weapon], weapon: p.weapon, alive: p.alive, h: m.human } : null;
  });

  await page.goto(base + '/');
  await page.waitForTimeout(3000);
  const before = await ui();
  if (label === 'phone') check(`${label}: no deploy buttons without a controller`, !before.deployShown);
  await page.evaluate(() => (window.__pad.connected = true));
  await press(B.Start); // browsers reveal a pad on its first press
  await until(async () => (await ui()).pad && (await focus()) !== '');
  const after = await ui();
  check(`${label}: controller seen, deploy buttons shown`, after.pad && after.deployShown);
  check(`${label}: first control highlighted`, (await focus()).includes('team-btn t0'), await focus());
  await step(B.Right);
  check(`${label}: right moves along the row`, (await focus()).includes('team-btn t1'), await focus());

  // Down to the Stick slider, nudge it right, then back up to Cassius Ore.
  for (let i = 0; i < 25 && (await focus()) !== 'set-stick'; i++) await step(B.Down);
  const s0 = await page.evaluate(() => Number(document.getElementById('set-stick').value));
  await press(B.Right);
  await until(() => page.evaluate((s0) => Number(document.getElementById('set-stick').value) !== s0, s0));
  const s1 = await page.evaluate(() => Number(document.getElementById('set-stick').value));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tethered.settings') ?? '{}').stickSens);
  check(`${label}: stick speed slider changes and saves`, s1 > s0 && saved === s1, `${s0} → ${s1} (saved ${saved})`);
  for (let i = 0; i < 25 && !(await focus()).includes('team-btn t1'); i++) await step(B.Up);

  // Deploy and play.
  await press(B.A);
  await until(async () => (await ui()).inGame);
  await page.waitForTimeout(500);
  const p0 = await me();
  check(`${label}: A deploys`, (await ui()).inGame && p0?.team === 1, JSON.stringify(p0));
  // Hold forward + fire for 2.5 s of game time (slow frames give less game time per real second), then turn for 0.5 s.
  const g0 = await gameTime();
  await axes([0, -1, 0, 0]);
  await set(B.RT, 1);
  await until(async () => (await gameTime()) - g0 > 2.5, 60000);
  await set(B.RT, 0);
  const g1 = await gameTime();
  await axes([0, 0, 1, 0]);
  await until(async () => (await gameTime()) - g1 > 0.5, 30000);
  await axes([0, 0, 0, 0]);
  const p1 = await me();
  const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  check(`${label}: stick moves, trigger fires, right stick turns`, (moved > 3 && p1.ammo < p0.ammo && Math.abs(p1.yaw - p0.yaw) > 0.3) || !p1.alive, `moved ${moved.toFixed(1)} m, ammo ${p0.ammo} → ${p1.ammo}, yaw ${p0.yaw.toFixed(2)} → ${p1.yaw.toFixed(2)}`);
  await press(B.Right);
  await until(async () => (await me()).weapon !== p1.weapon);
  check(`${label}: D-pad → switches weapon`, (await me()).weapon !== p1.weapon || !p1.alive, `${p1.weapon} → ${(await me()).weapon}`);
  // Y: the role ability (when the match has roles).
  const roles = await page.evaluate(() => !!window.__tether.match.world.settings.roles);
  if (roles) {
    await press(B.Y);
    const used = await until(() => page.evaluate(() => {
      const m = window.__tether.match;
      const p = m.world.players[m.human];
      return !p.alive || p.abilityCd > 0;
    }));
    check(`${label}: Y uses the role ability`, used);
    // Down: D-pad ▶ picks the next role instead of a weapon.
    const r0 = await page.evaluate(() => {
      const m = window.__tether.match;
      const p = m.world.players[m.human];
      m.world.devKill(p);
      return p.nextRole;
    });
    await press(B.Right);
    const picked = await until(() => page.evaluate((r0) => {
      const m = window.__tether.match;
      return m.world.players[m.human].nextRole !== r0;
    }, r0));
    check(`${label}: while down, D-pad ▶ picks the next role`, picked);
    await press(B.Left); // back to the role it had
  }
  await page.screenshot({ path: `shots/pad-${label}.png` });

  await press(B.Start);
  check(`${label}: Start pauses`, await until(async () => (await ui()).paused), await focus());
  await press(B.B);
  await until(async () => !(await ui()).paused);
  const resumed = await ui();
  check(`${label}: B resumes`, !resumed.paused && resumed.inGame);
  await page.waitForTimeout(400);
  check(`${label}: still playing a moment later (no pointer lock needed)`, !(await ui()).paused);
  await press(B.Start);
  await until(async () => (await focus()) === 'btn-resume');
  await step(B.Down);
  check(`${label}: down to Leave match`, (await focus()) === 'btn-quit', await focus());
  await press(B.A);
  check(`${label}: A leaves to the menu`, await until(async () => (await ui()).menu));

  // Watch mode: down to Watch the bots, cycle with RB, B back to the menu.
  for (let i = 0; i < 25 && (await focus()) !== 'btn-watch'; i++) await step(B.Down);
  await press(B.A);
  await until(async () => (await ui()).watching);
  await page.waitForTimeout(500);
  const name = () => page.evaluate(() => document.getElementById('spec-name').textContent);
  const w0 = await name();
  await press(B.RB);
  await until(async () => (await name()) !== w0);
  const w1 = await name();
  check(`${label}: watch mode, RB cycles frames`, (await ui()).watching && w0 !== w1, `${w0} → ${w1}`);
  await press(B.B);
  check(`${label}: B leaves watch mode`, await until(async () => (await ui()).menu));

  // Firing Range: Back opens the practice menu, the pad moves through it, B closes it.
  for (let i = 0; i < 25 && (await focus()) !== 'btn-range'; i++) await step(B.Up);
  await press(B.A);
  await until(() => page.evaluate(() => document.body.classList.contains('practice') && document.body.classList.contains('in-game')));
  await page.waitForTimeout(500);
  await press(B.Back);
  const pmOpen = await until(() => page.evaluate(() => !document.getElementById('practice-menu').classList.contains('hidden') && !!document.querySelector('#practice-menu .pad-focus')));
  await step(B.Down);
  await step(B.Down);
  const pmFocus = await page.evaluate(() => !!document.querySelector('#practice-menu .pad-focus'));
  await press(B.B);
  const pmClosed = await until(() => page.evaluate(() => document.getElementById('practice-menu').classList.contains('hidden') && document.body.classList.contains('in-game')));
  check(`${label}: range practice menu opens (Back), navigates, closes (B)`, pmOpen && pmFocus && pmClosed, JSON.stringify({ pmOpen, pmFocus, pmClosed }));
  await press(B.Start);
  await until(async () => (await focus()) === 'btn-resume');
  await step(B.Down);
  await step(B.Down);
  check(`${label}: range pause menu lists Practice menu too`, (await focus()) === 'btn-quit', await focus());
  await press(B.A);
  await until(async () => (await ui()).menu);

  // Unplugging the controller on a phone takes the deploy buttons away again.
  await page.evaluate(() => (window.__pad.connected = false));
  if (label === 'phone') check(`${label}: controller gone, deploy hidden again`, await until(async () => !(await ui()).deployShown));
  check(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
  await ctx.close();
}

await run('desktop', { viewport: { width: 1280, height: 720 } });
await run('phone', { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
await browser.close();
if (failed) {
  console.error('PAD SMOKE FAILED');
  process.exit(1);
}
console.log('pad smoke ok');
