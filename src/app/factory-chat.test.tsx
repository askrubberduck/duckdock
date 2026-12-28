import { afterEach, expect, test } from 'bun:test'

import { createMockClient } from '../client/mock.ts'
import { resetStore, state } from '../client/store.ts'
import { asProjectId } from '../ids.ts'
import { LineTalk } from './factory-chat.tsx'
import { all } from './factory-harness.tsx'
import { host, html } from './phone-harness.tsx'

afterEach(resetStore)

test('the talk about the line: an answer’s step and an order act on the human’s press alone; a refused question stays in its field', async () => {
  const c = createMockClient(),
    sent: unknown[] = [],
    opened: string[] = []
  state.hosts = c.hosts()
  // two tasks that can start: one can go before the other
  await c.call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' })
  let down = true
  const call = (h: string, m: string, p: object) => {
    if (m !== 'factory.chat') sent.push([m, p])
    return down ? Promise.reject(new Error('connection lost')) : c.call(h, m as never, p as never)
  }
  const v = await host(() =>
    LineTalk({
      client: { call } as never,
      projects: [{ host: 'local', id: asProjectId('p1'), name: 'demo' }],
      open: (_, key) => void opened.push(key),
      setUp() {},
      changed() {},
    }),
  )
  const show = async () => (await v.settle(), await v.settle(), html(v.el())),
    find = (f: (e: any) => unknown) => all(v.el()).find(f)!.props,
    press = async (label: string) => (
      find((e) => e.type === 'button' && html(e).includes(label)).onClick(),
      await show()
    ),
    ask = async (value: string) => {
      find((e) => e.type === 'input').onChange({ target: { value } })
      await show()
      find((e) => e.type === 'form').onSubmit({ preventDefault() {} })
      return show()
    }
  expect(await show()).toContain('connection lost')
  down = false // a read that failed is tried again
  for (const end = Date.now() + 8000; !(await show()).includes('<form'); await Bun.sleep(50))
    if (Date.now() > end) throw new Error('the talk never came back')
  expect(html(v.el())).not.toContain('Talk about the line')
  down = true
  expect(await ask('remember: no releases')).toContain('connection lost')
  expect(find((e) => e.type === 'input').value).toBe('remember: no releases')
  down = false
  sent.length = 0
  await ask('remember: no releases')
  expect(sent).toHaveLength(1) // the answer alone does nothing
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
