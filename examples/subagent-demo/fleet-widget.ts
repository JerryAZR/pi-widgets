/**
 * Fleet widget — the pi-native entry point to a subagent viewer.
 *
 * Reference wiring (copy me): a persistent belowEditor widget listing running
 * sessions, activated with ↓/← from an empty prompt, navigated with ↑/↓,
 * opened with Enter. This is the UX both mature pi subagent extensions
 * standardized on; the slash command is a secondary tier, not the front door.
 *
 * Keys are stolen via ctx.ui.onTerminalInput, gated on an empty editor WITH
 * focus — so dialogs, the viewer overlay, and pi's own components never lose
 * their keys. Generic over the row shape; the label and the open callback are
 * injected, so the widget knows nothing about the backend.
 */
import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { Editor, Key, matchesKey, truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { SPINNER_FRAMES } from "../../src/index.ts";

/** Status fields the widget renders; satisfied structurally by any session record. */
export interface FleetRow {
  running: boolean;
  aborted: boolean;
  task: string;
  activity: string;
}

export interface FleetWidgetOptions<T extends FleetRow> {
  /** Row label, e.g. "demo_agent". */
  label: string;
  getRows: () => readonly T[];
  /** Open a row; the widget passes its captured ExtensionUIContext. */
  onOpen: (ui: ExtensionUIContext, row: T) => void | Promise<void>;
}

const MAX_ROWS = 3;

export function installFleetWidget<T extends FleetRow>(
  ctxUi: ExtensionUIContext,
  opts: FleetWidgetOptions<T>,
): void {
  let fleetTui: TUI | undefined;
  let fleetTheme: Theme | undefined;
  let active = false;
  let cursor = 0;

  const rows = (): readonly T[] => opts.getRows().slice(-MAX_ROWS);
  const redraw = (): void => fleetTui?.requestRender();

  const render = (width: number): string[] => {
    const theme = fleetTheme;
    const current = rows();
    if (theme === undefined || current.length === 0) return [];
    const lines: string[] = [];
    // Hint sits ABOVE the rows: it says "press ↓ from the prompt above to
    // reach the list below" — below the rows it would point at the footer.
    if (!active) {
      lines.push(theme.fg("muted", "  ↓ watch live (enter to open)"));
    }
    for (const [i, row] of current.entries()) {
      const pointer = active && i === cursor ? theme.fg("accent", "❯ ") : "  ";
      const glyph = row.running
        ? theme.fg("dim", SPINNER_FRAMES[Math.floor(Date.now() / 100) % SPINNER_FRAMES.length] ?? "⠋")
        : row.aborted
          ? theme.fg("warning", "■")
          : theme.fg("success", "✓");
      const label = theme.fg("toolTitle", opts.label) + theme.fg("dim", ` · ${row.task}`);
      const status = theme.fg("muted", ` — ${row.activity}`);
      lines.push(truncateToWidth(`${pointer}${glyph} ${label}${status}`, width));
    }
    return lines;
  };

  const handleKeys = (data: string): { consume: boolean } | undefined => {
    if (fleetTui === undefined || opts.getRows().length === 0) return undefined;
    // Only steal from a focused, empty editor — never from dialogs or overlays.
    // Public focus API; feature detection also keeps older pi versions safe.
    const publicTui = fleetTui as TUI & { getFocusedComponent?: () => unknown };
    const focused = publicTui.getFocusedComponent?.();
    if (!(focused instanceof Editor) || ctxUi.getEditorText() !== "") return undefined;

    if (!active) {
      if (data === "\x1b[B" || data === "\x1b[D") {
        active = true;
        cursor = rows().length - 1;
        redraw();
        return { consume: true };
      }
      return undefined;
    }
    if (matchesKey(data, Key.up)) {
      cursor = Math.max(0, cursor - 1);
      redraw();
      return { consume: true };
    }
    if (matchesKey(data, Key.down)) {
      cursor = Math.min(rows().length - 1, cursor + 1);
      redraw();
      return { consume: true };
    }
    if (matchesKey(data, Key.enter)) {
      const row = rows()[cursor];
      active = false;
      redraw();
      if (row !== undefined) {
        void Promise.resolve()
          .then(() => opts.onOpen(ctxUi, row))
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            ctxUi.notify(`Could not open viewer: ${message}`, "error");
          });
      }
      return { consume: true };
    }
    if (matchesKey(data, Key.escape)) {
      active = false;
      redraw();
      return { consume: true };
    }
    // Any other key: deactivate and let it reach the editor.
    active = false;
    redraw();
    return undefined;
  };

  ctxUi.setWidget(
    "fleet",
    (tui, theme) => {
      fleetTui = tui;
      fleetTheme = theme;
      return {
        render: (width: number) => render(width),
        invalidate: () => {
          fleetTheme = theme;
        },
      };
    },
    { placement: "belowEditor" },
  );
  ctxUi.onTerminalInput((data) => handleKeys(data));
}
