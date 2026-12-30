---
paths:
  - "src/app/**"
  - "src/tui/**"
  - "src/i18n/**"
  - "**/*.tsx"
---
# Frontends and UI work

- A frontend `App` composes. It does not build lists. A menu or palette builder is a function
  `(model, actions) => Item[]` in `src/tui/items/` or `src/app/items/`. Test it with one structural table over its
  cases, with fake actions. It calls no hooks.
  Pass the values that the callbacks need. Do not capture `App` state.
- Use no shared model bag, in the app and the TUI. Each module (pane, menu, act group, render function) owns its
  `Model`/`Actions` (or `Deps`) type. The type holds picks of the hook results that the module reads
  (`Pick<Nav, …>`). `App` passes each module a literal of only what it reads, built once for each render.
- App derives its state in hooks, one for each concern (`src/app/hooks/`: `useWorkspace`, `useChat`,
  `useWorkspaceGit`, `useSidebar`…). A factory takes the hooks' results spread in, typed as
  `Pick<ReturnType<typeof useX>, …>`.
- The app has two slots (`src/app/overlay.ts`): a `Screen` and a `Dialog` over it. A dialog never closes the screen
  under it. A new surface goes into one of the two types, never into a state of its own in `App`.
- A command opens the same place from everywhere. If it does more than set one slot to a constant, it has one opener
  in `src/app/hooks/use-openers.ts`. Each button, menu and palette row calls that opener.
- Act groups (`src/app/acts/`) and menu sets whose builders call each other (`sidebarMenus`) are factories of their
  deps. App keeps no wrapper that only forwards. Its state, the effects that must keep their place, short
  derivations and the composition stay in it.
- The TUI's `App` (`src/tui/app.tsx`) calls its hooks in the order that their effects run, composes and renders.
  `src/tui/hooks/` holds one concern for each hook (`useNav`, `useChat`, `useComposer`, `useKeys`…). A hook returns
  only what its callers read.
- The key bindings' acts are factories by context (`tui/acts/nav.ts`, `tui/acts/ws.ts`, `tui/acts/chat.ts`, joined in
  `acts.ts`). The screen is plain render functions in `src/tui/screen/`. The shared components are `views.tsx`
  (palette, marks, `Click`), `panel.tsx`, `tui/transcript/transcript.tsx` (with `tui/transcript/text.tsx`, `tui/transcript/parts.tsx`,
  `tui/transcript/event.tsx`), `cards.tsx` and `popup.tsx`.
- A hook can call a thing composed further down (a cycle that the effects' order fixes). Such a hook takes it as a
  `late` arrow.
- oxfmt collapses runs of spaces in JSX text, as HTML does, and the TUI prints them. Write padded text as a string:
  `<text>{'  ⎿  '}{x}</text>`, never `<text>  ⎿  {x}</text>`.
- The TUI's stderr is its screen. Code that the TUI runs never writes to `console` or stderr. A logger that it takes
  is a no-op by default. serve and hostd pass `console.error` themselves.
- Design first. A mockup goes into the one OpenDesign project `duckdock`, never into a project for each task. The
  PR that ships the change updates `docs/DESIGN.md`.
- A feature lands in the app (`src/app`), the TUI (`src/tui`) and both `src/i18n/{en,ru}.ts`, unless the human
  limits it to one.
- Conductor is a reference, not a template.
- One line of text cut with «…» is the class `trunc` (`src/app/ui/ui.css`) on its element. Never write
  `overflow: hidden`, `text-overflow: ellipsis` and `white-space: nowrap` into a new block. A cut that depends on
  a condition (`:has`, a state, `html.phone`) keeps its own block.
- A brand logo (an agent's, a service's) is the real one, not our own drawing. Take its mono SVG from Lobe Icons
  (MIT): `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/<name>.svg`. If Lobe has no such logo, take
  it from simple-icons (CC0). Copy only the path's `d` into `src/app/ui/icons.tsx` (agents: `AGENT_MARK`). Add no
  dependency.

## Contrast audits

- Use APCA-W3 0.0.98G for contrast audits. Follow the per-role thresholds in `src/app/ui/tokens.test.ts`.
- Measure the rendered foreground against its actual background after blending transparent layers. Check both
  themes and interaction states.
- Record signed Lc, font size and weight. Compare absolute Lc with the threshold for the element's role.
- Check readability at the rendered size. Flag unresolved backgrounds for visual review. Check that
  status remains clear without colour.
