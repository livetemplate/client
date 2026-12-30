import { WIRE } from "../state/decode";
import type { Logger } from "../utils/logger";
import { addressOf, attempt } from "./answer";
import { withBackMark } from "./page-token";

/** The close code of core if the session ended, or if the page is gone after a break. */
const SESSION_ENDED = 4001;

/**
 * - off: before `connect`, after `disconnect`, and when the page goes away.
 * - connecting: the first try of this page.
 * - live: the WebSocket brought the page.
 * - http: HTTP brought the page. The client goes on to try the WebSocket beside it.
 * - waiting: no connection. The next try comes later.
 * - reconnecting: a try runs, and the page has no connection.
 */
export type ConnectionState = "off" | "connecting" | "live" | "http" | "waiting" | "reconnecting";

export type ConnectionEvent =
  | "connect"
  | "comeBack"
  | "socketPage"
  | "httpPage"
  | "noPage"
  | "socketEnd"
  | "serverEnd"
  | "noNetwork"
  | "try"
  | "move"
  | "end";

type Changes = Partial<Record<ConnectionEvent, ConnectionState>>;

const ANY_TRY: Changes = { socketPage: "live", httpPage: "http", noPage: "waiting", serverEnd: "off", move: "off", end: "off" };

/** The changes that can occur. Each other one is an error in the client. */
export const CHANGES: Record<ConnectionState, Changes> = {
  off: { connect: "connecting", comeBack: "reconnecting", end: "off" },
  connecting: ANY_TRY,
  reconnecting: ANY_TRY,
  live: { socketEnd: "waiting", serverEnd: "off", end: "off" },
  http: { socketPage: "live", noNetwork: "waiting", serverEnd: "off", move: "off", end: "off" },
  waiting: { try: "reconnecting", end: "off" },
};

export type ConnectionReason =
  | "the page starts"
  | "the page came back"
  | "the WebSocket brought the page"
  | "the server has no WebSocket"
  | "the WebSocket did not open"
  | "the WebSocket closed before the page"
  | "the WebSocket closed"
  | "the server gave no sign"
  | "the server gave no page"
  | "a request got no answer"
  | "the wait is over"
  | "the user is back"
  | "the network is back"
  | "the server opens a different page"
  | "the server refuses the page"
  | "the server ended the page"
  | "the page goes away"
  | "the app ended it";

export interface ConnectionChange {
  from: ConnectionState;
  to: ConnectionState;
  because: ConnectionReason;
}

/**
 * The answer to the request for the page. page: the page shows it. moved: the client
 * opens a different address. refused: this user gets the page no more, or a page with
 * "Loading" gets no data. later: such a page has no data yet. none: no answer.
 */
export type PageAnswer = "page" | "moved" | "refused" | "later" | "none";

export interface Clock {
  now(): number;
  /** Returns the function that cancels it. */
  after(ms: number, work: () => void): () => void;
  /** From 0 to 1. */
  chance(): number;
}

export interface ConnectionWorld {
  clock: Clock;
  /** The addresses in the order in which to try them, see PageToken. None if the server has no WebSocket. */
  socketURLs(): string[];
  openSocket(url: string): WebSocket;
  /**
   * Gets the page over HTTP and shows it. It calls `arrives` for each piece of the answer.
   * `fails` is for readPageAnswer.
   */
  getPage(signal: AbortSignal, arrives: () => void, fails?: number): Promise<PageAnswer>;
  /** The page shows "Loading", because core gave it before its slow data, and no message brought them. */
  isLoading(): boolean;
  /** False for a client inside a page that it does not own. */
  canLoadAgain(): boolean;
  /** sessionStorage. A browser can refuse it with an error. */
  storage(): Storage;
  isHidden(): boolean;
  /** The time between two pings, or 0 for none. */
  pingEvery(): number;
  /** The WebSocket is open, and the page is not here yet. */
  opened(): void;
  /** An open WebSocket ended. Actions that went over it get no answer. */
  closed(): void;
  /** The browser tells of an error of the WebSocket. */
  failed(event: Event): void;
  /** Each message, except a pong. */
  message(text: string): void;
  /** Comes last, so the state is already the new one. */
  changed(change: ConnectionChange): void;
  /** The server ended this page. The client loads it again, or calls `connect` if it cannot. */
  ended(): void;
  logger: Logger;
}

const FIRST_OPEN = 3_000;
const LATER_OPEN = 10_000;
const LONGEST_WAIT = 30_000;
const LONGEST_WAIT_HTTP = 5 * 60_000;
/** While a slow page is on its way over HTTP, nothing shows that the server still works on it. */
const LONGEST_SILENCE = 30_000;
/** A page with a connection for so long starts again with a short wait. */
const STEADY = 10_000;
/** After an action without a message, and after the return of the user. */
const SOON = 2_000;
/** The seconds after a ping in which a message must come. */
const DEAD_AFTER = 10;
/** Core can leave out the answer to a question, if the WebSocket has too much to send. */
const LONGEST_QUESTION = 5_000;

/** In sessionStorage if no WebSocket brought anything in this tab. */
const NO_SOCKET = "livetemplate:no-socket";

const nothing = () => {};

/** The connection of one page: its state, its WebSocket, and when the client tries again. */
export class Connection {
  state: ConnectionState = "off";
  private socket: WebSocket | null = null;
  private pulse: Pulse | null = null;
  private asking: AbortController | undefined;
  /** No WebSocket brought anything in this tab, so HTTP gets the page first. */
  private noSocket = false;
  /** This page had a connection. */
  private hadPage = false;
  /** This page had a WebSocket that brought it. */
  private wasLive = false;
  /** The answers so far that brought no data to a page with "Loading". */
  private fails = 0;
  private isEnded = true;
  /** The moment when the page came. */
  private since = 0;
  private tries = 0;
  private pause = 0;
  private cancelNext = nothing;
  private isBusy = false;
  /** A try beside HTTP waits for the end of an action, or for the user. */
  private isDue = false;
  /** Changes with the state, and with each WebSocket and each request for the page. */
  private turn = 0;
  /** By the number of the action, see `ask`. */
  private readonly questions = new Map<number, (has: boolean) => void>();

  constructor(private readonly world: ConnectionWorld) {}

  connect(): void {
    if (this.state === "off") {
      this.isEnded = false;
      this.noSocket = this.remembered();
    }
    this.change("connect", "the page starts");
  }

  /** After it, only `connect` starts a try. */
  disconnect(): void {
    this.isEnded = true;
    this.hadPage = this.wasLive = false;
    this.tries = this.fails = 0;
    this.change("end", "the app ended it");
  }

  /** pagehide */
  leave(): void {
    this.change("end", "the page goes away");
  }

  /** pageshow, if the page comes from the cache of the browser */
  comeBack(): void {
    if (this.isEnded) return;
    this.tries = 0;
    this.change("comeBack", "the page came back");
  }

  /** The client shows the first tree of this WebSocket. */
  showsPage(): void {
    this.change("socketPage", "the WebSocket brought the page");
  }

  /** A redirect came in place of the page, also if the client waits with it or does not follow it. */
  moves(): void {
    this.change("move", "the server opens a different page");
  }

  /** An action over HTTP got no answer from the network. */
  hasNoNetwork(): void {
    this.change("noNetwork", "a request got no answer");
  }

  /** Is an action over HTTP open? It ends a try beside it, because it must not wait for this try. */
  busy(on: boolean): void {
    this.isBusy = on;
    if (this.state !== "http") return;
    if (on && (this.socket || this.asking)) {
      if (this.endTry()) this.plan(() => this.tryBeside()); // the same wait as before
    } else if (!on && this.isDue) {
      this.tryBeside();
    }
  }

  /** Tells that the user looks at the page again, or that the browser has a network again. */
  wake(because: "the user is back" | "the network is back"): void {
    if (this.world.isHidden()) return;
    const isNew = because === "the network is back";
    if (this.pulse) this.pulse.ping(SOON / 1000);
    else if (this.state === "waiting") this.change("try", because);
    else if (this.state === "http" && (isNew || !(this.socket || this.asking))) this.tryBeside();
    else if (isNew && (this.state === "connecting" || this.state === "reconnecting")) this.tryNow();
    else if (this.asking) this.next(SOON, () => this.tryNow());
  }

  /** The user looks at a different tab. `isHidden` says so already. */
  hide(): void {
    this.pulse?.hide();
  }

  /** Sends an action over the WebSocket. If it returns false, the message did not go out. */
  send(text: string): boolean {
    if (!this.pulse || this.socket?.readyState !== 1) return false;
    this.socket.send(text);
    this.pulse.expect();
    return true;
  }

  /** The WebSocket must bring something soon, for example the update of a posted action. */
  expect(): void {
    this.pulse?.expect();
  }

  /**
   * Asks if core has the action n, because its request ended without an answer. `answer`
   * comes one time. It gets false if there is no answer, or no WebSocket. A hidden tab asks too.
   */
  ask(n: number, answer: (has: boolean) => void): void {
    if (!this.pulse || this.socket?.readyState !== 1) return this.tell(() => answer(false));
    const cancel = this.world.clock.after(LONGEST_QUESTION, () => this.questions.get(n)?.(false));
    this.questions.set(n, (has) => {
      cancel();
      this.questions.delete(n);
      this.tell(() => answer(has));
    });
    this.pulse.ping(DEAD_AFTER, n);
  }

  /** The page knows that the open WebSocket brings nothing any more. */
  drop(): void {
    if (this.pulse) this.socketEnds("the server gave no sign");
  }

  private change(event: ConnectionEvent, because: ConnectionReason): void {
    const from = this.state;
    const to = CHANGES[from][event];
    if (!to) return this.world.logger.error(`The connection is "${from}", so "${event}" cannot occur (${because})`);
    if ((to === "off" || to === "waiting") && !this.endTry()) return;
    if ((from === "live" || from === "http") && this.world.clock.now() - this.since >= STEADY) this.tries = 0;
    this.state = to;
    this.turn++;
    this.enter(to);
    const { turn } = this;
    if (from !== to) this.tell(() => this.world.changed({ from, to, because }));
    if (event === "serverEnd" && turn === this.turn) this.tell(() => this.world.ended());
  }

  private enter(state: ConnectionState): void {
    this.cancelNext();
    if (state === "waiting") this.plan(() => this.world.isHidden() || this.change("try", "the wait is over"), this.wait(LONGEST_WAIT));
    if (state === "connecting" || state === "reconnecting") this.tryNow();
    if (state === "live" || state === "http") {
      this.hadPage = true;
      this.wasLive ||= state === "live";
      this.isDue = false;
      this.since = this.world.clock.now();
    }
  }

  /** With an open try in the middle, it starts again. */
  private tryNow(): void {
    if (!this.endTry()) return;
    const urls = this.world.socketURLs();
    if (urls.length && !this.noSocket) this.open(urls, this.state === "connecting" ? FIRST_OPEN : LATER_OPEN);
    else void this.getPage(urls.length ? "the WebSocket did not open" : "the server has no WebSocket", true);
  }

  /** In the state http. A page with "Loading" needs its data, so it makes a full try: the WebSocket, and then HTTP. */
  private tryBeside(): void {
    const urls = this.world.socketURLs();
    const isLoading = this.world.isLoading();
    if (!urls.length && !isLoading) return;
    this.isDue = this.isBusy || this.world.isHidden();
    if (this.isDue) return;
    if (isLoading) this.tryNow();
    else if (this.endTry()) this.open(urls, LATER_OPEN);
  }

  /** The limit is for all addresses together. */
  private open(urls: string[], limit: number): void {
    this.next(limit, () => this.socketEnds("the WebSocket did not open"));
    this.openFirst(this.wasLive && this.world.canLoadAgain() ? urls.map(withBackMark) : urls);
  }

  private openFirst([url, ...others]: string[]): void {
    this.turn++;
    const { logger, openSocket } = this.world;
    const refused = () => (others.length ? this.openFirst(others) : this.socketEnds("the WebSocket did not open"));
    let socket: WebSocket;
    try {
      socket = openSocket(url);
    } catch (error) {
      logger.error("The browser refuses the WebSocket:", error);
      return refused();
    }
    this.socket = socket;
    socket.onopen = () => {
      this.cancelNext();
      this.pulse = new Pulse(socket, this.world, () => this.socketEnds("the server gave no sign"));
      if (this.world.isHidden()) this.pulse.hide();
      else this.pulse.expect(); // some networks open a WebSocket and then let nothing through
      this.tell(() => this.world.opened());
    };
    socket.onmessage = ({ data }) => {
      if (this.noSocket) this.remember(false);
      this.pulse?.sign();
      this.tell(() => (data.startsWith('{"pong":') ? this.pong(JSON.parse(data)) : this.world.message(data)));
    };
    socket.onerror = (event) => {
      if (this.pulse || !others.length) this.tell(() => this.world.failed(event));
    };
    socket.onclose = ({ code }) => (this.pulse ? this.socketEnds("the WebSocket closed", code) : refused());
  }

  private pong({ n, has }: { n?: number; has?: boolean }): void {
    if (n !== undefined) this.questions.get(n)?.(has === true);
  }

  private socketEnds(because: ConnectionReason, code?: number): void {
    const didWork = this.pulse !== null && (this.pulse.heard || because !== "the server gave no sign");
    if (!this.closeSocket()) return;
    if (code === SESSION_ENDED) {
      this.isEnded = true;
      this.change("serverEnd", "the server ended the page");
    } else if (this.state === "live") this.change("socketEnd", because);
    else if (this.state === "http" && !this.world.isLoading()) this.plan(() => this.tryBeside(), this.wait(LONGEST_WAIT_HTTP));
    else if (this.state !== "off") void this.getPage(didWork ? "the WebSocket closed before the page" : because);
  }

  /** No WebSocket brings the page or its data in this try. isFirst: none was tried. */
  private async getPage(because: ConnectionReason, isFirst = false): Promise<void> {
    this.turn++;
    const asking = (this.asking = new AbortController());
    const answer = await new Promise<PageAnswer>((ok) => {
      const none = () => ok("none");
      const arrives = () => {
        if (this.asking === asking) this.next(LONGEST_SILENCE, none);
      };
      arrives();
      const fails = this.world.isLoading() ? this.fails : undefined;
      (async () => this.world.getPage(asking.signal, arrives, fails))().then(ok, none);
    });
    if (this.asking !== asking) return;
    if (answer === "moved") return this.moves();
    const isLoading = this.world.isLoading();
    if (answer === "refused" && this.world.canLoadAgain() && (this.hadPage || isLoading)) {
      return this.change("move", "the server refuses the page");
    }
    if (isLoading) this.fails++;
    if (answer === "page" || answer === "later") {
      if (because === "the WebSocket did not open" || because === "the server gave no sign") this.remember(true);
    } else if (this.state !== "http") {
      return this.change("noPage", "the server gave no page");
    }
    this.endTry();
    if (this.state !== "http") this.change("httpPage", because);
    if (this.state !== "http") return;
    if (isFirst && !isLoading) this.tryBeside();
    else this.plan(() => this.tryBeside(), this.wait(isLoading ? LONGEST_WAIT : LONGEST_WAIT_HTTP));
  }

  /** Returns what `closeSocket` returns. */
  private endTry(): boolean {
    this.asking?.abort();
    this.asking = undefined;
    return this.closeSocket();
  }

  /** Returns false if the page started or ended a connection in `closed`. Then the caller has nothing left to do. */
  private closeSocket(): boolean {
    const { socket, pulse, turn } = this;
    const questions = [...this.questions.values()];
    this.cancelNext();
    this.socket = this.pulse = null;
    if (!socket) return true;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    pulse?.stop();
    if (pulse) this.tell(() => this.world.closed());
    for (const end of questions) end(false);
    return turn === this.turn;
  }

  private tell(work: () => void): void {
    attempt(this.world.logger, work);
  }

  /** At most 1 second, then 2, 4 and so on. Half of it is chance, so that not all pages come at once. */
  private wait(longest: number): number {
    return Math.min(1000 * 2 ** this.tries++, longest) * (0.5 + this.world.clock.chance() / 2);
  }

  private plan(work: () => void, ms = this.pause): void {
    this.pause = ms;
    this.next(ms, work);
  }

  /** Only one of these waits at a time. */
  private next(ms: number, work: () => void): void {
    this.cancelNext();
    this.cancelNext = this.world.clock.after(ms, work);
  }

  private remembered(): boolean {
    try {
      return this.world.storage().getItem(NO_SOCKET) !== null;
    } catch {
      return false;
    }
  }

  private remember(noSocket: boolean): void {
    this.noSocket = noSocket;
    try {
      if (noSocket) this.world.storage().setItem(NO_SOCKET, "1");
      else this.world.storage().removeItem(NO_SOCKET);
    } catch {
      // Then only this page knows it.
    }
  }
}

/** Finds out if an open WebSocket still works. Each message is a sign of it. */
class Pulse {
  /** A message came. */
  heard = false;
  /** The seconds that are left for a message, or 0 if no ping waits. */
  private left = 0;
  private unsent = 0;
  private cancelSecond = nothing;
  private cancelSoon = nothing;
  private cancelPing = nothing;

  constructor(
    private readonly socket: WebSocket,
    private readonly world: ConnectionWorld,
    private readonly dead: () => void
  ) {
    this.planPing();
  }

  sign(): void {
    this.heard = true;
    this.rest();
  }

  /** A message must come soon. */
  expect(): void {
    if (this.left > 0 || this.cancelSoon !== nothing || this.world.isHidden()) return;
    this.cancelSoon = this.world.clock.after(SOON, () => this.ping());
  }

  /** `n` is the number of an action, see Connection.ask. A hidden tab has no limit, because a browser can stop its clock. */
  ping(limit = DEAD_AFTER, n?: number): void {
    const hidden = this.world.isHidden() || undefined;
    const isWaiting = this.left > 0;
    if (!hidden) this.left = isWaiting ? Math.min(this.left, limit) : limit;
    if (isWaiting && n === undefined) return;
    const { bufferedAmount } = this.socket; // before the ping, which goes out on a dead connection too
    this.socket.send(JSON.stringify({ action: "__ping__", n, data: { wire: WIRE, hidden } }));
    if (isWaiting || hidden) return;
    this.unsent = bufferedAmount;
    this.nextSecond();
  }

  /** Core refreshes a hidden page rarely, so it must know. */
  hide(): void {
    this.rest();
    this.ping();
  }

  stop(): void {
    this.rest();
    this.cancelPing();
  }

  private rest(): void {
    this.left = 0;
    this.cancelSecond();
    this.cancelSoon();
    this.cancelSoon = nothing;
  }

  /** The ping waits behind a long message of the user. While this one goes out, the connection works. */
  private nextSecond(): void {
    this.cancelSecond = this.world.clock.after(1000, () => {
      const { bufferedAmount } = this.socket;
      this.left = bufferedAmount < this.unsent ? DEAD_AFTER : this.left - 1;
      this.unsent = bufferedAmount;
      if (this.left > 0) this.nextSecond();
      else this.dead();
    });
  }

  private planPing(): void {
    const every = this.world.pingEvery();
    if (every <= 0) return;
    this.cancelPing = this.world.clock.after(every, () => {
      if (!this.world.isHidden()) this.ping();
      this.planPing();
    });
  }
}

/** Asks for the page. Middleware can refuse the first address, as for the WebSocket. */
export async function askForPage([url, ...others]: string[], signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { credentials: "include", headers: { Accept: "application/json" }, signal });
  const { status } = response;
  return others.length && status >= 400 && status < 500 ? askForPage(others, signal) : response;
}

/**
 * What the server says about the page that the client asked for. fails: for a page with
 * "Loading", the number of requests before that brought no data. An error that stays must
 * show, so the browser then loads the page. 502 to 504 get three more tries, for half a
 * minute or more, because a proxy or a server that starts again answers so.
 */
export function readPageAnswer(response: Response, asked: string, fails?: number): PageAnswer {
  const { status, headers, redirected, url } = response;
  if (fails !== undefined && !response.ok) {
    const stays = status < 500 || fails >= (status >= 502 && status <= 504 ? 6 : 3);
    return stays ? "refused" : "later";
  }
  if (status >= 500) return "none";
  if (redirected && addressOf(url) !== addressOf(asked)) return "moved";
  if (status === 401 || status === 403) return "refused";
  // During a new release, a proxy can send its own 404.
  if (status === 404 && headers.has("X-LiveTemplate-WebSocket")) return "refused";
  if (!response.ok) return "none";
  // Some apps show their sign-in page at the same address, with status 200.
  return headers.get("Content-Type")?.includes("json") ? "page" : "refused";
}
