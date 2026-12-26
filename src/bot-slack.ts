import type { z } from 'zod'

// Slack's side of a messenger bot: the Web API to write, Socket Mode to listen, so the host opens no port.
import { BotError, type BotPort, type Inbound, type Outbound, type Place } from './bot-port.ts'
import {
  slackAny,
  slackError,
  slackEvent,
  slackLine,
  type SlackMessage,
  slackMessages,
  slackOpen,
  slackPress,
  slackSent,
  slackWho,
} from './external-slack-schema.ts'

// mutable for tests
export const slack = { api: 'https://slack.com/api', pingMs: 15_000, deadMs: 45_000 }
const ANSWER_MS = 20_000
// Slack's errors that only new tokens or a new install end, and those that pass by themselves.
const TOKEN =
  /^(?:invalid_auth|not_authed|account_inactive|token_(?:revoked|expired)|missing_scope|not_allowed_token_type|app_access_restricted|team_access_not_granted|access_denied|enterprise_is_restricted|two_factor_setup_required)$/
const LATER = /^(?:rate_?limited|internal_error|fatal_error|service_unavailable|request_timeout|team_added_to_org)$/

const HUMAN = new Set(['file_share', 'thread_broadcast']) // the subtypes of what a human writes
const PAGES = 5

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Markdown whose text calls nobody: Slack reads <!channel> and <@U1> in it.
const calm = (s: string) => s.replace(/<(?=[!@#])/g, '‹').replace(/@(?=(?:channel|here|everyone)\b)/gi, '@\u200b')
const inDm = (channel: string) => channel.startsWith('D')
// In a channel the bot is told of its mentions alone.
const placeOf = (channel: string, thread: string): Place => ({
  channel,
  thread,
  by: inDm(channel) ? 'write' : 'mention',
})
// The words as the human wrote them: Slack marks its mentions and links, and escapes the rest.
const plain = (s: string, me: string) =>
  s
    .replaceAll(`<@${me}>`, '')
    .replace(/<([^<>|]+)(?:\|([^<>]*))?>/g, (_, a: string, label?: string) => (/^[@#!]/.test(a) ? label || a : a))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()

const words = (text: string) => ({ type: 'plain_text', text, emoji: false })
// simple: with no Markdown block, for a text that Slack does not take as one.
function blocksOf(m: Outbound, simple: boolean) {
  const parts = m.text?.match(/[^]{1,3000}/g) ?? []
  return [
    ...(simple
      ? parts.map((x) => ({ type: 'section', text: words(x) }))
      : m.text
        ? [{ type: 'markdown', text: calm(m.text) }]
        : []),
    ...(m.code
      ? [
          {
            type: 'rich_text',
            elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: m.code }] }],
          },
        ]
      : []),
    ...(m.note ? [{ type: 'context', elements: [words(m.note.slice(0, 3000))] }] : []),
    ...(m.buttons?.length
      ? [
          {
            type: 'actions',
            elements: m.buttons.map(({ id, label, look }, i) => ({
              type: 'button',
              action_id: `b${i}`,
              value: id,
              text: words(label.length > 75 ? `${label.slice(0, 74)}…` : label),
              ...(look && { style: look === 'yes' ? 'primary' : 'danger' }),
            })),
          },
        ]
      : []),
  ]
}
const contentOf = (m: Outbound, simple = false) => ({
  text: escape(calm([m.text, m.code].filter(Boolean).join('\n').slice(0, 700))), // the notification's: 4,000 at most, escaped
  blocks: JSON.stringify(blocksOf(m, simple)),
})

export function slackBot(bot: string, app: string): BotPort {
  async function call<S extends z.ZodType>(method: string, schema: S, args: Record<string, string> = {}, token = bot) {
    const unsure = (why: string) => new BotError('later', `slack: ${method}: ${why}`, { unsure: true })
    const r = await fetch(`${slack.api}/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: new URLSearchParams(args),
      redirect: 'error', // the token goes nowhere else
      signal: AbortSignal.timeout(ANSWER_MS),
    }).catch((e: Error) => {
      throw unsure(e.message)
    })
    if (r.status === 429)
      throw new BotError('later', `slack: ${method}: rate limit`, {
        afterMs: (Number(r.headers.get('retry-after')) || 1) * 1000,
      })
    const j: unknown = await r.json().catch(() => null),
      said = slackError.safeParse(j).data
    if (!said) throw unsure(`${r.status} ${r.statusText}`)
    if (!said.ok) {
      const why = said.error ?? 'refused'
      if (LATER.test(why)) throw unsure(why)
      throw new BotError(TOKEN.test(why) ? 'token' : 'message', `slack: ${method}: ${why}`)
    }
    const got = schema.safeParse(j)
    if (!got.success) throw new BotError('message', `slack: ${method}: an answer of another shape`)
    return got.data
  }
  const open = () => call('apps.connections.open', slackOpen, {}, app)

  function messageOf(m: SlackMessage, channel: string, dm: boolean, me: string): Inbound | null {
    if (!m.ts || !m.user || m.user === me || m.bot_id || (m.subtype && !HUMAN.has(m.subtype))) return null
    return {
      kind: 'message',
      id: `${channel}:${m.ts}`,
      user: m.user,
      at: Number(m.ts) * 1000,
      place: placeOf(channel, m.thread_ts ?? m.ts),
      dm,
      root: !m.thread_ts || m.thread_ts === m.ts,
      text: plain(m.text ?? '', me),
      ...(m.files?.length && { files: true as const }),
    }
  }
  function inbound(type: string, payload: unknown, me: string): Inbound | null {
    if (type === 'events_api') {
      const e = slackEvent.safeParse(payload).data?.event
      if (!e?.channel) return null
      if (e.type === 'app_mention') return messageOf(e, e.channel, false, me)
      return e.type === 'message' && e.channel_type === 'im' ? messageOf(e, e.channel, true, me) : null
    }
    const p = type === 'interactive' ? slackPress.safeParse(payload).data : undefined,
      a = p?.actions[0]
    if (!p || !a?.value) return null
    const { channel_id: channel, message_ts: message, thread_ts } = p.container
    return {
      kind: 'press',
      id: `${channel}:${message}:${a.action_ts ?? a.value}`,
      user: p.user.id,
      at: a.action_ts ? Number(a.action_ts) * 1000 : Date.now(),
      place: placeOf(channel, thread_ts ?? message),
      dm: inDm(channel),
      message,
      button: a.value,
    }
  }

  // A socket that said hello. over: Slack asks for a new one (it goes on till closed), or a refusal once it is lost.
  async function connect(me: string, accept: (e: Inbound) => void) {
    const { url } = await open()
    const ws = new WebSocket(url) as WebSocket & { ping(): void; terminate(): void }, // Bun's own, not in the DOM's types
      hello = Promise.withResolvers<void>(),
      over = Promise.withResolvers<void>()
    over.promise.catch(() => {}) // it may be lost before its caller waits for it
    const lost = (why: string) => {
      clearInterval(beat)
      const e = new BotError('later', `slack: ${why}`)
      hello.reject(e)
      over.reject(e)
      ws.terminate()
    }
    let heard = Date.now()
    const beat = setInterval(() => {
      if (Date.now() - heard > slack.deadMs) return lost('the connection is silent')
      if (ws.readyState === WebSocket.OPEN) ws.ping()
    }, slack.pingMs)
    for (const e of ['ping', 'pong'] as const) ws.addEventListener(e, () => (heard = Date.now()))
    ws.onerror = () => lost('the connection failed')
    ws.onclose = () => lost('the connection closed')
    ws.onmessage = ({ data }) => {
      heard = Date.now()
      try {
        const x = slackLine.safeParse(JSON.parse(String(data))).data
        if (x?.type === 'hello') hello.resolve()
        else if (x?.type === 'disconnect') over.resolve()
        else if (x?.envelope_id) {
          const e = inbound(x.type, x.payload, me)
          if (e) accept(e)
          ws.send(JSON.stringify({ envelope_id: x.envelope_id })) // last: it is on the disk
        }
      } catch (e) {
        lost((e as Error).message) // without a receipt Slack may send it again
      }
    }
    const late = setTimeout(() => lost('no hello'), ANSWER_MS)
    await hello.promise.finally(() => clearTimeout(late))
    return { over: over.promise, close: () => lost('closed here') }
  }

  const write = async <T>(m: Outbound, go: (content: ReturnType<typeof contentOf>) => Promise<T>) => {
    try {
      return await go(contentOf(m))
    } catch (e) {
      if (!(e instanceof BotError && /invalid_blocks|msg_blocks_too_long/.test(e.message)) || !m.text) throw e
      return go(contentOf(m, true))
    }
  }
  const whoami = async () => {
    const w = await call('auth.test', slackWho)
    return { id: w.user_id, name: w.user, ...(w.team && { space: w.team }) }
  }

  return {
    maxText: 11_000, // a Markdown block takes 12,000
    maxCode: 2800,
    async who() {
      const [w] = await Promise.all([whoami(), open()])
      return w
    },
    async run({ signal, accept, live }) {
      const { id } = await whoami()
      let now: Awaited<ReturnType<typeof connect>> | undefined
      const gone = Promise.withResolvers<void>(),
        end = () => gone.resolve()
      signal.addEventListener('abort', end, { once: true })
      try {
        while (!signal.aborted) {
          const next = await connect(id, accept)
          now?.close() // only now: between the two no event falls out
          now = next
          if (signal.aborted) return
          live()
          await Promise.race([next.over, gone.promise])
        }
      } finally {
        signal.removeEventListener('abort', end)
        now?.close()
      }
    },
    async missed({ dm, threads, since }) {
      const { id } = await whoami(),
        oldest = (since / 1000).toFixed(6)
      const from = async (method: string, args: Record<string, string>) => {
        const out: Inbound[] = []
        let cursor = ''
        for (let n = 0; n < PAGES; n++) {
          const r = await call(method, slackMessages, { channel: dm, oldest, limit: '200', ...args, cursor })
          out.push(...r.messages.flatMap((m) => messageOf(m, dm, true, id) ?? []))
          cursor = r.response_metadata?.next_cursor ?? ''
          if (!cursor) break
        }
        return out
      }
      const all = await from('conversations.history', {})
      for (const ts of threads) all.push(...(await from('conversations.replies', { ts })))
      return all.toSorted((a, b) => a.at - b.at)
    },
    send: ({ channel, thread }, m) =>
      write(m, async (content) => {
        const args = { channel, thread_ts: thread, unfurl_links: 'false', unfurl_media: 'false' }
        return (await call('chat.postMessage', slackSent, { ...args, ...content })).ts
      }),
    edit: ({ channel }, ts, m) =>
      write(m, async (content) => void (await call('chat.update', slackAny, { channel, ts, ...content }))),
  }
}
