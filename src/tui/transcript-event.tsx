// The transcript's events: a background agent's end and each event type's entry (user, text, shell, question, notice,
// handoff, todos, message...). Entry (transcript.tsx) dispatches here.

import { MouseButton, type SyntaxStyle } from '@opentui/core'
import { type ReactNode } from 'react'

import { artName } from '../client/artifacts.ts'
import { AGENT_NAME, ctxSize, msgHead, msgState, stepLook } from '../client/look.ts'
import { commentAt, msgSegs } from '../client/quotes.ts'
import { agentWho, bgEnd, doneStep, doneTitle, thinkStep, TODO_GLYPH, todoCount, withWho } from '../client/steps.ts'
import { imgExt, kb, noticeLine, report, summary, switchLine } from '../client/store.ts'
import { ctxKey, ctxParts, planKey, refsKey, rowKey, type OpenKey } from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import { type SessionId } from '../protocol.ts'
import { QChip, ReviewCard } from './cards.tsx'
import { cut } from './keys.ts'
import {
  chatNear,
  From,
  Gutter,
  FirstLine,
  KIND,
  Live,
  RunAge,
  RunEndText,
  SHELL,
  StepMark,
  TODO_FG,
} from './transcript-parts.tsx'
import { Md, RefText, TicketText } from './transcript-text.tsx'
import type { Shown } from './transcript.tsx'
import { C, Click } from './views.tsx'

// What an entry shows of its own, besides the item: Entry (transcript.tsx) hands them on to the events' renderer.
type EventProps = {
  i: Exclude<Shown, { k: 'thread' | 'group' | 'tool' }>
  pending: boolean
  open: boolean
  live?: string
  syntax: SyntaxStyle
  width: number
  toggle?: (key: OpenKey, shown?: boolean) => void
  go?: (id: SessionId) => void
  ctxOpen?: boolean
  refsOpen?: boolean
  planOpen?: boolean
  arts: boolean
}
// A transcript entry that is no step, group or thread: a background agent's end, else the event by its type.
export function eventEntry({
  i,
  pending,
  open,
  live,
  syntax,
  width,
  toggle,
  go,
  ctxOpen,
  refsOpen,
  planOpen,
  arts,
}: EventProps): ReactNode {
  if (i.k === 'done') {
    // a background agent's end, else one whose call is not in the log
    const e = i.e,
      call = i.call
    if (!call)
      return (
        <Gutter
          g="  ⎿  "
          fg={e.isError ? C.err : C.dim}
        >
          <FirstLine
            out={report(e.output)}
            fg={e.isError ? C.err : C.dim}
          />
        </Gutter>
      )
    const out = report(e.output).trim()
    if (bgEnd(call)) {
      const s = doneStep(call, e)
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <text
            fg={C.text}
            wrapMode="none"
          >
            <StepMark
              l={stepLook(s, false, false)}
              own={s.glyph!}
            />{' '}
            <b fg={C.text}>{s.title}</b> <span fg={C.dim}>{cut(s.preview, width - 3 - s.title.length)}</span>
          </text>
          {(open || s.error) && (
            <Gutter
              g="  ⎿  "
              fg={e.isError ? C.err : C.dim}
            >
              {open ? (
                <Md
                  text={out}
                  syntax={syntax}
                />
              ) : (
                <text fg={C.err}>{s.error}</text>
              )}
            </Gutter>
          )}
        </box>
      )
    }
    const title = doneTitle(call.name),
      lead = withWho(agentWho(call.input), '')
    return (
      <box
        flexDirection="column"
        marginTop={1}
        flexShrink={0}
      >
        <text
          fg={C.text}
          wrapMode="none"
        >
          <StepMark
            l={stepLook({ kind: 'agent', isError: e.isError, done: true }, false, false)}
            own="●"
          />{' '}
          <b fg={C.text}>{title}</b> {lead}"{cut(summary(call.input), width - 5 - title.length - lead.length)}"
        </text>
        <Gutter
          g="  ⎿  "
          fg={e.isError ? C.err : C.dim}
        >
          {open ? (
            <Md
              text={out}
              syntax={syntax}
            />
          ) : (
            <FirstLine
              out={out}
              fg={e.isError ? C.err : C.dim}
            />
          )}
        </Gutter>
      </box>
    )
  }
  const e = i.e
  switch (e.type) {
    case 'user': {
      // a plan mirror's split (transcript.ts): the plan in its block, the human's words after it a bubble
      const plan = e.planFrom && i.k === 'user' ? (i.plan ?? { text: e.text }) : undefined
      const said = plan ? (plan.comment ?? '') : e.text
      const parts = e.context ? ctxParts(e.context) : undefined
      if (e.origin && !plan)
        return (
          <From
            e={e}
            o={e.origin}
            open={open === true}
            width={width}
            toggle={toggle}
            go={go}
          />
        )
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          {e.native && <text fg={C.dim}>{t('fork.native', { agent: AGENT_NAME[e.native] })}</text>}
          {parts
            // the context a fork's first message took to its agent, then its tags' snapshots: a line each a click
            // opens
            && (
              [
                [parts.head, t('handoff.ctx'), ctxKey(i), ctxOpen],
                [parts.refs, t('mention.ctx'), refsKey(i), refsOpen],
              ] as const
            ).map(([text, label, key, shown]) =>
              text ? (
                <Click
                  key={key}
                  click={(m) => m.button === MouseButton.LEFT && toggle?.(key)}
                >
                  <box flexDirection="column">
                    <text
                      fg={C.dim}
                      wrapMode="none"
                    >
                      {`${shown ? '▾' : '▸'} ${label} · ${ctxSize(text)}`}
                    </text>
                    {shown && (
                      <box
                        border={['left']}
                        borderColor={C.dim}
                        paddingLeft={1}
                        flexShrink={0}
                      >
                        <text fg={C.dim}>{text}</text>
                      </box>
                    )}
                  </box>
                </Click>
              ) : null,
            )}
          {plan && e.planFrom && (
            // the mirror of the source's handed-off plan: folded to its head until opened; a copy's source on
            // another host by the title it had then
            <box flexDirection="column">
              <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(planKey(i))}>
                <text
                  fg={C.dim}
                  wrapMode="none"
                >
                  {planOpen ? '▾ ' : '▸ '}
                  <b>
                    {cut(
                      `${t('ap.planFrom')} «${plan.title || chatNear(e.session, e.planFrom)?.title || e.planFrom}»`,
                      width - 4,
                    )}
                  </b>
                </text>
              </Click>
              {planOpen && (
                <box
                  border={['left']}
                  borderColor={C.accent}
                  paddingLeft={1}
                  flexShrink={0}
                >
                  <Md
                    text={plan.text}
                    syntax={syntax}
                  />
                </box>
              )}
            </box>
          )}
          {(said || (!e.context && !plan)) && (
            <box
              backgroundColor={C.userBg}
              flexShrink={0}
            >
              {/* quotes from the transcript (client/quotes.ts): a dim line each, its first; a long paste a line a click
                  opens */}
              <box flexDirection="column">
                {msgSegs(said).map((x, i) =>
                  typeof x === 'string' ? (
                    <text
                      key={i}
                      fg={C.bright}
                    >
                      {i ? '  ' : '❯ '}
                      <RefText
                        s={x}
                        session={e.session}
                      />
                    </text>
                  ) : x.kind === 'paste' ? (
                    <Click
                      key={i}
                      click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}
                    >
                      <box flexDirection="column">
                        <text
                          fg={C.dim}
                          wrapMode="none"
                        >
                          {`${i ? '  ' : '❯ '}⎿  ${tn('count.pasted', x.text.split('\n').length)}${open ? ' ▾' : ' ▸'}`}
                        </text>
                        {open && (
                          <box
                            border={['left']}
                            borderColor={C.dim}
                            paddingLeft={1}
                            flexShrink={0}
                          >
                            <text fg={C.bright}>{x.text}</text>
                          </box>
                        )}
                      </box>
                    </Click>
                  ) : (
                    <text
                      key={i}
                      fg={C.dim}
                      wrapMode="none"
                    >
                      {cut(
                        `${i ? '  ' : '❯ '}⎿  ${x.kind === 'comment' ? `${commentAt(x)} ` : ''}${x.text.split('\n').find((l) => l.trim()) ?? x.text}`,
                        width - 2,
                      )}
                    </text>
                  ),
                )}
              </box>
            </box>
          )}
          {e.images?.map((x) => (
            <text
              key={x.id}
              fg={C.dim}
            >
              {'  '}
              {t('attach.sent', { name: x.name ?? imgExt(x.mime), size: kb(x.bytes) })}
            </text>
          ))}
          {e.files?.map((x) => (
            <text
              key={x.id}
              fg={C.dim}
            >
              {'  '}
              {t('attach.fileSent', { name: x.name, size: kb(x.bytes) })}
            </text>
          ))}
        </box>
      )
    }
    case 'assistant_text':
      return (
        <Gutter
          g="● "
          fg={C.text}
          top={1}
        >
          <Md
            text={e.text}
            syntax={syntax}
          />
        </Gutter>
      )
    case 'thinking': {
      const first = thinkStep(e.text).preview
      return (
        <Click
          flexDirection="column"
          marginTop={1}
          click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}
        >
          <text
            fg={C.dim}
            wrapMode="none"
          >
            <span fg={C.dim}>{KIND.think}</span> <b>{t('step.thinking')}</b>
            {!open && cut(`  ${first}`, width - 3 - t('step.thinking').length)}
          </text>
          {open && (
            <Gutter
              g="  ⎿  "
              fg={C.dim}
            >
              <text fg={C.dim}>{e.text.trim()}</text>
            </Gutter>
          )}
        </Click>
      )
    }
    case 'shell': {
      // ! command, then its output (dim, the first SHELL lines unless open) and a failed exit
      const end = i.k === 'shell' ? i.end : undefined,
        lines = end?.output.trimEnd().split('\n') ?? [],
        shown = open ? lines : lines.slice(0, SHELL)
      const bad = !!end && end.exitCode !== 0
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <box
            flexDirection="row"
            height={1}
            flexShrink={0}
          >
            <text
              fg={C.text}
              wrapMode="none"
              flexGrow={1}
              flexShrink={1}
            >
              <StepMark
                l={stepLook({ kind: 'shell', isError: bad, done: !!end }, !end, false)}
                own="!"
              />{' '}
              <b>{cut(e.command.split('\n')[0]!, width - 14)}</b>
            </text>
            {end ? (
              <RunEndText
                ms={end.ts - e.ts}
                ok={!bad}
                code={end.exitCode}
              />
            ) : (
              <RunAge from={e.ts} />
            )}
          </box>
          {!end ? (
            <Live tail={live} />
          ) : (
            <Gutter
              g="  ⎿  "
              fg={bad ? C.err : C.dim}
            >
              <text
                fg={C.dim}
              >{`${end.cut ? `… ${t('shell.cut')}\n` : ''}${shown.join('\n') || t('panel.noOutput')}${shown.length < lines.length ? `\n… ${tn('count.lines', lines.length - shown.length)}` : ''}`}</text>
            </Gutter>
          )}
        </box>
      )
    }
    case 'question': {
      // a block with a rule, as a plan's: each question under its header chip, then its answer; its options are in the prompt
      const a = i.k === 'q' ? i.end : undefined,
        done = !!a || !pending,
        ans = a?.answers
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
          border={['left']}
          borderColor={done ? C.dim : C.accent}
          paddingLeft={1}
        >
          <text
            fg={done ? C.dim : C.accentText}
            wrapMode="none"
          >
            {!done ? (
              <b>? {tn('q.asked', e.questions.length)}</b>
            ) : a && !ans ? (
              `✕ ${t(a.by === 'agent' ? 'perm.withdrawn' : 'q.declined')}`
            ) : a ? (
              `✓ ${t('q.answered')}`
            ) : (
              `? ${tn('q.asked', e.questions.length)}`
            )}
            {!done && <span fg={C.dim}>{`  ${t('q.below')}`}</span>}
          </text>
          {e.questions.map((q, i) => (
            <box
              key={i}
              flexDirection="column"
              flexShrink={0}
            >
              <text fg={done ? C.dim : C.text}>
                <QChip
                  q={q}
                  dim={done}
                />
                {q.text}
              </text>
              {ans && (
                <text fg={C.dim}>
                  {'  ⎿  '}
                  <span fg={C.bright}>{q.secret ? '••••••' : ans[i]?.join(', ')}</span>
                </text>
              )}
            </box>
          ))}
        </box>
      )
    }
    case 'notice': {
      const l = noticeLine(e)
      return (
        <text fg={e.kind === 'warning' ? C.warn : C.dim}>
          {'  '}
          {l.glyph} {l.text}
        </text>
      )
    }
    case 'usage_limit':
      return (
        <box
          flexDirection="column"
          flexShrink={0}
        >
          <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(rowKey(e.seq))}>
            <text fg={C.warn}>
              {open ? '▾ ' : '▸ '}
              {t('usageLimit.reached')}
            </text>
          </Click>
          {open && <text fg={C.dim}>{e.message}</text>}
        </box>
      )
    case 'error':
      return (
        <text
          fg={C.err}
          marginTop={1}
        >
          ✕ {e.message}
        </text>
      )
    case 'handoff':
      return (
        <text
          fg={C.dim}
          marginTop={1}
        >
          ↪ {t('handoff.to', { title: chatNear(e.session, e.to)?.title || e.to, agent: AGENT_NAME[e.agent] })}
        </text>
      )
    case 'branch_switch':
      return (
        <text
          fg={C.dim}
          marginTop={1}
          wrapMode="none"
        >
          ⎇ {switchLine(e)}
        </text>
      )
    case 'artifact':
      if (!arts) return null // the Labs' artifacts off: no line
      return (
        <text
          marginTop={1}
          wrapMode="none"
        >
          <span fg={C.accentText}>{e.doc ? '↗' : '▤'}</span> {t(e.doc ? 'chat.artifactDoc' : 'chat.artifact')}{' '}
          <b>{artName(e)}</b> <span fg={C.dim}>{e.doc ? e.path : `${e.path}${e.url ? ` · ${e.url}` : ''}`}</span>
        </text>
      )
    case 'open_ask':
      // a link the agent or its command asks the human to open (url.ask): a click opens it by the Links setting, as
      // any link in the transcript (use-links.ts)
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <text wrapMode="none">
            <span fg={C.accentText}>↗</span> {t(e.by === 'cli' ? 'chat.openAskCli' : 'chat.openAsk')}
          </text>
          <Gutter
            g="  ⎿  "
            fg={C.dim}
          >
            <text>
              <a href={e.url}>
                <span fg={C.link}>
                  <u>{e.url}</u>
                </span>
              </a>
              {e.note && <span fg={C.dim}>{`\n${e.note}`}</span>}
            </text>
          </Gutter>
        </box>
      )
    case 'moved':
      return (
        <text
          fg={C.dim}
          marginTop={1}
          wrapMode="none"
        >
          ⇄ {t('move.line', { host: e.fromHost })}
        </text>
      )
    case 'cleared':
      return (
        <text
          fg={C.dim}
          marginTop={1}
        >
          ○ {t('chat.cleared')}
        </text>
      )
    case 'todos': {
      // the last list as a checklist, an earlier one as a line
      const c = todoCount(e.items),
        count = `${c.done}/${c.total}`
      if (i.k === 'todos' && i.fold)
        return (
          <text
            fg={C.dim}
            marginTop={1}
            wrapMode="none"
          >
            {KIND.todo} {t('todos.updated')} {count}
          </text>
        )
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <text fg={C.dim}>
            <b fg={C.bright}>{t('todos.title')}</b> {count}
          </text>
          <box
            flexDirection="column"
            paddingLeft={2}
            flexShrink={0}
          >
            {e.items.map((x, i) => (
              <text
                key={i}
                fg={TODO_FG[x.status][1]}
              >
                <span fg={TODO_FG[x.status][0]}>{TODO_GLYPH[x.status]}</span>{' '}
                {x.status === 'active' ? <b>{x.text}</b> : x.text}
              </text>
            ))}
          </box>
        </box>
      )
    }
    case 'rewound':
      return (
        <text
          fg={C.dim}
          marginTop={1}
        >
          ○ {t('fork.line')}
        </text>
      )
    case 'forked':
      return (
        <text
          fg={C.dim}
          marginTop={1}
        >
          ↪{' '}
          {e.fromHost
            ? t('fork.fromHost', { title: e.title ?? e.from, host: e.fromHost })
            : t('fork.from', { title: chatNear(e.session, e.from)?.title || e.from })}
        </text>
      )
    case 'agent_stopped':
      return (
        <text
          fg={C.warn}
          marginTop={1}
        >
          ■ {tn('stop.line', e.tasks, { why: t(`stop.${e.reason}`) })}
        </text>
      )
    case 'message': // pending: still waiting for the user (/deliver, /discard); resolved: a line, its relay shows the words
      if (!pending) {
        const end = i.k === 'msg' ? i.end : undefined // its resolution (a discard: a delivered one is not shown)
        return (
          <box
            flexDirection="column"
            marginTop={1}
            flexShrink={0}
          >
            <text fg={C.dim}>✉ {msgHead(e)}</text>
            {end && (
              <text fg={C.dim}>
                {'  ⎿  '}
                {msgState(end).text}
              </text>
            )}
          </box>
        )
      }
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <text fg={C.accentText}>✉ {msgHead(e)}</text>
          <Gutter
            g="  ⎿  "
            fg={C.dim}
          >
            <text fg={C.dim}>
              <TicketText s={e.text} />
            </text>
          </Gutter>
          {pending && (
            <text fg={C.warn}>
              {'  ⎿  '}
              {t('msg.tuiWaiting')}
            </text>
          )}
        </box>
      )
    case 'review':
      return <ReviewCard v={e.review} />
    case 'message_sent': {
      const said = msgState(i.k === 'msg' ? i.end : undefined)
      return (
        <box
          flexDirection="column"
          marginTop={1}
          flexShrink={0}
        >
          <text fg={C.dim}>
            ↗ {t('msg.to')} {e.toTitle}
            <span fg={C[said.role]}>{` · ${said.text}`}</span>
          </text>
          <Gutter
            g="  ⎿  "
            fg={C.dim}
          >
            <text fg={C.dim}>
              <TicketText s={e.text} />
            </text>
          </Gutter>
        </box>
      )
    }
  }
}
