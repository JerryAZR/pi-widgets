/**
 * Demo scaffolding — a scripted in-process "agent session".
 *
 * NO REFERENCE VALUE for wiring: the orchestration here is a canned script
 * (no model, no agent loop). Its only job is to implement LiveSessionSource
 * convincingly — a mutable messages array plus subscribe/notify — while
 * executing pi's real read-only tools (find/read/grep/ls) so the transcript
 * the widgets render contains genuine calls and results.
 *
 * For the wiring this demo exists to showcase, see index.ts (composition)
 * and tool-card.ts (StreamCard renderResult pattern). Footer navigation is
 * owned by a footer host (e.g. pi-modular-footer), not by this view library.
 * A real backend replaces this
 * file with an SDK AgentSession, which satisfies the committed-message seam
 * structurally (`session.subscribe(cb)` / `session.messages`). Append
 * `session.state.streamingMessage` with message_end deduplication for live output.
 */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type {
  LiveSessionSource,
  QueuedViewerMessage,
  ViewerContentBlock,
  ViewerMessage,
} from "../../src/index.ts";

const cwd = process.cwd();

// pi's real read-only tools, local-filesystem backed. The script executes
// them directly (no model); the tools never touch their ExtensionContext.
const findTool = createFindToolDefinition(cwd);
const readTool = createReadToolDefinition(cwd);
const grepTool = createGrepToolDefinition(cwd);
const lsTool = createLsToolDefinition(cwd);

interface DemoMessage extends ViewerMessage {
  content: ViewerContentBlock[];
  toolCallId?: string;
  toolName?: string;
}

/** Scripted in-process "agent session": real tool calls, canned orchestration. */
export class FakeAgentSession implements LiveSessionSource {
  readonly messages: DemoMessage[] = [];
  /** One-line event log feeding the tool card's tail window. */
  readonly events: string[] = [];
  /** Current activity line for the tool card (`⎿ …`). */
  activity = "starting";
  task = "";
  running = false;
  aborted = false;
  turnCount = 0;
  private readonly listeners = new Set<() => void>();
  private stopped = false;
  private nextToolCallId = 1;
  private readonly queuedSteers: string[] = [];

  constructor(private readonly stepDelayMs = 200) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  queuedMessages(): readonly QueuedViewerMessage[] {
    return this.queuedSteers.map((text) => ({ kind: "steering" as const, text }));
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

  /** Slower pause used between review lines — the phase meant for watching. */
  private async pause(): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      if (!(await this.alive())) return false;
    }
    return true;
  }

  private async streamText(message: DemoMessage, full: string, chunk = 8): Promise<void> {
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

  private assistant(): DemoMessage {
    const message: DemoMessage = { role: "assistant", content: [] };
    this.messages.push(message);
    return message;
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
      id: toolCallId,
      name: toolName,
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
      this.messages.push({ role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: true });
      this.turnCount++;
      return text;
    }
    const text = result.content
      .filter((block) => block.type === "text")
      .map((block) => (block as { text: string }).text)
      .join("\n");
    this.messages.push({
      role: "toolResult",
      toolCallId,
      toolName,
      content: text === "" ? [] : [{ type: "text", text }],
    });
    this.turnCount++;
    return text;
  }

  /** Run the canned script; resolves with the final markdown summary. */
  async run(task: string): Promise<string> {
    this.task = task;
    this.running = true;
    this.messages.push({ role: "user", content: [{ type: "text", text: task }] });
    this.notify(`> ${task}`);
    this.activity = "thinking";
    if (!(await this.alive())) return this.abort();

    let message = this.assistant();
    message.content.push({ type: "thinking", thinking: "planning" });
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
    if (!(await this.drainSteers())) return this.abort();

    // grep → real content search
    const grepText = await this.callTool("grep", { pattern: "export", path: "src", limit: 15 });
    if (this.stopped) return this.abort();
    this.notify(`⎿ ${countLines(grepText)} matches`);

    // ls → real directory listing
    const lsText = await this.callTool("ls", { path: "." });
    if (this.stopped) return this.abort();
    this.notify(`⎿ ${countLines(lsText)} entries`);

    // review phase — streams real findings line by line, slowly: this is the
    // window where you watch the card tail scroll and hop into the viewer
    this.activity = "reviewing findings";
    const findings = this.assistant();
    const findingsBlock = { type: "text" as const, text: "### Findings\n\n" };
    findings.content.push(findingsBlock);
    const reviewLines = [
      ...grepText.split("\n").filter((l) => l.includes(":")).slice(0, 10),
      ...findText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "" && !l.startsWith("["))
        .slice(0, 8)
        .map((l) => `src/${l}`),
      ...lsText.split("\n").map((l) => l.trim()).filter((l) => l !== "").slice(0, 8),
    ];
    for (const [i, line] of reviewLines.entries()) {
      if (this.stopped) return this.abort();
      this.activity = `reviewing ${i + 1}/${reviewLines.length}`;
      findingsBlock.text += `${line}\n`;
      this.notify(line.length > 60 ? `${line.slice(0, 57)}…` : line);
      // eslint-disable-next-line no-await-in-loop
      if (!(await this.pause())) return this.abort();
      if (i > 0 && i % 4 === 0 && !(await this.drainSteers())) return this.abort();
    }
    if (!(await this.drainSteers())) return this.abort();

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
    if (!(await this.drainSteers())) return this.abort();
    this.activity = "done";
    this.running = false;
    return summary;
  }

  private abort(): string {
    this.activity = "stopped";
    this.running = false;
    this.aborted = true;
    this.queuedSteers.length = 0;
    this.assistant().content.push({ type: "text", text: "Stopped before finishing." });
    this.notify("stopped");
    return "Stopped before finishing.";
  }

  /** Deliver queued steers at a scripted checkpoint, like the SDK turn boundary. */
  private async drainSteers(): Promise<boolean> {
    while (this.queuedSteers.length > 0 && !this.stopped) {
      const text = this.queuedSteers.shift()!;
      this.messages.push({ role: "user", content: [{ type: "text", text }] });
      this.notify(`> ${text}`);
      this.activity = "steering";
      await this.streamText(this.assistant(), `Noted: *${text}*. Adjusting course.`);
      this.activity = "responding";
    }
    return !this.stopped;
  }

  /** Queue a mid-run correction; delivered at the next scripted checkpoint. */
  async steer(message: string): Promise<void> {
    const text = message.trim();
    if (text === "") return;
    if (!this.running) {
      throw new Error("Agent is not running; steering is only accepted while its task is in progress.");
    }
    this.queuedSteers.push(text);
    this.activity = "steering queued";
    this.notify(`queued steer: ${text}`);
  }
}

function countLines(text: string): number {
  return text.split("\n").filter((l) => l.trim() !== "").length;
}
