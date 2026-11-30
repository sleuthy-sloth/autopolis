import { describe, expect, it } from 'vitest';
import { parseAgentAction, makeAction, AgentActionSchema } from '@autopolis/core';
import { MockAgent, mockCouncil } from '../src/agents/mock';
import { AgentRunner } from '../src/agents/runner';
import { CouncilLog } from '../src/agents/councilLog';
import { personaForAgentId } from '../src/agents/personas';
import type { AgentAction, CityBriefing } from '@autopolis/core';
import { World } from '../src/world';

describe('MockAgent', () => {
  it('emits schema-valid actions for many decision indices', () => {
    const mock = new MockAgent();
    for (let tick = 120; tick <= 400; tick += 15) {
      const w = new World(1337);
      for (let i = 0; i < tick; i++) w.step();
      const action = mock.decide(w.briefing());
      expect(AgentActionSchema.safeParse(action).success).toBe(true);
    }
  });

  it('is deterministic for the same briefing', () => {
    const mock = new MockAgent();
    const w = new World(1337);
    for (let i = 0; i < 150; i++) w.step();
    const a = mock.decide(w.briefing());
    const b = mock.decide(w.briefing());
    expect(a).toEqual(b);
  });
});

describe('AgentRunner', () => {
  it('does not fire before minTick or before the interval elapses', () => {
    const mock = new MockAgent();
    const runner = new AgentRunner([
      { agentId: 'city_planner_01', intervalTicks: 15, minTick: 120, decide: (b) => mock.decide(b) },
    ]);
    const early = new World(1337);
    for (let i = 0; i < 119; i++) early.step();
    expect(runner.due(early)).toBeNull();
    const w = new World(1337);
    for (let i = 0; i < 130; i++) w.step();
    expect(runner.due(w)).not.toBeNull();
    runner.markRun(runner.due(w)!, w);
    expect(runner.due(w)).toBeNull(); // just ran
    for (let i = 0; i < 14; i++) w.step();
    expect(runner.due(w)).toBeNull(); // interval not elapsed
    w.step();
    expect(runner.due(w)).not.toBeNull();
  });

  it('applies the decided action to the world and logs it', async () => {
    const mock = new MockAgent();
    const runner = new AgentRunner([
      { agentId: 'city_planner_01', intervalTicks: 15, minTick: 120, decide: (b) => mock.decide(b) },
    ]);
    const w = new World(1337);
    for (let i = 0; i < 135; i++) w.step();
    const spec = runner.due(w)!;
    const outcome = await runner.run(w, spec);
    expect(outcome.applied).toBe(true);
    // The planner now aims at whatever the briefing flags worst, so the city
    // may report a coverage milestone first — its own move is still logged.
    expect(w.events.join(' | ')).toContain('city_planner_01');
  });

  it('does not overlap runs for the same agent (concurrency guard)', async () => {
    // A decide that takes a while: the next due check must not start a
    // second run while the first is still in flight.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mock = new MockAgent();
    const runner = new AgentRunner([
      {
        agentId: 'city_planner_01',
        intervalTicks: 15,
        minTick: 120,
        decide: async (b) => {
          await gate;
          return mock.decide(b);
        },
      },
    ]);
    const w = new World(1337);
    for (let i = 0; i < 135; i++) w.step();
    const spec = runner.due(w)!;
    const running = runner.run(w, spec);
    // Still in flight: due() must not offer the agent again, even after the
    // interval elapses.
    for (let i = 0; i < 20; i++) w.step();
    expect(runner.due(w)).toBeNull();
    release();
    const outcome = await running;
    expect(outcome.applied).toBe(true);
    // Now that the run finished, the agent is due again after the interval.
    for (let i = 0; i < 15; i++) w.step();
    expect(runner.due(w)).not.toBeNull();
  });

  it('rejects a schema-invalid action instead of applying it', async () => {
    const runner = new AgentRunner([
      {
        agentId: 'city_planner_01',
        intervalTicks: 15,
        minTick: 120,
        // A decide function that returns garbage the Zod schema rejects.
        decide: () =>
          ({
            agent_id: 'city_planner_01',
            action: 'FLY_TO_MOON',
            coordinates: { from: [0, 0], to: [0, 0] },
            metadata: {},
            reasoning: '',
          }) as unknown as ReturnType<MockAgent['decide']>,
      },
    ]);
    const w = new World(1337);
    for (let i = 0; i < 135; i++) w.step();
    const before = w.events.length;
    const spec = runner.due(w)!;
    const outcome = await runner.run(w, spec);
    expect(outcome.applied).toBe(false);
    expect(outcome.message).toContain('invalid action');
    expect(w.events.length).toBe(before); // nothing applied, nothing logged
  });
});

describe('parseAgentAction', () => {
  it('parses clean JSON', () => {
    const r = parseAgentAction(JSON.stringify(makeAction({ action: 'EXTEND_ROAD' })));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action.action).toBe('EXTEND_ROAD');
  });

  it('strips markdown fences', () => {
    const r = parseAgentAction('```json\n' + JSON.stringify(makeAction({ action: 'SET_ZONING' })) + '\n```');
    expect(r.ok).toBe(true);
  });

  it('extracts JSON from prose', () => {
    const wrapped = `Here you go:\n${JSON.stringify(makeAction({ action: 'ADJUST_TAX_RATE' }))}\nHope that helps!`;
    const r = parseAgentAction(wrapped);
    expect(r.ok).toBe(true);
  });

  it('repairs point actions that omitted coordinates.to', () => {
    const r = parseAgentAction(
      '{"agent_id":"p","action":"BUILD_STRUCTURE","coordinates":{"from":[5,5]},"metadata":{"structure":"POWER_PLANT"}}',
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action.coordinates.to).toEqual([5, 5]);
  });

  it('rejects invalid output with useful errors', () => {
    const bad = parseAgentAction('{"agent_id":"p","action":"FLY_TO_MOON"}');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.length).toBeGreaterThan(0);
    const notJson = parseAgentAction('I think we should build more roads.');
    expect(notJson.ok).toBe(false);
  });


describe('AgentRunner council memory', () => {
  it('records every decision so the next speaker can react to it', async () => {
    const council = new CouncilLog();
    const w = new World(1337);
    for (let i = 0; i < 200; i++) w.step();
    const agents = mockCouncil().map((mock, index) => ({
      agentId: mock.agentId,
      persona: personaForAgentId(mock.agentId),
      decide: (b: CityBriefing) => mock.decide(b),
      intervalTicks: 15,
      minTick: 120 + index * 5,
    }));
    const runner = new AgentRunner(agents, council);

    for (let i = 0; i < agents.length; i++) {
      const due = runner.due(w);
      expect(due).not.toBeNull();
      await runner.run(w, due!);
    }
    expect(council.length).toBe(3);
    const personas = council.list().map((e) => e.persona);
    expect(personas).toEqual(['Mayor', 'City Planner', 'Developer']);
    for (const entry of council.list()) expect(entry.rationale.length).toBeGreaterThan(0);
  });

  it('remembers rejected decisions too', async () => {
    const council = new CouncilLog();
    const w = new World(1337);
    w.step(); // due() needs at least one tick since the last run
    const runner = new AgentRunner(
      [{
        agentId: 'mayor_01',
        persona: personaForAgentId('mayor_01'),
        decide: () => ({ action: 'FLY_TO_MOON' }) as unknown as AgentAction,
        intervalTicks: 1,
        minTick: 0,
      }],
      council,
    );
    const event = await runner.run(w, runner.due(w)!);
    expect(event.applied).toBe(false);
    expect(council.length).toBe(1);
    expect(council.list()[0].applied).toBe(false);
  });
});

});
