import { t } from '../../i18n/index.ts'
import { type SlashCommand } from '../../protocol.ts'
import { type Composer } from '../hooks/use-composer.ts'
import { type Slash } from '../hooks/use-slash.ts'
import { windowStart, width, cut } from '../keys.ts'
import { C, Click } from '../views.tsx'

// The command menu (the composer's and the new-chat form's), w columns wide: a rule with the pick's place, then a
// window of max rows around the pick; the names in a column, the typed part and the pick in accent, `›` marking it.
export function slashRows(
  {
    slashList,
    slashIdx,
    slashQ,
    slashErr,
    setSlashIdx,
    press,
  }: { slashList: Slash['slashList']; press: (id: string) => void } & Pick<
    Composer,
    'slashIdx' | 'slashQ' | 'slashErr' | 'setSlashIdx'
  >,
  max: number,
  w: number,
) {
  const from = windowStart(slashIdx, slashList.length, max),
    shown = slashList.slice(from, from + max)
  const pick = Math.min(slashIdx, slashList.length - 1),
    q = slashQ ?? '',
    pos = ` ${pick + 1}/${slashList.length}`
  const head = (c: SlashCommand) => `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}`
  const nameW = Math.min(Math.max(...shown.map((c) => width(head(c)))), Math.floor(w / 2))
  return (
    <>
      <text
        height={1}
        flexShrink={0}
        wrapMode="none"
        fg={C.dim}
      >
        {'─'.repeat(Math.max(0, w - width(pos)))}
        {pos}
      </text>
      {shown.map((c, i) => {
        const on = from + i === pick,
          typed = c.name.toLowerCase().startsWith(q.toLowerCase()) ? q.length : 0
        const hint = c.argumentHint ? ` ${c.argumentHint}` : '',
          pad = ' '.repeat(Math.max(0, nameW - width(head(c))))
        return (
          <Click
            key={c.name}
            click={() => (setSlashIdx(from + i), press('tab'))}
          >
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              bg={on ? C.selBg : undefined}
            >
              <span fg={C.accent}>{on ? '› ' : '  '}</span>
              <span fg={C.accent}>/{c.name.slice(0, typed)}</span>
              <span fg={on ? C.accent : C.text}>{c.name.slice(typed)}</span>
              <span fg={C.dim}>
                {hint}
                {pad}
                {'  '}
                {cut(c.description, w - 2 - nameW - 2)}
              </span>
            </text>
          </Click>
        )
      })}
      {slashErr && (
        <text
          height={1}
          flexShrink={0}
          wrapMode="none"
          fg={C.warn}
        >
          {'  '}
          {cut(t('chat.slashUnavailable', { error: slashErr }), w - 2)}
        </text>
      )}
    </>
  )
}
