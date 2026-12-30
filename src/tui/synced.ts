// The TUI's seen marks and drafts on the shared store (client/state.ts), three ways in: hydrate (the start), remote (a
// snapshot after anyone's commit) and the user's edits, only the last making ops. A key with an op not yet committed
// keeps its text against snapshots. The journal is this process's own (fresh id), in memory until it exits.
import { applyShelf, mergeSeen, newSeen, type Op, sync, tooLong } from '../client/journal.ts'
import { notify } from '../client/notices.ts'
import type { Snapshot, State } from '../client/state.ts'
import { bump, changed, state, type Key, type SeenStore } from '../client/store.ts'
import { t } from '../i18n/index.ts'

export function synced(store: State, log: (s: string) => void) {
  const rev = new Map<Key, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = () => void (timer ??= setTimeout(flush, 300))
  const sj = sync({
      ready: () => !store.readonly, // kept until exit, then in a pending file
      apply(b) {
        const hi = store.apply(b)
        shelf = b.ops.reduce(applyShelf, shelf) // out of the journal from now on, and the snapshot comes later
        return { hi }
      },
      pushed: later,
      failed: (e) => (log(`state ✕ ${(e as Error)?.message ?? e}`), later()),
      tooLong: () => notify(t('shared.tooLong'), 'error'), // kept shown here, as remote() skips it
      stopOnGap: true,
    }),
    { jr, known, push } = sj
  function flush() {
    timer = undefined
    sj.flush()
  }
  class Drafts extends Map<Key, string> {
    override set(k: Key, v: string) {
      if ((this.get(k) ?? '') !== v) push({ t: 'draft', key: k, text: v, base: rev.get(k) ?? 0 })
      return super.set(k, v)
    }
    override delete(k: Key) {
      if (this.get(k)) push({ t: 'draft', key: k, text: '', base: rev.get(k) ?? 0 })
      return super.delete(k)
    }
    take(k: Key, v: string) {
      return v ? super.set(k, v) : (super.delete(k), this)
    } // no op
  }
  const drafts = new Drafts()
  const s0 = store.snapshot()
  for (const [k, d] of Object.entries(s0.drafts)) (drafts.take(k, d.text), rev.set(k, d.rev))
  for (const [k, n] of Object.entries(s0.seen)) known.set(k, n)
  let lost = s0.lost,
    shelf = s0.shelf
  const seen: SeenStore = {
    load: () => (known.size ? s0.seen : undefined),
    save(all) {
      for (const op of newSeen(known, all)) push(op)
    },
  }
  const out = {
    drafts,
    seen,
    journal: jr,
    flush,
    rekey: (from: Key, to: Key) => push({ t: 'rekey', from, to }),
    get lost() {
      return sj.undismissed(lost)
    },
    // The app's groups, pins and spaces: as stored, with this process's own changes over it.
    get shelf() {
      return jr.j.ops.reduce(applyShelf, shelf)
    },
    shelfOp: (...ops: Op[]) => (push(...ops), changed()),
    dismiss: (id: number) => (push({ t: 'lost.dismiss', id }), changed()),
    lostText: (id: number) => store.lostText(id),
    // A clean draft that changed: the composer showing it takes it (main.tsx sets this).
    onDraft: (_k: Key, _text: string) => {},
    // The composer shows something else for k (a recalled message): a remote draft is taken, not seen (main.tsx sets this).
    hides: (_k: Key) => false,
    remote(s: Snapshot) {
      let more = JSON.stringify(s.lost) !== JSON.stringify(lost)
      const seen = mergeSeen(known, state.seen, s.seen) // the unread marks: the tree's
      more ||= JSON.stringify(s.shelf.spaces) !== JSON.stringify(shelf.spaces)
      lost = s.lost
      shelf = s.shelf
      for (const k of new Set([...drafts.keys(), ...Object.keys(s.drafts)])) {
        if (jr.pending(k) || tooLong(drafts.get(k) ?? '')) continue
        const d = s.drafts[k]
        if (!out.hides(k)) rev.set(k, d?.rev ?? 0) // hidden (main.tsx): an edit then keeps the rev of the text shown
        if ((drafts.get(k) ?? '') === (d?.text ?? '')) continue
        drafts.take(k, d?.text ?? '')
        out.onDraft(k, d?.text ?? '')
        more = true
      }
      // one bump, as before: the tree's too when a seen moved
      if (seen && more) bump('tree', 'app')
      else if (seen) bump('tree')
      else if (more) changed()
    },
    // On exit: committed within 2 s, else kept for the next start.
    exit() {
      clearTimeout(timer)
      for (const end = Date.now() + 2000; jr.j.ops.length && !store.readonly && Date.now() < end;) {
        const b = jr.take()!
        try {
          jr.ack(store.apply(b))
        } catch {
          ;(jr.fail(), Bun.sleepSync(50))
        }
      }
      try {
        store.keep(jr.j)
      } catch (e) {
        log(`state ✕ ${(e as Error)?.message ?? e}`)
      }
    },
  }
  return out
}
