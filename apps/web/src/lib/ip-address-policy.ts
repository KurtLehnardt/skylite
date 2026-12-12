/**
 * Which resolved IP addresses the recipe link import may connect to (issue 154).
 *
 * The name checks in recipe-link-guard.ts refuse IP literals and local names, but
 * a public name can still resolve to a private address. recipe-link-fetch.ts
 * resolves the name itself, passes EVERY address through isPublicIpAddress, and
 * refuses the link if any one of them fails.
 *
 * IPv4: refused when in any special-purpose range (RFC 6890 and friends):
 * this-network 0/8, private 10/8, 172.16/12 and 192.168/16, CGNAT 100.64/10,
 * loopback 127/8, link-local 169.254/16 (this holds the cloud metadata address
 * 169.254.169.254), IETF 192.0.0/24, the documentation and benchmark ranges,
 * 6to4 relay 192.88.99/24, multicast 224/4, reserved 240/4 and broadcast.
 *
 * IPv6: an allowlist. Only global unicast 2000::/3 can pass, which by itself
 * refuses ::, ::1, ULA fc00::/7 (including the fd00:ec2::254 metadata address),
 * link-local fe80::/10, multicast ff00::/8, NAT64 64:ff9b::/96 and discard
 * 100::/64. Inside 2000::/3 the special-purpose 2001::/23 (Teredo and
 * friends), documentation 2001:db8::/32 and 3fff::/20, and 6to4 2002::/16 are
 * refused too. An IPv4-mapped address (::ffff:a.b.c.d) is judged by the IPv4
 * address inside it.
 *
 * Pure: no network.
 */
import { isIP } from 'node:net'

/** [network, prefix length] in 32-bit form. */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // this network, unspecified
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT (also Alibaba metadata 100.100.100.200)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and 255.255.255.255 broadcast
]

function v4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const v = Number(p)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n
}

const BLOCKED_V4_INT = BLOCKED_V4.map(([net, bits]) => {
  const base = v4ToInt(net) as number
  const size = 2 ** (32 - bits)
  return [base, base + size - 1] as const
})

function isPublicV4Int(n: number): boolean {
  for (const [lo, hi] of BLOCKED_V4_INT) if (n >= lo && n <= hi) return false
  return true
}

/** Parses an IPv6 address (no brackets, zone id allowed) into eight 16-bit groups, or null. */
export function parseIpv6(input: string): number[] | null {
  let s = input
  const zone = s.indexOf('%')
  if (zone >= 0) s = s.slice(0, zone)
  if (isIP(s) !== 6) return null
  // A dotted IPv4 tail ("::ffff:1.2.3.4") becomes two groups.
  const lastColon = s.lastIndexOf(':')
  const tail = s.slice(lastColon + 1)
  if (tail.indexOf('.') >= 0) {
    const n = v4ToInt(tail)
    if (n === null) return null
    s = `${s.slice(0, lastColon + 1)}${(Math.floor(n / 65536)).toString(16)}:${(n % 65536).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] === '' ? [] : halves[0].split(':')
  const rest = halves.length === 2 ? (halves[1] === '' ? [] : halves[1].split(':')) : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  if (fill < 0) return null
  const groups = [...head, ...Array<string>(fill).fill('0'), ...rest].map((g) => parseInt(g, 16))
  if (groups.length !== 8 || groups.some((g) => !Number.isFinite(g) || g < 0 || g > 0xffff)) return null
  return groups
}

function isPublicV6(g: number[]): boolean {
  // IPv4-mapped ::ffff:a.b.c.d: judge the IPv4 address inside.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isPublicV4Int(g[6] * 65536 + g[7])
  }
  // Only global unicast 2000::/3.
  if ((g[0] & 0xe000) !== 0x2000) return false
  // 2001::/23: Teredo 2001::/32, benchmarking, ORCHID and other IETF assignments.
  if (g[0] === 0x2001 && g[1] < 0x0200) return false
  // 2001:db8::/32 documentation.
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false
  // 2002::/16 6to4: carries an IPv4 address, refused outright.
  if (g[0] === 0x2002) return false
  // 3fff::/20 documentation (RFC 9637).
  if (g[0] === 0x3fff && g[1] < 0x1000) return false
  return true
}

/**
 * True only for an address the server may connect to: a public unicast IPv4 or
 * IPv6 address. Anything that does not parse is refused.
 */
export function isPublicIpAddress(address: string): boolean {
  if (typeof address !== 'string') return false
  const kind = isIP(address.indexOf('%') >= 0 ? address.slice(0, address.indexOf('%')) : address)
  if (kind === 4) {
    const n = v4ToInt(address)
    return n !== null && isPublicV4Int(n)
  }
  if (kind === 6) {
    const g = parseIpv6(address)
    return g !== null && isPublicV6(g)
  }
  return false
}
