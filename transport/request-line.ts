import type { Logger } from "../utils/logger";
import { AnswerReader, attempt, type ActionRequest, type RequestEnd, type RequestHooks } from "./answer";

export interface LineRequest extends ActionRequest {
  /** Only a text, because a request with a file goes beside the line. */
  content(): { headers?: Record<string, string>; body: string };
  /** For the saved text of a field: the field. */
  field?: unknown;
}

export interface LineHooks extends RequestHooks {
  /** replaced: a newer text of the same field goes in its place. */
  ended(end: RequestEnd | { how: "replaced" }): void;
}

interface LineWorld {
  /** Is there an action or a result that did not end? */
  busy(on: boolean): void;
  /** The network gave no answer to an action. All actions behind it ended as "unsent". */
  noNetwork(): void;
  logger: Logger;
}

interface Entry {
  request: LineRequest;
  on: LineHooks;
}

/** A browser opens six connections to a server. Two are for files, and one is for the next action. */
const MOST_RESULTS = 3;
/** So many bytes of requests can go on after the page. */
const MOST_AFTER_PAGE = 64 * 1024;

/**
 * The actions of a page without a WebSocket. An action waits for the answer to the one
 * before it, because two at the same moment can lose a change or arrive in the wrong order.
 */
export class RequestLine {
  private waiting: Entry[] = [];
  private isOut = false;
  /** The answers whose result still comes. */
  private readonly results = new Set<AbortController>();
  private isBusy = false;
  /** Changes when the page goes away. */
  private page = {};

  constructor(private readonly world: LineWorld) {}

  send(request: LineRequest, on: LineHooks): void {
    const last = this.waiting[this.waiting.length - 1];
    // With another action between the two texts, both go out: it can read the first one, or open a different record.
    if (last && request.field !== undefined && last.request.field === request.field) {
      this.waiting.pop();
      this.tell(() => last.on.ended({ how: "replaced" }));
    }
    this.waiting.push({ request, on });
    this.next();
  }

  /**
   * The page goes away, and it can come back from the cache of the browser. The actions
   * that wait go out at once, because there is no later. No hook hears of an action any more.
   */
  leave(): void {
    const waiting = this.waiting.splice(0);
    this.page = {};
    this.isOut = false;
    for (const result of this.results) result.abort();
    this.results.clear();
    let room = MOST_AFTER_PAGE;
    for (const { request } of waiting) {
      this.tell(() => {
        const content = request.content();
        const { size } = new Blob([content.body]);
        const keepalive = size <= room; // the browser refuses more
        if (keepalive) room -= size;
        post(request.url, content, { keepalive }).catch(() => {});
      });
    }
    this.next();
  }

  private next(): void {
    const isBusy = this.isOut || this.waiting.length > 0 || this.results.size > 0;
    if (isBusy !== this.isBusy) {
      this.isBusy = isBusy;
      this.tell(() => this.world.busy(isBusy));
    }
    if (this.isOut || this.results.size >= MOST_RESULTS) return;
    const entry = this.waiting.shift();
    if (!entry) return;
    this.isOut = true;
    void this.run(entry);
  }

  private async run({ request, on }: Entry): Promise<void> {
    const { page } = this;
    const control = new AbortController();
    const ended = (end: RequestEnd) => {
      if (page !== this.page) return;
      this.results.add(control); // until its text ends
      this.tell(() => on.ended(end));
      if (end.how === "unanswered") this.networkIsGone();
      this.isOut = false;
      this.next();
    };
    const result: RequestHooks["result"] = (message) => page === this.page && this.tell(() => on.result(message));
    const reader = new AnswerReader(request, { ended, result });
    const content = this.tell(() => request.content());
    if (!content) {
      ended({ how: "unsent" });
    } else {
      try {
        const response = await post(request.url, content, { signal: control.signal });
        reader.starts(response.status, response.headers.get("Content-Type"), response.redirected ? response.url : "");
        await readText(response, (text) => reader.take(text));
        reader.stops(true);
      } catch (error) {
        if (page === this.page) this.world.logger.error(`The request for ${request.action} failed:`, error);
        reader.stops(false);
      }
    }
    if (page !== this.page) return;
    this.results.delete(control);
    this.next();
  }

  private networkIsGone(): void {
    for (const { on } of this.waiting.splice(0)) this.tell(() => on.ended({ how: "unsent" }));
    this.tell(() => this.world.noNetwork());
  }

  private tell<T>(work: () => T): T | undefined {
    return attempt(this.world.logger, work);
  }
}

function post(url: string, { headers, body }: ReturnType<ActionRequest["content"]>, how: RequestInit): Promise<Response> {
  return fetch(url, {
    method: "POST",
    credentials: "include", // the cookie of the session
    headers: { ...headers, Accept: "application/json" },
    body,
    ...how,
  });
}

async function readText({ body }: Response, take: (text: string) => void): Promise<void> {
  const pieces = body?.getReader();
  if (!pieces) return;
  const text = new TextDecoder();
  for (;;) {
    const { done, value } = await pieces.read();
    if (done) return;
    take(text.decode(value, { stream: true }));
  }
}
