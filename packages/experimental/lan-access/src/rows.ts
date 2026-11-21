/**
 * dsh-lan-access — the index rows the bundle contributes to every served page.
 *
 * Two rows belong to a plain-HTTP LAN origin: a `crypto.randomUUID` fallback
 * (browsers expose that function only in a secure context) and a compact layout
 * for viewports up to 820px. {@link contributeIndexRows} is the whole
 * contribution; the plugin entry wires it to the webserver's index event.
 *
 * @module @deepseek-ai/dsh-lan-access/rows
 */
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'

/** What the row list may carry: this row's title suffix. */
export interface RowConfig {
  /** Text appended to the window title, so a LAN tab names its device. */
  readonly titleSuffix?: string
}

/**
 * UUID v4 fallback over `crypto.getRandomValues`, which a non-secure context
 * does expose.
 * @returns a standard-format version 4 UUID.
 */
function uuidV4Fallback(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.prototype.map.call(bytes, (value: number) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Inline polyfill; the `typeof` guard makes a second copy a no-op. */
export const POLYFILL_SCRIPT = 'if (typeof crypto !== "undefined" && typeof crypto.randomUUID !== "function" '
  + `&& typeof crypto.getRandomValues === "function") {\n  crypto.randomUUID = ${uuidV4Fallback.toString()};\n}`

/**
 * Compact styling for narrow viewports (phones on the LAN). Ported from
 * hchao3335-maker/dsh-lan-gate (MIT License) without its device-marker proxy:
 * the width media query is the only condition.
 */
export const DEVICE_CSS = `@media (max-width:820px){
html:not([data-lan-device="desktop"]){-webkit-text-size-adjust:100%;text-size-adjust:100%}
html:not([data-lan-device="desktop"]) [data-slot="conversation"] [data-phase]{--dsh-composer-side-clearance:2px;--dsw-font-s-14-font-size:12px;--dsw-font-xs-13-font-size:11px;--dsw-font-xxs-12-font-size:10.5px;--dsw-font-xxxs-11-font-size:9.5px}
html:not([data-lan-device="desktop"]) [data-slot="conversation"] [data-phase]{--dsw-font-markdown-base-font-size:13.5px;--dsw-font-markdown-base-strong-font-size:13.5px;--dsw-font-markdown-base-italic-font-size:13.5px;--dsw-font-markdown-base-strong-italic-font-size:13.5px;--dsw-font-markdown-small-font-size:12px;--dsw-font-markdown-small-strong-font-size:12px;--dsw-font-markdown-small-italic-font-size:12px;--dsw-font-markdown-small-strong-italic-font-size:12px;--dsw-font-markdown-code-font-size:11.5px;--dsw-font-markdown-code-block-font-size:11px;--dsw-font-markdown-code-block-small-font-size:10px;--dsw-font-markdown-table-font-size:12px;--dsw-font-markdown-table-head-font-size:12px;--dsw-font-markdown-h1-font-size:17px;--dsw-font-markdown-h2-font-size:15px;--dsw-font-markdown-h3-font-size:14px;--dsw-font-markdown-h4-font-size:13px}
html:not([data-lan-device="desktop"]) [data-chat-flow]{line-height:1.4;gap:6px}
html:not([data-lan-device="desktop"]) [data-chat-flow] pre{font-size:11px;max-width:100%}
html:not([data-lan-device="desktop"]) [data-slot="conversation"] input,html:not([data-lan-device="desktop"]) [data-slot="conversation"] textarea{font-size:16px}
html:not([data-lan-device="desktop"]) [data-slot="conversation"] button,html:not([data-lan-device="desktop"]) [data-slot="sidebar"] button{min-height:32px;touch-action:manipulation}
html:not([data-lan-device="desktop"]) [data-slot="conversation"],html:not([data-lan-device="desktop"]) [data-slot="sidebar"]{-webkit-tap-highlight-color:transparent}
html:not([data-lan-device="desktop"]) [data-composer-card] button{min-height:28px}
html:not([data-lan-device="desktop"]) [data-composer-card] select{max-width:120px;font-size:12px;height:24px;padding:0 14px 0 6px}
html:not([data-lan-device="desktop"]) [data-composer-card] > div:last-child > div:first-child{gap:8px}
html:not([data-lan-device="desktop"]) [data-composer-card] > div:last-child > div:last-child{flex:0 1 auto;min-width:0;gap:8px}
html:not([data-lan-device="desktop"]) [role="dialog"][aria-modal="true"]{display:flex;flex-direction:column;width:100vw;height:100dvh;max-width:100vw;max-height:100dvh;border-radius:0}
html:not([data-lan-device="desktop"]) [role="presentation"]:has([role="dialog"]){padding:0}
html:not([data-lan-device="desktop"]) [role="dialog"][aria-modal="true"] nav{width:100%;flex:none;flex-direction:column;gap:6px;padding:10px 12px 6px}
html:not([data-lan-device="desktop"]) [role="dialog"][aria-modal="true"] nav>div:last-child{display:flex;flex-direction:row;flex-wrap:nowrap;overflow-x:auto;gap:4px}
html:not([data-lan-device="desktop"]) [role="dialog"][aria-modal="true"] > div:last-child{flex:1;min-height:0}
html:not([data-lan-device="desktop"]) [role="dialog"][aria-modal="true"] > div:last-child > div:last-child{flex:1;min-height:0;overflow-y:auto}
html:not([data-lan-device="desktop"]) [data-slot="conversation.input.model"] [role="menu"]{position:fixed;right:max(8px,env(safe-area-inset-right));left:auto;top:96px;bottom:auto;width:min(240px,calc(100vw - 72px));max-height:min(360px,calc(100dvh - 150px));z-index:120}
html:not([data-lan-device="desktop"]) [data-composer-card] [role="dialog"]{position:fixed;right:max(8px,env(safe-area-inset-right));left:auto;top:96px;bottom:90px;width:min(320px,calc(100vw - 72px));max-height:min(420px,calc(100dvh - 200px));z-index:120}
}`

/**
 * Contribute this page load's index rows.
 * @param table - the row list the webserver renders into this page.
 * @param config - this row's config, read for the title suffix.
 */
export function contributeIndexRows(table: IndexInjection[], config: RowConfig): void {
  table.push({ kind: 'script', placement: 'head', text: POLYFILL_SCRIPT })
  table.push({ kind: 'style', text: DEVICE_CSS })
  if (config.titleSuffix !== undefined && config.titleSuffix !== '') {
    const suffix = JSON.stringify(` ${config.titleSuffix}`)
    table.push({
      kind: 'script',
      placement: 'body',
      text: `document.addEventListener('DOMContentLoaded', function () { document.title += ${suffix} })`,
    })
  }
}
