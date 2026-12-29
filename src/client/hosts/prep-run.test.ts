import { expect, test } from 'bun:test'

import { feed, type Session, session, type St } from './prep-run.ts'

// What Prepare server's terminal session says, chunk by chunk (the chunk's index is its time): hosts/prep.sh's step
// marks, the Tailscale step's own marks, a login link and when the first one came, the password prompt it waits on.
type Want = Partial<Pick<Session, 'marks' | 'ask' | 'link' | 'linkAt'>> & { ts?: St[] }
const cases: [string, string[], Want][] = [
  ['a mark split across chunks', ['@@duckdock beg', 'in user\r\n@@duckdock end user 0\n'], { marks: { user: 'ok' } }],
  [
    'a mark before a long output in one chunk',
    [`@@duckdock begin pkg\n@@duckdock end pkg 0\n${'x'.repeat(5000)}\n`],
    { marks: { pkg: 'ok' } },
  ],
  ['a step that fails', ['@@duckdock begin pkg\n@@duckdock end pkg 100\n'], { marks: { pkg: 'fail' } }],
  [
    "Tailscale's marks go to its own row",
    ['@@duckdock begin tailscale\n@@duckdock end tailscale 0\n'],
    { marks: {}, ts: ['run', 'ok'] },
  ],
  ['sudo asks without "for"', ['[sudo] password: '], { ask: '[sudo] password' }],
  ['sudo asks for a user', ['[sudo] password for deploy: '], { ask: '[sudo] password for deploy' }],
  ["passwd's new password", ['Changing password.\nNew password: '], { ask: 'New password' }],
  ['a line after a prompt clears it', ['[sudo] password for deploy: ', '\r\n'], { ask: '' }],
  ['a prompt stays while its line is open', ['Password: ', '***'], { ask: 'Password' }],
  [
    'a Tailscale link',
    ['To authenticate, visit:\n\n\thttps://login.tailscale.com/a/1f2e3d\n'],
    { link: 'https://login.tailscale.com/a/1f2e3d', linkAt: 0 },
  ],
  [
    'a headscale link',
    ['started\n', '\thttps://hs.example.com/register/nodekey:abcd\n'],
    { link: 'https://hs.example.com/register/nodekey:abcd', linkAt: 1 },
  ],
  ['a link on the open line waits', ['https://login.tailscale.com/a/1f2e3d'], { link: '', linkAt: null }],
  [
    "a new link keeps the first one's time",
    ['https://login.tailscale.com/a/one\n', 'x\n', 'https://login.tailscale.com/a/two\n'],
    { link: 'https://login.tailscale.com/a/two', linkAt: 0 },
  ],
]

test('prep-run feed: marks, prompts and links from the terminal session', () => {
  for (const [name, chunks, want] of cases) {
    let s = session()
    const ts: St[] = []
    chunks.forEach((c, i) => {
      const r = feed(s, c, i)
      s = r.s
      ts.push(...r.ts)
    })
    const { ts: wantTs = [], ...rest } = want
    expect({ name, ...Object.fromEntries(Object.keys(rest).map((k) => [k, s[k as keyof Session]])), ts }).toEqual({
      name,
      ...rest,
      ts: wantTs,
    })
  }
})
