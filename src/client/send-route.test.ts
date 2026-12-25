import { expect, test } from 'bun:test'

import { routeSend, type SendCtx } from './send-route.ts'

// What Enter does with a chat's draft, in the app and the TUI alike (the human, 2026-12-16: where the two copies
// differed, the one that covers the need won: one send at a time of any kind, none while the host is down, none of an
// agent the host lacks but a shell command).
test('routeSend: each draft and state goes one way, or nowhere', () => {
  const ctx: SendCtx = {
    shell: false,
    more: false,
    sending: false,
    down: false,
    missing: false,
    plan: false,
    subchat: true,
    compactNote: true,
  }
  const cases: [string, Partial<SendCtx>, ReturnType<typeof routeSend>][] = [
    ['hello', {}, 'send'],
    ['  ', {}, null],
    ['', { more: true }, 'send'], // attachments alone
    ['!ls', { shell: true }, 'shell'],
    ['! ', { shell: true }, null],
    ['!ls', {}, 'send'], // not in shell mode (the app's paired device)
    ['/btw why?', {}, 'btw'],
    ['/btw', {}, null],
    ['/btw why?', { subchat: false }, null],
    ['/compact', {}, 'compact'],
    ['/compact', { plan: true }, 'compact'],
    ['/compact keep the schema', { plan: true }, 'compact'],
    ['/compact keep the schema', { compactNote: false }, 'send'], // a hostd before 0.14.0 would drop the words
    ['/compact keep this', { more: true }, 'send'], // the file would be lost
    ['/compactor', {}, 'send'],
    ['looks wrong', { plan: true }, 'deny'],
    ['/review', { plan: true }, 'send'],
    ['!ls', { shell: true, plan: true }, 'shell'],
    ['hello', { sending: true }, null],
    ['/btw why?', { sending: true }, null], // a second Enter while the aside forks
    ['/btw why?', { down: true }, null],
    ['!ls', { shell: true, sending: true }, null],
    ['hello', { down: true }, null],
    ['!ls', { shell: true, down: true }, null],
    ['hello', { missing: true }, null],
    ['!ls', { shell: true, missing: true }, 'shell'],
  ]
  for (const [text, c, want] of cases) expect([text, c, routeSend(text, { ...ctx, ...c })]).toEqual([text, c, want])
})
