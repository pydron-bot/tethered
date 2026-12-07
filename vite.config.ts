/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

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

export default defineConfig({
  // '/' locally, '/tethered/' when the Pages workflow builds for deeek.org/tethered/.
  base: process.env.TETHER_BASE ?? '/',
  define: {
    __BUILD__: JSON.stringify(buildId()),
    // Read package.json directly: npm_package_version is only set under npm scripts.
    __VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version),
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
