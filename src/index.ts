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
  MultiSelectResult,
  SelectEntry,
  SelectItem,
  SelectOptions,
  SelectResult,
  WidgetDialogOptions,
  WidgetsUI,
} from "./types.js";

// Tier 2 — components for custom compositions
export { DialogFrame, type DialogFrameOptions } from "./dialog-frame.js";
export { SelectDialog, select, type SelectDialogConfig } from "./select.js";
export { MultiSelectDialog, multiSelect, type MultiSelectDialogConfig } from "./multi-select.js";
