import type { z } from 'zod'

// Telegram's side of a messenger bot: the Bot API, with long polls to listen, so the host opens no port. Telegram keeps
// what came for a day, till the next poll says that it is here. In the bot's private chat alone: a dialog there is a chain
// of replies, or a topic where the human turned them on.
import { ANSWER_MS, ask, BotError, type BotPort, type Inbound, type Outbound } from './bot-port.ts'
import {
  telegramAny,
  telegramMe,
  telegramMessage,
  telegramPress,
  telegramSaid,
  telegramSent,
  telegramUpdates,
} from './external-telegram-schema.ts'

// mutable for tests
export const telegram = { api: 'https://api.telegram.org' }
const POLL_S = 50
const FILES = ['photo', 'document', 'audio', 'video', 'voice', 'video_note', 'rich_message'] as const

// A message's id counts in its chat alone.
const idOf = (chat: string | number, message: number) => `${chat}/${message}`
const numberOf = (id: string) => Number(id.slice(id.lastIndexOf('/') + 1))

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// Markdown as Telegram's HTML: the marks that are known here, and all the rest to the letter. Its own Markdown would
// fetch an image's address by itself, and can hide words from the human.
const CODE = /^ {0,3}(```+|~~~+)([^`\n]*)\n([^]*?)\n? {0,3}\1[ \t]*$|`([^`\n]+)`/gm
const LINE = /^#{1,6} +(.+)$|\*\*(\S(?:[^\n]*?\S)?)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/gm
const htmlLine = (s: string): string => {
  let out = '',
    at = 0
  for (const m of s.matchAll(LINE)) {
    const [all, head, bold, label, url] = m
    out +=
      escape(s.slice(at, m.index))
      + (url ? `<a href="${escape(url)}">${escape(label!)}</a>` : `<b>${escape((head ?? bold)!)}</b>`)
    at = m.index + all.length
  }
  return out + escape(s.slice(at))
}
// Telegram shows a language above the block. Another word there stays a line of it.
const blockOf = (info: string, code: string) =>
  /^[\w+#-]+$/.test(info)
    ? `<pre><code class="language-${info}">${escape(code)}</code></pre>`
    : `<pre>${escape([info, code].filter(Boolean).join('\n'))}</pre>`
function htmlOf(s: string) {
  let out = '',
    at = 0
  for (const m of s.matchAll(CODE)) {
    const [all, , info, block, code] = m
    out +=
      htmlLine(s.slice(at, m.index))
      + (code === undefined ? blockOf(info!.trim(), block!) : `<code>${escape(code)}</code>`)
    at = m.index + all.length
  }
  return out + htmlLine(s.slice(at))
}
const MAX = 4096 // characters of a message, its tags not counted
const noteOf = ({ text = '', code = '', note = '' }: Outbound) => note.slice(0, MAX - 4 - text.length - code.length)
const contentOf = (m: Outbound) => ({
  text: [m.text && htmlOf(m.text), m.code && `<pre>${escape(m.code)}</pre>`, m.note && `<i>${escape(noteOf(m))}</i>`]
    .filter(Boolean)
    .join('\n\n'),
  parse_mode: 'HTML',
  link_preview_options: { is_disabled: true },
  reply_markup: keysOf(m),
})
const SHORT = 14
const LOOK = { yes: 'success', no: 'danger' } as const
function keysOf({ buttons = [] }: Outbound) {
  const all = buttons.map(({ id, label, look }) => ({
    text: label,
    callback_data: id,
    ...(look && { style: LOOK[look] }),
  }))
  // side by side where each is seen whole
  const one = all.length < 4 && all.every((x) => x.text.length <= SHORT)
  return { inline_keyboard: one ? [all].filter((x) => x.length) : all.map((x) => [x]) }
}

export function telegramBot(token: string): BotPort {
  let offset: number | undefined, // of the updates that are on the disk
    last = { id: '', at: 0, full: false } // the human's app cuts a long text into messages: the next one goes on with it
  async function call<S extends z.ZodType>(
    method: string,
    schema: S,
    args: object = {},
    { ms = ANSWER_MS, signal }: { ms?: number; signal?: AbortSignal } = {},
  ): Promise<z.infer<S>> {
    const what = `telegram: ${method}`,
      clean = (s: string) => s.replaceAll(token, '…') // the address holds the token
    if (!/^\d+:[\w-]+$/.test(token)) throw new BotError('token', 'telegram: this is not a token of a bot')
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]),
    }
    const { r, j, fail, as } = await ask(what, `${telegram.api}/bot${token}/${method}`, init, clean)
    const said = telegramSaid.safeParse(j).data
    if (!said || r.status >= 500) throw fail(said?.description ?? `${r.status} ${r.statusText}`)
    if (!said.ok) {
      const why = `${what}: ${clean(said.description ?? 'refused')}`
      if (r.status === 429) throw new BotError('later', why, { afterMs: (said.parameters?.retry_after ?? 1) * 1000 })
      if (r.status === 409) throw new BotError('later', why) // somebody else listens with this token
      throw new BotError(r.status === 401 || r.status === 404 ? 'token' : 'message', why)
    }
    return as(schema, said.result)
  }

  // Telegram tells whole seconds: the end of one, so that nothing new looks older than what it follows.
  const endOf = (s: number) => Math.floor(s) * 1000 + 999
  function messageOf(x: unknown): Inbound | null {
    const m = telegramMessage.safeParse(x).data
    if (!m?.from || m.from.is_bot || m.forward_origin || m.chat.type !== 'private') return null
    const said = m.text ?? m.caption ?? '',
      code = /^\/start\b/.test(said), // the button that opens the bot
      text = said.replace(/^\/start\b/, '').trim(),
      files = FILES.some((k) => m[k]),
      channel = String(m.chat.id),
      id = idOf(channel, m.message_id),
      topic = m.is_topic_message && m.message_thread_id
    if (!text && !files) return null
    const goes = last.full && m.date - last.at < 3 && last.id.startsWith(`${channel}/`) ? last.id : undefined,
      to = m.reply_to_message ? idOf(channel, m.reply_to_message.message_id) : goes
    last = { id, at: m.date, full: said.length > 4000 }
    return {
      kind: 'message',
      id,
      user: String(m.from.id),
      at: endOf(m.date),
      place: topic ? { channel, thread: String(topic), by: 'write' } : { channel, thread: id, by: 'reply' },
      dm: true,
      ...(!topic && to && { to }),
      ...(code && { code }),
      text,
      ...(files && { files }),
    }
  }
  function pressOf(x: unknown): Inbound | null {
    const p = telegramPress.safeParse(x).data
    if (!p || p.message.chat.type !== 'private') return null
    const channel = String(p.message.chat.id),
      message = idOf(channel, p.message.message_id)
    // it ends the button's spinner alone
    void call('answerCallbackQuery', telegramAny, { callback_query_id: p.id }).catch(() => {})
    return {
      kind: 'press',
      id: `tap/${p.id}`,
      user: String(p.from.id),
      at: endOf(Date.now() / 1000), // it does not tell when
      place: { channel, thread: message, by: 'reply' },
      dm: true,
      message,
      button: p.data,
    }
  }

  return {
    maxText: 3500, // the note goes in the same message
    maxCode: 3000,
    async who() {
      const w = await call('getMe', telegramMe)
      await call('getUpdates', telegramAny, { timeout: 0, limit: 1 }) // a bot with a webhook refuses it
      return { id: String(w.id), name: w.username }
    },
    async run({ signal, anew, accept, live }) {
      if (anew) offset = -1 // the last update alone: Telegram forgets those before it
      for (let first = true; !signal.aborted; first = false) {
        const got = await call(
          'getUpdates',
          telegramUpdates,
          { offset, timeout: first ? 0 : POLL_S, allowed_updates: ['message', 'callback_query'] },
          { ms: (first ? 0 : POLL_S * 1000) + ANSWER_MS, signal },
        )
        if (signal.aborted) return
        if (first) live()
        if (offset === -1) offset = 0 // else a later poll drops what came while the connection was lost
        for (const u of got) {
          const e = first && anew ? null : u.message ? messageOf(u.message) : pressOf(u.callback_query)
          if (e) accept(e)
          offset = u.update_id + 1 // it is on the disk: the next poll tells Telegram
        }
      }
    },
    missed: async () => [], // it comes with the first poll
    async send({ channel, thread, by }, m) {
      const to =
        by === 'write'
          ? { chat_id: channel, message_thread_id: Number(thread) }
          : {
              chat_id: channel,
              ...(thread && {
                reply_parameters: { message_id: numberOf(thread), allow_sending_without_reply: true },
              }),
            }
      return idOf(channel, (await call('sendMessage', telegramSent, { ...to, ...contentOf(m) })).message_id)
    },
    async edit({ channel }, id, m) {
      const to = { chat_id: channel, message_id: numberOf(id) }
      await call('editMessageText', telegramAny, { ...to, ...contentOf(m) }).catch((e: Error) => {
        if (!/not modified/.test(e.message)) throw e
      })
    },
  }
}
