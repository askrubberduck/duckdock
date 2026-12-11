/** @jsxImportSource react */
// A kit version's approval (kit.review, then kit.approve): what it may run against the ready version, for every host
// of the kit, the offline and future ones too. And a host's kit log (kit.log).
import { useEffect, useState } from 'react'

import { kitSource, lineDiff, reviewFiles } from '../client/kit-look.ts'
import { useKitLog } from '../client/kit-reads.ts'
import { t } from '../i18n/index.ts'
import type { KitExec, KitReview, LibraryKit } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err, useSave } from './settings-kit.tsx'
import { LogView } from './term.tsx'
import { Dialog } from './ui/ui.tsx'

// The kits' source; '' while it is not known: its calls fail, saying so.
const src = () => kitSource() ?? ''

const short = (v: string) => v.slice(0, 4)

// Each line of what the version runs, + new, - gone, ' ' kept: packages, plugins, binaries with their sha256s, MCP
// servers.
const execLines = (x: KitExec | null) => [
  ...(x?.pkg ?? []).map((p) => `pkg   ${p.name}`),
  ...(x?.npm ?? []).map((p) => `npm   ${p.name}`),
  ...(x?.plugins ?? []).map((p) => `plugin: ${p.name}@${p.marketplace} (${p.agent})`),
  ...(x?.bin ?? []).flatMap((b) => [
    `bin   ${b.name}  ${b.url}`,
    ...Object.entries(b.sha256).map(([k, v]) => `        ${k}  ${v.slice(0, 4)}…${v.slice(-4)}`),
  ]),
]
const mcpLines = (x: KitExec | null) =>
  Object.entries(x?.mcp ?? {}).flatMap(([n, m]) => [
    `${n}  ${[m.command, ...(m.args ?? [])].join(' ')}`,
    `      repos  ${m.repos.join(', ') || '—'}`,
    ...(m.env
      ? [
          `      secrets  ${Object.values(m.env)
            .map((v) => v.slice(9, -1))
            .join(', ')}`,
        ]
      : []),
  ])
function Diff({ a, b }: { a: string[]; b: string[] }) {
  const d = lineDiff(a.join('\n'), b.join('\n'))
  return (
    <pre className="kit-diff">
      {d.map((x, i) => (
        <span
          key={i}
          className={x.op === '+' ? 'add' : x.op === '-' ? 'del' : ''}
        >
          {`${x.op} ${x.line}\n`}
        </span>
      ))}
    </pre>
  )
}

export function KitApprove({
  client,
  kit,
  hosts,
  close,
  done,
}: {
  client: Pick<WsClient, 'call'>
  kit: LibraryKit
  hosts: number // the kit's hosts now
  close: () => void
  done: () => void
}) {
  const [r, setR] = useState<KitReview>()
  const s = useSave()
  useEffect(() => void s.go(() => client.call(src(), 'kit.review', { name: kit.name }).then(setR)), [kit.version])
  const from = r?.from ?? null
  return (
    <Dialog
      className="kit-approve"
      onClose={close}
    >
      <h3>
        {t('kits.approve.title', {
          name: kit.name,
          from: from ? short(from.version) : '—',
          to: short(r?.to.version ?? kit.version),
        })}
      </h3>
      <p className="muted">{t('kits.approve.scope', { n: hosts })}</p>
      <Err e={s.err} />
      {r && (
        <>
          {(!!execLines(r.to).length || !!execLines(from).length) && (
            <>
              <b>{t('kits.approve.tools')}</b>
              <Diff
                a={execLines(from)}
                b={execLines(r.to)}
              />
            </>
          )}
          {(r.to.install !== null || from?.install) && (
            <>
              <b>install.sh</b>
              <Diff
                a={(from?.install ?? '').split('\n')}
                b={(r.to.install ?? '').split('\n')}
              />
            </>
          )}
          {(!!mcpLines(r.to).length || !!mcpLines(from).length) && (
            <>
              <b>MCP</b>
              <Diff
                a={mcpLines(from)}
                b={mcpLines(r.to)}
              />
            </>
          )}
          <p className="muted">{t('kits.approve.hint')}</p>
          <details
            className="section adv"
            open={![r.to, from].some((x) => x && (execLines(x).length || x.install || mcpLines(x).length))}
          >
            <summary>
              <b>
                {t('kits.approve.files', {
                  added: r.files.added.length,
                  changed: r.files.changed.length,
                  removed: r.files.removed.length,
                })}
              </b>
            </summary>
            <pre className="kit-diff">{reviewFiles(r).join('\n')}</pre>
          </details>
          <p className="muted">
            {from ? t('kits.approve.holds', { v: short(from.version) }) : t('kits.approve.holdsNone')}
          </p>
        </>
      )}
      <div className="actions">
        <button
          className="btn"
          type="button"
          onClick={close}
        >
          {t('kits.approve.later')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="btn solid"
          disabled={!r}
          onClick={() =>
            void s.go(() =>
              client.call(src(), 'kit.approve', { name: kit.name, exec: r!.to.exec }).then(() => (done(), close())),
            )
          }
        >
          {t('kits.approve.go', { v: short(r?.to.version ?? kit.version) })}
        </button>
      </div>
    </Dialog>
  )
}

export function KitLog({
  client,
  host,
  name,
  live,
  rev,
  close,
  rerun,
}: {
  client: Pick<WsClient, 'call'>
  host: string
  name: string
  live: boolean // the kit runs now
  rev: string // changes with its host's connection and its install.sh's run
  close: () => void
  rerun: () => void
}) {
  const { text, err } = useKitLog(client.call, host, name, live, rev)
  return (
    <Dialog
      className="notices install-log"
      onClose={close}
    >
      <h3>{t('kits.logTitle', { name, host })}</h3>
      <Err e={err} />
      {text ? <LogView text={text} /> : text === '' && <p className="muted">{t('kits.logNone')}</p>}
      <div className="actions">
        <span className="grow" />
        <button
          className="btn"
          type="button"
          onClick={close}
        >
          {t('settings.close')}
        </button>
        <button
          type="button"
          className="btn solid"
          onClick={() => (close(), rerun())}
        >
          {t('kits.rerun')}
        </button>
      </div>
    </Dialog>
  )
}
