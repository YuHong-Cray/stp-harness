// @vitest-environment jsdom
/** The save hand: the address it asks for, the name it suggests, and the press it makes. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { filesFace } from '../src/client/face.ts'
import { downloadHref, downloadName, startDownload } from '../src/client/download.ts'

const SESSION = 's-1' as SessionId
const ROOT = '/work/app'

afterEach(() => { vi.restoreAllMocks() })

/**
 * Record the presses a save makes, instead of letting jsdom navigate.
 *
 * A spy calls through by default, and jsdom answers a real anchor press with an
 * unimplemented navigation; the press is what the hand does, so it stops here.
 * @returns the pressed elements, in the order they were pressed.
 */
function pressRecorder(): HTMLElement[] {
  const pressed: HTMLElement[] = []
  vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLElement) {
    pressed.push(this)
  })
  return pressed
}

describe('download address', () => {
  it('is document-relative, with the entry path carried whole as a parameter', () => {
    expect(downloadHref(SESSION, `${ROOT}/src`)).toBe('api/workspace.download?sessionId=s-1&path=%2Fwork%2Fapp%2Fsrc')
  })

  it('survives a name holding a separator, a hash, or a percent', () => {
    const href = downloadHref(SESSION, `${ROOT}/a b#c%2.txt`)
    expect(new URLSearchParams(href.slice(href.indexOf('?') + 1)).get('path')).toBe(`${ROOT}/a b#c%2.txt`)
  })
})

describe('download name', () => {
  it('offers the basename, and the archive suffix only for a directory', () => {
    expect(downloadName(`${ROOT}/src/index.ts`, 'file')).toBe('index.ts')
    expect(downloadName(`${ROOT}/src`, 'directory')).toBe('src.zip')
  })

  it('takes the basename past the last separator of either kind, including a trailing one', () => {
    expect(downloadName('C:\\work\\app.ts', 'file')).toBe('app.ts')
    expect(downloadName(`${ROOT}/src/`, 'directory')).toBe('src.zip')
    expect(downloadName('README.md', 'file')).toBe('README.md')
  })
})

describe('startDownload', () => {
  it('presses an anchor that carries the address and the suggested name', () => {
    const pressed = pressRecorder()
    startDownload('api/workspace.download?sessionId=s-1&path=%2Fwork', 'work.zip')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]?.getAttribute('href')).toBe('api/workspace.download?sessionId=s-1&path=%2Fwork')
    expect(pressed[0]?.getAttribute('download')).toBe('work.zip')
  })

  it('is what the face hands the tree, so a saved entry names its session', () => {
    const pressed = pressRecorder()
    const face = filesFace(vi.fn(), vi.fn(), vi.fn())(SESSION, {} as never)
    face.download(`${ROOT}/src`, 'directory')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]?.getAttribute('href')).toBe('api/workspace.download?sessionId=s-1&path=%2Fwork%2Fapp%2Fsrc')
    expect(pressed[0]?.getAttribute('download')).toBe('src.zip')
  })
})
