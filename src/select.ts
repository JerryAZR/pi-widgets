/**
 * The select dialog: pick one entry, optionally attaching a custom note via
 * the note row (Claude Code-style annotate). Tier 1 entry point is the
 * `select()` promise helper; `SelectDialog` is the Tier 2 component.
 *
 * Note model — "everything visible is the answer": with `annotate: true` the
 * dialog grows a final `[ ] Add note` row. Enter on it (or Tab) opens the
 * input; space on it toggles it (off discards the text entirely); the typed
 * text stays visible while the note is on. Enter anywhere submits the current
 * visible state — the highlighted entry plus the note, if on and non-empty.
 * Quick keys 1-9 select the first nine rows (list mode only; digits typed in
 * the note are always text).
 */
import {
  Container,
  Input,
  SelectList,
  Spacer,
  Text,
  decodeKittyPrintable,
  matchesKey,
  truncateToWidth,
  Key,
  type Component,
  type Focusable,
  type KeybindingsManager,
  type SelectListTheme,
  type TUI,
} from "@earendil-works/pi-tui";
import { keyHint, type Theme } from "@earendil-works/pi-coding-agent";
import { DialogFrame, NoteRow } from "./dialog-frame.js";
import type { SelectEntry, SelectItem, SelectOptions, SelectResult, WidgetsUI } from "./types.js";

type Mode = "list" | "annotate";

const HINT_SEPARATOR = " · ";
const NOTE_OFF_LABEL = "[ ] Add note";
const NOTE_ON_LABEL = "[x] Add note";

/** Render-time-styled informational line (theme-switch safe by construction). */
class NoticeLine implements Component {
  constructor(
    private readonly text: string,
    private readonly theme: Theme,
  ) {}

  render(width: number): string[] {
    return [truncateToWidth(this.theme.fg("muted", this.text), width)];
  }

  invalidate(): void {}
}

/** Build a SelectList theme from an injected Theme instance.
 *
 * Deliberately not `getSelectListTheme()`: that reads pi's global theme, which
 * is undefined under jiti's separate module cache (same caveat as DynamicBorder).
 */
function makeSelectListTheme(theme: Theme): SelectListTheme {
  return {
    selectedPrefix: (t: string) => theme.fg("accent", t),
    selectedText: (t: string) => theme.fg("accent", t),
    description: (t: string) => theme.fg("muted", t),
    scrollInfo: (t: string) => theme.fg("dim", t),
    noMatch: (t: string) => theme.fg("warning", t),
  };
}

export interface SelectDialogConfig<T extends string = string> {
  title: string;
  items: SelectItem<T>[];
  theme: Theme;
  keybindings: KeybindingsManager;
  tui?: TUI | undefined;
  annotate?: boolean | undefined;
  initialValue?: T | undefined;
  maxVisible?: number | undefined;
  notice?: string | undefined;
  body?: Component | undefined;
  timeoutMs?: number | undefined;
  done: (result: SelectResult<T>) => void;
}

export class SelectDialog<T extends string = string> extends Container implements Focusable {
  private mode: Mode = "list";
  private readonly config: SelectDialogConfig<T>;
  private readonly selectList: SelectList;
  private readonly input = new Input();
  private readonly frame: DialogFrame;
  private readonly noteRow: NoteRow | undefined;
  private readonly internalItems: SelectItem[];
  /** Row index of the note row inside internalItems; -1 when annotate is off. */
  private readonly noteIdx: number;
  private noteOn = false;
  private settled = false;
  private _focused = false;
  /** Row the SelectList cursor is on (tracked; SelectList exposes only the item). */
  private cursorRow = 0;
  /** Last highlighted real (non-note) row — the annotation attaches here. */
  private lastItemRow = 0;

  constructor(config: SelectDialogConfig<T>) {
    super();
    this.config = config;

    // SelectList identifies rows by `value`, which cannot disambiguate caller
    // items with duplicate values. Pass a parallel array keyed by row number
    // and map back on finish, so row identity is exact by construction. With
    // annotate enabled, a synthetic note row is appended as the last row.
    this.internalItems = config.items.map((item, index) => ({ ...item, value: String(index) }));
    this.noteIdx = config.annotate === true ? config.items.length : -1;
    if (this.noteIdx >= 0) {
      this.internalItems.push({ value: String(this.noteIdx), label: NOTE_OFF_LABEL });
    }

    this.selectList = new SelectList(
      this.internalItems,
      Math.min(this.internalItems.length, config.maxVisible ?? 10),
      makeSelectListTheme(config.theme),
      // Per-item tone: truncatePrimary receives the item and produces the
      // primary cell, so it is the one hook where a row-specific color can be
      // applied. Styling at selection stays intact: theme.selectedText wraps
      // the whole row afterwards, and each theme.fg emits its own SGR, so the
      // inner error tone wins for the label text.
      {
        truncatePrimary: (ctx) => {
          // ctx.item is upstream's SelectItem; our items carry the tone field.
          const label =
            (ctx.item as SelectItem).tone === "danger" ? config.theme.fg("error", ctx.text) : ctx.text;
          return truncateToWidth(label, ctx.maxWidth, "…");
        },
      },
    );
    const initialIndex = config.initialValue
      ? config.items.findIndex((item) => item.value === config.initialValue)
      : -1;
    if (initialIndex >= 0) {
      this.selectList.setSelectedIndex(initialIndex);
      this.cursorRow = initialIndex;
    }
    this.lastItemRow = this.cursorRow;
    this.selectList.onSelectionChange = (item) => {
      this.cursorRow = Number(item.value); // internal items are row-number-keyed
      if (this.noteIdx === -1 || this.cursorRow < this.noteIdx) this.lastItemRow = this.cursorRow;
    };

    if (this.noteIdx >= 0) {
      this.noteRow = new NoteRow(
        () => {
          const selected = this.selectList.getSelectedItem();
          return selected !== null && Number(selected.value) === this.noteIdx
            ? "note — enter submits it with the highlighted entry"
            : "note (applies to the highlighted entry)";
        },
        config.theme,
        this.input,
      );
    }

    const content = this.buildContent();

    this.selectList.onSelect = (item) => {
      const row = Number(item.value);
      if (row === this.noteIdx) this.enterNote();
      else this.finish(row, this.draftAnnotation());
    };
    this.selectList.onCancel = () => this.cancel();

    // Input keeps its state while the note is on, so typed text survives
    // navigating away and coming back.
    this.input.onEscape = () => this.backToList();
    this.input.onSubmit = () => this.finish(this.lastItemRow, this.draftAnnotation());

    this.frame = new DialogFrame({
      title: config.title,
      theme: config.theme,
      content,
      hints: () => this.hints(),
      extra: this.noteRow !== undefined && this.noteOn ? this.noteRow : undefined,
      tui: config.tui,
      timeoutMs: config.timeoutMs,
      onTimeout: () => this.cancel(),
    });

    this.applyMode();
  }

  handleInput(data: string): void {
    const kb = this.config.keybindings;
    if (this.mode === "annotate") {
      if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "tui.input.tab")) {
        this.backToList();
        return;
      }
      // Arrows exit the note and keep navigating the list — the single-line
      // Input never consumes them (arrow sequences are rejected as control
      // characters upstream), so this is a free round-trip accelerator.
      if (matchesKey(data, Key.up)) return this.exitNoteAndMove(-1);
      if (matchesKey(data, Key.down)) return this.exitNoteAndMove(1);
      if (kb.matches(data, "tui.select.pageUp")) return this.exitNoteAndMove(-this.pageStep());
      if (kb.matches(data, "tui.select.pageDown")) return this.exitNoteAndMove(this.pageStep());
      this.input.handleInput(data); // onSubmit drives submit
      this.config.tui?.requestRender();
      return;
    }
    if (this.noteIdx >= 0 && kb.matches(data, "tui.input.tab")) {
      this.enterNote();
      return;
    }
    // Quick keys 1-9: list mode only. In annotate mode every keystroke is
    // routed to the Input before this point, so typed digits are typed text.
    const printable = decodeKittyPrintable(data) ?? data;
    if (printable.length === 1 && printable >= "1" && printable <= "9") {
      const row = printable.charCodeAt(0) - 49; // "1" -> 0
      if (row < this.internalItems.length) {
        if (row === this.noteIdx) this.enterNote();
        else this.finish(row, this.draftAnnotation());
        return;
      }
    }
    // Space on the note row toggles it (off discards the text entirely).
    if (this.noteIdx >= 0 && this.cursorRow === this.noteIdx && printable === " ") {
      this.setNoteOn(!this.noteOn);
      return;
    }
    this.selectList.handleInput(data);
    this.config.tui?.requestRender();
  }

  // Focusable — propagate focus to the embedded Input for IME cursor
  // positioning (documented requirement for containers with Input children).
  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    if (this.noteRow !== undefined) this.input.focused = this.mode === "annotate" && value;
  }

  dispose(): void {
    this.frame.dispose();
  }

  private applyMode(): void {
    if (this.noteRow !== undefined) this.input.focused = this.mode === "annotate" && this._focused;
    this.clear();
    this.addChild(this.frame);
  }

  private buildContent(): Component {
    const body = this.config.body;
    const notice = this.config.notice;
    if (body === undefined && notice === undefined) return this.selectList;
    const c = new Container();
    if (body !== undefined) {
      c.addChild(body);
      c.addChild(new Spacer(1));
    }
    if (notice !== undefined) {
      c.addChild(new NoticeLine(notice, this.config.theme));
      c.addChild(new Spacer(1));
    }
    c.addChild(this.selectList);
    return c;
  }

  private hints(): string {
    const sep = this.config.theme.fg("muted", HINT_SEPARATOR);
    if (this.mode === "annotate") {
      return [
        keyHint("tui.input.submit", "submit"),
        "↑↓ select",
        keyHint("tui.select.cancel", "back"),
      ].join(sep);
    }
    const hints = [keyHint("tui.select.up", "move")];
    if (this.config.items.length > 3) hints.push("1-9 select");
    if (this.noteIdx >= 0) hints.push(keyHint("tui.input.tab", "note"));
    hints.push(keyHint("tui.select.confirm", "select"), keyHint("tui.select.cancel", "cancel"));
    return hints.join(sep);
  }

  private pageStep(): number {
    return Math.min(this.internalItems.length, this.config.maxVisible ?? 10);
  }

  /** Open the note: toggle it on if needed, then focus the input. */
  private enterNote(): void {
    if (this.noteOn) {
      this.mode = "annotate";
      this.applyMode();
      this.config.tui?.requestRender();
      return;
    }
    this.setNoteOn(true);
  }

  /** Note on → text visible below the row; off → text discarded entirely. */
  private setNoteOn(on: boolean): void {
    this.noteOn = on;
    if (!on) this.input.setValue("");
    if (this.noteIdx >= 0) {
      const noteItem = this.internalItems[this.noteIdx];
      if (noteItem !== undefined) noteItem.label = on ? NOTE_ON_LABEL : NOTE_OFF_LABEL;
      this.selectList.invalidate();
    }
    this.frame.setExtra(on && this.noteRow !== undefined ? this.noteRow : undefined);
    this.mode = on ? "annotate" : "list";
    this.applyMode();
    this.config.tui?.requestRender();
  }

  /** Exit the note (text kept while the note is on) and move the list cursor —
   *  the input is a sub-focus of the list, not a separate room. */
  private exitNoteAndMove(delta: number): void {
    this.backToList();
    const total = this.internalItems.length;
    if (total === 0) return;
    this.cursorRow = Math.max(0, Math.min(total - 1, this.cursorRow + delta));
    this.selectList.setSelectedIndex(this.cursorRow);
    if (this.noteIdx === -1 || this.cursorRow < this.noteIdx) this.lastItemRow = this.cursorRow;
    this.config.tui?.requestRender();
  }

  private backToList(): void {
    this.mode = "list";
    this.input.focused = false;
    this.applyMode();
    this.config.tui?.requestRender();
  }

  /** The note contributes an annotation only when it is toggled on and non-empty. */
  private draftAnnotation(): string | undefined {
    if (!this.noteOn) return undefined;
    const annotation = this.input.getValue().trim();
    return annotation === "" ? undefined : annotation;
  }

  private finish(rowIndex: number, annotation: string | undefined): void {
    if (this.settled) return;
    this.settled = true;
    this.frame.dispose();
    const item = this.config.items[rowIndex];
    if (item === undefined) {
      this.cancel();
      return;
    }
    this.config.done(
      annotation === undefined
        ? { kind: "choice", value: item.value, index: rowIndex }
        : { kind: "choice", value: item.value, index: rowIndex, annotation },
    );
  }

  private cancel(): void {
    if (this.settled) return;
    this.settled = true;
    this.frame.dispose();
    this.config.done({ kind: "cancel" });
  }
}

/** One-call select dialog shaped like `ctx.ui.select`: title, entries, options.
 *
 * String entries become items whose value is the string itself, so existing
 * `ctx.ui.select` call sites migrate by swapping the callee.
 *
 * TUI-only: under RPC (and no-op print/JSON modes) this resolves as cancelled.
 */
export async function select<const T extends string = string>(
  ui: WidgetsUI,
  title: string,
  items: readonly SelectEntry<T>[],
  options: SelectOptions = {},
): Promise<SelectResult<T>> {
  const entries: SelectItem<T>[] = items.map((item) =>
    typeof item === "string" ? { value: item as T, label: item } : item,
  );
  if (entries.length === 0) return { kind: "cancel" };
  if (options.signal?.aborted) return { kind: "cancel" };

  let settled = false;
  let removeAbortListener: (() => void) | undefined;

  const result = (await ui.custom<SelectResult<T>>(
    (tui, theme, keybindings, cbDone) => {
      const done = (result: SelectResult<T>): void => {
        if (settled) return;
        settled = true;
        removeAbortListener?.();
        cbDone(result);
      };

      const dialog = new SelectDialog<T>({
        title,
        items: entries,
        theme,
        keybindings,
        tui,
        annotate: options.annotate,
        initialValue: options.initialValue as T | undefined,
        maxVisible: options.maxVisible,
        notice: options.notice,
        body: options.body,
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
  )) as SelectResult<T> | undefined;

  return result ?? { kind: "cancel" };
}
