// The Factory's menu (⋯ in its bar): the line's acts by their keys, then a submenu a project (Halt or Resume, autopass,
// the Watch and Decide models, its settings).
import { haltText } from '../../client/lane.ts'
import { configLabel } from '../../client/models.ts'
import { t } from '../../i18n/index.ts'
import type { GateConfig } from '../../protocol.ts'
import { sameFamily, type FactoryProject } from '../factory-parts.tsx'
import type { MenuItems } from '../ui/menu.tsx'

export type ModelKind = 'watch' | 'decide'
export type LineMenuModel = {
  projects: FactoryProject[]
  form: boolean // the enqueue form open under the bar
  remote: boolean // a paired device: no settings written, the models shown, not picked
}
export type LineMenuActions = {
  toggleForm: () => void
  halt: (ps: FactoryProject[], on: boolean) => void
  resumeAuto: (p: FactoryProject) => void
  setUp: (host: string, id: string) => void
  // a project's model picker: its options (the current one first known), the one set, and setting one
  models: (p: FactoryProject, k: ModelKind) => { value: GateConfig | null; label: string }[]
  setModel: (p: FactoryProject, k: ModelKind, model: GateConfig | null) => void
}
// The watch's admission (admitted k/n, else shadow) and whether it is of the product's family, its badges' words.
const watchNotes = (p: FactoryProject) => [
  p.admission
    && (p.admission.admitted
      ? t('factory.admitted', { agree: p.admission.eval!.agree, n: p.admission.eval!.n })
      : t('factory.shadow')),
  sameFamily(p.config) && t('factory.sameFamily'),
]

export const lineMenu = (
  { projects, form, remote }: LineMenuModel,
  { toggleForm, halt, resumeAuto, setUp, models, setModel }: LineMenuActions,
): MenuItems => {
  const running = projects.filter((p) => !p.halted),
    halted = projects.filter((p) => p.halted)
  const model = (p: FactoryProject, k: ModelKind) => {
    const opts = models(p, k),
      cur = configLabel(p.config?.[k]?.model), // as a key: the host's TypeSafe model left out on both sides
      is = (o: { value: GateConfig | null }) => configLabel(o.value) === cur
    return {
      label: t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel'),
      hint: [opts.find(is)?.label, ...(k === 'watch' ? watchNotes(p) : [])].filter(Boolean).join(' · '),
      ...(remote
        ? { disabled: true }
        : { sub: opts.map((o) => ({ label: o.label, checked: is(o), act: () => setModel(p, k, o.value) })) }),
    }
  }
  return [
    { label: t('factory.putOnGate'), kbd: 'G', checked: form, act: toggleForm },
    { label: t('factory.haltAll'), disabled: !running.length, act: () => halt(running, true) },
    { label: t('factory.resumeAll'), disabled: !halted.length, act: () => halt(halted, false) },
    ...(projects.length ? [null] : []),
    ...projects.map((p) => {
      return {
        label: `${p.name} · ${p.host}`,
        hint: p.halted ? t('factory.halted') : p.paused ? t('factory.paused') : undefined,
        sub: [
          p.halted
            ? { label: t('factory.resume'), hint: haltText(p.halted), act: () => halt([p], false) }
            : { label: t('factory.halt'), act: () => halt([p], true) },
          ...(p.paused ? [{ label: t('factory.resumeAuto'), act: () => resumeAuto(p) }] : []),
          ...(p.config ? [model(p, 'watch'), model(p, 'decide')] : [{ label: t('factory.notSetUp'), disabled: true }]),
          ...(remote ? [] : [null, { label: t('factory.settings'), act: () => setUp(p.host, p.id) }]),
        ],
      }
    }),
  ]
}

// A backlog chip's menu (right-click, ⋯ on a phone): put it last in the queue of each project of its tracker that
// does not have it on its line (the drop's, by keys).
export const chipMenu = (
  { key, projects }: { key: string; projects: FactoryProject[] },
  { put }: { put: (p: FactoryProject) => void },
): MenuItems =>
  projects.map((p) => ({ label: t('factory.pool.putIn', { project: p.name }), title: key, act: () => put(p) }))
