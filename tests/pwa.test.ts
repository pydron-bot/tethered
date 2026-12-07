// PWA: the manifest, its icons and the service worker template the build fills in (vite.config.ts).
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const pngSize = (path: string) => {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

describe('pwa', () => {
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));

  it('manifest is installable: name, relative start/scope (the site lives under /tethered/), 192 + 512 + maskable icons', () => {
    expect(manifest.name).toBe('TETHER');
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.display).toBe('fullscreen');
    const icons: { src: string; sizes: string; type: string; purpose: string }[] = manifest.icons;
    for (const i of icons) {
      expect(i.src.startsWith('/')).toBe(false);
      const path = `public/${i.src}`;
      expect(existsSync(path), path).toBe(true);
      if (i.type === 'image/png') expect(pngSize(path)).toBe(i.sizes);
    }
    const sizes = icons.filter((i) => i.purpose === 'any').map((i) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  it('index.html links the manifest and icons; apple touch icon is 180 px', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
    expect(pngSize('public/icons/apple-touch-icon.png')).toBe('180x180');
  });

  it('service worker template has the placeholders the build fills in', () => {
    const sw = readFileSync('src/sw.template.js', 'utf8');
    expect(sw).toContain("'__VERSION__'");
    expect(sw).toContain('= __PRECACHE__;');
    // Without ignoreVary, module scripts (sent with an Origin header) miss the cache offline.
    expect(sw).toContain('ignoreVary: true');
  });
});
