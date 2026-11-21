import { defineConfig } from 'tsdown'

/**
 * ttot-chat's host halves ship as authored JavaScript (`src/index.js`,
 * `src/ui.js`; the chat server is a classic-script app under `app/`), so this
 * package has no runtime module to bundle.
 *
 * The entry is `src/index.ts`, the package's declaration module: it names the
 * row types and configs that the repository's package gates classify, and the
 * catalog and docs read. Everything it holds is a type or an ambient
 * `declare`, so the bundle it emits is an empty module — that is what
 * `lib/types/index.d.ts` describes. The `./ui` subpath serves `src/ui.js` and
 * its declarations from `lib/types/ui.js`.
 */
export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
