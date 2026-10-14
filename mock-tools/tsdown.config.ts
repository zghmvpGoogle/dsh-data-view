import { defineConfig } from 'tsdown'

/** Host plugin build: Cordis and dsh packages stay external; the fixture data is bundled in. */
export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  deps: {
    neverBundle: [/^@deepseek-ai\//],
    alwaysBundle: [/^@dsa\//],
  },
})
