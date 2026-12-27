import { z } from 'zod'

import { list, obj } from './external-schema.ts'
import { isAcpId } from './protocol/base.ts'
import { usesSecret } from './protocol/secret-ref.ts'
import { isStr, rule, str as s } from './settings-schema.ts'

// The ACP registry's file (agentclientprotocol.com/get-started/registry). Its values become paths, arguments and an
// agent's settings, so each is checked here. An entry that breaks a rule is left out, never the whole list.
const text = (what: string, ok: (v: string) => boolean) => rule<string>(what, (v) => isStr(v) && ok(v))
const version = text('a version', (v) => /^[0-9a-zA-Z][\w.+-]{0,99}$/.test(v))
const args = list(s).nullish()
// A ${secret:…} would hand one of the host's secrets to the agent.
const env = z
  .record(
    text('a variable name', (v) => /^[A-Za-z_]\w*$/.test(v)),
    text('a plain value', (v) => !usesSecret(v)),
  )
  .nullish()
const pkg = obj({
  package: text('a package with its version', (v) => /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@|==)\d[\w.+-]*$/i.test(v)),
  args,
  env,
})
const archive = obj({
  archive: text('an https address', (v) => /^https:\/\/[^\s]+$/.test(v) || v.startsWith('http://127.0.0.1:')),
  // a path in the archive
  cmd: text(
    'a path inside the archive',
    (v) => /^[^/\0-\x1f][^\0-\x1f]*$/.test(v) && !v.split('/').includes('..') && !/^[./]*$/.test(v),
  ),
  sha256: text('a sha256 in hex', (v) => /^[0-9a-f]{64}$/i.test(v)).nullish(),
  args,
  env,
})
export const registryAgent = obj({
  id: text('an id', (v) => isAcpId(`acp:${v}`)),
  name: text('a name', (v) => !!v.trim() && v.length <= 100),
  version,
  description: s.nullish(),
  website: s.nullish(),
  repository: s.nullish(),
  distribution: obj({ npx: pkg.nullish(), uvx: pkg.nullish(), binary: z.record(z.string(), archive).nullish() }),
})
export type RegistryAgent = z.infer<typeof registryAgent>
export const registryFile = obj({ agents: list(z.unknown()) })
