import type { OpenLinks } from './prefs.ts'

// A link's kind, in the app and the TUI: duckdock's own (app: by openLinks, never through a host), what a host or its
// chats give (host: by openLinks), a PR, a CI check or a tracker's ticket (git: by openGitLinks).
export type LinkKind = 'app' | 'host' | 'git'
// How a link of that kind opens and the host it can go through.
export const linkWay = (
  kind: LinkKind,
  host: string | undefined,
  p: { openLinks: OpenLinks; openGitLinks: OpenLinks },
) => ({
  mode: kind === 'git' ? p.openGitLinks : p.openLinks,
  host: kind === 'app' ? undefined : host,
})
