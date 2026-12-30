/** @jsxImportSource react */
// About the foreman, beside its conversation: what it does and does by itself in each project, what it remembers and may
// spend, and the messenger.
import { useEffect, useState } from 'react'

import { modelLabel, slotOf } from '../../client/agents/models.ts'
import { projectName, type ScreenProject } from '../../client/factory/screen.ts'
import { agentName, trimDollars } from '../../client/look.ts'
import { foremanOwner, notesView, useNotes } from '../../client/notes.ts'
import { run } from '../../client/notices.ts'
import { labOn, loadModels, peekModels, readHost, useDomainValue } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { type Bot, BOTS, FOREMAN_KINDS, foremanLevel, type Result, type Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Choice, Fact, Sec } from '../bots/about.tsx'
import { NotesPanel } from '../notes.tsx'
import { isRemote } from '../tauri.ts'
import { Dialog, DialogX } from '../ui/ui.tsx'

const FEW = 3 // notes of a project on the panel, the rest behind "All"

export function ForemanAbout({
  client,
  hosts,
  projects,
  spent,
  notesAt,
  levels,
  changed,
  openChat,
}: {
  client: WsClient
  hosts: readonly string[] // the connected ones
  projects: readonly ScreenProject[] // those with a line
  spent?: Pick<Result<'factory.chat'>, 'usd' | 'maxUsd'>
  notesAt: (p: ScreenProject) => string
  levels: (p: ScreenProject) => void
  changed: () => void
  openChat: (host: string, s: Session) => void
}) {
  const { call } = client,
    bots = labOn('bots')
  useEffect(
    () => void (bots && hosts.forEach((h) => void readHost(call, h, 'bots').catch(() => {}))),
    [bots, hosts.join()],
  )
  const on = projects.filter((p) => p.config?.foreman?.model !== false), // those that it leads
    models = on.flatMap((p) =>
      p.config?.foreman?.model ? [{ host: p.host, agent: p.config.foreman.model.agent }] : [],
    )
  useEffect(() => models.forEach((x) => void loadModels(call, x.host, x.agent)), [JSON.stringify(models)])
  const by = useDomainValue('hosts', (s) => s.by),
    mail = hosts.flatMap((host) => (by[host]?.reads.bots?.v?.bots ?? []).map((bot) => ({ host, bot })))
  const model = ({ host, config }: ScreenProject) => {
    const m = config?.foreman?.model || undefined
    return m?.model ? modelLabel(slotOf(m), peekModels(host, m.agent)?.models) : agentName(m?.agent ?? 'claude')
  }
  const named = (title: string, p: ScreenProject) =>
    projects.length > 1 ? `${title} · ${projectName(projects, p)}` : title
  return (
    <aside
      className="bot-about"
      aria-label={t('foreman.about')}
    >
      <Sec title={t('foreman.does')}>
        <p>{t('foreman.what')}</p>
      </Sec>
      {projects.map((p) => (
        <Sec
          key={`${p.host}/${p.id}`}
          title={named(t('foreman.itself'), p)}
          act={
            !isRemote && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => levels(p)}
              >
                {t('helper.change')}
              </button>
            )
          }
        >
          {FOREMAN_KINDS.map((k) => {
            const l = foremanLevel(p.config!.foreman, k)
            return (
              <Fact
                key={k}
                name={t(`foreman.kind.${k}`)}
                value={t(`foreman.level.${p.config!.foreman?.model === false && l === 'advise' ? 'human' : l}`)}
              />
            )
          })}
        </Sec>
      ))}
      {projects.map((p) => (
        <Memory
          key={`${p.host}/${p.id}`}
          {...{ client, p, changed, openChat }}
          title={named(t('helper.remembers'), p)}
          again={notesAt(p)}
        />
      ))}
      <Sec title={t('helper.may')}>
        <Fact
          name={t('factory.projects')}
          value={on.map((p) => projectName(projects, p)).join(', ')}
        />
        {on.length > 0 && (
          <Fact
            name={t('helper.model')}
            value={[...new Set(on.map(model))].join(', ')}
          />
        )}
        {spent && (
          <Fact
            name={t('helper.day')}
            value={t('helper.today', { usd: trimDollars(spent.usd), max: trimDollars(spent.maxUsd) })}
          />
        )}
      </Sec>
      {bots
        && !isRemote
        && mail.map(({ host, bot }) => (
          <MailTo
            key={`${host}/${bot.kind}`}
            {...{ client, host, bot }}
            of={mail.length > 1 ? host : undefined}
          />
        ))}
    </aside>
  )
}

// Whether the factory's questions come to the messenger: only where the human answers approvals from there too.
// of: its host, where several have one.
function MailTo({ client, host, bot, of }: { client: WsClient; host: string; bot: Bot; of?: string }) {
  const { approve = false, foreman = false } = bot
  return (
    <Choice
      label={[t('helper.mailTo', { name: BOTS[bot.kind].name }), of].filter(Boolean).join(' · ')}
      note={t(approve ? 'helper.mailNote' : 'bots.foremanOff')}
      on={approve && foreman}
      off={!approve}
      set={() => void run(client.call(host, 'bot.set', { kind: bot.kind, approve, foreman: !foreman }))}
    />
  )
}

function Memory({
  client,
  p,
  title,
  again,
  changed,
  openChat,
}: {
  client: WsClient
  p: ScreenProject
  title: string
  again: string // useNotes'
  changed: () => void // and its
  openChat: (host: string, s: Session) => void
}) {
  const [open, setOpen] = useState(false),
    notes = useNotes(client.call, p.host, foremanOwner(p.id), again, changed),
    kept = notes.v ? notesView(notes.v.notes).live : []
  return (
    <Sec
      title={title}
      act={
        notes.v && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setOpen(true)}
          >
            {kept.length || isRemote ? t('helper.notesAll', { n: kept.length }) : t('notes.add')}
          </button>
        )
      }
    >
      {kept.slice(0, FEW).map((n) => (
        <p key={n.id}>{n.text}</p>
      ))}
      {!kept.length && <p className="xs muted">{t('notes.noneForeman')}</p>}
      {open && (
        <Dialog
          className="wide"
          aria-label={title}
          onClose={() => setOpen(false)}
        >
          <div className="dialog-head">
            <b className="grow">{title}</b>
            <DialogX />
          </div>
          <NotesPanel
            notes={notes}
            host={p.host}
            none={t('notes.noneForeman')}
            openChat={openChat}
          />
        </Dialog>
      )}
    </Sec>
  )
}
