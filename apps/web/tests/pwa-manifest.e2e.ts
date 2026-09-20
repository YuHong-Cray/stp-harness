import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const DIST_ROOT = fileURLToPath(new URL('../dist', import.meta.url))

it('ships install metadata with the built web application', async () => {
  const index = await readFile(join(DIST_ROOT, 'index.html'), 'utf8')
  expect(index).toContain('<link rel="manifest" href="./manifest.webmanifest" />')

  const manifest: unknown = JSON.parse(await readFile(join(DIST_ROOT, 'manifest.webmanifest'), 'utf8'))
  expect(manifest).toEqual({
    id: '/',
    name: 'STP Harness',
    short_name: 'STP',
    start_url: '/',
    scope: '/',
    display: 'fullscreen',
    icons: [{
      src: '/favicon.svg',
      sizes: 'any',
      type: 'image/svg+xml',
      purpose: 'any',
    }],
  })
})

it('ships the flower mark as an SVG-wrapped raster favicon', async () => {
  const favicon = await readFile(join(DIST_ROOT, 'favicon.svg'), 'utf8')
  // The flower mark is a raster (data-URI) wrapped in an SVG shell so the
  // browser accepts it as a size-any vector icon.
  expect(favicon).toMatch(/<svg[^>]*width="50"[^>]*height="50"[^>]*viewBox="0 0 50 50"/)
  expect(favicon).toMatch(/<image href="data:image\/png;base64,[A-Za-z0-9+/=]+" x="0" y="0" width="50" height="50"\/>/)
})
