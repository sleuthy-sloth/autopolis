import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { HUD } from '../ui/HUD';
import { render, button } from '../../test/render';
import type { SimSpeed } from '@autopolis/core';
import type { CouncilStatus } from '../useEngine';
function props() {
  return { selection: null, cityStats: null, city: null, serverStatus: 'connected' as const,
    hasWorld: false, overlay: 'none' as const, hasResources: false, activePanel: null,
    onPanelChange: vi.fn(), onOverlayChange: vi.fn(), panelContent: null,
    speed: 1 as SimSpeed, onSpeedChange: vi.fn(), council: null as CouncilStatus | null };
}
describe('observatory shell', () => {
  it('shows unavailable metrics rather than inventing city values', () => {
    const h = render(<HUD {...props()} />);
    expect(Array.from(h.container.querySelectorAll('.metric-value')).map(e => e.textContent)).toEqual(['—','—','—','—']);
    expect(h.container.querySelector('.tile-inspector')).toBeNull();
    h.unmount();
  });
  it('starts a different panel at the top instead of retaining the previous scroll position', () => {
    const p = props(); const h = render(<HUD {...p} activePanel="stories" panelContent={<p>Stories</p>} />);
    const body = h.container.querySelector<HTMLElement>('.drawer-body')!;
    body.scrollTop = 100;
    h.rerender(<HUD {...p} activePanel="help" panelContent={<p>Help</p>} />);
    expect(body.scrollTop).toBe(0);
    h.unmount();
  });
  it('selects panels and overlays explicitly and disables missing resource data', () => {
    const p = props(); const h = render(<HUD {...p} />);
    expect(button(h.container, 'Power').disabled).toBe(true);
    act(() => button(h.container, 'Stories').click());
    expect(p.onPanelChange).toHaveBeenCalledWith('stories');
    h.rerender(<HUD {...p} activePanel="stories" hasResources overlay="power" panelContent={<p>A complete decision</p>} />);
    expect(button(h.container, 'Stories').getAttribute('aria-pressed')).toBe('true');
    expect(button(h.container, 'Power').getAttribute('aria-pressed')).toBe('true');
    act(() => button(h.container, 'Water').click());
    expect(p.onOverlayChange).toHaveBeenCalledWith('water');
    expect(h.container.querySelectorAll('.drawer')).toHaveLength(1);
    h.unmount();
  });


describe('simulation speed controls', () => {
  /** Speed buttons are labelled by aria-label; their label text is a glyph. */
  const speedButton = (container: HTMLElement, label: string): HTMLButtonElement =>
    container.querySelector<HTMLButtonElement>(`.speed-tools button[aria-label="${label}"]`)!;

  it('offers pause plus 1x/2x/5x and marks the engine speed pressed', () => {
    const h = render(<HUD {...props()} />);
    expect(Array.from(h.container.querySelectorAll('.speed-tools button')).map(b => b.textContent))
      .toEqual(['⏸', '1x', '2x', '5x']);
    expect(speedButton(h.container, 'Pause the city').getAttribute('aria-pressed')).toBe('false');
    expect(speedButton(h.container, 'Run at 1 times speed').getAttribute('aria-pressed')).toBe('true');
    h.unmount();
  });

  it('asks the engine for a new speed instead of changing it locally', () => {
    const p = props();
    const h = render(<HUD {...p} />);
    act(() => speedButton(h.container, 'Pause the city').click());
    expect(p.onSpeedChange).toHaveBeenCalledWith(0);
    act(() => speedButton(h.container, 'Run at 5 times speed').click());
    expect(p.onSpeedChange).toHaveBeenCalledWith(5);
    h.unmount();
  });

  it('follows the engine when another client changes speed', () => {
    const p = props();
    const h = render(<HUD {...p} speed={5} />);
    expect(speedButton(h.container, 'Run at 5 times speed').getAttribute('aria-pressed')).toBe('true');
    h.rerender(<HUD {...p} speed={0} />);
    expect(speedButton(h.container, 'Pause the city').getAttribute('aria-pressed')).toBe('true');
    h.unmount();
  });

  it('cannot touch speed while the engine is offline', () => {
    const p = props();
    const h = render(<HUD {...p} serverStatus="offline" />);
    expect(speedButton(h.container, 'Pause the city').disabled).toBe(true);
    act(() => speedButton(h.container, 'Pause the city').click());
    expect(p.onSpeedChange).not.toHaveBeenCalled();
    h.unmount();
  });
});

describe('council observability', () => {
  it('stays quiet until the engine reports a council', () => {
    const h = render(<HUD {...props()} />);
    expect(h.container.querySelector('.council-status')).toBeNull();
    h.unmount();
  });

  it('shows the mode, model, and the last turn with latency and rationale', () => {
    const council: CouncilStatus = {
      mode: 'llm',
      model: 'deepseek/deepseek-chat-v3-0324:free',
      lastTurn: {
        agentId: 'city_planner_01',
        persona: 'City Planner',
        tick: 142,
        latencyMs: 3200,
        applied: true,
        summary: 'road (12,34)→(13,34)',
        rationale: 'connects the unpowered northeast cluster',
      },
    };
    const h = render(<HUD {...props()} council={council} />);
    const strip = h.container.querySelector('.council-status')!;
    expect(strip.querySelector('.council-mode')!.textContent).toContain('deepseek');
    expect(strip.querySelector('.council-last')!.textContent)
      .toContain('City Planner @ t142 · 3.2 s · applied');
    expect(strip.textContent).toContain('connects the unpowered northeast cluster');
    h.unmount();
  });

  it('marks rejected turns and survives mock mode with no model', () => {
    const council: CouncilStatus = {
      mode: 'mock',
      model: null,
      lastTurn: {
        agentId: 'mayor_01', persona: 'Mayor', tick: 3, latencyMs: 0,
        applied: false, summary: 'invalid action: treasury below cost', rationale: '',
      },
    };
    const h = render(<HUD {...props()} council={council} />);
    const strip = h.container.querySelector('.council-status')!;
    expect(strip.textContent).toContain('Mock council');
    expect(strip.textContent).toContain('rejected');
    expect(strip.textContent).not.toContain('“');
    h.unmount();
  });

  it('says the council has not spoken yet when the status has no turns', () => {
    const h = render(<HUD {...props()} council={{ mode: 'mock', model: null, lastTurn: null }} />);
    expect(h.container.textContent).toContain('The council has not spoken yet.');
    h.unmount();
  });
});

});
