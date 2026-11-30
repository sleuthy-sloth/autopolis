/**
 * mock.ts — deterministic scripted council.
 *
 * Emits schema-valid actions (the same contract a real LLM must satisfy) so the
 * whole pipeline is testable with zero models. Decisions are a pure function of
 * (briefing.seed, tick, persona) — same inputs, same city plans — and each
 * persona behaves like its mandate instead of sharing one script: the Mayor
 * watches the treasury, the Planner chases the hotspots, the Developer zones
 * for growth. That is what makes the mock useful as a rehearsal for the real
 * council: the prompts, the conflicts, and the council log all still apply.
 */
import { makeAction, hash2, type AgentAction, type CityBriefing } from '@autopolis/core';
import { MAYOR, PLANNER, DEVELOPER, personaForAgentId, type Persona } from './personas';

/** Cheap deterministic jitter from (seed, decision index, salt). */
function jitter(seed: number, k: number, salt: number, spread: number): number {
  return Math.floor(hash2(seed, k, salt) * spread) - Math.floor(spread / 2);
}

export class MockAgent {
  readonly persona: Persona;
  readonly agentId: string;

  constructor(persona: Persona | string = PLANNER) {
    this.persona = typeof persona === 'string' ? personaForAgentId(persona) : persona;
    this.agentId = this.persona.agentId;
  }

  /** One schema-valid action per call. */
  decide(briefing: CityBriefing): AgentAction {
    if (this.persona.agentId === MAYOR.agentId) return this.mayor(briefing);
    if (this.persona.agentId === DEVELOPER.agentId) return this.developer(briefing);
    return this.planner(briefing);
  }

  /** Planner: fix what the hotspots name, else extend the network. */
  private planner(briefing: CityBriefing): AgentAction {
    const k = Math.floor(briefing.tick / 15);
    const gap = briefing.hotspots?.find(
      (h) => h.kind === 'unpowered_residential' || h.kind === 'water_gap',
    );
    // Serving a named hotspot beats guessing at the core, but only when the
    // treasury can afford the structure (a rejected action teaches nothing).
    if (gap && briefing.treasury >= 250) {
      const structure = gap.kind === 'water_gap' ? 'WATER_TOWER' : 'POWER_PLANT';
      return makeAction({
        agent_id: this.agentId,
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [gap.x, gap.y], to: [gap.x, gap.y] },
        metadata: { structure },
        reasoning: `The briefing flags ${gap.note} at (${gap.x},${gap.y}) — putting a ${structure.toLowerCase().replace('_', ' ')} on it.`,
      });
    }

    const cx = Math.floor(briefing.width / 2);
    const cy = Math.floor(briefing.height / 2);
    const mode = k % 3;
    if (mode === 0) {
      const y = cy + jitter(briefing.seed, k, 11, 3);
      return makeAction({
        agent_id: this.agentId,
        action: 'EXTEND_ROAD',
        coordinates: { from: [cx, y], to: [cx + 5, y] },
        metadata: {},
        reasoning: 'Extending the arterial network eastward.',
      });
    }
    if (mode === 1) {
      const x = cx + jitter(briefing.seed, k, 13, 3);
      const y = cy + jitter(briefing.seed, k, 17, 3);
      return makeAction({
        agent_id: this.agentId,
        action: 'SET_ZONING',
        coordinates: { from: [x, y], to: [x + 2, y + 2] },
        metadata: { zone: 'RESIDENTIAL' },
        reasoning: 'Adding housing near the existing road network.',
      });
    }
    return makeAction({
      agent_id: this.agentId,
      action: 'UPGRADE_INFRASTRUCTURE',
      coordinates: { from: [cx, cy], to: [cx, cy] },
      metadata: { target: briefing.stats.waterCoverage <= briefing.stats.powerCoverage ? 'water' : 'power' },
      reasoning: 'Widening the coverage that lags furthest behind.',
    });
  }

  /** Mayor: keep the city solvent, then liveable. */
  private mayor(briefing: CityBriefing): AgentAction {
    const k = Math.floor(briefing.tick / 15);
    if (briefing.treasury < 400) {
      return makeAction({
        agent_id: this.agentId,
        action: 'ADJUST_TAX_RATE',
        coordinates: { from: [0, 0], to: [0, 0] },
        metadata: { tax_rate: 9 + (k % 5) },
        reasoning: `Treasury is down to ${Math.round(briefing.treasury)} — nudging the tax rate up to keep the city solvent.`,
      });
    }
    const gap = briefing.hotspots?.find((h) => h.kind !== 'road_dead_end');
    if (gap) {
      return makeAction({
        agent_id: this.agentId,
        action: 'UPGRADE_INFRASTRUCTURE',
        coordinates: { from: [gap.x, gap.y], to: [gap.x, gap.y] },
        metadata: { target: gap.kind === 'water_gap' ? 'water' : 'power' },
        reasoning: `Residents at (${gap.x},${gap.y}) are unserved — extending ${gap.kind === 'water_gap' ? 'water' : 'power'} there before I spend on anything new.`,
      });
    }
    return makeAction({
      agent_id: this.agentId,
      action: 'ADJUST_TAX_RATE',
      coordinates: { from: [0, 0], to: [0, 0] },
      metadata: { tax_rate: 7 + (k % 4) },
      reasoning: 'Steering the budget toward growth.',
    });
  }

  /** Developer: density and commerce where service already exists. */
  private developer(briefing: CityBriefing): AgentAction {
    const k = Math.floor(briefing.tick / 15);
    const cx = Math.floor(briefing.width / 2);
    const cy = Math.floor(briefing.height / 2);
    const commercial = k % 2 === 0;
    const zone = commercial ? 'COMMERCIAL' : 'RESIDENTIAL';
    const x = cx + jitter(briefing.seed, k, 23, 4);
    const y = cy + jitter(briefing.seed, k, 29, 4);
    return makeAction({
      agent_id: this.agentId,
      action: 'SET_ZONING',
      coordinates: { from: [x, y], to: [x + 2, y + 2] },
      metadata: { zone },
      reasoning: commercial
        ? 'Densifying the core with commerce while the roads can still carry it.'
        : 'Adding housing inside the serviced footprint rather than sprawling outward.',
    });
  }
}

/** One mock agent per persona — the offline council. */
export function mockCouncil(): MockAgent[] {
  return [MAYOR, PLANNER, DEVELOPER].map((p) => new MockAgent(p));
}
