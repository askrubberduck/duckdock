import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import { kindLine, type KindLine } from '../client/kind-line.ts'
import { decision, kindChats, stand } from '../client/lane-fixture.ts'
import { roundLine } from '../client/lane.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { chatLane } from '../client/ticket-lane.ts'
import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { because, needOf, type FactoryItem, type Need, type FactoryReview, type Session } from '../protocol.ts'
import { LineQuestion, Verdict } from './chat-cards.tsx'
import { all, html, settle } from './factory-harness.tsx'
import { EventCard, Findings, KindPin, laneFeed, LanePin, NeedCard, TaskCard, useLane, type Lane } from './lane.tsx'

// useLane in OpenTUI's test renderer (as factory-harness), the lane read without a DOM.
async function mount(client: never, s: Session) {
  client = { on: () => () => {}, ...(client as object) } as never // a test's client without hostd's notifications
  const v: { lane: Lane | null; need: ReactNode } = { lane: null, need: null }
  function Host() {
    v.lane = useLane(client, 'local', s, { tracker: false })
    v.need = v.lane && NeedCard({ lane: v.lane }) // its hooks are Host's
    return <text>lane</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r, 80)
  return { v, settle: () => settle(r, 80), done: () => r.renderer.destroy() }
}

test("a ticket's chat shows the pin and the task card first; a chat without a ticket shows none", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const local = state.hosts.find((h) => h.name === 'local')!,
    chat = (id: string) => local.sessions.find((s) => s.id === id)!
  const m = await mount(client, chat('f00e')) // ENG-166's builder (mock)
  const pin = html(
    <LanePin
      pin={m.v.lane!.pin}
      mine
      open={() => {}}
    />,
  )
  expect(pin).toContain('data-ticket="ENG-166"')
  expect(pin).toContain('needs you: a question to you')
  const feed = laneFeed(m.v.lane!, [])
  expect(all(feed.head).some((e) => e.type === TaskCard)).toBe(true)
  // a park's needs-you card: in the feed of the chat running the item only; another on its branch has the pin
  const parked = (mine: boolean) =>
    laneFeed(
      {
        ...m.v.lane!,
        mine,
        pin: { ...m.v.lane!.pin, need: { kind: 'hold', by: 'human', id: '1', why: because('other', { text: 'x' }) } },
      },
      [],
    ).cards.some((c) => c.key === 'lane-need')
  expect([parked(true), parked(false)]).toEqual([true, false])
  m.done()
  const none = await mount(client, chat('b004')) // no branch
  expect(none.v.lane).toBeNull()
  none.done()
})

test("answering needs-you from the chat's card clears it in the chat and in the Factory's queue", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: unknown[] = []
  let refused = false
  const call = (h: string, m: string, p: any) => {
    if (m === 'factory.act' && !refused)
      return ((refused = true), sent.push(['refused']), Promise.reject(new Error("the line's question is closed"))) // the first: refused
    return (
      m !== 'factory.list' && sent.push([m, p]),
      (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
    )
  }
  const client = { tickets: mockTickets(), call } as never
  const s = state.hosts.find((h) => h.name === 'local')!.sessions.find((x) => x.id === 'f00e')!
  const m = await mount(client, s)
  expect(m.v.lane!.pin.need?.kind).toBe('question')
  // the question's own card (chat-cards.tsx LineQuestion, as Needs you's), its field and button: refused, the text stays
  const card = all(m.v.need).find((e) => e.type === LineQuestion)!
  let qel: ReactNode
  function Q() {
    qel = LineQuestion(card.props)
    return <text>q</text>
  }
  const q = await testRender(<Q />, { width: 20, height: 2 })
  const qsettle = () =>
    act(async () => {
      await Bun.sleep(30)
      await q.renderOnce()
    })
  const field = () => all(qel).find((e) => e.type === 'input')!,
    button = () => all(qel).find((e) => e.type === 'button')!
  await act(async () => field().props.onChange({ target: { value: 'Drop legacy_id.' } }))
  await qsettle()
  await act(async () => button().props.onClick())
  await qsettle()
  expect(sent).toEqual([['refused']])
  expect(field().props.value).toBe('Drop legacy_id.')
  await act(async () => button().props.onClick())
  await qsettle()
  await m.settle()
  expect(sent).toEqual([
    ['refused'],
    [
      'factory.act',
      { project: 'p1', key: 'ENG-166', wait: expect.any(String), act: { do: 'answer', text: 'Drop legacy_id.' } },
    ],
  ])
  expect(field().props.value).toBe('')
  q.renderer.destroy()
  expect(m.v.lane!.pin.need).toBeNull() // re-read after the answer: the pin's banner is gone
  expect(m.v.need).toBeNull()
  // and by the same needOf the item owes the human nothing on hostd's own list
  const list = (await mock.call('local', 'factory.list', {})) as { items: FactoryItem[] }
  expect(list.items.filter((i) => needOf(i)).map((i) => i.key)).not.toContain('ENG-166')
  m.done()
})

test("a review round card is one line (its findings counted, a click away); its findings: file:line, status, the reviewer's conversation", async () => {
  const mock = createMockClient()
  const [r1, r2] = (await mock.call('local', 'factory.reviews', {
    project: asProjectId('p1'),
    key: 'ENG-160',
  })) as FactoryReview[]
  const line = html(<EventCard c={{ k: 'review', ts: r1!.ts, r: r1! }} />) // an open finding too: closed
  expect(line).toContain('Review r1')
  expect(line).toContain('codex-reviewer')
  expect(line).toContain('CHANGES')
  expect(line).toContain('1 fixed · 1 open')
  expect(line).not.toContain('class="eb"')
  const h = html(<Findings r={r1!} />) // what a click opens
  expect(h).toMatch(
    /fixed<\/span><span class="what">legacy_id is dropped from the header<\/span><span class="loc mono">src\/export.ts:41/,
  )
  expect(h).toMatch(
    /open<\/span><span class="what">no test covers 10k rows<\/span><span class="loc mono">src\/export.test.ts:12/,
  )
  expect(h).toContain('href="https://github.com/me/demo/pull/48#pullrequestreview-1"')
  const h2 = html(<EventCard c={{ k: 'review', ts: r2!.ts, r: r2! }} />) // all clear: one line
  expect(h2).toContain('changed since r1: 2 files')
  expect(h2).toContain('APPROVE')
  expect(h2).not.toContain('class="eb"')
})

// DD-55: the lane's cards are the Factory's: a failed review's card (one line, closed) opens on the Verdict, a
// dispute's need is the Dispute card (its evidence too), the criterion marks look.ts's.
test("the lane's review card and dispute need are the Factory's Verdict and Dispute", async () => {
  const v = {
    run: 1,
    round: 1,
    sha: '9c41d02',
    pass: false,
    notes: 'slow',
    ts: 1,
    criteria: [
      { id: 'c1', text: 'writes v1', pass: true, evidence: '12 pass' },
      { id: 'c2', text: 'under 1 s', pass: false, evidence: '1.8 s' },
    ],
  }
  const line = html(<EventCard c={{ k: 'reviewers', ts: 1, pass: false, why: null, v }} />)
  expect(line).toContain('criteria 1/2')
  expect(line).not.toContain('class="eb"')
  const h = html(
    <Verdict
      criteria={v.criteria}
      notes={v.notes}
      open
    />,
  )
  expect(h).toContain('class="fac-verdict" data-verdict="1/2" data-pass="false" open=""')
  expect(h).toContain('<b class="err">✕</b> under 1 s<pre>1.8 s</pre>')
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const s = state.hosts.find((h) => h.name === 'local')!.sessions.find((x) => x.id === 'f00e')!
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, s)
  const need: Need = {
    kind: 'dispute',
    by: 'human',
    id: '1',
    since: 1,
    criterion: 'c2',
    text: 'under 1 s',
    why: 'another ticket',
    evidence: '1.8 s',
  }
  const lane = {
    ...m.v.lane!,
    item: {
      ...m.v.lane!.item!,
      waits: [need],
    },
    pin: {
      ...m.v.lane!.pin,
      need,
    },
  }
  const d = html(<NeedCard lane={lane} />)
  expect(d).toContain('class="decision fac-dispute" role="region" aria-label="disputes c2"')
  expect(d).toContain('⚖ The builder disputes c2: “under 1 s”')
  expect(d).toContain('another ticket')
  expect(d).toContain('1.8 s')
  expect(d).toContain('>Keep</button>')
  m.done()
})

test("the Ticket tab's question shows the builder's options; a pick fills the answer", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const s = state.hosts.find((h) => h.name === 'local')!.sessions.find((x) => x.id === 'f00e')!
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, s)
  const need: Need = {
    kind: 'question',
    by: 'human',
    id: '1',
    since: 1,
    text: 'Keep the v1 columns?',
    options: [{ label: 'Keep them', description: 'v1 readers go on' }, { label: 'Drop legacy_id' }],
  }
  const d = html(
    <NeedCard
      lane={{ ...m.v.lane!, pin: { ...m.v.lane!.pin, need } }}
      compact
    />,
  )
  expect(d).toContain('>1. Keep them</button>')
  expect(d).toContain('>2. Drop legacy_id</button>')
  m.done()
})

// The human's decision (2026-12-19): what a product suggests stands with the question or the dispute, on its card and in
// the builder's own chat, where the question has its own card.
test('a suggested answer beside the question and the dispute: Confirm sends the decision', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const s = state.hosts.find((h) => h.name === 'local')!.sessions.find((x) => x.id === 'f00e')!
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, s)
  const question: Need = { kind: 'question', by: 'human', id: '1', since: 1, text: 'Keep v1?' },
    dispute: Need = {
      kind: 'dispute',
      by: 'human',
      id: '1',
      since: 1,
      criterion: 'c2',
      text: 'x',
      why: 'y',
      evidence: '',
    },
    rules = { kind: 'ruling', by: 'human', id: '9', decision: 9 } as Need,
    ruling = decision({
      id: 9,
      pending: true,
      outcome: 'confirm',
      verdict: 'answer',
      text: 'keep them',
      reason: 'v1 reads',
    })
  const sent: unknown[] = []
  for (const need of [question, dispute]) {
    const lane = {
      ...m.v.lane!,
      mine: true,
      ruling: { ...ruling, subject: need.kind as 'question' | 'dispute' },
      act: async (a: unknown) => void sent.push(a),
      item: { ...m.v.lane!.item!, waits: [need, rules] },
      pin: { ...m.v.lane!.pin, need },
    }
    expect(html(<NeedCard lane={lane} />)).toMatch(/v1 reads<\/div><pre>keep them<\/pre>.*>Confirm<.*>No</)
    const own = laneFeed(lane, []).cards.filter((c) => c.key === 'lane-need')
    expect(own).toHaveLength(1)
    expect(html(own[0]!.node)).toContain('>Confirm<')
    expect(html(<NeedCard lane={{ ...lane, item: { ...lane.item, waits: [need] } }} />)).not.toContain('>Confirm<')
  }
  m.done()
})

// DD-55: the lane's document to accept is Needs you's DocCard (facts.test), its document in full.
test("the lane's accept need is the Factory's DocCard, with the document", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const s = state.hosts.find((h) => h.name === 'local')!.sessions.find((x) => x.id === 'f00e')!
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, s)
  const need: Need = { kind: 'step', by: 'human', id: '1', outcomes: ['accept', 'reject'] }
  const lane = {
    ...m.v.lane!,
    item: {
      ...m.v.lane!.item!,
      waits: [need],
      ...stand('accept'),
      acceptor: 'human' as const,
      result: 'Cache the lookup per request.',
    },
    pin: { ...m.v.lane!.pin, need },
  }
  const d = html(<NeedCard lane={lane} />)
  expect(d).toContain('class="decision fac-doc-card"')
  expect(d).toContain(
    `<span class="fac-untrusted">Document by the line&#x27;s agent: untrusted text, shown, never run.</span><div class="fac-doc">`,
  )
  expect(d).toContain('Cache the lookup per request.')
  expect(d).toContain('>Accept</button>')
  expect(
    html(
      <NeedCard
        lane={lane}
        compact
      />,
    ),
  ).not.toContain('fac-doc"') // the Ticket tab's: its head alone
  // a project's step: its question and its outcomes as its settings have them, plain text
  const own: Need = { ...need, outcomes: ['ok', 'redo'], question: 'Does <b>it</b> fit?' }
  const step = html(
    <NeedCard lane={{ ...lane, item: { ...lane.item, result: null }, pin: { ...lane.pin, need: own } }} />,
  )
  for (const x of ['Does &lt;b&gt;it&lt;/b&gt; fit?', '>ok</button>', '>redo</button>']) expect(step).toContain(x)
  m.done()
})

// A failed review parked past retries: Rework is the card's primary, with a note, over the failed criteria and their
// evidence; To PR turns To PR anyway.
test("a parked review fail's card: Rework primary with the criteria, its click sends rework and the note", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const s = state.hosts.find((h) => h.name === 'local')!.sessions.find((x) => x.id === 'f00e')!
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, s)
  const sent: unknown[] = []
  const lane: Lane = {
    ...m.v.lane!,
    act: (a) => (sent.push(a), Promise.resolve()),
    item: {
      ...m.v.lane!.item!,
      ...stand('hold'),
      why: because('reviewFailed', { ids: 'c2' }),
      waits: [{ kind: 'hold', by: 'human', id: '1', why: because('reviewFailed', { ids: 'c2' }) }],
      verdict: {
        run: 1,
        round: 1,
        sha: '9c41d02',
        pass: false,
        notes: '',
        ts: 1,
        criteria: [
          { id: 'c1', text: 'writes v1', pass: true, evidence: '12 pass' },
          { id: 'c2', text: 'under 1 s', pass: false, evidence: '1.8 s' },
        ],
      },
    },
    pin: {
      ...m.v.lane!.pin,
      need: { kind: 'hold', by: 'human', id: '1', why: because('other', { text: 'review failed: c2' }) },
    },
  }
  expect(html(<NeedCard lane={lane} />)).toMatch(/under 1 s<pre>1.8 s<\/pre>[\s\S]*class="btn sm solid">Rework</)
  let el: ReactNode
  function C() {
    el = NeedCard({ lane })
    return <text>c</text>
  }
  const r = await testRender(<C />, { width: 20, height: 2 })
  const redraw = () => act(async () => void (await r.renderOnce()))
  await act(async () =>
    all(el)
      .find((e) => e.type === 'input')!
      .props.onChange({ target: { value: 'mind the edge' } }),
  )
  await redraw()
  await act(async () =>
    all(el)
      .find((e) => e.type === 'button' && e.props.children === 'Rework')!
      .props.onClick(),
  )
  expect(sent).toEqual([{ do: 'rework', note: 'mind the edge' }])
  r.renderer.destroy()
  m.done()
})

test('the round under way: one line, no time, how many reviewers passed', () => {
  const h = html(<EventCard c={{ k: 'reviewing', ts: Infinity, round: 2, seat: 1, seats: 2 }} />)
  expect(h).toContain(`${t('lane.card.reviewers')} ${roundLine({ round: 2, seat: 1, seats: 2 })}`)
  expect(h).not.toContain('title=') // no time: it is not over
})

// DD-173: a line chat's kind line, each chat it names a link that opens that chat; the human's chat no one checks: none.
test("the kind line: a builder, a factory reviewer, a role and a review's reviewer, each chat named a link", () => {
  const k = kindChats(createMockClient().hosts()[0]!.sessions[0]!)
  const pin = (l: KindLine) =>
    html(
      <KindPin
        line={l}
        open={() => {}}
        mine
        ticket={() => {}}
      />,
    )
  const line = (s: Session, ss = k.all) => {
    const l = kindLine(s, ss, chatLane(s, { items: [k.item], log: [] }, null))!
    return { l, text: pin(l).replace(/<[^>]+>/g, '') }
  }
  expect(line(k.builder).text).toBe(
    '⚙ builderDD-29· r2 · passed: 1 of 3◐ reviewingChecked by: reviewer 2 r2 · review r1 ✕',
  )
  expect(line(k.builder).l.by.map((c) => c.id)).toEqual(['r2', 'c1'] as never)
  expect(line(k.reviewer).text).toBe('⚙ reviewer 2 r2checks DD-29 Flakes under load')
  expect(line(k.role).text).toBe('⚙ role · architectquestion from DD-29 Flakes under loadawaits an answer')
  expect(line(k.check).text).toBe('◇ review r1checks DD-29 Flakes under load')
  expect([line(k.reviewer).l.of?.id, line(k.role).l.of?.id, line(k.check).l.of?.id]).toEqual([
    'b1',
    'b1',
    'b1',
  ] as never)
  expect(pin(line(k.check).l)).toContain('<button class="link">DD-29 Flakes under load</button>')
  expect(kindLine({ ...k.role, kind: 'chat' }, k.all)).toBeNull()
  // in the pin's place: its needs-you and Answer ride on the line
  const parked = {
    ...line(k.builder).l,
    need: { kind: 'hold', by: 'human', id: '1', why: because('other', { text: 'tests fail' }) } as const,
  }
  expect(pin(parked)).toMatch(/needs you: tests fail<\/span><button class="btn sm solid">Answer<\/button>/)
  // an archived checker stays among them (its link opens it, as the sidebar's archive does)
  expect(line(k.builder, [k.builder, { ...k.reviewer, archivedAt: 1 }]).text).toContain('Checked by: reviewer 2 r2')
  // an earlier round's reviewer is not among them; a review's rounds count apart
  const before = { ...k.reviewer, id: 'r0' as Session['id'], check: { round: 1, pass: true } }
  expect(line(k.builder, [...k.all, before]).l.by.map((c) => c.name)).toEqual(['reviewer 2 r2', 'review r1 ✕'])
  // the chat it checks gone: the title it knows, else "removed chat", as text
  const gone = line(k.check, [k.check])
  expect(gone.text).toBe('◇ review r1checks DD-29 Flakes under load')
  expect(pin(gone.l)).toContain('<span>DD-29 Flakes under load</span>')
  expect(line({ ...k.check, title: 'mine' }, []).text).toBe('◇ mine r1checks removed chat')
})
