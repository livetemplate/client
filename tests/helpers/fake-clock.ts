import type { Clock } from "../../transport/connection";

/** A clock that moves only when the test says it. */
export class FakeClock implements Clock {
  private time = 1_000_000;
  private readonly plans = new Set<{ at: number; work: () => void }>();

  constructor(readonly chance: () => number = () => 1) {}

  now(): number {
    return this.time;
  }

  after(ms: number, work: () => void): () => void {
    const plan = { at: this.time + ms, work };
    this.plans.add(plan);
    return () => void this.plans.delete(plan);
  }

  /** The number of timers that still run. */
  get open(): number {
    return this.plans.size;
  }

  /** Also lets the promises of each moment go on. */
  async pass(ms: number): Promise<void> {
    const end = this.time + ms;
    await settle();
    for (;;) {
      let next: { at: number; work: () => void } | undefined;
      for (const plan of this.plans) if (plan.at <= end && (!next || plan.at < next.at)) next = plan;
      if (!next) break;
      this.time = next.at;
      this.plans.delete(next);
      next.work();
      await settle();
    }
    this.time = end;
  }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
