/**
 * Autopolis Core Engine — entrypoint.
 *
 * HTTP:  GET /health → JSON engine status + city stats
 * WS:    world:state on connect/grid-change, tick heartbeats at 1 Hz,
 *        `council` after every completed agent turn (mode/model/last turn);
 *        accepts { type: 'reset', seed? } and god commands ('grant', 'weather',
 *        'disaster', 'save', 'load') from clients
 *
 * Persistence: the city is snapshotted to data/city-<seed>.json on command
 * ('save' / 'load') and restored from it on startup when present.
 *
 * Phase 3: agents decide every few ticks. With AUTOPOLIS_LLM_API_KEY set the
 * City Planner reasons via an OpenAI-compatible endpoint (OpenRouter by
 * default — free models like deepseek-chat:free work); without a key the
 * deterministic MockAgent keeps the pipeline alive and testable.
 *
 * Env (loaded from apps/server/.env when present): PORT (8788), SEED (1337),
 *      AUTOPOLIS_SAVE_DIR (snapshot dir, default <cwd>/data),
 *      AUTOPOLIS_LLM_BASE_URL, AUTOPOLIS_LLM_API_KEY, AUTOPOLIS_LLM_MODEL,
 *      AUTOPOLIS_LLM_TEMPERATURE (default 0 — deterministic decisions),
 *      AUTOPOLIS_LLM_TIMEOUT_MS (default 10000, under the 15 s agent interval),
 *      AUTOPOLIS_LLM_MAX_ATTEMPTS (default 3, transient failures only),
 *      AUTOPOLIS_LLM_MAX_TOKENS (default 500000, 0 = unlimited — past the cap
 *      the mock agent takes over).
 */
import 'dotenv/config';
import http from 'node:http';
import { parseAgentAction, type AgentAction, type CityBriefing } from '@autopolis/core';
import { DEFAULT_SIM_SPEED, type SimSpeed } from '@autopolis/core';
import { World, savePathFor } from './world';
import { attachWs } from './ws';
import { AgentRunner, type AgentSpec, type DecideFn, type RunnerEvent } from './agents/runner';
import { MockAgent } from './agents/mock';
import { CouncilLog } from './agents/councilLog';
import { PERSONAS, type Persona } from './agents/personas';
import { completeJson, llmConfigFromEnv, type LlmConfig } from './agents/llm';
import { systemPrompt, userPrompt, retryPrompt } from './agents/prompt';
import { createTickLoop } from './tickLoop';
import { ActionLedger, readLedgerSync, type LedgerEntry } from './ledger';
import { groupEntriesByTick } from './replay';
import { InterruptController, type Interrupt } from './agents/interrupts';
import { initialCouncilStatus, recordTurn, type CouncilStatus } from './councilStatus';
import { personaForAgentId } from './agents/personas';

const PORT = Number(process.env.PORT ?? 8788);
const SEED = Number(process.env.SEED ?? 1337);

// Persistence: restore the city from its seed-keyed snapshot when one exists,
// otherwise start fresh. Either way the live path is logged for operators.
const SAVE_PATH = savePathFor(SEED);
const loadedFromFile = World.loadFromFile(SAVE_PATH);
const world = loadedFromFile ?? new World(SEED);
if (loadedFromFile) {
  console.log(
    `[autopolis] loaded city snapshot from ${SAVE_PATH} — seed ${world.seed}, resuming at tick ${world.tick}`,
  );
} else {
  console.log(`[autopolis] no snapshot at ${SAVE_PATH} — starting fresh with seed ${world.seed}`);
}

/** Token budget for the LLM pipeline (0 = unlimited). Past the cap the
 *  decide function falls back to the deterministic mock so the city keeps
 *  growing instead of stalling on a runaway bill. */
const LLM_MAX_TOKENS = Number(process.env.AUTOPOLIS_LLM_MAX_TOKENS ?? 500_000);

/**
 * Minimum wall-clock gap between live LLM calls. Speed multiplies *ticks*, not
 * the token budget: at 5x an agent is due every 3 s instead of 15, so without
 * this cap a city left on fast-forward bills (and rate-limits) five times
 * faster. Mock mode ignores it — it costs nothing and keeps the city moving.
 */
const LLM_MIN_INTERVAL_MS = Number(process.env.AUTOPOLIS_LLM_MIN_INTERVAL_MS ?? 5_000);

/**
 * Real-LLM decide: chat → Zod-validate (one retry on garbage).
 * Token usage is tracked across calls; once the budget is spent the mock
 * agent takes over for the rest of the process (logged once).
 */
function makeLlmDecide(cfg: LlmConfig, persona: Persona, fallback: DecideFn, council: CouncilLog): DecideFn {
  let tokensUsed = 0;
  let budgetLogged = false;
  let lastCallAt = 0;
  const agentId = persona.agentId;
  return async (briefing: CityBriefing): Promise<AgentAction> => {
    if (LLM_MAX_TOKENS > 0 && tokensUsed >= LLM_MAX_TOKENS) {
      if (!budgetLogged) {
        budgetLogged = true;
        console.log(
          `[autopolis] LLM token budget spent (${tokensUsed} tokens) — falling back to the mock agent`,
        );
      }
      return fallback(briefing);
    }
    // Too soon for another live call? Decide locally instead of queueing up
    // requests behind a fast-forward city — the mock keeps the turn going.
    if (LLM_MIN_INTERVAL_MS > 0 && Date.now() - lastCallAt < LLM_MIN_INTERVAL_MS) {
      return fallback(briefing);
    }
    lastCallAt = Date.now();
    // Turn 1 sees the mandate, the hotspots, and what the council just did.
    const prompt = userPrompt(briefing, council.toPromptLines());
    let repair: string | undefined;
    let lastErrors = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await completeJson(cfg, systemPrompt(agentId, persona), prompt, {
        repair,
        onUsage: (usage) => {
          tokensUsed += usage.totalTokens;
        },
      });
      const parsed = parseAgentAction(raw);
      if (parsed.ok) return parsed.action;
      lastErrors = parsed.errors.join('; ');
      // Ask again, but say exactly what was wrong and quote the coordinates
      // back — a retry that only says "try harder" gets the same garbage.
      repair = retryPrompt({
        issues: parsed.issues,
        coordinates: parsed.coordinates,
        width: briefing.width,
        height: briefing.height,
      });
    }
    throw new Error(`agent returned invalid JSON (${lastErrors})`);
  };
}

const llm = llmConfigFromEnv();
const council = new CouncilLog();
const mocks = new Map(PERSONAS.map((p) => [p.agentId, new MockAgent(p)]));
/**
 * The council. Three personas take turns every `intervalTicks`; staggered
 * `minTick`s stop them all speaking on the same tick, and the shared council
 * log means each one reacts to what the others just did.
 */
const agents: AgentSpec[] = PERSONAS.map((persona, index) => {
  const mock = mocks.get(persona.agentId) ?? new MockAgent(persona);
  const localDecide: DecideFn = (b) => mock.decide(b);
  return {
    agentId: persona.agentId,
    persona,
    intervalTicks: 15,
    minTick: 120 + index * 5,
    decide: llm.apiKey ? makeLlmDecide(llm, persona, localDecide, council) : localDecide,
  };
});
const runner = new AgentRunner(agents, council);

/** Crisis detection — see agents/interrupts.ts for what counts as a crisis. */
const interrupts = new InterruptController();

/**
 * Phase 5 — council observability. The HUD shows mode/model/last turn, so the
 * engine keeps a live status and pushes it on every completed turn (`council`
 * message) and with every full sync (attached to the connect payload).
 */
const councilStatus: CouncilStatus = initialCouncilStatus(
  llm.apiKey ? 'llm' : 'mock',
  llm.apiKey ? llm.model : null,
);

/** Note a finished agent turn and tell every client the council moved. */
function noteTurn(event: RunnerEvent, latencyMs: number): void {
  const entry = [...council.list()].reverse().find((e) => e.agentId === event.agentId);
  const next = recordTurn(
    councilStatus,
    {
      agentId: event.agentId,
      tick: world.tick,
      latencyMs,
      applied: event.applied,
      summary: event.message,
      persona: personaForAgentId(event.agentId).title,
    },
    entry?.rationale ?? '',
  );
  councilStatus.lastTurn = next.lastTurn;
  broadcast({ type: 'council', council: { ...next } });
}

/**
 * Phase 4 — the deterministic record.
 *
 * Normal runs append every validated action to a sidecar ledger beside the
 * snapshots. `AUTOPOLIS_REPLAY_LEDGER=<path>` flips the engine into replay:
 * recorded actions re-fire at their exact ticks and no agent — LLM or mock —
 * is ever asked for a decision, so any run can be reproduced for free.
 */
const REPLAY_LEDGER = process.env.AUTOPOLIS_REPLAY_LEDGER ?? '';
const replayPlan: Map<number, LedgerEntry[]> = REPLAY_LEDGER
  ? groupEntriesByTick(readLedgerSync(REPLAY_LEDGER))
  : new Map();
const ledger: ActionLedger | null = REPLAY_LEDGER ? null : ActionLedger.forSeed(world.seed);
if (ledger) {
  world.recorder = (entry: LedgerEntry) => {
    void ledger.append(entry);
  };
}
if (REPLAY_LEDGER) {
  console.log(
    `[autopolis] REPLAY from ${REPLAY_LEDGER}: ${replayPlan.size} recorded tick(s) — no agent decides`,
  );
}

console.log(
  `[autopolis] council: ${PERSONAS.map((p) => p.title).join(' / ')} — ${llm.apiKey ? `LLM (${llm.model}) via ${llm.baseUrl}` : 'MOCK (set AUTOPOLIS_LLM_API_KEY for a real model — OpenRouter free works)'}`,
);

/**
 * One authoritative tick: advance the world, tell the clients what moved, and
 * hand the agents their turn. Never awaits — anything slow runs async inside.
 */
function tickOnce(): void {
  const changed = world.step();

  // Replay mode: re-apply the recorded action(s) at exactly the tick they
  // happened, then tell the clients. No agent is consulted, ever.
  if (replayPlan.size > 0) {
    for (const entry of replayPlan.get(world.tick) ?? []) {
      if (entry.applied) world.applyAction({ ...entry.action, agent_id: entry.agentId });
    }
    broadcast(
      changed ? world.deltaMessage() : { type: 'tick', tick: world.tick, speed: loop.speed(), replay: true },
    );
    return;
  }

  // Crisis check first: if something just went wrong, the council convenes now
  // rather than waiting for whoever is next on the schedule.
  const interrupt: Interrupt | null = interrupts.evaluate(world);
  if (interrupt) {
    world.logEvent(`⚡ ${interrupt.reason}: ${interrupt.detail} — the council convenes.`);
    const started = Date.now();
    runner
      .runInterrupt(world, interrupt.reason)
      .then((event) => {
        if (event) noteTurn(event, Date.now() - started);
        broadcast(world.deltaMessage());
      })
      .catch((err) => {
        // Same rule as the scheduled path: a failed turn is news, not a crash.
        console.error('[autopolis] interrupt run failed:', err);
      });
  }
  if (changed) broadcast(world.deltaMessage());
  else broadcast({ type: 'tick', tick: world.tick, speed: loop.speed() });

  // Async agent turn — never blocks the 1 Hz loop.
  const due = runner.due(world);
  if (due) {
    const started = Date.now();
    runner
      .run(world, due)
      .then((event) => {
        // Broadcast after every decision so the newsfeed stays fresh — even
        // failures are news (the event log changed even if the grid didn't).
        noteTurn(event, Date.now() - started);
        broadcast(world.deltaMessage());
      })
      .catch((err) => {
        // Fallible decide() paths (bad LLM output, upstream timeouts) must
        // never take down the process — log and keep the loop alive.
        console.error('[autopolis] agent run failed:', err);
      });
  }
}

/**
 * The engine clock. Speed changes re-time it instead of rebuilding it, and
 * pause simply stops scheduling (see tickLoop.ts).
 */
const loop = createTickLoop({ speed: DEFAULT_SIM_SPEED, onTick: tickOnce });

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...world.health(), speed: loop.speed() }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'not found' }));
});

const broadcast = attachWs(server, {
  // A joining client learns the current speed and the council status with its
  // first full state, so the HUD never shows 1x (or a stale council) while the
  // city is actually paused or at 5x.
  onConnect: () => ({ ...world.stateMessage(), speed: loop.speed(), council: councilStatus }),
  onResync: () => ({ ...world.stateMessage(), speed: loop.speed(), council: councilStatus }),
  onReset: (seed) => {
    world.reset(seed);
    broadcast(world.stateMessage());
  },
  onGodAction: (action) => {
    const godAction = { ...action, agent_id: 'god' };
    world.applyAction(godAction);
    broadcast(world.deltaMessage());
  },
  onCommand: (command, amount, value) => {
    if (command === 'grant' && typeof amount === 'number' && amount > 0) {
      world.treasury += amount;
      world.logEvent(`🏛 God: treasury boosted by ${Math.round(amount).toLocaleString()}¤`);
      broadcast(world.deltaMessage());
    } else if (command === 'weather' && value) {
      if (world.setWeather(String(value))) broadcast(world.deltaMessage());
    } else if (command === 'disaster' && value) {
      if (world.disaster(String(value))) {
        // A human reaching in is itself a reason for the council to convene.
        interrupts.noteIntervention(`a ${String(value)} struck the city`);
        broadcast(world.deltaMessage());
      }
    } else if (command === 'save') {
      // Manual snapshot — failures are still news so the client sees them.
      if (!world.save()) {
        world.logEvent('⚠️ Snapshot save failed — see server logs.');
      }
      broadcast(world.deltaMessage());
    } else if (command === 'load') {
      if (!world.load()) {
        world.logEvent(`⚠️ Snapshot load failed — no save at ${savePathFor(world.seed)}.`);
      }
      // A load can replace the whole world — full sync, not a delta.
      broadcast(world.stateMessage());
    }
  },
  onSetSpeed: (speed: SimSpeed) => {
    const applied = loop.setSpeed(speed);
    console.log(`[autopolis] simulation speed → ${applied === 0 ? 'paused' : `${applied}x`}`);
    // Everyone sees the change, not just the client that asked for it.
    broadcast({ type: 'speed', speed: applied, tick: world.tick });
  },
});

loop.start();

server.listen(PORT, () => {
  console.log(
    `[autopolis] core engine on :${PORT} — tick 1 Hz (speed 1x, pause/1x/2x/5x over WS), seed ${world.seed}, grid ${world.grid.width}x${world.grid.height}`,
  );
});
