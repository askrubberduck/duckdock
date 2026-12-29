import { expect, test } from 'bun:test'

import { SILENT, type SessionEvent } from '../protocol.ts'
import { talkEvents } from './bot-talk.ts'

test('a check of the bot that found nothing leaves no steps in its conversation', () => {
  const say = (text: string) => ['thinking', 'assistant_text'].map((type) => ({ type, text }) as SessionEvent)
  expect(talkEvents([...say(SILENT), ...say('Two are red.')])).toEqual(say('Two are red.'))
})
