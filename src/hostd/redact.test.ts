import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { git } from './git.ts'
import { capHead, capRedacted, redact, redactStored, redactStream, safeAt, secretLines } from './redact.ts'

// A secret and a second one that is a piece of it: replacing the piece changes the length inside the first.
const K = 'Zq7w-0123456789-mnbvcxlkjh' // shares no 6 characters with a ${secret:…} placeholder
const secrets = { K, PREFIX_TOKEN: K.slice(1, 9) }

const red = (s: string) => redact(s, secrets)

const lines = secretLines(secrets)

// Any 6 characters of K in a row.
const leak = (s: string, k = K) =>
  Array.from({ length: k.length - 5 }, (_, i) => k.slice(i, i + 6)).find((f) => s.includes(f)) ?? null

// redact over plain text: one row a case, the secrets as given.
test.each([
  [
    'overlapping secrets, both hidden',
    'x alpha-key-0123-beta-key y',
    { A: 'alpha-key-0123', B: '0123-beta-key' },
    'x ${secret:A}${secret:B} y',
  ],
  [
    'overlapping secrets, the second longer',
    'x alpha-key-0123-beta-key-long y',
    { A: 'alpha-key-0123', B: '0123-beta-key-long' },
    'x ${secret:A}${secret:B} y',
  ],
  ['a secret overlapping itself', 'aaaaaaaaaaaa', { A: 'aaaaaaaaa' }, '${secret:A}'],
  [
    'a secret holding another: whole; the other alone where it stands alone',
    `a ${K} b ${K.slice(1, 9)} c`,
    secrets,
    'a ${secret:K} b ${secret:PREFIX_TOKEN} c',
  ],
  [
    'adjacent secrets',
    'first-secretsecond-secret',
    { A: 'first-secret', B: 'second-secret' },
    '${secret:A}${secret:B}',
  ],
  [
    'secrets at the start and end',
    'first-secret mid second-secret',
    { A: 'first-secret', B: 'second-secret' },
    '${secret:A} mid ${secret:B}',
  ],
  ['the whole text a secret', 'first-secret', { A: 'first-secret' }, '${secret:A}'],
  [
    'one secret twice in a run, each named',
    'first-secretfirst-secret',
    { A: 'first-secret' },
    '${secret:A}${secret:A}',
  ],
  [
    'a CRLF secret in LF text, line by line',
    'a line-one-value\nb line-two-value\r\n',
    { C: 'line-one-value\r\nline-two-value' },
    'a ${secret:C:1}\nb ${secret:C:2}\r\n',
  ],
  ['a CRLF secret whole', 'line-one-value\r\nline-two-value', { C: 'line-one-value\r\nline-two-value' }, '${secret:C}'],
  ['unicode around a secret kept', 'é🦆 secret-value-1 🦆ü', { S: 'secret-value-1' }, 'é🦆 ${secret:S} 🦆ü'],
  ['unicode inside a secret', '🦆secret-🦆-value🦆', { S: 'secret-🦆-value' }, '🦆${secret:S}🦆'],
  ['whole secrets under 8 characters not matched', 'short and true', { S: 'short', T: 'true' }, 'short and true'],
])('redact: %s', (_, text, s, want) => expect(redact(text, s)).toBe(want))

test('a multi-line secret: whole, and each line of 4+ characters with a letter or digit wherever it is; braces and blank lines kept', () => {
  const pem = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nZm9v\n\n==\n-----END KEY-----'
  expect(redact(`x ${pem} y`, { P: pem })).toBe('x ${secret:P} y')
  expect(redact('got Zm9v and == and MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', { P: pem })).toBe(
    'got ${secret:P:3} and == and ${secret:P:2}',
  )
  const json = '{\n  "key": "abc",\n  "n": 1\n}'
  expect(redact('{\n  "x": 2\n}\n\n  "key": "abc",\n', { J: json })).toBe('{\n  "x": 2\n}\n\n  ${secret:J:2}\n')
  expect(secretLines({ J: json }).map(([n]) => n)).toEqual(['J', 'J:2', 'J:3'])
})

test('capRedacted: wherever the secret lies around the cut, head or tail, no part of it is kept', () => {
  const cap = 100
  for (let o = cap - K.length - 3; o <= cap + 3; o++) {
    expect([o, leak(capRedacted(`${'x'.repeat(o)}${K}${'y'.repeat(50)}`, red, cap, 'head'))]).toEqual([o, null])
    expect([o, leak(capRedacted(`${'y'.repeat(50)}${K}${'x'.repeat(o)}`, red, cap, 'tail'))]).toEqual([o, null])
    // the piece alone, cut through: redacted first, so not even it shows
    expect([
      o,
      leak(capRedacted(`${'x'.repeat(o)}${K.slice(1, 9)}${'y'.repeat(50)}`, red, cap, 'head'), K.slice(1, 9)),
    ]).toEqual([o, null])
  }
})

test('capRedacted and safeAt never split a surrogate pair', () => {
  const s = 'ab🦆cd'
  expect(capRedacted(s, (x) => x, 3, 'head', '')).toBe('ab')
  expect(capRedacted(s, (x) => x, 3, 'tail', '')).toBe('cd')
  expect(safeAt(s, [], 3, 'back')).toBe(2)
  expect(safeAt(s, [], 3, 'forward')).toBe(4)
})

test("safeAt: a window read a secret's length early, cut forward where no secret runs, then redacted, shows no part of one", () => {
  const tail = 64,
    more = K.length
  for (let d = -K.length; d <= tail; d++) {
    // K starts d characters after the window's start
    const win = `${'a'.repeat(50)}${K}${'y'.repeat(tail - d)}`.slice(-(tail + more))
    const out = red(win.slice(safeAt(win, lines, more, 'forward')))
    expect([d, leak(out)]).toEqual([d, null])
  }
})

test('safeAt: a raw cut moved back never splits a secret; one it falls in starts the kept part', () => {
  const s = `xx${K}yy`
  for (let p = 0; p <= s.length; p++) {
    const at = safeAt(s, lines, p, 'back')
    expect(at <= p && (at <= 2 || at >= 2 + K.length)).toBe(true)
    expect(leak(red(s.slice(0, at)))).toBeNull()
  }
  // overlapping secrets: a cut inside either moves off both
  const o = { A: 'alpha-key-0123', B: '0123-beta-key' },
    t = 'x alpha-key-0123-beta-key y'
  for (let p = 3; p < 25; p++)
    expect([p, safeAt(t, secretLines(o), p, 'back'), safeAt(t, secretLines(o), p, 'forward')]).toEqual([p, 2, 25])
})

test('stored text redacted again: a placeholder hostd wrote is never rewritten, so a second pass changes nothing', () => {
  const s = { K: 'abcdefghij\ncret\nsecr' }
  const once = redact('abcdefghij cret', s)
  expect(once).toBe('${secret:K:1} ${secret:K:2}')
  expect(redactStored(once, s)).toBe(once)
  // a value stored raw before it became a secret is hidden on the way out
  expect(redactStored(`${once} later-secret-1`, s, { L: 'later-secret-1' })).toBe(`${once} \${secret:L}`)
})

// Linear time, on this thread's CPU (under load the wall counts the waits for a core).
const cpuMs = (f: () => void) => {
  const t = process.threadCpuUsage()
  f()
  const { user, system } = process.threadCpuUsage(t)
  return (user + system) / 1000
}

test('linear: 1 MB of text with 50 secrets, and a 128K secret overlapping itself, each well under 100 ms', () => {
  const many = Object.fromEntries(
    Array.from({ length: 50 }, (_, i) => [`S${i}`, `secret-${i}-${'q'.repeat(i % 20)}-value`]),
  )
  const text = Array.from({ length: 20_000 }, (_, i) =>
    i % 1000 === 0 ? `line ${i} ${many[`S${i % 50}`]}\n` : `line ${i} of ordinary output here\n`,
  )
    .join('')
    .padEnd(1 << 20, 'x')
  redact(text, many) // warm
  let r = ''
  expect(cpuMs(() => (r = redact(text, many)))).toBeLessThan(100)
  expect(r).not.toContain('secret-0-')
  const n = 128 << 10,
    raw = 'a'.repeat(n),
    long = { K: 'a'.repeat(n / 2) }
  expect(
    cpuMs(() => {
      expect(safeAt(raw, secretLines(long), n / 2, 'back')).toBe(0)
      expect(redact(raw, long)).toBe('${secret:K}')
    }),
  ).toBeLessThan(100)
})

test("a git error keeps stderr raw, so a secret's edge whitespace still matches once redacted", async () => {
  const d = mkdtempSync(join(tmpdir(), 'dd-gitbin-'))
  writeFileSync(join(d, 'git'), '#!/bin/sh\nprintf "  edge-secret-1234  " >&2\nexit 1\n', { mode: 0o755 })
  const message = await git(d, ['worktree', 'list'], { PATH: `${d}:${process.env.PATH}` }).then(
    () => '',
    (e: Error) => e.message,
  )
  rmSync(d, { recursive: true, force: true })
  expect(redact(message, { K: '  edge-secret-1234  ' }).trim()).toBe('git worktree: ${secret:K}')
})

test('new text: placeholder-shaped text never shields a secret, whatever names it holds', () => {
  const OTHER = 'other-value-12'
  expect(redact('${secret:OTHER:1234567890}', { OTHER, TOKEN: '1234567890' })).toBe('${secret:OTHER:${secret:TOKEN}}')
  expect(redact('x ${secret:OTHER} y', { OTHER, TOKEN: '${secret:OTHER}' })).toBe('x ${secret:TOKEN} y')
  expect(redact('${secret:OTHER}${secret:OTHER}', { OTHER, TOKEN: '${secret:OTHER}' })).toBe(
    '${secret:TOKEN}${secret:TOKEN}',
  )
  expect(redact('${secret:DEADBEEF01234567}', { DEADBEEF01234567: 'zzzzzzzz1', TOKEN: 'DEADBEEF01234567' })).toBe(
    '${secret:${secret:TOKEN}}',
  )
  expect(
    redact('${secret:${secret:DEADBEEF01234567}}', { DEADBEEF01234567: 'zzzzzzzz1', TOKEN: 'DEADBEEF01234567' }),
  ).toBe('${secret:${secret:${secret:TOKEN}}}')
  expect(redact('${secret:K:12345678}', { K: 'abcd-line\nefgh-line', T: '12345678' })).toBe('${secret:K:${secret:T}}')
  expect(redact('before-${secret:OTHER}-after', { S: 'before-${secret:OTHER}-after', OTHER })).toBe('${secret:S}')
})

test("an agent's tool and approval input: its keys redacted as its values are (a secret's lines too), the first of two made equal kept; the event's own keys never", () => {
  const s = { TOKEN: 'DEADBEEF01234567', K: 'abcd\ntype\nefgh' }
  expect(
    redact(
      {
        type: 'tool_call',
        id: 't',
        name: 'x',
        input: { records: { DEADBEEF01234567: 'a', '${secret:TOKEN}': 'b' }, type: 'type' },
      } as { type: string },
      s,
    ) as unknown,
  ).toEqual({
    type: 'tool_call',
    id: 't',
    name: 'x',
    input: { records: { '${secret:TOKEN}': 'a' }, '${secret:K:2}': '${secret:K:2}' },
  })
  expect(
    redact(
      { type: 'approval_request', id: 'a', tool: 'x', input: [{ DEADBEEF01234567: 1 }] } as { type: string },
      s,
    ) as unknown,
  ).toEqual({ type: 'approval_request', id: 'a', tool: 'x', input: [{ '${secret:TOKEN}': 1 }] })
  expect(redact({ type: 'assistant_text', text: 'type' }, s)).toEqual({
    type: 'assistant_text',
    text: '${secret:K:2}',
  })
})

test('a multi-line secret streamed line by line or in small pieces: every line redacted as a line, none dropped', () => {
  const PEM = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nZm9vYmFy\n-----END KEY-----'
  const JSON_S = '{\n  "key": "abcdefghij",\n  "n": 12345\n}'
  for (const sec of [PEM, JSON_S]) {
    const text = `start\n${sec}\nafter\n`,
      byLine = text.split(/(?<=\n)/)
    const run = (pieces: string[]) => {
      let out = ''
      const push = redactStream(
        () => secretLines({ P: sec }),
        (s) => (out += s),
      )
      for (const p of pieces) push(p)
      push('', true)
      return out
    }
    const perLine = byLine.map((l) => redact(l, { P: sec })).join('')
    expect(run(byLine)).toBe(perLine)
    expect(run(Array.from(text.matchAll(/[\s\S]{1,5}/g), (m) => m[0]))).toBe(perLine)
    expect(run([text])).toBe(redact(text, { P: sec }))
  }
})

test("stored events redacted again: a tool input's key that became a secret since is hidden too", () => {
  const e = { type: 'tool_call', id: 't', name: 'x', input: { records: { DEADBEEF01234567: 'a' } } }
  expect(redactStored([e], { TOKEN: 'DEADBEEF01234567' }) as unknown).toEqual([
    { ...e, input: { records: { '${secret:TOKEN}': 'a' } } },
  ])
})

test('safeAt: between two adjacent whole secrets is a cut, so a text of nothing but secrets still keeps some', () => {
  const raw = '01234567'.repeat(100),
    lines = secretLines({ K: '01234567' })
  expect([
    safeAt(raw, lines, 404, 'back'),
    safeAt(raw, lines, 404, 'forward'),
    safeAt(raw, lines, 400, 'back'),
  ]).toEqual([400, 408, 400])
  expect(redact(raw.slice(0, safeAt(raw, lines, 404, 'back')), { K: '01234567' })).toBe('${secret:K}'.repeat(50))
})

test('capHead keeps the head of the redacted text, as redacting it all would: a long self-overlapping secret shrinks to its placeholder', () => {
  const ss = { K: 'SENSITIVE-'.repeat(100) },
    raw = `${ss.K.repeat(8)}\nUSEFUL ERROR: command failed with exit code 42`
  expect(capHead(raw, secretLines(ss), 4000)).toBe(capRedacted(raw, (x) => redact(x, ss), 4000, 'head'))
  expect(capHead(raw, secretLines(ss), 4000)).toContain('USEFUL ERROR')
  const dense = '01234567'.repeat(100_000) // longer than one piece: cut, marked
  expect(capHead(dense, secretLines({ K: '01234567' }), 4000)).toBe(
    capRedacted(dense, (x) => redact(x, { K: '01234567' }), 4000, 'head'),
  )
})

test('an event-shaped object inside an input has its keys redacted once, as every key below the input', () => {
  const ss = { K: 'abcdefghij\ncret\nsecr' }
  const e = redact(
    { type: 'tool_call', id: 'x', name: 'MCP', input: { type: 'tool_call', input: { abcdefghij: 'safe' } } },
    ss,
  ) as any
  expect(e).toEqual({
    type: 'tool_call',
    id: 'x',
    name: 'MCP',
    input: { type: 'tool_call', input: { '${secret:K:1}': 'safe' } },
  })
})
