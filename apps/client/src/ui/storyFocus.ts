/**
 * storyFocus.ts — extract a world coordinate from a story headline.
 *
 * Council actions report their location inline (`road (12,34)→(13,34)`), so
 * those stories are clickable: the first coordinate pair flies the camera to
 * the site. Milestones without a location (population, treasury, weather)
 * stay plain text — inventing a coordinate for them would be a lie.
 */
export interface StoryFocus {
  x: number;
  y: number;
}

/** Matches the first `(x,y)` pair in a headline, e.g. `road (12,34)→(13,34)`. */
const COORDINATE_PATTERN = /\((\d{1,4}),\s*(\d{1,4})\)/;

/**
 * The first grid coordinate named in a story, or null when the story names
 * no location. Bounds are validated by the scene, which knows the grid size.
 */
export function coordinatesFromStory(text: string): StoryFocus | null {
  const match = COORDINATE_PATTERN.exec(text);
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
  return { x, y };
}
