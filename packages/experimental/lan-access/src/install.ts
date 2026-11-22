/**
 * dsh-lan-access — the install step: rewrite a profile's bind address.
 *
 * The web server rejects a wildcard bind, and a Cordis config expression cannot
 * resolve this machine's LAN interface or read another row's config. So the
 * address is decided once, when the bundle is installed, and written into the
 * profile's own `cordis.patch.yml` as ordinary configuration: the `webserver`
 * row's `host` becomes one concrete address, visible in the file, editable, and
 * never re-resolved at boot.
 *
 * The step takes the profile patch file and writes the file back, keeping every
 * other row untouched. Running it again on an already-resolved profile is a
 * no-op that reports the same address, unless that address no longer belongs to
 * this machine.
 *
 * @module @deepseek-ai/dsh-lan-access/install
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import jsYaml from 'js-yaml'
import { assertConcreteHost } from './address.ts'

/** The row this step binds; the composition's own webserver row. */
export const WEBSERVER_ID = 'webserver'

/** What the install step wrote. */
export interface BindResult {
  /** The address the profile now binds. */
  readonly address: string
  /** Whether this call changed the file. */
  readonly changed: boolean
}

/** One parsed patch row. */
interface Row {
  id?: unknown
  config?: unknown
  [key: string]: unknown
}

/**
 * The `!!js` tag a Cordis patch uses for expressions. js-yaml has no such tag,
 * so the text is read as a string and the expression keeps its marker, which is
 * how the loader reads it too.
 */
const JS_EXPRESSION_TAG = new jsYaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  construct: (value: string) => `!!js ${value}`,
})

/** Schema that reads patch files: ordinary YAML, plus `!!js` expressions as marked text. */
const PATCH_SCHEMA = jsYaml.DEFAULT_SCHEMA.extend([JS_EXPRESSION_TAG])

/**
 * Parse a profile patch file into its rows.
 * @param text - the file text.
 * @returns the top-level patch rows.
 * @throws when the file is not a top-level YAML array of mappings.
 */
export function parsePatchRows(text: string): Row[] {
  const parsed: unknown = jsYaml.load(text, { schema: PATCH_SCHEMA })
  if (!Array.isArray(parsed) || parsed.some(row => typeof row !== 'object' || row === null || Array.isArray(row))) {
    throw new Error('lan-access: the profile patch must be a top-level YAML array of loader patch entries')
  }
  return parsed as Row[]
}

/**
 * Whether an address is bound by one of this machine's interfaces.
 * @param address - a concrete IPv4 or IPv6 literal.
 * @param interfaces - the interface table; production default.
 * @returns true when an interface already holds that address.
 */
export function isLocalAddress(address: string, interfaces = networkInterfaces()): boolean {
  return Object.values(interfaces).some(entries => (entries ?? []).some(entry => entry.address === address))
}

/**
 * Whether `host` is one of the two unspecified bind targets the web server
 * refuses.
 *
 * The install entry also runs from the plugin manager, which loads this module
 * under a CommonJS transform; there a function imported from another module of
 * this package reads as missing, and a guard asking {@link isWildcardAddress}
 * would silently treat every value as concrete. The rules are two literals, so
 * this step answers them itself.
 */
function wildcardHost(host: string): boolean {
  return host === '0.0.0.0' || host === '::'
}

/**
 * The address a profile patch should bind: the profile's own concrete host when
 * it already names one, otherwise this machine's LAN address.
 * @param rows - the profile's patch rows.
 * @param detected - the LAN address {@link pickLanAddress} selected.
 * @returns the address to write, or `undefined` when there is no webserver row.
 * @throws when the profile names an address that is not a concrete literal.
 */
export function resolveBindAddress(rows: readonly Row[], detected: string | undefined): string | undefined {
  const row = rows.find(candidate => candidate.id === WEBSERVER_ID)
  if (row === undefined) return undefined
  const config: unknown = row.config
  const current = typeof config === 'object' && config !== null ? (config as { host?: unknown }).host : undefined
  if (typeof current === 'string' && current !== '' && !wildcardHost(current)) {
    return assertConcreteHost(current, 'lan-access: the profile webserver.host')
  }
  return detected
}

/**
 * Write this machine's LAN address into one profile patch file, replacing the
 * `webserver` row's host.
 *
 * The address the install uses is a parameter because the caller may have quoted
 * a deployment-specific address to change; the value is validated as a local
 * interface so a typo cannot produce a server that never binds.
 * @param patchPath - the profile's `cordis.patch.yml`.
 * @param detected - the address to write; `undefined` keeps a concrete host the
 *   profile already names.
 * @param interfaces - the interface table used to validate `detected`.
 * @returns the bound address and whether the file changed.
 * @throws when the file is not a patch list, has no webserver row, or the
 *   address is not one of this machine's interfaces.
 */
export function installBindHost(
  patchPath: string,
  detected: string | undefined,
  interfaces = networkInterfaces(),
): BindResult {
  const rows = parsePatchRows(readFileSync(patchPath, 'utf8'))
  if (detected !== undefined) {
    assertConcreteHost(detected, 'lan-access: install address')
    if (!isLocalAddress(detected, interfaces)) {
      throw new Error(`lan-access: ${detected} is not an address of this machine's interfaces; pick one or add the interface`)
    }
  }
  const address = resolveBindAddress(rows, detected)
  if (address === undefined) {
    throw new Error(`lan-access: ${patchPath} has no ${WEBSERVER_ID} row to bind; install this bundle into a Web profile`)
  }
  return writeHost(patchPath, rows, address)
}

/**
 * Write `address` into the patch rows' webserver row.
 * @param patchPath - the profile's `cordis.patch.yml`, rewritten only when the host changes.
 * @param rows - the parsed rows, mutated in place when the host changes.
 * @param address - the address to bind.
 * @returns the bound address and whether the file changed.
 */
function writeHost(patchPath: string, rows: Row[], address: string): BindResult {
  const row = rows.find(candidate => candidate.id === WEBSERVER_ID)
  if (row === undefined) throw new Error(`lan-access: ${patchPath} lost its ${WEBSERVER_ID} row while reading`)
  const config = typeof row.config === 'object' && row.config !== null ? row.config as Record<string, unknown> : {}
  const changed = config['host'] !== address
  if (changed) {
    row.config = { ...config, host: address }
    writeFileSync(patchPath, renderPatchRows(rows))
  }
  return { address, changed }
}

/** The address a profile binds when the deployment has not chosen one. */
export const LOOPBACK_HOST = '127.0.0.1'

/**
 * The loopback address when `address` names no interface of this machine, or
 * `undefined` when it binds here.
 *
 * A profile is deployment state, so a directory copied from another machine, a
 * synchronized folder, or a DHCP lease that moved leaves the webserver row
 * naming an address this machine does not hold, and every later start fails the
 * bind. The fallback keeps the concrete-address rule — a wildcard would expose
 * every interface — while leaving a GUI the deployment can open and re-point.
 *
 * {@link wildcardHost} answers the wildcard locally, for the reason stated there.
 * @param address - the concrete address the profile names.
 * @param interfaces - the interface table used to judge availability.
 * @returns the loopback address, or `undefined` when the address is available.
 */
export function unavailableHostFallback(
  address: string,
  interfaces = networkInterfaces(),
): typeof LOOPBACK_HOST | undefined {
  if (wildcardHost(address)) return LOOPBACK_HOST
  return isLocalAddress(address, interfaces) ? undefined : LOOPBACK_HOST
}

/**
 * The install step a profile runs when this bundle is added: replace the
 * `webserver` row's host with an address that boots on this machine.
 *
 * A profile is deployment-local state that outlives the machine that wrote it,
 * so this step never invents a LAN address on its own. A wildcard, which the web
 * server refuses, and an address this machine does not hold are replaced by the
 * loopback — the address every machine has. An available address the profile
 * already names is kept. Choosing a LAN address is the deployment's own
 * decision, made visible as `stated`.
 * @param patchPath - the profile's `cordis.patch.yml`, whose host is replaced.
 * @param stated - the address the deployment chose, when it has one.
 * @param interfaces - the interface table used to validate a stated address and
 *   to judge the address the profile already names.
 * @returns the bound address and whether the file changed.
 * @throws when the file is not a patch list, has no webserver row, or a stated
 *   address is not one of this machine's interfaces.
 */
export function install(patchPath: string, stated?: string, interfaces = networkInterfaces()): BindResult {
  const requested = stated !== undefined && stated !== '' ? stated : LOOPBACK_HOST
  const rows = parsePatchRows(readFileSync(patchPath, 'utf8'))
  const named = resolveBindAddress(rows, undefined)
  const fallback = named === undefined || named === requested
    ? undefined
    : unavailableHostFallback(named, interfaces)
  if (fallback === undefined) return installBindHost(patchPath, requested, interfaces)
  // The fallback replaces a host that cannot bind here, so it writes the row
  // directly: `installBindHost` keeps whatever host the profile already names.
  return writeHost(patchPath, parsePatchRows(readFileSync(patchPath, 'utf8')), fallback)
}

/**
 * Render patch rows back to file text, keeping a `!!js` expression body verbatim.
 * @param rows - the patch rows.
 * @returns YAML text ending with one newline.
 */
export function renderPatchRows(rows: readonly Row[]): string {
  const expressions: { placeholder: string; expression: string }[] = []
  const plain = substituteExpressions(rows, expressions)
  const text = jsYaml.dump(plain, { lineWidth: -1, noRefs: true, sortKeys: false })
  return expressions.reduce((current, entry) => current.split(entry.placeholder).join(`'!!js ${entry.expression.replaceAll("'", "''")}'`), text)
}

/**
 * Replace every `!!js` expression text in a value with a unique placeholder.
 * @param value - a config value, or one of its children.
 * @param found - collects the placeholder → expression pairs.
 * @returns a copy of the value with placeholders.
 */
function substituteExpressions(value: unknown, found: { placeholder: string; expression: string }[]): unknown {
  if (typeof value === 'string' && value.startsWith('!!js ')) {
    const placeholder = `__dsh_js_${String(found.length)}_${String(Math.random()).slice(2)}__`
    found.push({ placeholder, expression: value.slice(5) })
    return placeholder
  }
  if (Array.isArray(value)) return value.map(entry => substituteExpressions(entry, found))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substituteExpressions(entry, found)]))
  }
  return value
}
