import { describe, expect, it } from 'vitest';
import { initialCouncilStatus, recordTurn } from '../src/councilStatus';

describe('council status', () => {
  it('starts blank but already knows the mode and model', () => {
    const status = initialCouncilStatus('llm', 'deepseek/deepseek-chat-v3-0324:free');
    expect(status).toEqual({
      mode: 'llm',
      model: 'deepseek/deepseek-chat-v3-0324:free',
      lastTurn: null,
    });
    expect(initialCouncilStatus('mock', null).model).toBeNull();
  });

  it('records a finished turn without mutating the previous status', () => {
    const before = initialCouncilStatus('mock', null);
    const after = recordTurn(
      before,
      {
        agentId: 'city_planner_01',
        tick: 142,
        latencyMs: 3200,
        applied: true,
        summary: 'road (12,34)→(13,34)',
        persona: 'City Planner',
      },
      'connects the northeast cluster',
    );
    expect(before.lastTurn).toBeNull();
    expect(after.lastTurn).toEqual({
      agentId: 'city_planner_01',
      persona: 'City Planner',
      tick: 142,
      latencyMs: 3200,
      applied: true,
      summary: 'road (12,34)→(13,34)',
      rationale: 'connects the northeast cluster',
    });
  });

  it('keeps an empty rationale when the turn never reached the council log', () => {
    const after = recordTurn(
      initialCouncilStatus('mock', null),
      { agentId: 'developer_01', tick: 9, latencyMs: 0, applied: false, summary: 'decision failed: timeout', persona: 'Developer' },
      '',
    );
    expect(after.lastTurn?.applied).toBe(false);
    expect(after.lastTurn?.rationale).toBe('');
  });
});
