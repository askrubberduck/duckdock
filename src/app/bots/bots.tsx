/** @jsxImportSource react */
// The messenger of the human's bots: its part of a bot's panel, and the dialog that connects one.
import { type ReactNode, useEffect, useState } from 'react'

import { botLack, botSetup, healthText, lackAct, lackText, unsentText } from '../../client/bots/bots.ts'
import type { HelperRow } from '../../client/bots/helpers.ts'
import { run } from '../../client/notices.ts'
import { labOn } from '../../client/scope.ts'
import { locale, t, tn } from '../../i18n/index.ts'
import { type Bot, BOT_KINDS, BOTS, type BotKind } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Link } from '../chat/markdown.tsx'
import { CopyBtn } from '../chat/rows.tsx'
import { Row, useLoad, useSave } from '../settings/kit.tsx'
import { isRemote } from '../tauri.ts'
import { Chev, Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { ConfirmDialog, Dialog, DialogX, Switch } from '../ui/ui.tsx'

// The messenger on a bot's panel (bots/about.tsx): one connection serves every bot of its host, and the bot's own choice
// is whether it writes there first.
export function BotMail({ client, row }: { client: WsClient; row: HelperRow }) {
  const { host, x, up, mail } = row,
    [open, setOpen] = useState<BotKind>(),
    [off, setOff] = useState<BotKind>()
  if (isRemote && !mail.length) return null
  const writes = !row.state?.quiet,
    free = isRemote ? [] : BOT_KINDS.filter((k) => !mail.some((b) => b.kind === k)),
    to = t('helper.mailTo', { name: mail.map((b) => BOTS[b.kind].name).join(', ') })
  return (
    <section>
      <h3>{t('helper.mail')}</h3>
      {mail.length > 0 ? (
        <div className="bot-fact">
          <span className="grow vstack">
            {to}
            <span className="xs muted">{t('helper.mailNote')}</span>
          </span>
          <Switch
            aria-label={to}
            checked={writes}
            disabled={!up || isRemote}
            onChange={() => void run(client.call(host, 'helper.set', { id: x.id, quiet: writes }))}
          />
        </div>
      ) : (
        <p className="xs muted">{t('helper.mailNone')}</p>
      )}
      {mail.map((bot) => (
        <details
          key={bot.kind}
          className="bot-mail"
          open={botLack(bot) ? true : undefined}
        >
          <summary>
            <Chev />
            {BOTS[bot.kind].name}
            <Health bot={bot} />
          </summary>
          <OwnMessenger
            client={client}
            host={host}
            bot={bot}
            up={up}
            renew={() => setOpen(bot.kind)}
            disconnect={() => setOff(bot.kind)}
          />
        </details>
      ))}
      {free.length > 0 && (
        <MenuButton
          className="btn ghost sm"
          disabled={!up}
          items={() => free.map((k) => ({ label: BOTS[k].name, act: () => setOpen(k) }))}
        >
          {t('bots.act.none')}
        </MenuButton>
      )}
      {off && (
        <ConfirmDialog
          text={t('bots.removeAsk', { name: BOTS[off].name })}
          label={t('bots.remove')}
          act={() => client.call(host, 'bot.remove', { kind: off })}
          close={() => setOff(undefined)}
        />
      )}
      {open && (
        <BotDialog
          client={client}
          host={host}
          kind={open}
          bot={mail.find((b) => b.kind === open)}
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
  up,
  renew,
  disconnect,
}: {
  client: WsClient
  host: string
  bot: Bot
  up: boolean
  renew: () => void
  disconnect: () => void
}) {
  const { name } = BOTS[bot.kind],
    lack = botLack(bot),
    lost = unsentText(bot),
    { approve = false, foreman = false } = bot
  return (
    <>
      <div className="bot-line">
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
      {!lack && !isRemote && (
        <>
          <Row
            id={`bot-${bot.kind}-approve`}
            title={t('bots.approve')}
            desc={t(!approve ? 'bots.approveOff' : labOn('factory') ? 'bots.approveOnLine' : 'bots.approveOn', {
              name,
            })}
          >
            <Switch
              aria-label={t('bots.approve')}
              checked={approve}
              disabled={!up}
              onChange={() => void run(client.call(host, 'bot.set', { kind: bot.kind, approve: !approve, foreman }))}
            />
          </Row>
          {labOn('factory') && (
            <Row
              id={`bot-${bot.kind}-foreman`}
              title={t('bots.foreman')}
              desc={t(approve ? 'bots.foremanOn' : 'bots.foremanOff')}
            >
              <Switch
                aria-label={t('bots.foreman')}
                checked={approve && foreman}
                disabled={!up || !approve}
                onChange={() => void run(client.call(host, 'bot.set', { kind: bot.kind, approve, foreman: !foreman }))}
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
  kind,
  bot,
  close,
}: {
  client: WsClient
  host: string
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
        <h2 className="title grow">{t(renew ? 'bots.act.refused' : 'bots.connect', { name })}</h2>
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
