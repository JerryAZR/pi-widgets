/**
 * Shared types for pi-widgets.
 */
import type { Component, KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";

/** A selectable entry. */
export interface SelectItem<T extends string = string> {
  /** Semantic value returned in the result. Selections carry meaning; never dropped.
   *
   *  Values are caller-owned and treated as opaque by the widget. Duplicates are
   *  allowed; `result.index` identifies the exact row picked. `initialValue`
   *  binds to the first match. */
  value: T;
  /** Display label. */
  label: string;
  /** Optional secondary line. */
  description?: string;
}

/** Convenience: a plain string becomes an item whose value is the string itself. */
export type SelectEntry<T extends string = string> = T | SelectItem<T>;

/** Result of the select dialog. Discriminated on `kind`. */
export type SelectResult<T extends string = string> =
  | {
      kind: "choice";
      /** The selection. Always present. */
      value: T;
      /** Row position in the input items — the authoritative identity of the
       *  picked entry. Disambiguates duplicate values. */
      index: number;
      /** Custom text attached via Tab. Separate field; absent unless provided. */
      annotation?: string;
    }
  | { kind: "cancel" };

/** Options shared by all widget dialogs. Mirrors pi's `ExtensionUIDialogOptions`. */
export interface WidgetDialogOptions {
  /** Auto-cancel after this many milliseconds, with a live countdown in the title. */
  timeout?: number;
  /** Abort → cancel. */
  signal?: AbortSignal;
}

/** Options for the select dialog. */
export interface SelectOptions extends WidgetDialogOptions {
  /** Enable Tab-to-annotate: attach custom text to the highlighted entry. Default false. */
  annotate?: boolean;
  /** Initially highlighted entry value (first match wins). */
  initialValue?: string;
  /** Maximum visible rows before scrolling. Default 10. */
  maxVisible?: number;
}

/**
 * Structural subset of pi's `ExtensionUIContext` that widget helpers use.
 * Accepts the full `ctx.ui` from any command or event context (tool contexts
 * only expose a Pick without `custom` and will not type-check here).
 */
export interface WidgetsUI {
  custom<R>(
    factory: (
      tui: TUI,
      theme: Theme,
      keybindings: KeybindingsManager,
      done: (result: R) => void,
    ) => Component & { dispose?(): void },
    options?: {
      overlay?: boolean;
      overlayOptions?: unknown;
      onHandle?: unknown;
    },
  ): Promise<R>;
}
