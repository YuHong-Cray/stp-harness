/**
 * dsh-users — read/write access to the dsh-login account store.
 *
 * The dsh-login gate (installed in the web profile) keeps its users in a store
 * selected by $DSH_HOME/dsh-login.json:
 *
 *   - the built-in SQLite file (`dsh-login-accounts.sqlite` under DSH_HOME, or
 *     `db.file`) — the default, no external database needed;
 *   - a shared MySQL table (`db.host` + `db.user` + `db.database`) for an
 *     enterprise/shared deployment.
 *
 * Both backends use the same account columns, so the rows keep the dsh-login
 * schema and dialect (scrypt$N$R$P$salt$hash, base64url, N=16384 r=8 p=1). A
 * user created here also works at the DSH web login, and ttot chat accounts
 * mirror the dsh user base by username.
 *
 * @module @deepseek-ai/dsh-ttot-chat/src/dsh-users
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** dsh-login's username rule (2-32 chars, CJK/ASCII/dot/underscore/dash). */
export const USERNAME_PATTERN = /^[\u4e00-\u9fff\u3400-\u4dbfA-Za-z0-9._-]{2,32}$/

/** DSH home for this process ($DSH_HOME, else ~/.dsh). */
export function dshHomeOf() {
  return process.env.DSH_HOME || path.join(os.homedir() || '/root', '.dsh')
}

/** Default file name of the built-in account store inside a hub's DSH_HOME. */
const SQLITE_DEFAULT_FILE = 'dsh-login-accounts.sqlite'
const DEFAULT_TABLE = 'dsh_login'

/**
 * Load the optional `mysql2` package for a deployment that shares a MySQL
 * account table. The package is an optional dependency of the bundle, so a
 * SQLite deployment never installs or imports it.
 * @returns the mysql2 promise module.
 * @throws when the package is missing.
 */
async function importMysql() {
  try {
    return await import('mysql2/promise')
  } catch (error) {
    const tagged = new Error('the shared MySQL account table needs the optional `mysql2` package (npm install mysql2)')
    tagged.dbDown = true
    tagged.cause = error
    throw tagged
  }
}

/**
 * Locate a dsh-login config and pick its account store, mirroring the gate's
 * own selection: a MySQL block when `db.driver` is mysql (or the MySQL fields
 * are present), otherwise the built-in SQLite store.
 * Instance-mode configs ($DSH_HOME per user) have no db section, so fall
 * back to the machine's hub config at /root/.dsh/dsh-login.json.
 * @returns {{cfg: object, source: string, store: object} | null}
 */
export function resolveDshDbConfig() {
  const candidates = [path.join(dshHomeOf(), 'dsh-login.json'), '/root/.dsh/dsh-login.json']
  for (const file of candidates) {
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    const db = raw && raw.db
    if (!db || typeof db !== 'object') return { cfg: raw, source: file, store: sqliteStore(db, raw) }
    const driver = db.driver === undefined ? 'auto' : String(db.driver)
    const host = typeof db.host === 'string' ? db.host.trim() : ''
    const user = typeof db.user === 'string' ? db.user : ''
    const database = typeof db.database === 'string' ? db.database : ''
    const mysqlConfigured = host !== '' || user !== '' || database !== ''
    if (driver === 'sqlite' || (driver === 'auto' && !mysqlConfigured)) {
      return { cfg: raw, source: file, store: sqliteStore(db, raw) }
    }
    const table = validTable(db.table) ? db.table : DEFAULT_TABLE
    return {
      cfg: raw,
      source: file,
      store: {
        driver: 'mysql',
        host,
        port: db.port === undefined ? 3306 : Number(db.port),
        user,
        password: db.password === undefined ? '' : db.password,
        database,
        table,
      },
    }
  }
  return null
}

/** @param table - a candidate table name. @returns whether it is a safe SQL identifier. */
function validTable(table) {
  return typeof table === 'string' && /^[A-Za-z0-9_-]+$/.test(table)
}

/**
 * Build a SQLite store descriptor from a `db` section, using the defaults the
 * dsh-login gate uses for a bare deployment.
 * @param db - the config's `db` section (may be undefined).
 * @param raw - the config document, for the home-relative default file path.
 * @returns the sqlite store descriptor.
 */
function sqliteStore(db, raw) {
  const table = db && validTable(db.table) ? db.table : DEFAULT_TABLE
  const configured = db && typeof db.file === 'string' && db.file.trim() !== ''
  const file = configured ? db.file.trim() : path.join(dshHomeOf(), SQLITE_DEFAULT_FILE)
  return { driver: 'sqlite', file, table }
}

/** Hash a password exactly like dsh-login (scrypt verifier string). */
export function hashPassword(password) {
  const N = 16384
  const R = 8
  const P = 1
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 32, { N, r: R, p: P })
  return 'scrypt$' + N + '$' + R + '$' + P + '$' + salt.toString('base64url') + '$' + hash.toString('base64url')
}

/** Verify a password against a dsh-login scrypt verifier. */
export function verifyPassword(password, encoded) {
  const parts = String(encoded).split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const N = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false
  const salt = Buffer.from(parts[4], 'base64url')
  const expected = Buffer.from(parts[5], 'base64url')
  if (salt.length !== 16 || expected.length === 0) return false
  const actual = scryptSync(password, salt, expected.length, { N, r, p })
  return timingSafeEqual(actual, expected)
}

function ts(value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

/**
 * One lazily-opened handle to the dsh-login account store.
 *
 * The backend follows the `store` descriptor from {@link resolveDshDbConfig}:
 * SQLite over `node:sqlite` (the default) or a pooled MySQL connection.
 */
export class DshUsers {
  /**
   * @param {object} store - a store descriptor from {@link resolveDshDbConfig}.
   */
  constructor(store) {
    this.store = store
    this.pool = undefined
    this.database = undefined
    this.lastError = ''
  }

  /** @returns {boolean} whether this deployment uses the MySQL backend. */
  get isMysql() {
    return this.store.driver === 'mysql'
  }

  /** @returns {string} the quoted table identifier for the active backend. */
  table() {
    return this.isMysql ? '`' + this.store.table + '`' : '"' + this.store.table + '"'
  }

  async poolInstance() {
    if (this.pool === undefined) {
      const d = this.store
      const mysql = await importMysql()
      this.pool = mysql.createPool({
        host: d.host,
        port: Number(d.port) || 3306,
        user: d.user,
        password: d.password,
        database: d.database,
        waitForConnections: true,
        connectionLimit: 2,
        connectTimeout: 8000,
      })
    }
    return this.pool
  }

  /** @returns {DatabaseSync} the SQLite handle, opened once. */
  sqliteHandle() {
    if (this.database === undefined) {
      const file = this.store.file
      if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
      const database = new DatabaseSync(file)
      try {
        database.exec('PRAGMA journal_mode = WAL')
        database.exec('PRAGMA busy_timeout = 5000')
        database.exec('PRAGMA synchronous = FULL')
      } catch (error) {
        database.close()
        throw error
      }
      this.database = database
    }
    return this.database
  }

  /** @returns {Promise<'up' | string>} 'up' or a short failure reason. */
  async health() {
    try {
      if (this.isMysql) {
        const [rows] = await (await this.poolInstance()).query('SELECT 1')
        this.lastError = ''
        return Array.isArray(rows) && rows.length > 0 ? 'up' : 'down'
      }
      const row = this.sqliteHandle().prepare('SELECT 1 AS ok').get()
      this.lastError = ''
      return row && row.ok === 1 ? 'up' : 'down'
    } catch (err) {
      this.lastError = String((err && err.message) || err)
      return 'down: ' + this.lastError
    }
  }

  /**
   * Create the account table (and its later columns) when missing, matching the
   * dsh-login gate's schema so a mirror never has to wait for the gate to mount
   * before it can list or create users.
   * @returns {Promise<string>} the table name.
   */
  async ensureTable() {
    if (this.isMysql) {
      const pool = await this.poolInstance()
      const table = this.table()
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${table} (
           id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           username      VARCHAR(64)  NOT NULL,
           password_hash VARCHAR(255) NOT NULL,
           status        VARCHAR(16)  NOT NULL DEFAULT 'approved',
           model_self_service TINYINT(1) NOT NULL DEFAULT 0,
           created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
           last_login_at TIMESTAMP    NULL DEFAULT NULL,
           PRIMARY KEY (id),
           UNIQUE KEY uk_username (username)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )
      return this.store.table
    }
    const handle = this.sqliteHandle()
    const table = this.table()
    handle.exec(
      `CREATE TABLE IF NOT EXISTS ${table} (
         id                 INTEGER PRIMARY KEY AUTOINCREMENT,
         username           TEXT    NOT NULL UNIQUE,
         password_hash      TEXT    NOT NULL,
         status             TEXT    NOT NULL DEFAULT 'approved',
         model_self_service INTEGER NOT NULL DEFAULT 0,
         created_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
         last_login_at      TEXT
       )`,
    )
    return this.store.table
  }

  /** @returns {Promise<Array<{id: number, username: string, status: string, createdAt: string|null, lastLoginAt: string|null}>>} */
  async listUsers() {
    if (this.isMysql) {
      const [rows] = await (await this.poolInstance()).query(
        'SELECT id, username, status, created_at, last_login_at FROM ' + this.table() + ' ORDER BY id ASC',
      )
      return rows.map((r) => ({
        id: Number(r.id),
        username: r.username,
        status: r.status || 'approved',
        createdAt: ts(r.created_at),
        lastLoginAt: ts(r.last_login_at),
      }))
    }
    const rows = this.sqliteHandle().prepare(
      'SELECT id, username, status, created_at, last_login_at FROM ' + this.table() + ' ORDER BY id ASC',
    ).all()
    return rows.map((r) => ({
      id: Number(r.id),
      username: r.username,
      status: r.status || 'approved',
      createdAt: ts(r.created_at),
      lastLoginAt: ts(r.last_login_at),
    }))
  }

  async userExists(username) {
    if (this.isMysql) {
      const [rows] = await (await this.poolInstance()).query(
        'SELECT 1 FROM ' + this.table() + ' WHERE username = ? LIMIT 1',
        [username],
      )
      return Array.isArray(rows) && rows.length > 0
    }
    const row = this.sqliteHandle().prepare(
      'SELECT 1 AS ok FROM ' + this.table() + ' WHERE username = ? LIMIT 1',
    ).get(username)
    return row !== undefined
  }

  /**
   * Insert one account (status approved by default, like the column default).
   * @returns {Promise<{ok: true, status: string} | {ok: false, code: 'exists'}>}
   */
  async createUser(username, password, status = 'approved') {
    if (!USERNAME_PATTERN.test(String(username))) {
      throw new Error('invalid username (2-32 chars: CJK, letters, digits, dot, underscore, dash)')
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw new Error('password must be 8-128 characters')
    }
    const safeStatus = ['approved', 'pending', 'rejected'].includes(status) ? status : 'approved'
    const hash = hashPassword(password)
    try {
      if (this.isMysql) {
        await (await this.poolInstance()).query(
          'INSERT INTO ' + this.table() + ' (username, password_hash, status) VALUES (?, ?, ?)',
          [username, hash, safeStatus],
        )
        return { ok: true, status: safeStatus }
      }
      this.sqliteHandle()
        .prepare('INSERT INTO ' + this.table() + ' (username, password_hash, status) VALUES (?, ?, ?)')
        .run(username, hash, safeStatus)
      return { ok: true, status: safeStatus }
    } catch (err) {
      if (isUniqueViolation(err)) return { ok: false, code: 'exists' }
      throw err
    }
  }

  async close() {
    if (this.pool) {
      await this.pool.end().catch(() => {})
      this.pool = undefined
    }
    if (this.database !== undefined) {
      try {
        this.database.close()
      } catch {
        // Closing an already-closed handle is the intended idempotent outcome.
      }
      this.database = undefined
    }
  }
}

/** Is this a unique-constraint violation (username already exists)? */
function isUniqueViolation(error) {
  const code = String((error && error.code) || '')
  if (code.startsWith('ERR_SQLITE_CONSTRAINT_UNIQUE') || code === 'SQLITE_CONSTRAINT_UNIQUE') return true
  if (code === 'ER_DUP_ENTRY' || (error && error.errno === 1062)) return true
  return /UNIQUE constraint failed/i.test(String((error && error.message) || ''))
}
