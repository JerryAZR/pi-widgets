# pi-widgets

Reusable TUI widgets for [pi](https://pi.dev) extensions, built on
[`@earendil-works/pi-tui`](https://github.com/earendil-works/pi-mono/tree/main/packages/tui).

**Status: early development.** `select` (with Tab-to-annotate) is implemented;
the rest of the API surface is under discussion.

## What this is (and isn't)

- **A plain npm library.** Not a pi package: it registers no extensions, skills,
  prompts, or themes. Extension packages that use it list it in `dependencies`
  (and `bundledDependencies` if they themselves are distributed via
  `pi install`).
- **A view layer only.** Widgets implement the pi-tui `Component` contract and
  take their environment by injection — `(tui, theme, keybindings)` plus
  callbacks — exactly what `ctx.ui.custom()` provides. They never call the
  extension API, so they work from every injection point: `ctx.ui.custom()`,
  `setWidget()`, `setFooter()`, `setEditorComponent()`, `renderCall`/`renderResult`,
  and message/entry renderers.
- **Mechanics, not policies.** Widgets own interaction mechanics and visual
  semantics (tones, slots, key handling) — never domain vocabulary. A widget
  returns *your* values for *your* rows; it will never ship hardcoded
  approve/reject choices, tool shapes, or flow opinions. If a prompt needs
  "approve for session", that's two rows with two values, composed by the
  extension developer.

## Design contract

Every widget:

1. implements `Component` — `render(width): string[]`, optional `handleInput`, `invalidate`
2. receives `tui` / `theme` / `keybindings` by injection; no globals
3. styles exclusively with the injected `theme` and standard pi color tokens
4. rebuilds themed content in `invalidate()` so theme switches render correctly
5. never emits a line wider than the `width` argument
6. communicates outward through callbacks (`onChange`, `onSelect`, `onCancel`, ...)

Components that take text input should implement `Focusable` (IME support) and
use the injected keybindings manager for hint rendering.

## For consumers

```bash
npm install pi-widgets
```

```typescript
import { /* widgets */ } from "pi-widgets";
```

## TUI-only — stated honestly

Every dialog in this library renders through `ctx.ui.custom()`, which has no RPC
bridge. Under `--mode rpc` (and no-op in print/JSON modes) widgets resolve as
cancelled instead of prompting. **This library does not work over RPC.** Guard
with `ctx.mode === "tui"`.

## Planned API

Two tiers, mirroring pi's own layering (promise API over composable classes):

- **Tier 1** — one-call async helpers shaped like `ctx.ui` methods: positional
  title first, content second, options object last. First parameter is the
  `ctx.ui` object (structurally just `{ custom }`); the helper sources
  `tui`/`theme`/`keybindings` internally. Accepts `string[]` anywhere built-ins
  do, upgrading to rich items.
- **Tier 2** — the underlying components, exported for overlay composition and
  unusual flows.

### Result conventions

- Dialogs resolve with discriminated unions on `kind`.
- **Selections carry meaning and are never dropped**: when a user attaches
  custom text to an entry, the result keeps the selection in its own field and
  the text in a separate field.
- **Each choice carries `index`**, the row position in the input items, so
  duplicate values stay unambiguous while values remain caller-owned semantics.
- Results are consumed by extension code; nothing here is shaped for direct
  model consumption.

Implemented: `select` with optional annotation — Tab opens a note input below
the list, scoped to the highlighted entry (`note on "…"`); arrows exit it and
keep navigating; Enter in the input submits entry + note. Plus `multiSelect`:
numbered rows (`1. [ ] item` — the number doubles as the quick key, and maps
to `result.index` + 1), toggle any number of entries (space, or 1–9 directly)
with a toggleable note row — `[ ] Add note`, the last number: toggling it on
focuses the input, toggling it off discards the text entirely. Guidance on a
selection, or a correction with none, are both first-class outcomes. The note
is dialog state, not a mode: it never appears in `values`/`indexes`, and Enter
anywhere submits the visible state.

```typescript
interface SelectChoice<T extends string = string> {
  kind: "choice";
  /** The selection. Always present. */
  value: T;
  /** Row position in the input items; disambiguates duplicate values. */
  index: number;
  /** Custom text from the note input. Separate field; absent unless provided. */
  annotation?: string;
}

type SelectResult<T extends string = string> =
  | SelectChoice<T>
  | { kind: "cancel" };

const result = await select(ctx.ui, "Deploy target:", items, { annotate: true });
if (result.kind === "choice") {
  result.value;       // "prod"
  result.index;       // 0 — row identity, valid even with duplicate values
  result.annotation;  // "keep the staging DB" | undefined
}
```

`multiSelect`: toggle any number of entries (space, or 1–9 directly), plus an
optional dialog-level note (Tab) that is not tied to any entry — guidance on a
selection, or a correction with none. Empty `values` + a note is a first-class
outcome; whether an empty submission is meaningful is the caller's policy.

```typescript
const picked = await multiSelect(ctx.ui, "Restart which services?", items);
if (picked.kind === "choice") {
  picked.values;      // selected values in row order (may be empty)
  picked.indexes;     // parallel row positions
  picked.annotation;  // note text | undefined — empty submission is the caller's call
}
```

`select` extras: `notice` (informational line), `body` (caller-styled preview
component), per-item `tone: "danger"`, and 1–9 quick-select in list mode —
mode-scoped, so digits typed in the note are always text. The text caret in
the note input is visible only while the input is focused.

## Streaming UI — subagent cards and live sessions

Building blocks for long-running work (subagents, watchers, any tool that
streams). They know nothing about agent backends: a `StreamCard` doesn't care
whether chunks come from an SDK `AgentSession`, child stdout, or a file tail,
and a `SessionViewer` binds to anything that looks like a live session.

### LiveLog — bounded autoscrolling pane

The primitive: a ring buffer with follow-the-tail semantics. While following,
the window shows the last `visibleLines` lines; scrolling up breaks follow;
landing back on the bottom re-enables it. `render()` always returns exactly
`visibleLines` rows (padded), so an embedding card keeps a stable height while
content streams. Lines evicted by the ring buffer surface as a
"… +N earlier lines" marker when you scroll to the top.

### StreamCard — a generic live tool card

Designed to be returned from a custom tool's `renderResult` while the tool
streams (`options.isPartial === true`) and after it finishes — including the
transcript-rebuild case (`/resume`), where it is reconstructible from the
persisted `details` alone (construct + `finish()`).

Layout borrows the polished parts of real subagent UIs: spinner + title +
live detail in the header, a `⎿ activity` one-liner, a fixed-height tail
window while running expanded (the card never jumps mid-run), and a
markdown finalizer — collapsed shows a one-line preview, expanded the full
output (optionally capped with a `… +N lines` row). End states get distinct
glyphs: `✓` done, `✗` error, `■` stopped. The spinner frame is derived from
the wall clock at render time — stateless, no timers, nothing to clean up;
re-render cadence belongs to the consumer (typically the tool's throttled
`onUpdate`).

```typescript
renderResult: (result, options, theme, context) => {
  // one mutable card per tool call, driven by renderResult; sync from
  // context.state or an extension-owned map keyed by context.toolCallId
  card.setTheme(theme);          // re-invoked on theme switches
  card.setExpanded(options.expanded);
  card.setActivity(backend.activity);
  card.push(backend.nextEvents());
  if (result.details?.final) card.finish({ markdown: result.details.output });
  return card;
}
```

### SessionViewer — watch a live session

Overlay for watching an in-process session: assistant text through markdown,
compact `▸ tool args…` / `⎿ result` lines, per-message render caching (the
streaming tail message always renders fresh), and follow-the-tail scrolling
with the same scroll-up-breaks / bottom-re-enables semantics. Optional `s`
steering composer and `x` stop are injected callbacks — the viewer never
decides delivery semantics.

It binds to a `LiveSessionSource`: anything exposing `messages` (a plain
array of pi-shaped messages, mutated in place while streaming) and
`subscribe`. An SDK `AgentSession` satisfies this structurally
(`session.subscribe(cb)` / `session.messages`), so subagent backends bind
without adapters; fakes and remote sessions that mimic the shape work too.

```typescript
await ctx.ui.custom<undefined>(
  (tui, theme, keybindings, done) => {
    const viewer = new SessionViewer({
      title: "subagent", source: session, theme, keybindings, tui,
      done: () => done(undefined),
      onStop: () => session.abort(),
      onSteer: (message) => deliverSomehow(message),
    });
    return Object.assign(viewer, { dispose: () => viewer.dispose() });
  },
  { overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "85%" } },
);
```

`markdownThemeFromTheme(theme)` maps pi's standard markdown color tokens onto
pi-tui's `MarkdownTheme` without touching pi's module-global theme singletons.

### BoxFrame / AnsiLines — chrome and the ANSI bridge

pi-tui has no full-box component (`Box` is padding + optional background,
`DynamicBorder` is a horizontal rule), and overlays composite component lines
over the layout without painting behind them — so unboxed overlay content
visually merges with the transcript. `BoxFrame` wraps any component in
`┌─┐│└┘` (or rounded `╭╮╰╯`) with inner padding; every line is padded to full
width and truncated ANSI-safely, so the box is opaque. `DialogFrame`
composes it for dialog chrome.

`AnsiLines` bridges external ANSI producers into the pi-tui line contract:
chalk, boxen, cli-table3, figlet, or captured subprocess output (`bat`, `glow`,
`rich --export-ansi`) become well-behaved components — lines re-read each
render, truncated ANSI-safely, padded to full width. Embedded ANSI won't
follow pi theme switches (prefer `Theme` tokens when consistency matters),
and none of it is interactive.

## Versioning vs. pi

pi bundles its core packages, so this library declares them as `peerDependencies`
with a `"*"` range (per the pi packages spec) and never bundles them. Local
development pins them in `devDependencies`. Bumping the dev pins is the signal
for when new pi APIs become usable here; document any minimum pi version per
widget if you rely on recent APIs.

## Showcase

```bash
pi -e ./examples/showcase/index.ts
```

`/widgets` opens the demo picker (the select widget itself), or `/widgets select`
jumps straight to a demo — Tab autocompletes names. Every result prints into
the transcript as an entry showing the literal result shape (`kind` / `value` /
`annotation`), so payload conventions can be reviewed by eye.

The showcase imports library source directly (`../../src/index.ts`), and pi
loads extensions through jiti — so the loop is: edit `src/`, restart pi (or
register the path in your `settings.json` `extensions` for `/reload`), try
again. No build step.

A second example demonstrates the streaming blocks with **pi's real read-only
tools**: the scripted session (no model, no tokens) executes `find` / `read` /
`grep` / `ls` against your actual cwd and records genuine calls and results in
the transcript, so both the tool card and the live viewer show real tool-call
rendering. The example is structured for reference: `tool-card.ts` (the StreamCard
renderResult wiring), `fleet-widget.ts` (the belowEditor widget +
↓-activation, generic over rows), `index.ts` (composition + the
SessionViewer overlay mount), and `fake-agent.ts` (the throwaway scripted
backend — swap it for an SDK `AgentSession`, which satisfies the same seam
structurally):

```bash
pi -e ./examples/subagent-demo/index.ts
```

Ask the model to use `demo_agent` (a run takes ~10s: tools fire up front,
then a slow line-by-line review phase — the window for watching). While it
runs, press **↓ from an empty prompt** to activate the fleet widget below the
editor (the same UX the mature subagent extensions standardized on), ↑/↓ to
pick a session, **Enter** to open the live viewer, **esc** back to the
transcript — the card is exactly where you left it. `/demo-view` and
**Ctrl+Alt+D** remain as secondary entry points. The tool card is a
`StreamCard`; the overlay is a `SessionViewer`.

## Development

```bash
npm install
npm run build             # dist/ for publication
npm run typecheck         # library
npm run typecheck:examples  # showcase + sources, jiti-style imports
npm test                  # headless state-machine smoke test (via jiti)
```

## License

MIT
