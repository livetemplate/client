/**
 * How an action ended. A lost one has no answer, so nobody knows if the server
 * did it.
 */
export type ActionResult = "accepted" | "refused" | "lost";

/** Over a socket, these messages of an upload have no number, because no update answers them. */
export const NO_NUMBER = new Set(["upload_start", "upload_chunk", "cancel_upload"]);

export interface EndedAction {
  n: number;
  result: ActionResult;
}

/** Counts the actions of one client, and knows which of them wait for their answer. */
export class OpenActions {
  private last = 0;
  /** In the sequence of sending. */
  private readonly open = new Map<number, "socket" | "request">();

  /** The number of a new action. */
  next(): number {
    return ++this.last;
  }

  sent(n: number, over: "socket" | "request"): void {
    this.open.set(n, over);
  }

  isOpen(n: number): boolean {
    return this.open.has(n);
  }

  /**
   * Ends an action, and returns all actions that ended, the oldest first. The server
   * answers the messages of one socket in their sequence, so an earlier one without
   * an answer gets none any more.
   */
  end(n: number, result: ActionResult): EndedAction[] {
    const over = this.open.get(n);
    if (!over) return [];
    const ended = over === "socket" ? this.loseSocket(n) : [];
    this.open.delete(n);
    return [...ended, { n, result }];
  }

  /** The answers to the actions of this socket do not come. */
  socketClosed(): EndedAction[] {
    return this.loseSocket();
  }

  /** The page went away, and with it the actions that wait. */
  reset(): void {
    this.open.clear();
  }

  private loseSocket(before?: number): EndedAction[] {
    const lost: EndedAction[] = [];
    for (const [n, over] of this.open) {
      if (n === before) break;
      if (over !== "socket") continue;
      this.open.delete(n);
      lost.push({ n, result: "lost" });
    }
    return lost;
  }
}
