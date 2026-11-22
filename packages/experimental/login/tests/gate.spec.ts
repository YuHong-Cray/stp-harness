/**
 * REAL-composition coverage: a test-only cordis.yml booted through the vendored
 * Loader mounts the webserver and this gate over it, and the assertions observe
 * the HTTP surface — first-run deployment, administrator bootstrap, the login
 * redirect, and the fallback that serves the app when the login cannot work.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Login from '../src/index.ts'
import { handoffTarget, instanceAuthority } from '../src/index.ts'
import { innerCookieName, mintHandoffToken } from '../src/inner.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A deployment with no config yet: the gate deploys its own store. */
async function boot(home: string, secret?: string): Promise<Context> {
  mkdirSync(home, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'dsh-login-'))
  roots.push(root)
  const configPath = join(root, 'cordis.yml')
  writeFileSync(configPath, [
    "- name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    '',
  ].join('\n'))
  // Modules are served by this test's table, so each row imports exactly the
  // package build under test; the runtime loader answers in-memory trees from
  // the repository instead, which cannot mount a package added to this checkout.
  const modules = new Map<string, unknown>([['@deepseek-ai/dsh-host-webserver', WebServer]])
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      const module = modules.get(specifier)
      if (module === undefined) throw new Error(`unexpected import ${specifier}`)
      return module
    },
    register() {},
    load() { throw new Error('the test loader serves modules from its table only') },
    resolveSync() { throw new Error('the test loader serves modules from its table only') },
    getOrCreateModuleJob() { throw new Error('the test loader serves modules from its table only') },
    get loadCache() { return new Map() },
  } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  // The webserver provides the gate's two services before it binds; the gate
  // row itself mounts directly over it.
  ctx.provide('credentials', {
    readRecord: async () => (secret === undefined ? undefined : { kind: 'grant', payload: { version: 1, secret } }),
    readRecordSync: () => undefined,
  })
  const fiber = ctx.plugin(Login)
  await ctx.loader.await()
  for (let i = 0; i < 50 && ctx.webServer.port === undefined; i += 1) await new Promise(resolve => setTimeout(resolve, 100))
  await fiber
  return ctx
}

/** Wait until the gate's own routes answer. */
async function waitFor(port: number, path: string): Promise<Response> {
  const deadline = Date.now() + 10_000
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, { redirect: 'manual' })
      return response
    } catch (error) {
      if (Date.now() > deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

describe('login gate deployment', () => {
  it('deploys a local account store on first run and asks for the administrator', { timeout: 60_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-login-home-'))
    roots.push(home)
    process.env['DSH_HOME'] = home
    const ctx = await boot(home)
    try {
      const port = ctx.webServer.port
      expect(port).toBeTypeOf('number')
      expect(ctx.webServer.httpServer()).toBeDefined()
      // The default config and the SQLite store were written by the gate.
      const config = JSON.parse(readFileSync(join(home, 'dsh-login.json'), 'utf8')) as { adminUsers?: unknown }
      expect(Array.isArray(config.adminUsers)).toBe(true)
      expect(readFileSync(join(home, 'dsh-login-accounts.sqlite')).byteLength).toBeGreaterThan(0)

      const page = await waitFor(port ?? 0, '/dsh-login/login')
      expect(page.status).toBe(200)
      const body = await page.text()
      expect(body).toContain('首次启动')
      expect(body).toContain('data-tab="register"')

      // An unauthenticated page request is redirected to the gate.
      const redirected = await waitFor(port ?? 0, '/')
      expect(redirected.status).toBe(302)
      expect(redirected.headers.get('location')).toContain('/dsh-login/login')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('falls back to serving the app when the account store is unreachable', { timeout: 60_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-login-home-'))
    roots.push(home)
    process.env['DSH_HOME'] = home
    // A MySQL deployment with no server: the store cannot open, so the
    // administrator login cannot work.
    writeFileSync(join(home, 'dsh-login.json'), JSON.stringify({
      db: { driver: 'mysql', host: '127.0.0.1', port: 1, user: 'nobody', password: '', database: 'none', table: 'dsh_login' },
      adminUsers: ['root-admin'],
    }))
    const ctx = await boot(home)
    try {
      const port = ctx.webServer.port ?? 0
      const health = await waitFor(port, '/dsh-login/health')
      const status = await health.json() as { fallback?: boolean; db?: string }
      expect(status.db).toBe('down')
      expect(status.fallback).toBe(true)
      // The app is served without the gate: the index is reachable.
      const index = await waitFor(port, '/')
      expect(index.status).not.toBe(302)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('instance handoff', () => {
  it('targets the address the instances bind for a relative return path', () => {
    // The hub and every per-user instance share one address. Building the
    // target from the request's Host header, or from a fresh LAN probe, sends
    // the browser to a port where the instance is not listening — the login
    // dead end this pins.
    const authority = instanceAuthority('127.0.0.1', 3113)
    expect(handoffTarget(authority, '/')).toBe('http://127.0.0.1:3113/')
    expect(handoffTarget(authority, '/settings?tab=models')).toBe('http://127.0.0.1:3113/settings?tab=models')
    expect(handoffTarget(authority, '')).toBe('http://127.0.0.1:3113/')
  })

  it('keeps an absolute return path on its own origin and drops a stale handoff', () => {
    const authority = instanceAuthority('127.0.0.1', 3113)
    expect(handoffTarget(authority, 'http://127.0.0.1:3113/chat?handoff=old')).toBe('http://127.0.0.1:3113/chat')
    expect(handoffTarget(authority, 'https://dsh.example/session')).toBe('https://dsh.example/session')
  })
})

describe('instance gate', () => {
  it('accepts a hub handoff and keeps the visitor signed in', { timeout: 60_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-login-home-'))
    roots.push(home)
    process.env['DSH_HOME'] = home
    const secret = Buffer.alloc(32, 7).toString('base64url')
    // An instance-mode deployment: no store, and the hub's handoff is the only
    // credential. Without the signing secret every token is rejected and the
    // visitor loops back to the hub login page.
    writeFileSync(join(home, 'dsh-login.json'), JSON.stringify({
      instance: true, port: 0, hubBase: 'http://127.0.0.1:3080/', handoffTtlSec: 600,
    }))
    const ctx = await boot(home, secret)
    try {
      const port = ctx.webServer.port ?? 0
      const authority = `127.0.0.1:${String(port)}`
      const handoff = mintHandoffToken(Buffer.from(secret, 'base64url'), authority, 600)
      const response = await waitFor(port, `/?handoff=${encodeURIComponent(handoff.value)}`)
      expect(response.status).toBe(303)
      const cookie = response.headers.getSetCookie().join(';')
      expect(cookie).toContain(innerCookieName(authority))
      // The issued cookie now passes the gate on its own.
      const page = await fetch(`http://127.0.0.1:${String(port)}/`, {
        redirect: 'manual', headers: { cookie: cookie.split(';')[0] ?? '' },
      })
      expect(page.status).not.toBe(303)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('admission helpers', () => {
  it('accepts a CIDR list that covers private space', async () => {
    const { parseCidrList, ipv4InCidrs } = await import('../src/cidr.ts')
    const cidrs = parseCidrList(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'])
    expect(ipv4InCidrs('172.19.1.100', cidrs)).toBe(true)
    expect(ipv4InCidrs('8.8.8.8', cidrs)).toBe(false)
  })
})
