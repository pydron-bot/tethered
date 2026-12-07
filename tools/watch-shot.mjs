// Screenshot watch mode as a phone would see it (touch, no mouse), plus the menu.
// `npx -y -p playwright@1.63.0 node tools/watch-shot.mjs [wait]` with the dev server up.
import { mkdirSync } from 'node:fs';
import { launch } from './pw.mjs';

const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const wait = Number(process.argv[2] ?? 20);
mkdirSync('shots', { recursive: true });
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(base + '/');
await page.waitForTimeout(4000);
await page.screenshot({ path: 'shots/phone-menu.png' });
await page.tap('#btn-watch');
await page.waitForTimeout(wait * 1000);
await page.screenshot({ path: 'shots/phone-watch.png' });
await page.tap('#spec-view');
await page.waitForTimeout(wait * 500);
await page.screenshot({ path: 'shots/phone-eyes.png' });
const info = await page.evaluate(() => ({ t: window.__tether.match.world.time.toFixed(1), touch: document.body.classList.contains('touch'), watching: document.body.classList.contains('watching') }));
console.log(JSON.stringify(info), errors.length ? `ERRORS ${errors.join(' | ')}` : 'no errors');
await browser.close();
