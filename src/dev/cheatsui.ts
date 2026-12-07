// Dev panel "Cheats" tab. Per-frame cheats only ever touch the human's frame;
// the world switches (freeze bots, kills) say so on the button.

import { Vector3 } from 'three';
import type { V3 } from '../sim/math.ts';
import { RADIUS } from '../sim/physics.ts';
import { TEAM_NAMES } from '../sim/world.ts';
import { giveAll, killEnemies, refill, spots, teleport, type CheatKey } from './cheats.ts';
import type { DevHost, DevPanel } from './panel.ts';
import { button, checkbox, el, flash, row, select, setOptions, type Check } from './ui.ts';

export function buildCheatsTab(panel: DevPanel, host: DevHost, body: HTMLElement): () => void {
  const status = el('div', { class: 'dv-status' });
  const human = () => (host.me >= 0 ? host.match.world.players[host.me] : null);
  const needHuman = () => {
    const p = human();
    if (!p) flash(status, 'Needs a match you are playing in', true);
    return p;
  };
  const dirty = () => (panel.markDirty = true); // refresh the DEV marker

  const cheat = (key: CheatKey, label: string, title: string): Check =>
    checkbox(label, () => panel.cheats[key], (on) => {
      panel.cheats[key] = on;
      dirty();
    }, title);
  const checks: Check[] = [
    cheat('god', 'God mode', 'Your frame takes no damage (falling out of the map still kills)'),
    cheat('infiniteAmmo', 'Infinite ammo', 'Ammo topped up every tick'),
    cheat('noclip', 'Noclip', 'Fly through walls along your view: Space up, C down, Shift (dodge) fast'),
    cheat('ignored', 'Bots ignore me', 'Bots never perceive your frame (stray fire still hurts)'),
  ];
  const freeze = checkbox('Freeze bots', () => panel.freezeBots, (on) => {
    panel.freezeBots = on;
    dirty();
  }, 'All bots stop thinking and stand idle (world-wide)');
  const freecam = checkbox('Free camera', () => !!panel.freecam?.on, (on) => {
    panel.setFreecam(on);
    dirty();
  }, 'Detach the camera: WASD fly, Space/C up/down, Shift fast; mouse look (drag on the view while the panel is open)');
  checks.push(freeze, freecam);

  // --- teleport
  const spotSel = select([], '');
  const pickBtn = button('Click to teleport', () => {
    if (!needHuman()) return;
    document.body.classList.add('dv-picking');
    flash(status, 'Click a spot in the view');
    panel.pick = (x, y) => {
      const p = human();
      if (!p) return;
      const w = host.match.world;
      const cam = host.camera;
      const rect = host.canvas.getBoundingClientRect();
      const v = new Vector3(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1, 0.5).unproject(cam);
      const o: V3 = { x: cam.position.x, y: cam.position.y, z: cam.position.z };
      v.sub(cam.position).normalize();
      const hit = w.col.ray(o, { x: v.x, y: v.y, z: v.z }, 600);
      if (!hit) return flash(status, 'Nothing there', true);
      const at = { x: o.x + v.x * hit.t, y: o.y + v.y * hit.t, z: o.z + v.z * hit.t };
      const n = hit.normal;
      // Floors: stand on it. Walls: stand just off it. Ceilings: hang below.
      const off = RADIUS + 0.15;
      const pos = n.y > 0.5 ? at : { x: at.x + n.x * off, y: at.y + (n.y < -0.5 ? -2 : -0.9), z: at.z + n.z * off };
      teleport(p, pos);
      flash(status, `Teleported to ${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)}`);
    };
  }, 'Then click a surface in the view');
  const goSpot = button('Go', () => {
    const p = needHuman();
    if (!p) return;
    const s = spots(host.match.world)[Number(spotSel.value)];
    if (s) teleport(p, s.pos, s.yaw);
  });

  // --- kills
  const botSel = select([], '');
  let lastMatch: unknown = null;
  /** New match: new spots and bots. Otherwise just mark the dead (rebuilding would close an open dropdown). */
  const refreshLists = () => {
    const w = host.match.world;
    const label = (id: number) => {
      const p = w.players[id];
      return `${p.name} (${TEAM_NAMES[p.team]})${p.alive ? '' : ' · dead'}`;
    };
    if (lastMatch !== host.match) {
      lastMatch = host.match;
      setOptions(spotSel, spots(w).map((s, i) => [String(i), s.name]));
      setOptions(botSel, w.players.filter((p) => p.bot).map((p) => [String(p.id), label(p.id)]));
      return;
    }
    for (const o of botSel.options) {
      const t = label(Number(o.value));
      if (o.text !== t) o.text = t;
    }
  };

  body.append(
    el('div', { class: 'dv-h', text: 'Your frame' }),
    ...checks.slice(0, 4).map((c) => c.root),
    row(
      button('Give all weapons + ammo', () => {
        const p = needHuman();
        if (p) giveAll(p);
      }),
      button('Refill', () => {
        const p = needHuman();
        if (p) refill(p);
      }, 'Integrity, plating and overshield to 100'),
    ),
    el('div', { class: 'dv-h', text: 'Teleport' }),
    row(pickBtn),
    row(spotSel, goSpot),
    el('div', { class: 'dv-h', text: 'World' }),
    freeze.root,
    freecam.root,
    row(
      botSel,
      button('Kill', () => {
        const q = host.match.world.players[Number(botSel.value)];
        if (q) host.match.world.devKill(q);
      }, 'Kill this bot (no score change)'),
    ),
    row(
      button('Kill all enemies', () => {
        const p = needHuman();
        if (p) flash(status, `Killed ${killEnemies(host.match.world, p.team)}`);
      }, 'Every living enemy frame (no score change)'),
    ),
    status,
  );

  function update(): void {
    for (const c of checks) c.sync();
    refreshLists();
  }
  update();
  return update;
}
