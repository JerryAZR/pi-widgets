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
  Input,
  Key,
  Markdown,
  ScrollView,
  Spacer,
  Text,
  VStack,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type KeybindingsManager,
  type MarkdownTheme,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
  getScrollViewsAt,
  renderLayoutFrame,
  type LayoutFrame,
} from "@earendil-works/pi-tui/dist/layout.js";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { padLineToWidth } from "./box-frame.js";
import { markdownThemeFromTheme } from "./markdown.js";
import {
  sanitizeMarkdownText,
  sanitizeSingleLine,
  sanitizeToolOutput,
} from "./sanitize.js";
import type { LiveSessionSource, ViewerMessage } from "./types.js";

const HINT_SEPARATOR = " · ";
const DEFAULT_BODY_LINES = 30;
const TOOL_ARG_SUMMARY_CHARS = 100;
const TOOL_OUTPUT_PREVIEW_LINES = 7;
const BASH_OUTPUT_PREVIEW_LINES = 6;

type UnknownRecord = Record<string, unknown>;

interface ToolResultInfo {
  record: UnknownRecord;
  output: string;
}

interface CachedRender {
  width: number;
  contextKey: string;
  lines: string[];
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
  /** Secondary metadata such as task and cwd. Re-evaluated every render. */
  subtitle?: () => string;
  /** Dynamic activity shown beside the title. Re-evaluated every render. */
  status?: () => string;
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
  private layoutFrame: LayoutFrame | undefined;
  private readonly input: Input | undefined;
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
      const input = new Input({ prompt: " > " });
      input.onSubmit = (value) => this.submit(value);
      input.onEscape = () => this.opts.done();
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
    if (this.isKey(data, "tui.select.up", Key.up)) this.scrollBy(-1);
    else if (this.isKey(data, "tui.select.down", Key.down)) this.scrollBy(1);
    else if (this.isKey(data, "tui.select.pageUp", Key.pageUp)) this.scrollBy(-this.pageLines());
    else if (this.isKey(data, "tui.select.pageDown", Key.pageDown)) this.scrollBy(this.pageLines());
    else if (matchesKey(data, Key.home)) {
      if (this.input?.focused) this.input.handleInput(data);
      else this.scrollToStart();
    } else if (matchesKey(data, Key.end)) {
      if (this.input?.focused) this.input.handleInput(data);
      else this.scrollView.scrollToEnd();
    }
    else if (matchesKey(data, Key.ctrl("x"))) {
      if (this.opts.onStop !== undefined) this.stop();
    } else this.input?.handleInput(data);
  }

  render(width: number): string[] {
    if (width <= 0) return [];
    const height = this.viewportHeight();
    if (height === 1) {
      this.layoutFrame = undefined;
      return [this.fitLine(this.hints(width), width)];
    }
    if (height === 2) {
      this.layoutFrame = undefined;
      return [
        this.fitLine(this.titleLine(width), width),
        this.fitLine(this.hints(width), width),
      ];
    }
    return this.renderViewport(width, height);
  }

  invalidate(): void {
    this.cache = new WeakMap();
    this.transcript.invalidate();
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
    // Headless compatibility: transcript rows + the borderless chrome rows.
    const chrome = 4 + (this.input === undefined ? 0 : 2) + (this.opts.subtitle === undefined ? 0 : 1);
    return (this.opts.maxBodyLines ?? DEFAULT_BODY_LINES) + chrome;
  }

  /** Build exactly terminal.rows borderless viewport rows. */
  private renderViewport(width: number, height: number): string[] {
    const input = this.input;
    const hasComposer = input !== undefined;
    const required = 1 + 1 + (hasComposer ? 1 : 0); // title, hints, composer input
    if (height <= 0) {
      this.layoutFrame = undefined;
      return [];
    }
    if (height < required) {
      this.layoutFrame = undefined;
      if (height === 1) return [this.fitLine(this.hints(width), width)];
      return [this.titleLine(width), this.hints(width)]
        .slice(0, height)
        .map((line) => this.fitLine(line, width));
    }

    let fixed = required;
    const withFeedback = height > fixed;
    if (withFeedback) fixed++;
    const withCaption = hasComposer && height > fixed;
    if (withCaption) fixed++;
    const withSubtitle = this.opts.subtitle !== undefined && height > fixed;
    if (withSubtitle) fixed++;
    const withSpacer = height > fixed;
    if (withSpacer) fixed++;
    this.lastBodyHeight = Math.max(1, height - fixed);

    const line = (render: (lineWidth: number) => string): Component => ({
      render: (lineWidth: number) => [render(lineWidth)],
      invalidate: () => {},
    });
    const title = line((lineWidth) => this.titleLine(lineWidth));
    const subtitle = line((lineWidth) =>
      this.prefixOne(
        this.opts.theme.fg("muted", sanitizeSingleLine(this.opts.subtitle?.() ?? "")),
        lineWidth,
      ),
    );
    const spacer = line(() => "");
    const caption = line((lineWidth) =>
      this.prefixOne(this.opts.theme.fg("dim", "message"), lineWidth),
    );
    const feedback = line((lineWidth) => this.feedbackLine(lineWidth));
    const hints = line((lineWidth) => this.hints(lineWidth));
    const entries: ConstructorParameters<typeof VStack>[0] = [
      { component: title, basis: 1 },
    ];
    if (withSubtitle) entries.push({ component: subtitle, basis: 1 });
    if (withSpacer) entries.push({ component: spacer, basis: 1 });
    entries.push({ component: this.scrollView, basis: 0, grow: 1, shrink: 1, minSize: 0 });
    if (withCaption) entries.push({ component: caption, basis: 1 });
    if (input !== undefined) entries.push({ component: input, basis: 1 });
    if (withFeedback) entries.push({ component: feedback, basis: 1 });
    entries.push({ component: hints, basis: 1 });

    const root = new VStack(entries);
    this.layoutFrame = renderLayoutFrame(root, width, height, () => this.opts.tui?.requestRender());
    return this.layoutFrame.lines.map((rendered) => this.fitLine(rendered, width));
  }

  private fitLine(line: string, width: number): string {
    return padLineToWidth(truncateToWidth(line, width), width);
  }

  /** One-space left padding shared by header/subtitle/caption/feedback/hints. */
  private prefixOne(line: string, width: number): string {
    if (width <= 0) return "";
    if (width === 1) return " ";
    return " " + truncateToWidth(line, width - 1);
  }

  private titleLine(width: number): string {
    const theme = this.opts.theme;
    let title = theme.fg("accent", theme.bold(sanitizeSingleLine(this.opts.title)));
    const rawStatus = this.opts.status?.();
    const status = rawStatus === undefined ? "" : sanitizeSingleLine(rawStatus).trim();
    if (status) title += theme.fg("muted", ` — ${status}`);
    return this.prefixOne(title, width);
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
    if (this.input !== undefined) pairs.push(["enter", "send"]);
    if (this.opts.onStop !== undefined) pairs.push(["ctrl+x", "stop"]);
    pairs.push(["esc", "close"]);
    const text = pairs
      .map(([key, desc]) => theme.fg("dim", key) + theme.fg("muted", ` ${desc}`))
      .join(theme.fg("muted", HINT_SEPARATOR));
    return this.prefixOne(text, width);
  }

  private submit(value: string): void {
    const message = value.trim();
    if (message === "") return;
    const callback = this.sendCallback();
    if (callback === undefined) return;
    this.input?.setValue("");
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

  /** Route wheel input with the same public layout hit-testing used by pi-tui.
   * The borderless full-viewport layout origin is terminal (0, 0).
   */
  private handleWheel(data: string): boolean {
    const event = this.parseWheel(data);
    if (event === undefined) return false;
    const frame = this.layoutFrame;
    if (frame !== undefined && this.scrollView.viewportHeight > 0) {
      let remaining = event.direction;
      const seen = new Set<ScrollView>();
      for (const scrollView of getScrollViewsAt(frame, event.x, event.y)) {
        seen.add(scrollView);
        remaining = scrollView.scrollBy(remaining);
        if (remaining === 0 || scrollView.overscroll === "contain") break;
      }
      if (remaining !== 0 && !seen.has(this.scrollView)) this.scrollView.scrollBy(remaining);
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
        results.set(id, { record, output: this.toolResultOutput(record) });
      }
    }

    const out: string[] = [];
    for (const { message, index } of visible) {
      if (consumedResults.has(index)) continue;
      const record = message as unknown as UnknownRecord;
      const contextKey = this.resultContextKey(record, results);
      // Backends may mutate the last visible message while streaming — never cache it.
      const lines = index === tailIndex
        ? this.renderMessage(message, width, results)
        : this.cachedLines(message, width, contextKey, results);
      out.push(...lines);
    }
    return out;
  }

  private resultContextKey(
    record: UnknownRecord,
    results: Map<string, ToolResultInfo>,
  ): string {
    if (record.role !== "assistant") return "";
    const parts: string[] = [];
    for (const block of this.blocks(record.content)) {
      if (this.string(block.type) !== "toolCall") continue;
      const id = this.string(block.id) ?? this.string(block.toolCallId);
      if (id === undefined) continue;
      const result = results.get(id);
      if (result === undefined) {
        parts.push(`${id}:pending`);
      } else {
        parts.push(`${id}:${result.record.isError === true ? "error" : "ok"}:${result.output}`);
      }
    }
    return parts.join("\u0000");
  }

  private cachedLines(
    message: ViewerMessage,
    width: number,
    contextKey: string,
    results: Map<string, ToolResultInfo>,
  ): string[] {
    const hit = this.cache.get(message);
    if (hit !== undefined && hit.width === width && hit.contextKey === contextKey) return hit.lines;
    const lines = this.renderMessage(message, width, results);
    this.cache.set(message, { width, contextKey, lines });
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
    const isError = result?.record.isError === true;
    const bgKey = result === undefined ? "toolPendingBg" : isError ? "toolErrorBg" : "toolSuccessBg";
    const box = new Box(1, 1, (text) => theme.bg(bgKey, text));
    let header = theme.fg("toolTitle", theme.bold(name));
    if (argsSummary !== "") header += ` ${theme.fg("muted", argsSummary)}`;
    box.addChild(new Text(header, 0, 0));
    if (result === undefined) {
      box.addChild(new Text(theme.fg("muted", "… running"), 0, 0));
    } else {
      this.appendToolOutput(box, result.output, isError);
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
    box.addChild(new Spacer(1));
    const text = this.markdownTextFromUnknown(value);
    if (text.trim() !== "") {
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
    const pairs = entries.map(([key, value]) => {
      const safeKey = sanitizeSingleLine(key);
      const safeValue = typeof value === "string"
        ? sanitizeSingleLine(value)
        : this.stringifyForDisplay(value);
      return `${safeKey}=${safeValue}`;
    });
    let summary = pairs.join(" ");
    if (summary.length > TOOL_ARG_SUMMARY_CHARS) {
      summary = `${summary.slice(0, TOOL_ARG_SUMMARY_CHARS - 3)}...`;
    }
    return summary;
  }

  private stringifyForDisplay(value: unknown): string {
    try {
      const json = JSON.stringify(value, (_key, item) => {
        if (typeof item === "string") return sanitizeSingleLine(item);
        if (typeof item === "bigint") return item.toString();
        return item;
      });
      if (json !== undefined) return sanitizeSingleLine(json);
    } catch {
      // Fall through to String for circular/unsupported values.
    }
    try {
      return sanitizeSingleLine(String(value));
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
