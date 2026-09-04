/**
 * pi-widgets showcase — /widgets [name]
 *
 * Run with:  pi -e ./examples/showcase/index.ts
 *
 * `/widgets`            — pick a demo with the library's own select widget
 * `/widgets <name>`     — open one directly (Tab autocompletes names)
 *
 * Every result prints into the transcript as an entry showing the literal
 * result shape (kind / value / annotation), so result conventions can be
 * reviewed by eye.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { Text } from "@earendil-works/pi-tui";
// jiti loads TS directly, so the showcase imports library source — no build step.
import { multiSelect, select } from "../../src/index.ts";

interface WidgetDemo {
  name: string;
  description: string;
  run: (pi: ExtensionAPI, ctx: ExtensionCommandContext) => Promise<unknown>;
}

const demos: WidgetDemo[] = [
  {
    name: "select",
    description: "plain select, string items (drop-in for ctx.ui.select)",
    run: async (_pi, ctx) => select(ctx.ui, "Pick one:", ["alpha", "beta", "gamma"]),
  },
  {
    name: "select-annotate",
    description: "rich items + Tab-to-annotate",
    run: async (_pi, ctx) =>
      select(
        ctx.ui,
        "Deploy target:",
        [
          { value: "prod", label: "Production", description: "serves real traffic" },
          { value: "staging", label: "Staging", description: "pre-prod validation" },
          { value: "dev", label: "Dev", description: "personal sandbox" },
        ],
        { annotate: true },
      ),
  },
  {
    name: "select-rich",
    description: "notice + preview body + danger tone",
    run: async (_pi, ctx) =>
      select(
        ctx.ui,
        "Deploy target:",
        [
          { value: "prod", label: "Production", description: "serves real traffic", tone: "danger" },
          { value: "staging", label: "Staging", description: "pre-prod validation" },
        ],
        {
          annotate: true,
          notice: "2 deployments this week; last one rolled back",
          body: new Text(ctx.ui.theme.fg("dim", "preview: 14 files changed, 3 services"), 1, 0),
        },
      ),
  },
  {
    name: "select-timeout",
    description: "annotation + auto-cancel after a 5s countdown",
    run: async (_pi, ctx) =>
      select(ctx.ui, "Quick! Pick:", ["yes", "no"], { annotate: true, timeout: 5000 }),
  },
  {
    name: "multi-select",
    description: "space/1-9 toggle rows, Tab adds a note (or none)",
    run: async (_pi, ctx) =>
      multiSelect(
        ctx.ui,
        "Which services to restart?",
        [
          { value: "api", label: "API", description: "stateless" },
          { value: "worker", label: "Worker", description: "drains jobs first" },
          { value: "db", label: "Database", description: "requires maintenance window", tone: "danger" },
        ],
      ),
  },
];

const RESULT_ENTRY_TYPE = "pi-widgets.demo-result";

export default function (pi: ExtensionAPI): void {
  pi.registerEntryRenderer(RESULT_ENTRY_TYPE, (entry, _options, theme) => {
    const data = entry.data as { widget: string; result: unknown };
    const lines = [theme.fg("accent", theme.bold(`◆ pi-widgets · ${data.widget}`))];
    const r = data.result as Record<string, unknown> | null;
    if (r !== null && typeof r === "object" && typeof r["kind"] === "string") {
      const kindColor = r["kind"] === "cancel" ? "warning" : "success";
      lines.push(
        `  ${theme.fg("muted", "kind:       ")}${theme.fg(kindColor, JSON.stringify(r["kind"]))}`,
      );
      if ("value" in r) {
        lines.push(`  ${theme.fg("muted", "value:      ")}${JSON.stringify(r["value"])}`);
      }
      if ("values" in r) {
        lines.push(`  ${theme.fg("muted", "values:     ")}${JSON.stringify(r["values"])}`);
      }
      if ("index" in r) {
        lines.push(`  ${theme.fg("muted", "index:      ")}${String(r["index"])}`);
      }
      if ("indexes" in r) {
        lines.push(`  ${theme.fg("muted", "indexes:    ")}${JSON.stringify(r["indexes"])}`);
      }
      if ("annotation" in r) {
        lines.push(
          `  ${theme.fg("muted", "annotation: ")}${theme.fg("dim", JSON.stringify(r["annotation"]))}`,
        );
      }
    } else {
      lines.push(`  ${theme.fg("dim", JSON.stringify(data.result))}`);
    }
    return new Text(lines.join("\n"), 0, 0);
  });

  pi.registerCommand("widgets", {
    description: "Open a pi-widgets demo widget",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const items: AutocompleteItem[] = demos.map((d) => ({
        value: d.name,
        label: d.name,
        description: d.description,
      }));
      const filtered = items.filter((i) => i.value.startsWith(prefix));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("pi-widgets is TUI-only; run pi without --mode rpc", "warning");
        return;
      }

      const arg = args.trim();
      let demo = arg === "" ? undefined : demos.find((d) => d.name === arg);
      if (arg !== "" && demo === undefined) {
        ctx.ui.notify(`Unknown widget: ${arg}`, "warning");
        return;
      }

      if (demo === undefined) {
        // Dogfood: the demo picker is the select widget itself.
        const picked = await select(
          ctx.ui,
          "Widget to try:",
          demos.map((d) => ({ value: d.name, label: d.name, description: d.description })),
        );
        if (picked.kind !== "choice") return;
        demo = demos.find((d) => d.name === picked.value);
        if (demo === undefined) return;
      }

      const result = await demo.run(pi, ctx);
      if (result === undefined) {
        ctx.ui.notify(`✓ ${demo.name}: completed (no result)`, "info");
        return;
      }
      pi.appendEntry(RESULT_ENTRY_TYPE, { widget: demo.name, result });
    },
  });
}
