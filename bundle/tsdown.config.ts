import { defineConfig } from 'tsdown'

/** The bundle ships src/index.js as-is; this config only keeps the root workspace build from expecting compiled lib/types entries. */
export default defineConfig({
  entry: ['src/index.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
