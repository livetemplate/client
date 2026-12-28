import type { ResponseMetadata, TreeNode } from "../types";
import { decodeKey } from "../utils/decode-key";
import type { PageMessage } from "./decode";

/** The action that asks core for the full page. Core answers it, and no form waits for it. */
export const FULL_PAGE = "__full__";

/** How long an answer over HTTP waits for the full page of the socket. */
const FULL_PAGE_MS = 1000;

/** What a message says beside the page. */
export interface Reply {
  meta?: ResponseMetadata;
  /** The number of the action. */
  answers?: number;
  /** The names of ctx.ResetField. A push can have them too. */
  reset?: string[];
  /** The fields that the app read in an automatic action. */
  read?: string[];
  /** The submission whose form it opens, or 0. */
  submission: number;
  /** Set for an answer over HTTP: a full page from the socket does not have its change. */
  message?: PageMessage;
  /** The page has an answer that core made after this one. */
  late?: boolean;
  /** Its action ended, and the page showed it. */
  used?: boolean;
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
  private rest: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly client: {
      /** newer: one is on its way, but it can be older than an answer that arrived now. */
      ask(newer?: boolean): void;
      /** Ends the actions of these replies. The page does not show what they changed. */
      use(replies: Reply[]): void;
      /** Shows what it can of an answer over HTTP, and ends its action. */
      showRest(reply: Reply): void;
      /** The page stays wrong. */
      gaveUp(): void;
    }
  ) {}

  get waits(): boolean {
    return this.state === "asked";
  }

  /** The replies that wait for the full page, the oldest first. */
  get held(): readonly Reply[] {
    return this.replies;
  }

  /**
   * Says if the page can take the message. If not, the reply in it waits. The changes of
   * a late answer are for an older page, so only the full page is right. before are the
   * answers that the page shows and that the full page can lack.
   */
  takes({ update: { tree, meta } }: PageMessage, reply: Reply, before: Reply[] = []): boolean {
    if (!reply.late && (this.state === "right" || tree.s)) return true;
    if (this.state === "gaveUp") {
      this.client.use([reply]);
    } else if (reply.late) {
      this.wait([...this.replies, ...before.filter((r) => !this.replies.includes(r)), reply]);
      if (this.state === "asked") this.client.ask(true);
      else this.start();
    } else if (meta?.action !== FULL_PAGE) {
      this.wait([...this.replies, reply]);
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
      this.wait(replies);
      if (this.state === "asked") this.failed();
      else this.start();
    }
    return [];
  }

  /** These replies wait for the full page. Those over HTTP do not wait long, because the socket can be dead. */
  private wait(replies: Reply[]): void {
    this.replies = replies;
    this.rest ??= setTimeout(() => {
      this.rest = undefined;
      for (const reply of this.replies) if (reply.message && !reply.used && !reply.late) this.client.showRest(reply);
    }, FULL_PAGE_MS);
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

  /**
   * The socket closed, and with it goes the full page that was on its way. The result of
   * a reply that arrived is known, so it counts now. An answer over HTTP still waits. The
   * page of a new socket is newer than a late answer and than those that the page showed.
   */
  closed(): void {
    const replies = this.replies.filter((r) => !r.message);
    this.replies = this.replies
      .filter((r) => r.message && !r.used)
      .map((r) => (r.late ? { ...r, message: undefined } : r));
    this.client.use(replies);
  }

  /** A new connection starts with the full page. */
  reconnect(): void {
    this.closed();
    const { replies } = this;
    this.reset();
    this.replies = replies;
  }

  reset(): void {
    clearTimeout(this.timer);
    clearTimeout(this.rest);
    this.rest = undefined;
    this.state = "right";
    this.replies = [];
  }

  private start(): void {
    this.state = "asked";
    this.client.ask();
  }
}

/**
 * The parts of an answer that show one of the errors, for the page in `shown`. Core keeps
 * the errors of an action only for its own answer, so the full page over HTTP does not
 * have them. The other parts of the answer can be older than the page. A list with rows
 * stays as it is, because its rows can be older too. A text that the page has stays as well,
 * because the part of an error is empty there.
 */
export function errorParts(tree: TreeNode, shown: TreeNode, errors: string[]): TreeNode | undefined {
  const texts = errors.filter(Boolean);
  let parts: TreeNode | undefined;
  for (const slot of Object.keys(tree)) {
    if (!/^\d+$/.test(slot) || !(slot in shown)) continue;
    const part = errorPart(tree[slot], shown[slot], texts);
    if (part !== undefined) (parts ??= {})[slot] = part;
  }
  return parts;
}

/** The parts of an update that need no list of the page in `shown`. */
export function withoutLists(tree: TreeNode, shown: TreeNode | undefined): TreeNode {
  if (tree.s) return tree;
  const rest: TreeNode = {};
  for (const [slot, value] of Object.entries(tree)) {
    const old = shown?.[slot] as TreeNode | undefined;
    if (value === null || typeof value !== "object" || (value as TreeNode).s) rest[slot] = value;
    else if (!Array.isArray(value) && !("d" in value) && old?.s) rest[slot] = withoutLists(value as TreeNode, old);
  }
  return rest;
}

function errorPart(value: any, shown: any, errors: string[]): any {
  if (Array.isArray(value) || shown?.d?.length) return undefined;
  const sameHTML = !value?.s || (shown?.s?.length === value.s.length && value.s.every((s: string, i: number) => s === shown.s[i]));
  if (typeof value === "object" && value && !value.d && sameHTML) {
    return typeof shown === "object" && shown ? errorParts(value, shown, errors) : undefined;
  }
  if (typeof value === "string" && typeof shown === "string" && shown) return undefined;
  return shows(value, errors) ? value : undefined;
}

function shows(value: any, errors: string[]): boolean {
  if (typeof value === "string") {
    return errors.includes(decodeKey(value));
  }
  return typeof value === "object" && value !== null && Object.keys(value).some((key) => key !== "s" && shows(value[key], errors));
}
