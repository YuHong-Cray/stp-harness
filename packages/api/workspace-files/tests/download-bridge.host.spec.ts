/**
 * The download route as a browser reaches it: through the `/api` HTTP bridge,
 * where a streamed body, a `HEAD`, and a saved name must survive the
 * node:http response. The unit suite hands the handler a `Request`; this one
 * hands it a socket, so a route that is registered but unwritable over the
 * carrier — or a body the bridge cannot stream — fails here and nowhere else.
 */
import { createServer, type Server } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import SessionStore from '@deepseek-ai/dsh-session'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection/src/rpc-host.ts'
import type { BrowserAuth } from '@deepseek-ai/dsh-client-connection/src/browser-auth.ts'
import { bridge } from '@deepseek-ai/dsh-client-connection/src/http-bridge.ts'
import WorkspaceFiles from '../src/index.ts'
import { WORKSPACE_DOWNLOAD_PATH } from '../src/routes.ts'
import { openWorkspace, type Harness } from './harness.ts'

let harness: Harness
let server: Server
let origin: string

beforeEach(async () => {
  harness = await openWorkspace('dsh-ws-download-bridge-')
  const ctx = harness.ctx
  await ctx.plugin(SessionStore)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(TypertGateway)
  // The web bundle loads the file service well before the connection plugin, so
  // this is the order that has to work: the route is mounted when the
  // connection service arrives, not when the file service is constructed.
  await ctx.plugin(WorkspaceFiles, {
    maxBytes: 1024 * 1024, maxFileBytes: 1024 * 1024, maxLines: 100, maxEntries: 100,
    maxDownloadBytes: 4 * 1024 * 1024, maxArchiveEntries: 100,
  })
  await ctx.plugin((scope) => {
    new HostConnectionService(scope, [], {} as BrowserAuth)
  })
  ctx.sessions.create(harness.scope.sessionId, { meta: { cwd: harness.workspace, origin: 'subagent' } })
  const handler = (ctx.get('connection') as HostConnectionService).createSharedFetchHandler('/api')
  server = createServer((req, res) => {
    void bridge(req, res, handler)
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
})

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve()
    })
  })
  await harness.ctx.fiber.dispose()
  await harness.dispose()
})

/**
 * Ask the mounted route for one path over a real socket.
 * @param path - the workspace path to save, absolute as the tree names it.
 * @param init - the request to send, for the `HEAD` case.
 * @returns the response the browser would receive.
 */
async function download(path: string, init?: RequestInit): Promise<Response> {
  return await fetch(
    `${origin}${WORKSPACE_DOWNLOAD_PATH}?sessionId=${harness.scope.sessionId}&path=${encodeURIComponent(path)}`,
    init,
  )
}

/** The save name a browser is told to use, spelled the way the route spells it. */
const attachment = (name: string): string => `attachment; filename*=UTF-8''${name}`

it('streams one file over the bridge with the name the browser saves under', async () => {
  await writeFile(join(harness.workspace, 'hello.txt'), 'hello bridge')
  const response = await download(join(harness.workspace, 'hello.txt'))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/octet-stream')
  expect(response.headers.get('content-disposition')).toBe(attachment('hello.txt'))
  expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('hello bridge')
})

it('streams a directory as a ZIP the browser can unpack', async () => {
  await mkdir(join(harness.workspace, 'app', 'src', 'deep'), { recursive: true })
  await writeFile(join(harness.workspace, 'app', 'README.md'), 'readme')
  await writeFile(join(harness.workspace, 'app', 'src', 'deep', 'note.txt'), 'note')
  const response = await download(join(harness.workspace, 'app'))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/zip')
  expect(response.headers.get('content-disposition')).toBe(attachment('app.zip'))
  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()))
  expect(Object.keys(entries).sort()).toEqual(['app/README.md', 'app/src/deep/note.txt'])
  expect(new TextDecoder().decode(entries['app/README.md'])).toBe('readme')
})

it('answers HEAD over the bridge with the save headers and no body', async () => {
  await writeFile(join(harness.workspace, 'head.txt'), 'head')
  const response = await download(join(harness.workspace, 'head.txt'), { method: 'HEAD' })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-disposition')).toBe(attachment('head.txt'))
  expect(new Uint8Array(await response.arrayBuffer())).toHaveLength(0)
})

it('refuses a path outside the workspace over the bridge, not with a download', async () => {
  const response = await download('/etc/passwd')
  expect(response.status).toBe(403)
  expect(response.headers.get('content-disposition')).toBeNull()
})
