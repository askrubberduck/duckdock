/** @jsxImportSource react */
// A PR's checks, the panel's and the PR tab's: one list, two shapes. ↻ reruns an Actions check, ↑ sends a failed one's
// log to the agent; two or more failed: both for all, above the list.
import { type ReactNode, useEffect, useState } from 'react'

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

// ↑: each failed check's log tail (none: why), all in one message to the open chat; none while one is sent, or with no
// chat (fix).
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

// all false (the panel): failed first, then running, the passed ones on one row; the list opens by itself while one
// fails or runs, a row opens its page. all true (the tab): every check by state; a row opens its log tail (an Actions
// check), a failed one by itself; ↗ its page.
export function Checks({
  client,
  host,
  project,
  n,
  checks,
  acts,
  all,
}: {
  client: Client
  host: string
  project: ProjectId
  n: number
  checks: PrCheck[]
  acts: Pick<PrActs, 'refresh' | 'fix'>
  all?: boolean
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
      {fail.some((c) => c.actions) && (
        <IconButton
          icon="refresh"
          label={t('pr.rerunAll')}
          onClick={() => rerun()}
        />
      )}
      {send && fail.length > 1 && (
        <IconButton
          icon="arrowUp"
          label={t('pr.sendAll')}
          onClick={() => send(fail)}
        />
      )}
    </>
  )
  // a row's ↻ and ↑ (a failed one) and its time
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
            icon="arrowUp"
            label={t('pr.sendToAgent')}
            onClick={(e) => (e.stopPropagation(), send([c]))}
          />
        )}
        <span className="dim small">{timing && <Elapsed {...timing} />}</span>
      </>
    )
  }
  return all ? (
    <Logs
      client={client}
      host={host}
      project={project}
      checks={checks}
      bulk={bulk}
      tools={tools}
    />
  ) : (
    <Brief
      host={host}
      checks={checks}
      fail={fail}
      bulk={bulk}
      tools={tools}
    />
  )
}

function Brief({
  host,
  checks,
  fail,
  bulk,
  tools,
}: {
  host: string
  checks: PrCheck[]
  fail: PrCheck[]
  bulk: ReactNode
  tools: (c: PrCheck) => ReactNode
}) {
  const pending = checks.filter((c) => c.state === 'pending'),
    pass = checks.filter((c) => c.state === 'pass')
  const [open, setOpen] = useState<boolean>()
  const shown = open ?? fail.length + pending.length > 0
  const go = (c: PrCheck) => c.url && links.git(c.url, host)
  const counts = [
    fail.length && tn('pr.failedN', fail.length),
    pending.length && tn('pr.pendingN', pending.length),
    pass.length && tn('pr.passedN', pass.length),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="checks">
      <div
        className="row"
        role="button"
        tabIndex={0}
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(!shown))}
      >
        <Icon
          name={shown ? 'chevronDown' : 'chevronRight'}
          size={12}
        />
        <b>{t('pr.checks')}</b>
        <span className="dim small grow trunc">{checks.length ? counts : t('pr.noChecks')}</span>
      </div>
      {shown && fail.length > 1 && (
        <div className="row off">
          <b className="err grow small">{tn('pr.failedN', fail.length)}</b>
          {bulk}
        </div>
      )}
      {shown
        && [...fail, ...pending].map((c) => (
          <div
            key={c.name}
            className={`row${c.url ? '' : ' off'}`}
            role={c.url ? 'link' : undefined}
            tabIndex={c.url ? 0 : -1}
            title={c.url ? t('pr.openCheck') : undefined}
            onClick={() => go(c)}
            onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && go(c)}
          >
            <StateIcon s={c.state} />
            <span className="name grow trunc">{c.name}</span>
            {tools(c)}
          </div>
        ))}
      {shown && pass.length > 0 && (
        <div className="row off dim">
          <StateIcon s="pass" />
          <span className="grow trunc">{pass.map((c) => c.name).join(', ')}</span>
          <span className="small">{t('pr.passed')}</span>
        </div>
      )}
    </div>
  )
}

function Logs({
  client,
  host,
  project,
  checks,
  bulk,
  tools,
}: {
  client: Client
  host: string
  project: ProjectId
  checks: PrCheck[]
  bulk: ReactNode
  tools: (c: PrCheck) => ReactNode
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [logs, setLogs] = useState<Record<string, string>>({}) // by attempt: a rerun's is read again
  const at = (c: PrCheck) => `${c.name}#${c.startedAt ?? ''}`
  const sorted = checks.toSorted((a, b) => ORDER[a.state] - ORDER[b.state])
  const load = (c: PrCheck) =>
    c.url
    && logs[at(c)] === undefined
    && void client.call(host, 'pr.checkLog', { project, url: c.url, all: c.state !== 'fail' }).then(
      (r) => setLogs((l) => ({ ...l, [at(c)]: r.tail })),
      (e) => setLogs((l) => ({ ...l, [at(c)]: msg(e) })),
    )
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
                onClick={() =>
                  c.actions
                    ? (setOpen((x) => ({ ...x, [c.name]: !o })), !o && load(c))
                    : c.url && links.git(c.url, host)
                }
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.click()}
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
                {c.url && (
                  <IconButton
                    icon="arrowUpRight"
                    label={t('pr.openCheck')}
                    onClick={(e) => (e.stopPropagation(), links.git(c.url!, host))}
                  />
                )}
              </div>
              {o && <pre className="pr-log">{logs[at(c)] ?? t('common.loading')}</pre>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
