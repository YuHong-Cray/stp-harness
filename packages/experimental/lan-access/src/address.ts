/**
 * dsh-lan-access — which concrete address of this machine the Web GUI binds.
 *
 * The web server rejects a wildcard bind, so the bundle fixes one interface's
 * address at install time. These are the rules that choice follows: which
 * interface wins, and what a configured address may be.
 *
 * @module @deepseek-ai/dsh-lan-access/address
 */
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'

type NetworkInterfaceEntry = ReturnType<typeof networkInterfaces>[string] extends (infer T)[] | undefined ? T : never

/**
 * Whether an address is an unspecified (wildcard) bind target.
 * @param host - an IPv4/IPv6 literal or other text.
 * @returns true for `0.0.0.0` and `::`, the two forms `WebServer` rejects.
 */
export function isWildcardAddress(host: string): boolean {
  return host === '0.0.0.0' || host === '::'
}

/**
 * Score an IPv4 address by how likely a LAN peer uses it, lower being better:
 * private and CGNAT ranges first, then public space, then link-local, then
 * multicast and loopback.
 */
function rankIpv4(address: string): number {
  const [a = 0, b = 0] = address.split('.').map(Number)
  if (a === 127) return 90
  if (a === 0) return 95
  if (a >= 224) return 80
  if (a === 169 && b === 254) return 60
  if ((a === 10) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 10
  if (a === 100 && b >= 64 && b <= 127) return 20
  return 30
}

/** Interface names of container/VM overlay networks, penalized so a wired NIC wins a tie. */
const VIRTUAL_INTERFACE = /^(?:docker|br-|veth|virbr|vmnet|vboxnet|utun|tun|tap|zt|tailscale|wg|lxc|cni|flannel|kube|podman)/i

interface Candidate {
  readonly address: string
  readonly score: number
}

/**
 * Choose the LAN address this machine is reachable on.
 *
 * Every non-internal interface is a candidate. Candidates sort by family
 * (IPv4 first), then {@link rankIpv4}, then the overlay-interface penalty.
 * IPv6 is the last resort: a link-local IPv6 needs a zone id to be routable,
 * and a global one is rarely the address a peer on the LAN types.
 * @param interfaces - the `os.networkInterfaces()` table; production default.
 * @returns the selected address, or `undefined` when the machine has no LAN
 *   interface.
 */
export function pickLanAddress(
  interfaces: NodeJS.Dict<NetworkInterfaceEntry[]> = networkInterfaces(),
): string | undefined {
  const candidates: Candidate[] = []
  for (const [ifname, entries] of Object.entries(interfaces)) {
    const penalty = VIRTUAL_INTERFACE.test(ifname) ? 50 : 0
    for (const entry of entries ?? []) {
      if (entry.internal) continue
      if (entry.family === 'IPv4') {
        candidates.push({ address: entry.address, score: 1000 + rankIpv4(entry.address) + penalty })
        continue
      }
      const linkLocal = /^fe[89ab]/i.test(entry.address)
      candidates.push({ address: entry.address, score: 2000 + (linkLocal ? 60 : 10) + penalty })
    }
  }
  return candidates.sort((left, right) => left.score - right.score)[0]?.address
}

/**
 * Validate one bind address.
 * @param host - configured text.
 * @param label - diagnostic subject.
 * @returns the address, unchanged.
 * @throws when the value is a wildcard or not an IP literal.
 */
export function assertConcreteHost(host: string, label: string): string {
  if (isWildcardAddress(host)) {
    throw new Error(
      `${label} ${JSON.stringify(host)} is a wildcard address, which the web server rejects: bind one concrete `
      + 'address of a local interface, or leave it empty to select this machine\'s LAN address',
    )
  }
  if (isIP(host) === 0) throw new Error(`${label} ${JSON.stringify(host)} is not an IPv4 or IPv6 literal`)
  return host
}
