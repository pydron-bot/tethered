// End-of-match debrief ("shift report"): result, awards and per-frame numbers.
// Rendered once per finished match into the scoreboard panel.

import { accuracy, computeAwards, favouriteWeapon } from '../sim/feats.ts';
import { TEAM_NAMES, type Player, type World } from '../sim/world.ts';
import { weaponLabel } from './callouts.ts';
import { resultLines } from './objective.ts';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const shown = new WeakMap<HTMLElement, World>();

/** Fill `el` with the debrief for a finished match (once per match). */
export function renderDebrief(el: HTMLElement, w: World, me: Player | null, watching: boolean): void {
  if (shown.get(el) === w && el.querySelector('.debrief')) return;
  shown.set(el, w);
  el.innerHTML = debriefHtml(w, me, watching);
}

export function debriefHtml(w: World, me: Player | null, watching: boolean): string {
  const wn = w.winner;
  const mine = me && !watching ? me.team : -1;
  const result = wn < 0 ? 'DRAW' : mine >= 0 ? (wn === mine ? 'VICTORY' : 'DEFEAT') : `${TEAM_NAMES[wn].toUpperCase()} WINS`;
  const line =
    wn < 0 ? 'Nobody takes the colony this shift.' : wn === 0 ? 'The colony stays with the workers.' : 'Colony assets secured for Cassius Ore.';
  // Attack/defend: how each round went (the stopwatch decides, not kills).
  const rounds = w.assault ? `<div class="rounds">${resultLines(w).map((l) => `<div>${l}</div>`).join('')}</div>` : '';
  const awards = computeAwards(w, w.stats)
    .slice(0, 8)
    .map((a, i) => {
      const p = w.players[a.player];
      return `<div class="award${a.id === 'mvp' ? ' mvp' : ''}${me && p.id === me.id ? ' me' : ''}" style="animation-delay:${0.25 + i * 0.12}s">
        <div class="aw-title">${a.title}</div><div class="aw-who t${p.team}">${esc(p.name)}</div><div class="aw-blurb">${esc(a.blurb)}</div></div>`;
    })
    .join('');
  const team = (t: number) => {
    const rows = w.players
      .filter((p) => p.team === t)
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
      .map((p) => {
        const s = w.stats.of(p.id);
        const kd = s.deaths ? (s.kills / s.deaths).toFixed(1) : s.kills.toFixed(1);
        const fav = favouriteWeapon(s);
        return `<tr class="${me && p.id === me.id ? 'me' : ''}"><td>${esc(p.name)}${p.bot ? '' : ' ★'}</td><td>${p.kills}</td><td>${p.deaths}</td><td>${kd}</td>
          <td class="opt">${Math.round(accuracy(s) * 100)}%</td><td class="opt">${Math.round(s.damage)}</td><td class="opt">${s.bestStreak}</td><td class="opt">${s.headKills}</td>
          <td class="fav">${fav ? weaponLabel(fav) : '—'}</td></tr>`;
      })
      .join('');
    return `<div class="team t${t}"><h3><span>${TEAM_NAMES[t]}</span><b>${w.score[t]}</b></h3>
      <table><tr><th>Operator</th><th>K</th><th>D</th><th>K/D</th><th class="opt">ACC</th><th class="opt">DMG</th><th class="opt">BEST</th><th class="opt">◎</th><th class="fav">Favourite</th></tr>${rows}</table></div>`;
  };
  return `<div class="debrief">
    <div class="db-head">SHIFT REPORT</div>
    <div class="result">${result}</div>
    <div class="db-line">${line} <b class="t0">${w.score[0]}</b> – <b class="t1">${w.score[1]}</b></div>
    ${rounds}
    ${awards ? `<div class="awards">${awards}</div>` : ''}
    <div class="teams">${team(0)}${team(1)}</div>
    ${watching ? '<div class="db-next">Next shift starting shortly…</div>' : '<div class="hint"><span class="kb">Press <b>Enter</b> to play again · <b>Esc</b> for menu</span><span class="gp">Press <b>A</b> to play again · <b>B</b> for menu</span></div>'}
  </div>`;
}
