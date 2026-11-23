/**
 * dsh-lan-access — serve the Web GUI on one concrete LAN address of this
 * machine, and make a plain-HTTP LAN origin work in a browser.
 *
 * Two jobs, in two places:
 *
 * 1. **Bind address, stated by the install step.** The package layer states no
 *    address of its own: a shipped address outlives the machine that wrote it,
 *    and a profile that names one this machine does not hold fails the bind
 *    before any plugin mounts. `./install` instead writes the profile's own
 *    `webserver` row with an address detected on this machine, the `--host`
 *    precedence the Web bundle's row has, and a loopback fallback for a later
 *    DHCP move. The row is ordinary configuration after that — visible,
 *    editable, and removed by the bundle's removal step.
 * 2. **Index rows.** Every served index receives two rows through
 *    `webserver/index-inject`: a `crypto.randomUUID` polyfill, because browsers
 *    expose that function only in a secure context and a plain-HTTP LAN origin
 *    (for example `http://192.168.1.20:3080`) is not one, so the client's RPC
 *    envelope would throw `crypto.randomUUID is not a function`; and a compact
 *    layout for viewports up to 820px, ported from hchao3335-maker/dsh-lan-gate
 *    (MIT License) and keyed on the stable `data-*` attributes the client emits.
 *
 * This package is experimental: it opens the GUI to the local network, so it is
 * only for trusted networks. Add `@deepseek-ai/dsh-login` when the network is
 * not fully trusted.
 *
 * @module @deepseek-ai/dsh-lan-access
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'
import { contributeIndexRows } from './rows.ts'

/** Stable Cordis plugin name. */
export const name = 'lan-access'

/** The webserver service, which receives the index rows. */
export const inject = ['webServer']

/** This row's Cordis configuration. */
export interface Config {
  /** Text appended to the window title, so a LAN tab names its device. */
  titleSuffix?: string
}

/**
 * Mount the LAN surface.
 * @param ctx - plugin context carrying the webserver service.
 * @param config - this row's config.
 */
export function apply(ctx: Context, config: Config = {}): void {
  ctx.on('webserver/index-inject', (table: IndexInjection[]) => {
    contributeIndexRows(table, config)
  })
}
