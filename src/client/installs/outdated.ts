// A refusal of a model that needs a newer agent (SessionEvent error, outdated), as both frontends show it: what the
// model needs, the update of the agent on the chat's host, and what to do once it is in.
import { useEffect } from 'react'

import { t } from '../../i18n/index.ts'
import { reaches } from '../../lib/versions.ts'
import { listedName } from '../agents/models.ts'
import type { Ev } from '../chat/transcript.ts'
import { AGENT_NAME, shortModel } from '../look.ts'
import {
  loadUpdates,
  needSettings,
  needStatus,
  peekModels,
  peekStatus,
  peekUpdates,
  scope,
  useDomainValue,
  useUp,
} from '../scope.ts'
import { sessionOf, state } from '../store.ts'
import { key } from '../types.ts'
import { install, installKey, installOf, opsClient } from './installs.ts'

type Refusal = Ev<'error'> & { outdated: NonNullable<Ev<'error'>['outdated']> }
type Look = { text: string; note?: string; act?: { label: string; tip: string; run: () => void } }

// The human wrote after it: the refusal is history, with nothing to do.
const past = (host: string, e: Refusal) =>
  !!state.events.get(key(host, e.session))?.some((x) => x.type === 'user' && x.seq > e.seq)

// The update shows only when its version is known to be enough for the model.
export function outdatedLook(host: string, e: Refusal): Look {
  const { agent: a, model: id, min: said } = e.outdated
  const agent = AGENT_NAME[a],
    model = listedName(peekModels(host, a)?.models, id) ?? shortModel(id),
    up = peekUpdates(host),
    min = said ?? up?.needs?.[a]?.[id]
  const text = min ? t('outdated.min', { model, agent, version: min }) : t('outdated.newer', { model, agent })
  if (past(host, e)) return { text }
  const run = installOf(installKey(host, a))
  if (run && run.code === undefined)
    return {
      text,
      note: t('outdated.running', { agent, host }),
      act: { label: t('install.showLog'), tip: t('install.showLog'), run: run.show },
    }
  const x = peekStatus(host)?.tools[a],
    latest = up?.latest[a]
  if (!min || !x?.version) return { text }
  // its background tasks hold the chat's old process (hostd's retrust)
  if (reaches(x.version, min))
    return {
      text,
      note: t(sessionOf(key(host, e.session))?.bg ? 'outdated.newChat' : 'outdated.again', { agent, host }),
    }
  if (!latest || !reaches(latest, min)) return { text }
  // the install updates the copy on PATH, maybe not the one the human chose
  const set = scope.read('hosts').by[host]?.reads.settings?.v?.host
  if (!set) return { text }
  const own = set.agents?.[a]?.binary
  if (own) return { text, note: t('outdated.own', { agent, host, path: own }) }
  return {
    text,
    act: {
      label: t('outdated.update', { agent }),
      tip: t('install.updateTip', { tool: agent, host, version: latest }),
      run: () => {
        const c = opsClient()
        if (c) void install(c, host, a, { via: x.via })
      },
    },
  }
}

// The same, kept current. It reads the host's versions, with a check no older than the refusal: a new model can need a
// version that came out within the hour that hostd keeps a check.
export function useOutdated(host: string, e: Refusal): Look {
  useDomainValue('installs', (s) => s)
  useDomainValue('hosts', (s) => {
    const x = s.by[host]
    return [x?.reads.status?.v, x?.reads.settings?.v, x?.updates, x?.models]
  })
  const on = useUp(host) && !past(host, e)
  useEffect(() => {
    const c = opsClient()
    if (!on || !c) return
    needStatus(c.call, host)
    needSettings(c.call, host)
    const { agent, model, min } = e.outdated,
      lacks = () => (min || peekUpdates(host)?.needs?.[agent]?.[model] ? undefined : agent)
    void (async () => {
      if (!peekUpdates(host) || lacks()) await loadUpdates(c, host, false, lacks())
      if ((peekUpdates(host)?.fetchedAt ?? 0) < e.ts) await loadUpdates(c, host, true, lacks())
    })()
  }, [host, e.seq, on])
  return outdatedLook(host, e)
}
export const isOutdated = (e: Ev<'error'>): e is Refusal => !!e.outdated
