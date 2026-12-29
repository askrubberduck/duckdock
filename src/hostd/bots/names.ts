// Whom a message to a bot is for: it begins with @ and the name, or with the name and a comma or a colon. Pure.
import { type Lang, t } from '../../i18n/index.ts'
import type { Helper } from '../../protocol.ts'

type To<H> = { text: string } & ({ helper: H; foreman?: undefined } | { foreman: true; helper?: undefined })
const LANGS: readonly Lang[] = ['en', 'ru']
// A helper of the foreman's name goes first: the human made it. Of two names that begin alike, the longer one.
export function spokenTo<H extends Pick<Helper, 'name'>>(text: string, helpers: readonly H[]): To<H> | undefined {
  const s = text.trimStart(),
    at = s.startsWith('@'),
    words = at ? s.slice(1) : s
  const said = (name: string) => {
    if (words.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return ''
    const rest = words.slice(name.length)
    if (/^\s*[,:]/.test(rest)) return rest.replace(/^\s*[,:]/, '').trim()
    return at && /^\s/.test(rest) ? rest.trim() : ''
  }
  for (const helper of helpers.toSorted((a, b) => b.name.length - a.name.length)) {
    const rest = said(helper.name)
    if (rest) return { helper, text: rest }
  }
  const rest = LANGS.map((l) => said(t('foreman.name', undefined, l))).find(Boolean)
  return rest ? { foreman: true, text: rest } : undefined
}
