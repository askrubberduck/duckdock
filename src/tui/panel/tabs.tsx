import { checkOf, checkTitle } from '../../client/chat/children.ts'
import { RELEASED_GLYPH, tabRole } from '../../client/look.ts'
import { askOf, chatMark, isUnread, key, type Key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import type { Session } from '../../protocol.ts'
import { tabBorder, width as cols } from '../keys.ts'
import { MarkText, C, MARK, Click } from '../views.tsx'

// The open workspace's chats as tabs in the chat view's top border (keys.ts tabBorder), the chat's info dim at its
// right: ` n m title │`, n the digit alt opens it with. The open one is dark on the accent, which reads on dark and light
// terminals alike (selBg barely shows); the hidden ones are counted, then +. A click picks a tab (a count: the
// nearest hidden one); + starts a new chat. Then the workspace's other tabs (changes, scripts), each with a note in
// its colour (a count, a state).
interface Extra {
  on: boolean
  label: string
  note?: string
  noteFg?: string
  click: () => void
}
const extraText = (x: Extra) => ` ${x.label}${x.note ? ` ${x.note}` : ''} `
export function Tabs({
  h,
  keys,
  open,
  width,
  head,
  info,
  focused,
  pick,
  add,
  extra,
}: {
  h: HostState
  keys: Key[]
  open: Key | undefined
  width: number
  head: string
  info: string
  focused: boolean
  pick: (k: Key) => void
  add?: () => void // none: a bot's conversation
  extra: Extra[] // after the chats' (on: shown instead of the chat)
}) {
  const ss = keys.map((k) => h.sessions.find((s) => key(h.name, s.id) === k)!)
  const ms = ss.map((s) => chatMark(h.name, s))
  const at = keys.indexOf(open ?? '')
  const xw = extra.reduce((n, x) => n + cols(extraText(x)) + 1, 0) // each after a │
  // a checker (client/chat/children.ts checkOf) follows its chat: ↳ and its title less that chat's
  const name = (s: Session) => {
    const of = checkOf(s)
    return of
      ? `↳ ${checkTitle(
          s,
          h.sessions.find((x) => x.id === of),
        )}`
      : s.title || s.id
  }
  const {
    b,
    info: shown,
    fill,
  } = tabBorder(
    ss.map((s, i) => ({ title: name(s), mark: ms[i] })),
    at,
    head,
    info,
    width - xw,
  )
  const on = h.connected,
    line = focused ? C.accent : C.dim
  return (
    <box
      flexDirection="row"
      height={1}
      flexShrink={0}
    >
      <text
        fg={line}
        flexShrink={0}
        wrapMode="none"
      >
        ┌─<span fg={focused ? C.accentText : C.text}>{head}</span>
      </text>
      {b.left ? (
        <Click click={() => pick(keys[b.left - 1]!)}>
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {' '}
            ‹ {b.left}
            {b.leftMark && <span fg={MARK(b.leftMark)[1]}> {MARK(b.leftMark)[0]}</span>}{' '}
          </text>
        </Click>
      ) : null}
      {b.shown.map(({ i, title }) => {
        // the app's tab states (tab-states.html): the shown tab filled in the accent when the panel has the focus, else
        // dim; text: an error in red, unread bright, released or offline dim, the rest dim (a question: its mark only)
        const sel = i === at,
          fg = sel ? C.bg : undefined,
          u = isUnread(keys[i]!)
        return (
          <box
            key={keys[i]}
            flexDirection="row"
            flexShrink={0}
          >
            <Click
              click={() => pick(keys[i]!)}
              backgroundColor={sel ? (on && focused ? C.accent : C.dim) : undefined}
            >
              <text
                fg={fg ?? C.dim}
                flexShrink={0}
                wrapMode="none"
              >
                {' '}
                {i < 9 ? i + 1 : ' '}
              </text>
              <MarkText
                m={ms[i]}
                ask={askOf(ss[i]!)}
                on={on}
                fg={fg}
                none={ss[i]!.status === 'released' ? RELEASED_GLYPH : ' '}
                pre=" "
                post=" "
              />
              <text
                fg={
                  fg
                  ?? C[
                    tabRole({ away: !on, released: ss[i]!.status === 'released', error: ms[i] === 'error', unread: u })
                      ?? 'muted'
                  ]
                }
                flexShrink={0}
                wrapMode="none"
              >
                {sel || u ? <b>{title}</b> : title}{' '}
              </text>
            </Click>
            <text
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              │
            </text>
          </box>
        )
      })}
      {b.right ? (
        <Click click={() => pick(keys[keys.length - b.right]!)}>
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {' '}
            {b.rightMark && <span fg={MARK(b.rightMark)[1]}>{MARK(b.rightMark)[0]} </span>}
            {b.right} ›{' '}
          </text>
        </Click>
      ) : null}
      <Click click={() => add?.()}>
        <text
          fg={add ? C.dim : line}
          wrapMode="none"
        >
          {add ? ' + ' : '───'}
        </text>
      </Click>
      {extra.map((x) => (
        <box
          key={x.label}
          flexDirection="row"
          flexShrink={0}
        >
          <text
            fg={C.dim}
            flexShrink={0}
            wrapMode="none"
          >
            │
          </text>
          <Click
            click={x.click}
            backgroundColor={x.on ? (on ? C.accent : C.dim) : undefined}
          >
            <text
              fg={x.on ? C.bg : C.text}
              flexShrink={0}
              wrapMode="none"
            >
              {' '}
              {x.on ? <b>{x.label}</b> : x.label}
              {x.note && <span fg={x.on ? C.bg : (x.noteFg ?? C.dim)}> {x.note}</span>}{' '}
            </text>
          </Click>
        </box>
      ))}
      <text
        fg={line}
        flexShrink={0}
        wrapMode="none"
      >
        {'─'.repeat(fill)}
        {shown && <span fg={C.dim}> {shown} </span>}─┐
      </text>
    </box>
  )
}
