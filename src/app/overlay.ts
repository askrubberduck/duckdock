// What the app's dialogs share with main.tsx: the overlay union, the client and row types, and path helpers.
import { rows, state, notifyError } from '../client/store.ts'
import type { createWsClient } from '../client/ws.ts'
import type { AgentKind, Project, Workspace, ProjectId, PostId } from '../protocol.ts'
import type { Ticket } from '../tickets-shared.ts'
import type { AddMode } from './add-project.tsx'
import type { Enqueue, FactoryView } from './factory.tsx'
import type { SettingsTab } from './settings.tsx'

export type Row = ReturnType<typeof rows>[number]
export type Client = ReturnType<typeof createWsClient>

export type Overlay =
  | { k: 'palette'; q: string }
  | { k: 'search'; q: string } // every message hit (palette.tsx AllMatches); esc goes back to the palette
  | { k: 'decisions'; q: string } // the factory's decisions journal (palette.tsx Decisions)
  | { k: 'keys' }
  | { k: 'notices' } // recent notices, newest first
  | {
      k: 'confirm'
      text: string
      act: () => Promise<unknown>
      label?: string
      danger?: false
      alt?: { label: string; act: () => Promise<unknown> } // a second act, beside the first
    }
  | { k: 'host' }
  | { k: 'project'; host: string; q: string; mode: AddMode } // q: the Folder tab's path
  | { k: 'workspace'; host: string; project: Project; ticket?: Ticket } // ticket: Start work's, picked in the Ticket source
  | { k: 'chat'; host: string; project: Project } // New chat in a git project of the chats layout (new-chat.tsx)
  | { k: 'work'; item?: string } // the Work board (work.tsx), or the item with that key
  | { k: 'factory'; pre?: Enqueue; fv?: FactoryView; item?: string } // the Factory (factory.tsx) in its view (default floor); pre: its enqueue form filled in; item: the card open
  | { k: 'import' }
  | { k: 'labs' } // features in testing (prefs.ts LABS), reached only from the palette
  | { k: 'viewLog'; title: string; log: string } // a view's failed build: its log's tail
  | { k: 'installLog'; key: string } // a failed hidden install's log (client/installs.ts), by its key
  | { k: 'usage' } // the chat's usage popover
  | { k: 'report' } // the Usage page (usage-page.tsx): every host's spend
  | { k: 'accounts' } // its other tab: every host's agent accounts: plans, limits, billing
  | { k: 'board'; host: string; project: ProjectId; at?: PostId; all?: true } // a project's board (board.tsx); at: scrolled to; all: every project's (board-all.tsx), host and project its post's default
  | { k: 'move'; host: string; ws: Workspace; to?: string }
  | { k: 'settings'; tab: SettingsTab; host?: string; project?: string; agent?: AgentKind; sec?: string; row?: true } // row: the agent's host row opens

// A sign-in hostd runs (sign-in.tsx): a dialog of its own over whatever is open (Settings stays, with its page and draft).
export type SignInAsk = { host: string; agent: AgentKind; device?: boolean }

// Esc in a dialog the Work board opened itself (its confirm): that dialog's to close, not the board.
export const boardDialogEsc = (ov: Overlay | null, t: Element) => ov?.k === 'work' && !!t.closest?.('.modal')

export const run = (p: Promise<unknown>) => p.catch((e) => notifyError(e))
// A path under the host's home dir (host.info's, in the hosts domain) shown as ~/…
export const tilde = (host: string, p: string) => {
  const h = state.hosts.find((x) => x.name === host)?.home
  return h && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p
}
export const parent = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'
// A path as the editor takes it: its folder and its name.
export const split = (path: string) => [parent(path), path.slice(path.lastIndexOf('/') + 1)] as const
