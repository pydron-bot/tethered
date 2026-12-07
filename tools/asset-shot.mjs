// Screenshot the asset viewer (asset-viewer.html) and print each GLB's nodes,
// materials and triangle count: node tools/asset-shot.mjs <out.png> [query] [yaw]
// e.g. `npx -y -p playwright@1.63.0 node tools/asset-shot.mjs shots/assets.png "?only=frame_union,frame_company&spin=0" 0.6`
// Needs a dev server (npm run dev). SwiftShader: slow but fine for stills.
import { writeFileSync } from 'node:fs';
import { launch } from './pw.mjs';

const [out = 'shots/assets.png', query = '?spin=0', yaw = '0.5'] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 700 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(base + '/asset-viewer.html' + query);
await page.waitForFunction(() => window.__viewer?.ready, null, { timeout: 120000 });
const png = await page.evaluate((y) => {
  window.__viewer.view(Number(y));
  return window.__viewer.capture();
}, yaw);
writeFileSync(out, Buffer.from(png.split(',')[1], 'base64'));
const report = await page.evaluate(() => window.__viewer.report);
if (process.env.VERBOSE) console.log(JSON.stringify(report, null, 1));
else for (const [k, r] of Object.entries(report)) console.log(k.padEnd(26), r.error ?? `${r.tris} tris  ${r.materials.join(',')}`);
console.log(out, errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
