// Browser smoke test of the map designer: draw + move a box, validate, run a
// short bot match, save, then Play opens the game on the custom map.
// `npx -y -p playwright@1.63.0 node tools/editor-smoke.mjs` with the dev server up (or TETHER_URL).
import { mkdirSync } from 'node:fs';
import { launch } from './pw.mjs';

const base = process.env.TETHER_URL ?? 'http://localhost:5178';
mkdirSync('shots', { recursive: true });
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await ctx.newPage();
const errors = [];
const watchErrors = (p, tag) => {
  p.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
  p.on('console', (m) => m.type() === 'error' && errors.push(`${tag}: ${m.text()}`));
};
watchErrors(page, 'editor');
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Smoke Test' : undefined));
const check = (cond, msg) => {
  if (!cond) {
    console.error('EDITOR SMOKE FAILED:', msg, errors);
    process.exit(1);
  }
};

await page.goto(base + '/editor.html');
await page.waitForTimeout(2500);
await page.screenshot({ path: 'shots/editor-0.png' });
const doc = () => page.evaluate(() => {
  const st = window.__editor.st;
  return { boxes: st.doc.boxes.length, built: st.built.map.boxes.length, sel: [...st.selection], mirrorX: st.doc.mirrorX, dirty: st.dirty };
});
const d0 = await doc();
check(d0.mirrorX && d0.boxes > 50, `opened Ore Terminal folded: ${JSON.stringify(d0)}`);

// Draw a box in an empty part of the +x half (world (52..56, -38..-35), the base yard).
const plan = await page.$('#plan');
const bb = await plan.boundingBox();
const toScreen = (x, z) => page.evaluate(([x, z]) => window.__editor.plan.toScreen(x, z), [x, z]);
await page.keyboard.press('b');
let [sx, sy] = await toScreen(52, -38);
let [ex, ey] = await toScreen(56, -35);
await page.mouse.move(bb.x + sx, bb.y + sy);
await page.mouse.down();
await page.mouse.move(bb.x + ex, bb.y + ey, { steps: 6 });
await page.mouse.up();
const d1 = await doc();
check(d1.boxes === d0.boxes + 1 && d1.built === d0.built + 2, `box drawn (and mirrored): ${JSON.stringify(d1)}`);
const boxAt = () => page.evaluate(() => {
  const st = window.__editor.st;
  const b = st.selected()[0].ent;
  return { min: b.min, max: b.max, kind: b.kind };
});
const b1 = await boxAt();

// Move it with the select tool: drag its middle 3 m in +x.
await page.keyboard.press('v');
[sx, sy] = await toScreen(54, -36.5);
[ex, ey] = await toScreen(57, -36.5);
await page.mouse.move(bb.x + sx, bb.y + sy);
await page.mouse.down();
await page.mouse.move(bb.x + ex, bb.y + ey, { steps: 8 });
await page.mouse.up();
const b2 = await boxAt();
check(Math.abs(b2.min.x - b1.min.x - 3) < 1e-6 && b2.min.z === b1.min.z, `box moved 3 m: ${JSON.stringify([b1, b2])}`);
// Undo / redo.
await page.keyboard.press('Control+z');
check((await boxAt()).min.x === b1.min.x, 'undo moves it back');
await page.keyboard.press('Control+Shift+z');
check((await boxAt()).min.x === b2.min.x, 'redo');

// Resize with the east edge handle: +1 m.
[sx, sy] = await toScreen(b2.max.x, (b2.min.z + b2.max.z) / 2);
[ex] = await toScreen(b2.max.x + 1, 0);
await page.mouse.move(bb.x + sx, bb.y + sy);
await page.mouse.down();
await page.mouse.move(bb.x + ex, bb.y + sy, { steps: 5 });
await page.mouse.up();
const b3 = await boxAt();
check(b3.max.x === b2.max.x + 1 && b3.min.x === b2.min.x, `resized: ${JSON.stringify(b3)}`);

// Clicking its generated mirror twin (at -x) selects the source.
await page.keyboard.press('Escape');
[sx, sy] = await toScreen(-(b3.min.x + b3.max.x) / 2, (b3.min.z + b3.max.z) / 2);
await page.mouse.click(bb.x + sx, bb.y + sy);
check((await doc()).sel[0] === d1.sel[0], `ghost click selects the source: ${JSON.stringify((await doc()).sel)} vs ${d1.sel}`);

// Copy / paste / delete.
await page.keyboard.press('Control+c');
[sx, sy] = await toScreen(45, -30);
await page.mouse.move(bb.x + sx, bb.y + sy);
await page.keyboard.press('Control+v');
check((await doc()).boxes === d1.boxes + 1, 'pasted');
await page.keyboard.press('Delete');
check((await doc()).boxes === d1.boxes, 'deleted');

// Place a spawn and a jump pad.
const counts = () => page.evaluate(() => ({ spawns: window.__editor.st.doc.spawns.length, pads: window.__editor.st.doc.pads.length }));
const c0 = await counts();
await page.keyboard.press('s');
[sx, sy] = await toScreen(48, -38);
await page.mouse.click(bb.x + sx, bb.y + sy);
await page.keyboard.press('j');
[sx, sy] = await toScreen(40, -28);
await page.mouse.click(bb.x + sx, bb.y + sy);
const c1 = await counts();
check(c1.spawns === c0.spawns + 1 && c1.pads === c0.pads + 1, `placed spawn + pad: ${JSON.stringify([c0, c1])}`);
await page.keyboard.press('Control+z');
await page.keyboard.press('Control+z');
check(JSON.stringify(await counts()) === JSON.stringify(c0), 'undo placements');
await page.keyboard.press('v');

// The 3D preview catches up with the edits.
await page.waitForFunction(() => window.__editor.preview.builtGen === window.__editor.st.gen, null, { timeout: 10000 });
await page.screenshot({ path: 'shots/editor-1-box.png' });

// Validate (nav graph in the worker).
await page.keyboard.press('Shift+V');
await page.waitForFunction(() => !window.__editor.st.resultsStale && window.__editor.st.nav, null, { timeout: 30000 });
const issues = await page.evaluate(() => window.__editor.st.issues.map((i) => `${i.sev} ${i.msg}`));
console.log('validation:', issues.length ? issues : 'clean');
await page.keyboard.press('n');
await page.screenshot({ path: 'shots/editor-2-validate.png' });
await page.keyboard.press('n');

// Short headless bot match.
await page.click('.tabs button[data-tab="test"]');
await page.selectOption('#test-secs', '30');
await page.fill('#test-size', '4');
await page.click('#btn-test');
await page.waitForFunction(() => window.__editor.st.test, null, { timeout: 60000 });
const t = await page.evaluate(() => window.__editor.st.test);
console.log('bot match:', t.score, 'deaths', t.deaths.length, 'pickups taken', t.pickups.reduce((a, b) => a + b, 0));
check(t.deaths.length > 0, 'bot match had deaths');
await page.screenshot({ path: 'shots/editor-3-test.png' });

// Save (prompt answered "Smoke Test") and play-test.
await page.keyboard.press('Control+s');
const stored = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('tethered.maps') ?? '{}')));
check(stored.includes('custom:smoke-test'), `saved: ${stored}`);
const [game] = await Promise.all([ctx.waitForEvent('page'), page.click('#btn-play')]);
watchErrors(game, 'game');
await game.waitForLoadState();
await game.waitForTimeout(3000);
check(game.url().includes('map=custom%3Asmoke-test') || game.url().includes('map=custom:smoke-test'), `play url ${game.url()}`);
const note = await game.textContent('#mode-note');
check(note.includes('Smoke Test'), `game menu shows the custom map: ${note}`);
const mapId = await game.evaluate(() => window.__tether.match.world.map.id);
check(mapId === 'custom:smoke-test', `game runs the custom map: ${mapId}`);
await game.screenshot({ path: 'shots/editor-4-game.png' });

// Watch bots reuses the play-test tab, straight into watch mode.
await page.bringToFront();
await page.click('#btn-watch');
await game.waitForURL(/watch/, { timeout: 10000 });
await game.waitForTimeout(2500);
check(await game.evaluate(() => document.body.classList.contains('watching')), 'watch mode');

// Export JSON and import it back.
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
const file = await dl.path();
await page.setInputFiles('#file-import', file);
await page.waitForTimeout(500);
const imported = await page.evaluate(() => ({ name: window.__editor.st.doc.name, boxes: window.__editor.st.built.map.boxes.length }));
check(imported.name === 'Smoke Test' && imported.boxes === d1.built, `imported: ${JSON.stringify(imported)}`);

// The help overlay.
await page.keyboard.press('?');
await page.screenshot({ path: 'shots/editor-5-help.png' });
await page.keyboard.press('Escape');

await browser.close();
check(errors.length === 0, 'console errors');
console.log('editor smoke ok');
