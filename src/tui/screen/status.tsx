import { MARK_LOOK } from '../../client/look.ts'
import { live as liveNotices, noticeActs } from '../../client/notices.ts'
import { pendingApproval, pendingQuestion } from '../../client/store.ts'
import { answersOf, ANSWER_KEY, type Answer } from '../../client/tools.ts'
import { t } from '../../i18n/index.ts'
import { type Acts } from '../acts.ts'
import { type Chat } from '../hooks/use-chat.ts'
import { type Keys } from '../hooks/use-keys.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Slash } from '../hooks/use-slash.ts'
import { asks, type Binding, fit, KEYS, keyText, width, cut, question } from '../keys.ts'
import { shown as noticeShown, label } from '../notices.ts'
import { C, Click } from '../views.tsx'

type StatusViewModel = Pick<Prompts, 'apMore' | 'apReq' | 'apRow' | 'asking' | 'next' | 'qRef' | 'questing' | 'waiting'>
  & Pick<Nav, 'also' | 'ctx' | 'cur' | 'filter' | 'focus' | 'pop' | 'setFilter' | 'view'>
  & Pick<Chat, 'pending' | 'quest' | 'thePlan'>
  & Pick<Acts, 'live'>
  & Pick<Keys, 'onFilter'> & { cols: number; keysHint: string | null; slashList: Slash['slashList'] }
// The lines under the main view: a chat's approval or question waiting, then the notice and the keys (or the
// typed filter).
// The approval prompt's keys, as its answers (answersOf) offer them: their letters, then their digits.
const promptKeys = (as: Answer[]) =>
  t('tui.promptKeys', { keys: as.map((a) => ANSWER_KEY[a]).join(' '), digits: as.map((_, i) => i + 1).join(' ') })

export function statusView(m: StatusViewModel) {
  const {
    also,
    apMore,
    apReq,
    apRow,
    asking,
    cols,
    ctx,
    cur,
    filter,
    focus,
    keysHint,
    live,
    onFilter,
    pending,
    pop,
    qRef,
    quest,
    questing,
    setFilter,
    slashList,
    thePlan,
    view,
    next,
    waiting,
  } = m
  // Approval line over the status line: the chat on screen under the workspaces panel (enter answers it), else the
  // first chat waiting, the selected one too when the main view shows something else; the open chat's own is its prompt,
  // and an open chat that only owes a reply is not listed.
  const here = !asking && !questing && view === 'chats' && !!(pending || quest) && !!cur
  const other = here ? cur : (waiting.find((x) => x.key === next()) ?? waiting[0]) // the chat that ! opens
  const otherAsk = other && pendingApproval(other.key),
    otherQ = other && !otherAsk ? pendingQuestion(other.key) : undefined
  const askLine = other
    ? asks({
        agent: other.session.agent,
        tool: otherAsk?.tool ?? '',
        input: otherAsk?.input,
        text: otherQ ? otherQ.questions[0]?.text.split('\n')[0] : otherAsk ? undefined : t('msg.waiting'), // else it owes a reply
        chat: other.session.title || other.session.id,
        more: waiting.length - 1,
        here,
        key: 'M-!',
      })
    : ''
  // Status line: the notice, then the focused context's keys (in command mode, its verbs), cut to fit.
  // A notice with an action (a board post tagging the human: open the board) runs it on a click.
  const note = noticeShown(liveNotices()),
    nAct = note.n?.act !== undefined ? noticeActs.get(note.n.id) : undefined
  const left = note.n ? `${label(note.n)}${note.more ? ` +${note.more}` : ''}${nAct ? ` · ${note.n.act}` : ''}` : ''
  const shown = (b: Binding) => b.footer && live(b)
  // An open popup's keys are in its frame; the approval's (no popup) here.
  const keys =
    pop && pop.k !== 'approve'
      ? ''
      : (keysHint
        ?? (filter?.typing
          ? t('tui.filterKeys')
          : asking
            ? thePlan !== undefined
              ? t('tui.planKeys')
              : promptKeys(answersOf(pending))
            : questing && quest
              ? t(
                  qRef.current.other
                    ? 'q.otherKeys'
                    : quest.questions[qRef.current.i]?.multi
                      ? 'q.multiKeys'
                      : 'q.keys',
                )
              : focus === 'composer' && slashList.length
                ? t('tui.slashKeys')
                : fit(
                    [
                      ...KEYS.filter((b) => b.ctx.includes(ctx) && shown(b)),
                      ...KEYS.filter((b) => !!also && !b.ctx.includes(ctx) && b.ctx.includes(also) && shown(b)),
                    ].map((b) => `${keyText(b)} ${t(b.label)}`),
                    cols - width(left) - 3,
                    `? ${t('tui.k.help')}`,
                  )))

  // A panel filter is typed on the status line.
  const filterLine =
    filter?.typing && !pop ? (
      <box
        flexDirection="row"
        height={1}
        flexShrink={0}
      >
        <text
          fg={C.accentText}
          flexShrink={0}
        >{`${t('tui.filterTitle', { panel: t(`tui.p.${filter.side}`) })} / `}</text>
        <input
          focused
          value={filter.q}
          onInput={onFilter}
          onSubmit={() => setFilter({ ...filter, typing: false })}
          placeholder={t('tui.filterPlaceholder')}
          flexGrow={1}
        />
      </box>
    ) : null
  const line = (
    <text
      height={1}
      flexShrink={0}
      wrapMode="none"
    >
      <span fg={note.n?.level === 'error' ? C.err : note.n?.level === 'ok' ? C.ok : C.text}>{cut(left, cols)}</span>
      <span fg={C.dim}>{left ? cut(keys && ` │ ${keys}`, cols - width(left)) : cut(keys, cols)}</span>
    </text>
  )
  return {
    approval:
      apRow && apReq ? (
        <>
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
          >
            <span
              fg={C.bg}
              bg={C.accent}
            >
              {cut(
                ` ${MARK_LOOK.input.glyph} ${apRow.session.title || apRow.session.id} · ${question({ agent: apRow.session.agent, tool: apReq.tool, input: apReq.input })} `,
                cols,
              )}
            </span>
          </text>
          {apMore && (
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={C.text}
            >
              {cut(`   ${apMore}`, cols)}
            </text>
          )}
        </>
      ) : askLine ? (
        <text
          fg={C.accentText}
          bg={C.selBg}
          height={1}
          flexShrink={0}
          wrapMode="none"
        >
          {cut(askLine, cols)}
        </text>
      ) : null,
    status: filterLine ?? (nAct ? <Click click={nAct}>{line}</Click> : line),
  }
}
