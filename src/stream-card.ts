/**
 * StreamCard — a generic live tool card for long-running work.
 *
 * Designed to be returned from a custom tool's `renderResult` while the tool
 * streams (`options.isPartial === true`) and after it finishes — including the
 * transcript-rebuild case (`/resume`), where it must be reconstructible from
 * the persisted `details` alone (construct + `finish()`).
 *
 * Layout borrows the polished bits from real subagent UIs:
 *  - header: spinner + title + live detail callback (tintin)
 *  - `⎿ activity` row: one line for "what is it doing right now" (tintin)
 *  - fixed-height tail window while running, expanded mode (kimi): the card
 *    never jumps height mid-run
 *  - collapsed final: a one-line preview of the output (nico); expanded
 *    final: full markdown, optionally capped with a `… +N lines` row
 *  - end-state glyphs: ✓ done, ✗ error, ■ stopped (tintin's state machine)
 *
 * The spinner frame is derived from the wall clock at render time — stateless,
 * no timers, no cleanup; concurrent cards animate independently for free.
 * Re-render cadence is entirely the consumer's (typically the tool's throttled
 * `onUpdate`).
 */
import { Markdown, truncateToWidth, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { LiveLog } from "./live-log.js";
import { markdownThemeFromTheme } from "./markdown.js";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Wall-clock spinner frame — stateless, so concurrent cards/widgets animate
 *  independently with no timers. Re-render cadence is the consumer's. */
export function spinnerFrame(): string {
  return SPINNER_FRAMES[Math.floor(Date.now() / 100) % SPINNER_FRAMES.length] ?? "⠋";
}

export type StreamCardStatus = "done" | "error" | "stopped";

export interface StreamCardOptions {
  /** Card title; re-evaluated each render when a function. */
  title: string | (() => string);
  theme: Theme;
  /** Tail-window rows while running expanded (default 2). */
  visibleLines?: number;
  /** Tail ring-buffer capacity (default visibleLines * 8). */
  bufferLines?: number;
  /** Header detail (stats/elapsed…), re-evaluated each render while running. */
  detail?: () => string;
  /** Spinner in the header while running (default true). */
  spinner?: boolean;
  markdownTheme?: MarkdownTheme;
  /** Cap on the expanded final markdown body (tintin uses 50). */
  finalMaxLines?: number;
}

export interface StreamCardFinal {
  /** End state; selects the header glyph. Default "done". */
  status?: StreamCardStatus | undefined;
  /** Final output; rendered as markdown when expanded, preview line when collapsed. */
  markdown?: string | undefined;
  /** Static header detail for the finished card (replaces the detail callback). */
  detail?: string | undefined;
}

export class StreamCard implements Component {
  private opts: StreamCardOptions;
  private readonly log: LiveLog;
  private activity: string | undefined;
  private done = false;
  private status: StreamCardStatus = "done";
  private finalDetail: string | undefined;
  private finalText: string | undefined;
  private markdown: Markdown | undefined;
  private expanded = false;

  constructor(opts: StreamCardOptions) {
    this.opts = opts;
    this.log = new LiveLog({
      theme: opts.theme,
      visibleLines: opts.visibleLines ?? 2,
      bufferLines: opts.bufferLines ?? undefined,
      gutter: (theme) => theme.fg("dim", "│ "),
    });
  }

  /** Append lines to the live tail window. Ignored once finished. */
  push(text: string): void {
    if (!this.done) this.log.push(text);
  }

  /** One-line "what is it doing right now" row (`⎿ …`). Undefined clears it. */
  setActivity(text: string | undefined): void {
    this.activity = text;
  }

  /** Stop streaming and freeze the card in its final state. Idempotent. */
  finish(final: StreamCardFinal = {}): void {
    if (this.done) return;
    this.done = true;
    this.status = final.status ?? "done";
    this.finalDetail = final.detail;
    if (final.markdown !== undefined) this.setFinalMarkdown(final.markdown);
  }

  get finished(): boolean {
    return this.done;
  }

  /** Sync with `options.expanded` from renderResult; pi toggles it via ctrl+o/e. */
  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
  }

  /** Re-bind after a theme switch (renderResult is re-invoked with the new theme). */
  setTheme(theme: Theme): void {
    if (theme === this.opts.theme) return;
    this.opts = { ...this.opts, theme };
    this.log.setTheme(theme);
    if (this.finalText !== undefined && this.opts.markdownTheme === undefined) {
      this.setFinalMarkdown(this.finalText);
    }
  }

  invalidate(): void {
    this.markdown?.invalidate();
  }

  private setFinalMarkdown(text: string): void {
    this.finalText = text;
    this.markdown = new Markdown(
      text,
      0,
      0,
      this.opts.markdownTheme ?? markdownThemeFromTheme(this.opts.theme),
    );
  }

  private header(width: number): string {
    const theme = this.opts.theme;
    const title = typeof this.opts.title === "function" ? this.opts.title() : this.opts.title;
    const detail = this.done ? this.finalDetail : this.opts.detail?.();
    let glyph: string;
    if (!this.done) {
      glyph =
        this.opts.spinner === false
          ? theme.fg("dim", "•")
          : theme.fg("dim", spinnerFrame());
    } else if (this.status === "error") {
      glyph = theme.fg("error", "✗");
    } else if (this.status === "stopped") {
      glyph = theme.fg("warning", "■");
    } else {
      glyph = theme.fg("success", "✓");
    }
    let header = `${glyph} ${theme.fg("toolTitle", title)}`;
    if (detail !== undefined && detail !== "") {
      header += theme.fg("dim", ` · ${truncateToWidth(detail, Math.max(0, width - 4))}`);
    }
    return header;
  }

  private activityLine(width: number): string {
    return truncateToWidth(
      this.opts.theme.fg("dim", `⎿ ${this.activity ?? ""}`),
      width,
    );
  }

  /** First presentable line of the final output, lightly stripped of markdown furniture. */
  private previewLine(): string {
    const text = this.finalText ?? "";
    for (const raw of text.split("\n")) {
      const line = raw.replace(/^[#>\s*_`-]+/, "").trim();
      if (line !== "") return line;
    }
    return "";
  }

  render(width: number): string[] {
    const theme = this.opts.theme;
    const header = this.header(width);

    if (!this.done) {
      if (!this.expanded) {
        return this.activity === undefined ? [header] : [header, this.activityLine(width)];
      }
      const lines = [header];
      if (this.activity !== undefined) lines.push(this.activityLine(width));
      lines.push(...this.log.render(width));
      return lines;
    }

    if (!this.expanded) {
      return [header, theme.fg("dim", `⎿ ${truncateToWidth(this.previewLine(), Math.max(0, width - 2))}`)];
    }

    let body = this.markdown?.render(width) ?? [];
    const max = this.opts.finalMaxLines;
    if (max !== undefined && body.length > max) {
      body = [...body.slice(0, max), theme.fg("dim", `… +${body.length - max} lines`)];
    }
    return [header, ...body];
  }
}
