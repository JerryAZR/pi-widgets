/**
 * Tool-card wiring — THE reference for streaming a custom tool into a
 * StreamCard. Copy this pattern; swap FakeAgentSession for your backend.
 *
 * The contract that makes it work:
 *  - execute() fires onUpdate(...) on every backend change — that is what
 *    makes pi re-invoke renderResult on the same row with isPartial: true
 *  - renderResult keeps ONE mutable StreamCard per tool call (extension-owned
 *    Map keyed by context.toolCallId), re-syncs it from the backend on every
 *    call, and returns it — pi redraws the row in place
 *  - the final result carries details {final, output, turns}; on transcript
 *    rebuild (/resume) the Map is empty, so renderResult reconstructs the card
 *    purely from persisted details — construct + finish()
 *  - setTheme/setExpanded are re-synced every call: theme switches and the
 *    user's ctrl+o toggle flow through without extra bookkeeping
 */
import type {
  AgentToolResult,
  AgentToolUpdateCallback,
  ExtensionUIContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { StreamCard } from "../../src/index.ts";
import { FakeAgentSession } from "./fake-agent.ts";

interface DemoDetails {
  final?: boolean;
  output?: string;
  turns?: number;
}

interface RunRecord {
  session: FakeAgentSession;
  card?: StreamCard;
  pushed: number;
}

/** Builds the demo_agent tool. `sessions` collects runs for the fleet widget
 *  and viewer; `onFirstRun` receives the ExtensionUIContext once (the demo
 *  installs the fleet widget there — widget APIs need a real ui). */
export function makeDemoAgentTool(
  sessions: FakeAgentSession[],
  onFirstRun?: (ui: ExtensionUIContext) => void,
): ReturnType<typeof defineTool> {
  const records = new Map<string, RunRecord>();
  let onFirstRunFired = false;

  return defineTool({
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
      const finishFromDetails = (card: StreamCard, details?: DemoDetails): void => {
        if (details?.final === true) {
          card.finish({
            markdown: details.output,
            detail: details.turns !== undefined ? `done · ${details.turns} turns` : "done",
          });
        }
      };

      const rec = records.get(context.toolCallId);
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
      ctx: { ui: ExtensionUIContext },
    ): Promise<AgentToolResult<DemoDetails>> {
      if (onFirstRun !== undefined && !onFirstRunFired) {
        onFirstRunFired = true;
        onFirstRun(ctx.ui);
      }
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
}
