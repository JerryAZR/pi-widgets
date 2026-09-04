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

Implemented: `select` with optional annotation (Tab to attach custom text to
the highlighted entry), plus `multiSelect`:

```typescript
interface SelectChoice<T extends string = string> {
  kind: "choice";
  /** The selection. Always present. */
  value: T;
  /** Row position in the input items; disambiguates duplicate values. */
  index: number;
  /** Custom text attached via Tab. Separate field; absent unless provided. */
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
  picked.annotation;  // dialog-level note | undefined
}
```

`select` extras: `notice` (informational line), `body` (caller-styled preview
component), per-item `tone: "danger"`, and 1–9 quick-select in list mode —
mode-scoped, so digits typed in the note field are always text.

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
