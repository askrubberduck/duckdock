/** @jsxImportSource react */
// A project's choice of another host for its long commands, in the project's form. Behind the Labs switch until it is
// set. The other side is settings-lend.tsx.
import { executorOf, letIn, peersOf, reach } from '../client/borrow.ts'
import { state } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { letsIn, type ProjectSettings } from '../protocol.ts'
import { lab } from './models.tsx'
import { Err, Row, Sec, useLoad, useSave } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { Select } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

// Every host that answers now, each with its machine's id.
export const usePeers = (call: Client['call'], gen = 0) => {
  const up = state.hosts.flatMap((h) => (h.connected ? [h.name] : [])).join('\n')
  return useLoad(() => peersOf(call, up.split('\n')), [up, gen], [])
}

type Borrow = NonNullable<ProjectSettings['borrow']>
// The draft's text fields, one entry a line.
type BorrowDraft = { executor?: Borrow['executor']; commands: string; back: string; env: boolean }
export const draftOf = (b?: Borrow): BorrowDraft => ({
  executor: b?.executor,
  commands: (b?.commands ?? []).join('\n'),
  back: (b?.back ?? []).join('\n'),
  env: !!b?.env,
})
const lines = (s: string, tidy = (x: string) => x) => {
  const l = s
    .split('\n')
    .map((x) => tidy(x.trim()))
    .filter(Boolean)
  return l.length ? l : undefined
}
export const borrowOf = (d: BorrowDraft): Borrow | undefined =>
  d.executor && {
    executor: d.executor,
    commands: lines(d.commands),
    back: lines(d.back, (x) => x.replace(/\/+$/, '')),
    env: d.env || undefined,
  }

type BorrowProps = { call: Client['call']; host: string; d: BorrowDraft; set: (d: BorrowDraft) => void }
export const BorrowSec = (p: BorrowProps) =>
  !isRemote && (lab('borrow') || p.d.executor) ? <BorrowRows {...p} /> : null
function BorrowRows({ call, host, d, set }: BorrowProps) {
  const [all, err, reload] = usePeers(call)
  const s = useSave()
  const me = all?.find((x) => x.host === host),
    to = d.executor,
    there = all?.find((x) => x.machine === to?.machine)
  const open = !!to && !!me && !!there && letsIn(there.lend, me.machine)
  const [, unreached] = useLoad(async () => (open ? reach(call, host, to) : null), [open, to?.machine, to?.host])
  const put = (p: Partial<BorrowDraft>) => set({ ...d, ...p })
  const options = [
    { value: '', label: t('borrow.none') },
    ...(all ?? []).filter((x) => x !== me).map((x) => ({ value: x.machine as string, label: x.name })),
    ...(to && !there ? [{ value: to.machine as string, label: to.name }] : []),
  ]
  const pick = (m: string) => {
    if (m === (to?.machine ?? '')) return // it may not answer now
    const x = all?.find((y) => y.machine === m)
    put({ executor: x && executorOf(x) })
  }
  return (
    <Sec
      id="borrow"
      title={t('borrow.title')}
    >
      <Row
        id="borrow-host"
        title={t('borrow.host')}
        desc={t('borrow.hostHint', { host: me?.name ?? host })}
      >
        <Select
          label={t('borrow.host')}
          value={to?.machine ?? ''}
          options={options}
          disabled={!me}
          onChange={pick}
        />
      </Row>
      <Err e={err || s.err} />
      {to && me && there && !open && (
        <div className="hrow gap-2">
          <span className="grow">
            <span className="warn">{t('borrow.closed', { host: to.name, source: me.name })}</span>
            <br />
            <small className="muted">{t('borrow.closedHint', { host: to.name, source: me.name })}</small>
          </span>
          <button
            type="button"
            className="btn sm solid"
            disabled={s.busy}
            onClick={() =>
              void s.go(() => call(there.host, 'settings.setHost', { patch: letIn(there, me) }).then(reload))
            }
          >
            {t('lend.allow')}
          </button>
        </div>
      )}
      {to && me && unreached && (
        <small className="err">{t('borrow.unreached', { source: me.name, host: to.name, error: unreached })}</small>
      )}
      {to && all && !there && <small className="warn">{t('borrow.away', { host: to.name })}</small>}
      {there?.engine && there.engine.state !== 'ready' && (
        <small className="err">{t('sandbox.docker', { error: there.engine.error ?? '' })}</small>
      )}
      {to && (
        <>
          <Row
            id="borrow-commands"
            title={t('borrow.commands')}
            desc={t('borrow.commandsHint', { host: to.name })}
            wide
          >
            <textarea
              className="input mono"
              rows={3}
              aria-label={t('borrow.commands')}
              value={d.commands}
              onChange={(e) => put({ commands: e.target.value })}
            />
          </Row>
          <Row
            id="borrow-back"
            title={t('borrow.back')}
            desc={t('borrow.backHint')}
            wide
          >
            <textarea
              className="input mono"
              rows={2}
              aria-label={t('borrow.back')}
              value={d.back}
              onChange={(e) => put({ back: e.target.value })}
            />
          </Row>
          <Row
            id="borrow-env"
            title={t('borrow.env')}
            desc={t('borrow.envHint', { host: to.name })}
          >
            <Switch
              name="borrowEnv"
              aria-label={t('borrow.env')}
              checked={d.env}
              onChange={(e) => put({ env: e.target.checked })}
            />
          </Row>
          <small className="muted">{t('borrow.shared')}</small>
        </>
      )}
    </Sec>
  )
}
