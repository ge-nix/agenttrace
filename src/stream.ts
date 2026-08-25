import { createReadStream, promises as fsp, watch, type FSWatcher } from "node:fs";
import { createInterface } from "node:readline";

/**
 * Stream a .jsonl file line-by-line without buffering the whole file.
 * Yields parsed objects; malformed lines are skipped.
 * With follow=true, keeps watching the file (fs.watch + polling fallback)
 * and resumes from the last byte offset on append. Truncation resets to 0.
 */
export async function* streamJsonl(
  path: string,
  opts: { follow?: boolean; pollMs?: number; signal?: AbortSignal } = {},
): AsyncGenerator<unknown> {
  let offset = 0;

  async function* readFrom(start: number): AsyncGenerator<unknown> {
    const stream = createReadStream(path, { start, encoding: "utf8" });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    let consumed = start;
    try {
      for await (const line of rl) {
        consumed += Buffer.byteLength(line, "utf8") + 1; // +1 for \n (Claude writes LF)
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          yield JSON.parse(trimmed);
        } catch {
          // skip malformed line
        }
      }
    } finally {
      rl.close();
      stream.destroy();
    }
    offset = consumed;
  }

  try {
    yield* readFrom(0);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" && !opts.follow) return;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  if (!opts.follow) return;

  const pollMs = opts.pollMs ?? 1000;
  let wake: (() => void) | null = null;
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(path, () => wake?.());
  } catch {
    // fs.watch unsupported or file missing — polling below covers it
  }
  const timer = setInterval(() => wake?.(), pollMs);
  opts.signal?.addEventListener("abort", () => wake?.());

  try {
    while (!opts.signal?.aborted) {
      await new Promise<void>((res) => (wake = res));
      wake = null;
      if (opts.signal?.aborted) break;
      let size = 0;
      try {
        size = (await fsp.stat(path)).size;
      } catch {
        continue; // file gone (rotation?) — keep waiting
      }
      if (size < offset) offset = 0; // truncated — restart
      if (size > offset) yield* readFrom(offset);
    }
  } finally {
    clearInterval(timer);
    watcher?.close();
  }
}
