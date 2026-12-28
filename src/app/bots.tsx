/** @jsxImportSource react */
// The messengers that one of the human's bots answers in: their part of its page, and the dialog that connects one.
import { type ReactNode, useEffect, useState } from 'react'

import { botLack, botSetup, healthText, lackAct, lackText, unsentText } from '../client/bots.ts'
import { type HelperRow, mailOf } from '../client/helpers.ts'
import { namesHint } from '../client/look.ts'
import { run } from '../client/notices.ts'
import { labOn } from '../client/scope.ts'
import { locale, t, tn } from '../i18n/index.ts'
import { type Bot, BOT_KINDS, BOTS, type BotKind, type HelperId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { CopyBtn } from './chat-rows.tsx'
import { Link } from './markdown.tsx'
import { Row, useLoad, useSave } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { ConfirmDialog, Dialog, DialogX, Switch } from './ui/ui.tsx'

// The messengers on a bot's page (helpers.tsx): each that it answers in, one that another bot has, and the buttons that
// connect the others. all: the bots of its host.
export function Messengers({
  client,
  row,
  all,
  up,
}: {
  client: WsClient
  row: HelperRow
  all: readonly HelperRow[]
  up: boolean
}) {
  const { host, x, mail } = row,
    own = mailOf(row),
    taken = isRemote
      ? []
      : mail.flatMap((b) => {
          const by = b.helper !== x.id && all.find((r) => r.x.id === b.helper)
          return by ? [{ kind: b.kind, by: by.x.name }] : []
        }),
    free = isRemote ? [] : BOT_KINDS.filter((k) => ![...own, ...taken].some((y) => y.kind === k))
  const [open, setOpen] = useState<BotKind>(),
    [off, setOff] = useState<BotKind>()
  const names = namesHint(all.find((r) => r !== row)?.x.name, labOn('factory'))
  if (isRemote && !own.length) return null
  return (
    <section className="vstack gap-2 bot-mail">
      <h3>{t('bots.title')}</h3>
      {!own.length && !taken.length && <p className="xs muted">{t('bots.note')}</p>}
      {own.map((bot) => (
        <OwnMessenger
          key={bot.kind}
          client={client}
          host={host}
          bot={bot}
          names={names}
          up={up}
          renew={() => setOpen(bot.kind)}
          disconnect={() => setOff(bot.kind)}
        />
      ))}
      {taken.map(({ kind, by }) => (
        <p
          key={kind}
          className="xs muted"
        >
          {t('bots.taken', { messenger: BOTS[kind].name, by, name: x.name })}
        </p>
      ))}
      {free.length > 0 && (
        <div className="bot-line">
          {free.map((k) => (
            <button
              key={k}
              type="button"
              className="btn ghost sm"
              disabled={!up}
              onClick={() => setOpen(k)}
            >
              {t('bots.connect', { name: BOTS[k].name })}
            </button>
          ))}
        </div>
      )}
      {off && (
        <ConfirmDialog
          text={t('bots.removeAsk', { name: BOTS[off].name, bot: x.name })}
          label={t('bots.remove')}
          act={() => client.call(host, 'bot.remove', { kind: off })}
          close={() => setOff(undefined)}
        />
      )}
      {open && (
        <BotDialog
          client={client}
          host={host}
          helper={x.id}
          kind={open}
          bot={own.find((b) => b.kind === open)}
          close={() => setOpen(undefined)}
        />
      )}
    </section>
  )
}

function OwnMessenger({
  client,
  host,
  bot,
  names,
  up,
  renew,
  disconnect,
}: {
  client: WsClient
  host: string
  bot: Bot
  names: string | undefined
  up: boolean
  renew: () => void
  disconnect: () => void
}) {
  const { name } = BOTS[bot.kind],
    lack = botLack(bot),
    lost = unsentText(bot),
    { approve = false, foreman = false } = bot,
    line = labOn('factory')
  const set = (v: { approve: boolean; foreman: boolean }) =>
    void run(client.call(host, 'bot.set', { kind: bot.kind, ...v }))
  return (
    <>
      <div className="bot-line">
        <b>{name}</b>
        <Health bot={bot} />
        <span className="xs muted grow">
          {[bot.name, bot.space, bot.account && t('bots.account', { id: bot.account })].filter(Boolean).join(' · ')}
        </span>
        {!isRemote && (
          <button
            type="button"
            className="btn ghost sm"
            disabled={!up}
            onClick={disconnect}
          >
            {t('bots.remove')}
          </button>
        )}
      </div>
      {lack && !isRemote && (
        <div className="au-notice warn">
          <p className="grow">{lackText(lack, bot.kind)}</p>
          <button
            type="button"
            className="btn sm"
            disabled={!up}
            onClick={renew}
          >
            {lackAct(lack)}
          </button>
        </div>
      )}
      {lost && <p className="xs warn">{lost}</p>}
      {!lack && names && <p className="xs muted">{names}</p>}
      {!lack && !isRemote && (
        <>
          <Row
            id={`bot-${bot.kind}-approve`}
            title={t('bots.approve')}
            desc={t(!approve ? 'bots.approveOff' : line ? 'bots.approveOnLine' : 'bots.approveOn', { name })}
          >
            <Switch
              aria-label={t('bots.approve')}
              checked={approve}
              disabled={!up}
              onChange={() => set({ approve: !approve, foreman })}
            />
          </Row>
          {line && (
            <Row
              id={`bot-${bot.kind}-foreman`}
              title={t('bots.foreman')}
              desc={t(approve ? 'bots.foremanNote' : 'bots.foremanOff')}
            >
              <Switch
                aria-label={t('bots.foreman')}
                checked={approve && foreman}
                disabled={!approve || !up}
                onChange={() => set({ approve, foreman: !foreman })}
              />
            </Row>
          )}
        </>
      )}
    </>
  )
}

const HEALTH = { live: 'ok', down: 'warn', refused: 'err' } as const
function Health({ bot }: { bot: Bot }) {
  if (botLack(bot) === 'link') return <span className="warn">{t('bots.unlinked')}</span>
  const role = HEALTH[bot.health]
  return (
    <span
      className={`bot-health${role === 'ok' ? '' : ` ${role}`}`}
      title={bot.why}
    >
      <span className={`dot ${role}`} />
      {healthText(bot)}
    </span>
  )
}

type Step = 'now' | 'done' | 'next'
const StepRow = ({ n, at, title, children }: { n: number; at: Step; title: string; children?: ReactNode }) => (
  <li className={`bot-step ${at}`}>
    <span className="mono">
      {at === 'done' ? (
        <Icon
          name="check"
          size={14}
        />
      ) : (
        n
      )}
    </span>
    <div className="au-stack">
      <b>{title}</b>
      {at === 'now' && children}
    </div>
  </li>
)

// Three steps: make the app, give its tokens, link the human's account by a code. Each shows from what the host says of
// the bot, so a dialog opened again goes on where it was.
function BotDialog({
  client,
  host,
  helper,
  kind,
  bot,
  close,
}: {
  client: WsClient
  host: string
  helper: HelperId
  kind: BotKind
  bot: Bot | undefined
  close: () => void
}) {
  const [tokens, setTokens] = useState<Record<string, string>>({}),
    save = useSave()
  const lack = bot ? botLack(bot) : 'none'
  const [renew] = useState(lack === 'refused') // it came for new tokens alone
  const { name, tokens: names } = BOTS[kind],
    setup = botSetup(kind),
    asks = lack === 'none' || lack === 'refused',
    ready = names.every((n) => tokens[n]?.trim())
  const connect = () =>
    save.go(async () => {
      const got = await client.call(host, 'bot.connect', {
        kind,
        tokens: Object.fromEntries(names.map((n) => [n, tokens[n]!.trim()])),
        lang: locale(),
        helper,
      })
      setTokens({})
      if (renew && got.account) close()
    })
  const account = bot?.account
  return (
    <Dialog
      className="bot-form"
      aria-label={t(renew ? 'bots.act.refused' : 'bots.connect', { name })}
      aria-busy={save.busy}
      dirty={Object.values(tokens).some(Boolean)}
      onClose={close}
    >
      <div className="dialog-head">
        <b className="grow">{t(renew ? 'bots.act.refused' : 'bots.connect', { name })}</b>
        <DialogX />
      </div>
      <ol className="bot-steps">
        {!renew && (
          <StepRow
            n={1}
            at={asks ? 'now' : 'done'}
            title={t(setup.make)}
          >
            <p className="xs muted">{t(setup.makeNote)}</p>
            <Link
              kind="git"
              className="btn"
              href={setup.url}
              title={t(setup.open)}
            >
              {t(setup.open)}
            </Link>
          </StepRow>
        )}
        <StepRow
          n={renew ? 1 : 2}
          at={asks ? 'now' : 'done'}
          title={tn('bots.tokens', names.length)}
        >
          {names.map((n) => (
            <label
              key={n}
              className="bot-token"
            >
              <span className="xs muted">{t(setup.tokens[n]!.label)}</span>
              <input
                className="input mono"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={setup.tokens[n]!.hint}
                maxLength={500}
                value={tokens[n] ?? ''}
                onChange={(e) => setTokens((x) => ({ ...x, [n]: e.target.value }))}
              />
            </label>
          ))}
        </StepRow>
        {!(renew && (asks || account)) && (
          <StepRow
            n={renew ? 2 : 3}
            at={asks ? 'next' : account ? 'done' : 'now'}
            title={account ? t('bots.linked', { id: account }) : t('bots.link')}
          >
            <LinkCode
              client={client}
              host={host}
              kind={kind}
              bot={bot}
            />
          </StepRow>
        )}
      </ol>
      <div className="dialog-foot au-foot">
        <span
          className={`xs grow ${save.err ? 'err' : 'muted'}`}
          aria-live="polite"
        >
          {save.err || (asks ? tn('bots.tokensStay', names.length) : account ? '' : t('bots.waiting', { name }))}
        </span>
        {!account || asks ? (
          <button
            type="button"
            className="btn"
            disabled={save.busy}
            onClick={close}
          >
            {t('common.cancel')}
          </button>
        ) : (
          <button
            type="button"
            className="btn solid"
            onClick={close}
          >
            {t('bots.finish')}
          </button>
        )}
        {asks && (
          <button
            type="button"
            className="btn solid"
            disabled={!ready || save.busy}
            onClick={connect}
          >
            {t(renew ? 'common.save' : 'bots.act.none')}
          </button>
        )}
      </div>
    </Dialog>
  )
}

function LinkCode({
  client,
  host,
  kind,
  bot,
}: {
  client: WsClient
  host: string
  kind: BotKind
  bot: Bot | undefined
}) {
  const [n, setN] = useState(0),
    [got, err] = useLoad(() => client.call(host, 'bot.link', { kind }), [host, kind, n])
  const [old, setOld] = useState(false),
    { meet } = botSetup(kind)
  useEffect(() => {
    setOld(false)
    if (!got) return
    const end = setTimeout(() => setOld(true), got.until - Date.now())
    return () => clearTimeout(end)
  }, [got])
  return (
    <>
      {meet && bot && got && !(meet.sends && old) && (
        <>
          <p className="xs muted">{t(meet.note)}</p>
          <Link
            kind="git"
            className="btn"
            href={meet.url(bot, got.code)}
            title={t(meet.label)}
          >
            {t(meet.label)}
          </Link>
        </>
      )}
      <p className="xs muted">{t(meet?.sends ? 'bots.orCode' : 'bots.sendCode', { bot: bot?.name ?? '' })}</p>
      {got && (
        <div className="au-ctl">
          <span className={`bot-code${old ? ' muted' : ''}`}>{got.code}</span>
          <CopyBtn
            text={got.code}
            className=""
          />
        </div>
      )}
      {err && <p className="xs err">{err}</p>}
      <div className="au-ctl">
        <span className="xs muted">{t(old ? 'bots.codeOld' : 'bots.codeNote')}</span>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => setN(n + 1)}
        >
          {t('bots.newCode')}
        </button>
      </div>
    </>
  )
}
