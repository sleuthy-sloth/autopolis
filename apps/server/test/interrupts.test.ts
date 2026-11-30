/**
 * interrupts.ts — the council convenes when something happens.
 *
 * The risk with interrupts is the opposite of missing a crisis: firing on
 * every tick of a bad stretch and hammering the LLM. These tests pin both
 * halves — each trigger fires once, and the cooldown holds the line.
 */
import { describe, expect, it } from 'vitest';
import { World } from '../src/world';
import { AgentRunner } from '../src/agents/runner';
import { CouncilLog } from '../src/agents/councilLog';
import { PERSONAS } from '../src/agents/personas';
import { makeAction } from '@autopolis/core';
import {
  INTERRUPT_COOLDOWN_TICKS,
  InterruptController,
  POWER_DEFICIT_THRESHOLD,
} from '../src/agents/interrupts';

function healthyWorld(): World {
  const w = new World(1337);
  for (let i = 0; i < 5; i++) w.step();
  return w;
}

describe('InterruptController', () => {
  it('stays quiet while nothing is wrong', () => {
    expect(new InterruptController().evaluate(healthyWorld())).toBeNull();
  });

  it('convenes when the city goes insolvent', () => {
    const world = healthyWorld();
    world.treasury = -50;
    const hit = new InterruptController().evaluate(world);
    expect(hit?.reason).toBe('treasury');
    expect(hit?.detail).toContain('-50');
  });

  it('convenes when power falls past the threshold, not before', () => {
    const world = healthyWorld();
    // Pretend the city has districts to serve, then starve them of power.
    world.stats = {
      ...world.stats,
      zones: { residential: 12, commercial: 0, industrial: 0 },
      powerCoverage: 1 - POWER_DEFICIT_THRESHOLD + 0.05,
    };
    expect(new InterruptController().evaluate(world)).toBeNull(); // just inside
    world.stats = { ...world.stats, powerCoverage: 0.5 }; // 50% of the city dark
    expect(new InterruptController().evaluate(world)?.reason).toBe('power-deficit');
  });

  it('holds the cooldown through a bad stretch instead of firing every tick', () => {
    const ctrl = new InterruptController();
    const world = healthyWorld();
    world.treasury = -10;

    expect(ctrl.evaluate(world)?.reason).toBe('treasury');
    world.step();
    expect(ctrl.evaluate(world)).toBeNull(); // one tick later: still owed a turn
    for (let i = 0; i < INTERRUPT_COOLDOWN_TICKS; i++) world.step();
    expect(ctrl.evaluate(world)?.reason).toBe('treasury'); // cooldown elapsed
  });

  it('queues a human intervention and consumes it exactly once', () => {
    const ctrl = new InterruptController();
    const world = healthyWorld();
    ctrl.noteIntervention('a flood struck the city');

    const first = ctrl.evaluate(world);
    expect(first?.reason).toBe('intervention');
    expect(first?.detail).toContain('flood');
    expect(ctrl.evaluate(world)).toBeNull(); // not reported twice
  });

  it('drops a queued intervention when the world is reset', () => {
    const ctrl = new InterruptController();
    ctrl.noteIntervention('a fire tore through the east district');
    ctrl.clear();
    expect(ctrl.evaluate(healthyWorld())).toBeNull();
  });
});

describe('AgentRunner.runInterrupt', () => {
  it('sends money trouble to the Mayor and coverage trouble to the Planner', async () => {
    const called: string[] = [];
    const specs = PERSONAS.map((persona) => ({
      agentId: persona.agentId,
      persona,
      decide: () => {
        called.push(persona.agentId);
        return makeAction({ agent_id: persona.agentId, action: 'ADJUST_TAX_RATE', metadata: { tax_rate: 9 } });
      },
      intervalTicks: 15,
      minTick: 0,
    }));
    const runner = new AgentRunner(specs, new CouncilLog());
    const world = healthyWorld();

    await runner.runInterrupt(world, 'treasury');
    expect(called).toEqual(['mayor_01']);
    await runner.runInterrupt(world, 'power-deficit');
    expect(called).toEqual(['mayor_01', 'city_planner_01']);
  });

  it('declines to interrupt while the agents are busy', async () => {
    // A decide() that never returns: every agent is in flight, so an interrupt
    // must not stack another request on top.
    const specs = PERSONAS.map((persona) => ({
      agentId: persona.agentId,
      persona,
      decide: () => new Promise<never>(() => {}),
      intervalTicks: 15,
      minTick: 0,
    }));
    const runner = new AgentRunner(specs, new CouncilLog());
    const world = healthyWorld();

    // Every persona must actually be busy for the guard to bite — one free
    // agent is exactly who an interrupt should go to.
    for (const spec of specs) void runner.run(world, spec);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await runner.runInterrupt(world, 'treasury')).toBeNull();
  });
});
