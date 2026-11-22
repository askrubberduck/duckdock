import { journal } from '../client/journal.ts'
import type { Snapshot, State } from '../client/state.ts'
// The TUI's seen marks and drafts on the shared store (client/state.ts), three ways in: hydrate (the start), remote (a
// snapshot after anyone's commit) and the user's edits, only the last making ops. A key with an op not yet committed
// keeps its text against snapshots. The journal is this process's own (fresh id), in memory until it exits.
import { bump, changed, state, type Key, type SeenStore } from '../client/store.ts'

export function synced(store: State, log: (s: string) => void) {
  const jr = journal(),
    rev = new Map<Key, number>(),
    known = new Map<Key, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = () => void (timer ??= setTimeout(flush, 300))
  function flush() {
    timer = undefined
    if (store.readonly) return // kept until exit, then in a pending file
    try {
      for (let b; (b = jr.take()) && jr.ack(store.apply(b)).length;);
    } catch (e) {
      ;(jr.fail(), log(`state ✕ ${(e as Error)?.message ?? e}`), later())
    }
  }
  const push: typeof jr.push = (op) => (jr.push(op), later())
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
  let lost = s0.lost
  const seen: SeenStore = {
    load: () => (known.size ? s0.seen : undefined),
    save(all) {
      for (const [k, n] of Object.entries(all))
        if (n > (known.get(k) ?? 0)) (known.set(k, n), push({ t: 'seen', key: k, seq: n }))
    },
  }
  const out = {
    drafts,
    seen,
    journal: jr,
    flush,
    rekey: (from: Key, to: Key) => push({ t: 'rekey', from, to }),
    // Texts a draft write replaced unseen (state.ts lost), less those dismissed here.
    get lost() {
      return lost.filter((x) => !jr.j.ops.some((op) => op.t === 'lost.dismiss' && op.id === x.id))
    },
    dismiss: (id: number) => (push({ t: 'lost.dismiss', id }), (lost = lost.filter((x) => x.id !== id)), changed()),
    lostText: (id: number) => store.lostText(id),
    // A clean draft that changed: the composer showing it takes it (main.tsx sets this).
    onDraft: (_k: Key, _text: string) => {},
    // The composer shows something else for k (a recalled message): a remote draft is taken, not seen (main.tsx sets this).
    hides: (_k: Key) => false,
    remote(s: Snapshot) {
      let more = JSON.stringify(s.lost) !== JSON.stringify(lost),
        seen = false // the unread marks: the tree's
      lost = s.lost
      for (const [k, n] of Object.entries(s.seen)) {
        if (n > (known.get(k) ?? 0)) known.set(k, n)
        if (n > (state.seen.get(k) ?? 0)) (state.seen.set(k, n), (seen = true))
      }
      for (const k of new Set([...drafts.keys(), ...Object.keys(s.drafts)])) {
        if (jr.pending(k)) continue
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
