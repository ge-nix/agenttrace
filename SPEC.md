# agenttrace — v1 Spec

## Summary

**agenttrace is htop for CLI coding agents.** It's a terminal dashboard that watches the local telemetry that agent CLIs (Claude Code first) already write to disk, and renders live token usage, dollar cost, tool-call activity, and a session timeline — per session and per model — with zero configuration. Run `npx agenttrace` in any directory and see what your agents are burning, right now.

## v1 Scope

- **Claude Code adapter, end-to-end.** Discover sessions, tail live usage, and roll up tokens/cost/tool calls.
- **TUI** (see layout below): sessions table, usage/cost rollups, activity timeline, auto-refreshing.
- **Distribution:** `npx agenttrace` and `npm i -g agenttrace` (Node ≥ 18, single package, no native deps).
- **License:** MIT.

## Adapter Interface

Adapters are the plugin seam. Each agent CLI (Claude Code, Codex, Gemini CLI, …) gets one adapter that normalizes its on-disk telemetry into a common event schema. The core/TUI knows only this interface:

```ts
interface Adapter {
  /** e.g. "claude-code" */
  id: string;
  /** true if this adapter's data source exists on this machine/project */
  detect(): Promise<boolean>;
  /** enumerate known sessions (cheap; reads indexes, not transcripts) */
  listSessions(): Promise<SessionMeta[]>;
  /** stream normalized events for a session; follow=true tails live appends */
  streamEvents(sessionId: string, opts?: { follow?: boolean }): AsyncIterable<TraceEvent>;
}

interface SessionMeta {
  id: string;
  adapter: string;
  cwd?: string;
  startedAt?: number;   // ms epoch
  lastActiveAt?: number;
  label?: string;       // human-friendly title if the source has one
}

type TraceEvent =
  | { type: "usage"; ts: number; sessionId: string; model?: string;
      tokens: { input: number; output: number; cacheRead?: number; cacheCreation?: number };
      usd?: number }                                   // cost if source provides it, else core estimates
  | { type: "tool"; ts: number; sessionId: string; tool: string }
  | { type: "lifecycle"; ts: number; sessionId: string; kind: "start" | "end" | string };
```

Rules: events are emitted in file order; adapters never load whole files into memory; unknown source fields are dropped, not passed through. Cost precedence: source-provided `usd` wins; otherwise core estimates from tokens × a bundled per-model price table.

## Claude Code Adapter — Sources

Read, in order of preference:

1. **Hive cost ledger** — `~/HarnessAgents/hive/cost-ledger.jsonl` (if present). One JSON object per line: `agent_id`, `session_id`, `ts` (ms epoch), `input`, `output`, `cache_read`, `cache_creation` (token counts), `model`, `usd`. Richest source: emit one `usage` event per line with authoritative cost. Small file; still read line-by-line.
2. **Hive event log** — `~/HarnessAgents/hive/log.jsonl`: `ts`, `kind` (`app-start`, `drop`, …). Mapped to `lifecycle` events for the timeline (an `app-start` marks a restart/build switch).
3. **Claude Code project data** — `~/.claude/projects/<url-encoded-cwd>/`:
   - `sessions-index.json` → `listSessions()` (small; safe to parse whole).
   - per-session `*.jsonl` transcripts → **streamed only** (see below). Each assistant message carries `message.usage` with `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, plus `model`; tool_use blocks yield `tool` events (name + count only — never content).
4. **Coarse fallbacks** — `~/.claude/history.jsonl` and `~/.claude/stats-cache.json` when no per-session data exists (rollups only, no timeline).

**Safe streaming:** transcripts can be tens of MB. The adapter opens them with `fs.createReadStream` + `readline`, parses each line independently (skipping malformed lines), keeps only the extracted event, and never buffers the file. Live mode watches the file (fs.watch with polling fallback) and resumes from the last byte offset. Message/tool *content* is never retained or displayed — tokens, costs, names, and timestamps only.

## TUI Layout

```
┌ agenttrace ── claude-code ── $4.12 today ─────────────────────────────┐
│ SESSIONS                        │ TOTALS                              │
│ ID       MODEL     TOK▲   USD  ⏱│ input / output / cache-read tokens  │
│ a1b2 ▶  opus-4-8  412k  $2.10 2m│ cost by model (bar per model)       │
│ c3d4    sonnet-5  118k  $0.44 1h│ tool calls by name (top 5)          │
├─────────────────────────────────┴─────────────────────────────────────┤
│ TIMELINE (selected session): time-bucketed sparkline of tokens/min,   │
│ with lifecycle markers (app-start ▲) and recent events scrolling      │
├───────────────────────────────────────────────────────────────────────┤
│ q quit  ↑↓ select  enter focus session  f follow live  s sort column  │
└───────────────────────────────────────────────────────────────────────┘
```

Left pane: session table (sortable by tokens/cost/recency; ▶ marks live sessions). Right pane: aggregate rollups. Bottom: timeline + event feed for the selected session. Refresh ~1s in follow mode.

## Non-Goals (v1)

- No adapters beyond Claude Code (interface ships; codex/gemini later).
- No message or code content display — metadata and numbers only.
- No network calls, telemetry upload, or hosted dashboard; purely local read-only.
- No writing to or managing agent sessions (observe, never mutate).
- No historical database — recomputed from source files each run.
- No Windows-specific testing (best-effort; macOS/Linux are the targets).
