// Menus with a controller: a highlighted control in the current screen. Up/down
// walk the controls in page order (so every one is reachable), left/right change
// a dropdown or slider, or step sideways along a row of buttons; A presses.

import { BTN, PadRepeat, type Pad } from './gamepad.ts';

const SELECTOR = 'button, select, input, summary, a[href]';

function visible(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.getClientRects().length === 0) return false;
  return getComputedStyle(el).visibility !== 'hidden';
}

function adjustable(el: HTMLElement): el is HTMLSelectElement | HTMLInputElement {
  return el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === 'range');
}

function fire(el: HTMLElement): void {
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Step a dropdown (wrapping) or a slider (about 40 steps end to end). */
function adjust(el: HTMLSelectElement | HTMLInputElement, dir: number, wrap = false): void {
  if (el instanceof HTMLSelectElement) {
    const n = el.options.length;
    if (!n) return;
    let i = el.selectedIndex + dir;
    if (wrap) i = (i + n) % n;
    else if (i < 0 || i >= n) return;
    el.selectedIndex = i;
  } else {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const step = Math.max(Number(el.step) || 1, (max - min) / 40);
    const v = Math.min(max, Math.max(min, Number(el.value) + dir * step));
    el.value = String(v);
  }
  fire(el);
}

export class PadNav {
  private rep = new PadRepeat();
  private focus: HTMLElement | null = null;

  /** The highlighted control (tests, debugging). */
  get current(): HTMLElement | null {
    return this.focus;
  }

  /** One frame on screen `layer`: move the highlight, change values, press. */
  frame(pad: Pad, layer: HTMLElement, dt: number): void {
    const items = [...layer.querySelectorAll<HTMLElement>(SELECTOR)].filter(visible);
    if (!items.length) return this.clear();
    if (!this.focus || !items.includes(this.focus)) this.set(items[0]);
    const cur = this.focus!;
    const d = this.rep.step(pad, dt);
    if (d === 'up' || d === 'down') this.set(items[(items.indexOf(cur) + (d === 'down' ? 1 : items.length - 1)) % items.length]);
    else if (d) {
      const dir = d === 'right' ? 1 : -1;
      if (adjustable(cur)) adjust(cur, dir);
      else this.set(this.beside(cur, items, dir) ?? cur);
    }
    if (pad.pressed(BTN.A)) {
      const el = this.focus!;
      if (adjustable(el)) {
        if (el instanceof HTMLSelectElement) adjust(el, 1, true);
      } else el.click();
    }
  }

  /** Drop the highlight (no menu on screen). */
  clear(): void {
    this.focus?.classList.remove('pad-focus');
    this.focus = null;
  }

  private set(el: HTMLElement): void {
    if (el === this.focus) return;
    this.focus?.classList.remove('pad-focus');
    this.focus = el;
    el.classList.add('pad-focus');
    el.scrollIntoView?.({ block: 'nearest' });
  }

  /** Nearest control to the side on the same row. */
  private beside(cur: HTMLElement, items: HTMLElement[], dir: number): HTMLElement | null {
    const a = cur.getBoundingClientRect();
    const cy = (a.top + a.bottom) / 2;
    let best: HTMLElement | null = null;
    let bestD = Infinity;
    for (const el of items) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      if (b.bottom < cy - 2 || b.top > cy + 2) continue; // not on this row
      const dx = ((b.left + b.right) / 2 - (a.left + a.right) / 2) * dir;
      if (dx > 1 && dx < bestD) {
        bestD = dx;
        best = el;
      }
    }
    return best;
  }
}
