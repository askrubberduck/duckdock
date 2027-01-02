/** @jsxImportSource react */
// What a pane shows, and for each kind its title, when it is there, and its body: the main area's tabs
// (panes/chat.tsx), the right panel's (panel/panel.tsx) and the dock's (layout/dock-tabs.tsx).
import { lazy, type ReactNode, Suspense } from 'react'

import type { DockKind as DockTabKind } from '../../client/layout.ts'
import { wsLabel } from '../../client/store.ts'
import { type Client, split } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { tmuxNew, termName } from '../../lib/tmux.ts'
import type { HostTerm } from '../../protocol.ts'
import type { TermTab } from '../acts/tabs.ts'
import type { WsClient } from '../app-types.ts'
import { ChangesList, loadDiff } from '../files/changes.tsx'
import { FileView } from '../files/file-view.tsx'
import type { OpenTerm } from '../hooks/use-term-list.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import { Ports, Scripts, TermState } from '../layout/dock-tabs.tsx'
import { type Dock } from '../layout/dock.tsx'
import { ChecksPane } from '../panel/checks.tsx'
import { Artifacts, Files } from '../panel/files.tsx'
import { History } from '../panel/history.tsx'
import type { PanelProps } from '../panel/panel.tsx'
import { Status } from '../panel/status.tsx'
import { TaskRepos } from '../panel/task.tsx'
import { TicketView } from '../panel/ticket.tsx'
import { ChecksMeta } from '../pr/checks.tsx'
import { PrPage } from '../pr/page.tsx'
import type { usePrView } from '../pr/parts.tsx'
import { ScreenPane } from '../screen/screen.tsx'
import { Err } from '../settings/kit.tsx'
import { lab } from '../shared-prefs.ts'
import { Seen } from '../term/calls.tsx'
import { Driver } from '../term/driver.tsx'
import { Term } from '../term/term.tsx'
import { Empty, IconButton, Tabs } from '../ui/ui.tsx'
import { fileTabs } from './bar.tsx'
import type { ChangesAndTermsActions, ChangesAndTermsModel } from './chat.tsx'

export type PanelTab = 'changes' | 'files' | 'artifacts' | 'status' | 'checks' | 'history' | 'ticket'
export type DockKind = DockTabKind | 'terms' // terms: a phone's list of its terminals

// listed: it has a tab; open: it shows when asked for without one (default: listed).
type Pane = { title: ReactNode; listed: boolean; open?: boolean; render: () => ReactNode }

const ChangesView = lazy(loadDiff)

// The main area's All changes.
export const diffPane = (
  { changes, drafts, prThreads, focus, noRepo }: ChangesAndTermsModel,
  { comment, fileMenu, dots }: ChangesAndTermsActions,
) =>
  noRepo ? (
    <div className="grow">
      <Empty>{t('task.pick')}</Empty>
    </div>
  ) : (
    <Suspense fallback={<Empty>{t('panel.loadingDiff')}</Empty>}>
      <ChangesView
        c={changes}
        menu={{ dots, items: (f) => fileMenu(f.path, f) }}
        comment={comment}
        threads={prThreads.length ? [...drafts.diff, ...prThreads] : drafts.diff}
        focus={focus}
      />
    </Suspense>
  )

// A main-area tab's body but All changes (diffPane). here: its workspace when it is the shown one; on: its group shows
// it.
export function mainPane(
  x: TermTab,
  { client, tabs, phone, tick, prAt, drafts, focus, ports }: ChangesAndTermsModel,
  acts: ChangesAndTermsActions,
  here: WsRow | undefined,
  on: boolean,
): ReactNode {
  const { comment, artComment, openEditor, patchTab, closeTab } = acts
  if (x.file) {
    const f = x.file
    // its workspace's tabs stay mounted, a hidden one with its scroll and drafts (files/file-view.tsx active);
    // another workspace's unmount
    return (
      here && (
        <FileView
          client={client}
          host={here.host.name}
          ws={here.ws}
          path={f.path}
          tick={tick}
          editor={(file, real) => openEditor(here.host.name, ...(real ? split(real) : ([here.ws.dir, file] as const)))}
          close={() => closeTab(x.id)}
          note={f.art?.note}
          url={f.art?.url}
          comment={f.art && artComment(f.art)}
          artifact={!!f.art}
          active={on}
          // a phone has no bar's tab row: its workspace's file tabs head the file
          tabs={
            phone
            && on && (
              <Tabs>
                {fileTabs(
                  tabs.filter((y) => y.file && y.ws === x.ws),
                  x,
                  acts,
                ).map(([, el]) => el)}
              </Tabs>
            )
          }
          // an artifact's goes to its own chat or nowhere
          lineComment={f.art ? undefined : (path, r, text) => comment(path, r, text, true)}
          drafts={f.art ? undefined : drafts.file}
          focus={focus}
          pin={() => x.preview && acts.pinTab(x.id)}
        />
      )
    )
  }
  if (x.pr) {
    const at = here && prAt(x.pr.project)
    // its workspace's tabs stay mounted, as a file's: a hidden one keeps its scroll and reads nothing
    return (
      at && (
        <PrPage
          active={on}
          client={client}
          host={at.row.host.name}
          ws={at.row.ws}
          others={at.row.host.workspaces}
          tick={tick}
          project={x.pr.project}
          number={x.pr.number}
          acts={at.acts}
        />
      )
    )
  }
  if (x.screen)
    // a stored layout's tab starts no Chrome with the lab off
    return !lab('browser')
      ? on && (
          <Empty>
            {t('screen.off')}{' '}
            <button
              type="button"
              className="link"
              onClick={() => acts.settings('screen')}
            >
              {t('settings.page.screen')}
            </button>
          </Empty>
        )
      : here && (
          <ScreenPane
            client={client}
            host={here.host.name}
            project={here.ws.projectId}
            workspace={here.ws}
            comment={artComment({})}
            ask={x.screen}
            install={(tool) => void acts.install(here.host.name, tool)}
            active={on}
            ports={ports}
            named={(at) => patchTab(x.id, { title: at ? ['tab.screenAt', { at }] : ['tab.screen'] })}
          />
        )
  return x.argv ? commandPane(x, on, { client, patchTab }) : null // null: All changes, diffPane
}

// A command's terminal: its exit stays as the tab's note.
export const commandPane = (
  x: TermTab,
  on: boolean,
  { client, patchTab }: Pick<ChangesAndTermsActions, 'patchTab'> & { client: WsClient },
) =>
  x.argv && (
    <Term
      client={client}
      host={x.host}
      argv={x.argv}
      relay={x.relay}
      active={on}
      onExit={(code) => (patchTab(x.id, { code }), x.onExit?.(code))}
    />
  )

// The right panel's tabs in their order; outside git only Artifacts, Files and Status.
export const PANEL_ORDER: PanelTab[] = ['changes', 'checks', 'history', 'ticket', 'artifacts', 'files', 'status']

type View = ReturnType<typeof usePrView>
type PanelCtx = Pick<
  PanelProps,
  | 'host'
  | 'ws'
  | 'tick'
  | 'git'
  | 'refresh'
  | 'ticket'
  | 'lane'
  | 'confirm'
  | 'st'
  | 'stErr'
  | 'branch'
  | 'thePr'
  | 'stack'
  | 'chat'
  | 'showPick'
  | 'changes'
  | 'open'
  | 'menu'
  | 'openFile'
  | 'task'
> & {
  client: Client
  list: PanelProps['pr']['list']
  acts: PanelProps['pr']['acts']
  v: View[0]
  vErr: View[1]
  again: View[2]
  arts: Parameters<typeof Artifacts>[0]['list']
  threads: Parameters<typeof Artifacts>[0]['threads']
  hasArts: boolean
  sync: ReactNode // Status: conflicts, else what is to pull and push
  workLink: ReactNode
}

export function panelPanes(c: PanelCtx): Record<PanelTab, Pane> {
  const { client, host, ws, tick, git, refresh, ticket, lane, branch, list, thePr, v, vErr, again } = c
  const count = c.changes.count,
    taskList = c.task && !c.task.at ? c.task : undefined // a task with no repository picked: Changes lists them
  return {
    changes: {
      title: taskList ? (
        <>
          {t('task.repos')} <span className="meta">{taskList.trees.length}</span>
        </>
      ) : count !== null ? (
        <>
          {t('panel.tab.changes')} <span className="meta">{count}</span>
        </>
      ) : (
        t('panel.tab.changes')
      ),
      listed: git || !!taskList,
      render: () =>
        taskList ? (
          <TaskRepos {...taskList} />
        ) : (
          <ChangesList
            c={c.changes}
            open={c.open}
            stack={{ pr: thePr, stack: c.stack, openPr: c.acts.openPr }}
            menu={{ on: c.menu.on, dots: c.menu.dots, items: (f) => c.menu.file(f.path, f) }}
          />
        ),
    },
    checks: {
      title: c.v?.checks.length ? (
        <>
          {t('panel.tab.checks')} <ChecksMeta checks={c.v.checks} />
        </>
      ) : (
        t('panel.tab.checks')
      ),
      listed: git,
      render: () =>
        !branch ? (
          <Empty>{t('pr.noBranch')}</Empty>
        ) : (
          <div className="panel-pane checks-pane">
            {list?.error && (
              <Err
                e={list.error}
                retry={refresh}
              />
            )}
            {(vErr || v?.error) && (
              <Err
                e={vErr || v?.error || ''}
                retry={again}
              />
            )}
            <ChecksPane
              key={`${host}/${ws.id}/${thePr?.number}`}
              client={client}
              host={host}
              ws={ws}
              st={c.st}
              err={c.stErr}
              pr={thePr}
              stack={c.stack}
              known={!!list && !list.error}
              v={v}
              acts={c.acts}
              refresh={refresh}
              confirm={c.confirm}
            />
          </div>
        ),
    },
    history: {
      title: t('panel.tab.history'),
      listed: git,
      render: () => (
        <History
          key={`${host}/${ws.id}`}
          client={client}
          host={host}
          ws={ws}
          st={c.st}
          err={c.stErr}
          tick={tick}
          chat={c.chat}
          changes={c.changes}
          show={c.showPick}
          pr={thePr}
          stack={c.stack}
          acts={c.acts}
          refresh={refresh}
          confirm={c.confirm}
        />
      ),
    },
    // in git it opens without a ticket too: the work link or its note
    ticket: {
      title: ticket ? (
        <>
          {t('panel.tab.ticket')} <span className="meta">{ticket.key}</span>
        </>
      ) : (
        t('panel.tab.ticket')
      ),
      listed: !!ticket || !!lane,
      open: git || !!ticket || !!lane,
      render: () => (
        <>
          {!lane && c.workLink}
          {lane}
          {ticket ? (
            <TicketView
              key={host + ws.id + ticket.key + ws.ticket?.tracker}
              host={host}
              ticket={ticket}
              tick={tick}
            />
          ) : (
            !lane && <Empty>{t('ticket.none')}</Empty>
          )}
        </>
      ),
    },
    artifacts: {
      title: c.arts?.length ? (
        <>
          {t('panel.tab.artifacts')} <span className="meta">{c.arts.length}</span>
        </>
      ) : (
        t('panel.tab.artifacts')
      ),
      listed: c.hasArts,
      render: () => (
        <Artifacts
          list={c.arts}
          threads={c.threads}
          open={c.openFile}
        />
      ),
    },
    files: {
      title: t('panel.tab.files'),
      listed: true,
      render: () => (
        <Files
          client={client}
          host={host}
          ws={ws}
          tick={tick}
          open={c.openFile}
          menu={c.menu}
        />
      ),
    },
    status: {
      title: c.sync ? (
        <>
          {t('panel.tab.status')} {c.sync}
        </>
      ) : (
        t('panel.tab.status')
      ),
      listed: true,
      render: () => (
        <Status
          client={client}
          host={host}
          ws={ws}
          st={c.st}
          err={c.stErr}
          done={refresh}
          confirm={c.confirm}
        />
      ),
    },
  }
}

type DockCtx = Pick<Parameters<typeof Dock>[0], 'client' | 'd' | 'host' | 'ws' | 'tick'> & {
  ports: NonNullable<Parameters<typeof Dock>[0]['ports']>
  may: boolean // terminals are allowed here
  phone?: boolean // its terminals as a list (Terms), not tabs
}

// The dock's tabs but its terminals (termPane); a phone lists them on Terms instead.
export function dockPanes({ client, d, host, ws, ports, tick, phone, may }: DockCtx): Record<DockKind, Pane> {
  return {
    run: {
      title: phone ? t('dock.scripts') : t('dock.run'), // a phone's head has Run over it
      listed: true,
      render: () =>
        host
        && ws
        && d.runs && (
          <Scripts
            ports={ports}
            client={client}
            host={host}
            ws={d.runs}
            tick={tick}
            run={d.run}
            stop={d.stop}
          />
        ),
    },
    ports: {
      // a list, as a Tab's inline children are
      title: [
        t('dock.ports'),
        ' ',
        <span
          key="n"
          className="count"
        >
          {ports.length}
        </span>,
      ],
      listed: ports.length > 0,
      render: () =>
        host
        && ws && (
          <Ports
            client={client}
            host={host}
            ports={ports}
          />
        ),
    },
    terms: {
      title: [
        t('dock.terms'),
        ' ',
        d.mine.length > 0 && (
          <span
            key="n"
            className="count"
          >
            {d.mine.length}
          </span>
        ),
      ],
      listed: !!phone && may,
      render: () =>
        ws && (
          <div className="scripts">
            {!d.mine.length && <Empty>{t('dock.noTerms')}</Empty>}
            {d.mine.map((x) => (
              <div
                key={x.tid}
                className="line-row inset hit"
              >
                <button
                  type="button"
                  className="term-show hit-main"
                  onClick={() => d.show(x.tid)}
                >
                  <span className="strong trunc">{d.nameOf(x)}</span>
                  <span className="muted trunc">
                    {[x.host, wsLabel(ws)].join(' · ')}
                    <TermState
                      host={x.host}
                      row={d.rowOf(x)}
                    />
                  </span>
                </button>
                <IconButton
                  icon="x"
                  label={t('term.end')}
                  onClick={() => d.close(x)}
                />
              </div>
            ))}
          </div>
        ),
    },
  }
}

// A terminal: its tmux session, in the workspace's folder or (the host's own) the home folder. on: it shows.
type Shown = Pick<OpenTerm, 'host' | 'n' | 'ended' | 'run'> & Partial<Pick<OpenTerm, 'id' | 'dir'>>
export const termPane = <T extends Shown>(
  x: T,
  on: boolean,
  {
    client,
    d,
  }: {
    client: WsClient
    d: Record<'end' | 'restart', (x: T) => void> & {
      nameOf: (x: T) => string
      rowOf: (x: T) => HostTerm | undefined
      close: (x: T, exited?: boolean) => void
      seen: () => void
    }
  },
): Pick<Pane, 'title' | 'render'> => ({
  title: d.nameOf(x),
  render: () => (
    <>
      {x.ended && (
        <div className="banner warn flat">
          <span className="grow">{t('term.ended')}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => d.restart(x)}
          >
            {t('term.restart')}
          </button>
        </div>
      )}
      <Term
        key={x.run ?? 0}
        client={client}
        host={x.host}
        argv={tmuxNew(termName(x.id, x.n), x.dir)}
        active={on}
        onExit={(code) => (code === 0 ? d.close(x, true) : code !== -1 && d.end(x))}
        onSettle={d.seen}
      />
      <Seen
        key={`seen ${x.run ?? 0}`}
        host={x.host}
        row={d.rowOf(x)}
        on={on}
      />
      {on && (
        <Driver
          call={client.call}
          host={x.host}
          row={d.rowOf(x)}
        />
      )}
    </>
  ),
})
