import { describe, expect, it } from 'vitest';
import { StoriesPanel } from '../ui/StoriesPanel';
import { button, render } from '../../test/render';
describe('city stories', () => {
  it('keeps every supplied event readable including long decisions', () => {
    const long = 't120 city_planner_01: '.concat('Connecting districts and extending infrastructure. '.repeat(10));
    const h = render(<StoriesPanel events={[long, 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']} tick={120} connected />);
    expect(h.container.querySelectorAll('li')).toHaveLength(8);
    expect(h.container.textContent).toContain(long);
    h.unmount();
  });
  it('explains planner timing then decisions, with an offline override', () => {
    const h = render(<StoriesPanel events={[]} tick={20} connected />);
    expect(h.container.textContent).toMatch(/two minutes/i);
    h.rerender(<StoriesPanel events={[]} tick={150} connected />);
    expect(h.container.textContent).toMatch(/decisions.*appear/i);
    h.rerender(<StoriesPanel events={[]} tick={20} connected={false} />);
    expect(h.container.textContent).toMatch(/connect/i);
    h.unmount();
  });
  it('marks located stories as jump targets and reports their coordinates', () => {
    const jumps: Array<{ x: number; y: number }> = [];
    const h = render(<StoriesPanel
      events={[
        't142 city_planner_01: road (12,34)→(13,34) in the northeast district',
        't55 🏠 Population passes 2,500 — a real metropolis.',
      ]}
      tick={142}
      connected
      onFocus={f => jumps.push(f)}
    />);
    expect(h.container.querySelectorAll('.story-jump')).toHaveLength(1);
    button(h.container, 'city_planner_01: road (12,34)→(13,34) in the northeast district').click();
    expect(jumps).toEqual([{ x: 12, y: 34 }]);
    h.unmount();
  });
  it('renders stories as plain text when no focus handler is wired (standalone)', () => {
    const h = render(<StoriesPanel events={['t9 god: BUILD_STRUCTURE (30,30)']} tick={9} connected />);
    expect(h.container.querySelectorAll('.story-jump')).toHaveLength(0);
    h.unmount();
  });
});
