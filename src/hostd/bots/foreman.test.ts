import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { Inbound, Outbound, Place } from '../../messengers/port.ts'
import { type FactoryLineTalk, HostError } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { createBotForeman } from './foreman.ts'
import type { BotMail } from './mail.ts'

// Else a word from the messenger moves the queue against the human's switch, a second tap acts again, or a task's title
// writes into the message.
test('the foreman in a messenger: the approvals switch holds words and buttons; one tap, one act; a title is plain', async () => {
  const out = new Map<string, Outbound>(),
    done: string[] = [],
    asked: { text: string; calm: boolean }[] = [],
    acted: unknown[] = [],
    lines: FactoryLineTalk[] = [],
    shop = { id: asProjectId('p1'), name: 'shop' }
  let approve = true,
    busy = false
  const mail = {
    put: (_: string, key: string, __: Place, m: Outbound) => void out.set(key, m),
    body: (_: string, key: string) => out.get(key) ?? null,
    done: (_: string, id: string) => void done.push(id),
    on: () => true,
    langOf: () => 'en',
  } as unknown as BotMail
  const f = createBotForeman({
    db: new Database(':memory:'),
    mail,
    say: (_, k, v) => t(k, v, 'en'),
    clock: () => '14:02',
    approve: () => approve,
    line: {
      projects: () => [shop],
      chat: () => ({ lines, off: false, spent: false, usd: 0, maxUsd: 5 }),
      ask({ text }, { calm }) {
        if (busy) throw new HostError('busy', 'still answers')
        asked.push({ text, calm })
        lines.push({
          ...{
            id: lines.length + 1,
            ts: 0,
            ask: text,
            say: 'The review does.',
            state: 'ready',
            did: null,
            order: null,
          },
          acts: [{ do: 'first', project: shop.id, key: 'ENG-1', title: 'Log [in](https://x) *now*' }],
        })
        return { id: lines.length }
      },
      act: (p) => acted.push(p),
    },
  })
  const say = (id: string, text: string) =>
    f.message('slack', {
      ...{ kind: 'message', id, user: 'UME', at: 0, dm: true, text },
      place: { channel: 'D', thread: id, by: 'write' },
    } satisfies Inbound)
  const press = (key: string, b: string) =>
    f.press('slack', { key, place: { channel: 'D', thread: '', by: 'write' } }, b, 0)

  busy = true
  expect([say('m0', 'what waits?'), done]).toEqual([false, []]) // asked again later
  busy = false
  say('m1', 'what waits?')
  f.look()
  expect(asked).toEqual([{ text: 'what waits?', calm: false }])
  const key = [...out.keys()].find((k) => k.includes('first'))!
  expect(out.get(key)!.text).toBe('**Put “Log in(https://x) now” first?**')
  await press(key, 'yes')
  await press(key, 'yes')
  expect(acted).toEqual([{ id: 1, do: 'first', project: shop.id, key: 'ENG-1' }])
  expect(out.get(key)).toMatchObject({ note: 'Foreman · shop\nYou: Yes, first, 14:02' })

  say('m2', 'what else?')
  f.look()
  approve = false
  const open = [...out.keys()].findLast((k) => k.includes('first'))!
  await press(open, 'yes') // a button from before the switch
  say('m3', 'put it first')
  f.look()
  const shut = [...out.keys()].findLast((k) => k.includes('first'))!
  expect([acted.length, asked.at(-1)!.calm, out.get(shut)!.buttons]).toEqual([1, true, undefined])
  expect(out.get(shut)!.note).toContain('Answer in duckdock')
})
