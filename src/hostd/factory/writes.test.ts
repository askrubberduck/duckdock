// The tracker writes (factory/writes.ts): a line chat's tracker writes through the gate. Scripted agents, a fake gh,
// the tracker as a relaying client.
import { afterEach, describe, expect, test } from 'bun:test'

import { type FactoryDecision, type GateVerdict, type TrackerArgs, waitIdOf } from '../../protocol.ts'
import { act, aTick, cleanup, fakeGh, line, type Mode, seats, until } from '../hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// A line chat's tracker writes (factory/factory.ts write): from its item in any live state, each a row of one FP-<n> at the
// gate unless a [[factory.writes]] rule covers it; the go writes the checked rows in order (applied, or dropped at a
// tracker error naming what ran), refused for a row whose ticket changed since. Scripted agents, a fake gh, the tracker
// as a relaying client has it (hostd-harness tracker).
describe("a line chat's tracker writes", () => {
  // ENG-1 on the line in mode, its builder's token in hand; the project trusted (a write is one). wrote: the writes the
  // tracker took (the line's own moves and status comments left out).
  async function builder(mode: Mode = 'hang', factory: object = {}) {
    const l = await line(mode, factory)
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
    const wrote: [string, TrackerArgs][] = []
    l.tk.write = (op, args) => {
      if (op === 'move' && args.state === 'started') return {}
      if (op === 'comment' && args.text?.startsWith('duckdock factory:')) return { id: 'status' }
      wrote.push([op, args])
      return op === 'comment' ? { id: 'c1' } : op === 'move' ? { state: 'Done' } : {}
    }
    await l.enqueue('ENG-1')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const write = <T = { proposed: string; why: string }>(op: string, args: object) =>
      l.c.call<T>('tracker.call', { token, op, args })
    const gate = (key: string, verdict: GateVerdict, more: object = {}) =>
      act(l.c, l.p.id, key, { do: verdict, ...more })
    return { ...l, token, wrote, write, gate }
  }

  test("from working and waiting-human a chat's writes are rows of one FP-<n>; a finished item's chat is refused", async () => {
    const { c, p, reach, item, write, token } = await builder()
    await reach('ENG-1', 'build')
    expect(await write('comment', { key: 'ENG-1', text: 'Waiting on M2.' })).toEqual({
      proposed: 'FP-1',
      why: 'no [[factory.writes]] rule',
    })
    expect(
      (await write('edit', { key: 'ENG-2', body: 'Kind: research\n\nx\n\n## Acceptance criteria\n- ok' })).proposed,
    ).toBe('FP-1')
    await act(c, p.id, 'ENG-1', { do: 'stop' })
    await reach('ENG-1', 'hold')
    expect((await write('link', { key: 'ENG-1', relates: ['ENG-2'] })).proposed).toBe('FP-1')
    const fp = await item('FP-1')
    expect(fp).toMatchObject({ state: 'proposed', spawnedFrom: 'ENG-1', source: 'agent' })
    expect(fp.writes!.map((w) => [w.op, w.args.key, w.parts ?? null])).toEqual([
      ['comment', 'ENG-1', null],
      ['edit', 'ENG-2', ['kind']],
      ['link', 'ENG-1', null],
    ])
    expect(fp.writes![1]!.was).toMatchObject({
      title: 'do it',
      body: 'Kind: code\n\nx\n\n## Acceptance criteria\n- ok',
    })
    expect(fp.prompt).toStartWith('Tracker: comment ENG-1 (+2)\n\n1. comment ENG-1\n   Waiting on M2.\n2. edit ENG-2\n')
    await expect(write('comment', { key: 'ENG-1', text: ' ' })).rejects.toThrow(
      'args.text must be 1 to 30000 characters',
    )
    await act(c, p.id, 'ENG-1', { do: 'drop' })
    await reach('ENG-1', 'dropped')
    await expect(write('comment', { key: 'ENG-1', text: 'late' })).rejects.toThrow(
      'ticket_comment: this chat builds no item now',
    )
    await expect(c.call('factory.propose', { token, title: 't', prompt: 'p' })).rejects.toThrow(
      'factory_propose: this chat builds no item now',
    )
  }, 30_000)

  test("from reviewing and from pr a chat's write goes to the gate, and so does its proposal", async () => {
    const i = await builder('commit', { ...seats(1) })
    await i.reach('ENG-1', 'review')
    expect((await i.write('move', { key: 'ENG-1', state: 'done' })).why).toBe('a move is never auto')
    expect(
      (await i.c.call<{ key: string }>('factory.propose', { token: i.token, title: 'after', prompt: 'do after' })).key,
    ).toBe('FP-2')
    const r = await builder('commit')
    await r.reach('ENG-1', 'pr')
    expect(
      (await r.write('create', { items: [{ ref: 'a', title: 'Follow-up', body: '', parent: 'ENG-1' }] })).proposed,
    ).toBe('FP-1')
    expect((await r.item('FP-1')).prompt).toBe(
      'Tracker: create Follow-up\n\n1. create Follow-up\n   - a: Follow-up (parent ENG-1)',
    )
  }, 30_000)

  test('the go writes the checked rows in order, the edit held to its ticket as proposed; applied with what ran, one note to the chat', async () => {
    const { a, c, p, reach, item, write, gate, wrote, list } = await builder()
    await reach('ENG-1', 'build')
    await write('comment', { key: 'ENG-1', text: 'one' })
    const seen = waitIdOf(await item('FP-1'), 'go')
    await write('comment', { key: 'ENG-3', text: 'skipped' })
    // a go on the batch as it was before its last row
    await expect(
      c.call('factory.act', { project: p.id, key: 'FP-1', wait: seen, act: { do: 'go' } }),
    ).rejects.toMatchObject({ kind: 'stale' })
    await write('edit', { key: 'ENG-2', title: 'Better' })
    await expect(gate('FP-1', 'go', { rows: [3] })).rejects.toThrow('rows must be distinct rows of FP-1, 0 to 2')
    await expect(gate('FP-1', 'defer', { rows: [0] })).rejects.toThrow('unknown setting act.rows')
    await expect(gate('FP-1', 'research')).rejects.toThrow(
      'FP-1 is a batch of tracker writes, applied on go and never run',
    )
    await gate('FP-1', 'go', { rows: [2, 0] })
    const fp = await reach('FP-1', 'applied')
    expect(fp.reason).toBe('commented ENG-1, edited ENG-2')
    expect(wrote.map(([op, x]) => [op, x.key])).toEqual([
      ['comment', 'ENG-1'],
      ['edit', 'ENG-2'],
    ])
    expect(wrote[1]![1]).toMatchObject({ title: 'Better', was: { title: 'do it' }, mapped: true })
    expect(fp.writes!.map((w) => w.done ?? null)).toEqual(['commented ENG-1', null, 'edited ENG-2'])
    expect(
      await until(() => a.sends.find((x) => x.startsWith('duckdock factory: FP-1')) ?? null, 10_000, 'the note'),
    ).toBe('duckdock factory: FP-1, your tracker writes, applied: commented ENG-1, edited ENG-2.')
    expect((await list()).log.filter((l) => l.key === 'FP-1').map((l) => `${l.from} ${l.to}`)).toEqual([
      'null proposed',
      'proposed queued',
      'queued applied',
    ])
    // the next write opens a new batch: FP-1 waits no more
    expect((await write('comment', { key: 'ENG-1', text: 'two' })).proposed).toBe('FP-2')
    expect((await item('ENG-1')).state).toBe('build')
  }, 30_000)

  test('a tracker error stops the rest, dropped naming what ran; a row whose ticket changed since refuses the go', async () => {
    const { tk, reach, item, write, gate, wrote } = await builder()
    await reach('ENG-1', 'build')
    await write('comment', { key: 'ENG-1', text: 'one' })
    await write('link', { key: 'ENG-1', blockedBy: ['ENG-2'] })
    await write('comment', { key: 'ENG-1', text: 'never' })
    const was = tk.write!
    tk.write = (op, x) => {
      if (op === 'link') throw new Error('jira: 400 nope')
      return was(op, x)
    }
    await gate('FP-1', 'go')
    expect((await reach('FP-1', 'dropped')).reason).toBe('tracker: jira: 400 nope; ran: commented ENG-1')
    expect(wrote.map(([op]) => op)).toEqual(['comment'])
    tk.write = was
    await write('edit', { key: 'ENG-4', body: 'new' })
    await write('comment', { key: 'ENG-1', text: 'fine' })
    tk.put('ENG-4', 'changed by someone') // its updatedAt moves
    await expect(gate('FP-2', 'go')).rejects.toThrow(
      'row 1 (ENG-4): changed in the tracker since the proposal; look at it again, then check it',
    )
    const fp = await item('FP-2')
    expect([fp.state, fp.writes!.map((w) => !!w.changed)]).toEqual(['proposed', [true, false]])
    await gate('FP-2', 'go') // every row not changed
    expect((await reach('FP-2', 'applied')).reason).toBe('commented ENG-1')
  }, 30_000)

  test('a changed row checked again goes on its ticket as it is now; an edit shows its fresh diff first', async () => {
    const { tk, reach, item, write, gate, wrote } = await builder()
    await reach('ENG-1', 'build')
    await write('edit', { key: 'ENG-4', body: 'new' })
    await write('comment', { key: 'ENG-1', text: 'fine' })
    tk.put('ENG-4', 'changed by someone')
    tk.put('ENG-1', 'changed too')
    await expect(gate('FP-1', 'go', { rows: [0, 1] })).rejects.toThrow('changed in the tracker since the proposal')
    expect((await item('FP-1')).writes!.map((w) => !!w.changed)).toEqual([true, true])
    // the human saw both changed and checks them: the comment re-based, the edit's diff made again and refused once
    await expect(gate('FP-1', 'go', { rows: [0, 1] })).rejects.toThrow(
      'row 1 (ENG-4): its ticket changed; its diff is fresh, look at it again',
    )
    const ws = (await item('FP-1')).writes!
    expect([ws.map((w) => !!w.changed), ws[0]!.was!.body]).toEqual([[false, false], tk.views.get('ENG-4')!.body])
    await gate('FP-1', 'go', { rows: [0, 1] })
    expect((await reach('FP-1', 'applied')).reason).toBe('edited ENG-4, commented ENG-1')
    expect(wrote.map(([op]) => op)).toEqual(['edit', 'comment'])
  }, 30_000)

  test('a [[factory.writes]] rule applies a covered write at once and journals it; others, and every move, go to the gate', async () => {
    const rules = [
      { ops: ['comment', 'link'], on: 'own' },
      { ops: ['edit'], parts: ['kind', 'criteria'], on: 'own' },
    ]
    const { c, p, tk, reach, item, write, wrote } = await builder('hang', { writes: rules })
    await reach('ENG-1', 'build')
    const eng5 = (code: string, intro: string) =>
      `Kind: code\n\n\`\`\`\n## Acceptance criteria\n- ${code}\n\`\`\`\n\n## Acceptance criteria\n${intro}:\n- a`
    tk.put('ENG-5', eng5('an example', 'In the EU'), { parent: 'ENG-1' }) // a subtask: its own too
    expect(await write<unknown>('comment', { key: 'ENG-1', text: 'seen' })).toEqual({ id: 'c1' })
    expect(await write<unknown>('comment', { key: 'ENG-5', text: 'sub' })).toEqual({ id: 'c1' })
    expect(
      await write<unknown>('edit', { key: 'ENG-1', body: 'Kind: research\n\nx\n\n## Acceptance criteria\n- ok' }),
    ).toEqual({})
    expect(wrote.map(([op, x]) => [op, x.key])).toEqual([
      ['comment', 'ENG-1'],
      ['comment', 'ENG-5'],
      ['edit', 'ENG-1'],
    ])
    const why = async (body: string) => (await write('edit', { key: 'ENG-5', title: 'New', body })).why
    expect(await why(eng5('another', 'In the EU'))).toBe('no rule covers edit of title, body on ENG-5') // code is text
    expect(await why(eng5('an example', 'In the US'))).toBe('no rule covers edit of title, criteria on ENG-5')
    expect((await write('comment', { key: 'ENG-9', text: 'other' })).why).toBe(
      "no rule covers comment on ENG-9 (not ENG-1's own)",
    )
    expect((await write('move', { key: 'ENG-1', state: 'done' })).why).toBe('a move is never auto')
    expect([(await item('FP-1')).writes!.length, wrote.length]).toEqual([4, 3])
    const ds = await c.call<FactoryDecision[]>('factory.decisions', { project: p.id })
    expect(
      ds
        .filter((d) => d.subject === 'write')
        .map((d) => [d.key, d.matter, d.by])
        .reverse(),
    ).toEqual([
      ['ENG-1', 'commented ENG-1', 'rule 1'],
      ['ENG-1', 'commented ENG-5', 'rule 1'],
      ['ENG-1', 'edited ENG-1', 'rule 2'],
    ])
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { writes: [{ ops: ['move'], on: 'own' }] } } }),
    ).rejects.toThrow('a list of "edit", "comment", "link", "create"')
  }, 30_000)

  test('a create applied files every ticket, a refused link named and the next row run; one that stopped drops it; a row changed while the go waited in the queue stops there', async () => {
    const { c, p, tk, reach, item, write, gate, wrote } = await builder()
    await reach('ENG-1', 'build')
    const items = [
      { ref: 'a', title: 'A', body: '' },
      { ref: 'b', title: 'B', body: '', parent: 'a' },
    ]
    tk.create = (xs) => ({
      created: xs.map((x, n) => ({ ref: x.ref, key: `ENG-${42 + n}`, url: `https://tracker.test/ENG-${42 + n}` })),
    })
    await write('create', { items })
    await gate('FP-1', 'go')
    expect((await reach('FP-1', 'applied')).reason).toBe('created ENG-42, ENG-43')
    const made = { created: [{ ref: 'a', key: 'ENG-44', url: '' }], error: 'no "relates to" link' }
    tk.create = () => ({ ...made, unlinked: true })
    await write('create', { items: [items[0]] })
    await write('comment', { key: 'ENG-1', text: 'after' })
    await gate('FP-2', 'go')
    expect((await reach('FP-2', 'applied')).reason).toBe('created ENG-44 (no "relates to" link), commented ENG-1')
    for (const [fp, out, reason] of [
      ['FP-3', { ...made, error: '503' }, 'tracker: 503; ran: created ENG-44'], // an outage among its links
      ['FP-4', { created: [] }, 'tracker: created 0 of 1; ran: nothing'], // no mapping: none made, no error
    ] as const) {
      tk.create = () => out
      await write('create', { items: [items[0]] })
      await write('comment', { key: 'ENG-1', text: 'never' })
      await gate(fp, 'go')
      expect((await reach(fp, 'dropped')).reason).toBe(reason)
    }
    await write('comment', { key: 'ENG-2', text: 'stale' })
    await c.call('factory.halt', { project: p.id, on: true })
    await gate('FP-5', 'go')
    tk.put('ENG-2', 'changed meanwhile')
    await c.call('factory.halt', { project: p.id, on: false })
    expect((await reach('FP-5', 'dropped')).reason).toBe(
      'row 1 (ENG-2) changed in the tracker since the proposal; ran: nothing',
    )
    expect((await item('FP-5')).writes![0]!.changed).toBe(true)
    expect(wrote.map(([op, x]) => [op, x.key])).toEqual([['comment', 'ENG-1']])
  }, 30_000)

  test('two edits of one ticket in a go: the second held to the ticket as the first left it; a change by another mid-batch stops the rest', async () => {
    const { tk, reach, write, gate, wrote } = await builder()
    await reach('ENG-1', 'build')
    const rec = tk.write!
    tk.write = (op, x) => {
      // a tracker: an edit lands, refused when the ticket is not as its was says
      const v = tk.views.get(x.key!)!
      if (op === 'edit') {
        if (x.was && (x.was.title !== v.ticket.title || x.was.body !== v.body))
          throw new Error(`${x.key} changed in the tracker since the question was asked`)
        tk.views.set(x.key!, {
          ...v,
          ticket: { ...v.ticket, title: x.title ?? v.ticket.title, updatedAt: new Date().toISOString() },
          body: x.body ?? v.body,
        })
      }
      if (op === 'comment' && x.key === 'ENG-3') tk.put('ENG-2', 'edited by someone') // another's write meanwhile
      return rec(op, x)
    }
    await write('edit', { key: 'ENG-2', title: 'Better' })
    await write('edit', { key: 'ENG-2', body: 'New body' })
    await gate('FP-1', 'go')
    expect((await reach('FP-1', 'applied')).reason).toBe('edited ENG-2, edited ENG-2')
    expect(wrote.map(([, x]) => x.was?.title)).toEqual(['do it', 'Better'])
    wrote.length = 0
    await write('comment', { key: 'ENG-2', text: 'one' })
    await write('comment', { key: 'ENG-3', text: 'two' })
    await write('move', { key: 'ENG-2', state: 'done' })
    await gate('FP-2', 'go')
    expect((await reach('FP-2', 'dropped')).reason).toBe(
      'row 3 (ENG-2) changed in the tracker since the proposal; ran: commented ENG-2, commented ENG-3',
    )
    expect(wrote.map(([op, x]) => `${op} ${x.key}`)).toEqual(['comment ENG-2', 'comment ENG-3'])
  }, 30_000)

  test("the line's own writes to a ticket (its status comment, a link of this batch) are no change since; another's, any field, is", async () => {
    const { c, p, tk, reach, write, gate, wrote } = await builder()
    await reach('ENG-1', 'build')
    const rec = tk.write!
    tk.write = (op, x) => {
      // a tracker: every write moves the tickets it touches on
      for (const k of [x.key, ...(x.relates ?? [])])
        if (k && tk.views.has(k)) {
          const v = tk.views.get(k)!
          tk.views.set(k, { ...v, ticket: { ...v.ticket, updatedAt: new Date().toISOString() } })
        }
      return rec(op, x)
    }
    await write('link', { key: 'ENG-1', relates: ['ENG-2'] }) // moves ENG-2 on too
    await write('comment', { key: 'ENG-2', text: 'after the link' })
    await write('comment', { key: 'ENG-1', text: 'after its status' })
    await act(c, p.id, 'ENG-1', { do: 'stop' }) // its status comment rewritten
    await reach('ENG-1', 'hold')
    await aTick()
    await gate('FP-1', 'go')
    expect((await reach('FP-1', 'applied')).reason).toBe('linked ENG-1, commented ENG-2, commented ENG-1')
    await write('move', { key: 'ENG-2', state: 'done' })
    const v = tk.views.get('ENG-2')!
    tk.views.set('ENG-2', {
      ...v,
      ticket: { ...v.ticket, assignee: 'someone', updatedAt: new Date(Date.now() + 1000).toISOString() },
    }) // another's, outside the text
    await expect(gate('FP-2', 'go')).rejects.toThrow('row 1 (ENG-2): changed in the tracker since the proposal')
    expect(wrote.filter(([op]) => op === 'move').length).toBe(0)
  }, 30_000)
})
