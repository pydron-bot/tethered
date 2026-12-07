// Screenshot the running game: node tools/shot.mjs <out.png> [path] [waitSeconds]
// e.g. `npx -y -p playwright@1.63.0 node tools/shot.mjs shots/play.png "/?autoplay&seed=3" 20`
// Needs the dev server (npm run dev, :5178). Renders on SwiftShader, so it's slow.
import { launch } from './pw.mjs';

const [out = 'shots/shot.png', path = '/', wait = '8'] = process.argv.slice(2);
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(base + path);
await page.waitForTimeout(Number(wait) * 1000);
await page.screenshot({ path: out });
const info = await page.evaluate(() => {
  const m = window.__tether?.match;
  return m ? { time: m.world.time.toFixed(1), score: m.world.score } : null;
});
console.log(out, JSON.stringify(info), errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
