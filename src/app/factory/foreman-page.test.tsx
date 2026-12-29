import { afterEach, expect, test } from 'bun:test'

import { type ReactElement, type ReactNode } from 'react'

import { factoryScreen } from '../../client/factory-screen.ts'
import { createMockClient } from '../../client/mock.ts'
import { resetStore, state } from '../../client/store.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { host, html } from '../phone-harness.tsx'
import { ForemanPage } from './foreman-page.tsx'
import { all } from './harness.tsx'

afterEach(resetStore)

test('the foreman’s one talk: an answer’s step and an order act on the human’s press alone; a refused question stays in its field', async () => {
  const c = createMockClient(),
    sent: unknown[] = [],
    opened: string[] = []
  state.hosts = c.hosts()
  // two tasks that can start: one can go before the other
  await c.call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' })
  const { projects } = factoryScreen(
    { local: await c.call('local', 'factory.list', {}) },
    { connected: ['local'], projectsOf: () => state.hosts[0]!.projects, sessionsOf: () => [] },
    Date.now(),
  )
  let down = true
  const call = (h: string, m: string, p: object) => {
    if (m !== 'factory.chat' && m !== 'factory.chat_facts') sent.push([m, p])
    return down ? Promise.reject(new Error('connection lost')) : c.call(h, m as never, p as never)
  }
  const none = () => {}
  const v = await host(() => (
    <ForemanPage
      client={{ call } as never}
      hosts={['local']}
      card={false}
      rev=""
      projects={projects}
      toks={[]}
      asks={[]}
      pick={(k) => void opened.push(k)}
      form={none as never}
      open={none}
      queueAll={none}
      kept={null}
      aside={null}
      notesAt={() => ''}
      err=""
      setUp={none}
      levels={none}
      changed={none}
      openChat={none}
    />
  ))
  // a talk's line holds no state: its own elements are read too
  const parts = (n: ReactNode = v.el()): ReactElement<any>[] =>
    all(n).flatMap((e) => (e.props.answer && typeof e.type === 'function' ? parts((e.type as any)(e.props)) : [e]))
  const show = async () => (await v.settle(), await v.settle(), html(v.el())),
    find = (f: (e: ReactElement<any>) => unknown) => parts().find(f)!.props,
    press = async (label: string) => (
      find((e) => e.type === 'button' && html(e).includes(label)).onClick(),
      await show()
    ),
    say = () => find((e) => e.props.ask && 'can' in e.props)
  expect(await show()).toContain('connection lost')
  expect(say().can).toBe(false)
  down = false // a read that failed is tried again
  for (const end = Date.now() + 8000; !say().can; await v.settle())
    if (Date.now() > end) throw new Error('the talk never came back')
  down = true
  expect(await say().ask('remember: no releases')).toBe(false) // the field keeps its words
  expect(await show()).toContain('connection lost')
  down = false
  sent.length = 0
  expect(await say().ask('remember: no releases')).toBe(true)
  await show()
  expect(sent).toHaveLength(1) // the answer alone does nothing; the lines of the other hosts went with the question
  expect(sent).toMatchObject([['factory.chat_ask', { also: { lines: [{ name: expect.any(String) }] } }]])
  await press('Answer:')
  expect(opened).toHaveLength(1)
  expect(await press('” first')).toContain('is first now.')
  expect(await press('Remember')).toContain('The foreman remembers: remember: no releases')
  expect(sent.slice(1)).toMatchObject([
    ['factory.chat_do', { do: 'first' }],
    ['factory.chat_do', { do: 'keep' }],
  ])
  v.done()
})
