/** @jsxImportSource react */
import { useContext } from 'react'

import { foldPreview, type Group, groupLine, openKey } from '../../client/chat/transcript.ts'
import { taskRuns } from '../../client/store.ts'
import { ItemView } from '../factory/item-body.tsx'
import { Chev, Icon } from '../ui/icons.tsx'
import { Stat } from '../ui/ui.tsx'
import { TicketText } from './markdown.tsx'
import { ChatKey, type Link, Opens, Row, ToolRow } from './rows.tsx'

export function GroupRow({ g, running, link }: { g: Group; running: boolean; link?: Link }) {
  const k = useContext(ChatKey),
    o = useContext(Opens),
    open = o.isOpen(openKey(g), false)
  const h = groupLine(g, (id) => link?.(id).title)
  const preview = open ? undefined : foldPreview(g, running, (id) => !!k && taskRuns(k, id))
  return (
    <div>
      <Row
        at={openKey(g)}
        line="fold-row"
        title={h.text}
        head={
          <>
            <Chev />
            <span className="xs trunc">
              <TicketText s={h.text} />
            </span>
            {h.failed > 0 && <span className="xs err flex-none">{h.failed} ✕</span>}
            {h.add || h.del ? (
              <Stat
                className="meta ml-auto flex-none"
                add={h.add}
                del={h.del}
              />
            ) : null}
          </>
        }
      >
        {open && (
          <div className="group-body">
            {g.items.map((i) => (
              <ItemView
                key={i.seq}
                i={i}
                running={running}
                link={link}
              />
            ))}
          </div>
        )}
      </Row>
      {preview && (
        <div className="group-body fold-preview">
          {preview.text && (
            <button
              className="fold-row w-full"
              onClick={() => o.toggle(openKey(g), open)}
              title={preview.text}
            >
              <Icon name="quote" />
              <span className="trunc">{preview.text}</span>
            </button>
          )}
          {preview.tools.map((x) => (
            <ToolRow
              key={x.seq}
              x={x}
              running={running}
              compact
            />
          ))}
        </div>
      )}
    </div>
  )
}
