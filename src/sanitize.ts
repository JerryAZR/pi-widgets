/**
 * Terminal/content sanitization shared by SessionViewer.
 *
 * Content is sanitized *before* it reaches any renderer so user/tool/session
 * text can never inject terminal escapes or dangerous controls into output
 * lines. The semantics intentionally mirror pi's content paths:
 *  - terminal escape families are stripped completely (including CSI cursor
 *    motion such as ESC[5D and OSC/APC/DCS strings);
 *  - Markdown normalizes CRLF/lone CR to LF;
 *  - tool output removes CR entirely (joining text around bare CR and leaving
 *    LF from CRLF), drops binary controls, and expands tabs to 3 spaces;
 *  - single-line labels collapse newlines to a visible marker.
 */

const ESC = 0x1b;
const BEL = 0x07;
const ST_C1 = 0x9c;

function isCsiParam(code: number): boolean {
  return code >= 0x20 && code <= 0x3f;
}

function isCsiFinal(code: number): boolean {
  return code >= 0x40 && code <= 0x7e;
}

/** Consume a CSI body (after its introducer) and return the next index. */
function consumeCsi(value: string, start: number): number {
  let i = start;
  while (i < value.length) {
    const code = value.charCodeAt(i);
    if (isCsiFinal(code)) return i + 1;
    if (isCsiParam(code)) {
      i++;
      continue;
    }
    // Malformed/truncated sequence: stop before the unexpected character.
    return i;
  }
  return i;
}

/** Consume a control string (OSC/DCS/APC/SOS/PM) until BEL or ST. */
function consumeString(value: string, start: number): number {
  let i = start;
  while (i < value.length) {
    const code = value.charCodeAt(i);
    if (code === BEL || code === ST_C1) return i + 1;
    if (code === ESC && value[i + 1] === "\\") return i + 2;
    i++;
  }
  return i;
}

/**
 * Strip complete terminal escape sequences while preserving visible text.
 * Handles 7-bit ESC and 8-bit C1 introducers, including cursor-motion CSI
 * (ESC[5D) that pi-tui's stripTerminalSequences intentionally leaves alone.
 */
export function stripTerminalEscapes(value: string): string {
  if (!value.includes("\x1b") && !/[\u0090\u0098\u009b\u009d\u009e\u009f\u009c]/.test(value)) {
    return value;
  }
  let out = "";
  let i = 0;
  while (i < value.length) {
    const code = value.charCodeAt(i);
    if (code === ESC) {
      i++;
      if (i >= value.length) break;
      const next = value[i]!;
      const nextCode = next.charCodeAt(0);
      if (next === "[") {
        i = consumeCsi(value, i + 1);
        continue;
      }
      if (next === "]" || next === "_" || next === "P" || next === "^" || next === "X") {
        i = consumeString(value, i + 1);
        continue;
      }
      if (nextCode >= 0x20 && nextCode <= 0x2f) {
        // ESC intermediates then a final byte; drop the whole sequence.
        while (i < value.length) {
          const c = value.charCodeAt(i);
          if (c >= 0x20 && c <= 0x2f) {
            i++;
            continue;
          }
          if (c >= 0x30 && c <= 0x7e) i++;
          break;
        }
        continue;
      }
      if (nextCode >= 0x30 && nextCode <= 0x7e) {
        i++;
        continue;
      }
      // Lone/unrecognized ESC: drop the ESC and process the following char.
      continue;
    }
    if (code === 0x9b) {
      i = consumeCsi(value, i + 1);
      continue;
    }
    if (code === 0x90 || code === 0x98 || code === 0x9d || code === 0x9e || code === 0x9f) {
      i = consumeString(value, i + 1);
      continue;
    }
    if (code === ST_C1) {
      // Stray string terminator.
      i++;
      continue;
    }
    out += value[i]!;
    i++;
  }
  return out;
}

// C0/C1 controls other than LF (0x0A). Tab is normalized before this runs.
const MARKDOWN_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]+/g;
// Binary controls removed from tool output (tab/newline are handled separately).
const TOOL_OUTPUT_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufff9-\ufffb]+/g;

/** Sanitize Markdown-capable text (user/assistant/summaries/custom/fallback). */
export function sanitizeMarkdownText(value: string): string {
  return stripTerminalEscapes(value)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "   ")
    .replace(/[\ufff9-\ufffb]/g, "")
    .replace(MARKDOWN_CONTROLS, " ");
}

/**
 * Sanitize tool/bash output with pi's core-tool semantics: strip escapes,
 * remove CR (preserving the text on both sides, CRLF leaves LF), drop binary
 * C0/C1 controls, and expand tabs to 3 spaces for deterministic width.
 */
export function sanitizeToolOutput(value: string): string {
  return stripTerminalEscapes(value)
    .replace(/\r/g, "")
    .replace(TOOL_OUTPUT_CONTROLS, "")
    .replace(/\t/g, "   ");
}

/** Sanitize a single-line label/title/arg string (newlines become " ⏎ "). */
export function sanitizeSingleLine(value: string): string {
  return sanitizeMarkdownText(value).replace(/\n+/g, " ⏎ ");
}
