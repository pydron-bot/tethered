import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseChangelog } from '../src/client/changelog.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const entries = parseChangelog(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8'));

// Every merge to main bumps package.json and adds a CHANGELOG.md entry (rules at the top of CHANGELOG.md).
describe('changelog', () => {
  it('top entry is the package.json version', () => {
    expect(entries[0]?.version).toBe(pkg.version);
  });
  it('versions are unique and strictly descending, every entry has notes', () => {
    const key = (v: string) => v.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0);
    for (let i = 0; i < entries.length; i++) {
      expect(entries[i].items.length, entries[i].version).toBeGreaterThan(0);
      if (i > 0) expect(key(entries[i - 1].version)).toBeGreaterThan(key(entries[i].version));
    }
  });
});
