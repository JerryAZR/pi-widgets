# Changelog

## 0.2.3

- Isolated scrollbar glyph cells from content ANSI/OSC 8 styles before
  painting, so custom markdown themes or unclosed terminal styles cannot bleed
  into the track/thumb column.
- Removed unused wheel scroll-region tracking state and coordinates; the single
  transcript viewport now scrolls directly on wheel events. Cleared stale
  scrollbar layout state for non-positive render widths.
- Tightened tests: rendered scrollbar thumb/track column assertions, ANSI/wide
  character boundary coverage, clipped multiline editor cursor visibility, and
  a recursive source/example guard against static, dynamic, and `require` deep
  imports of pi virtual-package subpaths.
- Updated development pins to the latest pi release line (`~1.11.0`) so CI
  verifies current pi; peer range remains `^1.10.0`.

## 0.2.2

- Fixed extension-loader compatibility: removed the deep import of
  `@earendil-works/pi-tui/dist/layout.js`. Pi's extension loader virtualizes
  only bare `@earendil-works/*` module IDs, so that subpath failed when
  `pi-widgets` was installed as a normal dependency under the extension
  manager. `SessionViewer` now performs its own focused full-viewport row
  allocation and scrollbar painting using public pi-tui APIs and direct wheel
  scrolling for the transcript viewport.
- Widened the `pi-coding-agent` / `pi-tui` peer range from `~1.10.0` to
  `^1.10.0` (now that no internal pi-tui modules are imported; validated
  against pi 1.11's public API surface).
- Smoke tests now guard against deep imports of pi virtual-package subpaths.

## 0.2.1

- Replaced the `SessionViewer` header's plain title row with a rounded
  `border`-framed banner box (title/status on the top edge, subtitle inside),
  visually distinct from the unboxed transcript cards.
- Extracted the banner drawing as exported `HeaderBox`: title/status embedded
  in the top border, optional subtitle row and bottom border, sharp/rounded
  corners, ANSI-aware truncation, and single-line normalization of title and
  subtitle. Title and subtitle are documented as single-line/one-row only
  (newlines collapse to spaces; multi-line subtitles require `BoxFrame` with
  multi-line content). `SessionViewer` composes it with rounded corners.
- Tightened short-viewport layout: queued sections show the first item when
  only one content row fits, and tiny viewport fallbacks fill the exact
  terminal height with the compact rounded header top border.

## 0.2.0

- Demo no longer owns footer navigation: removed the below-editor fleet widget
  and its terminal-input key handling. Footer ownership and footer keyboard
  navigation belong to a dedicated footer host (e.g. `pi-modular-footer`);
  `pi-widgets` supplies view components such as `SessionViewer` and `StreamCard`.
- `SessionViewer` now renders a borderless fullscreen layout: header/subtitle/
  feedback/hints get one-space padding, the scrollbar stays at the terminal's
  right edge over the transcript only, and wheel hit-testing uses origin-(0,0)
  layout coordinates.
- `SessionViewer` transcript uses pi-tui component primitives (Markdown, Box,
  Text, Spacer, Container) with the injected Theme: paired tool call/result
  boxes, styled thinking label and stop errors, multi-line bash output,
  compaction/branch/custom blocks, safe unknown-role fallbacks, and
  result-aware render caching with live streaming tails. Cache dependency
  checks use paired tool-result record identity/error state rather than hashing
  full output strings; assistant messages paired with a live tail result bypass
  the cache.
- Pi-aligned sanitization: tool/bash output removes CR (joining CR-separated
  text), strips complete terminal escapes, removes binary C0/C1 controls, and
  expands tabs; Markdown text normalizes CRLF/CR to LF; single-line labels
  collapse newlines.
- Added optional `LiveSessionSource.queuedMessages()` and a labelled
  `── steering (N) ──`, `── follow-up (N) ──`, or `── queued (N) ──` section
  above the composer with dim `Steering: …` / `Follow-up: …` rows (max 3 plus
  overflow), separated from the transcript by a rule and closed by the editor
  border, for queued-but-undelivered inputs. The queue shrinks before the
  composer on very short terminals. The demo fake agent now queues steers and
  delivers them at scripted checkpoints as user messages.
- `SessionViewer` composer upgraded from single-line `Input` to pi-tui's
  multiline `Editor` (borderMuted borders, paddingX 1, submitted-prompt
  history/undo/paste, Shift+Enter/Ctrl+J newline). Arrow/Home/End keys edit the
  focused composer; PageUp/PageDown and wheel continue scrolling the
  transcript. Editor's internal keymap follows pi-tui's active keybindings;
  autocomplete providers (skills, slash commands, files) are not wired yet.
- Added optional `SessionViewerOptions.footerNote` appended after the key hints
  with a ` │ ` separator. Plain strings are sanitized and rendered with the
  `muted` token; a `(theme)` function may return caller-styled ANSI text
  (newlines collapsed, ANSI-aware truncation). Empty notes omit the separator.
- `SessionViewer` pins `@earendil-works/pi-tui`/`pi-coding-agent` peers to
  `~1.10.0`: it deep-imports pi-tui's internal `dist/layout.js`
  (`renderLayoutFrame`, `getScrollViewsAt`) for viewport height allocation and
  wheel hit-testing. Future minor pi-tui updates may move these internals and
  must be validated with the smoke suite before widening the peer range.
- Tool rendering in `SessionViewer` remains generic: paired call/result boxes
  with sanitized argument summaries and capped output previews. It does not
  call `session.getToolDefinition(name)?.renderCall/renderResult`, so
  tool-specific diff/syntax-highlighted views are not yet rendered.
- Added a tag-driven (`v*`) OIDC trusted-publishing workflow with provenance.
- Added the `examples/session-browser` demo extension: `/demo-sessions [filter]`
  lists recent pi sessions via `SessionManager.listAll()` and renders the
  selected branch in `SessionViewer`; fixture-backed smoke test covers branch
  projection, rendering, and the demo composer/stop chrome (submitting adds a
  local demo `Steering: …` row; Ctrl+X clears the demo queue) without touching
  real sessions.

## 0.1.0

Targets pi **1.10.x** (`^1.10.0`) and Node `>=22.19.0`.

### Added

- `SessionViewer`: opaque full-viewport live-session overlay with header,
  dynamic subtitle/status, cached transcript rendering, follow-tail
  `ScrollView`, keyboard/mouse-wheel scrolling, always-visible themed
  scrollbar, live composer (`onSend`), stop (`Ctrl+X` / `onStop`), visible
  async error line, and `onError` reporting.
- `BoxFrame`, `AnsiLines`, and `padLineToWidth` utilities.
- `ViewerImageBlock`; defensive rendering for current SDK roles, content
  blocks, custom/compaction/branch/bash messages, unknown blocks, and invalid
  message entries.
- Compile-time SDK compatibility check in `test/sdk-types.ts`.

### Changed

- **Breaking:** `ViewerThinkingBlock.text` → `thinking`.
- **Breaking:** `ViewerToolCallBlock.toolCallId` / `toolName` → `id` / `name`.
- **Breaking:** `ViewerMessage.role` is now `string`, `content` is optional
  `unknown`, and all fields are readonly.
- **Breaking:** `SessionViewer` controls changed: composer is always live
  (`onSend`, `onSteer` deprecated alias) with Enter to send; `Ctrl+X` stops;
  Escape closes. `Home`/`End` edit the focused composer (transcript jump in
  display-only mode).
- `SessionViewer` now mounts full-viewport and uses pi-tui `ScrollView`/`VStack`
  with normalized `handleMouse` wheel support for 1.10 fullscreen hosts.
- `pi-tui`/`pi-coding-agent` peer range tightened from `*` to `^1.10.0`;
  dev dependencies updated to `~1.10.0`; Node `>=22.19.0` declared.
- Exported missing `MultiSelectOptions` type.

### Fixed

- Composer `Home`/`End` no longer scroll the transcript instead of moving the
  composer cursor.
- Hostile rejection values no longer cause unhandled rejections or leave the
  pending counter stuck.
- `null`/malformed message entries no longer crash transcript rendering.
- Headless `maxBodyLines` now reflects the actual transcript row count with or
  without a subtitle.
