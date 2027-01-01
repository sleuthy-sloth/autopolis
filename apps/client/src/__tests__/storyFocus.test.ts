import { describe, expect, it } from 'vitest';
import { coordinatesFromStory } from '../ui/storyFocus';

describe('coordinatesFromStory', () => {
  it('reads the first coordinate pair in a council action headline', () => {
    expect(coordinatesFromStory(
      't142 city_planner_01: road (12,34)→(13,34) [-120¤] in the northeast district',
    )).toEqual({ x: 12, y: 34 });
  });

  it('reads god actions and rejects, which also carry coordinates', () => {
    expect(coordinatesFromStory('t9 god: BUILD_STRUCTURE (30,30) rejected — insufficient funds'))
      .toEqual({ x: 30, y: 30 });
  });

  it('returns null for stories with no location', () => {
    expect(coordinatesFromStory('t55 🏠 Population passes 2,500 — a real metropolis.')).toBeNull();
    expect(coordinatesFromStory('t3 ⚡ A new power plant comes online.')).toBeNull();
    expect(coordinatesFromStory('t7 🏛 God: treasury boosted by 1,000¤')).toBeNull();
  });

  it('is not fooled by non-coordinate parentheses', () => {
    expect(coordinatesFromStory('t5 The council convenes (again).')).toBeNull();
    expect(coordinatesFromStory('t6cost (-1,2)')).toBeNull();
  });
});
