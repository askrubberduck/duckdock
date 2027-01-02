/** @jsxImportSource react */
// A PR's checks, the panel's Checks tab and the PR tab's: one list (pr-panel.html). Run again reruns an Actions check,
// To chat sends a failed one's log to the agent; two or more failed: each for all, above the list.
import { Fragment, useEffect, useState } from 'react'

import { CHECK_ROLE } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { checkTiming } from '../../client/prs/prs.ts'
import { msg } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { forgeCan, type ForgeInfo, type PrCheck, type ProjectId } from '../../protocol.ts'
import { Link, links } from '../chat/markdown.tsx'
import { pressKeys } from '../sidebar/row.tsx'
import { copy } from '../tauri.ts'
import { LogView } from '../term/term.tsx'
import { Elapsed } from '../ui/elapsed.tsx'
import { Chev, Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { Empty, IconButton } from '../ui/ui.tsx'
import { type PrActs } from './parts.tsx'

// A failed check's message to the agent, its failed log's tail fenced below when there is one.
const checkMsg = (name: string, n: number, tail: string) =>
  tail ? `${t('pr.fixCheck', { name, n })}\n\n\`\`\`\n${tail}\n\`\`\`` : t('pr.fixCheckNoLog', { name, n })
// Several failed checks in one message: each one's as checkMsg.
const checksMsg = (n: number, xs: { name: string; tail: string }[]) =>
  xs.map((x) => checkMsg(x.name, n, x.tail)).join('\n\n')

// The chat icon: each failed check's log tail (none: why), all in one message to the open chat; none while one is sent,
// or with no chat (fix).
export function useSendChecks(
  client: Client,
  host: string,
  project: ProjectId,
  n: number,
  fix: PrActs['fix'],
): ((cs: PrCheck[]) => void) | undefined {
  const [busy, setBusy] = useState(false)
  if (!fix || busy) return undefined
  return (cs) => {
    setBusy(true)
    void Promise.all(
      cs.map((c) =>
        client.call(host, 'pr.checkLog', { project, number: n, url: c.url ?? '' }).then(
          (r) => ({ name: c.name, tail: r.tail, why: '' }),
          (e) => ({ name: c.name, tail: '', why: msg(e) }),
        ),
      ),
    )
      .then((xs) =>
        fix(checksMsg(n, xs)).then(() => {
          const why = xs.find((x) => !x.tail)?.why
          notify(why === undefined ? t('pr.fixSent') : t('pr.fixSentNoLog', { why }), 'ok')
        }),
      )
      .catch((e) => notify(e))
      .finally(() => setBusy(false))
  }
}

// ↻ one check, else each failed one: hostd reports it running until GitHub starts it; the panel's refresh reads it in the
// panel and the tab.
export const rerunChecks = (
  client: Client,
  host: string,
  project: ProjectId,
  n: number,
  refresh: () => void,
  url?: string,
) =>
  void client
    .call(host, 'pr.rerun', { project, number: n, ...(url && { url }) })
    .then(() => notify(t('pr.reran'), 'ok'))
    .catch((e) => notify(e))
    .finally(refresh) // a rerun of several runs may fail after an earlier one started
export const canRerun = (c: PrCheck, forge?: ForgeInfo) => !!c.actions && !!c.url && forgeCan(forge, 'pr.rerun')

// A Checks tab's count (pr-panel.html): the finished checks of all, in red when one failed.
export const ChecksMeta = ({ checks }: { checks: PrCheck[] }) => (
  <span
    className={`meta${checks.some((c) => c.state === 'fail') ? ' err' : ''}`}
    title={t('pr.checksDone')}
  >
    {checks.filter((c) => c.state !== 'pending').length}/{checks.length}
  </span>
)

const ORDER: Record<PrCheck['state'], number> = { fail: 0, pending: 1, pass: 2, skipped: 3 }

// The job's timestamp on each log line (after gh's job and step columns): hidden in the list, sent as it is.
const STAMP = /^((?:[^\t\n]*\t){0,2})\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm

// The finished checks' logs, by attempt: the panel's Checks tab opens again without a gh run for each failed one.
const LOGS = ttlCache<Promise<{ tail: string }>>(10 * Duration.Minute, 50)

// Every check by state, failed first. A click opens its log tail under it (an Actions check; a failed one opens by
// itself), else a link to its page.
export function Checks({
  client,
  host,
  project,
  n,
  checks,
  acts,
  brief,
}: {
  client: Client
  host: string
  project: ProjectId
  n: number
  checks: PrCheck[]
  brief?: boolean // a part of the panel's tab: under its own heading, a long tail of passed checks folded
  acts: Pick<PrActs, 'refresh' | 'fix' | 'forge'>
}) {
  const send = useSendChecks(client, host, project, n, acts.fix)
  const rerun = (url?: string) => rerunChecks(client, host, project, n, acts.refresh, url)
  const fail = checks.filter((c) => c.state === 'fail')
  const reruns = (c: PrCheck) => canRerun(c, acts.forge)
  // two or more failed: each act for all, above the list
  const bulk = (fail.filter(reruns).length > 1 || (send && fail.length > 1)) && (
    <div className="hrow justify-end gap-1">
      {fail.filter(reruns).length > 1 && (
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => rerun()}
        >
          {t('pr.rerunAll')}
        </button>
      )}
      {send && fail.length > 1 && (
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => send(fail)}
        >
          {t('pr.sendAll')}
        </button>
      )}
    </div>
  )
  const toChat = (c: PrCheck) =>
    c.state === 'fail'
    && send && (
      <button
        type="button"
        className="btn ghost sm"
        title={t('pr.sendToAgent')}
        onClick={() => send([c])}
      >
        {t('pr.toChat')}
      </button>
    )
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [tall, setTall] = useState<Record<string, boolean>>({})
  const [logs, setLogs] = useState<Record<string, string>>({}) // by attempt: a rerun's is read again
  const [errs, setErrs] = useState<Record<string, string>>({}) // a failed read: the next open asks again
  // a row's key: its check's name, numbered when the forge lists more of that name (two Azure policies, jobs of two
  // workflows); never its url, which a rerun changes
  const keys = new Map(
    [...Map.groupBy(checks, (c) => c.name)].flatMap(([name, cs]) => cs.map((c, i) => [c, i ? `${name}\0${i}` : name])),
  )
  const keyOf = (c: PrCheck) => keys.get(c)!
  const at = (c: PrCheck) => `${c.url}#${c.startedAt ?? ''}#${c.state}` // a check that ends has a new log
  const sorted = checks.toSorted((a, b) => ORDER[a.state] - ORDER[b.state])
  // brief: the first three that ended well show, the rest in one row while it folds two or more
  const [all, setAll] = useState(false)
  const well = checks.filter((c) => c.state === 'pass' || c.state === 'skipped').length,
    folded = brief && !all && well > 4 ? well - 3 : 0
  const load = (c: PrCheck) => {
    const url = c.url
    if (!url || !c.actions || logs[at(c)] !== undefined) return
    const read = () => client.call(host, 'pr.checkLog', { project, number: n, url, all: c.state !== 'fail' })
    const log = c.state === 'pending' ? read() : LOGS.once(`${host}\0${project}\0${url}\0${at(c)}`, false, read)
    void log.then(
      (r) => setLogs((l) => ({ ...l, [at(c)]: r.tail })),
      (e) => setErrs((l) => ({ ...l, [at(c)]: msg(e) })),
    )
  }
  const isOpen = (c: PrCheck) => open[keyOf(c)] ?? (c.state === 'fail' && !!c.actions)
  // a failed Actions check opens with its log: read once
  const autoOpen = sorted
    .filter((c) => isOpen(c) && c.actions && logs[at(c)] === undefined)
    .map(at)
    .join('\n')
  useEffect(() => sorted.filter((c) => autoOpen.split('\n').includes(at(c))).forEach(load), [autoOpen])
  // a row (style: ui.css .list-row): its chevron, dot and name; at the right a failed one's To chat and Run again, else
  // its time; its menu opens its page. A click opens its log under it (an Actions check's tail; another's: its page).
  return (
    <>
      {brief ? (
        <div className="spread">
          <h4 className="section-label">{t('panel.tab.checks')}</h4>
          {bulk}
        </div>
      ) : (
        bulk
      )}
      {sorted.length === 0
        && (brief ? <div className="muted xs">{t('pr.noChecks')}</div> : <Empty>{t('pr.noChecks')}</Empty>)}
      <div className="check-list">
        {(folded ? sorted.slice(0, -folded) : sorted).map((c) => {
          const o = isOpen(c),
            timing = checkTiming(c),
            log = logs[at(c)],
            toggle = () => (setOpen((x) => ({ ...x, [keyOf(c)]: !o })), !o && load(c))
          return (
            <Fragment key={keyOf(c)}>
              <div
                className="row list-row"
                aria-expanded={o}
                onClick={toggle}
                {...pressKeys(toggle)}
              >
                <Chev />
                <span
                  className={`dot ${CHECK_ROLE[c.state]}`}
                  role="img"
                  aria-label={t(`pr.check.${c.state}`)}
                  title={t(`pr.check.${c.state}`)}
                />
                <span className="trunc grow">{c.name}</span>
                <span
                  className="hstack gap-2 flex-none"
                  onClick={(e) => e.stopPropagation()}
                >
                  {c.state === 'fail' ? (
                    <>
                      {toChat(c)}
                      {reruns(c) && (
                        <button
                          type="button"
                          className="link xs"
                          onClick={() => rerun(c.url)}
                        >
                          {t('pr.rerun')}
                        </button>
                      )}
                    </>
                  ) : c.state === 'pending' && !timing ? (
                    <span className="meta">{t('pr.check.pending')}</span>
                  ) : (
                    timing && (
                      <span className="meta">
                        <Elapsed {...timing} />
                      </span>
                    )
                  )}
                  <MenuButton
                    className="icon-btn dots reveal"
                    label={t('menu.more')}
                    items={() => [{ label: t('pr.openCheck'), disabled: !c.url, act: () => links.git(c.url!, host) }]}
                  >
                    <Icon name="more" />
                  </MenuButton>
                </span>
              </div>
              {o && (
                <div className="script-out">
                  {c.actions && c.url ? (
                    log === undefined ? (
                      <div className="muted">{errs[at(c)] ?? t('common.loading')}</div>
                    ) : log ? (
                      <>
                        <div className="hrow justify-end gap-1">
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => setTall((m) => ({ ...m, [at(c)]: !m[at(c)] }))}
                          >
                            {t(tall[at(c)] ? 'pane.fold' : 'pane.unfold')}
                          </button>
                          <IconButton
                            icon="copy"
                            label={t('log.copy')}
                            onClick={() => copy(log.replace(STAMP, '$1'))}
                          />
                        </div>
                        <LogView
                          text={log.replace(STAMP, '$1')}
                          rows={tall[at(c)] ? 40 : 16}
                          onLink={(url) => links.git(url, host)}
                        />
                      </>
                    ) : (
                      <div className="muted">{t('panel.noOutput')}</div>
                    )
                  ) : c.url ? (
                    <Link
                      className="link"
                      href={c.url}
                      kind="git"
                      host={host}
                    >
                      {t('pr.openCheck')}
                    </Link>
                  ) : (
                    <div className="muted">{t('panel.noOutput')}</div>
                  )}
                </div>
              )}
            </Fragment>
          )
        })}
        {folded > 0 && (
          <button
            type="button"
            className="row list-row"
            aria-expanded={false}
            onClick={() => setAll(true)}
          >
            <Chev />
            <span className="muted">{t('pr.checksMore', { n: folded })}</span>
          </button>
        )}
      </div>
    </>
  )
}
