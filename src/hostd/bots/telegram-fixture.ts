// Telegram as a bot meets it: the Bot API, in this process. An update comes again till a later poll confirms it.
import { telegram } from '../../messengers/telegram.ts'
import { until } from '../hostd-harness.ts'

export const TELEGRAM_TOKEN = '1:bot'
type TelegramPost = { id: number; body: any; edits: number }
export function fakeTelegram() {
  const was = { ...telegram },
    posts: TelegramPost[] = [],
    owed: any[] = []
  let n = 0,
    wake = Promise.withResolvers<void>()
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      const [, bot, method] = new URL(req.url).pathname.split('/'),
        body: any = await req.json(),
        ok = (result: unknown) => Response.json({ ok: true, result }),
        no = (code: number, description: string) =>
          Response.json({ ok: false, error_code: code, description }, { status: code })
      if (bot !== `bot${TELEGRAM_TOKEN}`) return no(401, 'Unauthorized')
      if (method === 'getMe') return ok({ id: 1, username: 'quack_bot' })
      if (method === 'getUpdates') {
        while (owed[0]?.update_id < body.offset) owed.shift()
        if (!owed.length && body.timeout) await Promise.race([wake.promise, Bun.sleep(1000)])
        return ok(owed)
      }
      if (method === 'answerCallbackQuery') return ok(true)
      if (method === 'editMessageText') {
        const x = posts.find((p) => p.id === body.message_id)!
        Object.assign(x, { body, edits: x.edits + 1 })
        return ok({ message_id: x.id })
      }
      const x = { id: ++n, body, edits: 0 }
      posts.push(x)
      return ok({ message_id: x.id })
    },
  })
  telegram.api = `http://localhost:${srv.port}`
  const push = (x: object) => {
    owed.push({ update_id: owed.length ? owed.at(-1).update_id + 1 : 100 + n, ...x })
    wake.resolve()
    wake = Promise.withResolvers()
  }
  return {
    posts,
    say(text: string, o: { user?: number; to?: number; topic?: number } = {}) {
      const user = o.user ?? 7,
        id = ++n
      push({
        message: {
          message_id: id,
          date: Math.floor(Date.now() / 1000),
          chat: { id: user, type: 'private' },
          from: { id: user, is_bot: false },
          text,
          ...(o.to && { reply_to_message: { message_id: o.to } }),
          ...(o.topic && { message_thread_id: o.topic, is_topic_message: true }),
        },
      })
      return id
    },
    press(post: TelegramPost, label: string, user = 7) {
      const b = post.body.reply_markup.inline_keyboard.flat().find((x: any) => x.text === label)
      if (!b) throw new Error(`no button ${label} on ${JSON.stringify(post.body)}`)
      push({
        callback_query: {
          id: String(++n),
          from: { id: user, is_bot: false },
          message: { message_id: post.id, chat: { id: 7, type: 'private' } },
          data: b.callback_data,
        },
      })
    },
    posted: (f: (p: TelegramPost) => boolean) => until(() => posts.find(f), 10_000, 'a message in Telegram'),
    stop() {
      Object.assign(telegram, was)
      void srv.stop(true)
    },
  }
}
