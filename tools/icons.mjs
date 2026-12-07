// Renders the PWA icons in public/icons/ from public/icons/icon.svg (headless Chromium):
// `npx -y -p playwright@1.63.0 node tools/icons.mjs`
// icon-192/512.png: rounded square, mark full size. maskable-512.png: full-bleed background, mark scaled
// into the 80% safe zone (Android crops it to a circle or squircle). apple-touch-icon.png: 180 px, square
// (iOS rounds the corners itself). favicon.svg: the rounded version as a vector.
import { readFileSync, writeFileSync } from 'node:fs';
import { launch } from './pw.mjs';

const src = readFileSync('public/icons/icon.svg', 'utf8');
const variant = (rx, scale) => src.replace('__RX__', String(rx)).replace('__SCALE__', String(scale));
const out = [
  ['icon-192.png', 192, variant(96, 1)],
  ['icon-512.png', 512, variant(96, 1)],
  ['maskable-512.png', 512, variant(0, 0.72)],
  ['apple-touch-icon.png', 180, variant(0, 0.86)],
];
writeFileSync('public/icons/favicon.svg', variant(96, 1).replace(/<!--.*?-->\n?/g, ''));
const browser = await launch();
const page = await browser.newPage();
for (const [name, size, svg] of out) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${size}" height="${size}">`);
  await page.locator('img').screenshot({ path: `public/icons/${name}`, omitBackground: true });
  console.log('wrote public/icons/' + name);
}
await browser.close();
