import { z } from 'zod'

import { obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// `claude auth status --json` (hostd/accounts.ts, host-status.ts claudeAuth); codex's auth.json and its id_token's claims.
export const claudeAuthStatus = obj({
  loggedIn: b.nullish(),
  authMethod: s.nullish(),
  subscriptionType: s.nullish(),
  email: s.nullish(),
  orgName: s.nullish(),
  apiProvider: s.nullish(),
  configDirectory: s.nullish(),
})
export type ClaudeAuthStatus = z.infer<typeof claudeAuthStatus>
export const codexAuthFile = obj({
  OPENAI_API_KEY: s.nullish(),
  auth_mode: s.nullish(),
  tokens: obj({ account_id: s.nullish(), id_token: s.nullish() }).nullish(),
})
// agy's login file (hostd/proc.ts vendorData.agyLogins): the Google account's email alone, never its tokens.
export const agyAuthFile = obj({ id_token_email: s.nullish() })
// Claude Code's global config (<CLAUDE_CONFIG_DIR or home>/.claude.json): its login's profile, as the CLI cached it.
export const claudeConfig = obj({
  oauthAccount: obj({
    planDisplayName: s.nullish(),
    organizationType: s.nullish(),
    organizationRateLimitTier: s.nullish(),
    organizationRole: s.nullish(),
    organizationName: s.nullish(),
    billingType: s.nullish(),
    subscriptionCreatedAt: s.nullish(),
  }).nullish(),
})
// The claude.ai login as the claude CLI keeps it: a keychain item, or <home>/.credentials.json (hostd/remote.ts).
export const claudeCredentials = obj({ claudeAiOauth: obj({ accessToken: s.nullish() }).nullish() })
// The id_token's claims; ChatGPT's plan and subscription dates under its auth namespace.
export const jwtClaims = obj({
  email: s.nullish(),
  'https://api.openai.com/auth': obj({
    chatgpt_plan_type: s.nullish(),
    chatgpt_subscription_active_start: s.nullish(),
    chatgpt_subscription_active_until: s.nullish(),
  }).nullish(),
})
