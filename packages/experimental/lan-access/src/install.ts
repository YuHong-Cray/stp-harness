/**
 * dsh-lan-access — the steps that state this profile's bind address.
 *
 * The package's patch layer states no address: an address written into a
 * shipped layer outlives the machine that wrote it, so enabling the bundle on
 * another machine fails the bind before any plugin mounts. The install step
 * instead writes one concrete address into the profile's own
 * `cordis.patch.yml`, where it is ordinary, visible configuration.
 *
 * The written row keeps `--host` precedence, restates the Web bundle's
 * transport settings (a patch replaces the row's whole config), and enables
 * `fallbackToLoopback`, so a DHCP move after the install serves the loopback
 * instead of failing startup. The removal step deletes only a row this step
 * wrote, returning the profile to the Web bundle's own bind.
 *
 * @module @deepseek-ai/dsh-lan-access/install
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import jsYaml from 'js-yaml'
import { pickLanAddress } from './address.ts'

/** The row this step binds; the composition's own webserver row. */
export const WEBSERVER_ID = 'webserver'

/** The address a profile binds when this machine exposes no usable interface. */
export const LOOPBACK_HOST = '127.0.0.1'

/** What an install or removal step wrote. */
export interface BindResult {
  /**
   * The concrete address the profile now states as its default, or `undefined`
   * when the row states an expression this step does not own.
   */
  readonly address?: string
  /** Whether this call changed the file. */
  readonly changed: boolean
}

/**
 * A `!!js` expression read from, and written back to, a patch file.
 *
 * js-yaml has no such tag by default; this class is its value, so a parsed row
 * and a rendered row carry the expression node the Loader interpolates instead
 * of text that would reach a plugin as a plain string.
 */
export class JsExpression {
  /** @param expression - JavaScript expression text, without the tag. */
  constructor(readonly expression: string) {}
}

/** One parsed patch row. */
interface Row {
  id?: unknown
  config?: unknown
  [key: string]: unknown
}

const JS_EXPRESSION_TAG = new jsYaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  resolve: (value: unknown) => typeof value === 'string',
  construct: (value: string) => new JsExpression(value),
  predicate: (value: unknown): value is JsExpression => value instanceof JsExpression,
  represent: (value: object) => (value as JsExpression).expression,
})

/** Schema that reads and writes patch files: ordinary YAML, plus `!!js` expressions. */
const PATCH_SCHEMA = jsYaml.DEFAULT_SCHEMA.extend([JS_EXPRESSION_TAG])

/**
 * Parse a profile patch file into its rows.
 * @param text - the file text.
 * @returns the top-level patch rows, with `!!js` expressions as
 *   {@link JsExpression} values.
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
 * Render patch rows back to file text, keeping every `!!js` expression a tag.
 * @param rows - the patch rows.
 * @returns YAML text ending with one newline.
 */
export function renderPatchRows(rows: readonly Row[]): string {
  return jsYaml.dump(rows, { lineWidth: -1, noRefs: true, sortKeys: false, schema: PATCH_SCHEMA })
}

/** Host expression this step writes; its address is the deployment default. */
const HOST_EXPRESSION = /^\(ctx\.webStartup\.host \?\? '([^']*)'\)$/

/** The config mapping of a row, or an empty one. */
function configOf(row: Row): Record<string, unknown> {
  return typeof row.config === 'object' && row.config !== null && !Array.isArray(row.config)
    ? row.config as Record<string, unknown>
    : {}
}

/** The row's `webserver` row, when the file has one. */
function webserverRow(rows: readonly Row[]): Row | undefined {
  return rows.find(row => row.id === WEBSERVER_ID)
}

/** The default address of a host expression this step wrote. */
function managedAddress(row: Row): string | undefined {
  const host = configOf(row).host
  return host instanceof JsExpression ? HOST_EXPRESSION.exec(host.expression)?.[1] : undefined
}

/** Whether the row is one this step wrote and may therefore remove. */
function managedRow(row: Row): boolean {
  return managedAddress(row) !== undefined
}

/**
 * The row this step writes: the profile's `webserver` override.
 *
 * The keys restate the Web bundle's row, because a patch replaces the row's
 * whole config; the host expression keeps `--host` precedence over the stated
 * address, and the loopback fallback keeps a later address change from failing
 * startup. `compression` values mirror the Web bundle's shipped transport
 * config, so enabling LAN access does not silently drop them.
 * @param address - this machine's default bind address.
 * @returns one patch row.
 */
function managedRowFor(address: string): Row {
  return {
    id: WEBSERVER_ID,
    config: {
      host: new JsExpression(`(ctx.webStartup.host ?? '${address}')`),
      port: new JsExpression('(ctx.webStartup.port ?? 3080)'),
      tls: new JsExpression('ctx.webStartup.tls'),
      compression: 'gzip',
      compressionLevel: 1,
      compressionThresholdBytes: 1024,
      fallbackToLoopback: true,
    },
  }
}

/**
 * Write the address this profile binds into its patch file.
 *
 * A profile with no `webserver` row gets the row this step writes. A row this
 * step already wrote is left alone, so enabling twice changes nothing. A row
 * the deployment wrote keeps its address and other keys; its host becomes the
 * `--host`-respecting expression and the loopback fallback is added when the
 * deployment has not stated one. A host that is already a custom expression is
 * left untouched, because this step cannot read the address it resolves.
 * @param patchPath - the profile's `cordis.patch.yml`; rewritten only when a row changed.
 * @param interfaces - the interface table used to detect this machine's address.
 * @returns the address the profile states, and whether the file changed.
 * @throws when the file is not a patch list.
 */
export function install(patchPath: string, interfaces = networkInterfaces()): BindResult {
  const rows = parsePatchRows(readFileSync(patchPath, 'utf8'))
  const row = webserverRow(rows)
  const managed = row === undefined ? undefined : managedAddress(row)
  const detected = pickLanAddress(interfaces) ?? LOOPBACK_HOST
  // A managed address this machine no longer holds is stale, so the step
  // re-detects it; a deployment's own choice is kept as written.
  const address = managed !== undefined
    ? (isLocalAddress(managed, interfaces) ? managed : detected)
    : row === undefined ? detected : concreteHost(row) ?? detected
  if (row === undefined) {
    rows.push(managedRowFor(address))
    writeFileSync(patchPath, renderPatchRows(rows))
    return { address, changed: true }
  }
  if (managed === address) return { address, changed: ensureFallback(patchPath, rows) }
  const host = configOf(row).host
  if (host instanceof JsExpression && managed === undefined) return { changed: false }
  row.config = {
    ...configOf(row),
    host: new JsExpression(`(ctx.webStartup.host ?? '${address}')`),
    fallbackToLoopback: 'fallbackToLoopback' in configOf(row) ? configOf(row).fallbackToLoopback : true,
  }
  writeFileSync(patchPath, renderPatchRows(rows))
  return { address, changed: true }
}

/** Whether one of this machine's interfaces holds `address`. */
function isLocalAddress(address: string, interfaces: ReturnType<typeof networkInterfaces>): boolean {
  return Object.values(interfaces).some(entries => (entries ?? []).some(entry => entry.address === address))
}

/** A concrete host literal a row states, if it states one. */
function concreteHost(row: Row): string | undefined {
  const host = configOf(row).host
  return typeof host === 'string' && host !== '' && host !== '0.0.0.0' && host !== '::' ? host : undefined
}

/**
 * Add the loopback fallback to a row this step wrote but an earlier version did
 * not, leaving an explicit choice alone.
 * @param patchPath - the profile's `cordis.patch.yml`.
 * @param rows - the parsed rows, written back only when the key was absent.
 * @returns whether the file changed.
 */
function ensureFallback(patchPath: string, rows: Row[]): boolean {
  const row = webserverRow(rows)
  if (row === undefined || 'fallbackToLoopback' in configOf(row)) return false
  row.config = { ...configOf(row), fallbackToLoopback: true }
  writeFileSync(patchPath, renderPatchRows(rows))
  return true
}

/**
 * Remove the `webserver` row this step wrote, returning the profile to the Web
 * bundle's own bind. A row the deployment wrote stays: its address is that
 * deployment's statement, not this bundle's.
 * @param patchPath - the profile's `cordis.patch.yml`; rewritten only when a managed row exists.
 * @returns whether the file changed.
 * @throws when the file is not a patch list.
 */
export function uninstall(patchPath: string): BindResult {
  const rows = parsePatchRows(readFileSync(patchPath, 'utf8'))
  const row = webserverRow(rows)
  if (row === undefined || !managedRow(row)) return { changed: false }
  rows.splice(rows.indexOf(row), 1)
  writeFileSync(patchPath, renderPatchRows(rows))
  return { changed: true }
}
