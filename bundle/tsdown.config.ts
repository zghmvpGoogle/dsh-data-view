import { defineConfig } from 'tsdown'

/** Plain-JS profile layer with nothing to compile: skip the dsh workspace build instead of inheriting its lib/types entry. */
export default defineConfig({ entry: '' })
