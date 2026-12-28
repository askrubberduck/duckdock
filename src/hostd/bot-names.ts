// Whom a message to a bot is for: it begins with the name and a comma or a colon. Pure.
import { type Lang, t } from '../i18n/index.ts'
import type { Helper } from '../protocol.ts'

type To<H> = { text: string } & ({ helper: H; foreman?: undefined } | { foreman: true; helper?: undefined })
const LANGS: readonly Lang[] = ['en', 'ru']
// A helper of the foreman's name goes first: the human made it.
export function spokenTo<H extends Pick<Helper, 'name'>>(text: string, helpers: readonly H[]): To<H> | undefined {
  const said = (name: string) => {
    const s = text.trimStart(),
      rest = s.slice(name.length).trimStart()
    return s.slice(0, name.length).toLowerCase() === name.toLowerCase() && /^[,:]/.test(rest)
      ? rest.slice(1).trim()
      : ''
  }
  for (const helper of helpers) {
    const rest = said(helper.name)
    if (rest) return { helper, text: rest }
  }
  const rest = LANGS.map((l) => said(t('foreman.name', undefined, l))).find(Boolean)
  return rest ? { foreman: true, text: rest } : undefined
}
