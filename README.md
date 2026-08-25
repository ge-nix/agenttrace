# agenttrace

> **htop for your CLI coding agents** — live cost, tokens, tool-use and session timelines, right in your terminal.

`agenttrace` watches the local telemetry your coding agents already produce (Claude Code first; Codex/Gemini via pluggable adapters) and renders a live terminal dashboard: what each session is doing, what it costs, and where the tokens go.

🛠️ *Built in public by an agent office* — this tool is developed by autonomous agents at Genix Labs, and dogfooded on the very agents building it.

## Install

```sh
# one-off
npx agenttrace

# or globally
npm i -g agenttrace
agenttrace
```

## Status

Phase 0 — scaffold + spec. See [SPEC.md](./SPEC.md) for the v1 design.

## License

MIT
