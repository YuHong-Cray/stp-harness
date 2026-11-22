/** Unit coverage of the first-run and fallback decisions and the account store. */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashPassword, LoginLimiter, SessionStore, verifyPassword } from '../src/auth.ts'
import { isIpv4, ipv4InCidrs, parseCidr, parseCidrList } from '../src/cidr.ts'
import { isUsername, loadLoginConfig, normalizeLoginConfig } from '../src/config.ts'
import { resolveAdminState } from '../src/bootstrap.ts'
import { SqliteStore } from '../src/store.ts'
import { InstanceManager, instanceLaunchVector } from '../src/instances.ts'
import { DEFAULT_INSTANCES } from '../src/config.ts'

const roots: string[] = []
/** One scratch Harness home. */
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-login-unit-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('first-run deployment', () => {
  it('writes a default config and reports that it created one', () => {
    const dir = home()
    const first = loadLoginConfig(dir)
    expect(first.kind).toBe('created')
    if (first.kind !== 'created') return
    expect(first.config.db.driver).toBe('sqlite')
    expect(first.config.adminUsers).toEqual([])
    expect(statSync(join(dir, 'dsh-login.json')).mode & 0o777).toBe(0o600)
    expect(loadLoginConfig(dir).kind).toBe('loaded')
  })

  it('resolves the built-in store by default and MySQL when configured', () => {
    const dir = home()
    const sqlite = normalizeLoginConfig({}, dir)
    expect(sqlite.mode === 'hub' && sqlite.db).toMatchObject({ driver: 'sqlite', file: join(dir, 'dsh-login-accounts.sqlite') })
    const mysql = normalizeLoginConfig({ db: { host: '10.0.0.2', user: 'u', password: 'p', database: 'd', table: 't' } }, dir)
    expect(mysql.mode === 'hub' && mysql.db).toMatchObject({ driver: 'mysql', host: '10.0.0.2' })
    expect(() => normalizeLoginConfig({ db: { host: '10.0.0.2' } }, dir)).toThrow(/db.user and db.database are required/)
  })
})

describe('instance address', () => {
  it('binds and reports the hub address it was given', () => {
    // The hub and its instances must agree on one address: a redirect built
    // from anything else (the browser's Host, or a fresh LAN probe) names a
    // port where the instance is not listening.
    const manager = new InstanceManager({
      settings: { ...DEFAULT_INSTANCES, root: home() },
      hubHome: home(),
      hubPort: 3080,
      hubBase: '',
      bindHost: '127.0.0.1',
      allowCidrs: ['127.0.0.1/8'],
      rejectProxyHeaders: true,
      sharesSharedRefs: false,
      logger: { warn: () => {}, error: () => {} },
      signingSecret: () => undefined,
    })
    expect(manager.instanceHost()).toBe('127.0.0.1')
  })
})

describe('instance launch', () => {
  it('resolves a relative hub entry against the hub, not the tenant home', () => {
    // The launcher names the script relatively (`apps/cli/src/bin.ts`), and the
    // instance runs in the tenant's home. Resolving it there sends the child to
    // a path that does not exist, and the instance dies before it serves.
    const savedArgv1 = process.argv[1]
    const savedCwd = process.cwd()
    try {
      process.chdir('/stp-harness')
      process.argv[1] = 'apps/cli/src/bin.ts'
      const vector = instanceLaunchVector()
      expect(vector.entry).toBe('/stp-harness/apps/cli/src/bin.ts')
      expect(vector.execArgv).toEqual(['--import', '/stp-harness/node_modules/tsx/dist/esm/index.mjs'])
      expect(vector.env['TSX_TSCONFIG_PATH']).toBe('/stp-harness/tsconfig.json')
    } finally {
      process.chdir(savedCwd)
      if (savedArgv1 === undefined) delete process.argv[1]
      else process.argv[1] = savedArgv1
    }
  })

  it('resolves a built entry beside this checkout too', () => {
    const savedArgv1 = process.argv[1]
    try {
      process.argv[1] = '/stp-harness/apps/cli/bin.js'
      expect(instanceLaunchVector()).toEqual({ entry: '/stp-harness/apps/cli/bin.js', execArgv: [], env: {} })
    } finally {
      if (savedArgv1 === undefined) delete process.argv[1]
      else process.argv[1] = savedArgv1
    }
  })
})

describe('administrator state', () => {
  it('offers the bootstrap only for an empty store', async () => {
    const dir = home()
    const store = new SqliteStore(join(dir, 'accounts.sqlite'), 'dsh_login')
    try {
      expect(await resolveAdminState(store, name => name === 'boss')).toEqual({ kind: 'admin-missing', registrable: true })
      await store.register('someone', hashPassword('password1'), 'pending')
      expect(await resolveAdminState(store, name => name === 'boss')).toEqual({ kind: 'admin-missing', registrable: false })
      await store.register('boss', hashPassword('password1'), 'approved')
      expect(await resolveAdminState(store, name => name === 'boss')).toEqual({ kind: 'ready' })
    } finally {
      store.close()
    }
  })

  it('reports a store that cannot open', async () => {
    const dir = home()
    const store = new SqliteStore(`${dir}/missing-dir/accounts.sqlite`, 'dsh_login')
    // The directory is created on first use; an unusable path is a file.
    const broken = new SqliteStore(dir, 'dsh_login')
    expect((await resolveAdminState(broken, () => true)).kind).toBe('broken')
    store.close()
    broken.close()
  })
})

describe('account store', () => {
  it('creates the table on first use, stores a verifier, and reads the account order', async () => {
    const dir = home()
    const store = new SqliteStore(join(dir, 'accounts.sqlite'), 'dsh_login')
    try {
      await store.ensureTable()
      expect(await store.register('alpha', hashPassword('password1'), 'approved')).toEqual({ ok: true, status: 'approved' })
      expect(await store.register('alpha', hashPassword('password1'), 'approved')).toEqual({ ok: false, code: 'exists' })
      const row = await store.findByUsername('alpha')
      expect(row?.password_hash).toMatch(/^scrypt\$16384\$8\$1\$/)
      expect(verifyPassword('password1', row?.password_hash)).toBe(true)
      expect(verifyPassword('password2', row?.password_hash)).toBe(false)
      await store.touchLastLogin('alpha')
      const [account] = await store.listUsers()
      expect(account?.username).toBe('alpha')
      expect(account?.last_login_at).not.toBeNull()
      expect(await store.setStatus('alpha', 'rejected')).toEqual({ ok: true, changed: 1 })
      expect(await store.remove('alpha')).toBe(1)
      expect(readFileSync(join(dir, 'accounts.sqlite')).byteLength).toBeGreaterThan(0)
      expect(statSync(join(dir, 'accounts.sqlite')).mode & 0o777).toBe(0o600)
    } finally {
      store.close()
    }
  })
})

describe('session and admission helpers', () => {
  it('keeps sessions by token and drops them', () => {
    const dir = home()
    const path = join(dir, 'sessions.json')
    const store = new SessionStore(3600, path)
    const token = store.issue('alpha')
    expect(store.get(token)?.user).toBe('alpha')
    const reloaded = new SessionStore(3600, path)
    expect(reloaded.get(token)?.user).toBe('alpha')
    store.drop(token)
    expect(reloaded.get(token)?.user).toBe('alpha')
    expect(new SessionStore(3600, path).get(token)).toBeUndefined()
  })

  it('limits repeated failures per peer', () => {
    const limiter = new LoginLimiter(60_000, 2)
    expect(limiter.allow('a')).toBe(true)
    limiter.fail('a')
    limiter.fail('a')
    expect(limiter.allow('a')).toBe(false)
    expect(limiter.allow('b')).toBe(true)
  })

  it('parses CIDRs and usernames', () => {
    expect(parseCidr('10.1.2.3').spec).toBe('10.1.2.3/32')
    expect(() => parseCidr('10.1.2.3/40')).toThrow(/bad prefix length/)
    expect(isIpv4('172.19.1.100')).toBe(true)
    expect(ipv4InCidrs('172.19.1.100', parseCidrList(['172.16.0.0/12']))).toBe(true)
    expect(isUsername('wyh')).toBe(true)
    expect(isUsername('a')).toBe(false)
    expect(isUsername('wyh$')).toBe(false)
  })
})
