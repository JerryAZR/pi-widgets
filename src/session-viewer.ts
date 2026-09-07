/**
 * SessionViewer — overlay for watching a live in-process session.
 *
 * Renders a transcript from a LiveSessionSource: anything that exposes
 * `messages` (a plain array of pi-shaped messages) and `subscribe`. An SDK
 * AgentSession satisfies this structurally (`session.subscribe(cb)` /
 * `session.messages`), so backends bind without adapters; a fake or remote
 * session that mimics the shape works just as well.
 *
 * Borrowed from the polished subagent implementations:
 *  - assistant text through markdown (both pi subagent extensions)
 *  - per-message render caching keyed on width; the streaming tail message is
 *    always re-rendered fresh (tintin)
 *  - follow-the-tail scrolling: stuck to the bottom, scroll-up breaks follow,
 *    bottom (or End) re-enables it (kimi/tintin/nico all converge on this)
 *  - an inline steering composer (`s`) and stop (`x`), both optional and
 *    injected — the viewer never decides delivery semantics
 *
 * Mount via ctx.ui.custom(factory, { overlay: true, … }) and call dispose()
 * when the host tears the overlay down.
 */
import {
  Key,
  Markdown,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type KeybindingsManager,
  type MarkdownTheme,
  type TUI,
} from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { DialogFrame, NoteInput, NoteRow } from "./dialog-frame.js";
import { markdownThemeFromTheme } from "./markdown.js";
import type { LiveSessionSource, ViewerContentBlock, ViewerMessage } from "./types.js";

const HINT_SEPARATOR = " · ";

export interface SessionViewerOptions {
  title: string;
  source: LiveSessionSource;
  theme: Theme;
  keybindings?: KeybindingsManager;
  tui?: TUI;
  /** Close the viewer. */
  done: () => void;
  /** Stop control; wired to the `x` key when present. */
  onStop?: () => void;
  /** Steering; wired to the `s`-key composer when present. Delivery is the consumer's problem. */
  onSteer?: (message: string) => void;
  /** Maximum rendered transcript rows (default 30). */
  maxBodyLines?: number;
  markdownTheme?: MarkdownTheme;
}

export class SessionViewer {
  private readonly opts: SessionViewerOptions;
  private readonly frame: DialogFrame;
  private readonly body: Component;
  private readonly mdTheme: MarkdownTheme;
  private readonly unsubscribe: () => void;
  private cache = new WeakMap<ViewerMessage, { width: number; lines: string[] }>();
  /** First visible row while not following; undefined while following the tail. */
  private offset: number | undefined;
  private lastLineCount = 0;
  private _focused = false;
  private composer: NoteRow | undefined;
  private composerInput: NoteInput | undefined;

  constructor(opts: SessionViewerOptions) {
    this.opts = opts;
    this.mdTheme = opts.markdownTheme ?? markdownThemeFromTheme(opts.theme);
    this.body = {
      render: (width: number) => this.renderBody(width),
      invalidate: () => {
        this.cache = new WeakMap();
      },
    };
    this.frame = new DialogFrame({
      title: opts.title,
      theme: opts.theme,
      content: this.body,
      hints: () => this.hints(),
      tui: opts.tui,
    });
    this.unsubscribe = opts.source.subscribe(() => opts.tui?.requestRender());
  }

  /** Detach from the source. Call when the hosting overlay is torn down. */
  dispose(): void {
    this.unsubscribe();
    this.frame.dispose();
  }

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    if (this.composerInput !== undefined) this.composerInput.focused = value;
  }

  handleInput(data: string): void {
    if (this.composerInput !== undefined) {
      // Composer mode: everything (including digits and letters) is text.
      // Esc/Enter are handled inside the Input via onEscape/onSubmit.
      this.composerInput.handleInput(data);
      return;
    }
    const kb = this.opts.keybindings;
    if ((kb?.matches(data, "tui.select.cancel") ?? false) || matchesKey(data, Key.escape)) {
      this.opts.done();
      return;
    }
    if (this.isKey(data, "tui.select.up", Key.up)) this.scrollBy(-1);
    else if (this.isKey(data, "tui.select.down", Key.down)) this.scrollBy(1);
    else if (this.isKey(data, "tui.select.pageUp", Key.pageUp)) this.scrollBy(-this.bodyHeight());
    else if (this.isKey(data, "tui.select.pageDown", Key.pageDown)) this.scrollBy(this.bodyHeight());
    else if (matchesKey(data, Key.home)) this.scrollTo(0);
    else if (matchesKey(data, Key.end)) this.scrollTo(undefined);
    else if (data === "s" && this.opts.onSteer !== undefined) this.openComposer();
    else if (data === "x" && this.opts.onStop !== undefined) this.opts.onStop();
  }

  render(width: number): string[] {
    return this.frame.render(width);
  }

  invalidate(): void {
    this.frame.invalidate();
  }

  private isKey(
    data: string,
    id: Parameters<KeybindingsManager["matches"]>[1],
    key: Parameters<typeof matchesKey>[1],
  ): boolean {
    return (this.opts.keybindings?.matches(data, id) ?? false) || matchesKey(data, key);
  }

  private bodyHeight(): number {
    return this.opts.maxBodyLines ?? 30;
  }

  private scrollTo(offset: number | undefined): void {
    this.offset =
      offset === undefined || this.lastLineCount <= this.bodyHeight()
        ? undefined
        : Math.min(offset, Math.max(0, this.lastLineCount - this.bodyHeight()));
    this.opts.tui?.requestRender();
  }

  private scrollBy(delta: number): void {
    const maxOffset = Math.max(0, this.lastLineCount - this.bodyHeight());
    const current = this.offset ?? maxOffset;
    const next = Math.max(0, Math.min(maxOffset, current + delta));
    this.offset = next >= maxOffset ? undefined : next;
    this.opts.tui?.requestRender();
  }

  private hints(): string {
    const theme = this.opts.theme;
    const pairs: Array<[string, string]> = [["↑↓/pgup·pgdn", "scroll"], ["home/end", "jump"]];
    if (this.opts.onSteer !== undefined) pairs.push(["s", "steer"]);
    if (this.opts.onStop !== undefined) pairs.push(["x", "stop"]);
    pairs.push(["esc", "close"]);
    return pairs
      .map(([key, desc]) => theme.fg("dim", key) + theme.fg("muted", ` ${desc}`))
      .join(theme.fg("muted", HINT_SEPARATOR));
  }

  private openComposer(): void {
    const input = new NoteInput((s) => this.opts.theme.fg("dim", s));
    input.onEscape = () => this.closeComposer();
    input.onSubmit = () => {
      const message = input.getValue().trim();
      this.closeComposer();
      if (message !== "") this.opts.onSteer?.(message);
    };
    this.composerInput = input;
    this.composer = new NoteRow(() => "steer message", this.opts.theme, input);
    this.frame.setExtra(this.composer);
    input.focused = this._focused;
    this.opts.tui?.requestRender();
  }

  private closeComposer(): void {
    this.composerInput = undefined;
    this.composer = undefined;
    this.frame.setExtra(undefined);
    this.opts.tui?.requestRender();
  }

  private renderBody(width: number): string[] {
    const lines = this.transcriptLines(width);
    this.lastLineCount = lines.length;
    const height = this.bodyHeight();
    const maxOffset = Math.max(0, lines.length - height);
    const start = this.offset ?? maxOffset;
    return lines.slice(start, start + height);
  }

  private transcriptLines(width: number): string[] {
    const messages = this.opts.source.messages;
    const out: string[] = [];
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i] as ViewerMessage;
      // The tail message mutates while streaming — never cache it.
      const lines =
        i === messages.length - 1
          ? this.renderMessage(message, width)
          : this.cachedLines(message, width);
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

  private textBlocks(content: readonly ViewerContentBlock[]): string[] {
    return content.filter((b) => b.type === "text").map((b) => (b as { type: "text"; text: string }).text);
  }

  private renderMessage(message: ViewerMessage, width: number): string[] {
    const theme = this.opts.theme;
    const lines: string[] = [];

    if (message.role === "user") {
      const text = this.textBlocks(message.content).join("\n").trim();
      for (const [index, line] of wrapTextWithAnsi(text, Math.max(1, width - 2)).entries()) {
        const prefix = index === 0 ? theme.fg("dim", "> ") : "  ";
        lines.push(truncateToWidth(prefix + theme.fg("userMessageText", line), width));
      }
      return lines;
    }

    if (message.role === "toolResult") {
      const text = this.textBlocks(message.content).join("\n");
      const firstLine = text.split("\n").find((l) => l.trim() !== "") ?? "(no output)";
      const glyph = theme.fg("dim", "⎿ ");
      const body = message.isError === true ? theme.fg("error", firstLine) : theme.fg("dim", firstLine);
      lines.push(truncateToWidth(glyph + body, width));
      return lines;
    }

    // assistant
    for (const block of message.content) {
      if (block.type === "thinking") {
        lines.push(theme.fg("dim", "· thinking"));
        continue;
      }
      if (block.type === "toolCall") {
        const args = Object.entries(block.arguments ?? {})
          .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
          .join(" ");
        const head = theme.fg("toolTitle", `▸ ${block.toolName}`);
        const rest = args === "" ? "" : " " + theme.fg("dim", args);
        lines.push(truncateToWidth(head + rest, width));
        continue;
      }
      lines.push(...new Markdown(block.text, 0, 0, this.mdTheme).render(width));
    }
    return lines;
  }
}
