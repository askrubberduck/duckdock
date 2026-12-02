import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement, useState } from 'react'

import { expandChips } from '../../client/quotes.ts'
import { key, state } from '../../client/store.ts'
import { pendingMatched } from '../../client/transcript.ts'
import { asSessionId } from '../../ids.ts'
import type { Att } from '../attach.tsx'
import type { PendingSend } from '../hooks/use-composer.ts'
import { useQuotes } from '../quote.tsx'
import { chatActs, type ChatDeps } from './chat.ts'

function sendHarness(initial = '', atts: Att[] = []) {
  let draft = initial
  let curAtts = [...atts]
  const sending = new Set<string>()
  const pending: (PendingSend | null)[] = []
  let curPending: PendingSend | null = null
  let pulses = 0
  let done = Promise.withResolvers<void>()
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
    get settled() {
      return done.promise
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
        if (on) {
          sending.add(k)
          done = Promise.withResolvers<void>()
        } else {
          sending.delete(k)
          done.resolve()
        }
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
test('a send while a plan waits denies it with the text; its images go with the deny; !shell runs', async () => {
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
  while (calls.length < 2) await Bun.sleep(1)
  expect(calls.map(([m]) => m)).toEqual(['blob.write', 'session.approve'])
  expect(calls[1]![1]).toMatchObject({ decision: 'deny', images: [{ name: 'a.png', token: 't' }] })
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
      out: (x: string) => expandChips(x, [{ kind: 'quote', n: 1, text: 'a chip' }]),
      clear: () => cleared++,
    },
    call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), {}),
  } as unknown as ChatDeps
  chatActs(deps).send()
  expect(h.draft).toBe('')
  expect(cleared).toBe(1)
  expect(h.pulses).toBe(1)
  await h.settled
  expect(calls).toEqual([['session.send', { rid: expect.any(String), session: 's1', text: 'see\n> a chip\n\nwhy?' }]])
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
      save: () => ({ chips: [{ kind: 'quote', n: 1, text: 'q' }] }),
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
  await h.settled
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
  await h.settled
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

test('batched rollback restores original quote even when a deleted quote lingers in state', async () => {
  const k = 'h/s-quote-rollback'
  const drafts = new Map([[k, '']])
  let quotes!: ReturnType<typeof useQuotes>
  let setDraft!: (text: string) => void
  function Probe() {
    const [text, setText] = useState('')
    setDraft = (next) => {
      drafts.set(k, next)
      setText(next)
    }
    quotes = useQuotes(
      k,
      text,
      { current: null },
      (to, f) => {
        const next = f(drafts.get(to) ?? '')
        drafts.set(to, next)
        setText(next)
      },
      (to) => drafts.get(to) ?? '',
    )
    return createElement('text', null, text)
  }
  const view = await act(() => testRender(createElement(Probe), { width: 20, height: 2 }))
  try {
    await act(() => {
      quotes.add('A, original quote')
    })
    await act(() => {
      quotes.comment({ path: 'f.ts', range: { start: 2, end: 2 }, text: 'A, a comment' })
    })
    expect(drafts.get(k)).toBe('[Quote #1] [Comment #1] ')
    const gate = Promise.withResolvers<unknown>()
    const h = sendHarness(drafts.get(k)!)
    const deps = {
      ...h.deps,
      draftFor: k,
      text: drafts.get(k)!,
      setDraft: (_to: string | undefined, v: string | ((was: string) => string)) =>
        setDraft(typeof v === 'function' ? v(drafts.get(k) ?? '') : v),
      draftNow: () => drafts.get(k) ?? '',
      cur: { key: k, host: { name: 'h', connected: true }, session: { id: 's1' } },
      wsRow: { host: { name: 'h' } },
      quotes,
      call: async () => gate.promise,
    } as unknown as ChatDeps
    await act(() => {
      chatActs(deps).send()
    })
    // Human adds quote B while send is in flight, then deletes its tag so draft is empty again
    await act(() => {
      quotes.add('B, deleted quote')
    })
    await act(() => {
      setDraft('')
    })
    await act(async () => {
      gate.reject(new Error('send refused'))
      await gate.promise.catch(() => {})
      await h.settled
    })
    expect(quotes.out(drafts.get(k)!)).toContain('A, original quote')
    expect(quotes.out(drafts.get(k)!)).toContain('`f.ts:2`\n> A, a comment')
    expect(quotes.out(drafts.get(k)!)).not.toContain('B, deleted quote')
  } finally {
    await act(() => view.renderer.destroy())
  }
})

test('upload completion snapshots baseSeq before deferred React state updater runs', async () => {
  const sid = asSessionId('s-base-seq')
  const k = key('h', sid)
  const att: Att = { name: 'a.png', mime: 'image/png', bytes: 3, data: 'AAAA', n: 1, url: '' }
  const deferred: ((was: PendingSend | undefined) => PendingSend | null)[] = []
  let curPending: PendingSend | null = null
  const gate = Promise.withResolvers<unknown>()
  const sendCalled = Promise.withResolvers<void>()
  const h = sendHarness('look [Image #1]', [att])
  state.events.set(k, [{ type: 'user', session: sid, seq: 1, ts: 1, text: 'earlier' }])
  try {
    const deps = {
      ...h.deps,
      draftFor: k,
      cur: { key: k, host: { name: 'h', connected: true }, session: { id: sid } },
      wsRow: { host: { name: 'h' } },
      quotes: { out: (x: string) => x, clear() {} },
      setPendingSend: (
        _to: string | undefined,
        v: PendingSend | null | ((was: PendingSend | undefined) => PendingSend | null),
      ) => {
        if (typeof v === 'function') deferred.push(v)
        else curPending = v
      },
      call: async (_h: string, m: string) => {
        if (m === 'blob.write') return { token: 't' }
        // Simulate hostd broadcasting the matching user event before React flushes the queued updater
        state.events.set(k, [
          { type: 'user', session: sid, seq: 1, ts: 1, text: 'earlier' },
          {
            type: 'user',
            session: sid,
            seq: 2,
            ts: 2,
            text: 'look [Image #1]',
            images: [{ id: 'i1', mime: 'image/png', bytes: 3 }],
          },
        ])
        sendCalled.resolve()
        return gate.promise
      },
    } as unknown as ChatDeps
    chatActs(deps).send()
    await sendCalled.promise
    // Flush queued React state updaters only after the real user event (seq 2) is already in state.events
    for (const fn of deferred) curPending = fn(curPending ?? undefined)
    expect(curPending).not.toBeNull()
    expect(curPending!.baseSeq).toBe(1)
    expect(
      pendingMatched(state.events.get(k)!, {
        text: curPending!.text,
        baseSeq: curPending!.baseSeq,
        uploading: curPending!.progress !== null,
        attsCount: curPending!.atts.length,
      }),
    ).toBe(true)
    gate.resolve({})
    await h.settled
  } finally {
    state.events.delete(k)
  }
})

test('a mid-turn send marks pendingSend as queued and rolls back draft on failure', async () => {
  const gate = Promise.withResolvers<unknown>()
  const h = sendHarness('follow up')
  const deps = {
    ...h.deps,
    cur: {
      key: 'h/s1',
      host: { name: 'h', connected: true },
      session: { id: 's1', status: 'working', queue: [{ id: 'q0' }] },
    },
    wsRow: { host: { name: 'h' } },
    quotes: { out: (x: string) => x, clear() {} },
    call: () => gate.promise,
  } as unknown as ChatDeps
  chatActs(deps).send()
  expect(h.pending[0]).toMatchObject({ text: 'follow up', queued: true, rid: expect.any(String) })
  gate.reject(new Error('queue full'))
  await h.settled
  expect(h.pending.at(-1)).toBeNull()
  expect(h.draft).toBe('follow up')
})

test('queueAct edit appends to the live draft rather than overwriting text typed during the RPC', async () => {
  const gate = Promise.withResolvers<{ text: string; droppedAttachments?: number }>()
  let liveDraft = 'old draft'
  let focused = 0
  const h = sendHarness(liveDraft)
  const deps = {
    ...h.deps,
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1', status: 'working' } },
    input: { current: { focus: () => focused++ } },
    setDraft: (_k: string | undefined, v: string | ((was: string) => string)) => {
      liveDraft = typeof v === 'function' ? v(liveDraft) : v
    },
    call: () => gate.promise,
  } as unknown as ChatDeps
  const p = chatActs(deps).queueAct('q1', 'edit')
  liveDraft = 'typed during rpc'
  gate.resolve({ text: 'returned from queue', droppedAttachments: 1 })
  await p
  expect(liveDraft).toBe('typed during rpc\n\nreturned from queue')
  expect(focused).toBe(1)
})
