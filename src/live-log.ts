/**
 * LiveLog — bounded autoscrolling text pane.
 *
 * The primitive under any "watch it stream" surface: a ring buffer of lines
 * with follow-the-tail semantics borrowed from every mature implementation:
 *
 *  - while following, the window shows the last `visibleLines` lines
 *  - scrolling up breaks follow (the tail keeps growing, the view stays put)
 *  - scrolling back to the bottom re-enables follow
 *  - render() always returns exactly `visibleLines` rows (padded), so an
 *    embedding card keeps a stable height while content streams in
 *  - lines evicted by the ring buffer are reported as a `… +N earlier lines`
 *    marker once you scroll to the top of what remains
 *
 * Knows nothing about agents, tools, or sessions — whoever owns it pushes
 * lines and re-renders.
 */
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";

export interface LiveLogOptions {
  theme: Theme;
  /** Fixed rendered row count; padding keeps the height stable. */
  visibleLines: number;
  /** Ring buffer capacity (default: visibleLines * 8). */
  bufferLines?: number | undefined;
  /** Per-line styling, evaluated at render time (default: dim). */
  style?: (line: string, theme: Theme) => string;
  /** Gutter prefix, evaluated at render time (default: none). */
  gutter?: (theme: Theme) => string;
}

export class LiveLog implements Component {
  private opts: LiveLogOptions;
  private readonly buffer: string[] = [];
  private dropped = 0;
  /** First visible buffer index while not following; undefined while following. */
  private offset: number | undefined;

  constructor(opts: LiveLogOptions) {
    this.opts = opts;
  }

  /** Append text; newlines split into separate lines. An empty string adds one blank line. */
  push(text: string): void {
    for (const line of text.split("\n")) this.buffer.push(line);
    const capacity = this.opts.bufferLines ?? this.opts.visibleLines * 8;
    while (this.buffer.length > capacity) {
      this.buffer.shift();
      this.dropped++;
    }
  }

  clear(): void {
    this.buffer.length = 0;
    this.dropped = 0;
    this.offset = undefined;
  }

  get lineCount(): number {
    return this.buffer.length;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  get follow(): boolean {
    return this.offset === undefined;
  }

  /** Scroll by rows; negative goes up. Landing on the bottom re-enables follow. */
  scrollBy(delta: number): void {
    const maxOffset = Math.max(0, this.buffer.length - this.opts.visibleLines);
    const current = this.offset ?? maxOffset;
    const next = Math.max(0, Math.min(maxOffset, current + delta));
    this.offset = next >= maxOffset ? undefined : next;
  }

  scrollToTop(): void {
    if (this.buffer.length > this.opts.visibleLines) this.offset = 0;
  }

  scrollToBottom(): void {
    this.offset = undefined;
  }

  /** Re-bind after a theme switch; stylers are re-evaluated on render. */
  setTheme(theme: Theme): void {
    this.opts = { ...this.opts, theme };
  }

  invalidate(): void {
    // Stateless: everything is recomputed in render().
  }

  render(width: number): string[] {
    const visible = this.opts.visibleLines;
    const maxOffset = Math.max(0, this.buffer.length - visible);
    const start = this.offset ?? maxOffset;
    let window = this.buffer.slice(start, start + visible);
    if (this.dropped > 0 && start === 0) {
      const marker = this.opts.theme.fg("dim", `… +${this.dropped} earlier lines`);
      window = [marker, ...window].slice(0, visible);
    }
    const gutter = this.opts.gutter?.(this.opts.theme) ?? "";
    const style = this.opts.style ?? ((line: string, theme: Theme) => theme.fg("dim", line));
    const out: string[] = [];
    for (let i = 0; i < visible; i++) {
      const line = window[i];
      if (line === undefined || line === "") {
        out.push("");
        continue;
      }
      out.push(truncateToWidth(gutter + style(line, this.opts.theme), width));
    }
    return out;
  }
}
