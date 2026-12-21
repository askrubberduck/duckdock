import { afterEach, expect, test } from 'bun:test'

import { en } from './en.ts'
import { setLang } from './index.ts'
import { ru } from './ru.ts'

afterEach(() => setLang('en'))

const vars = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort()

test('every key has the same placeholders in en and ru, and its plural forms', () => {
  for (const k of Object.keys(en) as (keyof typeof en)[]) {
    expect([k, vars(ru[k])]).toEqual([k, vars(en[k])])
    const forms = en[k].split('|').length
    if (forms > 1) expect([k, ru[k].split('|').length]).toEqual([k, 3])
    else expect([k, ru[k].split('|').length]).toEqual([k, 1])
  }
})
