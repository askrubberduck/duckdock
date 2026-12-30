/** @jsxImportSource react */
// A readiness fact list. Call it: the ticket test reads the rows on the parent, and does not enter a child component.
import { factMark, factText } from '../client/factory/ready.ts'
import type { FactoryFact } from '../protocol.ts'

export const factRows = (facts: FactoryFact[]) => (
  <ul className="fac-dor">
    {facts.map((f) => {
      const x = factText(f)
      return (
        <li
          key={f.id}
          data-fact={f.id}
          data-ok={f.ok}
          data-wait={factMark(f) === '⧗' || undefined}
        >
          <b>{factMark(f)}</b>
          <span>{x.label}</span>
          <span className="muted">{x.text}</span>
        </li>
      )
    })}
  </ul>
)
