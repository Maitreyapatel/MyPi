import { defineConfig } from 'vite';
export default defineConfig({
  base: '/',
  // Fonts and textures stay files: the daemon's CSP blocks data: fonts.
  build: { sourcemap: false, outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
});
