// The in-game "What's new" panel: CHANGELOG.md (repo root) bundled as text,
// parsed into versions. The rules for versions and entries live at the top of
// CHANGELOG.md; tests/changelog.test.ts keeps it in step with package.json.

import raw from '../../CHANGELOG.md?raw';

export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  items: string[];
}

/** `## x.y.z — YYYY-MM-DD — Title` headings, each followed by `- ` bullets (continuation lines join the bullet). */
export function parseChangelog(text: string): ChangelogEntry[] {
  const out: ChangelogEntry[] = [];
  let cur: ChangelogEntry | null = null;
  for (const line of text.split('\n')) {
    const h = /^##\s+(\d+\.\d+\.\d+)\s+[—-]\s+(\d{4}-\d{2}-\d{2})\s+[—-]\s+(.+?)\s*$/.exec(line);
    if (h) {
      cur = { version: h[1], date: h[2], title: h[3], items: [] };
      out.push(cur);
    } else if (cur && /^\s*-\s+/.test(line)) {
      cur.items.push(line.replace(/^\s*-\s+/, '').trim());
    } else if (cur && cur.items.length && /^\s{2,}\S/.test(line)) {
      cur.items[cur.items.length - 1] += ' ' + line.trim();
    }
  }
  return out;
}

export const CHANGELOG = parseChangelog(raw);

const SEEN_KEY = 'tethered.seenVersion';

/** True if this version's notes haven't been opened on this device yet. */
export function hasUnseenChanges(version: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) !== version;
  } catch {
    return false;
  }
}

export function markChangesSeen(version: string): void {
  try {
    localStorage.setItem(SEEN_KEY, version);
  } catch {
    // private mode: no badge memory, that's fine
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** Escaped text with **bold** and `code`. */
function inline(s: string): string {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/** Fill a container with the changelog (newest first; the current version is marked). */
export function renderChangelog(el: HTMLElement, current: string): void {
  el.innerHTML = CHANGELOG.map(
    (e) => `<section class="cl-entry${e.version === current ? ' current' : ''}">
  <h3><span class="cl-ver">v${e.version}</span> ${inline(e.title)} <span class="cl-date">${e.date}</span></h3>
  <ul>${e.items.map((i) => `<li>${inline(i)}</li>`).join('')}</ul>
</section>`,
  ).join('');
}
