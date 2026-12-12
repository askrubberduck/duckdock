/** @jsxImportSource react */
import { foldCaption, foldHead } from '../client/steps.ts'
import { foldPreview, type Group } from '../client/transcript.ts'
import { STEP_ICON, ToolRow } from './chat-rows.tsx'
import { ItemView } from './item-body.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { Stat } from './ui/ui.tsx'

export function GroupRow({
  g,
  open,
  toggle,
  running,
}: {
  g: Group
  open: boolean
  toggle: () => void
  running: boolean
}) {
  const h = foldHead(g.steps, g.texts)
  const preview = open ? undefined : foldPreview(g)
  return (
    <div>
      <button
        className="fold-row w-full"
        aria-expanded={open}
        onClick={toggle}
        title={foldCaption(g.steps)}
      >
        <Chev />
        <span className="xs trunc">{h.count}</span>
        <span className="hstack gap-1 flex-none">
          {h.kinds.map((k) => (
            <Icon
              key={k}
              name={STEP_ICON[k]}
              size={12}
            />
          ))}
        </span>
        {h.failed > 0 && <span className="xs err flex-none">{h.failed} ✕</span>}
        {h.add || h.del ? (
          <Stat
            className="meta ml-auto flex-none"
            add={h.add}
            del={h.del}
          />
        ) : null}
      </button>
      {(open || preview) && (
        <div className={preview ? 'group-body fold-preview' : 'group-body'}>
          {preview ? (
            <>
              {preview.text && (
                <button
                  className="fold-row w-full"
                  onClick={toggle}
                  title={preview.text}
                >
                  <Icon name="quote" />
                  <span className="trunc">{preview.text}</span>
                </button>
              )}
              {preview.tool && (
                <ToolRow
                  x={preview.tool}
                  running={running}
                  compact
                />
              )}
            </>
          ) : (
            g.items.map((i) => (
              <ItemView
                key={i.seq}
                i={i}
                running={running}
              />
            ))
          )}
        </div>
      )}
    </div>
  )
}
