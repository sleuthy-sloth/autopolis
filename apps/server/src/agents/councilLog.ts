/**
 * councilLog.ts — the short shared memory of who did what and why.
 *
 * Agents deciding in isolation repeat each other's work and contradict each
 * other silently. A bounded rolling log of the last few decisions is injected
 * into every prompt, so each persona reacts to the others' moves rather than
 * guessing. Bounded on purpose: an unbounded log grows the prompt forever and
 * the city would eventually spend more tokens describing itself than running.
 */
export interface CouncilEntry {
  tick: number;
  agentId: string;
  /** Persona title, e.g. "Mayor" — what a reader recognises. */
  persona: string;
  /** The agent's own one-line justification, trimmed to RATIONALE_MAX. */
  rationale: string;
  /** What actually happened: the action and whether it was applied. */
  summary: string;
  applied: boolean;
}

/** Entries kept. Older entries are dropped, newest last. */
export const COUNCIL_LOG_CAP = 5;

/** Rationales are prompt budget: one line is enough to steer the next agent. */
export const RATIONALE_MAX = 140;

export function truncateRationale(text: string, max = RATIONALE_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

export class CouncilLog {
  private entries: CouncilEntry[] = [];

  /** Append one decision, dropping the oldest when over the cap. */
  record(entry: CouncilEntry): void {
    this.entries.push({
      ...entry,
      rationale: truncateRationale(entry.rationale),
    });
    if (this.entries.length > COUNCIL_LOG_CAP) {
      this.entries.splice(0, this.entries.length - COUNCIL_LOG_CAP);
    }
  }

  /** Oldest → newest. */
  list(): readonly CouncilEntry[] {
    return this.entries;
  }

  get length(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries = [];
  }

  /** Prompt lines for the user turn. Empty array when nothing has happened. */
  toPromptLines(): string[] {
    return this.entries.map(
      (e) =>
        `t${e.tick} ${e.persona} (${e.agentId}): ${e.summary}${e.applied ? '' : ' — REJECTED'}` +
        (e.rationale ? ` — "${e.rationale}"` : ''),
    );
  }
}
