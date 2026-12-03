// A kit made with an agent (Settings › Kits, the TUI's kits): an ordinary chat in a project's folder on the kits' source,
// where its agent has the kit tools (hostd/kit-agent.ts). What it saves waits for the human's kit.approve, on no host.
import { t } from '../i18n/index.ts'
import type { Params, Project, ProjectId, Session } from '../protocol.ts'
import { startChat, state } from './store.ts'
import type { Client } from './types.ts'

// The source's projects to pick from, cur (the open one, if it is there) first; null: the source is not connected.
export function kitProjects(source: string | null, cur?: ProjectId): Project[] | null {
  const h = state.hosts.find((x) => x.name === source)
  if (!h?.connected) return null
  return h.projects.toSorted((a, b) => Number(b.id === cur) - Number(a.id === cur))
}

// The human's words, then what makes them a kit. The folder's own .gitignore keeps git out.
export const kitPrompt = (text: string) => `${text.trim()}\n\n${t('kits.agentPrompt')}`

export const startKitChat = (
  call: Client['call'],
  source: string,
  project: ProjectId,
  chat: Omit<Params<'session.create'>, 'workspace' | 'rid' | 'prompt'>,
  text: string,
): Promise<Session> => startChat(call, source, project, { k: 'folder' }, { ...chat, prompt: kitPrompt(text) })
