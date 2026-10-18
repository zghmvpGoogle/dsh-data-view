import { defineConfig } from 'tsdown'

/** Package build. No runtime dependencies to bundle. */
export default defineConfig({
  entry: ['src/index.ts', 'src/worker.ts'],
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
