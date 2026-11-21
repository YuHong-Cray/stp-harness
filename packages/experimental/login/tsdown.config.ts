import { clientBundle } from '../../client/tsdown.client.ts'

/**
 * dsh-login's browser half is the hand-written classic script
 * `src/client.js`: it registers itself through `window.__ModuleLoader__.load`
 * and imports nothing, so the Client pass re-emits it beside its declarations
 * (`lib/types/client.js`) under the package's `./client` subpath. The
 * static-linked roster's asset rule then reads the package's own sources.
 */
export default clientBundle(import.meta.dirname, ['lib/types/client.js'])
