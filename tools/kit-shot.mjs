// Screenshot kit-demo.html views: node tools/kit-shot.mjs <outPrefix> [query] [views]
// e.g. `npx -y -p playwright@1.63.0 node tools/kit-shot.mjs shots/kit "?map=yard" 0,1,5`
// Writes <outPrefix>-<view>.jpg. Needs a dev server. SwiftShader: slow.
import { writeFileSync } from 'node:fs';
import { launch } from './pw.mjs';

const [prefix = 'shots/kit', query = '', which = '0'] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => (m.type() === 'error' ? errors.push(m.text()) : m.text().startsWith('kit:') && console.log(m.text())));
await page.goto(base + '/kit-demo.html' + query);
await page.waitForFunction(() => window.__kit?.ready, null, { timeout: 180000 });
for (const v of which.split(',')) {
  const jpg = await page.evaluate((i) => {
    window.__kit.view(Number(i));
    return window.__kit.capture();
  }, v);
  writeFileSync(`${prefix}-${v}.jpg`, Buffer.from(jpg.split(',')[1], 'base64'));
}
console.log(prefix, `views ${which} of ${await page.evaluate(() => window.__kit.views)}`, errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
