import { describe, it, expect } from 'vitest'
import { isPublicIpAddress, parseIpv6 } from '@/lib/ip-address-policy'

describe('isPublicIpAddress', () => {
  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '151.101.1.69',
    '104.16.0.1',
    '100.63.255.255',
    '100.128.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '2606:4700::6810:84e5',
    '2a00:1450:4001:82a::200e',
    '::ffff:8.8.8.8',
  ])('allows a public address: %s', (ip) => {
    expect(isPublicIpAddress(ip)).toBe(true)
  })

  it.each([
    ['unspecified v4', '0.0.0.0'],
    ['this network', '0.1.2.3'],
    ['private 10/8', '10.0.0.1'],
    ['private 172.16/12', '172.16.0.1'],
    ['private 172.31', '172.31.255.255'],
    ['private 192.168/16', '192.168.1.1'],
    ['CGNAT', '100.64.0.1'],
    ['CGNAT top', '100.127.255.255'],
    ['Alibaba metadata (CGNAT)', '100.100.100.200'],
    ['loopback', '127.0.0.1'],
    ['loopback other', '127.255.0.9'],
    ['link-local', '169.254.1.1'],
    ['metadata', '169.254.169.254'],
    ['IETF', '192.0.0.8'],
    ['documentation', '192.0.2.1'],
    ['benchmark', '198.18.0.1'],
    ['multicast', '224.0.0.1'],
    ['multicast top', '239.255.255.250'],
    ['reserved', '240.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['unspecified v6', '::'],
    ['loopback v6', '::1'],
    ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
    ['IPv4-mapped loopback hex', '::ffff:7f00:1'],
    ['IPv4-mapped private', '::ffff:10.0.0.1'],
    ['IPv4-mapped metadata', '::ffff:169.254.169.254'],
    ['IPv4-compatible', '::127.0.0.1'],
    ['ULA', 'fc00::1'],
    ['ULA fd', 'fd12:3456::1'],
    ['AWS v6 metadata (ULA)', 'fd00:ec2::254'],
    ['link-local v6', 'fe80::1'],
    ['link-local v6 with zone', 'fe80::1%en0'],
    ['multicast v6', 'ff02::1'],
    ['NAT64', '64:ff9b::a00:1'],
    ['discard', '100::1'],
    ['Teredo', '2001:0:4136:e378::1'],
    ['documentation v6', '2001:db8::1'],
    ['documentation 3fff', '3fff::1'],
    ['6to4', '2002:a00:1::1'],
    ['not an address', 'example.com'],
    ['empty', ''],
  ])('refuses %s: %s', (_label, ip) => {
    expect(isPublicIpAddress(ip)).toBe(false)
  })

  it('parses IPv6 forms', () => {
    expect(parseIpv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(parseIpv6('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304])
    expect(parseIpv6('2001:db8::')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 0])
    expect(parseIpv6('nope')).toBeNull()
  })
})
