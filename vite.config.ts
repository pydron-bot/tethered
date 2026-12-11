/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

// Shown on the title screen: the commit (GITHUB_SHA on the Pages workflow,
// else the local checkout) and UTC build time.
function buildId(): string {
  let sha = process.env.GITHUB_SHA;
  if (!sha) {
    try {
      sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      sha = 'dev';
    }
  }
  return `${sha.slice(0, 7)} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

// Read package.json directly: npm_package_version is only set under npm scripts.
const version: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

/**
 * PWA: writes dist/sw.js from src/sw.template.js with the release version and every built file to precache
 * (the whole site is a few MB: installed, the game runs offline). Build only; the dev server has no worker.
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'tether-sw',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else files.push(relative(outDir, p).split(sep).join('/'));
        }
      };
      walk(outDir);
      // index.html is cached as the scope root ("./"), which is how the page is opened.
      // Exclude auxiliary tool pages/workers (editor, lab, anim), unused GLBs, and half-res surface
      // textures (cached on demand by cacheFirst on touch devices) from install-time precache.
      const skipPrecache = (f: string) =>
        f === 'index.html' ||
        f === 'sw.js' ||
        /^(editor|lab|anim)\.html$/.test(f) ||
        /^assets\/(editor|lab|anim|sim\.worker|worker)-/.test(f) ||
        /^assets\/tex\/half\//.test(f) ||
        /^assets\/(prop_barrel|prop_barrel_rusty|prop_pipe_run)\.glb$/.test(f);
      const urls = ['./', ...files.filter((f) => !skipPrecache(f)).sort()];
      const tpl = readFileSync(new URL('./src/sw.template.js', import.meta.url), 'utf8');
      writeFileSync(join(outDir, 'sw.js'), tpl.replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(urls, null, 1)));
    },
  };
}

export default defineConfig({
  plugins: [serviceWorker()],
  // '/' locally, '/tethered/' when the Pages workflow builds for deeek.org/tethered/.
  base: process.env.TETHER_BASE ?? '/',
  define: {
    __BUILD__: JSON.stringify(buildId()),
    __VERSION__: JSON.stringify(version),
  },
  server: {
    host: true,
    // 5173-5177 belong to the other games on hive1.
    port: 5178,
    allowedHosts: ['hive1', '.ts.net'],
  },
  preview: { host: true, port: 4178 },
  build: {
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      // Every page of the site, one per line.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        editor: fileURLToPath(new URL('./editor.html', import.meta.url)), // map designer (src/editor/)
        lab: fileURLToPath(new URL('./lab.html', import.meta.url)), // balance lab (src/lab/)
        anim: fileURLToPath(new URL('./anim.html', import.meta.url)), // animation lab (src/dev/animlab.ts)
      },
      output: {
        codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }] },
      },
    },
  },
  // The map designer's worker (nav validation, headless bot matches) imports the sim as ES modules.
  worker: { format: 'es' },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
