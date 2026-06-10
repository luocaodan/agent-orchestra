# 🚨 Incident War Room

**An agent-orchestration MVP on OpenAI Codex. Zero npm dependencies. One command.**

> A SEV-1 pages at 03:02 UTC. Checkout error rate: 100%. Five agents walk into
> a war room.

Give a team of agents a *real* mess — a production incident with real logs,
real metrics and a buggy git history — and orchestration (parallel fan-out,
cross-examination, synthesis) finds the truth in a way a single agent
struggles to.

Everything streams to a real-time dashboard: an animated agent DAG, per-agent
transcripts, an evidence board, and a verdict reveal.

## Run it

```
node incident-war-room/run.js --replay     # recorded run — no auth, no install
```

Opens `http://127.0.0.1:7777`. **No `npm install`. Node ≥ 20.**
(`docs/warroom-demo.mp4` is a recording of exactly this command.)

![war room](docs/warroom-dashboard.png)

**Live mode — the agents are OpenAI Codex agents:**

```
npm i -g @openai/codex && codex login
node incident-war-room/run.js
```

- Four specialists run as parallel `codex exec --json` sessions in Codex's
  **read-only sandbox**, working directly inside the broken service's
  directory — they grep the real log and run real `git log`/`git show` with
  Codex's own shell tooling.
- The Incident Commander **cross-examines them by resuming their Codex
  threads** (`codex exec resume <thread_id>`).
- The final verdict + postmortem come back as **structured output**
  (`--output-schema`).
- The orchestrator (`incident-war-room/codex-engine.js`) drives the Codex CLI
  directly and maps its JSONL events onto the dashboard — still zero npm
  dependencies.

(No Codex handy? `--engine api` runs a built-in engine against any
`/chat/completions` endpoint with `OPENAI_API_KEY`.)

## The incident is real

`incident-war-room/target-app/` is a checkout service with a 12-commit git
history (seeded deterministically by `seed.js`, stored in `_git/`, browsable
with `git --git-dir incident-war-room/target-app/_git log`).

- Commit `0a1564d` — an innocent-looking refactor ("flatten happy path") —
  removed a `try/finally`, so every **declined card payment** leaks one DB
  connection.
- The next commit is a red herring: a pool-timeout bump that *masks* the bug.
- `seed.js` then **load-tested the actual buggy code**: the 2,264-line
  `app.log` and the metrics curves are measured, not written. Exactly 10
  declines leak exactly 10 connections; the last decline lands one second
  before the first timeout.

Rebuild the whole incident anytime: `node incident-war-room/seed.js`
(~4 min, deterministic SHAs).

## The investigation is orchestrated

1. **Parallel fan-out** — the Commander dispatches 4 Codex agents
   concurrently: Log Analyst, Code Detective, Metrics Analyst, Runbook
   Librarian.
2. **Cross-examination** — the Commander stress-tests findings *across*
   agents ("do decline counts match the leak rate?") by resuming their
   threads. Watch the red dashed edges appear.
3. **Verdict** — root cause with a confidence score, an evidence chain tying
   logs → metrics → code → precedent, and a full postmortem.

Why a single agent struggles here: the evidence lives in four unrelated
modalities, the obvious suspect is a decoy, and the causal chain only closes
when independent findings corroborate each other.

## Architecture

```
                ┌────────────────────────────────────────────────┐
                │  dashboard (vanilla JS, SSE)                   │
                │  DAG · transcripts · evidence · verdict        │
                └────────────────▲───────────────────────────────┘
                                 │ GET /events  (Server-Sent Events)
┌──────────────┐  emit   ┌───────┴───────┐ record  ┌──────────────────┐
│ orchestrator │ ───────▶│   event bus   │────────▶│ fixtures/*.jsonl │
│  (run.js)    │         └───────▲───────┘ replay  └──────────────────┘
└───┬──────────┘                 │ every thought / command / finding
    │ spawns 4 parallel sessions │
┌───▼──────────────────────────────────────────────┐
│ OpenAI Codex agents (codex exec --json,          │
│ read-only sandbox; cross-exam via exec resume;   │
│ verdict via --output-schema)                     │
└───┬──────────────────────────────────────────────┘
    │ Codex's own shell tools, sandboxed
┌───▼──────────────────────────────────────────────┐
│ real artifacts                                   │
│   target-app: logs, metrics, git history, code   │
└──────────────────────────────────────────────────┘
```

- **Every run is recorded.** Live runs write `fixtures/live-*.jsonl`; replay
  streams a recording through the same bus, so the dashboard can't tell the
  difference.
- **Replay is not a mockup.** `fixtures/replay.jsonl` was generated against
  the real artifacts: every `tool_result` is the actual output of the actual
  tool (`make-fixture.js` calls them), and every sha/timestamp/count is real.

## What's real and what's simulated (honesty section)

| Real | Simulated |
|---|---|
| The bug, the git history, every diff | The target app's "Postgres" (in-process pool with realistic semantics) |
| Logs & metrics: measured by load-testing the buggy code | The payment gateway (Stripe-style test cards) |
| Live mode: real Codex agents end to end | Replay mode: recorded events, real tool outputs, authored agent narration |

## Repo map

```
core/                  event bus, SSE server, agent loop (api engine)
dashboard/             single-page dashboard (no build, no deps)
incident-war-room/     run.js, codex-engine.js, seed.js, make-fixture.js, target-app/
scripts/               smoke test, mock LLM endpoint, recording tools
docs/                  demo video + screenshots
```
