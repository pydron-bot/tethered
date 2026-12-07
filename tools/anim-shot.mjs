// Contact sheet from the animation lab (anim.html): one preset, several moments, one camera angle.
//   node tools/anim-shot.mjs <out.png> <preset> <t1,t2,...> [yaw] [compare]
// e.g. `npx -y -p playwright@1.63.0 node tools/anim-shot.mjs shots/run.png run 2,2.1,2.2,2.3 -1.57`
// yaw: 0 = in front, -1.57 = right side, 3.14 = behind. compare = 1 adds the old animation alongside.
// Needs a dev server (npm run dev). SwiftShader: slow but fine for stills.
import { writeFileSync } from 'node:fs';
import { launch } from './pw.mjs';

const [out = 'shots/anim.png', preset = 'run', times = '1,1.1,1.2,1.3', yaw = '-1.2', compare = '0'] = process.argv.slice(2);
const ts = times.split(',').map(Number);
const cmp = compare === '1';
const base = process.env.TETHER_URL ?? 'http://localhost:5178';
const browser = await launch();
const w = cmp ? 560 : 380;
const page = await browser.newPage({ viewport: { width: w, height: 480 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${base}/anim.html?ui=0&pause&preset=${preset}`);
await page.waitForFunction(() => window.__animlab?.ready, null, { timeout: 120000 });
const shots = [];
for (const t of ts) {
  shots.push(
    await page.evaluate(
      ([p, t, y, c]) => {
        window.__animlab.seek(p, t, c);
        window.__animlab.view(y, c ? 6.5 : 4.6, 1.25);
        return window.__animlab.capture();
      },
      [preset, t, Number(yaw), cmp],
    ),
  );
}
// Stitch side by side in the page, with the time under each.
const sheet = await page.evaluate(
  async ([shots, ts]) => {
    const imgs = await Promise.all(shots.map((s) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = s; })));
    const c = document.createElement('canvas');
    c.width = imgs[0].width * imgs.length;
    c.height = imgs[0].height;
    const g = c.getContext('2d');
    imgs.forEach((im, i) => {
      g.drawImage(im, i * im.width, 0);
      g.fillStyle = '#ffb347';
      g.font = `${Math.round(im.height / 22)}px sans-serif`;
      g.fillText(`t=${ts[i]}`, i * im.width + 10, im.height - 12);
      g.fillRect(i * im.width, 0, 2, im.height);
    });
    return c.toDataURL('image/png');
  },
  [shots, ts],
);
writeFileSync(out, Buffer.from(sheet.split(',')[1], 'base64'));
console.log(out, errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no errors');
await browser.close();
