/**
 * ttot-chat — DSH plugin for the T-to-T (聊聊) instant-messaging web app.
 *
 * Registers one model-facing tool, `ttot`, which:
 *  - manages the bundled chat server (start/stop/status);
 *  - manages USERS from the dsh-login account base (the built-in local
 *    dsh-login store under $DSH_HOME, or the shared MySQL table when
 *    $DSH_HOME/dsh-login.json configures one): list dsh users, create
 *    dsh users, and mirror each approved dsh user into a matching chat
 *    account (same username, dsh admins become chat admins);
 *  - operates the chat: friends, private messages over WebSocket, generic
 *    API/WS escape hatches; keeps classic phone+SMS registration for
 *    standalone (web-UI human) accounts.
 *
 * Dependency-free at the dsh side except packages resolved from this
 * package's own node_modules (mysql2, bcryptjs, uuid, better-sqlite3); the
 * local dsh-login store uses Node's built-in `node:sqlite`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ServerManager } from './server-manager.js'
import { ChatAPI } from './chat-api.js'
import { MiniWS } from './ws-client.js'
import { DshUsers, resolveDshDbConfig } from './dsh-users.js'

export const name = 'ttot-chat'
export const inject = ['tools']


const ACTIONS = [
  'status', 'start', 'stop',
  'users', 'dsh-add', 'dsh-sync',
  'register', 'login',
  'add-friend', 'approve-friend',
  'send-message', 'read-messages',
  'ws-send', 'api',
]

const TOOL_DESCRIPTION = [
  'T-to-T (聊聊) instant-messaging app: manage the bundled chat server and operate it.',
  'Account mirroring reads the dsh-login user base (the built-in local store,',
  '  or a shared MySQL table when $DSH_HOME/dsh-login.json configures one): users lists',
  '  those accounts with their chat state; dsh-add creates one',
  '  (approved, 8-128 char password) and mirrors it into chat; dsh-sync mirrors every approved',
  '  account into a same-name chat account (dsh admins become chat admins). Passwordless',
  '  mirroring logs in as the dsh account and re-keys the chat account with that password.',
  'Actions: status; start (spawn the server, return its URL — the Web UI is served there);',
  '  stop; users; dsh-add {username, password}; dsh-sync {username?};',
  '  register {phone, password} (standalone phone+SMS account, dev mode returns the code);',
  '  login {username, password}; add-friend {targetUsername};',
  '  approve-friend {requesterUsername}; send-message {to, text};',
  '  read-messages {from?, limit?}; ws-send {type, payload?}; api {method, path, body?}.',
  'Optional `from` selects which stored user to act as (default: admin session, else first).',
  'Typical flow: start -> dsh-sync -> add-friend (A->B) -> approve-friend (from: B, requesterUsername: A)',
  '  -> send-message (from: A, to: B, text) -> read-messages (from: B).',
].join(' ')

/**
 * The chat runtime directory: a deployment-owned directory holding the chat
 * database, the server's logs and uploads, and the stored chat sessions.
 * `TTOT_APP_DIR` selects it; the default lives under the Harness home so an
 * installed package never writes into its own read-only tree.
 */
function appDirOf() {
  if (typeof process.env.TTOT_APP_DIR === 'string' && process.env.TTOT_APP_DIR !== '') return process.env.TTOT_APP_DIR
  const home = process.env.DSH_HOME || path.join(process.env.HOME || '.', '.dsh')
  return path.join(home, 'ttot-chat')
}

/**
 * Whether this bootstrap is complete: the chat server's app directory has its
 * own `node_modules` (installed by `ServerManager` on first start).
 * @returns true when the chat server can be spawned without installing.
 */
export function setupComplete() {
  return fs.existsSync(path.join(appDirOf(), 'node_modules'))
}

/**
 * Copy the packaged chat server into the deployment's app directory, without
 * its `node_modules` and runtime state, and report whether a copy is needed.
 * @returns the deployment app directory, and true when the package copy is newer.
 */
export function syncAppDir() {
  // The packaged app sits at the package root one level above `lib/` or `src/`.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const packaged = path.join(here, '..', 'app')
  const target = appDirOf()
  fs.mkdirSync(target, { recursive: true })
  const stamp = path.join(target, '.ttot-app.json')
  let revision = ''
  try { revision = String(fs.statSync(path.join(packaged, 'server.js')).mtimeMs) } catch { return { dir: target, changed: false } }
  let current = ''
  try { current = String(JSON.parse(fs.readFileSync(stamp, 'utf8')).revision || '') } catch { /* first copy */ }
  if (current === revision && fs.existsSync(path.join(target, 'server.js'))) return { dir: target, changed: false }
  for (const entry of ['server.js', 'package.json']) {
    const from = path.join(packaged, entry)
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(target, entry))
  }
  fs.cpSync(path.join(packaged, 'public'), path.join(target, 'public'), { recursive: true, force: true })
  fs.mkdirSync(path.join(target, 'uploads'), { recursive: true })
  fs.writeFileSync(stamp, JSON.stringify({ revision, syncedAt: new Date().toISOString() }, null, 2))
  return { dir: target, changed: true }
}

/**
 * Mount the `ttot` tool.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - this row's config (unused; the URL and ports come from the environment).
 */
export function apply(ctx, config) {
  void config
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') return

  const appDir = syncAppDir().dir
  const httpPort = Number(process.env.TTOT_HTTP_PORT || 3000)
  const httpsPort = Number(process.env.TTOT_HTTPS_PORT || 3443)
  const manager = new ServerManager(appDir, { httpPort, httpsPort })
  const api = new ChatAPI(manager.url())

  // ── persistent state: stored chat sessions (tokens survive DSH restarts) ──
  const stateFile = path.join(appDir, '.ttot-sessions.json')
  const sessions = loadState()
  function loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      if (raw && Array.isArray(raw.sessions)) {
        return raw.sessions.filter((s) => s && typeof s.username === 'string' && typeof s.token === 'string')
      }
    } catch { /* fresh state */ }
    return []
  }
  function saveState() {
    try { fs.writeFileSync(stateFile, JSON.stringify({ sessions }, null, 2)) } catch { /* best effort */ }
  }
  function upsertSession(username, token, role, source, chatPassword) {
    const existing = sessions.find((s) => s.username === username)
    if (existing) {
      existing.token = token
      if (role) existing.role = role
      if (source) existing.source = source
      if (chatPassword) existing.chatPassword = chatPassword
    } else {
      const entry = { username, token, role: role || 'user', source: source || 'phone' }
      if (chatPassword) entry.chatPassword = chatPassword
      sessions.push(entry)
    }
    saveState()
  }
  function actorOf(from) {
    if (from) {
      const s = sessions.find((x) => x.username === from)
      if (!s) throw new Error('unknown stored user ' + from + ' (known: ' + sessions.map((x) => x.username).join(', ') + ')')
      return s
    }
    if (sessions.length === 0) throw new Error('no stored sessions yet — use action:dsh-sync (or register) first')
    return sessions.find((s) => s.role === 'admin') || sessions[0]
  }

  // ── dsh-login user base (local store or shared MySQL) ──
  function dshAdmins(cfg) {
    return cfg && Array.isArray(cfg.adminUsers) ? cfg.adminUsers : []
  }
  async function openDsh() {
    const found = resolveDshDbConfig()
    if (!found) {
      throw new Error('no dsh-login config found (need $DSH_HOME/dsh-login.json or /root/.dsh/dsh-login.json)')
    }
    const dsh = new DshUsers(found.store)
    await dsh.ensureTable()
    const health = await dsh.health()
    if (health !== 'up') {
      await dsh.close()
      throw new Error('dsh-login store not reachable: ' + health)
    }
    return { dsh, found }
  }

  // ── chat accounts, through the chat server's own admin API ──
  /** A chat admin session (the mirroring calls need one; a chat token is not a dsh-login session). */
  function chatAdmin() {
    const admin = sessions.find((s) => s.role === 'admin')
    if (!admin) {
      throw new Error('no chat administrator session: run action "login" (or "register") as the chat admin first')
    }
    return admin
  }
  async function chatAccounts() {
    try {
      return await api.listAccounts(chatAdmin().token)
    } catch {
      return []
    }
  }
  /**
   * Mirror one dsh-login account into the chat: create the chat account with
   * the dsh password (or refresh its verifier) and record a login token.
   * @param {string} username - account name.
   * @param {'admin'|'user'} role - chat role.
   * @param {string} [knownPassword] - the dsh password, when the caller has it.
   * @returns {Promise<{username: string, role: string, existed: boolean, token: string, chatPassword?: string}>}
   */
  async function provisionChatUser(username, role, knownPassword) {
    const admin = chatAdmin()
    await manager.ensureStarted()
    const existing = (await chatAccounts()).find((u) => u.username === username)
    let password = knownPassword
    if (!existing && !password) password = randomBytes(9).toString('base64url')
    if (!password) {
      // The chat account predates the mirror and its password is unknown; a
      // fresh verifier keeps it usable for the dsh account that owns the name.
      password = randomBytes(9).toString('base64url')
    }
    const upserted = await api.upsertAccount(admin.token, username, password, role)
    const issued = await api.issueAccountToken(admin.token, username)
    const chatPassword = existing ? undefined : password
    return { username, role: upserted.role || issued.role || role, existed: Boolean(existing), token: issued.token, ...(chatPassword ? { chatPassword } : {}) }
  }

  // ── username -> chat user id index (from the chat admin endpoint) ──
  let userIndex = {}
  async function ensureUserIndex(actor) {
    if (actor.role !== 'admin') return userIndex
    const body = await api.listUsers(actor.token)
    const list = Array.isArray(body) ? body : (body && Array.isArray(body.users) ? body.users : [])
    const idx = {}
    for (const u of list) {
      if (u && typeof u.username === 'string') idx[u.username] = { id: u.id, role: u.role, status: u.status }
    }
    userIndex = idx
    return idx
  }
  async function refreshIndexIfAdmin() {
    const admin = sessions.find((s) => s.role === 'admin')
    if (admin) await ensureUserIndex(admin)
  }

  // ── per-user WebSocket connections with a small received-message inbox ──
  const wsConns = new Map()
  function dropConn(username) {
    const c = wsConns.get(username)
    if (!c) return
    try { c.client.close() } catch { /* ignore */ }
    wsConns.delete(username)
  }
  async function ensureConn(username) {
    const s = sessions.find((x) => x.username === username)
    if (!s) throw new Error('unknown stored user ' + username)
    let c = wsConns.get(username)
    if (c && c.client.isOpen) return c
    if (c) dropConn(username)
    if (!(await manager.probe())) await manager.ensureStarted()
    const client = new MiniWS('ws://127.0.0.1:' + httpPort)
    c = { client, inbox: [] }
    wsConns.set(username, c)
    client.on('message', (text) => {
      let msg = null
      try { msg = JSON.parse(text) } catch { msg = { raw: text } }
      c.inbox.push({ at: new Date().toISOString(), ...msg })
      if (c.inbox.length > 100) c.inbox.splice(0, c.inbox.length - 100)
    })
    client.on('close', () => { wsConns.delete(username) })
    client.on('error', () => { /* lazy reconnect on next use */ })
    await client.connect()
    client.send({ type: 'auth', token: s.token })
    const authResult = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ timeout: true }), 5000)
      const onMsg = (text) => {
        let m = null
        try { m = JSON.parse(text) } catch { return }
        if (m.type === 'auth_ok' || m.type === 'auth_error') {
          clearTimeout(timer)
          client.removeListener('message', onMsg)
          resolve(m)
        }
      }
      client.on('message', onMsg)
    })
    if (authResult === undefined || authResult.timeout) {
      dropConn(username)
      throw new Error('websocket auth timed out for ' + username)
    }
    if (authResult.type === 'auth_error') {
      dropConn(username)
      throw new Error('websocket auth failed for ' + username + ': ' + (authResult.error || 'unknown'))
    }
    return c
  }

  const ok = (action, detail, data) => ({ ok: true, action, detail, data: data || {} })
  const err = (action, error) => ({ ok: false, action, detail: String((error && error.message) || error), data: {} })

  async function run(args) {
    const action = args.action
    const from = typeof args.from === 'string' && args.from !== '' ? args.from : undefined
    switch (action) {
      case 'status': {
        const running = await manager.probe()
        const data = {
          running,
          url: manager.url(),
          httpsUrl: 'https://127.0.0.1:' + httpsPort,
          pid: running ? manager.readPid() : null,
          appDir,
          logFile: manager.logfile,
          startedAt: manager.startedAt,
          smsProvider: manager.smsProvider,
          storedUsers: sessions.map((s) => ({ username: s.username, role: s.role, source: s.source })),
        }
        try {
          const found = resolveDshDbConfig()
          if (found) {
            const dsh = new DshUsers(found.store)
            await dsh.ensureTable()
            const health = await dsh.health()
            data.dshLogin = { db: health, driver: found.store.driver, table: found.store.table, adminUsers: dshAdmins(found.cfg) }
            if (health === 'up') data.dshUserCount = (await dsh.listUsers()).length
            await dsh.close()
          }
        } catch { data.dshLogin = { db: 'error' } }
        try {
          const admin = sessions.find((s) => s.role === 'admin')
          if (admin && running) {
            const body = await api.listUsers(admin.token)
            const list = Array.isArray(body) ? body : (body && Array.isArray(body.users) ? body.users : [])
            data.chatUserCount = list.length
          }
        } catch { /* not running or not admin */ }
        return ok('status', running ? 'chat server running at ' + manager.url() : 'chat server not running', data)
      }
      case 'start': {
        const r = await manager.ensureStarted()
        return ok('start', 'chat server running at ' + r.url + (r.started ? '' : ' (already running)'), { url: r.url, pid: r.pid, started: r.started })
      }
      case 'stop': {
        const r = await manager.stop()
        for (const key of [...wsConns.keys()]) dropConn(key)
        return ok('stop', r.stopped ? 'chat server stopped (pid ' + r.pid + ')' : (r.reason || 'not stopped'), r)
      }
      case 'users': {
        const { dsh, found } = await openDsh()
        const all = await dsh.listUsers()
        const admins = dshAdmins(found.cfg)
        const accounts = new Map((await chatAccounts()).map((u) => [u.username, u]))
        const list = all.map((u) => {
          const row = accounts.get(u.username)
          const chat = row === undefined ? { provisioned: false } : { provisioned: true, role: row.role, status: row.status }
          const stored = sessions.find((s) => s.username === u.username)
          if (stored && stored.chatPassword) chat.password = stored.chatPassword
          return {
            username: u.username,
            status: u.status,
            dshAdmin: admins.includes(u.username),
            lastLoginAt: u.lastLoginAt,
            chat,
          }
        })
        await dsh.close()
        return ok('users', all.length + ' dsh-login users', { users: list, dshConfigSource: found.source })
      }
      case 'dsh-add': {
        if (!args.username || !args.password) throw new Error('dsh-add requires username and password')
        const { dsh, found } = await openDsh()
        let created = false
        try {
          const res = await dsh.createUser(args.username, args.password, 'approved')
          if (res.ok) created = true
          else if (res.code !== 'exists') throw new Error('dsh user creation failed: ' + res.code)
          const role = dshAdmins(found.cfg).includes(args.username) ? 'admin' : 'user'
          const p = await provisionChatUser(args.username, role, args.password)
          upsertSession(args.username, p.token, p.role, 'dsh', p.chatPassword)
          await refreshIndexIfAdmin()
          return ok('dsh-add', (created ? 'created dsh user ' : 'existing dsh user ') + args.username + ' — chat ' + p.role + ' ready', { username: args.username, dshUser: created ? 'created' : 'existing', chatRole: p.role, chatUserExisted: p.existed })
        } finally {
          await dsh.close()
        }
      }
      case 'dsh-sync': {
        const { dsh, found } = await openDsh()
        try {
          const all = await dsh.listUsers()
          const approved = all.filter((u) => u.status === 'approved')
          const targets = args.username ? approved.filter((u) => u.username === args.username) : approved
          if (targets.length === 0) throw new Error('no approved dsh users' + (args.username ? ' named ' + args.username : ''))
          await manager.ensureStarted()
          const admins = dshAdmins(found.cfg)
          targets.sort((a, b) => (admins.includes(b.username) ? 1 : 0) - (admins.includes(a.username) ? 1 : 0))
          const results = []
          const failures = []
          for (const u of targets) {
            const role = admins.includes(u.username) ? 'admin' : 'user'
            try {
              // The dsh password is never stored here: mirroring without it
              // re-keys an existing chat account (or creates one with a
              // reported password) and then signs that account in for the tool.
              const p = await provisionChatUser(u.username, role)
              upsertSession(u.username, p.token, p.role, 'dsh', p.chatPassword)
              results.push({ username: u.username, chatRole: p.role, chatUserExisted: p.existed, ...(p.chatPassword ? { chatPassword: p.chatPassword } : {}) })
            } catch (error) {
              failures.push({ username: u.username, error: error instanceof Error ? error.message : String(error) })
            }
          }
          await refreshIndexIfAdmin()
          const detail = 'mirrored ' + results.length + ' of ' + targets.length + ' dsh-login account(s) into chat'
            + (failures.length > 0 ? '; ' + failures.length + ' failed' : '')
          return ok('dsh-sync', detail, { users: results, dshConfigSource: found.source, ...(failures.length > 0 ? { failures } : {}) })
        } finally {
          await dsh.close()
        }
      }
      case 'register': {
        if (!args.phone || !args.password) throw new Error('register requires phone and password')
        const sent = await api.sendCode(args.phone)
        const code = sent && sent.code
        if (!code) throw new Error('no verification code returned (SMS provider not in mock mode? check server log)')
        const reg = await api.register(args.phone, code, args.password)
        upsertSession(reg.username, reg.token, reg.role, 'phone')
        await refreshIndexIfAdmin()
        return ok('register', 'registered ' + reg.username + ' as ' + reg.role, { username: reg.username, role: reg.role, message: (reg.message || ''), phone: args.phone })
      }
      case 'login': {
        if (!args.username || !args.password) throw new Error('login requires username and password')
        const lg = await api.login(args.username, args.password)
        const existing = sessions.find((s) => s.username === lg.username)
        upsertSession(lg.username, lg.token, lg.role, existing ? existing.source : 'phone')
        if (lg.role === 'admin') await ensureUserIndex(sessions.find((s) => s.username === lg.username))
        return ok('login', 'logged in as ' + lg.username + ' (' + lg.role + ')', { username: lg.username, role: lg.role })
      }
      case 'add-friend': {
        if (!args.targetUsername) throw new Error('add-friend requires targetUsername')
        const actor = actorOf(from)
        const idx = await ensureUserIndex(actor)
        const target = idx[args.targetUsername]
        if (!target) throw new Error('unknown chat user ' + args.targetUsername + ' (known: ' + Object.keys(idx).join(', ') + ')')
        const r = await api.addFriend(actor.token, target.id)
        return ok('add-friend', 'friend request status: ' + r.status + ' (from ' + actor.username + ' to ' + args.targetUsername + ')', r)
      }
      case 'approve-friend': {
        if (!args.requesterUsername) throw new Error('approve-friend requires requesterUsername')
        const actor = actorOf(from)
        const idx = await ensureUserIndex(actor)
        const requester = idx[args.requesterUsername]
        if (!requester) throw new Error('unknown chat user ' + args.requesterUsername)
        const st = await api.friendStatuses(actor.token)
        const inc = (st.incoming || []).find((x) => x.userId === requester.id)
        if (!inc) {
          const alreadyFriends = (st.friendIds || []).includes(requester.id)
          if (alreadyFriends) return ok('approve-friend', 'already friends with ' + args.requesterUsername, { status: 'friends' })
          throw new Error('no pending friend request from ' + args.requesterUsername)
        }
        const r = await api.respondFriend(actor.token, inc.requestId, true)
        return ok('approve-friend', 'accepted friend request from ' + args.requesterUsername, r)
      }
      case 'send-message': {
        if (!args.to || !args.text) throw new Error('send-message requires to and text')
        const actor = actorOf(from)
        const idx = await ensureUserIndex(actor)
        const target = idx[args.to]
        if (!target) throw new Error('unknown chat user ' + args.to + ' (known: ' + Object.keys(idx).join(', ') + ')')
        const conn = await ensureConn(actor.username)
        conn.client.send({ type: 'private_message', text: String(args.text), targetUserId: target.id })
        return ok('send-message', 'sent ' + args.text.length + ' chars from ' + actor.username + ' to ' + args.to, { from: actor.username, to: args.to, toUserId: target.id })
      }
      case 'read-messages': {
        const actor = actorOf(from)
        const conn = await ensureConn(actor.username)
        const limit = Math.max(1, Math.min(100, Number(args.limit) || 20))
        const msgs = conn.inbox.slice(-limit)
        return ok('read-messages', msgs.length + ' recent message(s) for ' + actor.username, { username: actor.username, messages: msgs })
      }
      case 'ws-send': {
        if (!args.type) throw new Error('ws-send requires type')
        const actor = actorOf(from)
        const conn = await ensureConn(actor.username)
        const msg = { type: args.type, ...(args.payload && typeof args.payload === 'object' ? args.payload : {}) }
        conn.client.send(msg)
        return ok('ws-send', 'ws ' + args.type + ' sent as ' + actor.username, { sent: msg })
      }
      case 'api': {
        if (!args.method || !args.path) throw new Error('api requires method and path')
        const actor = actorOf(from)
        const r = await api.call(actor.token, String(args.method).toUpperCase(), args.path, args.body)
        return ok('api', 'HTTP ' + r.status, r.body ? { status: r.status, body: r.body } : { status: r.status })
      }
      default:
        throw new Error('unknown action ' + action + ' (valid: ' + ACTIONS.join(', ') + ')')
    }
  }

  ctx.tools.register({
    name: 'ttot',
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do. See the tool description for the typical flow.' },
        username: { type: 'string', description: 'dsh-add: new dsh user name (2-32 chars). login: existing user name or phone. dsh-sync: limit sync to one user.' },
        password: { type: 'string', description: 'dsh-add: new user password (8-128 chars). login: existing password.' },
        phone: { type: 'string', description: '11-digit mobile number (register, standalone phone accounts).' },
        targetUsername: { type: 'string', description: 'Username to add as a friend (add-friend).' },
        requesterUsername: { type: 'string', description: 'Username whose pending friend request to accept (approve-friend).' },
        to: { type: 'string', description: 'Recipient username (send-message).' },
        text: { type: 'string', description: 'Message body (send-message).' },
        from: { type: 'string', description: 'Act as this stored username (default: admin session, else first stored).' },
        type: { type: 'string', description: 'WebSocket message type (ws-send), e.g. private_message, group_message.' },
        payload: { type: 'object', description: 'Extra WebSocket fields (ws-send), e.g. { targetUserId, text }.' },
        method: { type: 'string', description: 'HTTP method (api), e.g. GET/POST/PUT/DELETE.' },
        path: { type: 'string', description: 'API path starting with / (api).' },
        body: { type: 'object', description: 'JSON body (api).' },
        limit: { type: 'integer', description: 'Max messages to return (read-messages, default 20).' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          detail: { type: 'string' },
          data: { type: 'object' },
        },
        required: ['ok', 'action', 'detail'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: (value.ok ? '' : 'ttot error: ') + value.detail,
      }],
    },
    async execute(args) {
      try {
        return await run(args)
      } catch (error) {
        return err(String((args && args.action) || '?'), error)
      }
    },
  })

  // First start prepares the deployment app directory: packaged server copied,
  // its dependencies installed, and the server started only when something can
  // be installed. A missing installer is reported, never thrown at boot.
  if (fs.existsSync(path.join(appDir, 'package.json'))) {
    manager.ensureDependencies()
      .then(() => manager.ensureStarted())
      .catch((error) => { console.error('ttot-chat: chat server not started: ' + error.message) })
  }

  // Mount marker: lets an operator verify this exact process mounted the plugin.
  try {
    fs.writeFileSync(path.join(appDir, '.ttot-plugin.json'), JSON.stringify({
      mountedAt: new Date().toISOString(),
      pid: process.pid,
      appDir,
      httpPort,
      httpsPort,
    }, null, 2))
  } catch { /* best effort */ }

  // Unload cleanup (the harness already auto-unwinds the tool registration):
  // drop plugin-lifetime connections so a later re-mount starts fresh.
  ctx.effect(() => {
    return () => {
      for (const key of [...wsConns.keys()]) dropConn(key)
    }
  })
}
