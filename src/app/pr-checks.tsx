/** @jsxImportSource react */
// A PR's checks, the panel's Checks tab and the PR tab's: one list. ↻ reruns an Actions check, the chat icon sends a
// failed one's log to the agent; two or more failed: each for all, above the list.
import { useEffect, useState } from 'react'

import { ttlCache } from '../cache.ts'
import { checkTiming } from '../client/prs.ts'
import { msg, notify, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import type { PrCheck, ProjectId } from '../protocol.ts'
import { links } from './markdown.tsx'
import { StateIcon, type PrActs } from './pr-parts.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'

// A failed check's message to the agent, its failed log's tail fenced below when there is one.
export const checkMsg = (name: string, n: number, tail: string) =>
  tail ? `${t('pr.fixCheck', { name, n })}\n\n\`\`\`\n${tail}\n\`\`\`` : t('pr.fixCheckNoLog', { name, n })
// Several failed checks in one message: each one's as checkMsg.
const checksMsg = (n: number, xs: { name: string; tail: string }[]) =>
  xs.map((x) => checkMsg(x.name, n, x.tail)).join('\n\n')

// The chat icon: each failed check's log tail (none: why), all in one message to the open chat; none while one is sent,
// or with no chat (fix).
function useSendChecks(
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
        client.call(host, 'pr.checkLog', { project, url: c.url ?? '' }).then(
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
      .catch((e) => notifyError(e))
      .finally(() => setBusy(false))
  }
}

const ORDER: Record<PrCheck['state'], number> = { fail: 0, pending: 1, pass: 2, skipped: 3 }

// The job's timestamp on each log line (after gh's job and step columns): hidden in the list, sent as it is.
const STAMP = /^((?:[^\t\n]*\t){0,2})\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm

// The finished checks' logs, by attempt: the panel's Checks tab opens again without a gh run for each failed one.
const LOGS = ttlCache<Promise<{ tail: string }>>(10 * 60_000, 50)

// Every check by state, failed first. A row opens its log tail (an Actions check), a failed one by itself, and ↗ its
// page; another's row opens its page.
export function Checks({
  client,
  host,
  project,
  n,
  checks,
  acts,
}: {
  client: Client
  host: string
  project: ProjectId
  n: number
  checks: PrCheck[]
  acts: Pick<PrActs, 'refresh' | 'fix'>
}) {
  const send = useSendChecks(client, host, project, n, acts.fix)
  // ↻: hostd reports it running until GitHub starts it; the panel's refresh reads it in the panel and the tab.
  const rerun = (url?: string) =>
    void client
      .call(host, 'pr.rerun', { project, number: n, ...(url && { url }) })
      .then(() => notify(t('pr.reran'), 'ok'))
      .catch((e) => notifyError(e))
      .finally(() => acts.refresh()) // a rerun of several runs may fail after an earlier one started
  const fail = checks.filter((c) => c.state === 'fail')
  const bulk = (
    <>
      {fail.filter((c) => c.actions).length > 1 && (
        <IconButton
          icon="refresh"
          label={t('pr.rerunAll')}
          onClick={() => rerun()}
        />
      )}
      {send && fail.length > 1 && (
        <IconButton
          icon="messageSquare"
          label={t('pr.sendAll')}
          onClick={() => send(fail)}
        />
      )}
    </>
  )
  // a row's ↻ and send (a failed one) and its time
  const tools = (c: PrCheck) => {
    const timing = checkTiming(c)
    return (
      <>
        {c.state === 'fail' && c.actions && c.url && (
          <IconButton
            icon="refresh"
            label={t('pr.rerun')}
            onClick={(e) => (e.stopPropagation(), rerun(c.url))}
          />
        )}
        {c.state === 'fail' && send && (
          <IconButton
            icon="messageSquare"
            label={t('pr.sendToAgent')}
            onClick={(e) => (e.stopPropagation(), send([c]))}
          />
        )}
        <span className="dim small">{timing && <Elapsed {...timing} />}</span>
      </>
    )
  }
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [logs, setLogs] = useState<Record<string, string>>({}) // by attempt: a rerun's is read again
  const at = (c: PrCheck) => `${c.name}#${c.startedAt ?? ''}`
  const sorted = checks.toSorted((a, b) => ORDER[a.state] - ORDER[b.state])
  const load = (c: PrCheck) => {
    const url = c.url
    if (!url || logs[at(c)] !== undefined) return
    const read = () => client.call(host, 'pr.checkLog', { project, url, all: c.state !== 'fail' })
    const log = c.state === 'pending' ? read() : LOGS.once(`${host}\0${project}\0${url}\0${at(c)}`, false, read)
    void log.then(
      (r) => setLogs((l) => ({ ...l, [at(c)]: r.tail })),
      (e) => setLogs((l) => ({ ...l, [at(c)]: msg(e) })),
    )
  }
  const isOpen = (c: PrCheck) => open[c.name] ?? (c.state === 'fail' && !!c.actions)
  // a failed Actions check opens with its log: read once
  const autoOpen = sorted
    .filter((c) => isOpen(c) && c.actions && logs[at(c)] === undefined)
    .map(at)
    .join('\n')
  useEffect(() => sorted.filter((c) => autoOpen.split('\n').includes(at(c))).forEach(load), [autoOpen])
  return (
    <div className="pr-pane">
      <div className="pr-box">
        <div className="pr-box-head small">
          <b className="grow">{tn('pr.checksN', checks.length)}</b>
          {bulk}
        </div>
        {sorted.length === 0 && <div className="pr-box-body dim">{t('pr.noChecks')}</div>}
        {sorted.map((c) => {
          const o = isOpen(c) && !!c.actions
          return (
            <div key={c.name}>
              <div
                className="row pr-check"
                role="button"
                tabIndex={0}
                aria-expanded={c.actions ? o : undefined}
                title={!c.actions && c.url ? t('pr.openCheck') : undefined}
                onClick={() =>
                  c.actions
                    ? (setOpen((x) => ({ ...x, [c.name]: !o })), !o && load(c))
                    : c.url && links.git(c.url, host)
                }
                onKeyDown={(e) =>
                  e.target === e.currentTarget
                  && (e.key === 'Enter' || e.key === ' ')
                  && (e.preventDefault(), e.currentTarget.click())
                }
              >
                <span className="pr-chev">
                  {c.actions && (
                    <Icon
                      name={o ? 'chevronDown' : 'chevronRight'}
                      size={12}
                    />
                  )}
                </span>
                <StateIcon s={c.state} />
                <span className="grow trunc">{c.name}</span>
                {tools(c)}
                {c.actions && c.url && (
                  <IconButton
                    icon="arrowUpRight"
                    label={t('pr.openCheck')}
                    onClick={(e) => (e.stopPropagation(), links.git(c.url!, host))}
                  />
                )}
              </div>
              {o && <pre className="pr-log">{logs[at(c)]?.replace(STAMP, '$1') ?? t('common.loading')}</pre>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
