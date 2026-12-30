// Where another's word may send this host's packets: a sandbox's connections (hostd/box/net.ts), and the first packets to
// a phone (serve/remote/relay.ts).
import { BlockList, isIPv6 } from 'node:net'
import { networkInterfaces } from 'node:os'

const closed = new BlockList()
for (const [a, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier NAT, and Tailscale's
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, and the clouds' metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3], // multicast, reserved, broadcast
] as const)
  closed.addSubnet(a, bits, 'ipv4')
// IPv6: global unicast (2000::/3) alone, less what carries an IPv4 address inside.
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
closed.addSubnet('2001::', 32, 'ipv6') // Teredo
closed.addSubnet('2002::', 16, 'ipv6') // 6to4

// This host's own addresses. In IPv6 its whole network: a neighbour at home has a global address too.
const ownNets = () =>
  Object.values(networkInterfaces()).flatMap((l = []) => l.map((x) => (isIPv6(x.address) && x.cidr) || x.address))
// Nobody's own network, nor this host's (own: tests).
export function isPublic(a: string, own = ownNets()) {
  const kind = (x: string) => (isIPv6(x) ? 'ipv6' : 'ipv4')
  const mine = new BlockList()
  for (const x of own) {
    const [net = '', bits] = x.split('/')
    if (bits) mine.addSubnet(net, Number(bits), kind(net))
    else mine.addAddress(net, kind(net))
  }
  const v = kind(a)
  return !closed.check(a, v) && !mine.check(a, v) && (v === 'ipv4' || global6.check(a, v))
}
