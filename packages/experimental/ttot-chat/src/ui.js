/**
 * ttot-chat UI half — the Web-GUI entry button and the same-origin chat proxy.
 *
 * The button must open the chat however the DSH page is reached (loopback, a
 * LAN address, an SSH tunnel), so the plugin publishes the chat server under
 * `/ttot` (an HTTP prefix) and `/ttot-ws` (one WebSocket upgrade route) and the
 * button links to the same origin. The proxy strips the prefix before
 * forwarding to `127.0.0.1:<TTOT_HTTP_PORT>`, rewrites the chat client's
 * absolute `/api/...` calls and its WebSocket URL so they stay inside the
 * prefix, and signs the entry in with the acting user's chat token.
 *
 * The host module sits next to `button-client.js`: both are shipped verbatim
 * by `tsc` (the repository build), and an installed package keeps the same
 * layout.
 *
 * @module @deepseek-ai/dsh-ttot-chat/ui
 */
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { resolveLoginUser, signSsoTicket } from './sso.js'

/** Stable Cordis plugin name. */
export const name = 'ttot-ui'

/** The webserver service the rows and the proxy are registered on. */
export const inject = ['webServer']

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** The chat runtime directory: the server's state and the stored chat sessions. */
const CLIENT_FILE = path.join(HERE, 'button-client.js')
const PREFIX = '/ttot'
const WS_PATH = '/ttot-ws'
const CHAT_HOST = '127.0.0.1'
const WS_FROM = '`${proto}//${location.host}`'
const WS_TO = '`${proto}//${location.host}' + WS_PATH + '`'

/**
 * @returns the chat server's HTTP port.
 */
function chatPort() {
  return Number(process.env.TTOT_HTTP_PORT ?? 3000)
}

/**
 * Render the entry button script for one index.
 * @param cfg - same-origin proxy mode, or the direct chat port.
 * @returns the script element, or `''` when the client file is unreadable.
 */
export function makeIndexRow(cfg) {
  let src
  try {
    src = fs.readFileSync(CLIENT_FILE, 'utf8')
  } catch {
    return ''
  }
  return '<script id="ttot-chat-ui">' + src.split('__TTOT_CFG__').join(JSON.stringify(cfg)) + '</script>'
}

/**
 * Build the same-origin HTTP proxy handler.
 * @param port - the chat server's HTTP port.
 * @param preferred - the configured `webActor`.
 * @returns a request handler that forwards `/ttot/...` to the chat server.
 */
function makeHttpHandler(port, preferred) {
  return (req, res) => {
    let url = req.url ?? '/'
    if (url === PREFIX) url = '/'
    else if (url.startsWith(PREFIX + '/')) url = url.slice(PREFIX.length)
    const headers = { ...req.headers }
    delete headers['accept-encoding']
    delete headers.connection
    headers.host = CHAT_HOST + ':' + port
    const upstream = http.request({ host: CHAT_HOST, port, method: req.method, path: url, headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers)
      up.pipe(res)
    })
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('chat server unavailable')
    })
    req.pipe(upstream)
  }
}

/**
 * Build the WebSocket upgrade handler that bridges `/ttot-ws` to the chat server.
 * @param port - the chat server's HTTP port.
 * @returns an upgrade handler.
 */
function makeWsHandler(port) {
  return (req, socket, head) => {
    const up = net.connect(port, CHAT_HOST)
    up.on('connect', () => {
      const headers = { ...req.headers }
      headers.host = CHAT_HOST + ':' + port
      const lines = ['GET / HTTP/1.1']
      for (const [key, value] of Object.entries(headers)) {
        if (value === undefined) continue
        lines.push(key + ': ' + (Array.isArray(value) ? value.join(', ') : String(value)))
      }
      up.write(lines.join('\r\n') + '\r\n\r\n')
      if (head && head.length > 0) up.write(head)
      socket.pipe(up)
      up.pipe(socket)
    })
    const destroy = () => {
      try { socket.destroy() } catch { /* already closed */ }
      try { up.destroy() } catch { /* already closed */ }
    }
    up.on('error', destroy)
    socket.on('error', destroy)
    socket.on('close', () => { try { up.destroy() } catch { /* already closed */ } })
    up.on('close', () => { try { socket.destroy() } catch { /* already closed */ } })
  }
}

/**
 * Build the SSO ticket handler: resolve the acting dsh-login user from the gate
 * cookie and return a short-lived signed ticket, or 401 when no gate session.
 * @returns a request handler for `GET /ttot/sso`.
 */
function makeSsoHandler() {
  return (req, res) => {
    const user = resolveLoginUser(req.headers.cookie)
    if (!user) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: '未登录' }))
      return
    }
    const ticket = signSsoTicket(user.username, user.role)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ ok: true, ticket, username: user.username, role: user.role }))
  }
}

/**
 * Mount the entry button and the same-origin chat proxy.
 * @param ctx - plugin context carrying the webserver service.
 * @param config - this row's config; `webActor` pins the auto-login user.
 */
export function apply(ctx, config) {
  const webServer = ctx.webServer
  const port = chatPort()
  const preferred = config?.webActor
  const teardown = []
  let proxied = false
  ctx.effect(() => {
    try {
      teardown.push(webServer.register({ kind: 'prefix', path: PREFIX, handler: makeHttpHandler(port, preferred) }))
      teardown.push(webServer.registerUpgrade({ path: WS_PATH, handler: makeWsHandler(port) }))
      // Exact SSO route: resolve the dsh-login gate cookie and mint a short-lived
      // ticket the chat page carries to the chat server at its own origin. The
      // long-running dsh-login gate cookie never reaches the chat origin (SameSite
      // Strict + schemeful cross-site), so this origin signs the ticket.
      teardown.push(webServer.register({ kind: 'exact', path: PREFIX + '/sso', handler: makeSsoHandler() }))
      proxied = true
    } catch {
      // A composition without the exact routes keeps the direct-port button.
      for (const dispose of teardown) dispose()
      teardown.length = 0
    }
    const cfg = proxied ? { sameOrigin: true, prefix: PREFIX + '/', httpsPort: Number(process.env.TTOT_HTTPS_PORT ?? 3443) } : { sameOrigin: false, port }
    ctx.on('webserver/index-inject', (table) => {
      const html = makeIndexRow(cfg)
      if (html !== '') table.push({ kind: 'html', placement: 'body', html })
    })
    return () => {
      for (const dispose of teardown) dispose()
    }
  }, 'ttot-chat: entry button and chat proxy')
}

// Re-exported so a deployment can point the entry at the proxy prefix.
export { PREFIX, WS_PATH, WS_FROM, WS_TO }
