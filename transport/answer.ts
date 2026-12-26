import { decode, type Message } from "../state/decode";
import type { Logger } from "../utils/logger";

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
  /** Without a message, the status is 204 or an error, or the text is no message. `text` is its start. */
  | { how: "answered"; status: number; message?: Message; text?: string }
  /** The server sent the request to a different page. */
  | { how: "moved"; url: string };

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
  private status = 0;
  private movedTo = "";
  private rest = "";
  private next: "reply" | "result" | "nothing" = "reply";

  constructor(
    private readonly request: ActionRequest,
    private readonly on: RequestHooks
  ) {}

  /** The status is here. movedTo is the last address, if the server sent the request there. */
  starts(status: number, type: string | null, movedTo = ""): void {
    this.status = status;
    this.movedTo = movedTo;
    if (movedTo && this.isGood && !type?.includes("json")) this.end({ how: "moved", url: movedTo });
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

  private get isGood(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  private read(line: string): void {
    if (this.next === "nothing" || !line.trim()) return;
    const message = this.isGood ? messageIn(line) : undefined;
    if (this.next === "result") {
      this.next = "nothing";
      this.on.result(message);
    } else if (this.movedTo && !this.isHere(message)) {
      this.end({ how: "moved", url: this.movedTo });
    } else if (message) {
      this.end({ how: "answered", status: this.status, message }, hasMore(message));
    } else {
      this.end({ how: "answered", status: this.status, text: line.slice(0, LONGEST_TEXT) });
    }
  }

  private end(end: RequestEnd, more = false): void {
    this.next = more ? "result" : "nothing";
    this.on.ended(end);
  }

  /** A different address can also answer the action, or have this page. */
  private isHere(message?: Message): boolean {
    if (!this.isGood || addressOf(this.request.url) === this.movedTo) return true;
    return message?.kind === "page" && message.update.meta?.action === this.request.action;
  }
}

/** The full address of a request, in the form in which the browser gives the one of its answer. */
export function addressOf(url: string): string {
  const address = new URL(url, location.href);
  address.hash = "";
  return address.href;
}

function messageIn(line: string): Message | undefined {
  try {
    return decode(line);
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
