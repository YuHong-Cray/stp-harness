/**
 * ttot-chat's UI half ships as the authored JavaScript `src/ui.js`, loaded by
 * the package's `./ui` subpath from the types tree the build emits. This module
 * carries the types that half satisfies, so the subpath has a typed source.
 *
 * @module @deepseek-ai/dsh-ttot-chat/ui
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'

/** What the `ttot-ui` row reads from its Cordis config. */
export interface UiConfig {
  /** The chat account the same-origin entry signs in as, when the page must open without a login. */
  readonly webActor?: string
}

/** The `ttot-ui` row name. */
export const name = 'ttot-ui'

/** The row registers its routes and index rows on the web server. */
export const inject = ['webServer']

/**
 * Render the entry-button script element for one served index.
 * @param cfg - either the same-origin proxy description or the direct chat port.
 * @returns the script element, or an empty string when the client file is unreadable.
 */
export declare function makeIndexRow(cfg:
  | { sameOrigin: true; prefix: string; httpsPort: number }
  | { sameOrigin: false; port: number }): string

/**
 * Mount the entry button and the same-origin chat proxy.
 * @param ctx - plugin context carrying the webserver service.
 * @param config - this row's config; `webActor` pins the auto-login user.
 */
export declare function apply(ctx: Context, config?: UiConfig): void

/** The index rows contribute through `webserver/index-inject`. */
export type { IndexInjection }
