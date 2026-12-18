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
  Input,
  Key,
  Markdown,
  ScrollView,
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
import { BoxFrame, padLineToWidth } from "./box-frame.js";
import { markdownThemeFromTheme } from "./markdown.js";
import type { LiveSessionSource, ViewerMessage } from "./types.js";

const HINT_SEPARATOR = " · ";
const DEFAULT_BODY_LINES = 30;

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ⏎ ");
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

type UnknownRecord = Record<string, unknown>;

export class SessionViewer implements Component {
  private readonly opts: SessionViewerOptions;
  private readonly box: BoxFrame;
  private readonly body: Component;
  private readonly transcript: Component;
  private readonly scrollView: ScrollView;
  private layoutFrame: LayoutFrame | undefined;
  private readonly input: Input | undefined;
  private mdTheme: MarkdownTheme;
  private readonly unsubscribe: () => void;
  private cache = new WeakMap<ViewerMessage, { width: number; lines: string[] }>();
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
    this.body = {
      render: (width: number) => this.renderInner(width),
      invalidate: () => {
        this.cache = new WeakMap();
      },
    };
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
    this.box = new BoxFrame({ theme: opts.theme, content: this.body });
    if (this.sendCallback() !== undefined) {
      const input = new Input();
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
    this.box.setTheme(theme);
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
    const height = this.viewportHeight();
    if (height === 1) {
      this.layoutFrame = undefined;
      return [padLineToWidth(truncateToWidth(this.hints(width), width), width)];
    }
    if (height === 2) {
      this.layoutFrame = undefined;
      return [
        padLineToWidth(this.titleLine(width), width),
        padLineToWidth(truncateToWidth(this.hints(width), width), width),
      ];
    }
    return this.box.render(width);
  }

  invalidate(): void {
    this.cache = new WeakMap();
    this.box.invalidate();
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
    // Headless compatibility: body + box + the exact inner chrome rows.
    const chrome = 6 + (this.input === undefined ? 0 : 2) + (this.opts.subtitle === undefined ? 0 : 1);
    return (this.opts.maxBodyLines ?? DEFAULT_BODY_LINES) + chrome;
  }

  /** Build exactly terminal.rows - 2 inner rows; BoxFrame supplies the other two. */
  private renderInner(width: number): string[] {
    const innerHeight = Math.max(0, this.viewportHeight() - 2);
    const input = this.input;
    const hasComposer = input !== undefined;
    const required = 1 + 1 + (hasComposer ? 1 : 0); // title, hints, composer input
    if (innerHeight < required) {
      this.layoutFrame = undefined;
      if (innerHeight <= 0) return [];
      if (innerHeight === 1) return [this.hints(width)];
      return [this.titleLine(width), this.hints(width)].slice(0, innerHeight);
    }

    let fixed = required;
    const withFeedback = innerHeight > fixed;
    if (withFeedback) fixed++;
    const withCaption = hasComposer && innerHeight > fixed;
    if (withCaption) fixed++;
    const withSubtitle = this.opts.subtitle !== undefined && innerHeight > fixed;
    if (withSubtitle) fixed++;
    const withSpacer = innerHeight > fixed;
    if (withSpacer) fixed++;
    this.lastBodyHeight = Math.max(1, innerHeight - fixed);

    const line = (render: (width: number) => string): Component => ({
      render: (lineWidth: number) => [render(lineWidth)],
      invalidate: () => {},
    });
    const title = line((lineWidth) => this.titleLine(lineWidth));
    const subtitle = line((lineWidth) => truncateToWidth(
      this.opts.theme.fg("muted", singleLine(this.opts.subtitle?.() ?? "")),
      lineWidth,
    ));
    const spacer = line(() => "");
    const caption = line(() => this.opts.theme.fg("dim", "message"));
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
    this.layoutFrame = renderLayoutFrame(root, width, innerHeight, () => this.opts.tui?.requestRender());
    return this.layoutFrame.lines.map((rendered) => padLineToWidth(rendered, width));
  }

  private titleLine(width: number): string {
    const theme = this.opts.theme;
    let title = theme.fg("accent", theme.bold(singleLine(this.opts.title)));
    const status = this.opts.status?.().trim();
    if (status) title += theme.fg("muted", ` — ${singleLine(status)}`);
    return truncateToWidth(title, width);
  }

  private feedbackLine(width: number): string {
    const theme = this.opts.theme;
    if (this.errorMessage !== undefined) return truncateToWidth(theme.fg("error", `error: ${singleLine(this.errorMessage)}`), width);
    const pending = this.pendingSends + this.pendingStops;
    const text = pending > 0 ? `${pending} operation${pending === 1 ? "" : "s"} pending` : "";
    return truncateToWidth(theme.fg("dim", text), width);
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
    return truncateToWidth(
      pairs.map(([key, desc]) => theme.fg("dim", key) + theme.fg("muted", ` ${desc}`)).join(theme.fg("muted", HINT_SEPARATOR)),
      width,
    );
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
   * The full-viewport BoxFrame places its inner layout at terminal (2, 1).
   */
  private handleWheel(data: string): boolean {
    const event = this.parseWheel(data);
    if (event === undefined) return false;
    const frame = this.layoutFrame;
    if (frame !== undefined && this.scrollView.viewportHeight > 0) {
      let remaining = event.direction;
      const seen = new Set<ScrollView>();
      for (const scrollView of getScrollViewsAt(frame, event.x - 2, event.y - 1)) {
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
    const out: string[] = [];
    let tailIndex = -1;
    for (let i = 0; i < messages.length; i++) {
      const raw = messages[i] as unknown;
      if (raw === null || typeof raw !== "object") continue;
      const record = raw as UnknownRecord;
      if (!(record.role === "custom" && record.display === false)) tailIndex = i;
    }
    for (let i = 0; i < messages.length; i++) {
      const raw = messages[i] as unknown;
      if (raw === null || typeof raw !== "object") continue;
      const record = raw as UnknownRecord;
      if (record.role === "custom" && record.display === false) continue;
      // Backends may mutate the last visible message while streaming — never cache it.
      const message = raw as ViewerMessage;
      const lines = i === tailIndex ? this.renderMessage(message, width) : this.cachedLines(message, width);
      out.push(...lines, "");
    }
    if (out.length > 0) out.pop();
    return out;
  }

  private cachedLines(message: ViewerMessage, width: number): string[] {
    const hit = this.cache.get(message);
    if (hit !== undefined && hit.width === width) return hit.lines;
    const lines = this.renderMessage(message, width);
    this.cache.set(message, { width, lines });
    return lines;
  }

  private renderMessage(message: ViewerMessage, width: number): string[] {
    const record = message as unknown as UnknownRecord;
    const role = typeof record.role === "string" ? record.role : "unknown";
    if (role === "user") return this.renderUser(record.content, width);
    if (role === "toolResult") return this.renderToolResult(record, width);
    if (role === "assistant") return this.renderAssistant(record, width);
    if (role === "compactionSummary" || role === "branchSummary") {
      return this.renderSummary(role === "compactionSummary" ? "compaction" : "branch summary", record.summary, width);
    }
    if (role === "bashExecution") {
      const command = singleLine(this.string(record.command) ?? "(unknown command)");
      const output = this.contentText(record.output).join("\n") || "(no output)";
      return [
        truncateToWidth(this.opts.theme.fg("accent", `! ${command}`), width),
        truncateToWidth(this.opts.theme.fg("dim", output.split("\n")[0] ?? ""), width),
      ];
    }
    if (role === "custom") {
      const label = singleLine(this.string(record.customType) ?? "custom");
      return this.renderSummary(label, record.content, width);
    }
    return this.renderSummary(singleLine(role), record.content ?? record.summary ?? record.output ?? message, width);
  }

  private renderUser(content: unknown, width: number): string[] {
    const parts = this.contentText(content);
    const text = parts.length > 0 ? parts.join("\n") : "(empty user message)";
    const lines: string[] = [];
    for (const [index, line] of wrapTextWithAnsi(text, Math.max(1, width - 2)).entries()) {
      const prefix = index === 0 ? this.opts.theme.fg("dim", "> ") : "  ";
      lines.push(truncateToWidth(prefix + this.opts.theme.fg("userMessageText", line), width));
    }
    return lines;
  }

  private renderToolResult(message: UnknownRecord, width: number): string[] {
    const parts = this.contentText(message.content);
    const firstLine = parts.join("\n").split("\n").find((line) => line.trim() !== "") ?? "(no output)";
    const glyph = this.opts.theme.fg("dim", "⎿ ");
    const body = message.isError === true ? this.opts.theme.fg("error", firstLine) : this.opts.theme.fg("dim", firstLine);
    return [truncateToWidth(glyph + body, width)];
  }

  private renderAssistant(message: UnknownRecord, width: number): string[] {
    const lines: string[] = [];
    for (const block of this.blocks(message.content)) {
      const type = this.string(block.type) ?? "unknown";
      if (type === "thinking") {
        lines.push(this.opts.theme.fg("dim", "· thinking"));
      } else if (type === "toolCall") {
        const name = this.string(block.name) ?? this.string(block.toolName) ?? "unknown tool";
        const args = block.arguments;
        const argText = args !== null && typeof args === "object" && !Array.isArray(args)
          ? Object.entries(args).map(([key, value]) => `${key}=${singleLine(typeof value === "string" ? value : this.safeStringify(value))}`).join(" ")
          : "";
        const head = this.opts.theme.fg("toolTitle", `▸ ${name}`);
        lines.push(truncateToWidth(head + (argText === "" ? "" : ` ${this.opts.theme.fg("dim", argText)}`), width));
      } else if (type === "text") {
        lines.push(...new Markdown(this.string(block.text) ?? "", 0, 0, this.mdTheme).render(width));
      } else if (type === "image") {
        lines.push(this.opts.theme.fg("dim", `[image ${this.string(block.mimeType) ?? "unknown type"}]`));
      } else {
        lines.push(this.opts.theme.fg("dim", `[unsupported assistant content: ${type}]`));
      }
    }
    if (message.stopReason === "error") {
      lines.push(this.opts.theme.fg("error", `error: ${singleLine(this.string(message.errorMessage) ?? "unknown error")}`));
    } else if (message.stopReason === "aborted") {
      lines.push(this.opts.theme.fg("warning", "· aborted"));
    } else if (lines.length === 0) {
      lines.push(this.opts.theme.fg("dim", "(empty assistant message)"));
    }
    return lines;
  }

  private renderSummary(label: string, value: unknown, width: number): string[] {
    const text = this.contentText(value).join("\n") || this.safeStringify(value);
    const lines = [this.opts.theme.fg("accent", `[${label}]`)];
    for (const line of wrapTextWithAnsi(text, width)) lines.push(truncateToWidth(line, width));
    return lines;
  }

  private blocks(content: unknown): UnknownRecord[] {
    if (typeof content === "string") return [{ type: "text", text: content }];
    if (!Array.isArray(content)) return [];
    return content.filter((block): block is UnknownRecord => block !== null && typeof block === "object");
  }

  private contentText(content: unknown): string[] {
    if (typeof content === "string") return [content];
    const out: string[] = [];
    for (const block of this.blocks(content)) {
      const type = this.string(block.type) ?? "unknown";
      if (type === "text" && this.string(block.text) !== undefined) out.push(this.string(block.text)!);
      else if (type === "thinking" && this.string(block.thinking) !== undefined) out.push(`[thinking: ${this.string(block.thinking)!}]`);
      else if (type === "image") out.push(`[image ${this.string(block.mimeType) ?? "unknown type"}]`);
      else if (type !== "text" && type !== "thinking") out.push(`[unsupported ${type} content]`);
    }
    return out;
  }

  private string(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
  }

  private safeStringify(value: unknown): string {
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }
}
