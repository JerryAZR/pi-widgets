/**
 * Minimal subagent demo extension for pi-widgets' streaming UI.
 *
 * The backend is a fake in-process session (canned script + timers) that
 * implements LiveSessionSource. A real extension binds the very same widgets
 * to an SDK AgentSession — `session.subscribe(cb)` / `session.messages`
 * satisfy the seam structurally (this is how pi-subagent-tools runs its
 * subagents).
 *
 * Try it:
 *   - ask the model to "use demo_agent to summarize auth" — the tool card is a
 *     StreamCard: spinner + activity + live tail while running, markdown when
 *     finished; ctrl+o toggles expanded/collapsed
 *   - /demo-view — opens a SessionViewer overlay on the most recent session
 *     while it runs or after it finished; `s` steers, `x` stops, esc closes
 *
 * Not a shipping implementation: the script is fake and nothing here talks to
 * a model. It exists so the widgets can be seen in action.
 */
import type {
  AgentToolResult,
  AgentToolUpdateCallback,
  ExtensionAPI,
  ExtensionCommandContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Text, type Component } from "@earendil-works/pi-tui";
import {
  SessionViewer,
  StreamCard,
  type LiveSessionSource,
  type ViewerMessage,
} from "../../src/index.ts";

interface DemoDetails {
  final?: boolean;
  output?: string;
  turns?: number;
}

/** Fake in-process "agent session": canned script, mutable message array. */
class FakeAgentSession implements LiveSessionSource {
  readonly messages: ViewerMessage[] = [];
  /** One-line event log feeding the tool card's tail window. */
  readonly events: string[] = [];
  /** Current activity line for the tool card (`⎿ …`). */
  activity = "starting";
  turnCount = 0;
  private readonly listeners = new Set<() => void>();
  private stopped = false;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  stop(): void {
    this.stopped = true;
  }

  private notify(event?: string): void {
    if (event !== undefined) this.events.push(event);
    for (const listener of [...this.listeners]) listener();
  }

  private alive(): Promise<boolean> {
    return new Promise((resolve) => setTimeout(() => resolve(!this.stopped), 90));
  }

  private async streamText(message: ViewerMessage, full: string, chunk = 16): Promise<void> {
    const block = { type: "text" as const, text: "" };
    message.content.push(block);
    this.notify(`text: ${full.slice(0, 40).trim()}…`);
    for (let i = 0; i < full.length; i += chunk) {
      if (this.stopped) return;
      block.text += full.slice(i, i + chunk);
      this.notify();
      // eslint-disable-next-line no-await-in-loop
      await this.alive();
    }
  }

  private assistant(): ViewerMessage {
    const message: ViewerMessage = { role: "assistant", content: [] };
    this.messages.push(message);
    return message;
  }

  /** Run the canned script; resolves with the final output text. */
  async run(task: string): Promise<string> {
    this.messages.push({ role: "user", content: [{ type: "text", text: task }] });
    this.notify(`> ${task}`);
    this.activity = "thinking";
    if (!(await this.alive())) return this.abort();

    let message = this.assistant();
    message.content.push({ type: "thinking", text: "planning" });
    this.activity = "responding";
    await this.streamText(message, `Looking into **${task}** — checking the sources first.`);

    message = this.assistant();
    message.content.push({
      type: "toolCall",
      toolCallId: "tc-read-1",
      toolName: "read",
      arguments: { path: "src/auth.ts" },
    });
    this.activity = "reading src/auth.ts";
    this.notify("read src/auth.ts");
    for (let i = 0; i < 6 && !this.stopped; i++) await this.alive();
    if (this.stopped) return this.abort();
    this.messages.push({
      role: "toolResult",
      content: [{ type: "text", text: "84 lines — JWT issue + refresh rotation" }],
    });
    this.turnCount++;
    this.notify("⎿ 84 lines");

    message = this.assistant();
    this.activity = "writing summary";
    const summary =
      "## Summary\n\n- auth is **JWT-based** with refresh rotation\n- sessions persist to the `session` table\n\nDone.";
    await this.streamText(message, summary);
    this.activity = "done";
    return summary;
  }

  private abort(): string {
    this.activity = "stopped";
    this.assistant().content.push({ type: "text", text: "Stopped before finishing." });
    return "Stopped before finishing.";
  }

  /** Mid-run user message + a short streamed reply (for the steer composer). */
  async steer(message: string): Promise<void> {
    this.messages.push({ role: "user", content: [{ type: "text", text: message }] });
    this.notify(`> ${message}`);
    this.activity = "steering";
    await this.streamText(this.assistant(), `Noted: *${message}*. Adjusting course.`);
    this.activity = "responding";
  }
}

/** Sessions in creation order; the viewer command watches the latest. */
const sessions: FakeAgentSession[] = [];

interface RunRecord {
  session: FakeAgentSession;
  card?: StreamCard;
  pushed: number;
}
const records = new Map<string, RunRecord>();

const demoAgentTool = defineTool({
  name: "demo_agent",
  label: "Demo subagent",
  description:
    "Demo subagent that streams a canned script into a pi-widgets StreamCard. Returns a fake summary.",
  parameters: Type.Object({
    task: Type.String({ description: "What to ask the demo subagent" }),
  }),
  renderCall(args, theme: Theme): Component {
    return new Text(theme.fg("toolTitle", "demo_agent ") + theme.fg("dim", args.task ?? ""));
  },
  renderResult(
    result: AgentToolResult<DemoDetails>,
    options: ToolRenderResultOptions,
    theme: Theme,
    context: { toolCallId: string },
  ): Component {
    const rec = records.get(context.toolCallId);
    const finishFromDetails = (card: StreamCard, details?: DemoDetails): void => {
      if (details?.final === true) {
        card.finish({
          markdown: details.output,
          detail: details.turns !== undefined ? `done · ${details.turns} turns` : "done",
        });
      }
    };

    if (rec === undefined) {
      // Transcript rebuild (e.g. /resume): reconstruct purely from details.
      const card = new StreamCard({ title: "demo_agent", theme });
      card.setExpanded(options.expanded);
      finishFromDetails(card, result.details);
      return card;
    }

    // Live path: one mutable card per tool call, driven by renderResult.
    if (rec.card === undefined) {
      rec.card = new StreamCard({
        title: "demo_agent",
        theme,
        visibleLines: 3,
        detail: () => `turn ${rec.session.turnCount}`,
      });
    }
    const card = rec.card;
    card.setTheme(theme);
    card.setExpanded(options.expanded);
    card.setActivity(rec.session.activity);
    for (; rec.pushed < rec.session.events.length; rec.pushed++) {
      card.push(rec.session.events[rec.pushed] ?? "");
    }
    finishFromDetails(card, result.details);
    return card;
  },
  async execute(
    toolCallId: string,
    params: { task: string },
    _signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<DemoDetails> | undefined,
  ): Promise<AgentToolResult<DemoDetails>> {
    const session = new FakeAgentSession();
    sessions.push(session);
    const rec: RunRecord = { session, pushed: 0 };
    records.set(toolCallId, rec);

    const unsubscribe = session.subscribe(() => {
      onUpdate?.({
        content: [{ type: "text", text: `${session.activity} (turn ${session.turnCount})` }],
        details: { turns: session.turnCount },
      });
    });

    let output: string;
    try {
      output = await session.run(params.task);
    } finally {
      unsubscribe();
    }
    return {
      content: [{ type: "text", text: output }],
      details: { final: true, output, turns: session.turnCount },
    };
  },
});

export default function registerDemoExtension(pi: ExtensionAPI): void {
  pi.registerTool(demoAgentTool);

  pi.registerCommand("demo-view", {
    description: "Watch the demo subagent session (StreamCard + SessionViewer demo)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("pi-widgets is TUI-only; run pi without --mode rpc", "warning");
        return;
      }
      const session = sessions[sessions.length - 1];
      if (session === undefined) {
        ctx.ui.notify("No demo session yet — run the demo_agent tool first", "warning");
        return;
      }
      await ctx.ui.custom<undefined>(
        (tui, theme, keybindings, done) => {
          const viewer = new SessionViewer({
            title: "demo subagent",
            source: session,
            theme,
            keybindings,
            tui,
            done: () => done(undefined),
            onStop: () => session.stop(),
            onSteer: (message) => void session.steer(message),
          });
          return Object.assign(viewer, { dispose: () => viewer.dispose() });
        },
        { overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "85%" } },
      );
    },
  });
}
