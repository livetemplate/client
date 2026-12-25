import type { ResponseMetadata } from "../types";
import type { PageMessage } from "./decode";

/** The action that asks core for the full page. Core answers it, and no form waits for it. */
export const FULL_PAGE = "__full__";

/** What a message says about the action of the user, for the form that waits. */
export interface Reply {
  meta?: ResponseMetadata;
  /** The number of the action. */
  answers?: number;
  /** The form or button that it answers. */
  submission: number;
  /** Set for an answer over HTTP: a full page from the socket does not have its change. */
  message?: PageMessage;
}

/**
 * What happens after an update that the client could not apply. The page is then
 * wrong, and the server does not know it: its next update has only the next
 * changes. So the client asks for the full page one time, and applies no other
 * update until it arrives.
 *
 * - right: the page shows all updates.
 * - asked: the full page is on its way.
 * - gaveUp: the full page failed too.
 * - old: the full page failed, and then the user did something. The next message
 *   is a reason to ask again.
 */
export class Repair {
  private state: "right" | "asked" | "gaveUp" | "old" = "right";
  private replies: Reply[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly client: {
      ask(): void;
      /** Ends the actions of these replies. The page does not show what they changed. */
      use(replies: Reply[]): void;
      /** The page stays wrong. */
      gaveUp(): void;
    }
  ) {}

  get waits(): boolean {
    return this.state === "asked";
  }

  /** Says if the page can take the message. If not, the reply in it waits. */
  takes({ update: { tree, meta } }: PageMessage, reply: Reply): boolean {
    if (this.state === "right" || tree.s) return true;
    if (this.state === "gaveUp") {
      this.client.use([reply]);
    } else if (meta?.action !== FULL_PAGE) {
      this.replies.push(reply);
      if (this.state === "old") this.start();
    } else if (meta.errors?._rate_limit) {
      this.timer = setTimeout(() => this.client.ask(), 1000);
    } else {
      this.failed();
    }
    return false;
  }

  /** The page took a message. Returns the replies that count now, the oldest first. */
  took(ok: boolean, reply: Reply): Reply[] {
    const replies = [...this.replies, reply].filter((r) => r.meta?.action !== FULL_PAGE);
    if (ok) {
      this.reset();
      return replies;
    }
    if (this.state === "gaveUp") {
      this.client.use(replies);
    } else {
      this.replies = replies;
      if (this.state === "asked") this.failed();
      else this.start();
    }
    return [];
  }

  /** The full page does not come. */
  failed(): void {
    if (this.state !== "asked") return;
    const replies = this.replies;
    this.replies = [];
    this.state = "gaveUp";
    this.client.use(replies);
    this.client.gaveUp();
  }

  /** The user did something, so one more try is allowed. */
  userActs(): void {
    if (this.state === "gaveUp") this.state = "old";
  }

  /** A new connection starts with the full page. A form that posted over HTTP still waits. */
  reconnect(): void {
    const replies = this.replies.filter((r) => r.message);
    this.reset();
    this.replies = replies;
  }

  reset(): void {
    clearTimeout(this.timer);
    this.state = "right";
    this.replies = [];
  }

  private start(): void {
    this.state = "asked";
    this.client.ask();
  }
}
