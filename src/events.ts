// events.ts - the "state stream". Everything the browser needs to know is one of these events.
// The server sends them over Server-Sent Events (SSE); the browser turns them into animation.

export type AgentState = "idle" | "working" | "waiting_approval";

export type OfficeEvent =
  // An agent changed state, got a new task, or produced output
  | { type: "agent"; name: string; state?: AgentState; task?: string; output?: string; bubble?: string }
  // Work moved from one agent to another (the browser animates a paper flying between desks)
  | { type: "handoff"; from: string; to: string; what: string }
  // A line for the activity log
  | { type: "log"; text: string }
  // Token / call counters
  | { type: "stats"; calls: number; tokens: number; maxCalls: number; maxTokens: number }
  // The whole run started or finished
  | { type: "run"; status: "idle" | "running" | "finished"; topic?: string; result?: string; stopReason?: string };

export type Emit = (event: OfficeEvent) => void;
