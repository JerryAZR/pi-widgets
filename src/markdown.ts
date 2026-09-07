/**
 * MarkdownTheme derived from an injected pi Theme.
 *
 * pi's app builds its markdown theme from a module-global theme singleton,
 * which is unreachable (and unsafe under jiti) from a library. This helper maps
 * the standard pi markdown color tokens (`mdHeading`, `mdCode`, …) plus the
 * Theme's own text decorations onto pi-tui's MarkdownTheme, so widgets can
 * render markdown without touching globals.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { MarkdownTheme } from "@earendil-works/pi-tui";

export function markdownThemeFromTheme(theme: Theme): MarkdownTheme {
  return {
    heading: (text) => theme.fg("mdHeading", text),
    link: (text) => theme.fg("mdLink", text),
    linkUrl: (text) => theme.fg("mdLinkUrl", text),
    code: (text) => theme.fg("mdCode", text),
    codeBlock: (text) => theme.fg("mdCodeBlock", text),
    codeBlockBorder: (text) => theme.fg("mdCodeBlockBorder", text),
    quote: (text) => theme.fg("mdQuote", text),
    quoteBorder: (text) => theme.fg("mdQuoteBorder", text),
    hr: (text) => theme.fg("mdHr", text),
    listBullet: (text) => theme.fg("mdListBullet", text),
    bold: (text) => theme.bold(text),
    italic: (text) => theme.italic(text),
    strikethrough: (text) => theme.strikethrough(text),
    underline: (text) => theme.underline(text),
  };
}
