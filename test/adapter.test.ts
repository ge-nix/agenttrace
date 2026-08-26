import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseLedgerLine,
  parseLogLine,
  parseTranscriptLine,
} from "../dist/adapters/claude-code.js";
import { estimateUsd, priceFor } from "../dist/pricing.js";
import type { TraceEvent } from "../dist/types.js";

test("parseLedgerLine maps a hive ledger row to a usage event with authoritative usd", () => {
  const ev = parseLedgerLine({
    agent_id: "god",
    session_id: "abc",
    ts: 1000,
    input: 10,
    output: 20,
    cache_read: 5,
    cache_creation: 7,
    model: "claude-opus-4-8",
    usd: 0.5,
  });
  assert.ok(ev && ev.type === "usage");
  assert.equal(ev.sessionId, "abc");
  assert.equal(ev.usd, 0.5);
  assert.deepEqual(ev.tokens, { input: 10, output: 20, cacheRead: 5, cacheCreation: 7 });
  assert.equal(ev.model, "claude-opus-4-8");
});

test("parseLedgerLine rejects malformed rows", () => {
  assert.equal(parseLedgerLine(null), null);
  assert.equal(parseLedgerLine({ foo: 1 }), null);
  assert.equal(parseLedgerLine({ session_id: "x" }), null);
});

test("parseLogLine maps app-start to lifecycle start and drops other kinds", () => {
  const ev = parseLogLine({ ts: 42, kind: "app-start", version: "0.4.5" }, "s1");
  assert.deepEqual(ev, { type: "lifecycle", ts: 42, sessionId: "s1", kind: "start" });
  assert.equal(parseLogLine({ ts: 42, kind: "drop" }, "s1"), null);
  assert.equal(parseLogLine("junk", "s1"), null);
});

test("parseTranscriptLine extracts usage + tool events from an assistant message", () => {
  const line = {
    type: "assistant",
    timestamp: "2026-08-25T08:22:18.815Z",
    message: {
      model: "claude-sonnet-5",
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 8,
      },
      content: [
        { type: "text", text: "SECRET CONTENT" },
        { type: "tool_use", name: "Bash", input: { command: "ls" } },
        { type: "tool_use", name: "Read" },
      ],
    },
  };
  const events: TraceEvent[] = parseTranscriptLine(line, "s2");
  assert.equal(events.length, 3);
  const usage = events[0];
  assert.ok(usage.type === "usage");
  assert.equal(usage.model, "claude-sonnet-5");
  assert.deepEqual(usage.tokens, { input: 100, output: 50, cacheRead: 30, cacheCreation: 8 });
  assert.equal(usage.usd, undefined); // no source cost -> core estimates later
  assert.deepEqual(
    events.slice(1).map((e) => (e.type === "tool" ? e.tool : null)),
    ["Bash", "Read"],
  );
  // never retain content
  assert.equal(JSON.stringify(events).includes("SECRET"), false);
});

test("parseTranscriptLine ignores non-assistant lines", () => {
  assert.deepEqual(parseTranscriptLine({ type: "file-history-snapshot" }, "s"), []);
  assert.deepEqual(parseTranscriptLine({ type: "user", message: { content: "hi" } }, "s"), []);
  assert.deepEqual(parseTranscriptLine(null, "s"), []);
});

test("estimateUsd uses the per-model price table", () => {
  const usd = estimateUsd({ input: 1_000_000, output: 0 }, "claude-sonnet-5");
  assert.equal(usd, 3);
  assert.equal(priceFor("claude-opus-4-8").output, 75);
  // unknown model falls back to sonnet-class pricing
  assert.equal(priceFor("gpt-x").input, 3);
});
