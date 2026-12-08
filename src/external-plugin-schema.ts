import { z } from 'zod'

import { obj, list } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Claude Code's plugins/installed_plugins.json (host-status.ts findTools): each plugin's installs, by "name@marketplace".
export const claudePlugins = obj({
  plugins: z.record(z.string(), list(obj({ installPath: s, version: s.nullish() }))).nullish(),
})
// Plugin marketplaces (hostd/marketplaces.ts). `claude plugin marketplace list --json`: source github (repo) or git (url).
export const claudeMarkets = list(obj({ name: s, repo: s.nullish(), url: s.nullish(), installLocation: s.nullish() }))
// `codex plugin marketplace list --json`: marketplaceSource git (a URL) or local (a path); none: codex's own.
export const codexMarkets = obj({
  marketplaces: list(obj({ name: s, root: s.nullish(), marketplaceSource: obj({ source: s.nullish() }).nullish() })),
})
// `codex plugin list --json`: what codex has installed (its config.toml lacks the remote ones).
export const codexPluginList = obj({
  installed: list(obj({ pluginId: s, installed: b.nullish() })).nullish(),
})
// codex's config.toml: its [plugins."name@marketplace"] tables, one per plugin it installed.
export const codexConfigPlugins = obj({ plugins: z.record(z.string(), z.unknown()).nullish() })
// `agy plugin list --json`: the plugins agy has, by name ([] none).
export const agyPluginList = list(obj({ name: s }))
// A marketplace's own marketplace.json (.claude-plugin/ or .agents/plugins/): a plugin's source is a path in it
// ("./x", or {source: local, path}) or elsewhere (url, git-subdir, github).
export const marketManifest = obj({
  name: s.nullish(), // the name its CLIs register it by
  plugins: list(
    obj({
      name: s,
      description: s.nullish(),
      source: z.union([s, obj({ source: s.nullish(), path: s.nullish() })]).nullish(),
    }),
  ),
})
export type MarketManifest = z.infer<typeof marketManifest>
