// hostd's RPC params of the commands' containers (schema/params/params.ts PARAMS), and what crosses a stream of theirs.
import { z } from 'zod'

import { Duration } from '../../lib/time.ts'
import type { Method } from '../../protocol.ts'
import { bool, isStr, machineId, peerHost, poolHost, rule } from '../settings.ts'
import { chars, P, refresh, timeoutSec, token } from './base.ts'

// A container, by its owner's own word.
const name = rule<string>('a name', (v) => isStr(v) && /^[\w][\w.-]{0,199}$/.test(v))
const dir = rule<string>(
  'an absolute path',
  (v) => isStr(v) && /^\/[^\0]{1,4095}$/.test(v) && !v.split('/').includes('..'),
)
const one = { machine: machineId.optional(), name }
export const BOX_PARAMS = {
  'box.join': P({ machine: machineId }),
  'box.use': P({ machine: machineId, to: machineId }),
  'box.grant': P({ from: peerHost }),
  'box.revoke': P({ machine: machineId }),
  'box.check': P({ to: peerHost }),
  'box.pool': P({
    set: P({
      by: chars(1, 100),
      name: chars(1, 255).optional(), // by's machine, as the human knows it
      hosts: z.array(poolHost).max(200).optional(), // none: by gives no list any more
      away: z.array(chars(1, 255)).max(200).optional(),
    }).optional(),
  }),
  'box.list': P(refresh),
  'box.stop': P(one),
  'box.drop': P(one),
  'box.run': P({
    ...token,
    command: chars(1, 100_000).describe('A shell command (sh -c), run in the root of the workspace'),
    timeoutSec,
    take: z
      .array(chars(1, 4096))
      .max(20)
      .describe('Files or folders that the command made, to copy into the workspace: paths relative to its root')
      .optional(),
    fresh: bool.describe('true: begin with a new container, without what earlier commands left there').optional(),
  }),
  'git.run': P({
    ...token,
    command: chars(1, 100_000).describe(
      "One command as a shell line, but no shell runs it: git commit -m 'Fix the parser'. A text of many lines goes in '…'",
    ),
    dir: chars(1, 4096).describe('In a task with several repositories: the folder of the one to work in').optional(),
  }),
  'heavy.start': P({
    ...token,
    name: chars(1, 100),
    args: z.array(z.string().max(100_000)).max(5000),
    cwd: dir,
    env: z.record(z.string(), z.string()),
    merged: bool.optional(), // its stderr is its stdout
  }),
  // cpu: the processor time that it and its children took, ms
  'heavy.end': P({
    ...token,
    id: chars(1, 100),
    code: z.number().int(),
    ms: z.number().min(0),
    cpu: z.number().min(0).optional(),
  }),
  'pool.explain': P({ cwd: dir, command: chars(1, 2000) }),
} satisfies Partial<Record<Method, z.ZodType>>

// The first line of a stream to the host that runs the commands (hostd/box/serve.ts): what the chat's host asks. The
// names are its own: the other one gives each container and image a name that no other one has (hostd/box/docker.ts).
const op = <O extends string, S extends z.ZodRawShape>(o: O, s: S) => P({ op: z.literal(o), ...s })
const image = chars(1, 300),
  size = z.number().int().min(0),
  part = P({ digest: z.string().regex(/^sha256:[0-9a-f]{64}$/), size })
const need = P({ cores: z.number().positive().max(4096), memory: size.optional() })
const imageParts = P({ mediaType: chars(1, 200), manifest: part, config: part, layers: z.array(part).max(200) })
export type ImageParts = z.infer<typeof imageParts> // what an image is made of
// Before an ask, on a stream between hosts that cannot reach each other (hostd/box/link.ts). relay: join it to that
// machine. from: whose it is, as the one that joins says.
export const boxHop = z.discriminatedUnion('op', [op('relay', { to: machineId }), op('from', { machine: machineId })])
export type BoxHop = z.infer<typeof boxHop>
const cells = z.number().int().min(1).max(5000),
  ttySize = { cols: cells, rows: cells }
// What goes to a terminal in a container: what is typed, in base64, or its new size.
export const boxTyped = z.union([P({ typed: z.string() }), P(ttySize)])
export type BoxTyped = z.infer<typeof boxTyped>
export const boxAsk = z.discriminatedUnion(
  'op',
  [
    op('state', { ping: z.literal(true).optional() }), // ping: only whether that hostd answers
    // held until the stream ends: a place among the commands that run there. project: what its human sees of it. build:
    // for the making of an image, one at a time and past the others' limit
    op('place', {
      name,
      project: chars(1, 300),
      workspace: chars(1, 200).optional(),
      sandbox: bool,
      build: bool.optional(),
      // one of the pool, by what it needs (protocol/pool.ts); none: a share of the host (HostSettings.box.max)
      need: need.optional(),
      cmd: chars(1, 300).optional(), // what its human sees of it
    }),
    op('room', {}), // what the host has for one more
    // then the image's bytes (hostd/box/image-pull.ts)
    op('load', { image, parts: imageParts }),
    op('create', { name, image, dir, work: dir.optional() }),
    op('up', { name }),
    op('remove', { name }),
    // an image that commit made here: the git tree that it has the files of
    op('image', { image }),
    op('commit', { name, image, project: chars(1, 200), tree: z.string().regex(/^[0-9a-f]{40,64}$/) }),
    op('leave', {}), // no chat there runs commands here any more
    // then stdin's bytes
    op('exec', {
      name,
      dir,
      argv: z.array(z.string()).min(1).max(1000),
      env: z.record(z.string().regex(/^[A-Za-z_]\w*$/), z.string()),
      ms: size.max(Duration.Day),
      stdin: size.optional(),
    }),
    // argv in a terminal of its own: a boxTyped a line comes after the ask, and what it shows after the answer. It goes on
    // with no place, and ends with the stream
    op('tty', { name, dir, argv: z.array(z.string()).min(1).max(1000), ...ttySize }),
    // then stdin's bytes; after the answer, what argv writes
    op('out', { name, dir, argv: z.array(z.string()).min(1).max(1000), stdin: size }),
    // then the bytes of the network (hostd/box/net.ts): of a container, or of the making of its image
    op('net', { name }),
    op('netImage', {}),
  ],
  { error: 'an op of a container' },
)
export type BoxAsk = z.infer<typeof boxAsk>
