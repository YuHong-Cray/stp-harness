/**
 * The download route: one file's own bytes, one directory's archive, and the
 * gates both of them answer to.
 *
 * A real local backend answers everything a filesystem can say for itself — a
 * link that leaves the workspace, a directory whose contents cross the cap, a
 * file larger than one read. A stub filesystem answers what only a stub can: a
 * size the backend does not report, a read that fails halfway through, a
 * consumer that stops reading.
 */
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import {
  FsError,
  FsTargetKey,
  FsVersion,
  type FileSystem,
  type FsDirEntry,
  type FsInfo,
  type FsTarget,
} from '@deepseek-ai/dsh-fs'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { workspaceDownloadResponse, type WorkspaceDownloadConfig, type WorkspaceDownloadDeps } from '../src/download.ts'
import { WORKSPACE_DOWNLOAD_PATH } from '../src/routes.ts'
import { openWorkspace, type Harness } from './harness.ts'

const SESSION = SessionId('s-download')
const bytesOf = async (response: Response): Promise<Uint8Array> => new Uint8Array(await response.arrayBuffer())
const textOf = async (response: Response): Promise<string> => new TextDecoder().decode(await bytesOf(response))

/** One mounted route: the harness workspace, and the handler the service registered. */
interface Route {
  readonly workspace: string
  readonly outside: string
  readonly registrations: readonly { path: string; methods: readonly string[] }[]
  /** Ask for one path in this workspace. */
  call(path: string, init?: RequestInit): Promise<Response>
  /** Ask with a whole URL, for the requests that are missing a parameter. */
  raw(url: string, init?: RequestInit): Promise<Response>
  dispose(): Promise<void>
}

/**
 * Mount the file service against a fake connection that hands back the handler
 * it was given, so the route is reached exactly as the connection would reach
 * it — one authenticated `Request` in, one `Response` out.
 * @param prefix - temp directory name for this suite.
 * @param caps - download caps to mount with, overriding the harness defaults.
 * @param cold - resolve the Session from disk instead of from a live Session.
 * @returns the mounted route; dispose it in `afterEach`.
 */
async function mount(prefix: string, caps: Partial<WorkspaceDownloadConfig> = {}, cold = false): Promise<Route> {
  const harness: Harness = await openWorkspace(prefix)
  const registrations: { path: string; methods: readonly string[] }[] = []
  let handler: ((request: Request) => Promise<Response>) | undefined
  harness.ctx.provide('connection', {
    fetch: {
      register: (route: { path: string; methods: readonly string[]; fetch: (request: Request) => Promise<Response> }) => {
        registrations.push({ path: route.path, methods: route.methods })
        handler = route.fetch
        return () => {
          handler = undefined
        }
      },
    },
  } as never)
  if (cold) {
    harness.ctx.provide('sessionPersistence', {
      stat: async (id: SessionId) => (id === SESSION ? { header: { cwd: harness.workspace } } : undefined),
    } as never)
  } else {
    harness.ctx.provide('sessions', {
      get: (id: SessionId) => (id === SESSION ? { header: { cwd: harness.workspace } } : undefined),
    } as never)
  }
  harness.endpoint(caps)
  // The route is mounted by a fiber that waits for the connection service, so
  // it lands a scheduling step after the service is constructed by hand here;
  // a Host built through the loader awaits that step inside the plugin's setup.
  await new Promise(resolve => setTimeout(resolve, 0))
  const raw = (url: string, init?: RequestInit): Promise<Response> => {
    if (handler === undefined) throw new Error('the download route was not registered')
    return handler(new Request(url, init))
  }
  return {
    workspace: harness.workspace,
    outside: harness.outside,
    registrations,
    call: (path, init) => raw(
      `http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?sessionId=${SESSION}&path=${encodeURIComponent(path)}`,
      init,
    ),
    raw,
    dispose: () => harness.dispose(),
  }
}

/**
 * The `Content-Disposition` a saved entry is expected to carry.
 * @param name - the name the browser should offer when saving.
 * @returns the header value.
 */
function disposition(name: string): string {
  return `attachment; filename*=UTF-8''${name}`
}

describe('workspace download route', () => {
  let route: Route | undefined
  afterEach(async () => {
    await route?.dispose()
  })

  it('serves one file under its own name and nothing the browser should keep', async () => {
    route = await mount('dsh-ws-download-file-')
    const file = join(route.workspace, 'hello.txt')
    await writeFile(file, 'hello world')
    const response = await route.call(file)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(response.headers.get('content-length')).toBe('11')
    expect(response.headers.get('content-disposition')).toBe(disposition('hello.txt'))
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await textOf(response)).toBe('hello world')
  })

  it('reads a file larger than one range in order', async () => {
    route = await mount('dsh-ws-download-large-')
    const file = join(route.workspace, 'big.bin')
    const content = new Uint8Array(300 * 1024).map((_, index) => index % 251)
    await writeFile(file, content)
    expect(await bytesOf(await route.call(file))).toEqual(content)
  })

  it('answers HEAD with the same headers and no body', async () => {
    route = await mount('dsh-ws-download-head-')
    const file = join(route.workspace, 'head.txt')
    await writeFile(file, 'head')
    const head = await route.call(file, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('4')
    expect(head.headers.get('content-disposition')).toBe(disposition('head.txt'))
    expect(head.body).toBeNull()
  })

  it('packs one directory under a folder of its own name', async () => {
    route = await mount('dsh-ws-download-dir-')
    const dir = join(route.workspace, 'app')
    await mkdir(join(dir, 'src', 'deep'), { recursive: true })
    await writeFile(join(dir, 'README.md'), 'root')
    await writeFile(join(dir, 'src', 'index.ts'), 'index')
    await writeFile(join(dir, 'src', 'deep', 'note.txt'), 'note')
    const response = await route.call(dir)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition')).toBe(disposition('app.zip'))
    const entries = unzipSync(await bytesOf(response))
    expect(Object.keys(entries).sort()).toEqual(['app/README.md', 'app/src/deep/note.txt', 'app/src/index.ts'])
    expect(new TextDecoder().decode(entries['app/src/deep/note.txt'])).toBe('note')
  })

  it('compresses an entry larger than one read while reading it', async () => {
    route = await mount('dsh-ws-download-big-entry-')
    const dir = join(route.workspace, 'bulk')
    await mkdir(dir, { recursive: true })
    const content = new Uint8Array(300 * 1024).map((_, index) => (index * 7 + (index >> 8)) % 251)
    await writeFile(join(dir, 'data.bin'), content)
    const entries = unzipSync(await bytesOf(await route.call(dir)))
    expect(entries['bulk/data.bin']).toEqual(content)
  })

  it('answers HEAD of a directory with the archive headers and no body', async () => {
    route = await mount('dsh-ws-download-dir-head-')
    const dir = join(route.workspace, 'box')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'one.txt'), 'one')
    const head = await route.call(dir, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/zip')
    expect(head.body).toBeNull()
  })

  it('refuses a link out of the workspace and leaves it out of the archive', async () => {
    route = await mount('dsh-ws-download-link-')
    const dir = join(route.workspace, 'box')
    await mkdir(dir, { recursive: true })
    await writeFile(join(route.outside, 'secret.txt'), 'secret')
    await writeFile(join(dir, 'kept.txt'), 'kept')
    await symlink(join(route.outside, 'secret.txt'), join(dir, 'escape.txt'))
    expect((await route.call(join(dir, 'escape.txt'))).status).toBe(403)
    const entries = unzipSync(await bytesOf(await route.call(dir)))
    expect(Object.keys(entries)).toEqual(['box/kept.txt'])
  })

  it('refuses a path that is not inside the workspace', async () => {
    route = await mount('dsh-ws-download-outside-')
    await writeFile(join(route.outside, 'secret.txt'), 'secret')
    const response = await route.call(join(route.outside, 'secret.txt'))
    expect(response.status).toBe(403)
    expect(await textOf(response)).toContain('outside the workspace')
    expect((await route.call(join(route.outside, 'secret.txt'), { method: 'HEAD' })).body).toBeNull()
  })

  it('refuses an entry that is not there and a session that is not there', async () => {
    route = await mount('dsh-ws-download-missing-')
    expect((await route.call(join(route.workspace, 'gone.txt'))).status).toBe(404)
    const unknown = await route.raw(`http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?sessionId=s-other&path=x`)
    expect(unknown.status).toBe(404)
    expect(await textOf(unknown)).toContain('s-other')
  })

  it('refuses a request with no session or no path', async () => {
    route = await mount('dsh-ws-download-params-')
    const noSession = await route.raw(`http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?path=x`)
    expect(noSession.status).toBe(400)
    expect(await textOf(noSession)).toBe('sessionId is required')
    expect((await route.raw(`http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?sessionId=${SESSION}`)).status).toBe(400)
    expect((await route.raw(`http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?sessionId=&path=x`)).status).toBe(400)
    expect((await route.raw(`http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?sessionId=${SESSION}&path=`)).status).toBe(400)
  })

  it('refuses a file over the cap before any byte of it is sent', async () => {
    route = await mount('dsh-ws-download-cap-', { maxDownloadBytes: 4 })
    const file = join(route.workspace, 'long.txt')
    await writeFile(file, 'hello world')
    const response = await route.call(file)
    expect(response.status).toBe(413)
    expect(await textOf(response)).toContain('byte cap')
    expect((await route.call(file, { method: 'HEAD' })).status).toBe(413)
  })

  it('refuses a directory whose contents are over the cap', async () => {
    route = await mount('dsh-ws-download-archive-cap-', { maxDownloadBytes: 8 })
    const dir = join(route.workspace, 'wide')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'one.txt'), 'one-one')
    await writeFile(join(dir, 'two.txt'), 'two-two')
    const response = await route.call(dir)
    expect(response.status).toBe(413)
    expect(await textOf(response)).toContain('archive exceeds')
  })

  it('refuses a directory holding more files than the entry cap', async () => {
    route = await mount('dsh-ws-download-entries-', { maxArchiveEntries: 1 })
    const dir = join(route.workspace, 'many')
    await mkdir(join(dir, 'deeper'), { recursive: true })
    await writeFile(join(dir, 'one.txt'), 'one')
    await writeFile(join(dir, 'deeper', 'two.txt'), 'two')
    const response = await route.call(dir)
    expect(response.status).toBe(413)
    expect(await textOf(response)).toContain('more than 1 files')
  })

  it('resolves a closed session from its stored header', async () => {
    route = await mount('dsh-ws-download-cold-', {}, true)
    const file = join(route.workspace, 'cold.txt')
    await writeFile(file, 'cold')
    expect(await textOf(await route.call(file))).toBe('cold')
  })

  it('registers the absolute path for GET and HEAD only', async () => {
    route = await mount('dsh-ws-download-register-')
    expect(route.registrations).toEqual([{ path: '/api/workspace.download', methods: ['GET', 'HEAD'] }])
    expect(WORKSPACE_DOWNLOAD_PATH).toBe('/api/workspace.download')
  })
})

/** What a stub filesystem answers, per method. */
interface StubAnswers {
  readonly stat?: (target: FsTarget) => FsInfo | undefined
  readonly listDir?: (target: FsTarget) => FsDirEntry[]
  readonly read?: (offset: number, signal: AbortSignal) => Uint8Array | Promise<Uint8Array>
  readonly contains?: boolean
  readonly throwOn?: 'resolve' | 'stat' | 'listDir' | 'read'
  readonly error?: unknown
}

/**
 * A filesystem that answers only what the download route asks, so the answers a
 * real disk cannot give — no size, a failing read, a listing of a fifo — are
 * still tested.
 * @param answers - the per-method answers, and where to fail.
 * @returns the deps to call with, plus what the reads recorded.
 */
function stub(answers: StubAnswers = {}): {
  deps: WorkspaceDownloadDeps
  offsets: number[]
  signals: AbortSignal[]
} {
  const offsets: number[] = []
  const signals: AbortSignal[] = []
  const fail = (): never => {
    throw answers.error
  }
  const fs: Partial<FileSystem> = {
    resolve: async (path: string) => {
      if (answers.throwOn === 'resolve') fail()
      return { targetKey: FsTargetKey(path), displayPath: path }
    },
    contains: () => answers.contains ?? true,
    stat: async (target: FsTarget) => {
      if (answers.throwOn === 'stat') fail()
      return answers.stat?.(target)
    },
    listDir: async (target: FsTarget) => {
      if (answers.throwOn === 'listDir') fail()
      return answers.listDir?.(target) ?? []
    },
    readByteRange: async (_target: FsTarget, range: { offset: number; length: number }, signal?: AbortSignal) => {
      if (answers.throwOn === 'read') fail()
      offsets.push(range.offset)
      if (signal !== undefined) signals.push(signal)
      return answers.read?.(range.offset, signal ?? new AbortController().signal) ?? new Uint8Array()
    },
  }
  return {
    deps: { fs: fs as FileSystem, scope: async () => ({ sessionId: SESSION, workspaceRoot: '/work' }) },
    offsets,
    signals,
  }
}

const CAPS: WorkspaceDownloadConfig = { maxDownloadBytes: 1024, maxArchiveEntries: 10 }
const info = (type: FsInfo['type'], size?: number): FsInfo => ({
  version: FsVersion('v1'),
  type,
  ...size === undefined ? {} : { size },
})
const entry = (name: string, type: FsDirEntry['type'], size?: number): FsDirEntry => ({
  name,
  type,
  target: { targetKey: FsTargetKey(`/work/${name}`), displayPath: `/work/${name}` },
  ...size === undefined ? {} : { size },
})

/** Ask the handler for one path with a stub filesystem behind it. */
function ask(deps: WorkspaceDownloadDeps, path: string, init?: RequestInit): Promise<Response> {
  return workspaceDownloadResponse(
    deps,
    CAPS,
    new Request(`http://127.0.0.1${WORKSPACE_DOWNLOAD_PATH}?sessionId=${SESSION}&path=${encodeURIComponent(path)}`, init),
  )
}

/** Await a response expected to fail partway across the wire. */
async function rejectionOf(response: Promise<Response>): Promise<unknown> {
  try {
    await bytesOf(await response)
  } catch (error: unknown) {
    return error
  }
  throw new Error('expected the body to fail')
}

describe('workspace download handler', () => {
  it('refuses an entry that is neither a file nor a directory', async () => {
    const { deps } = stub({ stat: () => info('other') })
    const response = await ask(deps, '/work/pipe')
    expect(response.status).toBe(415)
    expect(await textOf(response)).toBe('"/work/pipe" is a other')
  })

  it('leaves out anything in a directory that has no bytes to read', async () => {
    const { deps } = stub({
      stat: () => info('directory'),
      listDir: () => [entry('fifo', 'other'), entry('link', 'other'), entry('empty.txt', 'file')],
      read: () => new Uint8Array(),
    })
    const response = await ask(deps, '/work/mixed')
    const entries = unzipSync(await bytesOf(response))
    expect(Object.keys(entries)).toEqual(['mixed/empty.txt'])
  })

  it('streams a file whose size the backend does not report, to the first empty read', async () => {
    const { deps, offsets } = stub({
      stat: () => info('file'),
      read: offset => (offset === 0 ? new Uint8Array([1, 2, 3, 4]) : new Uint8Array()),
    })
    const response = await ask(deps, '/work/unknown')
    expect(response.headers.get('content-length')).toBeNull()
    expect(await bytesOf(response)).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(offsets).toEqual([0, 4])
  })

  it('stops a file of unknown size at the cap instead of streaming past it', async () => {
    const { deps } = stub({ stat: () => info('file'), read: () => new Uint8Array(600) })
    const failure = await rejectionOf(ask(deps, '/work/growing'))
    expect(String(failure)).toContain('exceeds the 1024 byte cap')
  })

  it('fails an archive rather than ship one whose entry cannot be read', async () => {
    const { deps } = stub({
      stat: () => info('directory'),
      listDir: () => [entry('gone.txt', 'file', 4)],
      throwOn: 'read',
      error: new FsError('cannot read', 'FS_IO_ERROR'),
    })
    const failure = await rejectionOf(ask(deps, '/work/broken'))
    expect(failure).toBeInstanceOf(FsError)
  })

  it('fails an archive as an error when the filesystem throws something else', async () => {
    const { deps } = stub({
      stat: () => info('directory'),
      listDir: () => [entry('gone.txt', 'file', 4)],
      throwOn: 'read',
      error: 'disk went away',
    })
    const failure = await rejectionOf(ask(deps, '/work/broken'))
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('disk went away')
  })

  it('stops reading the moment the browser stops listening', async () => {
    let releaseRead: (() => void) | undefined
    const { deps, signals } = stub({
      stat: () => info('file'),
      read: offset => offset === 0
        ? new Uint8Array(4)
        : new Promise<Uint8Array>((resolve) => {
          releaseRead = () => {
            resolve(new Uint8Array(4))
          }
        }),
    })
    const response = await ask(deps, '/work/slow')
    await response.body?.cancel(new Error('walked away'))
    releaseRead?.()
    expect(signals[0]?.aborted).toBe(true)
    expect((signals[0]?.reason as Error).message).toBe('walked away')
  })

  it('names a cancellation the browser gave no reason for', async () => {
    let releaseRead: (() => void) | undefined
    const { deps, signals } = stub({
      stat: () => info('file'),
      read: offset => offset === 0
        ? new Uint8Array(4)
        : new Promise<Uint8Array>((resolve) => {
          releaseRead = () => {
            resolve(new Uint8Array(4))
          }
        }),
    })
    const response = await ask(deps, '/work/slow')
    await response.body?.cancel()
    releaseRead?.()
    expect((signals[0]?.reason as Error).message).toBe('workspace download cancelled')
  })

  it('answers a filesystem refusal with the status its code names', async () => {
    const refused = await ask(stub({ throwOn: 'stat', error: new FsError('too big', 'FS_TOO_LARGE') }).deps, '/work/x')
    expect(refused.status).toBe(413)
    expect(await textOf(refused)).toBe('too big')
    const unnamed = await ask(stub({ throwOn: 'resolve', error: { code: 'FS_IO_ERROR' } }).deps, '/work/x')
    expect(unnamed.status).toBe(500)
    const denied = await ask(stub({ stat: () => info('directory'), throwOn: 'listDir', error: { code: 'FS_PERMISSION_DENIED' } }).deps, '/work/dir')
    expect(denied.status).toBe(403)
  })

  it('leaves a failure that is not a filesystem refusal to the connection', async () => {
    await expect(ask(stub({ throwOn: 'resolve', error: new TypeError('backend bug') }).deps, '/work/x')).rejects.toBeInstanceOf(TypeError)
    await expect(ask(stub({ throwOn: 'stat', error: 'boom' }).deps, '/work/x')).rejects.toBe('boom')
    await expect(ask(stub({ throwOn: 'stat', error: null }).deps, '/work/x')).rejects.toBeNull()
  })

  it('names the download after the last path segment, whatever the path looks like', async () => {
    const named = await ask(stub({ stat: () => info('file'), read: () => new Uint8Array() }).deps, '/work/src/app.ts')
    expect(named.headers.get('content-disposition')).toBe(disposition('app.ts'))
    const windows = await ask(stub({ stat: () => info('file'), read: () => new Uint8Array() }).deps, 'C:\\work\\app.ts')
    expect(windows.headers.get('content-disposition')).toBe(disposition('app.ts'))
    const control = await ask(stub({ stat: () => info('file'), read: () => new Uint8Array() }).deps, '/work/app\t.ts')
    expect(control.headers.get('content-disposition')).toBe(disposition('app.ts'))
    const root = await ask(stub({ stat: () => info('directory'), listDir: () => [] }).deps, '.')
    expect(root.headers.get('content-disposition')).toBe(disposition('download.zip'))
  })

  it('spells every name in the one form browsers read back', async () => {
    const response = await ask(
      stub({ stat: () => info('file'), read: () => new Uint8Array() }).deps,
      '/work/aZ0!#$%&+\'-^_`|~.中文.txt',
    )
    // RFC 5987 keeps `attr-char` as itself and percent-encodes the rest, so a
    // name in any language arrives exactly as the tree shows it.
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename*=UTF-8\'\'aZ0!#$%25&+%27-^_`|~.%E4%B8%AD%E6%96%87.txt',
    )
  })
})
