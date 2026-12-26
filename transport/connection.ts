import { WIRE } from "../state/decode";
import type { Logger } from "../utils/logger";
import { addressOf, attempt } from "./answer";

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
  | "noNetwork"
  | "try"
  | "move"
  | "end";

type Changes = Partial<Record<ConnectionEvent, ConnectionState>>;

const ANY_TRY: Changes = { socketPage: "live", httpPage: "http", noPage: "waiting", move: "off", end: "off" };

/** The changes that can occur. Each other one is an error in the client. */
export const CHANGES: Record<ConnectionState, Changes> = {
  off: { connect: "connecting", comeBack: "reconnecting", end: "off" },
  connecting: ANY_TRY,
  reconnecting: ANY_TRY,
  live: { socketEnd: "waiting", end: "off" },
  http: { socketPage: "live", noNetwork: "waiting", move: "off", end: "off" },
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
  | "the page goes away"
  | "the app ended it";

export interface ConnectionChange {
  from: ConnectionState;
  to: ConnectionState;
  because: ConnectionReason;
}

/**
 * The answer to the request for the page. page: the page shows it. moved: the client
 * opens a different address. refused: this user gets the page no more. none: no answer.
 */
export type PageAnswer = "page" | "moved" | "refused" | "none";

export interface Clock {
  now(): number;
  /** Returns the function that cancels it. */
  after(ms: number, work: () => void): () => void;
  /** From 0 to 1. */
  chance(): number;
}

export interface ConnectionWorld {
  clock: Clock;
  /** The address, or null if the server has no WebSocket. */
  socketURL(): string | null;
  openSocket(url: string): WebSocket;
  /** Gets the page over HTTP and shows it. It calls `arrives` for each piece of the answer. */
  getPage(signal: AbortSignal, arrives: () => void): Promise<PageAnswer>;
  /** sessionStorage. A browser can refuse it with an error. */
  storage(): Storage;
  isHidden(): boolean;
  /** The time between two pings, or 0 for none. */
  pingEvery(): number;
  /** The WebSocket is open, and the page is not here yet. */
  opened(): void;
  /** An open WebSocket ended. Actions that went over it get no answer. */
  closed(): void;
  message(text: string): void;
  /** Comes last, so the state is already the new one. */
  changed(change: ConnectionChange): void;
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
    this.hadPage = false;
    this.tries = 0;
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
    if (on && this.socket) {
      if (this.closeSocket()) this.plan(() => this.tryBeside()); // the same wait as before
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
    else if (this.state === "http" && (isNew || !this.socket)) this.tryBeside();
    else if (isNew && (this.state === "connecting" || this.state === "reconnecting")) this.tryNow();
    else if (this.asking) this.next(SOON, () => this.tryNow());
  }

  /** Sends an action over the WebSocket. If it returns false, the message did not go out. */
  send(text: string): boolean {
    if (!this.pulse || this.socket?.readyState !== 1) return false;
    this.socket.send(text);
    this.pulse.expect();
    return true;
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
    if (from !== to) this.tell(() => this.world.changed({ from, to, because }));
  }

  private enter(state: ConnectionState): void {
    this.cancelNext();
    if (state === "waiting") this.plan(() => this.world.isHidden() || this.change("try", "the wait is over"), this.wait(LONGEST_WAIT));
    if (state === "connecting" || state === "reconnecting") this.tryNow();
    if (state === "live" || state === "http") {
      this.hadPage = true;
      this.isDue = false;
      this.since = this.world.clock.now();
    }
  }

  /** With an open try in the middle, it starts again. */
  private tryNow(): void {
    if (!this.endTry()) return;
    const url = this.world.socketURL();
    if (url && !this.noSocket) this.open(url, this.state === "connecting" ? FIRST_OPEN : LATER_OPEN);
    else void this.getPage(url ? "the WebSocket did not open" : "the server has no WebSocket", true);
  }

  private tryBeside(): void {
    const url = this.world.socketURL();
    if (!url) return;
    this.isDue = this.isBusy || this.world.isHidden();
    if (this.isDue) return;
    if (this.endTry()) this.open(url, LATER_OPEN);
  }

  private open(url: string, limit: number): void {
    this.turn++;
    const { logger, openSocket } = this.world;
    let socket: WebSocket;
    try {
      socket = openSocket(url);
    } catch (error) {
      logger.error("The browser refuses the WebSocket:", error);
      return this.socketEnds("the WebSocket did not open");
    }
    this.socket = socket;
    this.next(limit, () => this.socketEnds("the WebSocket did not open"));
    socket.onopen = () => {
      this.cancelNext();
      this.pulse = new Pulse(socket, this.world, () => this.socketEnds("the server gave no sign"));
      this.pulse.expect(); // some networks open a WebSocket and then let nothing through
      this.tell(() => this.world.opened());
    };
    socket.onmessage = ({ data }) => {
      if (this.noSocket) this.remember(false);
      this.pulse?.sign();
      this.tell(() => this.world.message(data));
    };
    socket.onclose = () => this.socketEnds(this.pulse ? "the WebSocket closed" : "the WebSocket did not open");
  }

  private socketEnds(because: ConnectionReason): void {
    const didWork = this.pulse !== null && (this.pulse.heard || because !== "the server gave no sign");
    if (!this.closeSocket()) return;
    if (this.state === "live") this.change("socketEnd", because);
    else if (this.state === "http") this.plan(() => this.tryBeside(), this.wait(LONGEST_WAIT_HTTP));
    else if (this.state !== "off") void this.getPage(didWork ? "the WebSocket closed before the page" : because);
  }

  /** No WebSocket brings the page in this try. isFirst: none was tried. */
  private async getPage(because: ConnectionReason, isFirst = false): Promise<void> {
    this.turn++;
    const asking = (this.asking = new AbortController());
    const answer = await new Promise<PageAnswer>((ok) => {
      const none = () => ok("none");
      const arrives = () => {
        if (this.asking === asking) this.next(LONGEST_SILENCE, none);
      };
      arrives();
      (async () => this.world.getPage(asking.signal, arrives))().then(ok, none);
    });
    if (this.asking !== asking) return;
    if (answer === "moved") return this.moves();
    if (answer === "refused" && this.hadPage) return this.change("move", "the server refuses the page");
    if (answer !== "page") return this.change("noPage", "the server gave no page");
    if (because === "the WebSocket did not open" || because === "the server gave no sign") this.remember(true);
    this.asking = undefined;
    this.change("httpPage", because);
    if (this.state !== "http") return;
    if (isFirst) this.tryBeside();
    else this.plan(() => this.tryBeside(), this.wait(LONGEST_WAIT_HTTP));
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
    this.cancelNext();
    this.socket = this.pulse = null;
    if (!socket) return true;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    pulse?.stop();
    if (pulse) this.tell(() => this.world.closed());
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
    this.left = 0;
    this.cancelSecond();
    this.cancelSoon();
    this.cancelSoon = nothing;
  }

  /** An action went out. */
  expect(): void {
    if (this.left > 0 || this.cancelSoon !== nothing) return;
    this.cancelSoon = this.world.clock.after(SOON, () => this.ping());
  }

  ping(limit = DEAD_AFTER): void {
    const isWaiting = this.left > 0;
    this.left = isWaiting ? Math.min(this.left, limit) : limit;
    if (isWaiting) return;
    this.unsent = this.socket.bufferedAmount; // before the ping, which goes out on a dead connection too
    this.socket.send(JSON.stringify({ action: "__ping__", data: { wire: WIRE } }));
    this.nextSecond();
  }

  stop(): void {
    this.sign();
    this.cancelPing();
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

/** What the server says about the page that the client asked for. */
export function readPageAnswer(response: Response, asked: string): PageAnswer {
  const { status, headers, redirected, url } = response;
  if (status >= 500) return "none";
  if (redirected && url !== addressOf(asked)) return "moved";
  if (status === 401 || status === 403) return "refused";
  // During a new release, a proxy can send its own 404.
  if (status === 404 && headers.has("X-LiveTemplate-WebSocket")) return "refused";
  if (!response.ok) return "none";
  // Some apps show their sign-in page at the same address, with status 200.
  return headers.get("Content-Type")?.includes("json") ? "page" : "refused";
}
