import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement, useState } from 'react'

import type { Att } from '../../client/composer-domain.ts'
import type { PendingSend } from '../../client/composer-domain.ts'
import type { Handoff } from '../../client/handoff.ts'
import type { Placed } from '../../client/new-ws.ts'
import { expandChips } from '../../client/quotes.ts'
import { key, state } from '../../client/store.ts'
import { pendingMatched } from '../../client/transcript.ts'
import { asProjectId, asSessionId } from '../../ids.ts'
import { until } from '../../test-hostd.ts'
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
      quotes: { out: (x: string) => x, clear() {}, save() {}, restore() {} },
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
      save() {},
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
    quotes: { out: (x: string) => x, clear() {}, save() {}, restore() {} },
    call: async () => gate.promise,
  } as unknown as ChatDeps
  chatActs(deps).send()
  h.draft = 'new message'
  gate.reject(new Error('boom'))
  await h.settled
  expect(h.draft).toBe('new message')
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
      quotes: { out: (x: string) => x, clear() {}, save() {}, restore() {} },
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
    quotes: { out: (x: string) => x, clear() {}, save() {}, restore() {} },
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

// A waiting plan's Hand off, in the app: the place opens the new-chat form with the plan, and its typed comment; Send
// there starts the chat, with no text too. Nothing starts before, and a failed start keeps the plan and the text.
test("a plan's hand-off: the form opens with the plan and the comment; a failed send keeps both, the next one starts it", async () => {
  const calls: [string, string, unknown][] = []
  const drafts = new Map([['h/s1', 'use [Quote #1]']]),
    plans = new Map<string, Handoff>(),
    did: unknown[] = []
  let refuse = true
  const deps = (o: object) =>
    ({
      ...sendHarness().deps,
      text: '',
      setDraft: (k: string, v: string | ((was: string) => string)) =>
        drafts.set(k, typeof v === 'function' ? v(drafts.get(k) ?? '') : v),
      draftNow: (k: string) => drafts.get(k) ?? '',
      setSending: (k: string, on: boolean) => void (on || did.push(['sent', k])),
      quotes: {
        out: (x: string) => x.replace('[Quote #1]', 'a quote'),
        clear: (k: string) => did.push(['unquote', k]),
        save() {},
        restore() {},
      },
      form: {
        setHandoff: (k: string, v: Handoff | null) => (v ? plans.set(k, v) : plans.delete(k)),
        att: { restore() {} },
      },
      createWs: async (host: string, p: { id: string }) => (did.push(['ws', host, p.id]), { id: 'w9' }),
      pickWs: (host: string, ws: string) => did.push(['pick', host, ws]),
      setCompose: (on: boolean) => did.push(['compose', on]),
      pickChat: (host: string, s: { id: string }) => did.push(['chat', host, s.id]),
      call: async (h: string, m: string, p: unknown) => {
        calls.push([h, m, p])
        if (m === 'session.create' && refuse) throw new Error('refused')
        return m === 'session.list' ? [{ id: 's1', planSeq: 4 }, { id: 'n1' }] : { id: 'n1' }
      },
      ...o,
    }) as unknown as ChatDeps
  const s1 = { id: 's1', title: 'Cache', workspace: { id: 'w1', projectId: 'p1' } }
  chatActs(
    deps({
      draftFor: 'h/s1',
      text: 'use [Quote #1]',
      cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: s1 },
      pending: { id: 'pl1', seq: 4 },
      thePlan: '1. do it',
    }),
  ).handPlan({ host: 'far', project: asProjectId('p2') })
  const settled = () => until(() => did.some((x) => (x as unknown[])[0] === 'sent'))
  await settled()
  expect(calls).toEqual([]) // nothing starts
  expect(did).toEqual([
    ['ws', 'far', 'p2'],
    ['unquote', 'h/s1'],
    ['compose', true],
    ['sent', 'h/s1'],
  ])
  expect([drafts.get('h/s1'), drafts.get('new:far/w9')]).toEqual(['', 'use a quote'])
  const form = () =>
    chatActs(
      deps({
        composing: true,
        draftFor: 'new:far/w9',
        handoff: plans.get('new:far/w9'),
        text: drafts.get('new:far/w9'),
        wsRow: { host: { name: 'far' }, ws: { id: 'w9' } },
        at: { host: { name: 'far' }, project: { id: 'p2' } },
        pickSel: { agent: 'codex', model: '' },
        pickOpts: {},
        perm: '',
        plan: 'on',
      }),
    ).send()
  did.length = 0
  form()
  await settled()
  expect([drafts.get('new:far/w9'), plans.size]).toEqual(['use a quote', 1])
  refuse = false
  drafts.set('new:far/w9', '') // an empty comment goes too
  calls.length = did.length = 0
  form()
  await settled()
  expect(calls.map(([h, m]) => [h, m])).toEqual([
    ['h', 'session.list'],
    ['far', 'session.create'],
    ['far', 'session.list'],
    ['h', 'session.approve'],
  ])
  expect(calls[1]![2]).toMatchObject({
    workspace: 'w9',
    agent: 'codex',
    plan: false,
    from: 's1',
    handed: { plan: '1. do it', title: 'Cache' },
  })
  expect(did).toContainEqual(['chat', 'far', 'n1'])
  expect(plans.size).toBe(0)
})

// The New workspace screen (no workspace row): the place is made as the chat starts. A failed start keeps the
// workspace made, and the retry reuses it (review of the screen: a retry made a second one). Sent empty: the workspace
// alone, then open.
test('the New workspace screen: a failed start keeps its workspace for the retry; sent empty, the workspace alone', async () => {
  const calls: [string, unknown][] = [],
    did: unknown[] = []
  let place: Placed = { spot: 'new', at: { k: 'create', params: { mode: 'worktree' } } },
    refuse = true
  const send = (text: string) =>
    chatActs({
      ...sendHarness(text).deps,
      draftFor: 'new:far/p2',
      composing: true,
      at: { host: { name: 'far' }, project: { id: 'p2' } },
      pickSel: { agent: 'claude', model: '' },
      pickOpts: {},
      perm: '',
      plan: '',
      place,
      setPlace: (p: Placed) => (place = p),
      quotes: { out: (x: string) => x, clear() {}, save() {}, restore() {} },
      pickWs: (host: string, ws: string) => did.push(['pick', host, ws]),
      createWs: async (host: string, p: { id: string }, v: unknown) => (did.push(['ws', host, p.id, v]), { id: 'w7' }),
      pickChat: (host: string, s: { id: string }) => did.push(['chat', host, s.id]),
      setCompose() {},
      call: async (_h: string, m: string, p: unknown) => {
        calls.push([m, p])
        if (m === 'session.create' && refuse) throw new Error('refused')
        return m === 'session.list' ? [] : m === 'workspace.create' ? { id: 'w7' } : { id: 'n1' }
      },
    } as unknown as ChatDeps).send()
  send('fix it')
  await until(() => calls.some(([m]) => m === 'session.create'))
  await until(() => place.at.k === 'workspace')
  expect<unknown>(place.at).toEqual({ k: 'workspace', id: 'w7' })
  refuse = false
  calls.length = 0
  send('fix it')
  await until(() => did.some((x) => (x as unknown[])[0] === 'chat'))
  expect(calls.filter(([m]) => m === 'workspace.create')).toEqual([])
  expect(calls.find(([m]) => m === 'session.create')![1]).toMatchObject({ workspace: 'w7', prompt: 'fix it' })
  place = { spot: 'new', at: { k: 'create', params: { mode: 'worktree' } } }
  calls.length = did.length = 0
  send('')
  await until(() => did.length > 0)
  expect(calls).toEqual([])
  expect(did).toEqual([['ws', 'far', 'p2', { mode: 'worktree' }]]) // createWs: the old dialog's notice and flash
})
