/**
 * personas.ts — the council's membership and speaking order.
 *
 * Rotation has to be pure: same round ⇒ same speaker, so a replayed run
 * reproduces the same city instead of a different council.
 */
import { describe, expect, it } from 'vitest';
import {
  DEVELOPER,
  MAYOR,
  PERSONAS,
  PLANNER,
  personaForAgentId,
  rotatePersona,
  rotationOrder,
} from '../src/agents/personas';
import { MockAgent, mockCouncil } from '../src/agents/mock';
import { AgentActionSchema } from '@autopolis/core';
import { World } from '../src/world';

describe('personas', () => {
  it('defines three distinct personas with unique ids', () => {
    expect(PERSONAS).toHaveLength(3);
    const ids = PERSONAS.map((p) => p.agentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['mayor_01', 'city_planner_01', 'developer_01']);
  });

  it('gives each persona a mandate that pulls against the others', () => {
    for (const persona of PERSONAS) {
      expect(persona.mandate.length).toBeGreaterThan(40);
      expect(persona.priorities.length).toBeGreaterThan(0);
    }
    expect(MAYOR.mandate).not.toEqual(DEVELOPER.mandate);
  });

  it('falls back to the Planner for legacy agent ids', () => {
    expect(personaForAgentId('city_planner_01').agentId).toBe(PLANNER.agentId);
    expect(personaForAgentId('god').agentId).toBe('city_planner_01');
  });
});

describe('rotation', () => {
  it('cycles Mayor → Planner → Developer and repeats', () => {
    expect(rotationOrder(0, 5).map((p) => p.agentId)).toEqual([
      'mayor_01',
      'city_planner_01',
      'developer_01',
      'mayor_01',
      'city_planner_01',
    ]);
  });

  it('is deterministic and handles negative rounds', () => {
    expect(rotatePersona(7)).toBe(rotatePersona(7));
    expect(rotatePersona(-1).agentId).toBe('developer_01');
  });
});

describe('mock council', () => {
  it('gives every persona the voice of its own mandate', () => {
    const w = new World(1337);
    for (let i = 0; i < 200; i++) w.step();
    const briefing = w.briefing();
    const actions = mockCouncil().map((agent) => agent.decide(briefing));

    for (const action of actions) {
      expect(AgentActionSchema.safeParse(action).success).toBe(true);
      expect(action.reasoning.length).toBeGreaterThan(10);
    }
    // Agents are named after their persona, so the log can attribute moves.
    expect(actions.map((a) => a.agent_id)).toEqual([
      'mayor_01',
      'city_planner_01',
      'developer_01',
    ]);
  });

  it('keeps each persona deterministic for the same briefing', () => {
    const w = new World(99);
    for (let i = 0; i < 180; i++) w.step();
    const briefing = w.briefing();
    for (const persona of PERSONAS) {
      const mock = new MockAgent(persona);
      expect(mock.decide(briefing)).toEqual(mock.decide(briefing));
    }
  });

  it('still emits valid actions when the treasury is empty', () => {
    const mock = new MockAgent(MAYOR);
    const w = new World(7);
    w.treasury = 0;
    expect(AgentActionSchema.safeParse(mock.decide(w.briefing())).success).toBe(true);
  });
});
