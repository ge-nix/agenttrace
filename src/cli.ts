#!/usr/bin/env node
/**
 * agenttrace — htop for your CLI coding agents.
 * Phase-0 stub: prints version and help. The TUI lands in v0.1.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

function version(): string {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version;
}

const HELP = `agenttrace v${version()}
htop for your CLI coding agents — live cost, tokens, tool-use and session timelines.

Usage:
  agenttrace              Launch the live TUI (coming in v0.1)
  agenttrace --version    Print version
  agenttrace --help       Show this help

Docs: https://github.com/ge-nix/agenttrace
`;

const arg = process.argv[2];
if (arg === "--version" || arg === "-v") {
  console.log(version());
} else {
  console.log(HELP);
}
