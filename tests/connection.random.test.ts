/**
 * @jest-environment node
 *
 * The connection and the line of requests with a small client. The network, the server, the
 * user and the clock do things at random. The model of this file knows only what comes in
 * from outside, and says which state must follow.
 *   CONNECTION_RUNS=100000 npx jest tests/connection.random.test.ts
 */
import { Connection, type ConnectionState, type PageAnswer } from "../transport/connection";
import { RequestLine } from "../transport/request-line";
import { FakeClock } from "./helpers/fake-clock";
import { numbers } from "./helpers/random-user";

const RUNS = Number(process.env.CONNECTION_RUNS ?? 2_000);
const FIRST_SEED = Number(process.env.CONNECTION_SEED ?? 1);
const STEPS = 25;

/** What a change can be if nothing comes in and only time goes by. */
const BY_TIME = ["waiting -> reconnecting", "live -> waiting", "connecting -> waiting", "reconnecting -> waiting"];

type Random = ReturnType<typeof numbers>;

class Socket {
  readyState = 0;
  bufferedAmount = 0;
  heard = false;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  send(): void {}
  close(): void {
    this.readyState = 3;
  }
  opens(): void {
    this.readyState = 1;
    this.onopen!();
  }
  brings(data: string): void {
    this.heard = true;
    this.onmessage?.({ data });
  }
  ends(code: number): void {
    this.readyState = 3;
    this.onclose!({ code });
  }
}

/** A request for the page, or one with an action. */
interface Asked<T> {
  isOpen: boolean;
  answer(answer: T): void;
}

const settle = async () => {
  for (let i = 0; i < 25; i++) await Promise.resolve();
};

class World {
  readonly clock: FakeClock;
  readonly connection: Connection;
  readonly line: RequestLine;
  readonly sockets: Socket[] = [];
  readonly pages: Asked<PageAnswer>[] = [];
  readonly posts: (Asked<number> & { n: number })[] = [];
  /** Requests of a page that went away. */
  readonly gone: Asked<number>[] = [];
  readonly errors: string[] = [];
  readonly log: string[] = [];
  isHidden = false;
  isLoading: boolean;
  readonly isEmbed: boolean;
  readonly urls: string[];
  readonly pingEvery: number;
  /** The app ends the connection and starts it again in this hook, one time. */
  trap: string | undefined;
  sprung = false;

  /** How each action ended. */
  readonly ends = new Map<number, string[]>();
  private queue: number[] = [];
  private overSocket = new Set<number>();
  private inLine = new Set<number>();

  /** The model. */
  state: ConnectionState = "off";
  hadPage = false;
  isEnded = true;

  constructor(r: Random) {
    this.clock = new FakeClock(() => r.upTo(1000) / 1000);
    this.isLoading = r.chance(0.3);
    this.isEmbed = r.chance(0.3);
    this.urls = ["ws://app/?lvt-page=a.b", "ws://app/"].slice(0, r.pick([0, 1, 1, 2]));
    const storage = new Map<string, string>();
    this.pingEvery = r.pick([0, 20_000]);
    this.connection = new Connection({
      clock: this.clock,
      socketURLs: () => this.urls,
      openSocket: () => {
        const socket = new Socket();
        this.sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      getPage: (signal) =>
        new Promise((ok) => {
          const page = { isOpen: true, answer: (answer: PageAnswer) => ((page.isOpen = false), ok(answer)) };
          signal.addEventListener("abort", () => (page.isOpen = false));
          this.pages.push(page);
        }),
      isLoading: () => this.isLoading,
      canLoadAgain: () => !this.isEmbed,
      storage: () =>
        ({
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
          removeItem: (key: string) => storage.delete(key),
        }) as unknown as Storage,
      isHidden: () => this.isHidden,
      pingEvery: () => this.pingEvery,
      opened: () => {
        this.spring("opened");
        for (const n of this.queue.splice(0)) this.act(n);
      },
      closed: () => {
        const lost = [...this.overSocket];
        this.overSocket.clear();
        for (const n of lost) this.end(n, "unanswered");
        this.spring("closed");
      },
      failed: () => {},
      message: (text) => {
        const [what, n] = text.split(" ");
        if (what === "tree") this.isLoading = false;
        if (what === "tree" && this.connection.state !== "live") this.connection.showsPage();
        if (what === "redirect") this.connection.moves();
        if (what === "reply" && this.overSocket.delete(Number(n))) this.end(Number(n), "accepted");
      },
      changed: ({ from, to }) => {
        this.log.push(`${from} -> ${to}`);
        if (to !== "connecting" && to !== "live") for (const n of this.queue.splice(0)) this.act(n);
        this.spring("changed");
      },
      ended: () => this.log.push("ended"),
      logger: { error: (...words: unknown[]) => this.errors.push(words.join(" ")) } as any,
    });
    this.line = new RequestLine({
      busy: (on) => this.connection.busy(on),
      noNetwork: () => this.connection.hasNoNetwork(),
      logger: { error: () => {} } as any,
    });
    globalThis.fetch = ((_: string, { body, signal }: RequestInit) =>
      new Promise((ok, fail) => {
        const post = {
          n: Number(body),
          isOpen: true,
          answer: (status: number) => {
            post.isOpen = false;
            if (!status) return fail(new Error("no network"));
            const texts = status === 200 ? [new TextEncoder().encode('{"tree":{}}')] : [];
            const read = async () => ({ done: texts.length === 0, value: texts.shift() });
            ok({ status, headers: new Headers(), url: "http://app/", redirected: false, body: { getReader: () => ({ read }) } } as unknown as Response);
          },
        };
        signal?.addEventListener("abort", () => (post.isOpen = false));
        if (signal) this.posts.push(post); // without it, the page is gone
      })) as typeof fetch;
  }

  get socket(): Socket | undefined {
    return this.sockets.find(({ readyState }) => readyState !== 3);
  }

  get page(): Asked<PageAnswer> | undefined {
    return this.pages.find(({ isOpen }) => isOpen);
  }

  get post(): (Asked<number> & { n: number }) | undefined {
    return this.posts.find(({ isOpen }) => isOpen);
  }

  get unanswered(): number[] {
    return [...this.overSocket];
  }

  click(): void {
    const n = this.ends.size + 1;
    this.ends.set(n, []);
    this.act(n);
  }

  ask(): void {
    const n = this.ends.size + 1;
    this.ends.set(n, []);
    this.connection.ask(n, (has) => this.end(n, String(has)));
  }

  /** The rules s of the plan. */
  private act(n: number): void {
    const { state } = this.connection;
    if (state === "connecting" && !this.isOpen) {
      this.queue.push(n);
    } else if (state === "live" || state === "connecting") {
      this.overSocket.add(n);
      if (!this.connection.send(`click ${n}`)) this.overSocket.delete(n) && this.end(n, "unsent");
    } else if (state === "http") {
      this.inLine.add(n);
      const ended = ({ how }: { how: string }) => {
        if (how === "answered") this.isLoading = false;
        if (this.inLine.delete(n)) this.end(n, how);
        else this.errors.push(`the line ended ${n} two times`);
      };
      this.line.send({ url: "http://app/", action: "a", content: () => ({ body: String(n) }) }, { ended, result: () => {} });
    } else {
      this.end(n, "unsent");
    }
  }

  get isOpen(): boolean {
    return this.socket?.readyState === 1;
  }

  leave(how: "leave" | "disconnect"): void {
    this.connection[how]();
    const gone = [...this.inLine];
    this.inLine.clear();
    for (const n of gone) this.end(n, "the page is gone");
    this.line.leave();
    this.gone.push(...this.posts.splice(0).filter(({ isOpen }) => isOpen));
  }

  private end(n: number, how: string): void {
    this.ends.get(n)!.push(how);
  }

  private spring(hook: string): void {
    if (this.trap !== hook) return;
    this.trap = undefined;
    this.sprung = true;
    this.leave("disconnect");
    this.connection.connect();
    this.isEnded = false;
    this.hadPage = false;
  }

  /** What must be true after each event. */
  check(): void {
    const { connection, clock } = this;
    const { state } = connection;
    const sockets = this.sockets.filter(({ readyState }) => readyState !== 3).length;
    const pages = this.pages.filter(({ isOpen }) => isOpen).length;
    expect([this.errors, state]).toEqual([[], this.state]);
    if (sockets + pages > 1) throw new Error(`${sockets} sockets and ${pages} requests for the page are open`);
    if (state === "off" && (sockets || pages || clock.open)) throw new Error(`off, but ${sockets} sockets, ${pages} requests, ${clock.open} timers`);
    if (state === "live" && !this.isOpen) throw new Error("live without a WebSocket");
    if (state === "live" && this.pingEvery && !clock.open) throw new Error("live, and no timer starts the next ping");
    const isIdle = !this.isHidden && !sockets && !this.post;
    if (isIdle && !clock.open && (state === "waiting" || (state === "http" && (this.urls.length || this.isLoading)))) {
      throw new Error(`${state}, and no timer starts the next try`);
    }
    // Known gap: a server that sends messages and never the page. A slow Mount looks the same.
    if (!this.isHidden && !this.socket?.heard && !clock.open && (state === "connecting" || state === "reconnecting")) {
      throw new Error(`${state} without a limit`);
    }
    if (this.queue.length && (state !== "connecting" || this.isOpen)) throw new Error(`${this.queue} wait in the state ${state}`);
    if (this.overSocket.size && !this.isOpen) throw new Error(`${[...this.overSocket]} have no WebSocket and no end`);
    if (this.inLine.size && !this.post) throw new Error(`${[...this.inLine]} have no request and no end`);
    for (const [n, ends] of this.ends) if (ends.length > 1) throw new Error(`${n} has ${ends.length} ends: ${ends}`);
  }
}

/** Does one thing that is possible now, and returns its name and the state that must follow. */
async function step(w: World, r: Random): Promise<string> {
  const { connection, socket, page, post, state } = w;
  const isTry = state === "connecting" || state === "reconnecting";
  const things: [string, () => unknown, ConnectionState?][] = [];
  const can = (is: unknown, ...thing: (typeof things)[number]) => is && things.push(thing);
  const often = (is: unknown, ...thing: (typeof things)[number]) => is && things.push(...Array(6).fill(thing));

  often(state === "off", "connect", () => (connection.connect(), (w.isEnded = false)), "connecting");
  often(state === "off" && !w.isEnded, "comeBack", () => connection.comeBack(), "reconnecting");
  can(state === "off" && w.isEnded, "comeBack after the end", () => connection.comeBack());
  can(r.chance(0.2), "leave", () => w.leave("leave"), "off");
  can(r.chance(0.1), "disconnect", () => (w.leave("disconnect"), (w.isEnded = true), (w.hadPage = false)), "off");

  if (socket?.readyState === 0) {
    often(true, "the WebSocket opens", () => socket.opens());
    can(true, "the WebSocket does not open", () => socket.ends(1006));
  } else if (socket) {
    often(true, "a tree", () => socket.brings("tree"), "live");
    can(true, "a pong", () => socket.brings('{"pong":true}'));
    can(true, "a pong with a number", () => socket.brings(`{"pong":true,"n":${w.ends.size},"has":true}`));
    for (const n of w.unanswered) can(true, "a reply", () => socket.brings(`reply ${n}`));
    can(state !== "live", "a redirect", () => socket.brings("redirect"), "off");
    can(true, "the WebSocket closes", () => socket.ends(1006), state === "live" ? "waiting" : state);
    can(r.chance(0.3), "the WebSocket closes with 4001", () => (socket.ends(4001), w.sprung || (w.isEnded = true)), "off");
    can(true, "a question", () => w.ask());
    can(r.chance(0.3), "the page says that the WebSocket is dead", () => connection.drop(), state === "live" ? "waiting" : state);
  }

  if (page) {
    const none = isTry ? "waiting" : state;
    can(true, "the page", () => ((w.isLoading = false), page.answer("page")), "http");
    can(w.isLoading, "a page without its data", () => page.answer("later"), "http");
    can(true, "no page", () => page.answer("none"), none);
    can(r.chance(0.3), "a different page", () => page.answer("moved"), "off");
    can(true, "a refusal", () => page.answer("refused"), !w.isEmbed && (w.hadPage || w.isLoading) ? "off" : none);
  }
  const late = w.pages.find((p) => !p.isOpen);
  can(late && r.chance(0.2), "a late page", () => late!.answer("page"));

  if (post) {
    can(true, "an answer", () => post.answer(200));
    can(true, "an error", () => post.answer(502));
    can(true, "no answer", () => post.answer(0), "waiting");
  }

  can(w.gone.length && r.chance(0.2), "the end of an old request", () => w.gone.pop()!.answer(r.pick([200, 0])));

  can(true, "a click", () => w.click());
  can(true, "two clicks", () => (w.click(), w.click()));
  can(!w.isHidden, "hide", () => ((w.isHidden = true), connection.hide()));
  const back = state === "waiting" ? "reconnecting" : state;
  can(w.isHidden, "show", () => ((w.isHidden = false), connection.wake("the user is back")), back);
  can(w.isHidden, "show", () => ((w.isHidden = false), connection.wake("the user is back")), back);
  can(true, "the network is back", () => connection.wake("the network is back"), w.isHidden ? state : back);
  can(r.chance(0.1), "a trap", () => (w.trap = r.pick(["opened", "closed", "changed"])));
  for (const ms of [r.upTo(1_000), 1_000 + r.upTo(4_000), 5_000 + r.upTo(40_000)]) {
    things.push([`${ms} ms`, () => w.clock.pass(ms)]);
  }

  const [name, act, next = state] = r.pick(things);
  w.log.length = 0;
  w.sprung = false;
  await act();
  await settle();
  if (name.endsWith(" ms") || w.sprung) {
    if (!w.sprung) for (const change of w.log) if (!BY_TIME.includes(change)) throw new Error(`${change} after ${name}`);
    w.state = connection.state; // the changes are possible, and `check` looks at the rest
  } else {
    w.state = next;
  }
  if (w.sprung && name.startsWith("disconnect")) w.isEnded = false;
  if (w.log.some((change) => /-> (http|live)$/.test(change)) && !w.sprung) w.hadPage = true;
  return name;
}

/** From now on, all works. */
async function good(w: World): Promise<void> {
  w.trap = undefined;
  if (w.connection.state === "off") {
    w.connection.connect();
    w.hadPage = false;
  }
  if (w.isHidden) {
    w.isHidden = false;
    w.connection.wake("the user is back");
  }
  const isDone = () =>
    w.connection.state === (w.urls.length ? "live" : "http") && !w.isLoading && [...w.ends.values()].every(({ length }) => length === 1);
  for (let i = 0; i < 400 && !isDone(); i++) {
    const { socket, page, post } = w;
    if (socket?.readyState === 0) socket.opens();
    else if (socket) for (const data of ["tree", ...w.unanswered.map((n) => `reply ${n}`)]) socket.brings(data);
    if (page) {
      w.isLoading = false;
      page.answer("page");
    }
    post?.answer(200);
    await settle();
    await w.clock.pass(1_000);
  }
  if (!isDone()) throw new Error(`the page is ${w.connection.state}, and the ends are ${JSON.stringify([...w.ends])}`);
  w.state = w.connection.state;
  w.check();
  w.leave("disconnect");
  w.state = "off";
  w.check();
}

it(`finds the state of the model in ${RUNS} random sequences`, async () => {
  const original = globalThis.fetch;
  (globalThis as any).location = { href: "http://app/" };
  const count = new Map<string, number>();
  try {
    for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) {
      const r = numbers(seed);
      const w = new World(r);
      const did: string[] = [];
      try {
        for (let i = 0; i < STEPS; i++) {
          did.push("?");
          const from = w.state;
          did[i] = await step(w, r);
          w.check();
          const change = `${from} -> ${w.state}`;
          count.set(change, (count.get(change) ?? 0) + 1);
        }
        did.push("all is good");
        await good(w);
      } catch (error) {
        throw new Error(`seed ${seed}, after ${did.join(", ")}:\n${(error as Error).message}`);
      }
    }
  } finally {
    globalThis.fetch = original;
    delete (globalThis as any).location;
  }
  if (process.env.CONNECTION_RUNS) console.log(Array.from(count, ([change, n]) => `${n} ${change}`).sort().join("\n"));
}, 60_000 + 20 * RUNS);
