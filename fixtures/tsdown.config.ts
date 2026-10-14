import { defineConfig } from 'tsdown'

/** Standalone build: one browser-safe ESM module consumed by the Host tools and inlined by the Client bundle. */
export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'neutral',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
