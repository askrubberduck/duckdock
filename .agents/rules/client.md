---
paths:
  - "src/client/**"
  - "src/app/**"
  - "src/tui/**"
---
# Client state and shared rendering

- New client state is an eddy domain (`@askrubberduck/eddy`) in the one scope of `src/client/scope.ts`.
  Its file is in `src/client/domains/`. `store.ts` and the frontends' own pollers and `Map`s only shrink. A host's load is `src/client/domains/host.ts`:
  read it through `useHostLoad`, never with your own `host.system` or `host.procs` timer.
- The mock (`src/client/mock.ts`) follows hostd's rules. It imports the shared tables and sets, and refuses what
  hostd refuses.
- A toast is `notify()` (`src/client/notices.ts`), never a list or timer of your own. The notices domain decides
  repeats, replacement and expiry. A toast that a state causes takes a `cause`, and `clear(cause)` runs when the
  state goes.
- The prefs (loadout, labs, language, links, dock.json's switches) are the `prefs` domain
  (`src/client/domains/prefs.ts`). The app fills it from serve's message. The TUI fills it from the files
  (`src/tui/prefs-feed.ts`). Read it with `labOn`, `prefsRead` or `useDomainValue('prefs')`. A frontend never
  reads the file on render. A TUI change goes through `saveLinks`, so the next read sees it.
- A running time renders only through `Elapsed` (`src/app/ui/elapsed.tsx`, TUI `views.tsx`). It ticks on the one
  shared ticker (`src/client/clock.ts`). `timer()` formats a finished duration. Never format a live time from a
  `now` that you keep.
