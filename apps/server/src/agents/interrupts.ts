/**
 * interrupts.ts — the council convenes when something happens, not only when
 * its turn comes round.
 *
 * Three things warrant cutting the queue: the treasury going negative, the
 * power grid falling far enough behind to stall growth, and a human reaching
 * in with a disaster or policy change. Everything else can wait for the next
 * scheduled turn.
 *
 * Two guards keep this from becoming a denial-of-service on the LLM endpoint:
 * a minimum cooldown in ticks between interrupt-triggered runs, and the
 * runner's own in-flight check (see AgentRunner.runInterrupt) so an interrupt
 * never stacks a second request on a slow first one.
 */
import type { World } from '../world';

export type InterruptReason = 'treasury' | 'power-deficit' | 'intervention';

export interface Interrupt {
  reason: InterruptReason;
  /** One line for the newsfeed and the log. */
  detail: string;
}

/** Minimum ticks between interrupt-triggered council runs. */
export const INTERRUPT_COOLDOWN_TICKS = 5;

/** Unserved share of the city above which power counts as a crisis. */
export const POWER_DEFICIT_THRESHOLD = 0.2;

export class InterruptController {
  private lastInterruptTick = Number.NEGATIVE_INFINITY;
  private pendingIntervention: string | null = null;

  constructor(private readonly cooldownTicks: number = INTERRUPT_COOLDOWN_TICKS) {}

  /** A human intervened — remember it until the council can respond. */
  noteIntervention(detail: string): void {
    this.pendingIntervention = detail;
  }

  /** Forget a pending intervention (e.g. the world was reset). */
  clear(): void {
    this.pendingIntervention = null;
    this.lastInterruptTick = Number.NEGATIVE_INFINITY;
  }

  /**
   * Decide whether the council should be convened at this tick.
   * Returns null when nothing is wrong, or when we interrupted too recently —
   * in which case a pending human intervention stays queued for later.
   */
  evaluate(world: World): Interrupt | null {
    const found = this.detect(world);
    if (!found) return null;
    if (world.tick - this.lastInterruptTick < this.cooldownTicks) return null;
    this.lastInterruptTick = world.tick;
    if (found.reason === 'intervention') this.pendingIntervention = null;
    return found;
  }

  /** What is wrong right now, ignoring the cooldown. */
  private detect(world: World): Interrupt | null {
    if (this.pendingIntervention) {
      return { reason: 'intervention', detail: this.pendingIntervention };
    }
    if (world.treasury < 0) {
      return {
        reason: 'treasury',
        detail: `the treasury is ${Math.round(world.treasury)}¤ — the city is insolvent`,
      };
    }
    const deficit = 1 - (world.stats?.powerCoverage ?? 1);
    // An empty city reports 0% coverage — nothing to serve yet, so nothing is
    // wrong. This is only a crisis once there are districts depending on it.
    const districts =
      (world.stats?.zones.residential ?? 0) +
      (world.stats?.zones.commercial ?? 0) +
      (world.stats?.zones.industrial ?? 0);
    if (districts > 0 && deficit > POWER_DEFICIT_THRESHOLD) {
      return {
        reason: 'power-deficit',
        detail: `power is ${Math.round(deficit * 100)}% short — growth is stalling`,
      };
    }
    return null;
  }
}
