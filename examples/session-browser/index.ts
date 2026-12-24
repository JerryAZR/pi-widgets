/**
 * Session browser demo — browse existing pi sessions in the read-only
 * SessionViewer. A good test bed for real-world transcripts without a live
 * subagent.
 *
 * Run with: pi -e ./examples/session-browser/index.ts
 * Then use: /demo-sessions [filter]
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import {
  SessionManager,
  type SessionEntry,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";
import {
  SessionViewer,
  type LiveSessionSource,
  type ViewerMessage,
} from "../../src/index.ts";
import { sanitizeSingleLine } from "../../src/sanitize.ts";

const DEFAULT_LIMIT = 20;

function oneLine(value: string): string {
  return sanitizeSingleLine(value).replace(/\s+/g, " ").trim();
}

function truncate(value: string, max: number): string {
  const line = oneLine(value);
  if (line.length <= max) return line;
  return `${line.slice(0, max - 1)}…`;
}

function formatWhen(date: Date): string {
  if (Number.isNaN(date.getTime())) return "unknown date";
  return date.toISOString().slice(0, 16).replace("T", " ");
}

export function sessionLabel(info: SessionInfo): string {
  const name = info.name !== undefined && info.name !== ""
    ? oneLine(info.name)
    : truncate(info.firstMessage || "(empty session)", 80);
  const cwd = truncate(info.cwd || "(no cwd)", 36);
  return `${name} · ${cwd} · ${formatWhen(info.modified)} · ${info.messageCount} msgs [${info.id.slice(0, 8)}]`;
}

/**
 * Project session branch entries into the structural ViewerMessage shapes.
 * Metadata entries are skipped; compaction/branch/custom entries are kept so
 * the transcript reads in order.
 */
export function entriesToViewerMessages(
  entries: readonly SessionEntry[],
): ViewerMessage[] {
  const messages: ViewerMessage[] = [];
  for (const entry of entries) {
    switch (entry.type) {
      case "message":
        messages.push(entry.message as unknown as ViewerMessage);
        break;
      case "compaction":
        messages.push({
          role: "compactionSummary",
          summary: entry.summary,
          content: entry.summary,
        } as unknown as ViewerMessage);
        break;
      case "branch_summary":
        messages.push({
          role: "branchSummary",
          summary: entry.summary,
          content: entry.summary,
        } as unknown as ViewerMessage);
        break;
      case "custom_message":
        messages.push({
          role: "custom",
          customType: entry.customType,
          content: entry.content,
          display: entry.display,
        } as unknown as ViewerMessage);
        break;
      default:
        break;
    }
  }
  return messages;
}

export function loadSessionMessages(sessionPath: string): ViewerMessage[] {
  const manager = SessionManager.open(sessionPath);
  return entriesToViewerMessages(manager.getBranch());
}

/** List recent sessions across all project directories, optionally filtered. */
export async function listRecentSessions(
  filter: string,
  limit = DEFAULT_LIMIT,
): Promise<SessionInfo[]> {
  const query = filter.trim().toLowerCase();
  const all = await SessionManager.listAll();
  const matches = query === ""
    ? all
    : all.filter((info) => {
        const haystack = `${info.name ?? ""}\n${info.cwd}\n${info.firstMessage}\n${info.id}`.toLowerCase();
        return haystack.includes(query);
      });
  return matches
    .sort((a, b) => b.modified.getTime() - a.modified.getTime())
    .slice(0, limit);
}

export async function openSessionViewer(
  ui: ExtensionUIContext,
  info: SessionInfo,
): Promise<void> {
  const messages = loadSessionMessages(info.path);
  // View-only demo: submitted text is held in a local steering queue so the
  // demo can show the queued-steer container. Ctrl+X clears the demo queue.
  const queuedSteers: string[] = [];
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const source: LiveSessionSource = {
    messages,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    queuedMessages: () => queuedSteers.map((text) => ({ kind: "steering" as const, text })),
  };
  const title = info.name !== undefined && info.name !== ""
    ? `session ${info.name}`
    : `session ${info.id.slice(0, 8)}`;
  const subtitle = `${info.cwd || "(no cwd)"} · ${formatWhen(info.modified)} · ${info.messageCount} messages`;

  await ui.custom<undefined>(
    (tui, theme, keybindings, done) => new SessionViewer({
      title,
      subtitle: () => subtitle,
      status: () => "recorded",
      source,
      theme,
      keybindings,
      tui,
      done: () => done(undefined),
      onSend: (message) => {
        const text = message.trim();
        if (text === "") return;
        queuedSteers.push(text);
        notify();
      },
      onStop: () => {
        if (queuedSteers.length === 0) return;
        queuedSteers.length = 0;
        notify();
      },
    }),
    {
      overlay: true,
      overlayOptions: {
        anchor: "top-left",
        width: "100%",
        maxHeight: "100%",
        margin: 0,
      },
    },
  );
}

export default function registerSessionBrowser(pi: ExtensionAPI): void {
  pi.registerCommand("demo-sessions", {
    description: "Browse existing pi sessions in a SessionViewer (optional filter)",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("The session browser requires interactive TUI mode.", "warning");
        return;
      }
      let sessions: SessionInfo[];
      try {
        sessions = await listRecentSessions(args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Could not load sessions: ${message}`, "error");
        return;
      }
      if (sessions.length === 0) {
        ctx.ui.notify(
          args.trim() === ""
            ? "No pi sessions found."
            : `No sessions matched "${args.trim()}".`,
          "info",
        );
        return;
      }
      const labels = sessions.map(sessionLabel);
      const choice = await ctx.ui.select("Open a pi session (read-only):", labels);
      if (choice === undefined) return;
      const selected = sessions[labels.indexOf(choice)];
      if (selected === undefined) return;
      try {
        await openSessionViewer(ctx.ui, selected);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Could not open session: ${message}`, "error");
      }
    },
  });
}
