import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

/**
 * The extension's name, as the Super Admin set it (Configuration → Branding; Firestore shared/branding, which anyone
 * may read), written into the built manifest and pages. Chrome shows the manifest's name in its own places — the side
 * panel's title bar, the address bar, chrome://extensions — and reads it only from the package, so a new name there
 * needs a build. No network, or no name set: the manifest's own name stays.
 */
function brandingName(): Plugin {
  let name = '';
  return {
    name: 'branding-name',
    async buildStart() {
      try {
        const url = 'https://firestore.googleapis.com/v1/projects/web-agent-extension/databases/(default)/documents/shared/branding';
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        const value = res.ok ? ((await res.json()) as { fields?: { name?: { stringValue?: string } } }).fields?.name?.stringValue : '';
        name = (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      } catch {
        name = '';
      }
      this.info(name ? `extension name: ${name}` : 'extension name: as in the manifest (none set in the cloud)');
    },
    transformIndexHtml: (html) => (name ? html.replace(/<title>Web Agent/, `<title>${name}`) : html),
    closeBundle() {
      if (!name) return;
      const file = resolve(__dirname, 'dist/manifest.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      manifest.name = name;
      manifest.short_name = name;
      if (manifest.action) manifest.action.default_title = `Open ${name}`;
      writeFileSync(file, JSON.stringify(manifest, null, 2));
    },
  };
}

/**
 * Main build: the two extension pages (side panel, configuration) and the background
 * service worker. The background is emitted as a fixed-name ES module (manifest
 * "type": "module"). The content script is built separately (vite.content.config.ts)
 * because Chrome injects it as a classic script, so it must be a single IIFE file.
 */
export default defineConfig({
  plugins: [react(), brandingName()],
  resolve: { alias: { '@': resolve(__dirname, 'src') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome116',
    modulePreload: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, 'sidepanel.html'),
        options: resolve(__dirname, 'options.html'),
        background: resolve(__dirname, 'src/extension/background/index.ts'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
