// Tiny DOM helpers for the dev panel (and anyone adding a section to it).

type Props = { class?: string; text?: string; title?: string; html?: string };

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props.class) e.className = props.class;
  if (props.text !== undefined) e.textContent = props.text;
  if (props.html !== undefined) e.innerHTML = props.html;
  if (props.title) e.title = props.title;
  for (const c of children) e.append(c);
  return e;
}

export function button(label: string, onClick: () => void, title?: string, cls?: string): HTMLButtonElement {
  const b = el('button', { text: label, title, class: cls });
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** A row of controls. */
export function row(...children: (Node | string)[]): HTMLDivElement {
  return el('div', { class: 'dv-row' }, ...children);
}

export interface Check {
  root: HTMLLabelElement;
  input: HTMLInputElement;
  /** Re-read the value (call from an update loop if something else can change it). */
  sync(): void;
}

export function checkbox(label: string, get: () => boolean, set: (on: boolean) => void, title?: string): Check {
  const input = el('input');
  input.type = 'checkbox';
  input.checked = get();
  input.addEventListener('change', () => set(input.checked));
  const root = el('label', { class: 'dv-check', title }, input, label);
  return { root, input, sync: () => (input.checked = get()) };
}

export function select(options: [value: string, label: string][], value: string, onChange?: (v: string) => void): HTMLSelectElement {
  const s = el('select');
  setOptions(s, options, value);
  if (onChange) s.addEventListener('change', () => onChange(s.value));
  return s;
}

export function setOptions(s: HTMLSelectElement, options: [value: string, label: string][], value = s.value): void {
  s.replaceChildren(...options.map(([v, l]) => Object.assign(el('option', { text: l }), { value: v })));
  if (options.some(([v]) => v === value)) s.value = value;
}

export function numInput(value: number, min?: number, max?: number, step: number | 'any' = 1): HTMLInputElement {
  const i = el('input');
  i.type = 'number';
  if (min !== undefined) i.min = String(min);
  if (max !== undefined) i.max = String(max);
  i.step = String(step);
  i.value = String(value);
  return i;
}

/** A labelled field: "Label [control]". */
export function field(label: string, control: HTMLElement, title?: string): HTMLLabelElement {
  return el('label', { class: 'dv-field', title }, el('span', { text: label }), control);
}

/** Copy to the clipboard; falls back to execCommand where the async API isn't there (plain-http hosts). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  const ta = el('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function download(name: string, text: string): void {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** A one-line status message that fades. */
export function flash(target: HTMLElement, msg: string, bad = false): void {
  target.textContent = msg;
  target.classList.toggle('bad', bad);
  target.classList.add('show');
  clearTimeout((target as unknown as { _t?: number })._t);
  (target as unknown as { _t?: number })._t = window.setTimeout(() => target.classList.remove('show'), 2600);
}
