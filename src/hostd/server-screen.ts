// hostd's handler of a workspace's screen (server.ts).
import type { createScreens } from './screens.ts'
import type { Handlers, Sock } from './server.ts'
import type { End } from './splice.ts'

export const screenHandlers = (screens: ReturnType<typeof createScreens>, raw: (s: Sock) => End) =>
  ({
    'screen.attach': async (p, s) => {
      const run = await screens.attach(p) // first: a refusal leaves s an RPC connection
      run(raw(s))
      return {}
    },
  }) satisfies Pick<Handlers, 'screen.attach'>
