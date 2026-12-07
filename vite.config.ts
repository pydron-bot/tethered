/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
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
    __VERSION__: JSON.stringify(process.env.npm_package_version ?? '0.0.0'),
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
        main: 'index.html',
        lab: 'lab.html', // balance lab (src/lab/)
      },
      output: {
        codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }] },
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
