import { promises as fsp } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Adapter, SessionMeta, TraceEvent } from "../types.js";
import { streamJsonl } from "../stream.js";

/** Where the Claude Code adapter looks. Overridable for tests. */
export interface ClaudeCodePaths {
  hiveDir: string; // contains cost-ledger.jsonl and log.jsonl
  claudeDir: string; // ~/.claude
}

export function defaultPaths(): ClaudeCodePaths {
  return {
    hiveDir: join(homedir(), "HarnessAgents", "hive"),
    claudeDir: join(homedir(), ".claude"),
  };
}

interface LedgerLine {
  agent_id?: string;
  session_id?: string;
  ts?: number;
  input?: number;
  output?: number;
  cache_read?: number;
  cache_creation?: number;
  model?: string;
  usd?: number;
}

/** Parse one hive cost-ledger line into a usage TraceEvent (null if not usable). */
export function parseLedgerLine(obj: unknown): TraceEvent | null {
  const l = obj as LedgerLine;
  if (!l || typeof l !== "object" || typeof l.session_id !== "string") return null;
  if (typeof l.input !== "number" && typeof l.output !== "number") return null;
  return {
    type: "usage",
    ts: typeof l.ts === "number" ? l.ts : 0,
    sessionId: l.session_id,
    model: typeof l.model === "string" ? l.model : undefined,
    tokens: {
      input: l.input ?? 0,
      output: l.output ?? 0,
      cacheRead: l.cache_read ?? 0,
      cacheCreation: l.cache_creation ?? 0,
    },
    usd: typeof l.usd === "number" ? l.usd : undefined,
  };
}

/** Parse one hive log.jsonl line into a lifecycle TraceEvent (null if irrelevant). */
export function parseLogLine(obj: unknown, sessionId: string): TraceEvent | null {
  const l = obj as { ts?: number; kind?: string };
  if (!l || typeof l !== "object" || typeof l.kind !== "string") return null;
  if (l.kind !== "app-start") return null; // only restarts matter for the timeline
  return { type: "lifecycle", ts: l.ts ?? 0, sessionId, kind: "start" };
}

interface TranscriptLine {
  type?: string;
  timestamp?: string;
  sessionId?: string;
  message?: {
    model?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
    content?: Array<{ type?: string; name?: string }>;
  };
}

/** Parse one Claude Code transcript line into zero or more TraceEvents.
 * Only metadata is extracted — message/tool content is never retained. */
export function parseTranscriptLine(obj: unknown, sessionId: string): TraceEvent[] {
  const l = obj as TranscriptLine;
  if (!l || typeof l !== "object") return [];
  const ts = l.timestamp ? Date.parse(l.timestamp) : NaN;
  const events: TraceEvent[] = [];
  if (l.type === "assistant" && l.message) {
    const u = l.message.usage;
    if (u && (typeof u.input_tokens === "number" || typeof u.output_tokens === "number")) {
      events.push({
        type: "usage",
        ts: Number.isFinite(ts) ? ts : 0,
        sessionId,
        model: l.message.model,
        tokens: {
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheCreation: u.cache_creation_input_tokens ?? 0,
        },
      });
    }
    if (Array.isArray(l.message.content)) {
      for (const block of l.message.content) {
        if (block && block.type === "tool_use" && typeof block.name === "string") {
          events.push({ type: "tool", ts: Number.isFinite(ts) ? ts : 0, sessionId, tool: block.name });
        }
      }
    }
  }
  return events;
}

interface IndexEntry {
  sessionId: string;
  fullPath: string;
  created?: string;
  modified?: string;
  projectPath?: string;
  firstPrompt?: string;
}

export class ClaudeCodeAdapter implements Adapter {
  id = "claude-code";
  private paths: ClaudeCodePaths;
  /** sessionId -> transcript path (populated by listSessions) */
  private transcriptPath = new Map<string, string>();
  /** sessionIds seen in the hive ledger */
  private ledgerSessions = new Set<string>();

  constructor(paths: ClaudeCodePaths = defaultPaths()) {
    this.paths = paths;
  }

  private get ledgerFile() {
    return join(this.paths.hiveDir, "cost-ledger.jsonl");
  }
  private get logFile() {
    return join(this.paths.hiveDir, "log.jsonl");
  }

  async detect(): Promise<boolean> {
    const candidates = [this.ledgerFile, join(this.paths.claudeDir, "projects")];
    for (const c of candidates) {
      try {
        await fsp.stat(c);
        return true;
      } catch {
        /* keep looking */
      }
    }
    return false;
  }

  async listSessions(): Promise<SessionMeta[]> {
    const out = new Map<string, SessionMeta>();

    // 1. Hive cost ledger — richest source. Small file, still streamed.
    try {
      for await (const obj of streamJsonl(this.ledgerFile)) {
        const l = obj as LedgerLine;
        if (!l || typeof l.session_id !== "string") continue;
        this.ledgerSessions.add(l.session_id);
        const prev = out.get(l.session_id);
        const ts = typeof l.ts === "number" ? l.ts : undefined;
        if (prev) {
          if (ts && (!prev.lastActiveAt || ts > prev.lastActiveAt)) prev.lastActiveAt = ts;
          if (ts && (!prev.startedAt || ts < prev.startedAt)) prev.startedAt = ts;
        } else {
          out.set(l.session_id, {
            id: l.session_id,
            adapter: this.id,
            startedAt: ts,
            lastActiveAt: ts,
            label: l.agent_id ? `hive:${l.agent_id}` : "hive",
          });
        }
      }
    } catch {
      /* no ledger */
    }

    // 2. Claude Code project indexes (small JSON files; safe to parse whole).
    const projectsDir = join(this.paths.claudeDir, "projects");
    let dirs: string[] = [];
    try {
      dirs = await fsp.readdir(projectsDir);
    } catch {
      /* no ~/.claude/projects */
    }
    for (const d of dirs) {
      const idxPath = join(projectsDir, d, "sessions-index.json");
      let idx: { entries?: IndexEntry[] };
      try {
        idx = JSON.parse(await fsp.readFile(idxPath, "utf8"));
      } catch {
        continue;
      }
      for (const e of idx.entries ?? []) {
        if (!e?.sessionId || !e.fullPath) continue;
        this.transcriptPath.set(e.sessionId, e.fullPath);
        if (!out.has(e.sessionId)) {
          out.set(e.sessionId, {
            id: e.sessionId,
            adapter: this.id,
            cwd: e.projectPath,
            startedAt: e.created ? Date.parse(e.created) : undefined,
            lastActiveAt: e.modified ? Date.parse(e.modified) : undefined,
            label: e.firstPrompt ? e.firstPrompt.slice(0, 40) : undefined,
          });
        }
      }
    }

    return [...out.values()].sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
  }

  async *streamEvents(sessionId: string, opts?: { follow?: boolean }): AsyncIterable<TraceEvent> {
    if (this.transcriptPath.size === 0 && this.ledgerSessions.size === 0) {
      await this.listSessions();
    }

    if (this.ledgerSessions.has(sessionId)) {
      // Hive session: usage from the ledger + lifecycle markers from log.jsonl.
      // Do a non-follow pass over log.jsonl first (small), then follow the ledger.
      try {
        for await (const obj of streamJsonl(this.logFile)) {
          const ev = parseLogLine(obj, sessionId);
          if (ev) yield ev;
        }
      } catch {
        /* no log file */
      }
      for await (const obj of streamJsonl(this.ledgerFile, { follow: opts?.follow })) {
        const ev = parseLedgerLine(obj);
        if (ev && ev.type === "usage" && ev.sessionId === sessionId) yield ev;
      }
      // The ledger carries no tool-call data — pull tool events from the transcript,
      // if this session also has one, so hive sessions still show tool-call counts.
      const transcript = this.transcriptPath.get(sessionId);
      if (transcript) {
        for await (const obj of streamJsonl(transcript, { follow: opts?.follow })) {
          for (const ev of parseTranscriptLine(obj, sessionId)) {
            if (ev.type === "tool") yield ev;
          }
        }
      }
      return;
    }

    const path = this.transcriptPath.get(sessionId);
    if (!path) return;
    for await (const obj of streamJsonl(path, { follow: opts?.follow })) {
      for (const ev of parseTranscriptLine(obj, sessionId)) yield ev;
    }
  }
}
