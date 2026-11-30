/**
 * prompt.ts — builds the agent's system + user prompts from a CityBriefing.
 */
import {
  ACTION_TYPES,
  ZONE_TYPES,
  STRUCTURE_TYPES,
  briefingLegend,
  BRIEFING_GRID,
  type CityBriefing,
} from '@autopolis/core';
import type { Persona } from './personas';
import type { ParseIssue, ActionCoordinates } from '@autopolis/core';

export function systemPrompt(agentId: string, persona?: Persona): string {
  return [
    persona
      ? `You are the ${persona.title} (${agentId}) on the Autopolis city council, an emergent city simulation.`
      : `You are ${agentId}, the City Planner agent in Autopolis, an emergent city simulation.`,
    'You make ONE decision per turn to grow or improve the city.',
    '',
    ...(persona
      ? [persona.mandate, '', 'YOUR PRIORITIES:', ...persona.priorities.map((p) => `  - ${p}`), '']
      : []),
    'ACTIONS (choose exactly one):',
    ...ACTION_TYPES.map((a) => `  ${a}`),
    '',
    `ZONES: ${ZONE_TYPES.join(', ')}  STRUCTURES: ${STRUCTURE_TYPES.join(', ')}`,
    '',
    'RULES:',
    '- Respond with ONLY a single JSON object. No markdown, no commentary.',
    '- coordinates ALWAYS contain BOTH from and to, each an [x, y] pair.',
    '  For point actions (BUILD_STRUCTURE, UPGRADE_INFRASTRUCTURE, ADJUST_TAX_RATE) set to = from.',
    '- EXTEND_ROAD: from -> to is the Manhattan road corridor to pave.',
    '- SET_ZONING: metadata.zone = one of the ZONES; from/to define the region to rezone.',
    '- BUILD_STRUCTURE: metadata.structure = one of the STRUCTURES; place at coordinates.from.',
    '- UPGRADE_INFRASTRUCTURE: metadata.target = "power" or "water" (extends coverage range).',
    '- ADJUST_TAX_RATE: metadata.tax_rate = number 0-30 (%).',
    '- Keep reasoning short (one sentence).',
    '',
    'JSON shape:',
    '{"agent_id":"' + agentId + '","action":"EXTEND_ROAD","coordinates":{"from":[30,32],"to":[35,32]},"metadata":{},"reasoning":"..."}',
  ].join('\n');
}

export function userPrompt(b: CityBriefing, council: string[] = []): string {
  const { stats } = b;
  const block = Math.max(1, Math.ceil(b.width / BRIEFING_GRID));
  const lines = [
    `TICK ${b.tick} | seed ${b.seed} | biome ${b.biome}`,
    `population ${stats.population} | zones R${stats.zones.residential} C${stats.zones.commercial} I${stats.zones.industrial}`,
    `coverage power ${(stats.powerCoverage * 100).toFixed(0)}% water ${(stats.waterCoverage * 100).toFixed(0)}%`,
    `roads ${stats.infrastructure.roadTiles} rails ${stats.infrastructure.railTiles} road-components ${stats.roadComponents}`,
    `treasury ${b.treasury} | tax ${b.taxRate}%`,
    `RECENT: ${b.recentEvents.length ? b.recentEvents.join(' | ') : 'nothing yet'}`,
    '',
    `Grid is ${b.width}x${b.height}; coordinates are FULL-GRID integers 0-${b.width - 1}, 0-${b.height - 1}.`,
    `The city center is approximately (${Math.floor(b.width / 2)}, ${Math.floor(b.height / 2)}).`,
    `8x8 dominance map (legend ${briefingLegend()}) — block (bx,by) covers grid x=bx*${block}..bx*${block}+${block - 1}:`,
    // Space-separated codes: tile codes run to 12, so joining without a
    // separator makes rows unparseable (is "1011" 10+11 or 1+0+1+1?).
    b.map.map((row) => row.join(' ')).join('\n'),
    '',
    hotspotSection(b),
    ...(council.length
      ? ['', 'COUNCIL LOG (recent decisions by the other members — react to these, do not repeat them):', ...council.map((l) => `  ${l}`)]
      : []),
    '',
    'Choose ONE action. Consider the hotspots above, coverage gaps, disconnected roads, and treasury.',
  ].join('\n');
  return lines;
}

/**
 * Hotspots, in prompt form. Coordinates are exact so the model can copy them
 * straight into `coordinates.from` instead of converting a block index.
 */
function hotspotSection(b: CityBriefing): string {
  if (!b.hotspots || b.hotspots.length === 0) return 'HOTSPOTS: none — no coverage gaps or road dead-ends found.';
  return [
    'HOTSPOTS (exact coordinates — put these straight into your action):',
    ...b.hotspots.map(
      (h) => `  - (${h.x},${h.y}) ${h.kind} severity ${h.severity.toFixed(2)}: ${h.note}`,
    ),
  ].join('\n');
}

/**
 * The corrective turn after a rejected reply.
 *
 * Two things make a retry worth spending tokens on: the exact validator
 * complaints, and a quote of the coordinates that were rejected. Without the
 * second, a model that invented (99, -3) will happily invent it again.
 */
export function retryPrompt(input: {
  issues: ParseIssue[];
  coordinates?: ActionCoordinates;
  width: number;
  height: number;
}): string {
  const lines = [
    'Your last reply was REJECTED by the action validator. Return one corrected JSON object — nothing else.',
    '',
    'VALIDATOR ERRORS:',
    ...input.issues.map((i) => `  - ${i.path}: ${i.message}`),
  ];
  if (input.coordinates) {
    const { from, to } = input.coordinates;
    const shown = `from=${from ? `[${from[0]}, ${from[1]}]` : 'missing'} to=${to ? `[${to[0]}, ${to[1]}]` : 'missing'}`;
    lines.push('', `REJECTED COORDINATES: ${shown}`);
  }
  lines.push(
    '',
    `Valid coordinates are integers x in 0-${input.width - 1}, y in 0-${input.height - 1}.`,
    'Both `from` and `to` must be present, even for point actions (set to = from).',
  );
  return lines.join('\n');
}
