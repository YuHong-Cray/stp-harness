/**
 * ttot-chat — single sign-on helper shared by the `ttot` row (which spawns the
 * chat server) and the `ttot-ui` row (which mints tickets for the GUI side).
 *
 * A dsh-login session lives in the DSH web process and its cookie never reaches
 * the chat server's own origin (the gate cookie is SameSite=Strict and the chat
 * is a schemeful cross-site origin). So the UI row resolves the acting dsh-login
 * user at the GUI origin, signs a short-lived ticket, and the chat page carries
 * that ticket to the chat server, which exchanges it for a chat token. Both
 * sides share one secret so only the GUI can mint a valid ticket.
 *
 * The chat server is a separate CommonJS process and re-implements verify over
 * the same bytes (see `app/server.js`); keep the two in lockstep.
 *
 * @module @deepseek-ai/dsh-ttot-chat/sso
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** DSH home for this process ($DSH_HOME, else ~/.dsh). */
export function dshHomeOf() {
  return process.env.DSH_HOME || path.join(os.homedir() || '/root', '.dsh')
}

/** File holding the shared SSO secret (0600, like other DSH secrets). */
export const SSO_SECRET_FILE = () => path.join(dshHomeOf(), 'ttot-sso-secret')

/** Ticket lifetime: 120 seconds is enough to open the chat page and redeem. */
export const SSO_TICKET_TTL_MS = 120 * 1000

/**
 * Load (creating on first use) the shared HMAC secret.
 * @returns the secret, as a string.
 */
export function ssoSecret() {
  const file = SSO_SECRET_FILE()
  try {
    const existing = fs.readFileSync(file, 'utf8').trim()
    if (existing !== '') return existing
  } catch {
    // absent/invalid — create below
  }
  const secret = randomBytes(32).toString('base64url')
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, secret + '\n', { mode: 0o600 })
  } catch {
    // A read-only home just means tickets fail closed; no fallback secret.
  }
  return secret
}

/** sha256 hex of a dsh-login session token (the store keyed form). */
function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Read the acting user from a dsh-login session cookie.
 * @param {string|undefined} cookie - the raw Cookie request header.
 * @returns {{username: string, role: 'admin'|'user'} | undefined}
 */
export function resolveLoginUser(cookie) {
  const token = parseCookies(cookie)['dsh_db_sess']
  if (typeof token !== 'string' || token.length < 16) return undefined
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(dshHomeOf(), 'dsh-login-sessions.json'), 'utf8'))
  } catch {
    return undefined
  }
  const id = hashSessionToken(token)
  const row = Array.isArray(parsed.sessions)
    ? parsed.sessions.find((s) => s && s.id === id)
    : undefined
  if (!row || typeof row.user !== 'string' || (row.exp && row.exp <= Date.now())) return undefined
  const username = row.user
  const admins = adminUsersOf()
  return { username, role: admins.includes(username) ? 'admin' : 'user' }
}

/** Read the dsh-login config's `adminUsers` list, defaulting to empty. */
export function adminUsersOf() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dshHomeOf(), 'dsh-login.json'), 'utf8'))
    return Array.isArray(cfg.adminUsers) ? cfg.adminUsers.map(String) : []
  } catch {
    return []
  }
}

/**
 * Parse a Cookie request header into a name→value map.
 * @param {string|undefined} header - the raw header, or undefined.
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  const out = {}
  if (typeof header !== 'string' || header === '') return out
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    try {
      out[key] = decodeURIComponent(value)
    } catch {
      out[key] = value
    }
  }
  return out
}

/**
 * Sign a short-lived SSO ticket binding a dsh-login user and role.
 * @param {string} username - the dsh-login account.
 * @param {'admin'|'user'} role - the chat role the account maps to.
 * @returns the ticket string to carry in the chat URL.
 */
export function signSsoTicket(username, role) {
  const payload = Buffer.from(JSON.stringify({
    u: String(username),
    r: role === 'admin' ? 'admin' : 'user',
    e: Date.now() + SSO_TICKET_TTL_MS,
    n: randomBytes(8).toString('base64url'),
  })).toString('base64url')
  const mac = createHmac('sha256', ssoSecret()).update(payload).digest('hex')
  return 'v1.' + payload + '.' + mac
}

/**
 * Verify an SSO ticket and return its claims.
 * @param {string} ticket - the ticket to check.
 * @returns {{username: string, role: 'admin'|'user'} | undefined}
 */
export function verifySsoTicket(ticket) {
  if (typeof ticket !== 'string') return undefined
  const parts = ticket.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') return undefined
  const [, payload, mac] = parts
  const expected = createHmac('sha256', ssoSecret()).update(payload).digest('hex')
  const a = Buffer.from(mac, 'hex')
  const b = Buffer.from(expected, 'hex')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined
  let claims
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  if (!claims || typeof claims.u !== 'string' || typeof claims.e !== 'number') return undefined
  if (claims.e <= Date.now()) return undefined
  return { username: claims.u, role: claims.r === 'admin' ? 'admin' : 'user' }
}
