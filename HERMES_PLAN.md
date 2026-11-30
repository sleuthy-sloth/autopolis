# Autopolis Improvement & Instructional Plan (HERMES_PLAN.md)

Execution blueprint for the architectural review of `sleuthy-sloth/autopolis`.
One branch and one reviewable PR per phase. Every phase ends with the gate in
[AGENTS.md](./AGENTS.md) §4.

## Status vs. the repo (checked 2026-11-30, at `c90545a`)

The plan below was written from a review snapshot; several items already exist
in the repo. Current reality:

| Plan item | State in repo |
| --- | --- |
| **P1** seed→path traversal hardening | Partly inherent (seeds are integers; `World.reset` range-checks). Formalised in `apps/server/src/saveSafety.ts`. |
| **P1** snapshot `schemaVersion` + migration | Existed as `version: 1`; no migration path for unversioned saves. Added `migrateSnapshot()`. |
| **P1** GitHub Actions CI | Already shipped (`.github/workflows/ci.yml`). Rust job added. |
| **P1** docker-compose | Missing → delivered in this phase. |
| **P2** dirty-tile deltas | Already shipped (`world:state` / `world:delta` + `resync`). |
| **P2** Pause / 1x / 2x / 5x speed | Shipped on `feat/phase-2-speed-controls`. |
| **P3** personas, council log, hotspots | Shipped on `feat/phase-3-multi-agent-council`. |
| **P4** interrupts, action ledger, replay | Shipped on `feat/phase-4-interrupts-ledger`. |
| **P5** clickable Stories, HUD observability, A* worker | **Missing.** |
| **P6** `napi-rs` bridge, `AUTOPOLIS_CORE`, benchmark, changelog | **Missing** (Rust core itself exists and is parity-tested). |

Note: no Rust toolchain on this host — `cargo test` is verified by the CI `rust`
job, not locally. Say so in any completion report instead of implying it ran.

## Phase 1 — Security hardening, snapshot schema versioning & CI/CD

1. **Seed sanitisation.** One module (`apps/server/src/saveSafety.ts`) owns the
   only code that turns input into a snapshot path: integer-only seeds, then a
   containment check that the resolved path still sits inside
   `AUTOPOLIS_SAVE_DIR`. Invalid WS `reset` seeds get a structured
   `{ type: 'error', error: 'invalid seed' }` reply instead of being coerced.
2. **Snapshot schema versioning.** `apps/server/src/snapshotVersion.ts`:
   `migrateSnapshot(raw)` upgrades unversioned saves (missing version ⇒ v0 → v1)
   and rejects future versions with a coded `SnapshotVersionError`
   (`future-version` / `missing-fields` / `bad-grid` / `not-a-snapshot`).
3. **CI.** `.github/workflows/ci.yml` also runs `cargo test` (Invariant 2).
4. **Containerisation.** `docker-compose.yml` + `Dockerfile.server` +
   `Dockerfile.client`, with an `ollama` service behind `profiles: ["llm"]`.

Constraints: no tick-math or fixture changes; atomic tmp+rename writes preserved.

## Phase 2 — Speed controls (deltas already shipped) — DONE

`packages/core/src/simSpeed.ts` is the shared contract (`0 | 1 | 2 | 5`),
`apps/server/src/tickLoop.ts` is a self-rescheduling clock (speed re-times the
next tick, pause schedules nothing, a throwing tick cannot kill the engine),
WS `set_speed` is validated against the contract with a structured error, every
client learns the current speed on `world:state` and on change, and live LLM
calls are rate-limited in wall-clock time (`AUTOPOLIS_LLM_MIN_INTERVAL_MS`,
default 5 s) so fast-forward multiplies ticks, not the token bill.

Add `{ type: 'set_speed', speed: 0 | 1 | 2 | 5 }` to the WS protocol, scale the
tick interval without blocking the loop, cap live LLM cadence at high speed
(mock mode scales freely), and add `⏸ 1x 2x 5x` buttons to the HUD. Validate
with a 50-tick delta-vs-snapshot equivalence test.

## Phase 3 — Multi-agent council, hotspots & structured retries — DONE

`apps/server/src/agents/personas.ts` (Mayor / City Planner / Developer) and
`councilLog.ts` (5-entry rolling log, rationales trimmed to 140 chars) feed
every prompt. `packages/core/src/briefing.ts` now emits `hotspots` — up to 3
exact-coordinate clusters (unpowered homes, water gaps, road dead-ends) instead
of leaving the model to convert an 8×8 block index. `llm.ts` asks for JSON and
silently drops `response_format` when an endpoint refuses it, and a rejected
reply is retried with a corrective turn quoting the validator errors *and* the
coordinates it got wrong. Mock mode rotates the same three personas, so the
council is rehearsable with no API key.

`personas.ts` (Mayor / City Planner / Developer), a 5-entry rolling council log
injected into prompts, `hotspots` with exact `(x, y)` on `CityBriefing`, a
`rationale` field, `response_format` support with graceful fallback, and
error-aware retries that feed the exact Zod issues back into the retry prompt.
Mock mode rotates personas without an API key.

## Phase 4 — Event-driven interrupts & deterministic action ledger — DONE

`apps/server/src/agents/interrupts.ts` convenes the council on three triggers —
insolvency, power more than 20% short (once there are districts to serve — an
empty city reports 0% and that is not a crisis), and a human intervention such
as a disaster — with a 5-tick cooldown and no overlapping in-flight requests.
`ledger.ts` appends every validated action and its outcome to
`city-<seed>.actions.jsonl` (sidecar, not embedded: saves are rewritten
wholesale, so embedding would grow them without bound), and
`AUTOPOLIS_REPLAY_LEDGER=<path>` replays those actions at their exact ticks with
no agent in the loop. Determinism is now an assertion: `packages/core/src/hash.ts`
folds the grid into one digest, and a 30-tick council run replays to an identical
hash. Snapshot `version:` stayed at 1 — nothing about the save shape changed.

## Phase 5 — Viewport UX: clickable Stories, agent observability, off-thread A*

Story entries carry target coordinates; clicking one lerps the camera and pulses
the tile. HUD shows mode / model / persona / latency / last rationale. Citizen A*
moves into `pathfinding.worker.ts` with synchronous fallback under jsdom.

## Phase 6 — Rust core bridge (`napi-rs`) & v0.3.0 prep

`rust/autopolis-napi/` behind `AUTOPOLIS_CORE=rust|ts` (TS default, auto-fallback
when the native addon is absent), `scripts/bench-core.ts` asserting a 1,000-tick
hash match, and a `CHANGELOG.md` for v0.3.0. **No tags pushed without approval.**

## Skills to capture after Phase 3

- `autopolis-verification-gate` — gate command chain + how to tell jsdom WebGL
  noise from a real Rust parity failure.
- `autopolis-ws-protocol` — adding a typed WS message across core/server/client
  without breaking standalone preview mode.
- `autopolis-agent-schema` — extending `AgentActionSchema`, updating `mock.ts`,
  and covering retry prompts.
