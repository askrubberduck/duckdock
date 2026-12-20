import type { BoardFilter } from '../client/board.ts'
// What the app's dialogs share with main.tsx: the overlay union and its helpers.
import type { AgentKind, Workspace, ProjectId, PostId } from '../protocol.ts'
import type { AddMode } from './add-project.tsx'
import type { Enqueue, FactoryView } from './factory.tsx'
import type { SettingsTab } from './settings.tsx'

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
  | { k: 'work'; item?: string } // the Work board (work.tsx), or the item with that key
  | { k: 'factory'; pre?: Enqueue; fv?: FactoryView; item?: string } // the Factory (factory.tsx) in its view (default floor); pre: its enqueue form filled in; item: the card open
  | { k: 'term'; pane: string } // a host's terminal (d<tid>) or command (t<id>) in place of the chat (host-terms.tsx)
  | { k: 'import' }
  | { k: 'labs' } // features in testing (prefs.ts LABS), reached only from the palette
  | { k: 'viewLog'; title: string; log: string } // a view's failed build: its log's tail
  | { k: 'installLog'; key: string } // a failed hidden install's log (client/installs.ts), by its key
  | { k: 'usage' } // the chat's usage popover
  | { k: 'report' } // the Spend page (report.tsx): every host's spend
  | { k: 'accounts' } // the Accounts page (accounts.tsx): every host's agent accounts: plans, limits, billing
  | { k: 'board'; host: string; project: ProjectId; at?: PostId; view?: BoardFilter; all?: true } // a project's board (board.tsx); at: scrolled to, in view (absent: the project stream); all: every project's (board-all.tsx), host and project its post's default
  | { k: 'workspaceTicket'; host: string; ws: Workspace; origin?: string; detach: boolean }
  | { k: 'move'; host: string; ws: Workspace; to?: string }
  | { k: 'settings'; tab: SettingsTab; host?: string; project?: string; agent?: AgentKind; sec?: string; row?: true } // row: the agent's host row opens

// A sign-in hostd runs (sign-in.tsx): a dialog of its own over whatever is open (Settings stays, with its page and draft).
export type SignInAsk = { host: string; agent: AgentKind; device?: boolean }

// Esc in a dialog the Work board, the Factory or a host's terminal opened itself (its confirm): that dialog's to close, not the screen.
export const boardDialogEsc = (ov: Overlay | null, t: Element) =>
  (ov?.k === 'work' || ov?.k === 'factory' || ov?.k === 'term') && !!t.closest?.('.modal')
