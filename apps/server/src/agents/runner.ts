/**
 * runner.ts — the async agent decision loop.
 *
 * Agents decide every `intervalTicks` (once the city exists, minTick). The
 * runner is ASYNC: the 1 Hz tick loop never blocks on an LLM call. Decisions
 * flow: briefing → decide (LLM or mock) → Zod parse (one retry on garbage) →
 * world.applyAction → broadcast.
 */
import {
  AgentActionSchema,
  type AgentAction,
  type CityBriefing,
} from '@autopolis/core';
import type { World } from '../world';
import { CouncilLog } from './councilLog';
import type { InterruptReason } from './interrupts';
import { personaForAgentId, type Persona } from './personas';

export type DecideFn = (briefing: CityBriefing) => Promise<AgentAction> | AgentAction;

export interface AgentSpec {
  agentId: string;
  decide: DecideFn;
  intervalTicks: number;
  minTick: number;
  /** Optional council persona — sets the mandate and the reported title. */
  persona?: Persona;
}

export interface RunnerEvent {
  agentId: string;
  action: AgentAction | null;
  applied: boolean;
  message: string;
}

export class AgentRunner {
  private lastTick: Record<string, number> = {};
  /** Shared rolling memory of recent decisions, injected into prompts. */
  readonly council: CouncilLog;
  /**
   * Agents with a decision currently in flight. The LLM timeout (10 s) is
   * close to the 15-tick interval, so without this a slow call would overlap
   * the next decision window and two runs would apply actions for the same
   * agent concurrently.
   */
  private inFlight = new Set<string>();

  constructor(readonly agents: AgentSpec[], council: CouncilLog = new CouncilLog()) {
    this.council = council;
  }

  /** True when some agent is due to decide at the current tick. */
  due(world: World): AgentSpec | null {
    for (const spec of this.agents) {
      if (this.inFlight.has(spec.agentId)) continue;
      const last = this.lastTick[spec.agentId] ?? 0;
      if (world.tick >= spec.minTick && world.tick - last >= spec.intervalTicks) {
        return spec;
      }
    }
    return null;
  }

  markRun(spec: AgentSpec, world: World): void {
    this.lastTick[spec.agentId] = world.tick;
  }

  /** Run one due agent end-to-end. Resolves with the outcome. */
  async run(world: World, spec: AgentSpec): Promise<RunnerEvent> {
    this.markRun(spec, world);
    this.inFlight.add(spec.agentId);
    try {
      const briefing = world.briefing();
      const decided = await spec.decide(briefing);
      return this.applyDecided(world, spec, decided);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { agentId: spec.agentId, action: null, applied: false, message: `decision failed: ${message}` };
    } finally {
      this.inFlight.delete(spec.agentId);
    }
  }

  /**
   * Convene the council now — something happened (treasury, coverage, or a
   * human intervention). Returns null when every agent is busy, so an
   * interrupt can never stack a second request on top of a slow first one.
   *
   * The urgency picks the responder: money trouble goes to the Mayor, a
   * coverage hole to the Planner. Scheduling order still applies afterwards.
   */
  async runInterrupt(world: World, reason: InterruptReason): Promise<RunnerEvent | null> {
    const preferred = reason === 'treasury' ? 'mayor_01' : 'city_planner_01';
    const free = (agentId: string): AgentSpec | undefined =>
      this.agents.find((s) => s.agentId === agentId && !this.inFlight.has(s.agentId));
    const spec = free(preferred) ?? this.agents.find((s) => !this.inFlight.has(s.agentId));
    if (!spec) return null;
    return this.run(world, spec);
  }

  private applyDecided(world: World, spec: AgentSpec, decided: AgentAction): RunnerEvent {
    // Validate against the action contract before touching the world. The
    // LLM decide path parses upstream, but the runner must not trust any
    // decide function blindly — a bad action is rejected, never applied.
    let action = decided;
    if (action.agent_id !== spec.agentId) action = { ...action, agent_id: spec.agentId };
    const parsed = AgentActionSchema.safeParse(action);
    if (!parsed.success) {
      const event: RunnerEvent = {
        agentId: spec.agentId,
        action: null,
        applied: false,
        message: `invalid action: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      };
      // Recorded without a rationale — the action never parsed.
      const persona = spec.persona ?? personaForAgentId(spec.agentId);
      this.council.record({
        tick: world.tick,
        agentId: spec.agentId,
        persona: persona.title,
        rationale: '',
        summary: event.message,
        applied: false,
      });
      return event;
    }
    const result = world.applyAction(parsed.data);
    const event: RunnerEvent = {
      agentId: spec.agentId,
      action: parsed.data,
      applied: result.ok,
      message: result.message,
    };
    this.remember(world, spec, event, parsed.data.reasoning);
    return event;
  }

  /**
   * Leave a note for the next speaker. Failures are recorded too: knowing that
   * the Developer's rezoning was rejected stops the Mayor from building on it.
   */
  private remember(world: World, spec: AgentSpec, event: RunnerEvent, rationale: string): void {
    const persona = spec.persona ?? personaForAgentId(spec.agentId);
    this.council.record({
      tick: world.tick,
      agentId: spec.agentId,
      persona: persona.title,
      rationale,
      summary: event.action ? describeAction(event.action) : event.message,
      applied: event.applied,
    });
  }
}

/** One-line human summary of an action, for the council log and newsfeed. */
function describeAction(action: AgentAction): string {
  const { from, to } = action.coordinates;
  const where = `(${from[0]},${from[1]})` + (to[0] !== from[0] || to[1] !== from[1] ? `→(${to[0]},${to[1]})` : '');
  const detail = Object.entries(action.metadata ?? {})
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ');
  return `${action.action} ${where}${detail ? ` [${detail}]` : ''}`;
}
