/** Raw committed-message structural compatibility; live output needs a streamingMessage adapter. */
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { LiveSessionSource } from "../src/types.js";

declare const session: AgentSession;
export const source: LiveSessionSource = session;
