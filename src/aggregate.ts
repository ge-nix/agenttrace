import type { SessionMeta, TraceEvent } from "./types.js";
import { estimateUsd } from "./pricing.js";

export interface SessionStats {
  meta: SessionMeta;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  usd: number;
  toolCalls: number;
  events: number;
  models: Set<string>;
  lastEventTs: number;
  /** per-minute output+input token buckets, keyed by minute epoch */
  buckets: Map<number, number>;
  /** lifecycle markers (minute epoch) */
  marks: Set<number>;
  live: boolean;
}

export class Aggregator {
  sessions = new Map<string, SessionStats>();
  usdByModel = new Map<string, number>();
  toolsByName = new Map<string, number>();

  addSession(meta: SessionMeta): SessionStats {
    let s = this.sessions.get(meta.id);
    if (!s) {
      s = {
        meta,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheCreation: 0,
        usd: 0,
        toolCalls: 0,
        events: 0,
        models: new Set(),
        lastEventTs: meta.lastActiveAt ?? 0,
        buckets: new Map(),
        marks: new Set(),
        live: false,
      };
      this.sessions.set(meta.id, s);
    }
    return s;
  }

  ingest(ev: TraceEvent): void {
    const s = this.sessions.get(ev.sessionId) ?? this.addSession({ id: ev.sessionId, adapter: "?" });
    s.events++;
    if (ev.ts > s.lastEventTs) s.lastEventTs = ev.ts;
    const minute = Math.floor(ev.ts / 60_000) * 60_000;
    if (ev.type === "usage") {
      s.input += ev.tokens.input;
      s.output += ev.tokens.output;
      s.cacheRead += ev.tokens.cacheRead ?? 0;
      s.cacheCreation += ev.tokens.cacheCreation ?? 0;
      const usd = ev.usd ?? estimateUsd(ev.tokens, ev.model);
      s.usd += usd;
      if (ev.model) {
        s.models.add(ev.model);
        this.usdByModel.set(ev.model, (this.usdByModel.get(ev.model) ?? 0) + usd);
      }
      s.buckets.set(minute, (s.buckets.get(minute) ?? 0) + ev.tokens.input + ev.tokens.output);
      // cap bucket history so long sessions don't grow unbounded
      if (s.buckets.size > 720) {
        const oldest = Math.min(...s.buckets.keys());
        s.buckets.delete(oldest);
      }
    } else if (ev.type === "tool") {
      s.toolCalls++;
      this.toolsByName.set(ev.tool, (this.toolsByName.get(ev.tool) ?? 0) + 1);
    } else if (ev.type === "lifecycle") {
      s.marks.add(minute);
    }
  }

  totals() {
    let input = 0,
      output = 0,
      cacheRead = 0,
      usd = 0,
      tools = 0;
    for (const s of this.sessions.values()) {
      input += s.input;
      output += s.output;
      cacheRead += s.cacheRead;
      usd += s.usd;
      tools += s.toolCalls;
    }
    return { input, output, cacheRead, usd, tools };
  }
}
