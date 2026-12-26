import type { z } from 'zod'

// Discord's side of a messenger bot: the REST API to write, the Gateway to listen, so the host opens no port. A direct
// channel has no threads: a dialog there is a chain of replies. On a server it is a thread that the bot opens.
import { BotError, type BotPort, type Inbound, type Outbound, type Place } from './bot-port.ts'
import {
  discordAny,
  discordError,
  discordGateway,
  discordHello,
  discordLine,
  discordMe,
  type DiscordMessage,
  discordMessage,
  discordMessages,
  discordPress,
  discordReady,
  discordSent,
} from './external-discord-schema.ts'

// mutable for tests
export const discord = { api: 'https://discord.com/api/v10' }
const ANSWER_MS = 20_000
const EPOCH = 1_420_070_400_000 // of its ids, which hold their time
const MAX = 2000 // characters of a message
const PAGE = 100
const PAGES = 5
const INTENTS = 512 + 4096 // the messages of servers and of direct channels; the words only where the bot is mentioned
const TEXT_CHANNELS = [0, 5] // where a message can begin a thread
const TOKEN = [4004, 4010, 4011, 4012, 4013, 4014] // closes that no new try ends: each one counts against the bot
const NEW_SESSION = [4003, 4007, 4009]
const UNKNOWN_CHANNEL = 10_003
const THREAD_THERE = 160_004
const ARCHIVED = 50_083

const timeOf = (id: string) => Number(BigInt(id) >> 22n) + EPOCH
const literal = (s: string) => s.replace(/[\\*_~`|<>[\]#]/g, '\\$&')
// Markdown without its spoilers: they hide the text till a tap.
const open = (s: string) =>
  s
    .split(/(```[^]*?```|`[^`\n]*`)/)
    .map((x, i) => (i % 2 ? x : x.replaceAll('||', '\\|\\|')))
    .join('')

function contentOf(m: Outbound) {
  const head = [m.text && open(m.text), m.code && `\`\`\`\n${m.code.replace(/`(?=`)/g, '`\u200b')}\n\`\`\``]
      .filter(Boolean)
      .join('\n'),
    note = m.note
      ?.split('\n')
      .map((x) => `-# ${literal(x)}`)
      .join('\n')
      .slice(0, Math.max(0, MAX - head.length - 1))
  return [head, note].filter(Boolean).join('\n')
}
function bodyOf(m: Outbound) {
  const buttons = (m.buttons ?? []).map(({ id, label, look }) => ({
    type: 2,
    custom_id: id,
    label: label.length > 80 ? `${label.slice(0, 79)}…` : label,
    style: look === 'yes' ? 3 : look === 'no' ? 4 : 2,
  }))
  return {
    content: contentOf(m),
    allowed_mentions: { parse: [] }, // it calls nobody
    flags: 4, // no preview of a link
    components: Array.from({ length: Math.ceil(buttons.length / 5) }, (_, i) => ({
      type: 1,
      components: buttons.slice(i * 5, i * 5 + 5),
    })),
  }
}

export function discordBot(token: string): BotPort {
  let me = '',
    session: { id: string; url?: string; seq: number } | undefined // what a lost connection goes on with

  class Refused extends BotError {
    readonly code: number | undefined
    constructor(kind: BotError['kind'], message: string, code?: number) {
      super(kind, message)
      this.code = code
    }
  }
  async function call<S extends z.ZodType>(
    method: string,
    path: string,
    schema: S,
    body?: object,
  ): Promise<z.infer<S>> {
    const what = `discord: ${method} ${path.replace(/\/interactions\/.*/, '/interactions').replace(/\?.*/, '')}`,
      unsure = (why: string) => new BotError('later', `${what}: ${why}`, { unsure: true })
    const r = await fetch(`${discord.api}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        'User-Agent': 'DiscordBot (https://duckdock.dev, 1)',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      redirect: 'error', // the token goes nowhere else
      signal: AbortSignal.timeout(ANSWER_MS),
    }).catch((e: Error) => {
      throw unsure(e.message)
    })
    const j: unknown = await r.json().catch(() => null)
    if (!r.ok) {
      const said = discordError.safeParse(j).data
      if (r.status === 429)
        throw new BotError('later', `${what}: rate limit`, {
          afterMs: (said?.retry_after ?? (Number(r.headers.get('retry-after')) || 1)) * 1000,
        })
      if (r.status >= 500) throw unsure(`${r.status} ${r.statusText}`)
      const why = `${what}: ${said?.message ?? `${r.status} ${r.statusText}`}`
      throw new Refused(r.status === 401 ? 'token' : 'message', why, said?.code ?? undefined)
    }
    const got = schema.safeParse(j)
    if (!got.success) throw new BotError('message', `${what}: an answer of another shape`)
    return got.data
  }

  function messageOf(m: DiscordMessage, dm: boolean): Inbound | null {
    if (m.author.bot || m.webhook_id || (m.type !== 0 && m.type !== 19)) return null
    if (!dm && !m.mentions.some((x) => x.id === me)) return null
    const root = dm || TEXT_CHANNELS.includes(m.channel_type ?? 0),
      answers = m.message_reference?.type === 1 ? undefined : m.message_reference?.message_id
    const to = dm ? answers : root ? undefined : m.channel_id // a thread has the id of the message that it began from
    return {
      kind: 'message',
      id: m.id,
      user: m.author.id,
      at: timeOf(m.id),
      place: { channel: m.channel_id, thread: root ? m.id : m.channel_id, by: dm ? 'reply' : 'mention' },
      dm,
      ...(to && { to }),
      text: m.content.replace(new RegExp(`<@!?${me}>`, 'g'), '').trim(),
      ...(m.attachments.length && { files: true as const }),
    }
  }
  function press(d: unknown): { e: Inbound; answer: string } | null {
    const p = discordPress.safeParse(d).data,
      user = p?.member?.user ?? p?.user
    if (!p || !user) return null
    return {
      answer: `/interactions/${p.id}/${p.token}/callback`,
      e: {
        kind: 'press',
        id: p.id,
        user: user.id,
        at: timeOf(p.id),
        place: { channel: p.channel_id, thread: p.channel_id, by: p.guild_id ? 'mention' : 'reply' },
        dm: !p.guild_id,
        message: p.message.id,
        button: p.data.custom_id,
      },
    }
  }

  // One connection, till Discord asks for a new one. Throws when it is lost. The event's number moves on once the event is
  // on the disk: a session that goes on gets the later ones again.
  async function listen({ signal, accept, live }: Parameters<BotPort['run']>[0]) {
    let url = session?.url
    if (!url) {
      const g = await call('GET', '/gateway/bot', discordGateway)
      // At its end Discord resets the token.
      if (g.session_start_limit.remaining < 20) throw new BotError('later', 'discord: too many logins today')
      url = g.url
    }
    if (signal.aborted) return
    const over = Promise.withResolvers<void>(),
      ws = new WebSocket(`${url}?v=10&encoding=json`) as WebSocket & { terminate(): void } // Bun's own
    const lost = (why: string) => over.reject(new BotError('later', `discord: ${why}`)),
      say = (op: number, d: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ op, d })),
      end = () => over.resolve()
    let beat: Timer | undefined,
      met = false,
      heard = true
    const pulse = () => {
      if (!heard) return lost('the connection is silent')
      heard = false
      say(1, session?.seq ?? null)
    }
    const event = (t: string, d: unknown) => {
      if (t === 'READY') {
        const r = discordReady.parse(d)
        me = r.user.id
        session = { id: r.session_id, url: r.resume_gateway_url, seq: 0 }
      }
      if (t === 'READY' || t === 'RESUMED') {
        clearTimeout(late)
        live()
      } else if (t === 'MESSAGE_CREATE') {
        const m = discordMessage.safeParse(d).data,
          e = m && messageOf(m, !m.guild_id)
        if (e) accept(e)
      } else if (t === 'INTERACTION_CREATE') {
        const p = press(d)
        if (!p) return
        accept(p.e)
        void call('POST', p.answer, discordAny, { type: 6 }).catch(() => {}) // it ends the button's spinner alone
      }
    }
    ws.onmessage = ({ data }) => {
      try {
        const x = discordLine.parse(JSON.parse(String(data)))
        if (x.op === 0) {
          event(x.t ?? '', x.d)
          if (session && typeof x.s === 'number') session.seq = x.s
        } else if (x.op === 10) {
          met = true
          const ms = discordHello.parse(x.d).heartbeat_interval
          beat = setTimeout(() => (pulse(), (beat = setInterval(pulse, ms))), ms * Math.random())
          if (session) say(6, { token, session_id: session.id, seq: session.seq })
          else
            say(2, {
              token,
              intents: INTENTS,
              properties: { os: process.platform, browser: 'duckdock', device: 'duckdock' },
            })
        } else if (x.op === 11) heard = true
        else if (x.op === 1) say(1, session?.seq ?? null)
        else if (x.op === 7) end()
        else if (x.op === 9) {
          if (x.d !== true) session = undefined
          lost('the session is over')
        }
      } catch (e) {
        lost((e as Error).message)
      }
    }
    ws.onerror = () => lost('the connection failed')
    ws.onclose = ({ code, reason }) => {
      if (NEW_SESSION.includes(code)) session = undefined
      if (TOKEN.includes(code)) over.reject(new BotError('token', `discord: ${code} ${reason}`))
      else lost(`the connection closed: ${code}`)
    }
    const late = setTimeout(() => lost('no answer to the login'), ANSWER_MS)
    signal.addEventListener('abort', end, { once: true })
    try {
      await over.promise
    } finally {
      signal.removeEventListener('abort', end)
      clearTimeout(late)
      clearInterval(beat)
      if (!met && session) session.url = undefined // this address may be gone: the next try asks for one
      ws.onmessage = ws.onclose = ws.onerror = null
      if (signal.aborted) ws.close(1000) // the bot goes offline at once
      else ws.terminate() // another code than 1000: the session stays
    }
  }

  // The thread on the message that began the dialog, named by its words.
  async function openThread({ channel, thread }: Place) {
    const { content } = await call('GET', `/channels/${channel}/messages/${thread}`, discordMessage)
    const name = content
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    await call('POST', `/channels/${channel}/messages/${thread}/threads`, discordAny, {
      name: name.slice(0, 100) || 'duckdock',
    }).catch((e) => {
      if (!(e instanceof Refused && e.code === THREAD_THERE)) throw e
    })
  }
  const channelOf = (p: Place) => (p.by === 'reply' ? p.channel : p.thread)

  return {
    maxText: 1750, // the note goes in the same message
    maxCode: 1500,
    async who() {
      const w = await call('GET', '/users/@me', discordMe)
      return { id: w.id, name: w.username }
    },
    async run(o) {
      while (!o.signal.aborted) await listen(o)
    },
    async missed({ dm, since }) {
      const out: Inbound[] = []
      let before = ''
      for (let n = 0; n < PAGES; n++) {
        const got = await call('GET', `/channels/${dm}/messages?limit=${PAGE}${before}`, discordMessages) // the newest first
        const all = got.filter((m) => timeOf(m.id) > since)
        out.unshift(...all.flatMap((m) => messageOf(m, true) ?? []).toReversed())
        if (all.length < PAGE) break
        before = `&before=${all.at(-1)!.id}`
      }
      return out
    },
    async send(place, m) {
      const go = async () =>
        (
          await call('POST', `/channels/${channelOf(place)}/messages`, discordSent, {
            ...bodyOf(m),
            ...(place.by === 'reply' && {
              message_reference: { message_id: place.thread, fail_if_not_exists: false },
            }),
          })
        ).id
      try {
        return await go()
      } catch (e) {
        const none = e instanceof Refused && e.code === UNKNOWN_CHANNEL && channelOf(place) !== place.channel
        if (!none) throw e
        await openThread(place)
        return go()
      }
    },
    async edit(place, id, m) {
      const at = `/channels/${channelOf(place)}`,
        go = () => call('PATCH', `${at}/messages/${id}`, discordAny, bodyOf(m))
      await go().catch(async (e) => {
        if (!(e instanceof Refused && e.code === ARCHIVED)) throw e
        await call('PATCH', at, discordAny, { archived: false })
        await go()
      })
    },
  }
}
