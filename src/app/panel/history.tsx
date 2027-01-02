/** @jsxImportSource react */
// The panel's History tab: how the branch came to be (client/log.ts), newest first. Its branch against the upstream, what
// is not committed, the turns with their commits, then what lies below: the stack's next layer and the base. A press on
// a row shows its diff.
import type { ReactNode } from 'react'

import { logRows, useLog } from '../../client/log.ts'
import { layersBelow } from '../../client/prs/prs.ts'
import { key, sessionOf } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import type { LogTurn, PullRequest, SessionId, Workspace, WorkspaceStatus } from '../../protocol.ts'
import type { Changes, Confirm } from '../files/changes.tsx'
import { useSelect } from '../hooks/use-slice.ts'
import type { PrActs } from '../pr/parts.tsx'
import { Err } from '../settings/kit.tsx'
import { Icon } from '../ui/icons.tsx'
import { Empty, Loading, Stat } from '../ui/ui.tsx'
import { BaseRow, BranchRow } from './git.tsx'

export function History({
  client,
  host,
  ws,
  st,
  err,
  tick,
  chat,
  changes,
  show,
  pr,
  stack,
  acts,
  refresh,
  confirm,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus | null
  err: unknown // of st
  tick: number
  chat?: SessionId // the chat shown
  changes: Pick<Changes, 'pick'>
  show: (pick: string, by?: SessionId) => void // All changes on a pick (client/changes.ts diffParams); by: a turn's chat
  pr?: PullRequest
  stack: PullRequest[] | null
  acts: PrActs
  refresh: () => void
  confirm: Confirm
}) {
  const got = useLog(client, host, ws.id, true, [tick, st?.head?.sha, st?.dirty, st?.sync?.ahead])
  const log = got?.log
  const below = pr?.state === 'open' ? layersBelow(pr, stack).find((p) => p.state === 'open') : undefined
  const many = new Set(log?.turns.map((x) => x.session)).size > 1
  return (
    <div className="history">
      {st && (
        <BranchRow
          client={client}
          host={host}
          ws={ws}
          st={st}
          stale={!!err}
          refresh={refresh}
          confirm={confirm}
          fix={acts.fix}
          fork={pr?.crossRepo}
        />
      )}
      <div className="hist-list">
        {got?.err && (
          <Err
            e={got.err}
            retry={refresh}
          />
        )}
        {!log && !got?.err && <Loading />}
        {!!st?.dirty && (
          <Row
            mark="dirty"
            on={changes.pick === 'u'}
            open={() => show('u')}
          >
            <span className="grow trunc">{t('hist.dirty')}</span>
            <span className="xs muted">{tn('count.files', st.dirty)}</span>
          </Row>
        )}
        {log && !log.commits.length && !log.turns.length && !st?.dirty && <Empty>{t('hist.none')}</Empty>}
        {log
          && logRows(log).map((r, i) =>
            r.k === 'loose' ? (
              <div
                key={`l${i}`}
                className="hist-loose"
              >
                {t('hist.loose')}
              </div>
            ) : r.k === 'commit' ? (
              <Row
                key={r.c.sha}
                mark={r.c.unpushed ? 'open' : 'commit'}
                on={changes.pick === `c:${r.c.sha}`}
                open={() => show(`c:${r.c.sha}`)}
                title={`${r.c.subject}\n${fmtTime(r.c.at)}${r.c.unpushed ? ` · ${t('hist.unpushed')}` : ''}`}
              >
                <span className="grow trunc">{r.c.subject}</span>
                {r.c.unpushed && (
                  <span
                    className="hist-up"
                    role="img"
                    aria-label={t('hist.unpushed')}
                  >
                    <Icon
                      name="arrowUp"
                      size={12}
                    />
                  </span>
                )}
                <span className="mono xs muted">{r.c.sha.slice(0, 7)}</span>
              </Row>
            ) : (
              <Turn
                key={`${r.turn.session}-${r.turn.turn}`}
                host={host}
                x={r.turn}
                named={many}
                on={r.turn.session === chat && changes.pick === `t:${r.turn.turn}`}
                open={() => show(`t:${r.turn.turn}`, r.turn.session)}
              />
            ),
          )}
        {below && (
          <Row
            mark={
              <Icon
                name="layers"
                size={13}
              />
            }
            open={() => acts.openPr(below.number)}
          >
            <span className="mono xs muted">#{below.number}</span>
            <span className="grow trunc">{below.title}</span>
            <span className="xs muted">{t('hist.below')}</span>
          </Row>
        )}
      </div>
      {st && (
        <BaseRow
          host={host}
          ws={ws}
          st={st}
          stale={!!err}
          pr={pr}
          stack={stack}
          acts={acts}
        />
      )}
    </div>
  )
}

// A turn: its message, what it changed, when it began. named: its chat too, for the workspace has several.
function Turn({
  host,
  x,
  named,
  on,
  open,
}: {
  host: string
  x: LogTurn
  named: boolean
  on: boolean
  open: () => void
}) {
  const k = key(host, x.session)
  const chat = useSelect(`row:${k}`, () => sessionOf(k)?.title) || x.session
  const text = x.text || t('hist.own')
  return (
    <Row
      mark="turn"
      on={on}
      open={open}
      title={`${chat}\n${text}`}
    >
      <span className="grow trunc">
        <span className="muted">
          {named ? `${chat} · ` : ''}
          {t('hist.turn', { n: x.turn })}
        </span>{' '}
        {text}
      </span>
      {x.added + x.removed > 0 && (
        <Stat
          add={x.added}
          del={x.removed}
        />
      )}
      <span className="xs muted">{x.running ? t('hist.running') : fmtTime(x.at)}</span>
    </Row>
  )
}

const Row = ({
  mark,
  on,
  open,
  title,
  children,
}: {
  mark: 'dirty' | 'commit' | 'open' | 'turn' | ReactNode
  on?: boolean
  open: () => void
  title?: string
  children: ReactNode
}) => (
  <button
    type="button"
    className={`row hist-row${mark === 'turn' ? ' of-turn' : ''}${on ? ' on' : ''}`}
    aria-pressed={on}
    title={title}
    onClick={open}
  >
    <span className="hist-mark">{typeof mark === 'string' ? <i className={`m-${mark}`} /> : mark}</span>
    {children}
  </button>
)
