/**
 * The multi-select dialog: toggle any number of entries, optionally attaching
 * a dialog-level note (Tab) — guidance on a selection, or a correction with
 * none. Tier 1 entry point is `multiSelect()`; `MultiSelectDialog` is the
 * Tier 2 component.
 *
 * Rendering is own-built (not SelectList): rows carry independent checkmark
 * state, which a single-select list cannot express.
 */
import {
  Container,
  Input,
  Spacer,
  Text,
  decodeKittyPrintable,
  matchesKey,
  Key,
  truncateToWidth,
  type Component,
  type Focusable,
  type KeybindingsManager,
  type TUI,
} from "@earendil-works/pi-tui";
import { keyHint, type Theme } from "@earendil-works/pi-coding-agent";
import { DialogFrame } from "./dialog-frame.js";
import type {
  MultiSelectResult,
  SelectEntry,
  SelectItem,
  WidgetsUI,
} from "./types.js";

type Mode = "list" | "note";

const HINT_SEPARATOR = " · ";

export interface MultiSelectDialogConfig<T extends string = string> {
  title: string;
  items: SelectItem<T>[];
  theme: Theme;
  keybindings: KeybindingsManager;
  tui?: TUI | undefined;
  annotate?: boolean | undefined;
  initialValues?: readonly string[] | undefined;
  maxVisible?: number | undefined;
  timeoutMs?: number | undefined;
  done: (result: MultiSelectResult<T>) => void;
}

export class MultiSelectDialog<T extends string = string>
  extends Container
  implements Focusable
{
  private mode: Mode = "list";
  private readonly config: MultiSelectDialogConfig<T>;
  private readonly input = new Input();
  private readonly frame: DialogFrame;
  private readonly list: MultiList<T>;
  private readonly selected = new Set<number>();
  private settled = false;
  private _focused = false;

  constructor(config: MultiSelectDialogConfig<T>) {
    super();
    this.config = config;

    if (config.initialValues !== undefined) {
      for (const value of config.initialValues) {
        const index = config.items.findIndex((item) => item.value === value);
        if (index >= 0) this.selected.add(index);
      }
    }

    this.list = new MultiList<T>(config.items, this.selected, config.theme, config.maxVisible ?? 10);

    // Input keeps its state across mode switches, so typed notes survive
    // Tab-away / Tab-back.
    this.input.onEscape = () => this.backToList();
    this.input.onSubmit = () => this.submitWithNote();

    this.frame = new DialogFrame({
      title: config.title,
      theme: config.theme,
      content: this.list,
      hints: () => this.hints(),
      tui: config.tui,
      timeoutMs: config.timeoutMs,
      onTimeout: () => this.cancel(),
    });

    this.applyMode();
  }

  handleInput(data: string): void {
    const kb = this.config.keybindings;
    if (this.mode === "note") {
      if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "tui.input.tab")) {
        this.backToList();
        return;
      }
      // Arrows exit the note and keep navigating the list — the single-line
      // Input never consumes them (arrow sequences are rejected as control
      // characters upstream), so this is a free round-trip accelerator.
      if (matchesKey(data, Key.up)) return this.exitNoteAndMove(-1);
      if (matchesKey(data, Key.down)) return this.exitNoteAndMove(1);
      if (kb.matches(data, "tui.select.pageUp")) return this.exitNoteAndMove(-this.list.maxVisible);
      if (kb.matches(data, "tui.select.pageDown")) return this.exitNoteAndMove(this.list.maxVisible);
      this.input.handleInput(data); // onSubmit saves the note and submits
      this.config.tui?.requestRender();
      return;
    }

    if (this.config.annotate !== false && kb.matches(data, "tui.input.tab")) {
      this.mode = "note";
      this.applyMode();
      this.config.tui?.requestRender();
      return;
    }
    if (kb.matches(data, "tui.select.cancel") || matchesKey(data, Key.escape)) {
      this.cancel();
      return;
    }
    if (kb.matches(data, "tui.select.confirm") || matchesKey(data, Key.enter)) {
      this.submit(undefined);
      return;
    }
    if (matchesKey(data, Key.space)) {
      this.toggleRow(this.list.cursor);
      return;
    }
    // Quick keys 1-9 toggle rows directly; in note mode every keystroke is
    // routed to the Input before this point, so typed digits are typed text.
    const printable = decodeKittyPrintable(data) ?? data;
    if (printable.length === 1 && printable >= "1" && printable <= "9") {
      const row = printable.charCodeAt(0) - 49; // "1" -> 0
      this.toggleRow(row);
      return;
    }
    if (matchesKey(data, Key.up)) {
      this.list.moveCursor(-1);
      this.config.tui?.requestRender();
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.list.moveCursor(1);
      this.config.tui?.requestRender();
      return;
    }
    if (matchesKey(data, Key.pageUp)) {
      this.list.moveCursor(-this.list.maxVisible);
      this.config.tui?.requestRender();
      return;
    }
    if (matchesKey(data, Key.pageDown)) {
      this.list.moveCursor(this.list.maxVisible);
      this.config.tui?.requestRender();
      return;
    }
  }

  // Focusable — propagate focus to the embedded Input for IME cursor
  // positioning (documented requirement for containers with Input children).
  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    if (this.mode === "note") this.input.focused = value;
  }

  dispose(): void {
    this.frame.dispose();
  }

  private applyMode(): void {
    this.frame.setExtra(this.mode === "note" ? this.buildNoteRow() : undefined);
    this.clear();
    this.addChild(this.frame);
  }

  private buildNoteRow(): Container {
    this.input.focused = this._focused;
    const row = new Container();
    row.addChild(
      new Text(this.config.theme.fg("muted", "note (optional, applies to the whole answer)"), 1, 0),
    );
    row.addChild(this.input);
    return row;
  }

  private hints(): string {
    const sep = this.config.theme.fg("muted", HINT_SEPARATOR);
    if (this.mode === "note") {
      return [
        keyHint("tui.input.submit", "submit"),
        "↑↓ select",
        keyHint("tui.select.cancel", "back"),
      ].join(sep);
    }
    const hints = [keyHint("tui.select.up", "move")];
    if (this.config.items.length > 3) hints.push("1-9 toggle");
    hints.push(
      "space toggle",
      keyHint("tui.select.confirm", "submit"),
    );
    if (this.config.annotate !== false) hints.push(keyHint("tui.input.tab", "note"));
    hints.push(keyHint("tui.select.cancel", "cancel"));
    return hints.join(sep);
  }

  private exitNoteAndMove(delta: number): void {
    this.backToList();
    this.list.moveCursor(delta);
  }

  private backToList(): void {
    this.mode = "list";
    this.input.focused = false;
    this.applyMode();
    this.config.tui?.requestRender();
  }

  private toggleRow(row: number): void {
    if (row < 0 || row >= this.config.items.length) return;
    if (this.selected.has(row)) this.selected.delete(row);
    else this.selected.add(row);
    this.config.tui?.requestRender();
  }

  private submitWithNote(): void {
    const annotation = this.input.getValue().trim();
    this.submit(annotation === "" ? undefined : annotation);
  }

  private submit(annotation: string | undefined): void {
    if (this.settled) return;
    this.settled = true;
    this.frame.dispose();
    const indexes = [...this.selected].sort((a, b) => a - b);
    const values = indexes.map((i) => this.config.items[i]!.value);
    this.config.done(
      annotation === undefined
        ? { kind: "choice", values, indexes }
        : { kind: "choice", values, indexes, annotation },
    );
  }

  private cancel(): void {
    if (this.settled) return;
    this.settled = true;
    this.frame.dispose();
    this.config.done({ kind: "cancel" });
  }
}

/** Own-built multi-select list: cursor + independent per-row checkmark state.
 *
 * All styling happens at render time (theme-switch safe); nothing cached.
 */
class MultiList<T extends string> implements Component {
  cursor = 0;
  readonly maxVisible: number;

  constructor(
    private readonly items: SelectItem<T>[],
    private readonly selected: Set<number>,
    private readonly theme: Theme,
    maxVisible: number,
  ) {
    this.maxVisible = Math.min(Math.max(items.length, 1), maxVisible);
  }

  moveCursor(delta: number): void {
    const total = this.items.length;
    if (total === 0) return;
    this.cursor = Math.max(0, Math.min(total - 1, this.cursor + delta));
  }

  render(width: number): string[] {
    const total = this.items.length;
    if (total === 0) return [truncateToWidth(this.theme.fg("dim", "No options"), width)];

    // Keep the cursor inside a maxVisible-sized window.
    const start = Math.max(0, Math.min(this.cursor - Math.floor(this.maxVisible / 2), total - this.maxVisible));
    const end = Math.min(start + this.maxVisible, total);

    const lines: string[] = [];
    for (let i = start; i < end; i++) {
      const item = this.items[i]!;
      const isCursor = i === this.cursor;
      const isSelected = this.selected.has(i);

      const pointer = isCursor ? this.theme.fg("accent", "❯ ") : "  ";
      const marker = isSelected ? this.theme.fg("success", "[x]") : this.theme.fg("dim", "[ ]");
      const label = item.tone === "danger" ? this.theme.fg("error", item.label) : item.label;
      let line = `${pointer}${marker} ${label}`;
      if (isCursor) line = this.theme.bg("selectedBg", line);
      lines.push(truncateToWidth(line, width));

      if (item.description !== undefined) {
        lines.push(truncateToWidth(`    ${this.theme.fg("dim", item.description)}`, width));
      }
    }

    if (start > 0 || end < total) {
      lines.push(truncateToWidth(this.theme.fg("muted", `  (${this.cursor + 1}/${total})`), width));
    }
    return lines;
  }

  invalidate(): void {}
}

/** One-call multi-select dialog shaped like `ctx.ui.select`: title, entries,
 * options. Space or 1-9 toggles rows; Tab opens a dialog-level note that is
 * not tied to any entry — guidance on a selection, or a correction with none.
 *
 * String entries become items whose value is the string itself.
 *
 * TUI-only: under RPC (and no-op print/JSON modes) this resolves as cancelled.
 */
export async function multiSelect<const T extends string = string>(
  ui: WidgetsUI,
  title: string,
  items: readonly SelectEntry<T>[],
  options: { annotate?: boolean; initialValues?: string[]; maxVisible?: number; timeout?: number; signal?: AbortSignal } = {},
): Promise<MultiSelectResult<T>> {
  const entries: SelectItem<T>[] = items.map((item) =>
    typeof item === "string" ? { value: item as T, label: item } : item,
  );
  if (entries.length === 0) return { kind: "cancel" };
  if (options.signal?.aborted) return { kind: "cancel" };

  let settled = false;
  let removeAbortListener: (() => void) | undefined;

  const result = (await ui.custom<MultiSelectResult<T>>(
    (tui, theme, keybindings, cbDone) => {
      const done = (result: MultiSelectResult<T>): void => {
        if (settled) return;
        settled = true;
        removeAbortListener?.();
        cbDone(result);
      };

      const dialog = new MultiSelectDialog<T>({
        title,
        items: entries,
        theme,
        keybindings,
        tui,
        annotate: options.annotate,
        initialValues: options.initialValues,
        maxVisible: options.maxVisible,
        timeoutMs: options.timeout,
        done,
      });

      if (options.signal !== undefined) {
        const signal = options.signal;
        const onAbort = (): void => done({ kind: "cancel" });
        signal.addEventListener("abort", onAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener("abort", onAbort);
      }

      return dialog;
    },
  )) as MultiSelectResult<T> | undefined;

  return result ?? { kind: "cancel" };
}
