import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { HUD } from '../ui/HUD';
import { render, button } from '../../test/render';
import type { SimSpeed } from '@autopolis/core';
function props() {
  return { selection: null, cityStats: null, city: null, serverStatus: 'connected' as const,
    hasWorld: false, overlay: 'none' as const, hasResources: false, activePanel: null,
    onPanelChange: vi.fn(), onOverlayChange: vi.fn(), panelContent: null,
    speed: 1 as SimSpeed, onSpeedChange: vi.fn() };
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

});
