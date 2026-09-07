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
  /** Visual tone. Currently `"danger"` renders the label in the theme's error
   *  color. Purely visual — it never changes behavior or results. */
  tone?: "danger";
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
       *  picked entry. Disambiguates duplicate values. 0-based, while the UI
       *  displays 1-based numbers (displayed N = index N-1 = quick key N). */
      index: number;
      /** Custom text attached via Tab. Separate field; absent unless provided. */
      annotation?: string;
    }
  | { kind: "cancel" };

/** Result of the multi-select dialog. Discriminated on `kind`.
 *
 *  Empty `values` + an `annotation` is a first-class outcome: guidance or a
 *  correction without any selection. Whether an empty submission is meaningful
 *  is the caller's policy, not the widget's. */
export type MultiSelectResult<T extends string = string> =
  | {
      kind: "choice";
      /** Selected values in row order. May be empty. */
      values: T[];
      /** Row positions of the selected values; parallel to `values`. */
      indexes: number[];
      /** Dialog-level custom text (Tab). Separate field; absent unless provided. */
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
  /** Informational line rendered between the body and the list. Styled muted. */
  notice?: string;
  /** Caller-owned content rendered between the title and the list (e.g. a
   *  preview assembled from pi's highlightCode/renderDiff). Style it yourself —
   *  the widget renders it as-is; `ctx.ui.theme` is available for styling. */
  body?: Component;
}

/** Options for the multi-select dialog. */
export interface MultiSelectOptions extends WidgetDialogOptions {
  /** Enable the dialog-level note (Tab): free text not tied to any entry.
   *  Default true — selecting many + guidance, or none + correction, are both
   *  first-class flows. */
  annotate?: boolean;
  /** Initially selected entry values (each first match wins). */
  initialValues?: string[];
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

// --- Live session viewer ----------------------------------------------
// Structural subset of pi-ai message shapes — only what rendering needs.
// An SDK AgentSession's `messages` satisfies these shapes structurally; no
// pi-ai import is required, so fakes and remote adapters type-check too.

export interface ViewerTextBlock {
  type: "text";
  text: string;
}

export interface ViewerThinkingBlock {
  type: "thinking";
  text: string;
}

export interface ViewerToolCallBlock {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export type ViewerContentBlock =
  | ViewerTextBlock
  | ViewerThinkingBlock
  | ViewerToolCallBlock;

export interface ViewerMessage {
  role: "user" | "assistant" | "toolResult";
  content: ViewerContentBlock[];
  /** toolResult messages only. */
  isError?: boolean;
}

/** Anything that looks like a live in-process session.
 *
 *  `messages` is read synchronously at render time (mutating it in place is
 *  the streaming protocol); `subscribe` fires on any change. An SDK
 *  AgentSession binds directly; a fake or remote session that mimics the
 *  shape works without adapters. */
export interface LiveSessionSource {
  readonly messages: readonly ViewerMessage[];
  subscribe(listener: () => void): () => void;
}
