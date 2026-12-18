/**
 * BoxFrame — full box (corners + side borders) with inner padding, opaque to
 * whatever renders behind it.
 *
 * pi-tui's Box provides padding + optional background fill but no borders;
 * DynamicBorder is a single horizontal rule; pi's built-in dialog chrome is
 * rules-only. Overlays composite component lines directly over the layout
 * and paint nothing themselves, so content flush with the overlay edge
 * visually merges with the transcript behind it. BoxFrame is the reusable
 * fix: wrap any component in ┌─┐│└┘ (or rounded ╭╮╰╯), every line padded to
 * full width, overlong lines truncated ANSI-safely.
 *
 * DialogFrame composes this for dialog chrome (title/hints/countdown).
 * Overlay panels, preview panes, and status cards can use it directly.
 * Transcript rows (tool cards) should stay in pi's unboxed card idiom.
 */
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";

export interface BoxFrameOptions {
  theme: Theme;
  /** Content rendered inside the box. */
  content: Component;
  /** Border styler; default theme.fg("border", …). Re-evaluated at render. */
  border?: (s: string) => string;
  /** Rounded corners ╭╮╰╯ instead of sharp ┌┐└┘. */
  rounded?: boolean;
  /** Spaces of inner padding on each side (default 1). */
  padding?: number;
  /** Background fill for the inner area (padding included). */
  bg?: (s: string) => string;
}

const SHARP = { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│" } as const;
const ROUNDED = { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" } as const;

export class BoxFrame implements Component {
  private readonly opts: BoxFrameOptions;

  constructor(opts: BoxFrameOptions) {
    this.opts = opts;
  }

  setTheme(theme: Theme): void {
    this.opts.theme = theme;
  }

  invalidate(): void {
    this.opts.content.invalidate();
  }

  render(width: number): string[] {
    if (width <= 0) return [];
    const g = this.opts.rounded === true ? ROUNDED : SHARP;
    if (width === 1) {
      const rows = this.opts.content.render(0);
      return ["┌", ...rows.map(() => " "), "└"];
    }
    const requestedPad = Math.max(0, this.opts.padding ?? 1);
    const pad = Math.min(requestedPad, Math.max(0, Math.floor((width - 2) / 2)));
    const innerWidth = Math.max(0, width - 2 * (pad + 1));
    const border = this.opts.border ?? ((s: string) => this.opts.theme.fg("border", s));
    const bg = this.opts.bg;

    const inner = this.opts.content.render(innerWidth).map((line) => {
      const clamped = truncateToWidth(line, innerWidth);
      const segment =
        " ".repeat(pad) +
        clamped +
        " ".repeat(Math.max(0, innerWidth - visibleWidth(clamped))) +
        " ".repeat(pad);
      return border(g.v) + (bg === undefined ? segment : bg(segment)) + border(g.v);
    });

    const edge = Math.max(0, width - 2);
    return [
      border(`${g.tl}${g.h.repeat(edge)}${g.tr}`),
      ...inner,
      border(`${g.bl}${g.h.repeat(edge)}${g.br}`),
    ];
  }
}

/** Pad a line with spaces to exactly `width` (ANSI-aware). Unpainted cells in
 *  overlays let the background bleed through — every overlay line must use
 *  this (or equivalent). */
export function padLineToWidth(line: string, width: number): string {
  const pad = width - visibleWidth(line);
  return pad > 0 ? line + " ".repeat(pad) : line;
}

/**
 * AnsiLines — bridge from external ANSI producers into the pi-tui line
 * contract.
 *
 * chalk, boxen, cli-table3, figlet, captured subprocess output (bat, glow,
 * `rich --export-ansi`)… none of them are pi-tui components, but all of them
 * produce ANSI strings, and a pi-tui component is just
 * `render(width) → string[]`. Wrap the producer in AnsiLines and the output
 * becomes a well-behaved component: lines re-read each render (dynamic
 * content), truncated ANSI-safely, padded to full width so overlays stay
 * opaque.
 *
 * Caveats: embedded ANSI does not follow pi theme switches (prefer injected
 * Theme tokens where consistency matters), and none of these helpers bring
 * interactivity — keys stay with the embedding component.
 */
export interface AnsiLinesOptions {
  /** Lines producer, re-evaluated on every render. */
  lines: () => string[];
}

export class AnsiLines implements Component {
  private readonly opts: AnsiLinesOptions;

  constructor(opts: AnsiLinesOptions) {
    this.opts = opts;
  }

  invalidate(): void {
    // Stateless: lines are re-read on every render.
  }

  render(width: number): string[] {
    return this.opts.lines().map((line) => padLineToWidth(truncateToWidth(line, width), width));
  }
}
