/**
 * Minimal subagent demo extension for pi-widgets' streaming UI — composition
 * root. The pieces users will actually reference:
 *
 *   tool-card.ts    — streaming a custom tool into a StreamCard (renderResult
 *                     pattern: onUpdate → partial renders, details → replay)
 *   fleet-widget.ts — belowEditor widget + ↓-from-empty-prompt activation,
 *                     the pi-native entry to the viewer (generic, copyable)
 *   this file       — mounting the SessionViewer overlay via ctx.ui.custom
 *   fake-agent.ts   — throwaway scripted backend (real read-only tools, no
 *                     model); no reference value, swap for an AgentSession
 *
 * Try it:
 *   - ask the model to \"use demo_agent to survey the repo\" — the tool card is
 *     a StreamCard: spinner + activity + live tail while running, markdown
 *     when finished; ctrl+o toggles expanded/collapsed
 *   - while it runs, press ↓ (or ←) from an empty prompt to activate the
 *     fleet widget below the editor, ↑/↓ to pick a session, Enter to watch it
 *     live in the SessionViewer overlay; s steers, x stops, esc returns to
 *     the transcript. /demo-view and Ctrl+Alt+D are secondary entry points.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { SessionViewer } from "../../src/index.ts";
import { FakeAgentSession } from "./fake-agent.ts";
import { installFleetWidget } from "./fleet-widget.ts";
import { makeDemoAgentTool } from "./tool-card.ts";

async function openViewer(
  viewerUi: ExtensionUIContext,
  session?: FakeAgentSession,
): Promise<void> {
  const target = session ?? undefined;
  if (target === undefined) {
    await viewerUi.notify("No demo session yet — run the demo_agent tool first", "warning");
    return;
  }
  await viewerUi.custom<undefined>(
    (tui, theme, keybindings, done) => {
      const viewer = new SessionViewer({
        title: "demo subagent",
        source: target,
        theme,
        keybindings,
        tui,
        done: () => done(undefined),
        onStop: () => target.stop(),
        onSteer: (message) => void target.steer(message),
        maxBodyLines: 24, // fits a 40-row terminal inside the 85% overlay
      });
      // dispose detaches the viewer's session subscription when the
      // overlay is torn down.
      return Object.assign(viewer, { dispose: () => viewer.dispose() });
    },
    { overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "85%" } },
  );
}

export default function registerDemoExtension(pi: ExtensionAPI): void {
  const sessions: FakeAgentSession[] = [];

  pi.registerTool(
    makeDemoAgentTool(sessions, (ctxUi) => {
      // Widget APIs need a real ui context — the first tool run is the first
      // time we reliably have one (tintin's capture pattern).
      installFleetWidget(ctxUi, {
        label: "demo_agent",
        getRows: () => sessions,
        onOpen: (ui, session) => void openViewer(ui, session),
      });
    }),
  );

  pi.registerCommand("demo-view", {
    description: "Watch the demo subagent session (secondary entry: ↓ from the prompt opens it natively)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("pi-widgets is TUI-only; run pi without --mode rpc", "warning");
        return;
      }
      await openViewer(ctx.ui, sessions[sessions.length - 1]);
    },
  });

  // Fires immediately even mid-turn — another secondary entry point.
  pi.registerShortcut("ctrl+alt+d", {
    description: "Open the demo subagent viewer",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      await openViewer(ctx.ui, sessions[sessions.length - 1]);
    },
  });
}
