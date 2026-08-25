#!/usr/bin/env node
/**
 * agenttrace — htop for your CLI coding agents.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ClaudeCodeAdapter } from "./adapters/claude-code.js";
import { runTui, runOnce } from "./tui.js";

function version(): string {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version;
}

const HELP = `agenttrace v${version()}
htop for your CLI coding agents — live cost, tokens, tool-use and session timelines.

Usage:
  agenttrace              Launch the live TUI
  agenttrace --once       Print a one-shot snapshot and exit (also used when stdout is not a TTY)
  agenttrace --version    Print version
  agenttrace --help       Show this help

Keys (TUI):
  q quit   ↑/↓ select session   s cycle sort (recent/tokens/cost)   f toggle follow

Data sources (read-only, local): the hive cost ledger (~/HarnessAgents/hive/) when
present, and Claude Code session data (~/.claude/projects/). Transcripts are
streamed line-by-line; message content is never read or displayed.

Docs: https://github.com/ge-nix/agenttrace
`;

async function main() {
  const arg = process.argv[2];
  if (arg === "--version" || arg === "-v") {
    console.log(version());
    return;
  }
  if (arg === "--help" || arg === "-h") {
    console.log(HELP);
    return;
  }

  const adapter = new ClaudeCodeAdapter();
  if (!(await adapter.detect())) {
    console.error("agenttrace: no supported agent data found (looked for Claude Code in ~/.claude).");
    process.exitCode = 1;
    return;
  }

  if (arg === "--once" || !process.stdout.isTTY) {
    await runOnce(adapter);
    return;
  }
  await runTui(adapter);
}

main().catch((err) => {
  console.error("agenttrace:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
