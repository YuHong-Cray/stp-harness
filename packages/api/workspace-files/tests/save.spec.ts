/** The `save` endpoint: writes bytes into the workspace, confined to it. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { failureOf, openWorkspace, signal, type Harness } from './harness.ts'

let harness: Harness
let workspace: string
let outside: string

beforeEach(async () => {
  harness = await openWorkspace('dsh-workspace-files-save-')
  workspace = harness.workspace
  outside = harness.outside
})

afterEach(async () => {
  await harness.dispose()
})

const endpoint = (): ReturnType<Harness['endpoint']> => harness.endpoint()
const encoded = (data: string): string => Buffer.from(data, 'utf8').toString('base64')

describe('workspaceFiles.save — the happy path', () => {
  it('writes bytes to the workspace root and reports the file stat', async () => {
    const stat = await endpoint().save(harness.scope, 'hello.bin', { data: encoded('hello world') }, signal())
    expect(stat.absolutePath).toBe(join(workspace, 'hello.bin'))
    expect(stat.bytes).toBe(11)
    expect(await readFile(join(workspace, 'hello.bin'), 'utf8')).toBe('hello world')
  })

  it('writes a binary payload verbatim, no UTF-8 decoding', async () => {
    const bytes = new Uint8Array([0xff, 0x00, 0x80, 0x7f, 0x20])
    const stat = await endpoint().save(harness.scope, 'raw.bin', { data: Buffer.from(bytes).toString('base64') }, signal())
    expect(stat.bytes).toBe(bytes.length)
    expect(await readFile(join(workspace, 'raw.bin'))).toEqual(Buffer.from(bytes))
  })

  it('creates missing parent directories for a nested relative path', async () => {
    const stat = await endpoint().save(harness.scope, 'src/nested/deep/data.txt', { data: encoded('x') }, signal())
    expect(stat.absolutePath).toBe(join(workspace, 'src', 'nested', 'deep', 'data.txt'))
    expect(await readFile(join(workspace, 'src', 'nested', 'deep', 'data.txt'), 'utf8')).toBe('x')
  })

  it('replaces an existing file of the same name', async () => {
    await writeFile(join(workspace, 'notes.txt'), 'old', 'utf8')
    const stat = await endpoint().save(harness.scope, 'notes.txt', { data: encoded('new') }, signal())
    expect(stat.bytes).toBe(3)
    expect(await readFile(join(workspace, 'notes.txt'), 'utf8')).toBe('new')
  })
})

describe('workspaceFiles.save — gates', () => {
  it('rejects a path outside the workspace', async () => {
    const failure = await failureOf(endpoint().save(harness.scope, outside, { data: encoded('x') }, signal()))
    expect(failure.code).toBe('workspace-file/outside-workspace')
  })

  it('rejects a traversal that climbs out of the workspace', async () => {
    const failure = await failureOf(endpoint().save(harness.scope, '../escape.txt', { data: encoded('x') }, signal()))
    expect(failure.code).toBe('workspace-file/outside-workspace')
  })

  it('refuses an empty path as a bad request', async () => {
    const failure = await failureOf(endpoint().save(harness.scope, '', { data: encoded('x') }, signal()))
    expect(failure.code).toBe('gateway/bad-request')
  })
})
