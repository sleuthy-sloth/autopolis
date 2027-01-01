/**
 * councilStatus.ts — what the council is doing, for the viewport HUD.
 *
 * The agent pipeline already logs decisions to the council log and the
 * event feed, but the HUD had no way to show *mode* (LLM vs mock), the
 * model, or how long the last turn took. This module is the typed shape
 * the server broadcasts (`{ type: 'council', council }`, also attached to
 * `world:state`) and the pure mapping from a finished turn to that shape.
 *
 * Latency is wall-clock at the server edge (measured around the async
 * decide call) — never simulation time; it does not feed back into the sim.
 */

export interface LastCouncilTurn {
  agentId: string;
  /** Persona title, e.g. "Mayor" — what a reader recognises. */
  persona: string;
  /** Sim tick the turn ran on. */
  tick: number;
  /** Wall-clock ms the decision took (LLM latency; mock turns are ~0). */
  latencyMs: number;
  /** Whether the validated action was applied to the grid. */
  applied: boolean;
  /** What happened — the executor message, or the rejection reason. */
  summary: string;
  /** The agent's own one-line justification (empty when the action never parsed). */
  rationale: string;
}

export interface CouncilStatus {
  mode: 'llm' | 'mock';
  model: string | null;
  lastTurn: LastCouncilTurn | null;
}

/** Initial status before any turn has completed. */
export function initialCouncilStatus(mode: 'llm' | 'mock', model: string | null): CouncilStatus {
  return { mode, model, lastTurn: null };
}

/**
 * Record a finished turn. Reads the newest council entry for the agent to
 * recover the recorded rationale (turns that threw in `decide` never reach
 * the council log, so the rationale may be empty — the summary still says
 * what happened).
 */
export function recordTurn(
  status: CouncilStatus,
  turn: { agentId: string; tick: number; latencyMs: number; applied: boolean; summary: string; persona: string },
  rationale: string,
): CouncilStatus {
  return {
    ...status,
    lastTurn: {
      agentId: turn.agentId,
      persona: turn.persona,
      tick: turn.tick,
      latencyMs: turn.latencyMs,
      applied: turn.applied,
      summary: turn.summary,
      rationale,
    },
  };
}
