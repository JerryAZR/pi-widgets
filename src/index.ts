/**
 * pi-widgets — reusable TUI widgets for pi extensions.
 *
 * Everything here is a pure view/state layer built on @earendil-works/pi-tui.
 * Widgets receive their environment by injection (`tui`, `theme`, `keybindings`)
 * and never import globals or reach into the pi extension API. Extension
 * authors own all `pi.*` calls; widgets own rendering and keyboard handling.
 *
 * Export contract for every widget:
 *  - implements Component { render(width): string[]; handleInput?; invalidate }
 *  - constructor/factory takes an injected context (theme at minimum)
 *  - reports back via callbacks (onChange / onSelect / onCancel / done), not returns
 *  - uses only standard pi theme tokens via the passed-in theme
 *  - rebuilds themed content inside invalidate() (theme switches must work)
 *  - render(width) never emits lines wider than `width`
 *
 * Result conventions:
 *  - dialogs resolve with discriminated unions on `kind` ("choice" | "cancel")
 *  - selections are never dropped: custom text lives in a separate `annotation`
 *    field alongside the selection's own `value`
 *  - results feed extension code; nothing here is shaped for model consumption
 *  - TUI-only: built on ctx.ui.custom(), resolves as cancelled under RPC
 *
 * TUI-only: this library does not work over RPC.
 */

// Types
export type {
  LiveSessionSource,
  MultiSelectOptions,
  QueuedViewerMessage,
  MultiSelectResult,
  SelectEntry,
  SelectItem,
  SelectOptions,
  SelectResult,
  ViewerContentBlock,
  ViewerImageBlock,
  ViewerMessage,
  ViewerTextBlock,
  ViewerThinkingBlock,
  ViewerToolCallBlock,
  WidgetDialogOptions,
  WidgetsUI,
} from "./types.js";

// Tier 2 — components for custom compositions
export {
  AnsiLines,
  BoxFrame,
  HeaderBox,
  padLineToWidth,
  type AnsiLinesOptions,
  type BoxFrameOptions,
  type HeaderBoxOptions,
} from "./box-frame.js";
export { DialogFrame, type DialogFrameOptions } from "./dialog-frame.js";
export { SelectDialog, select, type SelectDialogConfig } from "./select.js";
export { MultiSelectDialog, multiSelect, type MultiSelectDialogConfig } from "./multi-select.js";

// Streaming UI — subagent cards and live session viewing
export { LiveLog, type LiveLogOptions } from "./live-log.js";
export {
  SPINNER_FRAMES,
  StreamCard,
  spinnerFrame,
  type StreamCardFinal,
  type StreamCardOptions,
  type StreamCardStatus,
} from "./stream-card.js";
export { SessionViewer, type SessionViewerOptions } from "./session-viewer.js";
export { markdownThemeFromTheme } from "./markdown.js";
