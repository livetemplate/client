import { decode, type Message, type PageMessage } from "../state/decode";
import type { Logger } from "../utils/logger";
import { type AnswerHead, goesOverSocket, locationIn, newAddress, otherPage, placeOf, withoutToken, worked } from "./page-token";

/** An action that goes out as a request. */
export interface ActionRequest {
  url: string;
  /** Its name. An update that answers it has the same name. */
  action: string;
  /** Called when the request goes out, because it can say what the page shows then. */
  content(): { headers?: Record<string, string>; body: XMLHttpRequestBodyInit };
}

export type RequestEnd =
  /** The page did not send it, or the browser could not read a file of it. The server ran nothing. */
  | { how: "unsent"; unreadable?: File }
  /**
   * It went out, and no answer came. The server possibly ran the action. The browser cannot
   * say if the full body went out: with HTTP/2, a fast action runs before Chrome knows it.
   */
  | { how: "unanswered" }
  /**
   * Without a message, the status is an error, or the text is no message. `text` is its start.
   * `place` is the one of the message on the WebSocket, and `address` the new one of this page.
   */
  | { how: "answered"; status: number; message?: Message; text?: string; place?: number; address?: string }
  /** Core has the action, and its update goes over the WebSocket. */
  | { how: "posted"; worked: boolean; address?: string }
  /**
   * The browser must open a different page. With `page`, the browser has it already, and this
   * request used up its flash. If the action worked, its form ends with success.
   */
  | { how: "moved"; url: string; worked: boolean; page?: PageMessage };

export interface RequestHooks {
  /** The action is over. Its result can still come, if the action started slow work. */
  ended(end: RequestEnd): void;
  /** The result of the slow work. Without a message it does not come, and only the full page is right. */
  result(message?: Message): void;
}

/** So much of a text that is no message goes into the log. */
const LONGEST_TEXT = 200;

/**
 * Reads the answer to one action, whichever way brings it. Each line is a message.
 * The first one is the reply, and with `more` a second one follows.
 */
export class AnswerReader {
  private head: AnswerHead | undefined;
  private rest = "";
  private next: "reply" | "result" | "nothing" = "reply";

  constructor(
    private readonly request: ActionRequest,
    private readonly on: RequestHooks
  ) {}

  starts(head: AnswerHead): void {
    this.head = head;
    if (!this.isGood) return;
    const url = otherPage(head);
    const posted = goesOverSocket(head);
    if (url) this.end({ how: "moved", url, worked: worked(head) });
    else if (posted) this.end({ how: "posted", ...posted, address: newAddress(head) ?? undefined });
  }

  /** The next piece of the text. It can end in the middle of a line. */
  take(text: string): void {
    const lines = text.split("\n");
    lines[0] = this.rest + lines[0];
    this.rest = lines.pop()!;
    for (const line of lines) this.read(line);
  }

  /** No more text comes. It is whole, or the connection broke. */
  stops(whole: boolean): void {
    if (whole) this.read(this.rest);
    if (this.next === "result") {
      this.next = "nothing";
      this.on.result();
    } else if (this.next === "reply") {
      const { status } = this;
      this.end(whole || (status && !this.isGood) ? { how: "answered", status } : { how: "unanswered" });
    }
  }

  private get status(): number {
    return this.head?.status ?? 0;
  }

  private get isGood(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  private read(line: string): void {
    if (this.next === "nothing" || !line.trim()) return;
    const head = this.isGood ? this.head : undefined;
    const message = head && read(() => decode(line));
    const redirect = head && read(() => locationIn(line, head.url)); // a proxy can remove the header
    if (this.next === "result") {
      this.next = "nothing";
      this.on.result(message);
    } else if (redirect) {
      this.end({ how: "moved", url: redirect.address, worked: redirect.worked });
    } else if (head?.redirected && !this.isHere(head.url, message)) {
      const page = message?.kind === "page" ? message : undefined;
      this.end({ how: "moved", url: withoutToken(head.url), worked: false, page });
    } else if (head && message) {
      const place = placeOf(head) || undefined;
      this.end({ how: "answered", status: this.status, message, place, address: newAddress(head) ?? undefined }, hasMore(message));
    } else {
      this.end({ how: "answered", status: this.status, text: line.slice(0, LONGEST_TEXT) });
    }
  }

  private end(end: RequestEnd, more = false): void {
    this.next = more ? "result" : "nothing";
    this.on.ended(end);
  }

  /** A different address can also answer the action, or have this page. */
  private isHere(url: string, message?: Message): boolean {
    if (addressOf(this.request.url) === addressOf(url)) return true;
    return message?.kind === "page" && message.update.meta?.action === this.request.action;
  }
}

/** The full address of a request or of its answer, without what the client added. */
export function addressOf(url: string): string {
  const address = new URL(withoutToken(url), location.href);
  address.hash = "";
  return address.href;
}

function read<T>(how: () => T): T | undefined {
  try {
    return how();
  } catch {
    return undefined;
  }
}

function hasMore(message: Message): boolean {
  return message.kind === "page" && (message.update as { more?: boolean }).more === true;
}

/** Runs code of the page. An error in it goes to the log, and the connection and the next request go on. */
export function attempt<T>(logger: Logger, work: () => T): T | undefined {
  try {
    return work();
  } catch (error) {
    logger.error("An error in the code of the page:", error);
    return undefined;
  }
}
