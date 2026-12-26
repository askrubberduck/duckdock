/** @jsxImportSource react */
// The human's messenger bots: Settings' rows, the dialog that connects one, and the notice of what a bot lacks, which
// the automation's form and page show.
import { type ReactNode, useEffect, useState } from 'react'

import {
  type BotLack,
  botLack,
  botSetup,
  healthText,
  type HostBots,
  lackAct,
  lackText,
  useBots,
} from '../client/bots.ts'
import { state } from '../client/store.ts'
import { locale, t, tn } from '../i18n/index.ts'
import { type Bot, BOT_KINDS, BOTS, type BotKind } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { CopyBtn } from './chat-rows.tsx'
import { Link } from './markdown.tsx'
import { Row, Sec, useLoad, useSave } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { Select } from './ui/menu.tsx'
import { ConfirmDialog, Dialog, DialogX } from './ui/ui.tsx'

const accountText = (b: Bot, host: string) =>
  [
    t('bots.at', { bot: [b.name, b.space].filter(Boolean).join(' · '), host }),
    b.account && t('bots.account', { id: b.account }),
  ]
    .filter(Boolean)
    .join(' · ')

export function BotsSec({ client }: { client: WsClient }) {
  const bots = useBots(client, true),
    [off, setOff] = useState<{ kind: BotKind; host: string }>(),
    [open, setOpen] = useState<{ kind: BotKind; host?: string }>()
  const at = (kind: BotKind) =>
    state.hosts.flatMap(({ name: host }) =>
      (bots[host] ?? []).filter((b) => b.kind === kind).map((bot) => ({ host, bot })),
    )
  return (
    <Sec
      id="bots"
      title={t('bots.title')}
      note={t('bots.note')}
    >
      {BOT_KINDS.map((kind) => {
        const { name } = BOTS[kind],
          has = at(kind)
        if (!has.length)
          return (
            <Row
              key={kind}
              id={`bot-${kind}`}
              title={name}
              desc={t('bots.none')}
            >
              <button
                className="btn"
                onClick={() => setOpen({ kind })}
              >
                {lackAct('none')}
              </button>
            </Row>
          )
        return has.map(({ host, bot }) => {
          const lack = botLack(bot)
          return (
            <Row
              key={`${kind}/${host}`}
              id={`bot-${kind}-${host}`}
              title={name}
              desc={accountText(bot, host)}
            >
              <span className="bot-state">
                <Health bot={bot} />
                {lack && (
                  <button
                    className="btn"
                    onClick={() => setOpen({ kind, host })}
                  >
                    {lackAct(lack)}
                  </button>
                )}
                <button
                  className="btn ghost"
                  onClick={() => setOff({ kind, host })}
                >
                  {t('bots.remove')}
                </button>
              </span>
            </Row>
          )
        })
      })}
      {off && (
        <ConfirmDialog
          text={t('bots.removeAsk', { name: BOTS[off.kind].name, host: off.host })}
          label={t('bots.remove')}
          act={() => client.call(off.host, 'bot.remove', { kind: off.kind })}
          close={() => setOff(undefined)}
        />
      )}
      {open && (
        <BotDialog
          client={client}
          bots={bots}
          {...open}
          close={() => setOpen(undefined)}
        />
      )}
    </Sec>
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

// What keeps a bot from its work, with the button that ends it.
export function BotNotice({
  client,
  bots,
  kind,
  host,
  lack,
  role,
}: {
  client: WsClient
  bots: HostBots
  kind: BotKind
  host: string
  lack: BotLack
  role: 'warn' | 'err'
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className={`au-notice ${role}`}>
        <p className="grow">{lackText(lack, kind)}</p>
        <button
          type="button"
          className={`btn${role === 'err' ? ' solid' : ' sm'}`}
          onClick={() => setOpen(true)}
        >
          {lackAct(lack)}
        </button>
      </div>
      {open && (
        <BotDialog
          client={client}
          bots={bots}
          kind={kind}
          host={host}
          close={() => setOpen(false)}
        />
      )}
    </>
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
// the bot, so a dialog opened again goes on where it was. host: a fixed one; none: the human picks it.
export function BotDialog({
  client,
  bots,
  kind,
  host: fixed,
  close,
}: {
  client: WsClient
  bots: HostBots
  kind: BotKind
  host?: string
  close: () => void
}) {
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const [host, setHost] = useState(fixed ?? up[0] ?? ''),
    [tokens, setTokens] = useState<Record<string, string>>({}),
    save = useSave()
  const bot = bots[host]?.find((b) => b.kind === kind),
    lack = botLack(bot)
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
        <b className="grow">{t(renew ? 'bots.act.refused' : 'bots.connect', { name })}</b>
        <DialogX />
      </div>
      <div className="frow">
        {t('bots.host')}
        {fixed || !asks ? (
          <span>{host}</span>
        ) : (
          <Select
            label={t('bots.host')}
            value={host}
            options={up.map((h) => ({ value: h, label: h }))}
            onChange={setHost}
          />
        )}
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
            disabled={!host || !ready || save.busy}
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
