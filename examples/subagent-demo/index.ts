/**
 * Minimal subagent demo extension for pi-widgets' streaming UI.
 *
 * The backend is a scripted in-process session — no model, no agent loop — but
 * the four read-only tools (find, read, grep, ls) are pi's REAL tool
 * implementations, executed against your actual cwd. So the transcript that
 * the StreamCard and SessionViewer render contains genuine tool calls and
 * results, and the demo shows exactly how tool-call rendering looks without
 * needing auth or tokens. A real backend (e.g. pi-subagent-tools) binds the
 * very same widgets to an SDK AgentSession — `session.subscribe(cb)` /
 * `session.messages` satisfy the seam structurally.
 *
 * Try it:
 *   - ask the model to "use demo_agent to survey the repo" — the tool card is
 *     a StreamCard: spinner + activity + live tail while running, markdown
 *     when finished; ctrl+o toggles expanded/collapsed
 *   - /demo-view — opens a SessionViewer overlay on the most recent session
 *     while it runs or after it finished; `s` steers, `x` stops, esc closes
 *
 * Not a shipping implementation: the orchestration is a canned script.
 */
import type {
  AgentToolResult,
  AgentToolUpdateCallback,
  ExtensionAPI,
  ExtensionCommandContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  defineTool,
} from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";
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

const cwd = process.cwd();

// pi's real read-only tools, local-filesystem backed. The script executes
// them directly (no model); the tools never touch their ExtensionContext.
const findTool = createFindToolDefinition(cwd);
const readTool = createReadToolDefinition(cwd);
const grepTool = createGrepToolDefinition(cwd);
const lsTool = createLsToolDefinition(cwd);

/** Scripted in-process "agent session": real tool calls, canned orchestration. */
export class FakeAgentSession implements LiveSessionSource {
  readonly messages: ViewerMessage[] = [];
  /** One-line event log feeding the tool card's tail window. */
  readonly events: string[] = [];
  /** Current activity line for the tool card (`⎿ …`). */
  activity = "starting";
  turnCount = 0;
  private readonly listeners = new Set<() => void>();
  private stopped = false;
  private nextToolCallId = 1;

  constructor(private readonly stepDelayMs = 150) {}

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
    if (this.stepDelayMs === 0) return Promise.resolve(!this.stopped);
    return new Promise((resolve) => setTimeout(() => resolve(!this.stopped), this.stepDelayMs));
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

  /** Slower pause used between review lines — the phase meant for watching. */
  private async pause(): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      if (!(await this.alive())) return false;
    }
    return true;
  }

  /** Run one of the real tools and record the call + result in the transcript. */
  private async callTool(
    toolName: "find" | "read" | "grep" | "ls",
    params: Record<string, unknown>,
  ): Promise<string> {
    const tool =
      toolName === "find" ? findTool : toolName === "read" ? readTool : toolName === "grep" ? grepTool : lsTool;
    const toolCallId = `tc-${toolName}-${this.nextToolCallId++}`;
    this.assistant().content.push({
      type: "toolCall",
      toolCallId,
      toolName,
      arguments: params,
    });
    this.activity = `${toolName} ${Object.values(params)[0] ?? ""}`.trim();
    this.notify(this.activity);
    await this.alive();
    let result: AgentToolResult<unknown>;
    try {
      // The read-only tools never touch their ExtensionContext — pass a stub.
      result = await tool.execute(toolCallId, params as never, undefined, undefined, undefined as never);
    } catch (error) {
      // Thrown tool errors become isError results — also demos error rendering.
      const text = error instanceof Error ? error.message : String(error);
      this.messages.push({ role: "toolResult", content: [{ type: "text", text }], isError: true });
      this.turnCount++;
      return text;
    }
    const text = result.content
      .filter((block) => block.type === "text")
      .map((block) => (block as { text: string }).text)
      .join("\n");
    this.messages.push({
      role: "toolResult",
      content: text === "" ? [] : [{ type: "text", text }],
    });
    this.turnCount++;
    return text;
  }

  /** Run the canned script; resolves with the final markdown summary. */
  async run(task: string): Promise<string> {
    this.messages.push({ role: "user", content: [{ type: "text", text: task }] });
    this.notify(`> ${task}`);
    this.activity = "thinking";
    if (!(await this.alive())) return this.abort();

    let message = this.assistant();
    message.content.push({ type: "thinking", text: "planning" });
    this.activity = "responding";
    await this.streamText(message, `Surveying the repo for **${task}** — real tools, scripted agent.`);

    // find → real glob search under src/ (results are relative to src/)
    const findText = await this.callTool("find", { pattern: "*.ts", path: "src", limit: 20 });
    if (this.stopped) return this.abort();
    const found =
      findText
        .split("\n")
        .map((l) => l.trim().replace(/^[-*]\s*/, ""))
        .find((l) => /^[\w./-]+\.(ts|js|md|json)$/.test(l)) ?? undefined;
    const firstFile = found !== undefined ? `src/${found}` : "README.md";
    this.notify(`⎿ ${countLines(findText)} files`);

    // read → real file read (first find hit, or README fallback)
    const readText = await this.callTool("read", { path: firstFile, limit: 40 });
    if (this.stopped) return this.abort();
    this.notify(`⎿ ${countLines(readText)} lines`);

    // grep → real content search
    const grepText = await this.callTool("grep", { pattern: "export", path: "src", limit: 15 });
    if (this.stopped) return this.abort();
    this.notify(`⎿ ${countLines(grepText)} matches`);

    // ls → real directory listing
    const lsText = await this.callTool("ls", { path: "." });
    if (this.stopped) return this.abort();
    this.notify(`⎿ ${countLines(lsText)} entries`);

    // review phase — streams real findings line by line, slowly: this is the
    // window where you watch the card tail scroll and hop into /demo-view
    this.activity = "reviewing findings";
    const findings = this.assistant();
    const findingsBlock = { type: "text" as const, text: "### Findings\n\n" };
    findings.content.push(findingsBlock);
    const reviewLines = [
      ...grepText.split("\n").filter((l) => l.includes(":")).slice(0, 6),
      ...findText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "" && !l.startsWith("["))
        .slice(0, 4)
        .map((l) => `src/${l}`),
      ...lsText.split("\n").map((l) => l.trim()).filter((l) => l !== "").slice(0, 4),
    ];
    for (const line of reviewLines) {
      if (this.stopped) return this.abort();
      findingsBlock.text += `${line}\n`;
      this.notify(line.length > 60 ? `${line.slice(0, 57)}…` : line);
      // eslint-disable-next-line no-await-in-loop
      if (!(await this.pause())) return this.abort();
    }

    message = this.assistant();
    this.activity = "writing summary";
    const summary =
      "## Summary\n\n" +
      `- \`find *.ts\` under src: **${countLines(findText)} files**\n` +
      `- \`read ${firstFile}\`: **${countLines(readText)} lines**\n` +
      `- \`grep export\` under src: **${countLines(grepText)} matches**\n` +
      `- \`ls .\`: **${countLines(lsText)} entries**\n\n` +
      "Done — every call above was a real read-only tool execution.";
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

function countLines(text: string): number {
  return text.split("\n").filter((l) => l.trim() !== "").length;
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
    "Demo subagent that surveys the repo with the real read-only tools (find/read/grep/ls), streaming into a pi-widgets StreamCard. Returns a summary.",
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

  const openViewer = async (ui: ExtensionCommandContext["ui"]): Promise<void> => {
    const session = sessions[sessions.length - 1];
    if (session === undefined) {
      await ui.notify("No demo session yet — run the demo_agent tool first", "warning");
      return;
    }
    await ui.custom<undefined>(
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
  };

  pi.registerCommand("demo-view", {
    description: "Watch the demo subagent session (StreamCard + SessionViewer demo)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("pi-widgets is TUI-only; run pi without --mode rpc", "warning");
        return;
      }
      await openViewer(ctx.ui);
    },
  });

  // Fires immediately even mid-turn — the instant way to hop into the viewer
  // while the card is still streaming, then esc back to the transcript.
  pi.registerShortcut("ctrl+alt+d", {
    description: "Open the demo subagent viewer",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      await openViewer(ctx.ui);
    },
  });
}
