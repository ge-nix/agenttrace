/** Core adapter seam — every agent CLI gets one adapter that normalizes
 * its on-disk telemetry into TraceEvents. The core/TUI knows only this. */

export interface Adapter {
  /** e.g. "claude-code" */
  id: string;
  /** true if this adapter's data source exists on this machine/project */
  detect(): Promise<boolean>;
  /** enumerate known sessions (cheap; reads indexes, not transcripts) */
  listSessions(): Promise<SessionMeta[]>;
  /** stream normalized events for a session; follow=true tails live appends */
  streamEvents(sessionId: string, opts?: { follow?: boolean }): AsyncIterable<TraceEvent>;
}

export interface SessionMeta {
  id: string;
  adapter: string;
  cwd?: string;
  startedAt?: number; // ms epoch
  lastActiveAt?: number;
  label?: string;
}

export interface UsageTokens {
  input: number;
  output: number;
  cacheRead?: number;
  cacheCreation?: number;
}

export type TraceEvent =
  | {
      type: "usage";
      ts: number;
      sessionId: string;
      model?: string;
      tokens: UsageTokens;
      usd?: number;
    }
  | { type: "tool"; ts: number; sessionId: string; tool: string }
  | { type: "lifecycle"; ts: number; sessionId: string; kind: "start" | "end" | string };
