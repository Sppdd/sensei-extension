import { defineConfig } from 'vite';
import { crx } from '@crxjs/vite-plugin';
import manifest from './manifest.json' with { type: 'json' };

export default defineConfig({
  plugins: [crx({ manifest })],
  build: {
    // The offscreen and agent pages aren't referenced by the manifest, so list them explicitly.
    rollupOptions: { input: { offscreen: 'src/offscreen.html', agent: 'agent.html' } },
  },
});
