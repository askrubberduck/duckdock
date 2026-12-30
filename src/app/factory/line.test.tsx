import { afterEach, expect, test } from 'bun:test'

import { act } from 'react'

import { bindHosts } from '../../client/domains/host.ts'
import { createMockClient } from '../../client/mock.ts'
import { resetStore, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { all, html, mount } from './harness.tsx'

afterEach(() => (bindHosts(undefined), resetStore()))
test('a project line on the mock: the map, a ticket by its click and by its key, the rows, then broken settings', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const project = asProjectId('p1'),
    steps = {
      shots: { after: 'build', run: ['shots'], title: 'Screenshots', when: { paths: 'src/app/**' } },
      audit: { after: 'shots', run: ['shots'], when: { labels: 'ui' } },
    }
  const set = (factory: object) =>
    mock.call('local', 'settings.setLocal', {
      project,
      patch: { scripts: { run: { shots: { command: 'shots' } } }, factory },
    })
  await set({ steps })
  const m = await mount({ tickets: {}, call: mock.call, on: mock.on } as never, { fv: 'line' })
  const line = () => m.find((e) => 'data-line' in e.props)!,
    at = (id: string) => all(m.find((e) => e.props.className === 'ln-station' && e.props['data-step'] === id)!),
    ticket = (key: string) => m.find((e) => e.props['data-ticket'] === key)!,
    click = async (key: string) => (await act(async () => ticket(key).props.onClick()), await m.settle()),
    path = (id: string) => m.find((e) => e.type === 'li' && e.props['data-step'] === id)!
  // a read lands by the clock
  const until = async (f: () => unknown) => {
    for (const end = Date.now() + 5000; !f() && Date.now() < end;) await m.settle()
  }
  const typed = async (key: string) => {
    await act(async () => m.find((e) => e.props.name === 'key')!.props.onChange({ target: { value: key } }))
    await act(async () => m.find((e) => e.type === 'form')!.props.onSubmit({ preventDefault() {} }))
    await m.settle()
  }
  await until(() => ticket('ENG-163'))
  // each ticket at its station, one that did not start at the way in; a step with a condition has an arc
  const holds = (id: string, key: string) => at(id).some((e) => e.props['data-ticket'] === key)
  expect([holds('build', 'ENG-163'), holds('merge', 'ENG-160'), holds('in', 'ENG-162')]).toEqual([true, true, true])
  const arc = (id: string) => m.find((e) => e.props['data-arc'] === id)
  expect(html(arc('check/shots')!)).toContain(t('line.state.skip')) // ENG-160 is past both: one arc
  // hostd keeps the ended ones off
  expect(m.find((e) => e.props['data-ticket'] === 'ENG-157')).toBeUndefined()

  // a step behind it is never unknown
  await click('ENG-160')
  expect(path('check/shots').props['data-state']).toBe('skip')
  await click('ENG-163')
  const states = () => ['build', 'check/shots', 'check/audit', 'pr'].map((id) => path(id).props['data-state'])
  expect(states()).toEqual(['now', 'later', 'skip', 'ahead'])
  expect(html(path('check/shots'))).toContain('Depends on: Changed src/app/**')
  expect(html(arc('check/shots')!)).toContain(t('line.arc'))
  expect(html(path('check/audit'))).toContain('The condition does not hold: Label ui')

  // the rows keep the ticket
  await act(async () => m.find((e) => e.props.children === t('line.tickets') && e.props.onClick)!.props.onClick())
  await m.settle()
  expect(ticket('ENG-163').props['aria-pressed']).toBe(true)
  expect(states()[0]).toBe('now')

  // a key off the line: where it would go; a key that no tracker knows: why not
  await typed('eng-151')
  await until(() => path('build'))
  expect(html(line())).toContain(t('line.notOn'))
  expect(path('check/audit').props['data-state']).toBe('skip') // its labels: auth, web
  await typed('NOPE-1')
  await until(() => m.find((e) => 'data-line-missing' in e.props))
  expect(html(m.find((e) => 'data-line-missing' in e.props)!)).toContain('no issue NOPE-1')
  expect(m.find((e) => e.type === 'li' && !!e.props['data-state'])).toBeUndefined()

  // settings that make no line: the path of the error, and the tickets still on their steps
  await set({ steps: { ...steps, audit: { ...steps.audit, when: { steps: { gone: 'pass' } } } } })
  await m.view('floor')
  await m.view('line')
  await until(() => m.find((e) => e.type === 'code'))
  const bad = html(m.find((e) => 'data-line-error' in e.props)!)
  expect(bad).toContain('<code>factory.steps.audit.when.steps.gone</code> must be left out')
  expect(bad).toContain(t('line.errorNote'))
  await click('ENG-163')
  expect(path('build').props['data-state']).toBe('now')
  // a key off the line has no path then, and the screen says so
  await typed('ENG-151')
  await until(() => m.find((e) => 'data-line-missing' in e.props))
  expect(html(m.find((e) => 'data-line-missing' in e.props)!)).toContain(t('line.noWay', { key: 'ENG-151' }))
  m.done()
})
