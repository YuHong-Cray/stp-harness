/**
 * Authenticated GET/HEAD `/api/workspace.download`: one workspace file as its
 * own bytes, one workspace directory as a ZIP archive.
 *
 * Both directions stay inside the Session's workspace. A Remote file read
 * follows the composed filesystem's own read authority because a preview is
 * asked for by a path the reader already sees; this route answers a click in
 * the workspace tree, and a download that followed a path out of that tree —
 * or out through a symlink inside it — would turn the sidebar into a reader for
 * the whole machine. The connection service authenticates the request before
 * this handler runs.
 *
 * Nothing here is held whole in memory: a file is streamed in byte ranges and
 * an archive is compressed entry by entry, one generator step per stream pull,
 * so the configured caps bound what one download costs rather than how large a
 * response the Host is willing to assemble. The archive's entry list is the one
 * collected up front, which is what lets a directory that is too big be
 * refused with a status instead of truncated halfway across the wire.
 * @module @deepseek-ai/dsh-api-workspace-files/download
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Zip, ZipDeflate } from 'fflate'
import { WORKSPACE_DOWNLOAD_PATH } from './routes.ts'
import { resolveWorkspaceFileScope } from './scope.ts'
import type { WorkspaceFileScope } from './index.ts'

/** Bytes read from disk and handed to the response queue in one step. */
const CHUNK_BYTES = 256 * 1024

/** Queue the response may hold ahead of the consumer, in bytes. */
const RESPONSE_HIGH_WATER_BYTES = 512 * 1024

/** Deflate level for archive entries: the default trade, with no per-deployment caller. */
const ZIP_COMPRESSION_LEVEL = 6

/** An entry with no more bytes to give. */
const EMPTY_CHUNK = new Uint8Array(0)

/** Every response carries these: a download is private to its session and never a cacheable artifact. */
const BASE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}

/** Filesystem refusal codes that name an answer the browser can act on. */
const FS_STATUS: Readonly<Record<string, number>> = {
  FS_NOT_FOUND: 404,
  FS_NOT_DIRECTORY: 404,
  FS_NOT_REGULAR_FILE: 415,
  FS_PERMISSION_DENIED: 403,
  FS_SANDBOX_DENIED: 403,
  FS_TOO_LARGE: 413,
}

/** What the route reads through: the composed filesystem, and the Session's workspace root. */
export interface WorkspaceDownloadDeps {
  /** Filesystem the download is read from. */
  readonly fs: FileSystem
  /** Resolve a Session id to its scope; `undefined` when no such Session is known. */
  readonly scope: (sessionId: SessionId) => Promise<WorkspaceFileScope | undefined>
}

/** Deployment caps on one download response. */
export interface WorkspaceDownloadConfig {
  /**
   * Inclusive cap on the workspace bytes one response may carry: a file's own
   * size, or the uncompressed total of an archive.
   *
   * Streaming means a large response costs time rather than memory, so this
   * sits far above the read caps a preview answers to; it exists so one click
   * cannot put an unbounded amount of the machine on the wire.
   */
  readonly maxDownloadBytes: number
  /** Cap on the files one directory archive may carry. */
  readonly maxArchiveEntries: number
}

/** A download refused by a configured cap, carrying the status to answer with. */
class DownloadRefusal extends Error {
  /**
   * @param status - HTTP status this refusal answers with.
   * @param message - why the download was refused.
   */
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * The name a download is saved under: the entry's own basename.
 *
 * Control characters go, so a name cannot break the header carrying it; a path
 * that is only separators, or a dot-pair, saves under a neutral name.
 * @param path - the requested path, as the tree lists it.
 * @returns a single-file name safe to put in a header.
 */
function downloadName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/u, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = trimmed.slice(separator + 1).replace(/[\u0000-\u001f\u007f]/gu, '')
  return base.length === 0 || base === '.' || base === '..' ? 'download' : base
}

/**
 * Percent-encode one header value the way RFC 5987 spells a non-ASCII filename,
 * so a workspace holding any language's names still downloads with the name the
 * row shows.
 * @param value - the name to encode.
 * @returns the `attr-char`-only form of its UTF-8 bytes.
 */
function extendedValue(value: string): string {
  const bytes = new TextEncoder().encode(value)
  const parts: string[] = []
  for (const byte of bytes) {
    const literal = (byte >= 0x30 && byte <= 0x39)
      || (byte >= 0x41 && byte <= 0x5a)
      || (byte >= 0x61 && byte <= 0x7a)
      || byte === 0x21 || byte === 0x23 || byte === 0x24 || byte === 0x26 || byte === 0x2b
      || byte === 0x2d || byte === 0x2e || byte === 0x5e || byte === 0x5f || byte === 0x60
      || byte === 0x7c || byte === 0x7e
    parts.push(literal ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)
  }
  return parts.join('')
}

/** Ask the browser to save rather than display, under the entry's own name. */
function attachment(name: string): string {
  return `attachment; filename*=UTF-8''${extendedValue(name)}`
}

/** One answer, with no body for a HEAD asking only whether the download would work. */
function refusal(request: Request, status: number, text: string): Response {
  return new Response(request.method === 'HEAD' ? null : text, { status, headers: BASE_HEADERS })
}

/**
 * The status a filesystem refusal answers with, read from its code alone: the
 * error class belongs to whichever `dsh-fs` instance the provider loaded, so no
 * class identity is shared across the package boundary.
 * @param error - whatever the filesystem threw.
 * @returns the status, or `undefined` when the throw is not a filesystem refusal.
 */
function statusOfFsFailure(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return FS_STATUS[String(error.code)] ?? 500
}

/**
 * Read one file in byte ranges, stopping at its known size or at the first
 * short read.
 *
 * The range asked for is one byte wider than the cap leaves room for, so a file
 * whose size the backend does not report is still caught crossing the cap
 * rather than streamed past it.
 * @param fs - filesystem to read through.
 * @param target - the file to read.
 * @param size - its size at the preceding stat, when the backend reports one.
 * @param cap - inclusive byte cap on the whole file.
 * @param signal - cancellation of the response this is streamed for.
 * @yields each chunk of the file, in order.
 */
async function* fileChunks(
  fs: FileSystem,
  target: FsTarget,
  size: number | undefined,
  cap: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  let offset = 0
  while (size === undefined || offset < size) {
    signal.throwIfAborted()
    const data = await fs.readByteRange(target, { offset, length: Math.min(CHUNK_BYTES, cap + 1 - offset) }, signal)
    if (data.length === 0) return
    offset += data.length
    if (offset > cap) throw new DownloadRefusal(413, `the download exceeds the ${cap} byte cap`)
    yield data
  }
}

/** One file inside an archived directory: its name in the archive and where to read it. */
interface ArchiveFile {
  /** Archive-relative name, under the archived directory's own folder. */
  readonly name: string
  /** Filesystem target to read. */
  readonly target: FsTarget
  /** Size at the listing's stat, when the backend reports one. */
  readonly size?: number
}

/**
 * List every regular file under one directory, depth first, naming each by its
 * path inside the archive.
 *
 * The archive is rooted at the directory's own name so unpacking it leaves a
 * folder rather than scattering its contents into whatever directory the reader
 * unpacks in. The workspace gate runs per entry: a symlink that leaves the
 * workspace is skipped rather than archived, so the archive cannot become the
 * escape the listing refuses. Anything that is neither a directory nor a
 * regular file — a socket, a fifo, a device — is skipped, because it has no
 * bytes to read.
 * @param fs - filesystem to list through.
 * @param root - the workspace root every entry must stay inside.
 * @param dir - the directory being archived.
 * @param folder - the archive's top-level folder name.
 * @param config - caps on one archive.
 * @param signal - cancellation of the request being answered.
 * @returns the files to archive, in walk order.
 */
async function collectArchiveFiles(
  fs: FileSystem,
  root: FsTarget,
  dir: FsTarget,
  folder: string,
  config: WorkspaceDownloadConfig,
  signal: AbortSignal,
): Promise<ArchiveFile[]> {
  const files: ArchiveFile[] = []
  const walk = async (current: FsTarget, prefix: string): Promise<void> => {
    signal.throwIfAborted()
    for (const child of await fs.listDir(current, signal)) {
      if (!fs.contains(root, child.target)) continue
      if (child.type === 'directory') {
        await walk(child.target, `${prefix}${child.name}/`)
        continue
      }
      if (child.type !== 'file') continue
      if (files.length >= config.maxArchiveEntries) {
        throw new DownloadRefusal(413, `the archive holds more than ${config.maxArchiveEntries} files`)
      }
      files.push({
        name: `${prefix}${child.name}`,
        target: child.target,
        ...child.size === undefined ? {} : { size: child.size },
      })
    }
  }
  await walk(dir, `${folder}/`)
  return files
}

/**
 * Compress the collected files into one ZIP stream.
 *
 * fflate calls its sink synchronously for each compressed chunk, so the
 * generator hands out whatever one step produced and waits to be pulled again;
 * that is what keeps a slow consumer from leaving the whole archive buffered.
 * @param fs - filesystem to read entries from.
 * @param files - the entries collected before the response started.
 * @param config - caps on one download.
 * @param signal - cancellation of the response this is streamed for.
 * @yields each compressed chunk of the archive, in order.
 */
async function* archiveChunks(
  fs: FileSystem,
  files: readonly ArchiveFile[],
  config: WorkspaceDownloadConfig,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const pending: Uint8Array[] = []
  let failure: Error | undefined
  const zip = new Zip((error: Error | null, data: Uint8Array) => {
    /* v8 ignore next 3 -- fflate reports only internal zip failures, unreachable for the names a workspace can hold */
    if (error) {
      failure = error
      return
    }
    /* v8 ignore next -- fflate may emit empty chunks; not controllable from tests */
    if (data.byteLength > 0) pending.push(data)
  })
  try {
    for (const file of files) {
      const deflate = new ZipDeflate(file.name, { level: ZIP_COMPRESSION_LEVEL })
      zip.add(deflate)
      for await (const chunk of fileChunks(fs, file.target, file.size, config.maxDownloadBytes, signal)) {
        deflate.push(chunk, false)
        /* v8 ignore next -- only an internal zip failure sets this; see the sink above */
        if (failure !== undefined) throw failure
        while (pending.length > 0) yield pending.shift() as Uint8Array
      }
      deflate.push(EMPTY_CHUNK, true)
      /* v8 ignore next -- only an internal zip failure sets this; see the sink above */
      if (failure !== undefined) throw failure
      while (pending.length > 0) yield pending.shift() as Uint8Array
    }
    zip.end()
    while (pending.length > 0) yield pending.shift() as Uint8Array
  } catch (error) {
    // A mid-archive failure must fail the download rather than ship a truncated
    // archive that unpacks as a partial workspace.
    throw error instanceof Error ? error : new Error(String(error))
  } finally {
    // Release fflate's own state whether the archive finished, failed, or the
    // consumer stopped reading mid-way.
    zip.terminate()
  }
}

/**
 * Hand a chunk generator to the response as a byte-sized stream: one generator
 * step per pull, so the producer never runs ahead of the wire.
 * @param chunks - the generator producing the response bytes.
 * @param producer - aborted when the consumer stops reading, cancelling the filesystem reads feeding it.
 * @returns the response body.
 */
function streamChunks(chunks: AsyncGenerator<Uint8Array>, producer: AbortController): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    pull: controller => chunks.next().then(({ done, value }) => {
      if (done) controller.close()
      else controller.enqueue(value)
    }),
    cancel: (reason) => {
      void chunks.return(undefined)
      producer.abort(reason instanceof Error ? reason : new Error('workspace download cancelled'))
    },
  }, { highWaterMark: RESPONSE_HIGH_WATER_BYTES, size: chunk => chunk.byteLength })
}

/**
 * Answer one workspace download: a file's own bytes, or a directory's ZIP.
 * @param deps - filesystem and Session scope resolution to read through.
 * @param config - caps on one download response.
 * @param request - the authenticated request; `sessionId` and `path` are query parameters.
 * @returns the response, with the body streamed only for a GET.
 */
export async function workspaceDownloadResponse(
  deps: WorkspaceDownloadDeps,
  config: WorkspaceDownloadConfig,
  request: Request,
): Promise<Response> {
  const query = new URL(request.url).searchParams
  const sessionId = query.get('sessionId')
  const path = query.get('path')
  if (sessionId === null || sessionId.length === 0) return refusal(request, 400, 'sessionId is required')
  if (path === null || path.length === 0) return refusal(request, 400, 'path is required')
  const scope = await deps.scope(sessionId as SessionId)
  if (scope === undefined) return refusal(request, 404, `no session "${sessionId}"`)
  const producer = new AbortController()
  const signal = AbortSignal.any([request.signal, producer.signal])
  try {
    const root = await deps.fs.resolve(scope.workspaceRoot, { signal })
    const target = await deps.fs.resolve(path, { cwd: scope.workspaceRoot, signal })
    if (!deps.fs.contains(root, target)) return refusal(request, 403, `"${path}" is outside the workspace`)
    const info = await deps.fs.stat(target, signal)
    if (info === undefined) return refusal(request, 404, `no entry at "${path}"`)
    const name = downloadName(path)
    if (info.type === 'directory') {
      const files = await collectArchiveFiles(deps.fs, root, target, name, config, signal)
      const total = files.reduce((sum, file) => sum + (file.size ?? 0), 0)
      if (total > config.maxDownloadBytes) {
        return refusal(request, 413, `the archive exceeds the ${config.maxDownloadBytes} byte cap`)
      }
      const archiveHeaders = {
        ...BASE_HEADERS,
        'Content-Type': 'application/zip',
        'Content-Disposition': attachment(`${name}.zip`),
      }
      if (request.method === 'HEAD') return new Response(null, { headers: archiveHeaders })
      return new Response(streamChunks(archiveChunks(deps.fs, files, config, signal), producer), { headers: archiveHeaders })
    }
    if (info.type !== 'file') return refusal(request, 415, `"${path}" is a ${info.type}`)
    if (info.size !== undefined && info.size > config.maxDownloadBytes) {
      return refusal(request, 413, `"${path}" exceeds the ${config.maxDownloadBytes} byte cap`)
    }
    const fileHeaders: Record<string, string> = {
      ...BASE_HEADERS,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': attachment(name),
    }
    if (info.size !== undefined) fileHeaders['Content-Length'] = String(info.size)
    if (request.method === 'HEAD') return new Response(null, { headers: fileHeaders })
    const chunks = fileChunks(deps.fs, target, info.size, config.maxDownloadBytes, signal)
    return new Response(streamChunks(chunks, producer), { headers: fileHeaders })
  } catch (error) {
    if (error instanceof DownloadRefusal) return refusal(request, error.status, error.message)
    const status = statusOfFsFailure(error)
    if (status !== undefined) return refusal(request, status, error instanceof Error ? error.message : String(error))
    throw error
  }
}

/**
 * Register the download route on the connection this Host serves.
 *
 * Callers mount this from `ctx.inject(['connection', 'fs', 'sandboxPolicy'], …)`,
 * not from a plain constructor call: the web bundle loads the connection plugin
 * after this one,
 * so reading the service at construction would find nothing and leave the route
 * absent. A composition that never provides a connection keeps the route absent
 * rather than failing at mount, and the file service still serves its Remote
 * namespace either way.
 * @param ctx - Host context that has the connection service injected.
 * @param config - caps on one download response.
 */
export function registerWorkspaceDownload(ctx: Context, config: WorkspaceDownloadConfig): void {
  const deps: WorkspaceDownloadDeps = { fs: ctx.fs, scope: sessionId => resolveWorkspaceFileScope(ctx, sessionId) }
  ctx.effect(
    () => ctx.connection.fetch.register({
      path: WORKSPACE_DOWNLOAD_PATH,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => workspaceDownloadResponse(deps, config, request),
    }),
    `workspace-files: ${WORKSPACE_DOWNLOAD_PATH}`,
  )
}
