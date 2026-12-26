// hostd's RPC params of commands on another host (params-schema.ts PARAMS), and what crosses a stream of theirs.
import { z } from 'zod'

import { chars, P, timeoutSec, token } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { isStr, machineId, peerHost, rule } from './settings-schema.ts'

// An environment, by the source's own word.
const name = rule<string>('a name', (v) => isStr(v) && /^[\w][\w.-]{0,199}$/.test(v))
export const LEND_PARAMS = {
  'lend.join': P({ machine: machineId }),
  'lend.use': P({ machine: machineId, to: machineId }),
  'lend.check': P({ executor: peerHost }),
  'lend.status': P({}),
  'lend.stop': P({ machine: machineId, name }),
  'lend.drop': P({ machine: machineId, name }),
  'remote.run': P({
    ...token,
    command: chars(1, 100_000).describe('A shell command (sh -c), run in the root of the workspace'),
    timeoutSec,
  }),
} satisfies Partial<Record<Method, z.ZodType>>

// The first line of a stream to the executor (hostd/lend-service.ts): what the source asks. The names are the source's
// own: the executor gives each container and image a name that no other one has (hostd/lend-docker.ts).
const op = <O extends string, S extends z.ZodRawShape>(o: O, s: S) => P({ op: z.literal(o), ...s })
const image = chars(1, 300),
  dir = rule<string>(
    'an absolute path',
    (v) => isStr(v) && /^\/[^\0]{1,4095}$/.test(v) && !v.split('/').includes('..'),
  ),
  size = z.number().int().min(0),
  part = P({ digest: z.string().regex(/^sha256:[0-9a-f]{64}$/), size })
const imageParts = P({ mediaType: chars(1, 200), manifest: part, config: part, layers: z.array(part).max(200) })
export type ImageParts = z.infer<typeof imageParts> // what an image is made of
export const lendAsk = z.discriminatedUnion(
  'op',
  [
    op('state', {}),
    // held until the stream ends: a place among the commands that run there. project: what its human sees of it
    op('place', { name, project: chars(1, 300) }),
    // then the image's bytes (hostd/image-pull.ts)
    op('load', { image, parts: imageParts }),
    op('create', { name, image, dir }),
    op('up', { name }),
    op('remove', { name }),
    // then stdin's bytes
    op('exec', {
      name,
      dir,
      argv: z.array(z.string()).min(1).max(1000),
      env: z.record(z.string().regex(/^[A-Za-z_]\w*$/), z.string()),
      ms: size.max(24 * 3_600_000),
      stdin: size.optional(),
    }),
    // then stdin's bytes; after the answer, what argv writes
    op('out', { name, dir, argv: z.array(z.string()).min(1).max(1000), stdin: size }),
    // then the bytes of the environment's network (hostd/lend-net.ts): of a box, or of the making of its image
    op('net', { name }),
    op('netImage', {}),
  ],
  { error: 'an op of an executor' },
)
export type LendAsk = z.infer<typeof lendAsk>
