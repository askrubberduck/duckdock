// MCP form elicitations (claude's and codex's) as questions: one per property of the requested schema, in its order.
import type { Question } from '../protocol.ts'

type Prop = {
  type?: string
  title?: string
  description?: string
  enum?: string[]
  enumNames?: string[]
  oneOf?: { const: string; title?: string }[]
  items?: { enum?: string[]; anyOf?: { const: string; title?: string }[] }
}
const propsOf = (schema: unknown) =>
  Object.entries(((schema as { properties?: Record<string, Prop> } | null)?.properties ?? {}) as Record<string, Prop>)

// A property's choices as [label, value]; none: typed.
function choices(p: Prop): [string, unknown][] | null {
  const e = p.type === 'array' ? p.items : p
  if (e?.enum) return e.enum.map((v, i) => [(e === p && p.enumNames?.[i]) || v, v])
  const one = e === p ? p.oneOf : p.items?.anyOf
  if (one) return one.map((o) => [o.title ?? o.const, o.const])
  if (p.type === 'boolean')
    return [
      ['Yes', true],
      ['No', false],
    ]
  return null
}

// A form's field (an MCP schema's property, an opencode form's field) as a question, and an answer as its value.
export type Field = {
  key: string
  title?: string
  description?: string
  options: { label: string; description?: string }[]
  multi: boolean
  custom: boolean
  value: (answer: string) => unknown
}
export const fieldQuestion = (f: Field): Question => ({
  ...(f.title && { header: f.title }),
  text: f.description ?? f.title ?? f.key,
  options: f.options.map((o) => ({ label: o.label, ...(o.description && { description: o.description }) })),
  ...(f.multi && { multi: true }),
  ...(f.custom && { custom: true }),
})
// The answers (the fields' order) as the form's content, by field key; an unanswered field is left out.
export const fieldContent = (fs: Field[], answers: string[][]): Record<string, unknown> =>
  Object.fromEntries(
    fs.flatMap((f, i) => {
      const a = answers[i] ?? []
      if (!a.length) return []
      return [[f.key, f.multi ? a.map((s) => f.value(s)) : f.value(a[0]!)]]
    }),
  )

const fieldsOf = (schema: unknown) =>
  propsOf(schema).map(([k, p]): Field => {
    const c = choices(p)
    return {
      key: k,
      title: p.title,
      description: p.description,
      options: (c ?? []).map(([label]) => ({ label })),
      multi: p.type === 'array',
      custom: !c,
      value: (s) =>
        c ? (c.find(([l]) => l === s)?.[1] ?? s) : p.type === 'number' || p.type === 'integer' ? Number(s) : s,
    }
  })

// message: the elicitation's own words, before the first question's. No properties: one question to accept with.
export function schemaQuestions(schema: unknown, message: string): Question[] {
  const qs = fieldsOf(schema).map((f): Question => ({ ...fieldQuestion(f), form: true }))
  if (!qs.length) return [{ text: message, options: [{ label: 'Accept' }], form: true }]
  qs[0]!.text = message ? `${message}\n\n${qs[0]!.text}` : qs[0]!.text
  return qs
}

// The answers (schemaQuestions' order) as the form's content; an unanswered property is left out.
export const schemaContent = (schema: unknown, answers: string[][]) => fieldContent(fieldsOf(schema), answers)
