/**
 * Autopolis Core Engine — entrypoint.
 *
 * HTTP:  GET /health → JSON engine status + city stats
 * WS:    world:state on connect/grid-change, tick heartbeats at 1 Hz;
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
import { World, savePathFor } from './world';
import { attachWs } from './ws';
import { AgentRunner, type DecideFn } from './agents/runner';
import { MockAgent } from './agents/mock';
import { completeJson, llmConfigFromEnv, type LlmConfig } from './agents/llm';
import { systemPrompt, userPrompt } from './agents/prompt';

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
 * Real-LLM decide: chat → Zod-validate (one retry on garbage).
 * Token usage is tracked across calls; once the budget is spent the mock
 * agent takes over for the rest of the process (logged once).
 */
function makeLlmDecide(cfg: LlmConfig, agentId: string, fallback: DecideFn): DecideFn {
  let tokensUsed = 0;
  let budgetLogged = false;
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
    let lastErrors = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await completeJson(cfg, systemPrompt(agentId), userPrompt(briefing), {
        onUsage: (usage) => {
          tokensUsed += usage.totalTokens;
        },
      });
      const parsed = parseAgentAction(raw);
      if (parsed.ok) return parsed.action;
      lastErrors = parsed.errors.join('; ');
    }
    throw new Error(`agent returned invalid JSON (${lastErrors})`);
  };
}

const llm = llmConfigFromEnv();
const mock = new MockAgent('city_planner_01');
const runner = new AgentRunner([
  {
    agentId: 'city_planner_01',
    intervalTicks: 15,
    minTick: 120,
    decide: llm.apiKey
      ? makeLlmDecide(llm, 'city_planner_01', (b) => mock.decide(b))
      : (b) => mock.decide(b),
  },
]);
console.log(
  `[autopolis] agent pipeline: ${llm.apiKey ? `LLM (${llm.model}) via ${llm.baseUrl}` : 'MOCK (set AUTOPOLIS_LLM_API_KEY for a real model — OpenRouter free works)'}`,
);

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(world.health()));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'not found' }));
});

const broadcast = attachWs(server, {
  onConnect: () => world.stateMessage(),
  onResync: () => world.stateMessage(),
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
      if (world.disaster(String(value))) broadcast(world.deltaMessage());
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
});

setInterval(() => {
  const changed = world.step();
  if (changed) broadcast(world.deltaMessage());
  else broadcast({ type: 'tick', tick: world.tick });

  // Async agent turn — never blocks the 1 Hz loop.
  const due = runner.due(world);
  if (due) {
    runner
      .run(world, due)
      .then(() => {
        // Broadcast after every decision so the newsfeed stays fresh — even
        // failures are news (the event log changed even if the grid didn't).
        broadcast(world.deltaMessage());
      })
      .catch((err) => {
        // Fallible decide() paths (bad LLM output, upstream timeouts) must
        // never take down the process — log and keep the loop alive.
        console.error('[autopolis] agent run failed:', err);
      });
  }
}, 1000);

server.listen(PORT, () => {
  console.log(
    `[autopolis] core engine on :${PORT} — tick 1 Hz, seed ${world.seed}, grid ${world.grid.width}x${world.grid.height}`,
  );
});
