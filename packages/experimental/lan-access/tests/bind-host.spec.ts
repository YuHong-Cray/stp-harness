/** REAL-composition coverage of the bind address the bundle writes into a profile. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isWildcardAddress, pickLanAddress } from '../src/address.ts'
import { install, installBindHost, parsePatchRows, unavailableHostFallback } from '../src/install.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('lan bind address', () => {
  it('rejects the wildcard and prefers a private interface', () => {
    expect(isWildcardAddress('0.0.0.0')).toBe(true)
    expect(isWildcardAddress('::')).toBe(true)
    expect(isWildcardAddress('172.19.1.100')).toBe(false)
    expect(pickLanAddress({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.1/8' }],
      docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false, netmask: '255.255.0.0', mac: '00:00:00:00:00:00', cidr: '172.17.0.1/16' }],
      eth0: [{ address: '172.19.1.100', family: 'IPv4', internal: false, netmask: '255.255.0.0', mac: '00:00:00:00:00:00', cidr: '172.19.1.100/16' }],
    })).toBe('172.19.1.100')
    expect(pickLanAddress({})).toBeUndefined()
  })

  it('writes the address into a profile patch and keeps every other row', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lan-access-'))
    roots.push(dir)
    const patch = join(dir, 'cordis.patch.yml')
    writeFileSync(patch, [
      '- id: webserver',
      '  config:',
      "    host: '0.0.0.0'",
      '    port: 3080',
      '- id: agent-default-model',
      '  config:',
      '    provider: local',
      '    reasoning: !!js process.env.DSH_EFFORT ?? \'high\'',
      '',
    ].join('\n'))
    // The fixture binds the loopback; the install writes this machine's LAN address.
    const first = installBindHost(patch, pickLanAddress())
    expect(first.changed).toBe(true)
    const text = readFileSync(patch, 'utf8')
    expect(parsePatchRows(text)[0]?.config).toMatchObject({ host: first.address, port: 3080 })
    expect(parsePatchRows(text)[1]?.config).toMatchObject({ provider: 'local', reasoning: '!!js process.env.DSH_EFFORT ?? \'high\'' })
    // A second install finds the address already written.
    expect(installBindHost(patch, first.address)).toEqual({ address: first.address, changed: false })
    // A profile without the webserver row is refused.
    writeFileSync(patch, '- id: other\n  config: {}\n')
    expect(() => installBindHost(patch, first.address)).toThrow(/no webserver row/)
    // An address that is not on this machine is refused instead of written.
    expect(() => installBindHost(patch, '203.0.113.9')).toThrow(/not an address of this machine/)
  })

  it('binds the address the deployment states, else the loopback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lan-access-install-'))
    roots.push(dir)
    const patch = join(dir, 'cordis.patch.yml')
    writeFileSync(patch, "- id: webserver\n  config:\n    host: '0.0.0.0'\n")
    const lan = pickLanAddress()
    expect(lan).toBeDefined()
    // A stated address is written as given.
    expect(install(patch, lan)).toEqual({ address: lan, changed: true })
    // Without a stated address the wildcard becomes the loopback: a profile is
    // copied between machines, so the install never records this machine's
    // interface unless the deployment asked for it.
    writeFileSync(patch, "- id: webserver\n  config:\n    host: '0.0.0.0'\n")
    expect(install(patch)).toEqual({ address: '127.0.0.1', changed: true })
    writeFileSync(patch, '- id: webserver\n  config:\n    port: 3080\n')
    expect(install(patch)).toEqual({ address: '127.0.0.1', changed: true })
    // An address the profile already names wins over the default.
    expect(install(patch)).toEqual({ address: '127.0.0.1', changed: false })
    expect(install(patch, lan)).toEqual({ address: '127.0.0.1', changed: false })
  })

  it('replaces an address this machine does not hold with the loopback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lan-access-foreign-'))
    roots.push(dir)
    const patch = join(dir, 'cordis.patch.yml')
    const foreign = '172.19.1.100'
    writeFileSync(patch, `- id: webserver\n  config:\n    host: '${foreign}'\n    port: 3080\n`)
    // A profile copied from another machine names its address; this machine
    // cannot bind it, so the step leaves a profile that boots.
    const interfaces = { lo: [{ address: '127.0.0.1', family: 'IPv4' as const, internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.1/8' }] }
    expect(install(patch, undefined, interfaces)).toEqual({ address: '127.0.0.1', changed: true })
    expect(parsePatchRows(readFileSync(patch, 'utf8'))[0]?.config).toMatchObject({ host: '127.0.0.1', port: 3080 })
    // The same address on the machine that owns it is kept, loopback included.
    const owning = {
      lo: [{ address: '127.0.0.1', family: 'IPv4' as const, internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.1/8' }],
      eth0: [{ address: foreign, family: 'IPv4' as const, internal: false, netmask: '255.255.0.0', mac: '00:00:00:00:00:00', cidr: `${foreign}/16` }],
    }
    writeFileSync(patch, `- id: webserver\n  config:\n    host: '${foreign}'\n    port: 3080\n`)
    expect(install(patch, undefined, owning)).toEqual({ address: foreign, changed: false })
    // A stated address is always one of this machine's, per the same rule.
    expect(unavailableHostFallback(foreign, interfaces)).toBe('127.0.0.1')
  })
})
