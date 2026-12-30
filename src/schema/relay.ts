// The messages of the meeting service (relay/room.ts), parsed once by each side that reads them: the service, and the
// machine (serve/remote/relay.ts). Not for the app bundle (zod): the page imports the types alone.
import { z } from 'zod'

const hex = (n: number) => z.string().regex(new RegExp(`^[0-9a-f]{${n}}$`))
const base64 = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
const id = hex(16),
  challenge = hex(64),
  port = z.number().int().min(1).max(65535)
const address = z.object({ ip: z.union([z.ipv4(), z.ipv6()]), port })

const until = z.number().min(0).max(8.64e15) // a Date's last
// Why no keys are given, and till when (ms). day: this machine's traffic, month: all machines'; off: turned off, or
// the traffic is not known.
export const limit = z.discriminatedUnion('of', [
  z.object({ of: z.literal('day'), gb: z.number(), until }),
  z.object({ of: z.literal('month'), until }),
  z.object({ of: z.literal('off') }),
])
export type RelayLimit = z.infer<typeof limit>

// A phone's ICE side and addresses, for the machine to send its own requests to. mine: the machine's ufrag, as the
// phone made it (serve/remote/rtc-wire.ts).
const cands = z.object({
  op: z.literal('cands'),
  ufrag: z.string().regex(/^[A-Za-z0-9+/]{4,256}$/),
  pwd: z.string().regex(/^[A-Za-z0-9+/]{22,256}$/),
  mine: z.string().max(300),
  list: z.array(address).max(8),
})
export const fromPhone = z.discriminatedUnion('op', [
  // fresh: not paired yet
  z.object({ op: z.literal('call'), mac: hex(64), fresh: z.boolean() }),
  cands,
])
export type FromPhone = z.infer<typeof fromPhone>

export const fromMachine = z.discriminatedUnion('op', [
  z.object({ op: z.literal('prove'), cert: base64(4096), sig: base64(256) }), // the certificate, DER
  // addr: the machine's outer one, for a phone it knows; without it the phone gets no keys. absent: it has none now.
  z.object({ op: z.literal('answer'), id, addr: address.optional(), absent: z.boolean().optional() }),
])
export type FromMachine = z.infer<typeof fromMachine>

const asked = z.object({ op: z.literal('challenge'), challenge })
export const toMachine = z.discriminatedUnion('op', [
  asked,
  z.object({ op: z.literal('in'), limit: limit.optional() }), // the room is its own; again when the limit changes
  z.object({ op: z.literal('call'), id, challenge, mac: hex(64), fresh: z.boolean() }),
  cands.extend({ id }),
])
export type ToMachine = z.infer<typeof toMachine>

const iceServer = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
})
export const iceServers = z.array(iceServer)
// no: absent, no machine in the room; refused, it does not know this phone.
export type RelayNo = { why: 'absent' | 'refused' } | { why: 'limit'; limit: RelayLimit }
export type ToPhone =
  | z.infer<typeof asked>
  | { op: 'turn'; addr: z.infer<typeof address>; iceServers: z.infer<typeof iceServers> }
  | ({ op: 'no' } & RelayNo)
