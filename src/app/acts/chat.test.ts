import { expect, test } from 'bun:test'

import { expandQuotes } from '../../client/quotes.ts'
import type { Att } from '../attach.tsx'
import type { PendingSend } from '../hooks/use-composer.ts'
import { chatActs, type ChatDeps } from './chat.ts'

function sendHarness(initial = '', atts: Att[] = []) {
  let draft = initial
  let curAtts = [...atts]
  const sending = new Set<string>()
  const pending: (PendingSend | null)[] = []
  let curPending: PendingSend | null = null
  let pulses = 0
  return {
    get draft() {
      return draft
    },
    set draft(v: string) {
      draft = v
    },
    get atts() {
      return curAtts
    },
    get pulses() {
      return pulses
    },
    pending,
    sending,
    deps: {
      draftFor: 'h/s1',
      text: initial,
      setDraft: (_k: string | undefined, v: string | ((was: string) => string)) => {
        draft = typeof v === 'function' ? v(draft) : v
      },
      draftNow: () => draft,
      isSending: (k: string | undefined) => !!k && sending.has(k),
      setSending: (k: string | undefined, on: boolean) => {
        if (!k) return
        if (on) sending.add(k)
        else sending.delete(k)
      },
      setPendingSend: (
        _k: string | undefined,
        v: PendingSend | null | ((was: PendingSend | undefined) => PendingSend | null),
      ) => {
        curPending = typeof v === 'function' ? v(curPending ?? undefined) : v
        pending.push(curPending)
      },
      pulseSend: () => pulses++,
      att: {
        atts: curAtts,
        clear: () => {
          curAtts = []
        },
        restore: (xs: Att[]) => {
          if (!curAtts.length) curAtts = [...xs]
        },
      },
    },
  }
}

// A message sent while a plan waits is a comment on it: the plan is denied with the text, never approved, and the
// agent keeps planning; images cannot go with it.
test('a send while a plan waits denies it with the text; its images follow the deny; !shell runs', async () => {
  const calls: [string, unknown][] = []
  const deps = (atts: Att[], text = 'why sqlite?') => {
    const h = sendHarness(text, atts)
    return {
      ...h.deps,
      cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
      wsRow: { host: { name: 'h' } },
      pending: { id: 'pl1' },
      thePlan: '1. do it',
      bang: text.startsWith('!'),
      quotes: { out: (x: string) => x, clear() {} },
      call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), m === 'blob.write' ? { token: 't' } : {}),
    } as unknown as ChatDeps
  }
  chatActs(deps([])).send()
  await Bun.sleep(0)
  expect(calls).toEqual([['session.approve', { session: 's1', id: 'pl1', decision: 'deny', message: 'why sqlite?' }]])
  calls.length = 0
  chatActs(deps([{ mime: 'image/png', data: 'AAAA', name: 'a.png', bytes: 3, n: 1, url: '' }])).send()
  while (calls.length < 3) await Bun.sleep(1)
  expect(calls.map(([m]) => m)).toEqual(['blob.write', 'session.approve', 'session.send'])
  calls.length = 0
  chatActs(deps([], '!ls')).send() // a shell command runs as ever
  await Bun.sleep(0)
  expect(calls).toEqual([['session.shell', { session: 's1', command: 'ls' }]])
})

// Quotes from the transcript (sel-pop.tsx) go out as markdown, each chip in place; sent, they clear.
test('a send expands its quotes and clears them immediately (optimistic)', async () => {
  const calls: [string, unknown][] = []
  let cleared = 0
  const h = sendHarness('see [Quote #1] why?')
  const deps = {
    ...h.deps,
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
    wsRow: { host: { name: 'h' } },
    quotes: {
      out: (x: string) => expandQuotes(x, [{ n: 1, text: 'a chip' }]),
      clear: () => cleared++,
    },
    call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), {}),
  } as unknown as ChatDeps
  chatActs(deps).send()
  expect(h.draft).toBe('')
  expect(cleared).toBe(1)
  expect(h.pulses).toBe(1)
  await Bun.sleep(0)
  expect(calls).toEqual([['session.send', { session: 's1', text: 'see\n> a chip\n\nwhy?' }]])
  expect(h.pending.at(-1)).toBeNull()
})

test('session.send clears optimistically, reports upload progress, and rolls back on RPC failure', async () => {
  const gate = Promise.withResolvers<unknown>()
  const att: Att = {
    mime: 'image/png',
    data: 'AAAA',
    name: 'shot.png',
    bytes: 3,
    n: 1,
    url: 'data:image/png;base64,AAAA',
  }
  const h = sendHarness('look [Image #1]', [att])
  let restoredQuotes = 0
  const deps = {
    ...h.deps,
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
    wsRow: { host: { name: 'h' } },
    quotes: {
      out: (x: string) => x,
      save: () => ({ added: [{ n: 1, text: 'q' }] }),
      clear() {},
      restore: () => restoredQuotes++,
    },
    call: async (_h: string, m: string) => (m === 'blob.write' ? { token: 't' } : gate.promise),
  } as unknown as ChatDeps
  chatActs(deps).send()
  expect(h.draft).toBe('')
  expect(h.atts).toEqual([])
  expect(h.sending.has('h/s1')).toBe(true)
  expect(h.pending[0]).toMatchObject({ text: 'look [Image #1]', atts: [att] })
  gate.reject(new Error('offline'))
  await Bun.sleep(5)
  expect(h.sending.has('h/s1')).toBe(false)
  expect(h.pending.at(-1)).toBeNull()
  expect(h.draft).toBe('look [Image #1]')
  expect(h.atts).toEqual([att])
  expect(restoredQuotes).toBe(1)
})

test('a failed send does not overwrite a new draft typed meanwhile', async () => {
  const gate = Promise.withResolvers<unknown>()
  const h = sendHarness('first')
  const deps = {
    ...h.deps,
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
    wsRow: { host: { name: 'h' } },
    quotes: { out: (x: string) => x, clear() {} },
    call: async () => gate.promise,
  } as unknown as ChatDeps
  chatActs(deps).send()
  h.draft = 'new message'
  gate.reject(new Error('boom'))
  await Bun.sleep(5)
  expect(h.draft).toBe('new message')
})

// A reply typed in the selection's popup goes at once, the quote first; the composer's draft is not touched.
test('replyQuote sends the quote and its answer and leaves the draft', async () => {
  const calls: [string, unknown][] = []
  let drafts = 0
  const h = sendHarness('a draft')
  const deps = {
    ...h.deps,
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
    setDraft: () => drafts++,
    call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), {}),
  } as unknown as ChatDeps
  expect(await chatActs(deps).replyQuote('the line', '  ')).toBe(false)
  expect(await chatActs(deps).replyQuote('the line', 'why?')).toBe(true)
  expect(calls).toEqual([['session.send', { session: 's1', text: '> the line\n\nwhy?' }]])
  expect(drafts).toBe(0)
})
