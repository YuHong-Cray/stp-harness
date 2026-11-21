/**
 * ttot-chat's row declarations: the package ships its host and UI halves as
 * authored JavaScript (`src/index.js`, `src/ui.js`), so this module carries the
 * types those runtime modules satisfy and the row configuration each one reads.
 * The repository's package gates classify a package and document its config
 * through `src/index.ts`; this module holds no runtime code.
 *
 * @module @deepseek-ai/dsh-ttot-chat
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'

/** What the `ttot` row reads from its Cordis config. */
export interface Config {
  /**
   * Reserved for deployment values; the chat server's ports come from
   * `TTOT_HTTP_PORT` and `TTOT_HTTPS_PORT` and its state from `TTOT_APP_DIR`.
   */
  readonly reserved?: never
}

/** The row names, the services it injects, and the values the UI half re-exports. */
export interface Rows {
  /** The `ttot` row: chat-server lifecycle plus chat API and WebSocket operations. */
  readonly name: 'ttot-chat'
  /** The row registers one model tool. */
  readonly inject: readonly ['tools']
  /** The `ttot-ui` row: the Web-GUI entry button and the same-origin chat proxy. */
  readonly uiName: 'ttot-ui'
  /** The UI row registers its routes and index rows on the web server. */
  readonly uiInject: readonly ['webServer']
  /** The proxy prefix the entry button and the chat client's API calls use. */
  readonly PREFIX: string
  /** The WebSocket upgrade path the chat's live connection uses. */
  readonly WS_PATH: string
  /** The chat server's URL expression the injected client script replaces. */
  readonly WS_FROM: string
  /** The same-origin WebSocket URL expression the injected client script uses instead. */
  readonly WS_TO: string
}

/**
 * The directory holding the chat server copy, its dependencies, and its runtime state.
 * @returns the absolute deployment directory.
 */
export declare function appDirOf(): string

/**
 * Whether the deployment's chat server copy and its dependencies exist.
 * @returns true when the server can be spawned without installing.
 */
export declare function setupComplete(): boolean

/**
 * Copy the packaged chat server into the deployment directory when the package copy is newer.
 * @returns the deployment directory and whether files were copied.
 */
export declare function syncAppDir(): { dir: string; changed: boolean }

/**
 * Mount the `ttot` tool.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - this row's config; the tool reads no values from it.
 */
export declare function apply(ctx: Context, config?: Config): void

/** What the `ttot-ui` row reads from its Cordis config. */
export interface UiConfig {
  /** The chat account the same-origin entry signs in as, when the page must open without a login. */
  readonly webActor?: string
}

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
export declare function applyUi(ctx: Context, config?: UiConfig): void

/** The index-row contributions the UI row registers, for a caller that composes them directly. */
export type { IndexInjection }
