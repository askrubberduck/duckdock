// A kit made with an agent (Settings › Kits, the TUI's kits): an ordinary chat in a project's folder on the kits' source,
// where its agent has the kit tools (hostd/kits/agent.ts). What it saves waits for the human's kit.approve, on no host.
import { t } from '../../i18n/index.ts'
import type { Params, Project, ProjectId, Session } from '../../protocol.ts'
import { hostProjects } from '../sidebar.ts'
import { startChat, state } from '../store.ts'
import type { Client } from '../types.ts'

// The source's projects to pick from, cur (the open one, if it is there) first; null: the source is not connected.
export function kitProjects(source: string | null, cur?: ProjectId): Project[] | null {
  const h = state.hosts.find((x) => x.name === source)
  if (!h?.connected) return null
  return hostProjects(h).toSorted((a, b) => Number(b.id === cur) - Number(a.id === cur))
}

// The source as these texts name it.
export const kitSourceName = (source: string | null) =>
  source === 'local' ? t('kits.agentLocal') : (source ?? t('settings.page.hub'))

// The human's words, then what makes them a kit. The folder's own .gitignore keeps git out.
const kitPrompt = (text: string) => `${text.trim()}\n\n${t('kits.agentPrompt')}`

// Out of plan mode: a plan would wait for the human before the kit, which waits for them itself.
export const startKitChat = (
  call: Client['call'],
  source: string,
  project: ProjectId,
  chat: Omit<Params<'session.create'>, 'workspace' | 'rid' | 'prompt' | 'plan'>,
  text: string,
): Promise<Session> =>
  startChat(call, source, project, { k: 'folder' }, { ...chat, plan: false, prompt: kitPrompt(text) })
