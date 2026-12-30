import type { Database } from 'bun:sqlite'

import type { Inbound } from '../../messengers/port.ts'
import type { secretStore } from '../settings/secrets.ts'
import { createBotMail } from './mail.ts'

// A bot's mail whose messages go to take in turn. false: nobody deals with it, as if hostd died there.
export function mailTo(
  db: Database,
  tokens: ReturnType<typeof secretStore>,
  take: (e: Inbound) => unknown,
  on = () => true,
) {
  const mail = createBotMail({
    db,
    tokens,
    on,
    redact: (s) => s,
    changed() {},
    got(kind) {
      for (const e of mail.undone(kind)) {
        if (take(e) === false) return
        mail.done(kind, e.id)
      }
    },
  })
  return mail
}
