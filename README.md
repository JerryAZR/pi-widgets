# pi-widgets

Reusable TUI widgets for [pi](https://pi.dev) extensions, built on
[`@earendil-works/pi-tui`](https://github.com/earendil-works/pi-mono/tree/main/packages/tui).

**Status: pre-1.0.** The widget set below is implemented and documented; APIs
may still change before 1.0.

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
  and message/entry renderers. Footer ownership and footer keyboard navigation
  belong to a footer host (such as `pi-modular-footer`), not to this library.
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

### SessionViewer — interact with a live session

`SessionViewer` is an opaque, **full-viewport** overlay: the header banner is a
rounded `border`-framed box (title/status on its top border, subtitle inside)
while the transcript entries stay unboxed pi-style cards, so chrome never
reads as a message. `title` (string), `subtitle` (getter), and `status`
(getter) are supplied via `SessionViewerOptions`; subtitle/status are
re-evaluated every render. Title, status, and subtitle are single-line: newlines
collapse to spaces, and `subtitle` renders as at most one row inside the header
box (multi-line subtitles are not supported). The viewer also has a scrollable transcript,
optional composer (`onSend`/`onSteer`), async error line, and keyboard footer. The transcript is component-rendered with pi-tui primitives
through the injected Theme: user messages use Markdown with `userMessageBg`/
`userMessageText`, assistant text/thinking/images use styled blocks, tool
calls pair with `toolResult` messages by `toolCallId` into pending/success/
error boxes with sanitized argument summaries and capped output previews, and
bash/custom/compaction/branch/unknown messages use readable themed blocks. If
the source exposes `queuedMessages()` (SDK steering/follow-up queue), pending
inputs render as dim `Steering: …` / `Follow-up: …` rows in a labelled section
(`── steering (N) ──`, `── follow-up (N) ──`, or `── queued (N) ──` for mixed
kinds) between the transcript and composer (up to 3 shown, overflow
summarized; the queue shrinks before the composer on very short terminals),
separated from the transcript by a rule and from the composer by the editor
border; they disappear when delivered.
Tool rendering is generic: the viewer does not call
`session.getToolDefinition(name)?.renderCall/renderResult`, so tool-specific
views such as diffs or syntax highlighting are not rendered yet.
Per-message rendering is cached by message identity, width, and paired
tool-result record identity/error state; the streaming tail (and assistant
messages paired with a live tail result) always refreshes, and scrolling
follows the tail until you scroll up (End returns to the tail).

Scrolling uses pi-tui's public `ScrollView` component plus a small local
full-viewport row allocator inside `SessionViewer` (header / transcript /
queue / composer / feedback / hints). No pi-tui internal modules are imported,
so the library works when loaded through pi's extension loader, which
virtualizes only bare `@earendil-works/*` package IDs. SGR/X10 wheel handling
and an always-visible `scrollbarThumb`-styled scrollbar are supported; the
scrollbar sits in the terminal's rightmost column over the transcript viewport
only. "Always" keeps transcript width stable and avoids width-cache
invalidation as overflow changes. Mouse-wheel delivery depends on the host:
pi-tui's fullscreen renderer captures mouse input, while regular
`TuiMainScreen` leaves mouse reporting to the terminal and does not provide
viewport mouse routing. Scrollbar dragging and text selection are not
implemented by this overlay. Ordinary text cells are fully opaque; pi-tui's
compositor deliberately preserves underlying Kitty / iTerm2 image rows, so
terminal images are a host-level exception to overlay occlusion.

Controls:

- **Type, then Enter** — submit the composer (`onSend`, or deprecated
  `onSteer`). The composer is a multiline pi-tui Editor (borderMuted top/bottom
  borders, paddingX 1, history/undo/paste); `Shift+Enter` / `Ctrl+J` inserts a
  newline. It exists only when a send callback is supplied; a display-only
  viewer ignores printable text and Enter (an explicit `onStop` callback still
  receives Ctrl+X). Submitted prompts are added to the Editor's history;
  Editor's own keymap uses pi-tui's active keybindings. Submissions may be
  concurrent; each Promise is tracked and settled by the viewer. Autocomplete
  providers (skills/slash commands/files) are not wired into the overlay yet.
- **↑ / ↓ / ← / → / Home / End** — move the cursor/edit within the focused
  composer. In display-only mode (or when the composer is not focused), ↑/↓
  scroll the transcript and Home/End jump to top/bottom.
- **PageUp / PageDown** — scroll the transcript (with or without a composer).
- **Mouse wheel** — scroll the transcript (SGR and legacy X10 encodings, when
  the host delivers mouse events).
- **Ctrl+X** — invoke the explicit `onStop` callback when supplied.
- **Escape** — close only the viewer; stopping/disposal is never implicit.

`footerNote` appends a note after the key hints with a ` │ ` separator, e.g.
`enter send · ctrl+x stop · esc close │ 2 agents running`. A plain string is
sanitized single-line text and uses the `muted` theme token; a function receives
the injected `Theme` and may return caller-styled ANSI text (trusted content:
newlines collapse to spaces and width truncation is ANSI-safe). Empty notes omit
the separator and functions are re-evaluated every render, so theme changes
re-style the note. Do not interpolate untrusted text into a styled function
result without sanitizing it first.

`onSend`, `onStop`, and `onError` are callback-driven: the widget knows nothing
about steering policy or agent lifetime. Sync throws and async rejections are
shown in the viewer and sent to `onError`; there are no floating callback
rejections. `setTheme()` rebinds replacement themes, and `dispose()` removes the
source subscription.

It binds to a `LiveSessionSource`: anything exposing `messages` and
`subscribe`, plus optional `queuedMessages()` for SDK steering/follow-up
queues. Raw SDK `AgentSession.messages` satisfies the committed-message
interface structurally (compile-time checked in `test/sdk-types.ts`), **but does
not include the in-flight assistant message**. For live SDK output, use a small
source adapter whose getter appends `session.state.streamingMessage` and skips
it when that same object is already committed at `message_end`;
`pi-subagent-tools` provides this integration. Current SDK user strings/arrays,
images, thinking, tool calls/results, custom/compaction/branch/bash messages,
and unknown blocks all have safe fallbacks without normalizing message identity.

Mount at the full terminal size. The component derives its exact height from
`tui.terminal.rows` on every render and pads every cell, including unused rows,
so the parent transcript cannot bleed through:

```typescript
const source = {
  get messages() {
    const committed = session.messages;
    const streaming = session.state.streamingMessage;
    return streaming != null && !committed.includes(streaming)
      ? [...committed, streaming]
      : committed;
  },
  subscribe: (listener: () => void) => session.subscribe(listener),
  queuedMessages: () => [
    ...session.getSteeringMessages().map((text) => ({ kind: "steering" as const, text })),
    ...session.getFollowUpMessages().map((text) => ({ kind: "followUp" as const, text })),
  ],
};

await ctx.ui.custom<undefined>(
  (tui, theme, keybindings, done) => new SessionViewer({
    title: "subagent",
    subtitle: () => task,
    status: () => session.isStreaming ? "running" : "idle",
    source,
    theme,
    keybindings,
    tui,
    done: () => done(undefined),
    onStop: () => session.abort(),
    onSend: (message) => deliverSomehow(message),
  }),
  {
    overlay: true,
    overlayOptions: {
      anchor: "top-left",
      width: "100%",
      maxHeight: "100%",
      margin: 0,
    },
  },
);
```

`markdownThemeFromTheme(theme)` maps pi's standard markdown color tokens onto
pi-tui's `MarkdownTheme` without touching pi's module-global theme singletons.

### BoxFrame / HeaderBox / AnsiLines — chrome and the ANSI bridge

pi-tui has no full-box component (`Box` is padding + optional background,
`DynamicBorder` is a horizontal rule), and overlays composite component lines
over the layout without painting behind them — so unboxed overlay content
visually merges with the transcript. `BoxFrame` wraps any component in
`┌─┐│└┘` (or rounded `╭╮╰╯`) with inner padding; every line is padded to full
width and truncated ANSI-safely, so the box is opaque. `DialogFrame`
composes it for dialog chrome. `HeaderBox` is the compact titled-banner variant
(title/status embedded in the top border, an optional **single-row** subtitle
inside, optional bottom border, sharp or rounded corners). **Single-line
limitation:** title and subtitle always collapse to one line (CR/LF runs become
spaces), so a multi-line subtitle cannot add rows; use `BoxFrame` with a
multi-line content component when you need more than one detail row. Truncation
is ANSI-aware, and `bottomBorder: false` renders a subtitle as a plain
full-width row. `SessionViewer` composes `HeaderBox` with rounded corners.

`AnsiLines` bridges external ANSI producers into the pi-tui line contract:
chalk, boxen, cli-table3, figlet, or captured subprocess output (`bat`, `glow`,
`rich --export-ansi`) become well-behaved components — lines re-read each
render, truncated ANSI-safely, padded to full width. Embedded ANSI won't
follow pi theme switches (prefer `Theme` tokens when consistency matters),
and none of it is interactive.

## Versioning vs. pi

pi bundles its core packages, so this library declares them as `peerDependencies`
and never bundles them. Local development pins them in `devDependencies`.

This release supports pi **1.10+** (peer range `^1.10.0`) and requires Node
`>=22.19.0`, matching pi's own runtime requirements. Local development and CI
pin the latest pi minor (`devDependencies` `~1.11.0` at this release) so
compatibility with current pi is verified continuously. It relies on 1.x APIs
that do not exist in older releases (0.84 is not compatible). `SessionViewer`
imports only public pi-tui entry points (`ScrollView`, `Editor`,
`CURSOR_MARKER`, width utilities), so it works with pi's extension-loader
aliases without requiring pi-tui to be installed under the extension npm
directory. Bumping the dev pins is the signal for when new pi APIs become
usable here; document any minimum pi version per widget if you rely on recent
APIs.

Releases are published from `v*` tags by `.github/workflows/publish.yml` using
npm trusted publishing (OIDC) with provenance. Configure the trusted publisher
on npm before pushing the tag; the workflow verifies the tag matches
`package.json` and runs typecheck, example typecheck, smoke tests, and
`npm pack --dry-run` before publishing.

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
renderResult wiring), `index.ts` (composition + the SessionViewer overlay
mount), and `fake-agent.ts` (the throwaway scripted backend — swap it for an
SDK `AgentSession` plus the streaming-message source adapter described above).
Footer widgets and their keyboard navigation belong to a footer host such as
`pi-modular-footer`; this library stays a view layer:

```bash
pi -e ./examples/subagent-demo/index.ts
```

Ask the model to use `demo_agent` (a run takes ~10s: tools fire up front,
then a slow line-by-line review phase — the window for watching). Open the
live viewer with `/demo-view` or **Ctrl+Alt+D**: while the run is active, type
+ **Enter** to queue a steer (shown above the composer until the next scripted
checkpoint delivers it), arrows/wheel scroll, **Ctrl+X** to stop, or **Esc** to
return to the transcript — the card is exactly where you left it. The tool card is a
`StreamCard`; the overlay is a `SessionViewer`.

A third example browses existing pi sessions instead of a live fake agent. It
uses the public `SessionManager.listAll()` / `SessionManager.open()` APIs,
lets you filter recent sessions, and renders the active branch in a
`SessionViewer` (compaction/branch/custom entries included, hidden custom
messages skipped). The viewer shows the full composer/stop chrome for demo
parity; submitting text adds a local demo `Steering: …` entry above the
composer (viewed only, recorded messages are not modified), and Ctrl+X clears
the demo queue:

```bash
pi -e ./examples/session-browser/index.ts
# then: /demo-sessions [filter]
```

## Development

```bash
npm install
npm run build             # dist/ for publication
npm run typecheck         # library
npm run typecheck:examples  # all three examples, jiti-style imports
npm test                  # headless state-machine smoke test (via jiti)
```

## License

MIT
