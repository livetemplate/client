import type { ErrorMessage, PageMessage, ResultMessage } from "./decode";

/** A message that has a place on the socket. */
export type PlacedMessage = PageMessage | ErrorMessage | ResultMessage;

/** Without a byte of the request in this time, the socket brings the page instead. */
const QUIET_MS = 2000;
/** If the socket is this much behind the request, the request also asks for the page. */
const BEHIND_MS = 1000;

/** A place further away is of another socket, because the first place is random. */
const MOST_MESSAGES = 100_000;

export interface SequenceClient {
  /** The page takes the message. */
  act(message: PageMessage | ErrorMessage): void;
  /** The page shows the change already, or never can. Only the result in the message counts. */
  useResult(message: PageMessage | ErrorMessage): void;
  /** The action worked or not, but its update is lost. */
  lost(result: ResultMessage): void;
  /** Asks for the full page with a request, because the socket brings nothing. */
  askForFullPage(): void;
}

/**
 * Puts the updates of one socket in their sequence. The update of a form with a file is one of
 * them, but the answer to its request brings it. The socket then has the result of the action
 * in its place. The first message gives the number of its place, and each later one counts
 * one more. The answer says the number of its place.
 */
export class SocketSequence {
  /** The place of the first message, and of the last one that arrived. 0 with an older core. */
  private first = 0;
  private last = 0;
  /** The place of the message that the page takes next. */
  private next = 0;
  /** The same two for the socket before, because its answers can still come. */
  private old = { first: 0, next: 0 };
  private readonly came = new Map<number, PlacedMessage>();
  private readonly answers = new Map<number, PageMessage>();
  /** The places after `next` that the page already took, see goAhead. */
  private readonly done = new Set<number>();
  /** The requests that still can bring an update, by the number of the action, with the time of the last byte. */
  private readonly requests = new Map<number, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The place at which the page waits for a request, and since when. */
  private blocked = { place: 0, since: 0 };
  private isRunning = false;
  private closed = false;

  constructor(private readonly client: SequenceClient) {}

  /** The first message of a new socket. */
  start(place: number): void {
    this.end();
    this.first = this.last = place;
    this.next = place + 1;
    this.closed = false;
  }

  /** The page of this socket goes away. What the messages say about their actions is still true. */
  end(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const rest = [...this.answers.values(), ...[...this.came.values()].filter(isNoResult)];
    this.answers.clear();
    this.came.clear();
    this.done.clear();
    if (this.first) this.old = { first: this.first, next: this.next };
    this.first = this.last = this.next = 0;
    rest.forEach((message) => this.client.useResult(message));
  }

  /** Nothing more comes over this socket. An answer can still come, if the page waits only for it. */
  close(): void {
    this.closed = true;
    for (const [place, message] of this.came) {
      if (message.kind !== "page" || !message.update.meta) continue;
      const { meta: _, answers: __, ...update } = message.update;
      this.came.set(place, { ...message, update });
      this.client.useResult(message);
    }
    this.run();
    const behind = [...this.answers.values()];
    this.answers.clear();
    behind.forEach((message) => this.client.useResult(message));
  }

  /** A message of the socket. Returns false for an older core, which has no sequence. */
  arrive(message: PlacedMessage): boolean {
    if (!this.first) return false;
    const place = ++this.last;
    if (place < this.next) this.useLate(message);
    else {
      this.came.set(place, message);
      this.run();
    }
    return true;
  }

  /** False for an older core. */
  get isKnown(): boolean {
    return this.first > 0;
  }

  request(n: number): void {
    this.requests.set(n, Date.now());
  }

  /** A part of the answer arrived. */
  hears(n: number): void {
    if (this.requests.has(n)) this.requests.set(n, Date.now());
  }

  /** The request brings nothing more. */
  requestEnded(n: number): void {
    if (this.requests.delete(n)) this.run();
  }

  /** The answer to a request. Returns false if it belongs to another socket. */
  answer(place: number, message: PageMessage): boolean {
    const { old } = this;
    if (old.first && place > old.first && place < old.first + MOST_MESSAGES) {
      if (place < old.next) {
        this.useLate(message); // the page has a newer one of this socket
        return true;
      }
      old.next = place + 1;
      return false;
    }
    if (!this.first || place <= this.first || place > this.last + MOST_MESSAGES) return false;
    if (place < this.next) this.useLate(message);
    else {
      this.answers.set(place, message);
      this.run();
      if (this.closed && this.answers.delete(place)) return false;
    }
    return true;
  }

  /** The page has the change already. */
  private useLate(message: PlacedMessage): void {
    this.client.useResult(isNoResult(message) ? message : asPage(message));
  }

  private run(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      for (;;) {
        this.skipToFullPage();
        const place = this.next;
        if (this.done.delete(place)) {
          this.next++;
          continue;
        }
        const message = this.answers.get(place) ?? this.came.get(place);
        if (!message) break;
        const isResult = message.kind === "result";
        if (isResult && this.requests.has(message.answers)) {
          if (this.goAhead()) continue;
          break; // the request brings the update
        }
        this.next++;
        this.came.delete(place);
        this.answers.delete(place);
        if (isResult) this.client.lost(message);
        else this.client.act(message);
      }
    } finally {
      this.isRunning = false;
    }
    this.watch();
  }

  /**
   * While the page waits for a request, it takes the later messages that change other places
   * of the page. Two such updates give the same page in each sequence. Returns true if the
   * page took one.
   */
  private goAhead(): boolean {
    const waiting: string[] = [];
    let replyWaits = false;
    for (let place = this.next; ; place++) {
      if (this.done.has(place)) continue;
      const message = this.answers.get(place) ?? this.came.get(place);
      if (!message || message.kind === "error") return false;
      const changes = message.kind === "result" ? message.changes : changedPlaces(message.update);
      if (!changes) return false;
      if (message.kind === "result") {
        if (!this.requests.has(message.answers)) return false;
      } else {
        const isReply = message.update.meta !== undefined && !this.answers.has(place);
        // The end of an action over the socket also ends the earlier ones.
        if (!(isReply && replyWaits) && !changes.some((a) => waiting.some((b) => meet(a, b)))) {
          this.came.delete(place);
          this.answers.delete(place);
          this.done.add(place);
          this.client.act(message);
          return true;
        }
        replyWaits ||= isReply;
      }
      waiting.push(...changes);
    }
  }

  /** A full page needs none of the messages before it. */
  private skipToFullPage(): void {
    let full = 0;
    for (const messages of [this.came, this.answers]) {
      for (const [place, m] of messages) if (place > full && m.kind === "page" && m.update.tree.s) full = place;
    }
    if (full <= this.next) return;
    const page = (this.answers.get(full) ?? this.came.get(full)) as PageMessage;
    const skipped: PlacedMessage[] = [];
    for (let place = this.next; place < full; place++) {
      const message = this.answers.get(place) ?? this.came.get(place);
      if (message) skipped.push(message);
      this.answers.delete(place);
      this.came.delete(place);
    }
    this.answers.delete(full);
    this.came.delete(full);
    this.next = full + 1;
    for (const place of this.done) if (place <= full) this.done.delete(place);
    this.client.act(page);
    skipped.forEach((message) => this.useLate(message));
  }

  /** The page waits for one of the two connections. The other one can bring the full page. */
  private watch(): void {
    if (this.timer !== undefined || this.closed) return;
    const message = this.came.get(this.next);
    if (message?.kind === "result") {
      const { answers: n } = message;
      if (this.blocked.place !== this.next) this.blocked = { place: this.next, since: Date.now() };
      const end = Math.max(this.blocked.since, this.requests.get(n) ?? 0) + QUIET_MS;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (Math.max(this.blocked.since, this.requests.get(n) ?? 0) + QUIET_MS <= Date.now()) this.requestEnded(n);
        else this.watch();
      }, Math.max(0, end - Date.now()));
    } else if (this.answers.size) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (this.answers.size) this.client.askForFullPage();
      }, BEHIND_MS);
    }
  }
}

function isNoResult(message: PlacedMessage): message is PageMessage | ErrorMessage {
  return message.kind !== "result";
}

/**
 * The places in the tree that an update changes, or undefined if it has more than a tree.
 * meta, answers and read say something about the action, and change no place.
 */
function changedPlaces({ tree, meta: _, answers: __, read: ___, ...more }: PageMessage["update"]): string[] | undefined {
  if (tree.s || Object.keys(more).length > 0) return undefined;
  const places: string[] = [];
  const visit = (node: Record<string, unknown>, prefix: string) => {
    for (const [name, value] of Object.entries(node)) {
      const isInside = value !== null && typeof value === "object" && !Array.isArray(value) && !("s" in value) && !("d" in value);
      if (isInside) visit(value as Record<string, unknown>, `${prefix}${name}.`);
      else places.push(prefix + name);
    }
  };
  visit(tree as Record<string, unknown>, "");
  return places;
}

/** One place is the other one, or contains it. */
function meet(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/** The result as an update that changes nothing. */
export function asPage({ answers, meta }: ResultMessage): PageMessage {
  return {
    kind: "page",
    rule: { rule: "o5", at: "Page", applied: true, because: "The message is the result of an action." },
    update: { tree: {}, answers, meta },
  };
}
