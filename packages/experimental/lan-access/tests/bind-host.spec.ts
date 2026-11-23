/** REAL-composition coverage of the bind address the bundle states in a profile. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { networkInterfaces } from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isWildcardAddress, pickLanAddress } from '../src/address.ts'
import { install, JsExpression, parsePatchRows, renderPatchRows, uninstall } from '../src/install.ts'

type Interfaces = ReturnType<typeof networkInterfaces>

/** One interface table entry this machine could carry. */
function entry(address: string, internal = false): Interfaces[string] extends (infer T)[] | undefined ? T : never {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal, cidr: `${address}/24` }
}

/** The loopback plus one LAN interface, which wins the address selection. */
const LAN: Interfaces = {
  lo: [entry('127.0.0.1', true)],
  eth0: [entry('192.168.1.20')],
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A temp profile patch holding `text`. */
function patchFile(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'lan-access-'))
  roots.push(dir)
  const path = join(dir, 'cordis.patch.yml')
  writeFileSync(path, text)
  return path
}

describe('lan bind address', () => {
  it('rejects the wildcard and prefers a private interface', () => {
    expect(isWildcardAddress('0.0.0.0')).toBe(true)
    expect(isWildcardAddress('::')).toBe(true)
    expect(isWildcardAddress('172.19.1.100')).toBe(false)
    expect(pickLanAddress({
      lo: [entry('127.0.0.1', true)],
      docker0: [{ ...entry('172.17.0.1'), cidr: '172.17.0.1/16' }],
      eth0: [entry('172.19.1.100')],
    })).toBe('172.19.1.100')
    expect(pickLanAddress({})).toBeUndefined()
  })

  it('states this machine\'s address in a profile that has no webserver row', () => {
    const patch = patchFile('# keep this header\n- id: other\n  config:\n    value: 1\n')
    // The layer states no address, so the install is the only author of one.
    expect(install(patch, LAN)).toEqual({ address: '192.168.1.20', changed: true })
    const rows = parsePatchRows(readFileSync(patch, 'utf8'))
    expect(rows.map(row => row.id)).toEqual(['other', 'webserver'])
    const config = rows[1]?.config as Record<string, unknown>
    expect(config).toMatchObject({
      compression: 'gzip',
      compressionLevel: 1,
      compressionThresholdBytes: 1024,
      fallbackToLoopback: true,
    })
    // The host keeps `--host` precedence and falls back to the detected address;
    // both expressions stay expression nodes, not text a plugin would receive.
    expect(config.host).toBeInstanceOf(JsExpression)
    expect((config.host as JsExpression).expression).toBe("(ctx.webStartup.host ?? '192.168.1.20')")
    expect((config.port as JsExpression).expression).toBe('(ctx.webStartup.port ?? 3080)')
    expect((config.tls as JsExpression).expression).toBe('ctx.webStartup.tls')
    const text = readFileSync(patch, 'utf8')
    expect(text).toContain('host: !!js')
    // A second install finds its own row and changes nothing.
    const again = readFileSync(patch, 'utf8')
    expect(install(patch, LAN)).toEqual({ address: '192.168.1.20', changed: false })
    expect(readFileSync(patch, 'utf8')).toBe(again)
  })

  it('keeps the address and other keys a deployment states, adding the loopback fallback', () => {
    const patch = patchFile("- id: webserver\n  config:\n    host: '10.1.2.3'\n    port: 4000\n    compression: none\n")
    expect(install(patch, LAN)).toEqual({ address: '10.1.2.3', changed: true })
    const config = parsePatchRows(readFileSync(patch, 'utf8'))[0]?.config as Record<string, unknown>
    expect(config).toMatchObject({ port: 4000, compression: 'none', fallbackToLoopback: true })
    expect((config.host as JsExpression).expression).toBe("(ctx.webStartup.host ?? '10.1.2.3')")
    // An explicit choice of the deployment is left alone.
    writeFileSync(patch, "- id: webserver\n  config:\n    host: '10.1.2.3'\n    fallbackToLoopback: false\n")
    expect(install(patch, LAN)).toEqual({ address: '10.1.2.3', changed: true })
    expect(parsePatchRows(readFileSync(patch, 'utf8'))[0]?.config).toMatchObject({ fallbackToLoopback: false })
    // A host expression this step cannot read is left untouched.
    const custom = patchFile("- id: webserver\n  config:\n    host: !!js ctx.webStartup.host ?? '10.9.9.9'\n")
    expect(install(custom, LAN)).toEqual({ changed: false })
  })

  it('falls back to the loopback when this machine exposes no usable interface', () => {
    const patch = patchFile('[]\n')
    expect(install(patch, { lo: [entry('127.0.0.1', true)] })).toEqual({ address: '127.0.0.1', changed: true })
    expect(readFileSync(patch, 'utf8')).toContain("(ctx.webStartup.host ?? '127.0.0.1')")
  })

  it('re-detects a managed address this machine no longer holds', () => {
    const patch = patchFile('[]\n')
    expect(install(patch, LAN)).toEqual({ address: '192.168.1.20', changed: true })
    // The machine moved; the next step states the address it holds now, which
    // also refreshes the fallback the boot serves before that.
    expect(install(patch, { lo: [entry('127.0.0.1', true)], eth0: [entry('192.168.1.99')] }))
      .toEqual({ address: '192.168.1.99', changed: true })
    expect(readFileSync(patch, 'utf8')).toContain("(ctx.webStartup.host ?? '192.168.1.99')")
  })

  it('removes only a row this step wrote', () => {
    const managed = patchFile('- id: other\n  config: {}\n')
    install(managed, LAN)
    expect(uninstall(managed)).toEqual({ changed: true })
    const rows = parsePatchRows(readFileSync(managed, 'utf8'))
    expect(rows.map(row => row.id)).toEqual(['other'])
    expect(uninstall(managed)).toEqual({ changed: false })
    // A deployment's own row is not this bundle's to delete.
    const stated = patchFile("- id: webserver\n  config:\n    host: '10.1.2.3'\n")
    expect(uninstall(stated)).toEqual({ changed: false })
    expect(readFileSync(stated, 'utf8')).toContain("host: '10.1.2.3'")
  })

  it('renders expressions as loader tags and reads them back unchanged', () => {
    const rows = [{ id: 'webserver', config: { host: new JsExpression('ctx.webStartup.host ?? \'10.0.0.1\'') } }]
    const text = renderPatchRows(rows)
    expect(text).toContain("host: !!js ctx.webStartup.host ?? '10.0.0.1'")
    expect(parsePatchRows(text)).toEqual(rows)
  })
})
