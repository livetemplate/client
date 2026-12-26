import type { Logger } from "../utils/logger";

/** After so many waiting updates that each started the next one, the browser gets its turn. */
const MOST_ROUNDS = 100;

/**
 * The page can start an update while another one changes it, for example from a custom
 * element or a handler for `blur`. Patch works by a plan, so the new update waits until
 * the first one is over, with its events. All updates run in the sequence in which they
 * came. Only an update from an event of another one runs at once, if none waits.
 */
export class Turns {
  private readonly waiting: (() => void)[] = [];
  private changing = false;
  private running = false;
  /** The next update is a part of the one that runs. */
  private isPart = false;

  constructor(private readonly logger: Logger) {}

  take(work: () => void): void {
    if (this.running && !this.changing && (this.isPart || this.waiting.length === 0)) return work();
    this.waiting.push(work);
    // With others before it, a run comes that has all of them.
    if (!this.running && this.waiting.length === 1) this.run();
  }

  /** The part of an update that must be alone. */
  change<T>(work: () => T): T {
    this.changing = true;
    this.isPart = false;
    try {
      return work();
    } finally {
      this.changing = false;
    }
  }

  /** An update in work does not wait for the updates after the one that runs. */
  asPart<T>(work: () => T): T {
    this.isPart = true;
    try {
      return work();
    } finally {
      this.isPart = false;
    }
  }

  /** Another page comes. */
  clear(): void {
    this.waiting.length = 0;
  }

  /** Runs all that wait, also after one that fails. The first error goes to the caller. */
  private run(): void {
    const errors: unknown[] = [];
    this.running = true;
    for (let round = 0; this.waiting.length > 0 && round < MOST_ROUNDS; round++) {
      for (let left = this.waiting.length; left > 0; left--) {
        try {
          this.waiting.shift()?.();
        } catch (err) {
          errors.push(err);
        }
      }
    }
    this.running = false;
    if (this.waiting.length > 0) {
      this.logger.warn("each update of the page starts another one");
      setTimeout(() => this.run());
    }
    if (errors.length > 0) throw errors[0];
  }
}
