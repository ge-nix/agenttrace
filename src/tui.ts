import { emitKeypressEvents } from "node:readline";
import type { Adapter, SessionMeta } from "./types.js";
import { Aggregator, type SessionStats } from "./aggregate.js";

const ESC = "\x1b[";
const ALT_ON = `${ESC}?1049h${ESC}?25l`;
const ALT_OFF = `${ESC}?25h${ESC}?1049l`;
const CLEAR = `${ESC}2J${ESC}H`;
const BOLD = `${ESC}1m`;
const DIM = `${ESC}2m`;
const INV = `${ESC}7m`;
const GREEN = `${ESC}32m`;
const YELLOW = `${ESC}33m`;
const CYAN = `${ESC}36m`;
const RESET = `${ESC}0m`;

const SPARK = "▁▂▃▄▅▆▇█";
const LIVE_WINDOW_MS = 5 * 60_000;

type SortKey = "tokens" | "usd" | "recent";

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return Math.round(n / 1_000) + "k";
  return String(n);
}

export function fmtUsd(n: number): string {
  return "$" + (n >= 100 ? n.toFixed(0) : n.toFixed(2));
}

export function fmtAgo(ts: number, now = Date.now()): string {
  if (!ts) return "-";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return s + "s";
  if (s < 3600) return Math.round(s / 60) + "m";
  if (s < 86400) return Math.round(s / 3600) + "h";
  return Math.round(s / 86400) + "d";
}

function pad(s: string, w: number, right = false): string {
  const t = s.length > w ? s.slice(0, w - 1) + "…" : s;
  return right ? t.padStart(w) : t.padEnd(w);
}

export function sparkline(buckets: Map<number, number>, width: number, now = Date.now()): string {
  if (buckets.size === 0) return DIM + "·".repeat(width) + RESET;
  const end = Math.floor(now / 60_000) * 60_000;
  const start = end - (width - 1) * 60_000;
  const vals: number[] = [];
  for (let t = start; t <= end; t += 60_000) vals.push(buckets.get(t) ?? 0);
  const max = Math.max(...vals, 1);
  return vals
    .map((v) => (v === 0 ? DIM + "·" + RESET : GREEN + SPARK[Math.min(7, Math.floor((v / max) * 7.999))] + RESET))
    .join("");
}

export async function runTui(adapter: Adapter): Promise<void> {
  const agg = new Aggregator();
  const out = process.stdout;
  const controllers: AbortController[] = [];
  let selected = 0;
  let sortKey: SortKey = "recent";
  let follow = true;
  let status = "scanning sessions…";

  const sessions = await adapter.listSessions();
  for (const m of sessions) agg.addSession(m);

  // Backfill + tail: follow the most recent sessions, backfill the rest once.
  const FOLLOW_N = 8;
  const BACKFILL_N = 40;
  const pump = async (meta: SessionMeta, doFollow: boolean) => {
    const ctrl = new AbortController();
    controllers.push(ctrl);
    try {
      for await (const ev of adapter.streamEvents(meta.id, { follow: doFollow })) {
        agg.ingest(ev);
        if (ctrl.signal.aborted) break;
      }
    } catch {
      /* session file vanished — ignore */
    }
  };
  const recent = sessions.slice(0, BACKFILL_N);
  let done = 0;
  const scans = recent.map((m, i) =>
    pump(m, i < FOLLOW_N).then(() => {
      done++;
      status = done >= recent.length - FOLLOW_N ? "" : `backfilling ${done}/${recent.length}…`;
    }),
  );
  void scans;
  if (sessions.length > BACKFILL_N) status = `showing ${BACKFILL_N} most recent of ${sessions.length} sessions`;

  const sorted = (): SessionStats[] => {
    const arr = [...agg.sessions.values()];
    const now = Date.now();
    for (const s of arr) s.live = now - s.lastEventTs < LIVE_WINDOW_MS;
    switch (sortKey) {
      case "tokens":
        return arr.sort((a, b) => b.input + b.output - (a.input + a.output));
      case "usd":
        return arr.sort((a, b) => b.usd - a.usd);
      default:
        return arr.sort((a, b) => b.lastEventTs - a.lastEventTs);
    }
  };

  const render = () => {
    const cols = out.columns || 100;
    const rows = out.rows || 30;
    const now = Date.now();
    const list = sorted();
    if (selected >= list.length) selected = Math.max(0, list.length - 1);
    const totals = agg.totals();

    const lines: string[] = [];
    const title = ` agenttrace ── ${adapter.id} ── ${fmtUsd(totals.usd)} total ${follow ? "── ● live" : ""} `;
    lines.push(BOLD + CYAN + "┌" + pad(title, cols - 2, false).replace(/ +$/, (m) => "─".repeat(m.length)) + "┐" + RESET);

    const leftW = Math.min(58, cols - 32);
    const tableRows = Math.max(4, rows - 12);

    // header
    lines.push(
      BOLD +
        pad("  ID", 10) +
        pad("MODEL", 12) +
        pad("TOK", 7, true) +
        pad("USD", 8, true) +
        pad("TOOLS", 6, true) +
        pad("AGE", 5, true) +
        RESET +
        DIM +
        "  │ TOTALS" +
        RESET,
    );

    const right: string[] = [];
    right.push(`in ${fmtTokens(totals.input)} · out ${fmtTokens(totals.output)} · cache ${fmtTokens(totals.cacheRead)}`);
    right.push(`tool calls: ${totals.tools}`);
    right.push("");
    const models = [...agg.usdByModel.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const maxUsd = Math.max(...models.map((m) => m[1]), 0.01);
    for (const [model, usd] of models) {
      const barW = Math.max(1, Math.round((usd / maxUsd) * 12));
      right.push(`${pad(model.replace(/^claude-/, ""), 12)} ${YELLOW}${"█".repeat(barW)}${RESET} ${fmtUsd(usd)}`);
    }
    right.push("");
    const tools = [...agg.toolsByName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    for (const [name, n] of tools) right.push(DIM + `${pad(name, 14)} ×${n}` + RESET);

    for (let i = 0; i < tableRows; i++) {
      const s = list[i];
      let left: string;
      if (s) {
        const mark = s.live ? GREEN + "▶" + RESET : " ";
        const model = [...s.models][0]?.replace(/^claude-/, "") ?? s.meta.label?.slice(0, 11) ?? "?";
        const row =
          `${mark} ` +
          pad(s.meta.id.slice(0, 8), 9) +
          pad(model, 12) +
          pad(fmtTokens(s.input + s.output), 7, true) +
          pad(fmtUsd(s.usd), 8, true) +
          pad(String(s.toolCalls), 6, true) +
          pad(fmtAgo(s.lastEventTs, now), 5, true);
        left = i === selected ? INV + row + RESET : row;
      } else {
        left = "";
      }
      const r = right[i] ?? "";
      lines.push(pad(left, leftW + (left.length - stripLen(left))) + DIM + " │ " + RESET + r);
    }

    // timeline for selected
    const sel = list[selected];
    lines.push(DIM + "─".repeat(Math.max(10, cols - 2)) + RESET);
    if (sel) {
      const label = sel.meta.label ? `  ${DIM}${sel.meta.label}${RESET}` : "";
      lines.push(`${BOLD}TIMELINE${RESET} ${sel.meta.id.slice(0, 8)} (tokens/min, last ${Math.min(cols - 4, 60)}m)${label}`);
      const w = Math.min(cols - 4, 60);
      lines.push("  " + sparkline(sel.buckets, w, now));
      const marks = [...sel.marks].filter((m) => m > now - w * 60_000).length;
      lines.push(
        DIM +
          `  in ${fmtTokens(sel.input)} · out ${fmtTokens(sel.output)} · cache-read ${fmtTokens(sel.cacheRead)} · ${fmtUsd(sel.usd)} · ${sel.toolCalls} tool calls` +
          (marks ? ` · ▲ ${marks} restart(s) in window` : "") +
          RESET,
      );
    } else {
      lines.push(DIM + "no sessions found" + RESET);
    }

    lines.push("");
    lines.push(DIM + ` q quit  ↑↓ select  s sort(${sortKey})  f follow(${follow ? "on" : "off"})  ${status}` + RESET);

    out.write(CLEAR + lines.slice(0, rows - 1).join("\n"));
  };

  const stripLen = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").length;

  out.write(ALT_ON);
  const timer = setInterval(render, 1000);
  render();

  await new Promise<void>((resolve) => {
    const stdin = process.stdin;
    emitKeypressEvents(stdin);
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.on("keypress", (_str, key: { name?: string; ctrl?: boolean }) => {
      if (!key) return;
      if (key.name === "q" || (key.ctrl && key.name === "c")) return resolve();
      if (key.name === "up") selected = Math.max(0, selected - 1);
      else if (key.name === "down") selected = selected + 1;
      else if (key.name === "s") sortKey = sortKey === "recent" ? "tokens" : sortKey === "tokens" ? "usd" : "recent";
      else if (key.name === "f") follow = !follow;
      render();
    });
  });

  clearInterval(timer);
  for (const c of controllers) c.abort();
  out.write(ALT_OFF);
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdin.pause();
}

/** One-shot snapshot for non-TTY / --once mode: prints a plain-text summary. */
export async function runOnce(adapter: Adapter, limit = 15): Promise<void> {
  const agg = new Aggregator();
  const sessions = await adapter.listSessions();
  for (const m of sessions) agg.addSession(m);
  for (const m of sessions.slice(0, limit)) {
    for await (const ev of adapter.streamEvents(m.id)) agg.ingest(ev);
  }
  const totals = agg.totals();
  console.log(`agenttrace — ${adapter.id}`);
  console.log(
    `totals: ${fmtUsd(totals.usd)} · in ${fmtTokens(totals.input)} · out ${fmtTokens(totals.output)} · cache ${fmtTokens(totals.cacheRead)} · ${totals.tools} tool calls\n`,
  );
  console.log(
    ["ID".padEnd(10), "MODEL".padEnd(16), "TOK".padStart(8), "USD".padStart(9), "TOOLS".padStart(6), "  LABEL"].join(""),
  );
  const rows = [...agg.sessions.values()]
    .filter((s) => s.events > 0)
    .sort((a, b) => b.usd - a.usd)
    .slice(0, limit);
  for (const s of rows) {
    console.log(
      [
        s.meta.id.slice(0, 8).padEnd(10),
        ([...s.models][0]?.replace(/^claude-/, "") ?? "?").padEnd(16),
        fmtTokens(s.input + s.output).padStart(8),
        fmtUsd(s.usd).padStart(9),
        String(s.toolCalls).padStart(6),
        "  " + (s.meta.label ?? ""),
      ].join(""),
    );
  }
}
