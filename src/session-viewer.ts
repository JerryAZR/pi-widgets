/**
 * SessionViewer — an opaque, full-viewport live session overlay.
 *
 * The source is structural: SDK AgentSession committed messages bind directly,
 * while fakes and remote backends can expose the same messages/subscribe seam.
 * Live SDK hosts should append state.streamingMessage (deduplicated at
 * message_end); raw session.messages alone does not include in-flight output.
 * Rendering accepts current SDK roles/content plus unknown future shapes.
 * Delivery, stopping, and agent lifetime belong to the embedding extension.
 */
import {
  Box,
  Container,
  Editor,
  Key,
  Markdown,
  ScrollView,
  Spacer,
  Text,
  CURSOR_MARKER,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type EditorTheme,
  type KeybindingsManager,
  type MarkdownTheme,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { HeaderBox, padLineToWidth } from "./box-frame.js";
import { markdownThemeFromTheme } from "./markdown.js";
import {
  sanitizeMarkdownText,
  sanitizeSingleLine,
  sanitizeToolOutput,
} from "./sanitize.js";
import type { LiveSessionSource, QueuedViewerMessage, ViewerMessage } from "./types.js";

const HINT_SEPARATOR = " · ";
const DEFAULT_BODY_LINES = 30;
const TOOL_ARG_SUMMARY_CHARS = 100;
const TOOL_OUTPUT_PREVIEW_LINES = 7;
const BASH_OUTPUT_PREVIEW_LINES = 6;
const MAX_VISIBLE_QUEUED = 3;

type UnknownRecord = Record<string, unknown>;

interface ToolResultInfo {
  record: UnknownRecord;
  index: number;
  isError: boolean;
}

interface ResultCacheDependency {
  id: string;
  record: UnknownRecord | undefined;
  isError: boolean;
}

interface QueuedLayout {
  visible: QueuedViewerMessage[];
  hidden: number;
  rows: number;
  bottomRule: boolean;
  showOverflow: boolean;
}

const NO_RESULT_DEPS: readonly ResultCacheDependency[] = [];

interface CachedRender {
  width: number;
  deps: readonly ResultCacheDependency[];
  lines: string[];
}

interface ScrollbarGeometry {
  column: number;
  trackTop: number;
  trackHeight: number;
  thumbTop: number;
  thumbHeight: number;
  maxScrollTop: number;
}

function previewSanitizedValue(value: string, maxChars: number): string {
  const budget = Math.max(1, maxChars);
  // Bound the raw window before sanitizing so huge tool arguments (e.g. file
  // contents) are never copied/sanitized in full just to build an arg summary.
  const rawLimit = Math.min(value.length, budget * 4 + 64);
  const rawTruncated = rawLimit < value.length;
  const preview = sanitizeSingleLine(rawTruncated ? value.slice(0, rawLimit) : value);
  if (!rawTruncated && preview.length <= budget) return preview;
  if (preview.length >= budget) {
    let cut = preview.slice(0, budget - 1);
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
    return `${cut}…`;
  }
  return `${preview}…`;
}

/**
 * Render sanitized tool/bash output as a width-aware preview: wraps to the
 * available content width, shows at most `maxLines` visual lines, then emits
 * an ellipsis/hidden-line indicator.
 */
class OutputPreview implements Component {
  constructor(
    private readonly text: string,
    private readonly color: (text: string) => string,
    private readonly muted: (text: string) => string,
    private readonly maxLines: number,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    if (this.text === "") return [];
    const wrapped = wrapTextWithAnsi(this.text, safeWidth);
    if (wrapped.length === 0) return [];
    const shown = wrapped.slice(0, this.maxLines);
    const hidden = wrapped.length - shown.length;
    const lines = shown.map((line) => this.color(line));
    if (hidden > 0) {
      lines.push(truncateToWidth(this.muted(`… ${hidden} more lines`), safeWidth));
    }
    return lines;
  }
}

export interface SessionViewerOptions {
  title: string;
  source: LiveSessionSource;
  theme: Theme;
  keybindings?: KeybindingsManager;
  tui?: TUI;
  /** Close only this viewer. Never implicitly stops or disposes the source. */
  done: () => void;
  /** Secondary metadata such as task and cwd. Re-evaluated every render;
   *  sanitized to a single line and rendered as at most one row inside the
   *  header box (multi-line subtitles are not supported). */
  subtitle?: () => string;
  /** Dynamic activity shown beside the title. Re-evaluated every render. */
  status?: () => string;
  /** Optional note appended after the key hints, separated by ` │ `.
   *  Plain strings are sanitized single-line text. A function receives the
   *  injected Theme and may return caller-styled ANSI text (trusted content,
   *  newlines collapsed, width-truncated ANSI-safely). Re-evaluated every render;
   *  omitted when empty. */
  footerNote?: string | ((theme: Theme) => string);
  /** Explicit stop/abort control, bound to Ctrl+X. */
  onStop?: () => void | Promise<void>;
  /** Submit composer text. Concurrent calls are allowed and independently tracked. */
  onSend?: (message: string) => void | Promise<void>;
  /** @deprecated Use onSend. Retained as an alias for existing integrations. */
  onSteer?: (message: string) => void | Promise<void>;
  /** Receives submission/stop failures after they are shown in the viewer. */
  onError?: (error: unknown) => void | Promise<void>;
  /** Transcript rows when no TUI terminal is available (headless tests/fakes). */
  maxBodyLines?: number;
  markdownTheme?: MarkdownTheme;
}

export class SessionViewer implements Component {
  private readonly opts: SessionViewerOptions;
  private readonly transcript: Component;
  private readonly scrollView: ScrollView;
  private scrollRect: { top: number; height: number; width: number } | undefined;
  private scrollbarGeometry: ScrollbarGeometry | undefined;
  private readonly input: Editor | undefined;
  private mdTheme: MarkdownTheme;
  private readonly unsubscribe: () => void;
  private cache = new WeakMap<ViewerMessage, CachedRender>();
  private lastBodyHeight: number;
  private _focused = false;
  private errorMessage: string | undefined;
  private pendingSends = 0;
  private pendingStops = 0;
  private disposed = false;

  constructor(opts: SessionViewerOptions) {
    this.opts = opts;
    this.mdTheme = opts.markdownTheme ?? markdownThemeFromTheme(opts.theme);
    this.lastBodyHeight = opts.maxBodyLines ?? DEFAULT_BODY_LINES;
    this.transcript = {
      render: (width: number) => this.transcriptLines(width),
      invalidate: () => {
        this.cache = new WeakMap();
      },
    };
    this.scrollView = new ScrollView(this.transcript, {
      follow: "end",
      primary: true,
      overscroll: "contain",
      // A dedicated full-screen transcript benefits from a stable content
      // width and an always-discoverable scrollbar, just like pi's fullscreen
      // transcript with scrollbar="always".
      scrollbar: "always",
      scrollbarTrackStyle: (text) => this.opts.theme.fg("scrollbarTrack", text),
      scrollbarThumbStyle: (text) => this.opts.theme.fg("scrollbarThumb", text),
    });
    if (this.sendCallback() !== undefined) {
      const editorTui = (opts.tui?.terminal !== undefined ? opts.tui : {
        terminal: { rows: 24 },
        requestRender: () => opts.tui?.requestRender(),
      }) as TUI;
      const editorTheme: EditorTheme = {
        borderColor: (text) => this.opts.theme.fg("borderMuted", text),
        selectList: {
          selectedPrefix: (text) => this.opts.theme.fg("accent", text),
          selectedText: (text) => this.opts.theme.fg("accent", text),
          description: (text) => this.opts.theme.fg("muted", text),
          scrollInfo: (text) => this.opts.theme.fg("muted", text),
          noMatch: (text) => this.opts.theme.fg("muted", text),
        },
      };
      const input = new Editor(editorTui, editorTheme, { paddingX: 1 });
      input.onSubmit = (value) => this.submit(value);
      this.input = input;
    } else {
      this.input = undefined;
    }
    this.unsubscribe = opts.source.subscribe(() => {
      if (!this.disposed) this.opts.tui?.requestRender();
    });
  }

  /** Detach from the source. Closing an overlay must call this, not stop the agent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
  }

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    if (this.input !== undefined) this.input.focused = value;
  }

  /** Rebind a replacement Theme and invalidate width-keyed themed rendering. */
  setTheme(theme: Theme): void {
    this.opts.theme = theme;
    if (this.opts.markdownTheme === undefined) this.mdTheme = markdownThemeFromTheme(theme);
    this.invalidate();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "wheel" || event.wheelDelta === undefined || event.wheelDelta === 0) {
      return undefined;
    }
    this.scrollBy(event.wheelDelta);
    return { handled: true, render: true };
  }

  handleInput(data: string): void {
    const kb = this.opts.keybindings;
    if ((kb?.matches(data, "tui.select.cancel") ?? false) || matchesKey(data, Key.escape)) {
      this.opts.done();
      return;
    }
    if (this.handleWheel(data)) return;
    if (matchesKey(data, Key.ctrl("x"))) {
      if (this.opts.onStop !== undefined) this.stop();
      return;
    }
    if (this.input?.focused) {
      // PageUp/PageDown stay available for transcript scrolling while the
      // multiline editor owns cursor movement and editing keys.
      if (this.isKey(data, "tui.select.pageUp", Key.pageUp)) {
        this.scrollBy(-this.pageLines());
        return;
      }
      if (this.isKey(data, "tui.select.pageDown", Key.pageDown)) {
        this.scrollBy(this.pageLines());
        return;
      }
      this.input.handleInput(data);
      return;
    }
    if (this.isKey(data, "tui.select.up", Key.up)) this.scrollBy(-1);
    else if (this.isKey(data, "tui.select.down", Key.down)) this.scrollBy(1);
    else if (this.isKey(data, "tui.select.pageUp", Key.pageUp)) this.scrollBy(-this.pageLines());
    else if (this.isKey(data, "tui.select.pageDown", Key.pageDown)) this.scrollBy(this.pageLines());
    else if (matchesKey(data, Key.home)) this.scrollToStart();
    else if (matchesKey(data, Key.end)) this.scrollView.scrollToEnd();
    else if (this.input !== undefined) this.input.handleInput(data);
  }

  render(width: number): string[] {
    if (width <= 0) return [];
    const height = this.viewportHeight();
    if (height === 1) {
      this.clearScrollLayout();
      return [this.fitLine(this.hints(width), width)];
    }
    if (height === 2) {
      this.clearScrollLayout();
      return [
        this.fitLine(this.compactHeaderLine(width), width),
        this.fitLine(this.hints(width), width),
      ];
    }
    return this.renderViewport(width, height);
  }

  invalidate(): void {
    this.cache = new WeakMap();
    this.transcript.invalidate();
    this.input?.invalidate();
  }

  private isKey(
    data: string,
    id: Parameters<KeybindingsManager["matches"]>[1],
    key: Parameters<typeof matchesKey>[1],
  ): boolean {
    return (this.opts.keybindings?.matches(data, id) ?? false) || matchesKey(data, key);
  }

  private sendCallback(): ((message: string) => void | Promise<void>) | undefined {
    return this.opts.onSend ?? this.opts.onSteer;
  }

  private viewportHeight(): number {
    const rows = this.opts.tui?.terminal?.rows;
    if (rows !== undefined && Number.isFinite(rows) && rows > 0) return Math.floor(rows);
    // Headless compatibility: transcript rows + overlay chrome rows (header
    // box top/bottom, hints, feedback) + composer minimum (top border + one
    // text line + bottom border = 3 rows) + optional subtitle/queue rows.
    const queueRows = this.layoutQueued(
      this.readQueuedMessages(),
      this.input !== undefined,
      Number.MAX_SAFE_INTEGER,
    ).rows;
    const chrome = 4 + (this.input === undefined ? 0 : 3) + (this.opts.subtitle === undefined ? 0 : 1) + queueRows;
    return (this.opts.maxBodyLines ?? DEFAULT_BODY_LINES) + chrome;
  }

  /** Build exactly terminal.rows viewport rows. */
  private renderViewport(width: number, height: number): string[] {
    const input = this.input;
    const hasComposer = input !== undefined;
    const editorMinRows = 3; // top border + one text line + bottom border
    const queued = this.readQueuedMessages();
    const queueKinds = new Set(queued.map((item) => item.kind));
    const queueLabel = queueKinds.size === 1
      ? (queueKinds.has("followUp") ? "follow-up" : "steering")
      : "queued";
    const queueTitle = `${queueLabel} (${queued.length})`;
    const baseRequired = 2 + 1 + (hasComposer ? editorMinRows : 0); // header box (top+bottom), hints, editor min
    const queueLayout = this.layoutQueued(
      queued,
      hasComposer,
      Math.max(0, height - baseRequired),
    );
    const queueRows = queueLayout.rows;
    const required = baseRequired + queueRows;
    if (height <= 0) {
      this.clearScrollLayout();
      return [];
    }
    if (height < required) {
      this.clearScrollLayout();
      if (height === 1) return [this.fitLine(this.hints(width), width)];
      const lines = [this.fitLine(this.compactHeaderLine(width), width)];
      while (lines.length < height - 1) lines.push(this.fitLine("", width));
      lines.push(this.fitLine(this.hints(width), width));
      return lines;
    }

    let fixed = required;
    const withFeedback = height > fixed;
    if (withFeedback) fixed++;
    const withSubtitle = this.opts.subtitle !== undefined && height > fixed;
    if (withSubtitle) fixed++;
    this.lastBodyHeight = Math.max(1, height - fixed);

    const header = new HeaderBox({
      theme: this.opts.theme,
      title: (theme) => this.titleContent(theme),
      ...(withSubtitle
        ? {
            subtitle: (theme: Theme) =>
              theme.fg("muted", sanitizeSingleLine(this.opts.subtitle?.() ?? "")),
          }
        : {}),
      rounded: true,
    });
    const headerLines = header.render(width);
    const queuedLines = (lineWidth: number): string[] => {
      if (queueRows === 0) return [];
      const lines = [this.sectionRule(queueTitle, lineWidth)];
      for (const item of queueLayout.visible) {
        const label = item.kind === "followUp" ? "Follow-up" : "Steering";
        lines.push(this.prefixOne(
          this.opts.theme.fg("dim", `${label}: ${sanitizeSingleLine(item.text)}`),
          lineWidth,
        ));
      }
      if (queueLayout.showOverflow) {
        lines.push(this.prefixOne(this.opts.theme.fg("dim", `… +${queueLayout.hidden} more queued`), lineWidth));
      }
      if (queueLayout.bottomRule) {
        lines.push(this.fitLine(this.opts.theme.fg("borderMuted", "─".repeat(Math.max(0, lineWidth))), lineWidth));
      }
      return lines;
    };

    const inputLines: string[] = [];
    if (input !== undefined) {
      const rendered = input.render(width);
      const fixedWithoutEditor = 3 + queueRows
        + (withSubtitle ? 1 : 0)
        + (withFeedback ? 1 : 0);
      const editorMaxRows = Math.max(editorMinRows, height - fixedWithoutEditor - 1);
      const inputRows = Math.min(Math.max(rendered.length, editorMinRows), editorMaxRows);
      let offset = 0;
      if (rendered.length > inputRows && inputRows > 0) {
        const cursorLine = rendered.findIndex((line) => line.includes(CURSOR_MARKER));
        if (cursorLine >= inputRows) offset = cursorLine - inputRows + 1;
      }
      for (let index = 0; index < inputRows; index++) {
        inputLines.push(rendered[offset + index] ?? "");
      }
    }

    const feedbackLines = withFeedback ? [this.feedbackLine(width)] : [];
    const hintsLine = this.hints(width);
    const bodyStart = headerLines.length;
    const bodyHeight = Math.max(
      0,
      height - headerLines.length - queueRows - inputLines.length - feedbackLines.length - 1,
    );
    const contentWidth = this.scrollView.getContentWidth(width);
    const contentLines = this.transcript.render(contentWidth);
    this.scrollView.updateLayout(contentLines.length, bodyHeight, () => this.opts.tui?.requestRender());
    if (bodyHeight > 0) this.lastBodyHeight = bodyHeight;
    const scrollTop = this.scrollView.scrollTop;
    this.scrollRect = { top: bodyStart, height: bodyHeight, width };
    this.scrollbarGeometry = this.computeScrollbarGeometry(
      contentLines.length,
      bodyHeight,
      width,
      bodyStart,
    );

    const lines: string[] = [...headerLines];
    for (let row = 0; row < bodyHeight; row++) {
      lines.push(this.renderScrollLine(contentLines[scrollTop + row] ?? "", width, row));
    }
    lines.push(...queuedLines(width));
    lines.push(...inputLines);
    lines.push(...feedbackLines);
    lines.push(this.fitLine(hintsLine, width));
    while (lines.length < height) lines.push("");
    return lines.slice(0, height).map((rendered) => this.fitLine(rendered, width));
  }

  private clearScrollLayout(): void {
    this.scrollRect = undefined;
    this.scrollbarGeometry = undefined;
  }

  private computeScrollbarGeometry(
    contentHeight: number,
    viewportHeight: number,
    width: number,
    trackTop: number,
  ): ScrollbarGeometry | undefined {
    if (viewportHeight <= 0 || width <= 0 || !this.scrollView.isScrollbarVisible) return undefined;
    const safeContentHeight = Math.max(1, contentHeight);
    const minThumbHeight = Math.min(2, viewportHeight);
    const thumbHeight = Math.max(
      minThumbHeight,
      Math.min(viewportHeight, Math.round((viewportHeight * viewportHeight) / safeContentHeight)),
    );
    const maxScrollTop = Math.max(0, safeContentHeight - viewportHeight);
    const maxThumbTop = viewportHeight - thumbHeight;
    const thumbOffset = maxScrollTop === 0
      ? 0
      : Math.round((this.scrollView.scrollTop / maxScrollTop) * maxThumbTop);
    return {
      column: width - 1,
      trackTop,
      trackHeight: viewportHeight,
      thumbTop: trackTop + thumbOffset,
      thumbHeight,
      maxScrollTop,
    };
  }

  private renderScrollLine(contentLine: string, width: number, rowOffset: number): string {
    const geometry = this.scrollbarGeometry;
    if (geometry === undefined) return contentLine;
    const contentWidth = width > 1 ? width - 1 : 1;
    const fitted = padLineToWidth(truncateToWidth(contentLine, contentWidth), contentWidth);
    const thumbOffset = geometry.thumbTop - geometry.trackTop;
    const isThumb = rowOffset >= thumbOffset && rowOffset < thumbOffset + geometry.thumbHeight;
    const glyph = isThumb
      ? this.scrollView.scrollbarThumbStyle(this.scrollView.isScrollbarActive ? "█" : "┃")
      : this.scrollView.scrollbarTrackStyle("│");
    return width === 1 ? glyph : `${fitted}${glyph}`;
  }

  private readQueuedMessages(): QueuedViewerMessage[] {
    const raw = this.opts.source.queuedMessages?.() ?? [];
    if (!Array.isArray(raw)) return [];
    const queued: QueuedViewerMessage[] = [];
    for (const item of raw) {
      if (item === null || typeof item !== "object") continue;
      if (item.kind !== "steering" && item.kind !== "followUp") continue;
      if (typeof item.text !== "string") continue;
      queued.push(item);
    }
    return queued;
  }

  /** Fit the queued-input section into maxRows, preferring rows + overflow over hiding the composer. */
  private layoutQueued(
    queued: readonly QueuedViewerMessage[],
    hasComposer: boolean,
    maxRows: number,
  ): QueuedLayout {
    if (queued.length === 0 || maxRows <= 0) {
      return { visible: [], hidden: queued.length, rows: 0, bottomRule: false, showOverflow: false };
    }
    const bottomRule = !hasComposer && maxRows >= 3;
    const contentBudget = Math.max(0, maxRows - 1 - (bottomRule ? 1 : 0));
    const maxVisible = Math.min(queued.length, MAX_VISIBLE_QUEUED);
    let visibleCount = maxVisible;
    let showOverflow = false;
    if (contentBudget === 1) {
      // One content row: prefer showing the first queued item over only an overflow marker.
      visibleCount = Math.min(1, queued.length);
    } else {
      while (visibleCount > 0 && visibleCount + (queued.length - visibleCount > 0 ? 1 : 0) > contentBudget) {
        visibleCount--;
      }
      let hidden = queued.length - visibleCount;
      showOverflow = hidden > 0 && contentBudget >= 1;
      if (visibleCount + (showOverflow ? 1 : 0) > contentBudget) {
        visibleCount = Math.max(0, contentBudget - (showOverflow ? 1 : 0));
      }
    }
    const hidden = queued.length - visibleCount;
    return {
      visible: queued.slice(0, visibleCount),
      hidden,
      rows: 1 + visibleCount + (showOverflow ? 1 : 0) + (bottomRule ? 1 : 0),
      bottomRule,
      showOverflow,
    };
  }

  private sectionRule(label: string, width: number): string {
    if (width <= 0) return "";
    const left = "── ";
    const right = " ";
    const available = Math.max(0, width - visibleWidth(left) - visibleWidth(right));
    const safeLabel = truncateToWidth(label, available);
    const used = visibleWidth(left) + visibleWidth(safeLabel) + visibleWidth(right);
    const fill = "─".repeat(Math.max(0, width - used));
    const theme = this.opts.theme;
    return theme.fg("borderMuted", left) + theme.fg("muted", safeLabel) + theme.fg("borderMuted", right + fill);
  }

  private fitLine(line: string, width: number): string {
    return padLineToWidth(truncateToWidth(line, width), width);
  }

  /** One-space left padding shared by fallback header/feedback/hints. */
  private prefixOne(line: string, width: number): string {
    if (width <= 0) return "";
    if (width === 1) return " ";
    return " " + truncateToWidth(line, width - 1);
  }

  private titleContent(theme: Theme = this.opts.theme): string {
    let title = theme.fg("accent", theme.bold(sanitizeSingleLine(this.opts.title)));
    const rawStatus = this.opts.status?.();
    const status = rawStatus === undefined ? "" : sanitizeSingleLine(rawStatus).trim();
    if (status) title += theme.fg("muted", ` — ${status}`);
    return title;
  }

  /** Compact rounded top-border row used when the full header box cannot fit. */
  private compactHeaderLine(width: number): string {
    const header = new HeaderBox({
      theme: this.opts.theme,
      title: (theme) => this.titleContent(theme),
      bottomBorder: false,
      rounded: true,
    });
    return header.render(width)[0] ?? this.prefixOne(this.titleContent(), width);
  }

  private feedbackLine(width: number): string {
    const theme = this.opts.theme;
    if (this.errorMessage !== undefined) {
      return this.prefixOne(
        theme.fg("error", `error: ${sanitizeSingleLine(this.errorMessage)}`),
        width,
      );
    }
    const pending = this.pendingSends + this.pendingStops;
    const text = pending > 0 ? `${pending} operation${pending === 1 ? "" : "s"} pending` : "";
    return this.prefixOne(theme.fg("dim", text), width);
  }

  private hints(width: number): string {
    const theme = this.opts.theme;
    const pairs: Array<[string, string]> = [];
    if (width >= 70) {
      pairs.push(["↑↓/wheel", "scroll"]);
      if (this.input === undefined) pairs.push(["home/end", "jump"]);
    }
    if (this.input !== undefined) {
      pairs.push(["enter", "send"]);
      if (width >= 90) pairs.push(["shift+enter", "newline"]);
    }
    if (this.opts.onStop !== undefined) pairs.push(["ctrl+x", "stop"]);
    pairs.push(["esc", "close"]);
    let text = pairs
      .map(([key, desc]) => theme.fg("dim", key) + theme.fg("muted", ` ${desc}`))
      .join(theme.fg("muted", HINT_SEPARATOR));
    let note = "";
    let styled = false;
    if (typeof this.opts.footerNote === "function") {
      const raw = this.opts.footerNote(theme);
      if (typeof raw === "string") {
        note = raw.replace(/[\r\n]+/g, " ").trim();
        styled = true;
      }
    } else if (this.opts.footerNote !== undefined) {
      note = sanitizeSingleLine(this.opts.footerNote).trim();
    }
    if (note !== "") {
      text += theme.fg("muted", " │ ") + (styled ? note : theme.fg("muted", note));
    }
    return this.prefixOne(text, width);
  }

  private submit(value: string): void {
    const message = value.trim();
    if (message === "") return;
    const callback = this.sendCallback();
    if (callback === undefined) return;
    this.input?.addToHistory(message);
    this.input?.setText("");
    this.errorMessage = undefined;
    this.pendingSends++;
    this.opts.tui?.requestRender();
    // Starting in a microtask captures synchronous throws as well as async
    // rejections. The chain is fully settled internally: no floating rejection.
    void Promise.resolve()
      .then(() => callback(message))
      .catch((error: unknown) => {
        this.reportError(error);
      })
      .finally(() => {
        this.pendingSends--;
        if (!this.disposed) this.opts.tui?.requestRender();
      });
  }

  private stop(): void {
    if (this.opts.onStop === undefined || this.pendingStops > 0) return;
    this.errorMessage = undefined;
    this.pendingStops++;
    this.opts.tui?.requestRender();
    void Promise.resolve()
      .then(() => this.opts.onStop?.())
      .catch((error: unknown) => {
        this.reportError(error);
      })
      .finally(() => {
        this.pendingStops--;
        if (!this.disposed) this.opts.tui?.requestRender();
      });
  }

  private reportError(error: unknown): void {
    try {
      this.errorMessage = error instanceof Error ? error.message : String(error);
    } catch {
      this.errorMessage = "unknown error";
    }
    try {
      void Promise.resolve(this.opts.onError?.(error)).catch(() => undefined);
    } catch {
      // Error observers must not create another unhandled rejection/exception.
    }
  }

  private pageLines(): number {
    return Math.max(1, this.scrollView.viewportHeight || this.lastBodyHeight);
  }

  private scrollBy(lines: number): void {
    if (this.scrollView.viewportHeight > 0) this.scrollView.scrollBy(lines);
  }

  private scrollToStart(): void {
    if (this.scrollView.viewportHeight > 0) this.scrollView.scrollToStart();
  }

  /** Route wheel events to the transcript viewport when one is currently laid out. */
  private handleWheel(data: string): boolean {
    const event = this.parseWheel(data);
    if (event === undefined) return false;
    if (this.scrollRect !== undefined && this.scrollView.viewportHeight > 0) {
      this.scrollView.scrollBy(event.direction);
    }
    this.opts.tui?.requestRender();
    return true;
  }

  private parseWheel(data: string): { direction: number; x: number; y: number } | undefined {
    const sgr = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(data);
    if (sgr !== null) {
      const button = Number.parseInt(sgr[1]!, 10);
      if ((button & 64) === 0) return undefined;
      const direction = button & 3;
      if (direction !== 0 && direction !== 1) return undefined;
      return {
        direction: direction === 0 ? -1 : 1,
        x: Number.parseInt(sgr[2]!, 10) - 1,
        y: Number.parseInt(sgr[3]!, 10) - 1,
      };
    }
    if (data.length === 6 && data.startsWith("\x1b[M")) {
      const button = data.charCodeAt(3) - 32;
      if ((button & 64) === 0) return undefined;
      const direction = button & 3;
      if (direction !== 0 && direction !== 1) return undefined;
      return {
        direction: direction === 0 ? -1 : 1,
        x: data.charCodeAt(4) - 33,
        y: data.charCodeAt(5) - 33,
      };
    }
    return undefined;
  }

  private transcriptLines(width: number): string[] {
    const messages = this.opts.source.messages;
    const visible: Array<{ message: ViewerMessage; index: number }> = [];
    for (let i = 0; i < messages.length; i++) {
      const raw = messages[i] as unknown;
      if (raw === null || typeof raw !== "object") continue;
      const record = raw as UnknownRecord;
      if (record.role === "custom" && record.display === false) continue;
      visible.push({ message: raw as ViewerMessage, index: i });
    }
    const tailIndex = visible.length > 0 ? visible[visible.length - 1]!.index : -1;

    // Pair toolResult messages with toolCall blocks by id up-front so result
    // arrival/removal invalidates the owning assistant render.
    const callIds = new Set<string>();
    for (const { message } of visible) {
      const record = message as unknown as UnknownRecord;
      if (record.role !== "assistant") continue;
      for (const block of this.blocks(record.content)) {
        if (this.string(block.type) !== "toolCall") continue;
        const id = this.string(block.id) ?? this.string(block.toolCallId);
        if (id !== undefined) callIds.add(id);
      }
    }
    const results = new Map<string, ToolResultInfo>();
    const consumedResults = new Set<number>();
    for (const { message, index } of visible) {
      const record = message as unknown as UnknownRecord;
      if (record.role !== "toolResult") continue;
      const id = this.string(record.toolCallId);
      if (id === undefined || !callIds.has(id)) continue;
      consumedResults.add(index);
      if (!results.has(id)) {
        results.set(id, { record, index, isError: record.isError === true });
      }
    }

    const out: string[] = [];
    for (const { message, index } of visible) {
      if (consumedResults.has(index)) continue;
      const record = message as unknown as UnknownRecord;
      const deps = this.resultDependencies(record, results);
      // Backends may mutate the last visible message while streaming — never
      // cache it, or any cached assistant message paired with that live
      // tool result.
      const isLive = index === tailIndex || this.dependsOnLiveResult(deps, results, tailIndex);
      const lines = isLive
        ? this.renderMessage(message, width, results)
        : this.cachedLines(message, width, deps, results);
      out.push(...lines);
    }
    return out;
  }

  private resultDependencies(
    record: UnknownRecord,
    results: Map<string, ToolResultInfo>,
  ): readonly ResultCacheDependency[] {
    if (record.role !== "assistant") return NO_RESULT_DEPS;
    let deps: ResultCacheDependency[] | undefined;
    for (const block of this.blocks(record.content)) {
      if (this.string(block.type) !== "toolCall") continue;
      const id = this.string(block.id) ?? this.string(block.toolCallId);
      if (id === undefined) continue;
      const result = results.get(id);
      deps ??= [];
      deps.push({
        id,
        record: result?.record,
        isError: result?.isError === true,
      });
    }
    return deps ?? NO_RESULT_DEPS;
  }

  private dependsOnLiveResult(
    deps: readonly ResultCacheDependency[],
    results: Map<string, ToolResultInfo>,
    tailIndex: number,
  ): boolean {
    for (const dep of deps) {
      if (results.get(dep.id)?.index === tailIndex) return true;
    }
    return false;
  }

  private sameResultDeps(
    a: readonly ResultCacheDependency[],
    b: readonly ResultCacheDependency[],
  ): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const left = a[i]!;
      const right = b[i]!;
      if (left.id !== right.id || left.record !== right.record || left.isError !== right.isError) {
        return false;
      }
    }
    return true;
  }

  private cachedLines(
    message: ViewerMessage,
    width: number,
    deps: readonly ResultCacheDependency[],
    results: Map<string, ToolResultInfo>,
  ): string[] {
    const hit = this.cache.get(message);
    if (hit !== undefined && hit.width === width && this.sameResultDeps(hit.deps, deps)) {
      return hit.lines;
    }
    const lines = this.renderMessage(message, width, results);
    this.cache.set(message, { width, deps, lines });
    return lines;
  }

  private renderMessage(
    message: ViewerMessage,
    width: number,
    results: Map<string, ToolResultInfo>,
  ): string[] {
    const record = message as unknown as UnknownRecord;
    const role = typeof record.role === "string" ? record.role : "unknown";
    if (role === "user") return this.renderUser(record, width);
    if (role === "toolResult") return this.renderStandaloneToolResult(record, width);
    if (role === "assistant") return this.renderAssistant(record, width, results);
    if (role === "compactionSummary") {
      return this.renderSummaryBlock("compaction", record.summary ?? record.content, width);
    }
    if (role === "branchSummary") {
      return this.renderSummaryBlock("branch summary", record.summary ?? record.content, width);
    }
    if (role === "bashExecution") return this.renderBashExecution(record, width);
    if (role === "custom") {
      const label = this.string(record.customType) ?? "custom";
      return this.renderSummaryBlock(label, record.content, width);
    }
    return this.renderSummaryBlock(role, record.content ?? record.summary ?? record.output ?? message, width);
  }

  private renderUser(record: UnknownRecord, width: number): string[] {
    const markdown = this.userMarkdown(record.content);
    const text = markdown.trim() === "" ? "(empty user message)" : markdown;
    const theme = this.opts.theme;
    return Array.from(new Markdown(
      text,
      1,
      1,
      this.mdTheme,
      {
        color: (content) => theme.fg("userMessageText", content),
        bgColor: (content) => theme.bg("userMessageBg", content),
      },
      {
        preserveOrderedListMarkers: true,
        preserveBackslashEscapes: true,
      },
    ).render(width));
  }

  private userMarkdown(content: unknown): string {
    if (typeof content === "string") return sanitizeMarkdownText(content);
    const parts: string[] = [];
    for (const block of this.blocks(content)) {
      const type = this.string(block.type) ?? "unknown";
      if (type === "text") {
        const text = this.string(block.text);
        if (text !== undefined) parts.push(sanitizeMarkdownText(text));
      } else if (type === "thinking") {
        const thinking = this.string(block.thinking);
        if (thinking !== undefined && thinking.trim() !== "") parts.push(sanitizeMarkdownText(thinking));
      } else if (type === "image") {
        parts.push(`[image ${sanitizeSingleLine(this.string(block.mimeType) ?? "unknown type")}]`);
      } else {
        parts.push(`[unsupported ${sanitizeSingleLine(type)} content]`);
      }
    }
    return parts.join("\n");
  }

  private renderAssistant(
    record: UnknownRecord,
    width: number,
    results: Map<string, ToolResultInfo>,
  ): string[] {
    const theme = this.opts.theme;
    const container = new Container();
    let hasVisible = false;
    const add = (component: Component): void => {
      container.addChild(new Spacer(1));
      container.addChild(component);
      hasVisible = true;
    };

    for (const block of this.blocks(record.content)) {
      const type = this.string(block.type) ?? "unknown";
      if (type === "text") {
        const text = sanitizeMarkdownText(this.string(block.text) ?? "").trim();
        if (text !== "") add(new Markdown(text, 1, 0, this.mdTheme));
      } else if (type === "thinking") {
        const thinking = this.string(block.thinking);
        if (thinking !== undefined && thinking.trim() !== "") {
          add(new Text(theme.italic(theme.fg("thinkingText", "Thinking...")), 1, 0));
        }
      } else if (type === "toolCall") {
        const id = this.string(block.id) ?? this.string(block.toolCallId);
        const result = id === undefined ? undefined : results.get(id);
        add(this.buildToolCallBox(block, result));
      } else if (type === "image") {
        add(new Text(
          theme.fg("dim", `[image ${sanitizeSingleLine(this.string(block.mimeType) ?? "unknown type")}]`),
          1,
          0,
        ));
      } else {
        add(new Text(
          theme.fg("dim", `[unsupported assistant content: ${sanitizeSingleLine(type)}]`),
          1,
          0,
        ));
      }
    }

    const stopReason = this.string(record.stopReason);
    if (stopReason === "error") {
      const message = sanitizeSingleLine(this.string(record.errorMessage) ?? "unknown error");
      add(new Text(theme.fg("error", `error: ${message}`), 1, 0));
    } else if (stopReason === "aborted") {
      const rawDetail = this.string(record.errorMessage);
      const detail = rawDetail !== undefined && rawDetail.trim() !== "" && rawDetail.trim() !== "Request was aborted"
        ? sanitizeSingleLine(rawDetail)
        : "";
      add(new Text(theme.fg("warning", detail === "" ? "aborted" : `aborted: ${detail}`), 1, 0));
    } else if (!hasVisible) {
      add(new Text(theme.fg("dim", "(empty assistant message)"), 1, 0));
    }
    return Array.from(container.render(width));
  }

  private buildToolCallBox(block: UnknownRecord, result: ToolResultInfo | undefined): Component {
    const theme = this.opts.theme;
    const name = sanitizeSingleLine(
      this.string(block.name)
        ?? this.string(block.toolName)
        ?? this.string(result?.record.toolName)
        ?? "unknown tool",
    );
    const argsSummary = this.formatToolArgs(block.arguments);
    const isError = result?.isError === true;
    const bgKey = result === undefined ? "toolPendingBg" : isError ? "toolErrorBg" : "toolSuccessBg";
    const box = new Box(1, 1, (text) => theme.bg(bgKey, text));
    let header = theme.fg("toolTitle", theme.bold(name));
    if (argsSummary !== "") header += ` ${theme.fg("muted", argsSummary)}`;
    box.addChild(new Text(header, 0, 0));
    if (result === undefined) {
      box.addChild(new Text(theme.fg("muted", "… running"), 0, 0));
    } else {
      this.appendToolOutput(box, this.toolResultOutput(result.record), isError);
    }
    return box;
  }

  private renderStandaloneToolResult(record: UnknownRecord, width: number): string[] {
    const theme = this.opts.theme;
    const name = sanitizeSingleLine(this.string(record.toolName) ?? "tool result");
    const isError = record.isError === true;
    const box = new Box(1, 1, (text) => theme.bg(isError ? "toolErrorBg" : "toolSuccessBg", text));
    box.addChild(new Text(theme.fg("toolTitle", theme.bold(name)), 0, 0));
    this.appendToolOutput(box, this.toolResultOutput(record), isError);
    return Array.from(box.render(width));
  }

  private appendToolOutput(box: Box, output: string, isError: boolean): void {
    const theme = this.opts.theme;
    if (output.trim() === "") {
      box.addChild(new Text(theme.fg("muted", "(no output)"), 0, 0));
      return;
    }
    const color = isError
      ? (text: string) => theme.fg("error", text)
      : (text: string) => theme.fg("toolOutput", text);
    box.addChild(new OutputPreview(
      output,
      color,
      (text) => theme.fg("muted", text),
      TOOL_OUTPUT_PREVIEW_LINES,
    ));
  }

  private renderBashExecution(record: UnknownRecord, width: number): string[] {
    const theme = this.opts.theme;
    const command = sanitizeSingleLine(this.string(record.command) ?? "(unknown command)");
    const output = this.outputTextFromUnknown(record.output);
    const container = new Container();
    container.addChild(new Spacer(1));
    const box = new Box(1, 0);
    box.addChild(new Text(theme.fg("bashMode", theme.bold(`$ ${command}`)), 0, 0));
    if (output.trim() === "") {
      box.addChild(new Text(theme.fg("muted", "(no output)"), 0, 0));
    } else {
      box.addChild(new OutputPreview(
        output,
        (text) => theme.fg("muted", text),
        (text) => theme.fg("muted", text),
        BASH_OUTPUT_PREVIEW_LINES,
      ));
    }
    container.addChild(box);
    return Array.from(container.render(width));
  }

  private renderSummaryBlock(label: string, value: unknown, width: number): string[] {
    const theme = this.opts.theme;
    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    const safeLabel = sanitizeSingleLine(label);
    box.addChild(new Text(
      theme.fg("customMessageLabel", theme.bold(`[${safeLabel}]`)),
      0,
      0,
    ));
    const text = this.markdownTextFromUnknown(value);
    if (text.trim() !== "") {
      box.addChild(new Spacer(1));
      box.addChild(new Markdown(
        text,
        0,
        0,
        this.mdTheme,
        { color: (content) => theme.fg("customMessageText", content) },
      ));
    }
    return Array.from(box.render(width));
  }

  private formatToolArgs(args: unknown): string {
    if (args === null || args === undefined) return "";
    let entries: Array<[string, unknown]>;
    if (typeof args === "object" && !Array.isArray(args)) {
      entries = Object.entries(args as Record<string, unknown>);
    } else {
      entries = [["args", args]];
    }
    if (entries.length === 0) return "";
    const maxValueChars = TOOL_ARG_SUMMARY_CHARS - 3;
    const pairs = entries.map(([key, value]) => {
      const safeKey = sanitizeSingleLine(key);
      const safeValue = typeof value === "string"
        ? previewSanitizedValue(value, maxValueChars)
        : this.stringifyForDisplay(value, maxValueChars);
      return `${safeKey}=${safeValue}`;
    });
    let summary = pairs.join(" ");
    if (summary.length > TOOL_ARG_SUMMARY_CHARS) {
      summary = `${summary.slice(0, TOOL_ARG_SUMMARY_CHARS - 3)}...`;
    }
    return summary;
  }

  private stringifyForDisplay(value: unknown, maxChars?: number): string {
    const format = (text: string): string =>
      maxChars === undefined ? sanitizeSingleLine(text) : previewSanitizedValue(text, maxChars);
    try {
      const json = JSON.stringify(value, (_key, item) => {
        if (typeof item === "string") return format(item);
        if (typeof item === "bigint") return item.toString();
        return item;
      });
      if (json !== undefined) return format(json);
    } catch {
      // Fall through to String for circular/unsupported values.
    }
    try {
      return format(String(value));
    } catch {
      return "unknown";
    }
  }

  private toolResultOutput(record: UnknownRecord): string {
    const content = record.content;
    if (typeof content === "string") return sanitizeToolOutput(content);
    const parts: string[] = [];
    for (const block of this.blocks(content)) {
      const type = this.string(block.type) ?? "unknown";
      if (type === "text") {
        const text = this.string(block.text);
        if (text !== undefined) parts.push(sanitizeToolOutput(text));
      } else if (type === "image") {
        parts.push(`[image ${sanitizeSingleLine(this.string(block.mimeType) ?? "unknown type")}]`);
      } else {
        parts.push(`[unsupported ${sanitizeSingleLine(type)} content]`);
      }
    }
    return parts.join("\n");
  }

  private outputTextFromUnknown(value: unknown): string {
    if (typeof value === "string") return sanitizeToolOutput(value);
    const parts: string[] = [];
    for (const block of this.blocks(value)) {
      const type = this.string(block.type) ?? "unknown";
      if (type === "text") {
        const text = this.string(block.text);
        if (text !== undefined) parts.push(sanitizeToolOutput(text));
      } else if (type === "image") {
        parts.push(`[image ${sanitizeSingleLine(this.string(block.mimeType) ?? "unknown type")}]`);
      } else {
        parts.push(`[unsupported ${sanitizeSingleLine(type)} content]`);
      }
    }
    return parts.join("\n");
  }

  private markdownTextFromUnknown(value: unknown): string {
    if (typeof value === "string") return sanitizeMarkdownText(value);
    if (Array.isArray(value)) {
      const parts: string[] = [];
      for (const block of this.blocks(value)) {
        const type = this.string(block.type) ?? "unknown";
        if (type === "text") {
          const text = this.string(block.text);
          if (text !== undefined) parts.push(sanitizeMarkdownText(text));
        } else if (type === "thinking") {
          const thinking = this.string(block.thinking);
          if (thinking !== undefined) parts.push(sanitizeMarkdownText(thinking));
        } else if (type === "image") {
          parts.push(`[image ${sanitizeSingleLine(this.string(block.mimeType) ?? "unknown type")}]`);
        } else {
          parts.push(`[unsupported ${sanitizeSingleLine(type)} content]`);
        }
      }
      return parts.join("\n");
    }
    if (value === undefined || value === null) return "";
    return sanitizeMarkdownText(this.stringifyForDisplay(value));
  }

  private blocks(content: unknown): UnknownRecord[] {
    if (typeof content === "string") return [{ type: "text", text: content }];
    if (!Array.isArray(content)) return [];
    return content.filter((block): block is UnknownRecord =>
      block !== null && typeof block === "object",
    );
  }

  private string(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
  }
}
