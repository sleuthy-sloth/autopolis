# AGENTS.md — Autopolis Engineering Contract

Living contract for anyone (human or agent) changing this repo. Read once at session
start; everything below is enforced by the verification gate in §4.

## 1. Repository overview

Autopolis is a decoupled 3-tier emergent AI city simulation.

- `packages/core/` — Deterministic simulation engine (TypeScript, single runtime dep: `zod`).
  - `grid.ts` (`SpatialGrid`), `tiles.ts` (tile registry), `rng.ts` (mulberry32 PRNG),
    `noise.ts`, `terrain.ts`, `development.ts`, `resources.ts`, `roadgraph.ts`,
    `pathfinding.ts`, `briefing.ts` (`CityBriefing`: 8×8 dominance map + stats),
    `schema.ts` (`AgentActionSchema` + `parseAgentAction`), `snapshot.ts` (LLM-facing view),
    `briefing.ts` also emits `hotspots`: up to 3 exact-coordinate problems to act on.
  - `test/contract.fixture.json` — shared TS↔Rust golden fixture (`GEN_CONTRACT=1` regenerates).
- `apps/server/` — Node engine (port 8788, 1 Hz tick loop, WS broadcast, `/health`, disk snapshots).
  - `src/world.ts` (`World`: state, save/load, step, disasters),
    `src/ws.ts` (WS bridge), `src/index.ts` (bootstrap + tick loop),
    `src/events.ts` (newsfeed), `src/agents/` (`runner.ts`, `executor.ts`, `llm.ts`,
    `prompt.ts`, `mock.ts`, `personas.ts` (Mayor/Planner/Developer mandates),
    `councilLog.ts` (5-entry rolling memory injected into prompts)).
- `src/ledger.ts` (append-only action history), `src/replay.ts` (re-apply it),
  `src/agents/interrupts.ts` (crisis triggers + cooldown).
- `apps/client/` — Vite + React + Three.js viewport (port 5173).
  - `src/engine/` (`CityScene`, `TileRenderer`, `WeatherSystem`, `InputHandler`, `DisasterFX`),
    `src/useEngine.ts` (WS client + delta applier), `src/ui/` (HUD, Stories, Charts, GodPanel, CityControls).
- `rust/autopolis-core/` — Rust port of the simulation core, tested against the shared fixtures
  (`tests/contract.rs`, `tests/parity.rs`).

## 2. Hard architectural invariants (NEVER VIOLATE)

1. **Determinism** — never `Math.random()`, `Date.now()`, or non-deterministic iteration inside
   `packages/core/`. All randomness flows from the seeded `mulberry32` PRNG (`packages/core/src/rng.ts`).
   Wall-clock time may exist at the edges (server loop, `savedAt` timestamps) but must never reach
   simulation math.
2. **TS↔Rust parity** — `packages/core/test/contract.test.ts` and `rust/autopolis-core/tests/*.rs`
   must stay green. If core simulation math changes on purpose, **stop and ask** before `GEN_CONTRACT=1`.
3. **Non-blocking 1 Hz tick loop** — LLM inference, disk I/O, and serialization stay async and off
   the tick interval (`apps/server/src/index.ts`).
4. **Client frame budget** — keep `InstancedMesh` draws in `TileRenderer` intact; patch instance
   matrices/colors, never rebuild the grid mesh per frame.
5. **Mock mode must work** — with `AUTOPOLIS_LLM_API_KEY` unset everything runs offline.
6. **Seeds are integers** — `World.seed` is a 32-bit-safe integer, not a free-form slug. Never build a
   filesystem path from unvalidated input; use the helpers in `apps/server/src/saveSafety.ts`.
7. **Snapshot compatibility** — `WorldSaveData.version` is `SAVE_FILE_VERSION`. Legacy unversioned
   saves migrate through `migrateSnapshot()`; unknown future versions are rejected with a clear error.
8. **Determinism has an oracle** — replay is not a feeling. Anything that claims to be reproducible
   is checked with `gridHash(grid)` against a recorded ledger, never by eyeballing the city.

## 3. Conventions

- TypeScript strict; no `any` unless a boundary forces it. Comments explain *why*, not *what*.
- Every behaviour change ships a test next to the code (`packages/core/test`, `apps/server/test`,
  `apps/client/src/__tests__`).
- One feature branch per phase of `HERMES_PLAN.md`; never push to `main`, never force-push.
- Never commit `.env`, API keys, or runtime snapshots from `data/`.

## 4. Verification gate (run before declaring any phase done)

```bash
npm run typecheck && npm test && npx vitest run && cargo test && npm run build
```

- Root `npm test` runs all three workspace suites. `npx vitest run` uses `vitest.config.mts`.
- `cargo test` runs from `rust/`. If no Rust toolchain is available locally, say so explicitly and
  rely on the CI `rust` job instead of skipping silently.
- `npm run build` typechecks all workspaces and builds the client bundle.
