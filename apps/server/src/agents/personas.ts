/**
 * personas.ts — who gets to decide, and what they care about.
 *
 * One planner answering to itself produces a city that only ever does one
 * thing. Three personas with conflicting mandates produce something closer to
 * a council: the Mayor guards the treasury, the Planner chases coverage and
 * connectivity, and the Developer pushes density. Their mandates are injected
 * into the prompt, so the conflict happens inside the model's reasoning rather
 * than in our code.
 *
 * Agent ids are persisted in action payloads and the event log, so they are
 * part of the contract — never rename them casually.
 */
export interface Persona {
  /** agent_id used on every action this persona issues. */
  agentId: string;
  title: string;
  /** The one-paragraph mandate that goes into the system prompt. */
  mandate: string;
  /** What this persona is allowed to care about, in prompt language. */
  priorities: string[];
}

export const MAYOR: Persona = {
  agentId: 'mayor_01',
  title: 'Mayor',
  mandate:
    'You are the Mayor. The city must stay solvent and liveable: protect the treasury, keep taxes tolerable, and make sure growth is paid for.',
  priorities: [
    'Treasury health first — never spend the city into a deficit.',
    'Keep the tax rate moderate (7-14%) unless the budget is in trouble.',
    'Power and water coverage shortfalls are a liveability crisis; fix them.',
  ],
};

export const PLANNER: Persona = {
  agentId: 'city_planner_01',
  title: 'City Planner',
  mandate:
    'You are the City Planner. The city must work: connect districts with roads and bring power and water to every neighbourhood before it sprawls further.',
  priorities: [
    'Road connectivity — one connected city beats many fragments.',
    'Serve unpowered and unwatered clusters before zoning new land.',
    'Prefer infrastructure that unlocks the most tiles per coin.',
  ],
};

export const DEVELOPER: Persona = {
  agentId: 'developer_01',
  title: 'Developer',
  mandate:
    'You are the Developer. The city must grow: add housing and commerce next to serviced land, and raise density where infrastructure already exists.',
  priorities: [
    'Zone new residential and commercial land near existing roads and coverage.',
    'Raise density in the core rather than sprawling outward.',
    'Accept higher costs when the location is prime.',
  ],
};

/** The council, in speaking order. Round-robin over this list. */
export const PERSONAS: readonly Persona[] = [MAYOR, PLANNER, DEVELOPER];

/** Look up a persona by agent id; falls back to the Planner for legacy ids. */
export function personaForAgentId(agentId: string): Persona {
  return PERSONAS.find((p) => p.agentId === agentId) ?? PLANNER;
}

/**
 * Deterministic round-robin: who speaks on turn N.
 * Pure in `round`, so a replayed ledger produces the same council.
 */
export function rotatePersona(round: number): Persona {
  const index = ((Math.floor(round) % PERSONAS.length) + PERSONAS.length) % PERSONAS.length;
  return PERSONAS[index];
}

/** Speaking order for the next `count` rounds, starting at `round`. */
export function rotationOrder(round: number, count: number): Persona[] {
  return Array.from({ length: count }, (_, i) => rotatePersona(round + i));
}
