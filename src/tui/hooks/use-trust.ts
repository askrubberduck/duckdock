import { useState, useEffect } from 'react'

import { clear, notify } from '../../client/notices.ts'
import { readHost } from '../../client/scope.ts'
import { type Client } from '../../client/types.ts'
import { type Result, type SettingsView, type ProjectId } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { type Nav } from './use-nav.ts'

type TrustModel = Pick<Nav, 'at' | 'pop' | 'view'> & { call: Client['call'] }
// Trust: the project's trust page, for its popup or the main view on a project row.
export function useTrust(m: TrustModel) {
  const { at, call, pop, view } = m
  const w = at?.w
  const [trust, setTrust] = useState<{ for: string; v: SettingsView; past?: Result<'factory.foreman_past'> } | null>(
    null,
  )
  // Trust: for the popup, or the main view on a project row.
  const trustKey =
    pop?.k === 'menu' && pop.kind === 'trust'
      ? `${pop.host}/${pop.project}`
      : view === 'ws' && at && !w
        ? `${at.h.name}/${at.p.id}`
        : ''
  const loadTrust = (host: string, project: ProjectId) =>
    readHost(call, host, 'settings', { project }).then(async (v) => {
      const at = `${host}/${project}`
      setTrust((was) => ({ for: at, v, ...(was?.for === at && was.past && { past: was.past }) }))
      if (!v.effective.factory) return
      const past = await call(host, 'factory.foreman_past', { project }).catch(() => undefined) // the rows stand without it
      if (past) setTrust((was) => (was?.for === at ? { ...was, past } : was))
    })
  useEffect(() => {
    if (!trustKey) return
    const i = trustKey.lastIndexOf('/')
    const cause = `load:trust:${trustKey}`
    loadTrust(trustKey.slice(0, i), asProjectId(trustKey.slice(i + 1))).then(
      () => clear(cause),
      (e: unknown) => void notify(e, 'error', { cause }),
    ) // its own key's
  }, [trustKey])
  const trustV = trust?.for === trustKey ? trust.v : null

  const past = trust?.for === trustKey ? trust.past : undefined

  return { loadTrust, trustV, past }
}
export type ProjectTrust = ReturnType<typeof useTrust>
