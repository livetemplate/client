/** The states of the connection, its tries and its pings, without a page and with a false clock. */
import {
  askForPage,
  CHANGES,
  Connection,
  readPageAnswer,
  type ConnectionEvent,
  type ConnectionState,
  type PageAnswer,
} from "../transport/connection";
import { FakeClock, settle } from "./helpers/fake-clock";

class FakeSocket {
  readyState = 0;
  bufferedAmount = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(readonly at: number, readonly url: string) {}

  /** The browser takes the text at once and gives it to the network a moment later. */
  send(text: string): void {
    this.sent.push(text);
    this.bufferedAmount += text.length;
    void Promise.resolve().then(() => (this.bufferedAmount -= text.length));
  }

  close(): void {
    this.readyState = 3;
  }

  opens(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  brings(data: string): void {
    this.onmessage?.({ data });
  }

  ends(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  get pings(): number {
    return this.sent.filter((text) => text.includes("__ping__")).length;
  }

  get lastPing(): object {
    const { action: _, ...ping } = JSON.parse(this.sent.filter((text) => text.includes("__ping__")).pop()!);
    return ping;
  }
}

const KEY = "livetemplate:no-socket";
const LONGEST_WAIT = 30_000;

/** A page whose server, network and user are in the hands of the test. */
function setup({ chance = () => 1, clock = new FakeClock(chance) }: { chance?: () => number; clock?: FakeClock } = {}) {
  const page = {
    clock,
    urls: ["ws://app/live"],
    isHidden: false,
    isLoading: false,
    isEmbed: false,
    pingEvery: 0,
    sockets: [] as FakeSocket[],
    log: [] as string[],
    errors: [] as string[],
    texts: [] as string[],
    /** Answers the open request for the page. */
    answer: (_: PageAnswer) => {},
    /** A piece of this answer comes. */
    arrives: () => {},
    asked: 0,
    fails: [] as (number | undefined)[],
    signal: undefined as AbortSignal | undefined,
    get socket(): FakeSocket {
      return page.sockets[page.sockets.length - 1];
    },
  };
  const connection = new Connection({
    clock,
    socketURLs: () => page.urls,
    openSocket: (url) => {
      const socket = new FakeSocket(clock.now(), url);
      page.sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    getPage: (signal, arrives, fails) => {
      page.asked++;
      page.fails.push(fails);
      Object.assign(page, { signal, arrives });
      return new Promise((ok) => (page.answer = ok));
    },
    isLoading: () => page.isLoading,
    canLoadAgain: () => !page.isEmbed,
    storage: () => sessionStorage,
    isHidden: () => page.isHidden,
    pingEvery: () => page.pingEvery,
    opened: () => page.log.push("opened"),
    closed: () => page.log.push("closed"),
    failed: () => page.log.push("failed"),
    ended: () => page.log.push("ended"),
    message: (text) => page.texts.push(text),
    changed: ({ from, to, because }) => page.log.push(`${from} -> ${to}: ${because}`),
    logger: { error: (...words: unknown[]) => page.errors.push(words.join(" ")) } as any,
  });
  const answers = async (answer: PageAnswer) => {
    page.answer(answer);
    await settle();
  };
  /** The WebSocket opens and brings the page. */
  const live = () => {
    page.socket.opens();
    page.socket.brings("tree");
    connection.showsPage();
  };
  /** Brings a new connection into a state. */
  const into = async (state: ConnectionState) => {
    if (state === "off") return;
    connection.connect();
    if (state === "connecting") return;
    if (state === "live") return live();
    page.socket.ends();
    await answers(state === "http" ? "page" : "none");
    if (state === "reconnecting") connection.wake("the user is back");
  };
  return { page, clock, connection, answers, into, live };
}

/** Passes time until something is so, and not for ever. */
const passUntil = async (clock: FakeClock, is: () => boolean, step = 500) => {
  for (let i = 0; !is(); i++) {
    if (i === 10_000) throw new Error("it does not occur");
    await clock.pass(step);
  }
};

beforeEach(() => sessionStorage.clear());

describe("the table of the states", () => {
  const start = async (state: ConnectionState) => {
    sessionStorage.clear();
    const world = setup();
    await world.into(state);
    expect(world.connection.state).toBe(state);
    world.page.log.length = 0;
    return world;
  };
  const last = ({ page }: ReturnType<typeof setup>) => page.log[page.log.length - 1];

  it("off -> connecting: connect", async () => {
    const world = await start("off");
    world.connection.connect();
    expect(world.page.log).toEqual(["off -> connecting: the page starts"]);
    expect(world.page.sockets).toHaveLength(1);
  });

  it("off -> reconnecting: the page comes back from the cache of the browser", async () => {
    const world = await start("live");
    world.connection.leave();
    expect(world.page.socket.readyState).toBe(3);
    world.connection.comeBack();
    expect(last(world)).toBe("off -> reconnecting: the page came back");
    expect(world.page.sockets).toHaveLength(2);
  });

  it.each(["connecting", "reconnecting"] as const)("%s -> live: the first tree over the WebSocket, and not its start", async (state) => {
    const world = await start(state);
    world.page.socket.opens();
    expect(world.page.log).toEqual(["opened"]);
    expect(world.connection.state).toBe(state);
    world.connection.showsPage();
    expect(last(world)).toBe(`${state} -> live: the WebSocket brought the page`);
  });

  it.each(["connecting", "reconnecting"] as const)("%s -> http: the server has no WebSocket", async (state) => {
    const world = await start(state);
    world.connection.disconnect();
    world.page.urls = [];
    if (state === "connecting") {
      world.connection.connect();
    } else {
      world.connection.connect();
      await world.answers("none");
      world.connection.wake("the user is back");
    }
    await world.answers("page");
    expect(last(world)).toBe(`${state} -> http: the server has no WebSocket`);
    await world.clock.pass(600_000);
    expect(world.page.sockets).toHaveLength(state === "connecting" ? 1 : 2); // from before
  });

  it.each([
    ["connecting", 3_000],
    ["reconnecting", 10_000],
  ] as const)("%s -> http: the WebSocket does not open in %i ms", async (state, limit) => {
    const world = await start(state);
    await world.clock.pass(limit - 1);
    const before = world.page.asked;
    await world.clock.pass(1);
    expect(world.page.asked).toBe(before + 1);
    expect(world.page.socket.readyState).toBe(3);
    await world.answers("page");
    expect(last(world)).toBe(`${state} -> http: the WebSocket did not open`);
  });

  it.each(["connecting", "reconnecting"] as const)("%s -> http: the WebSocket closes before the first tree", async (state) => {
    const world = await start(state);
    world.page.socket.opens();
    world.page.socket.ends();
    await world.answers("page");
    expect(world.page.log).toEqual(["opened", "closed", `${state} -> http: the WebSocket closed before the page`]);
  });

  it.each(["connecting", "reconnecting"] as const)("%s -> waiting: neither brings the page", async (state) => {
    const world = await start(state);
    world.page.socket.ends();
    await world.answers("none");
    expect(last(world)).toBe(`${state} -> waiting: the server gave no page`);
  });

  it("live -> waiting: the WebSocket closed, or is dead", async () => {
    const closed = await start("live");
    closed.page.socket.ends();
    expect(closed.page.log).toEqual(["closed", "live -> waiting: the WebSocket closed"]);

    const dead = await start("live");
    dead.connection.send("click");
    await dead.clock.pass(12_000);
    expect(dead.page.log).toEqual(["closed", "live -> waiting: the server gave no sign"]);
  });

  it("http -> live: a try beside HTTP brings the first tree", async () => {
    const world = await start("http");
    await world.clock.pass(1_000);
    expect(world.page.sockets).toHaveLength(2);
    world.page.socket.opens();
    expect(world.connection.state).toBe("http");
    world.connection.showsPage();
    expect(last(world)).toBe("http -> live: the WebSocket brought the page");
  });

  it("http -> waiting: a request got no answer from the network", async () => {
    const world = await start("http");
    world.connection.hasNoNetwork();
    expect(last(world)).toBe("http -> waiting: a request got no answer");
  });

  it("waiting -> reconnecting: the wait is over, or the network or the user is back", async () => {
    const time = await start("waiting");
    await time.clock.pass(1_000);
    expect(time.page.log).toEqual(["waiting -> reconnecting: the wait is over"]);
    for (const because of ["the network is back", "the user is back"] as const) {
      const world = await start("waiting");
      world.connection.wake(because);
      expect(world.page.log).toEqual([`waiting -> reconnecting: ${because}`]);
      expect(world.page.sockets).toHaveLength(2);
    }
  });

  it.each(["live", "connecting", "reconnecting", "http"] as const)("%s -> off: the server closed with 4001", async (state) => {
    const world = await start(state);
    const { page, clock, connection } = world;
    if (state === "http") await clock.pass(1_000);
    if (state !== "live") page.socket.opens();
    page.log.length = 0;
    page.socket.ends(4001);
    expect(page.log).toEqual(["closed", `${state} -> off: the server ended the page`, "ended"]);
    // Only `connect` starts it again.
    const { length } = page.sockets;
    const { asked } = page;
    connection.wake("the user is back");
    connection.wake("the network is back");
    connection.comeBack();
    await clock.pass(600_000);
    expect([connection.state, page.sockets.length, page.asked, clock.open]).toEqual(["off", length, asked, 0]);
    sessionStorage.clear();
    connection.connect(); // a client in a page that it does not own
    world.live();
    expect([connection.state, page.sockets.length, page.errors]).toEqual(["live", length + 1, []]);
  });

  it.each(["connecting", "reconnecting", "http"] as const)("%s -> off: a redirect came in place of the page", async (state) => {
    const world = await start(state);
    await world.clock.pass(state === "http" ? 1_000 : 0);
    world.page.socket.opens();
    world.connection.moves();
    expect(last(world)).toBe(`${state} -> off: the server opens a different page`);
    expect(world.page.socket.readyState).toBe(3);
    // The client waits with the redirect, or does not follow it.
    const { length } = world.page.sockets;
    world.connection.wake("the user is back");
    world.connection.wake("the network is back");
    await world.clock.pass(600_000);
    expect(world.page.sockets).toHaveLength(length);
    expect(world.clock.open).toBe(0);
  });

  it("reconnecting -> off: the request for the page goes to a different page", async () => {
    const world = await start("reconnecting");
    world.page.socket.ends();
    await world.answers("moved");
    expect(last(world)).toBe("reconnecting -> off: the server opens a different page");
  });

  it("-> off: the server refuses a page that had a connection. A first load tries again", async () => {
    const world = await start("live");
    world.page.socket.ends();
    await world.clock.pass(1_000);
    world.page.socket.ends();
    await world.answers("refused");
    expect(last(world)).toBe("reconnecting -> off: the server refuses the page");

    const first = await start("connecting");
    first.page.socket.ends();
    await first.answers("refused");
    expect(first.connection.state).toBe("waiting");
  });

  it.each(Object.keys(CHANGES) as ConnectionState[])("%s -> off: disconnect, or the browser leaves the page", async (state) => {
    for (const end of ["disconnect", "leave"] as const) {
      const world = await start(state);
      world.connection[end]();
      expect(world.connection.state).toBe("off");
      expect(world.page.log.filter((line) => line.includes("->"))).toHaveLength(state === "off" ? 0 : 1);
      expect(world.clock.open).toBe(0);
      for (const socket of world.page.sockets) expect(socket.readyState).toBe(3);
    }
  });

  const events: ConnectionEvent[] = [
    "connect", "comeBack", "socketPage", "httpPage", "noPage", "socketEnd", "serverEnd", "noNetwork", "try", "move", "end",
  ];
  const others = (Object.keys(CHANGES) as ConnectionState[]).flatMap((state) =>
    events.filter((event) => !CHANGES[state][event]).map((event) => [state, event] as const)
  );
  it.each(others)("%s: %s is an error, and nothing changes", async (state, event) => {
    const world = await start(state);
    const { length } = world.page.sockets;
    const { open } = world.clock;
    (world.connection as any).change(event, "a test");
    expect(world.page.errors).toHaveLength(1);
    expect(world.connection.state).toBe(state);
    expect(world.page.log).toEqual([]);
    expect(world.page.sockets).toHaveLength(length);
    expect(world.clock.open).toBe(open);
  });

  it("has 25 changes and 41 errors", () => {
    expect(others).toHaveLength(41);
    expect(6 * events.length - others.length).toBe(25);
  });
});

describe("the tries", () => {
  it("wait 1, 2, 4 and up to 30 seconds, and half of it is chance", async () => {
    for (const [chance, longest] of [[1, 30_000], [0, 15_000]]) {
      const { page, clock, into, connection, answers } = setup({ chance: () => chance });
      await into("waiting");
      const waits: number[] = [];
      for (let i = 0; i < 7; i++) {
        const from = clock.now();
        await passUntil(clock, () => connection.state !== "waiting", 100);
        waits.push(clock.now() - from);
        page.socket.ends();
        await answers("none");
      }
      expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64].map((s) => Math.min((s * 1000 * (1 + chance)) / 2, longest)));
      connection.disconnect();
    }
  });

  it("start again with 1 second only after 10 seconds with a connection", async () => {
    const { page, clock, connection, into, live } = setup();
    const waitAfter = async (ms: number) => {
      live();
      await clock.pass(ms);
      page.socket.ends();
      const from = clock.now();
      await passUntil(clock, () => connection.state !== "waiting", 100);
      return clock.now() - from;
    };
    await into("connecting");
    expect(await waitAfter(9_000)).toBe(1_000);
    expect(await waitAfter(9_000)).toBe(2_000);
    expect(await waitAfter(9_000)).toBe(4_000);
    expect(await waitAfter(10_000)).toBe(1_000);
  });

  it("start again with 1 second if a WebSocket lives for a short time after a long time over HTTP", async () => {
    const { page, clock, connection, into, live } = setup();
    await into("http");
    for (let i = 0; i < 12; i++) {
      const { length } = page.sockets;
      await passUntil(clock, () => page.sockets.length > length);
      page.socket.ends();
    }
    connection.wake("the network is back");
    live();
    await clock.pass(5_000);
    page.socket.ends();
    await clock.pass(1_000);
    expect(connection.state).toBe("reconnecting");
  });

  it("a server that closes each connection after the first tree gets at most 5 tries in 30 seconds", async () => {
    const { page, clock, connection, into } = setup({ chance: () => 0 });
    await into("live");
    const from = clock.now();
    page.socket.ends();
    while (clock.now() - from < 30_000) {
      await clock.pass(10);
      if (connection.state !== "reconnecting") continue;
      page.socket.opens();
      connection.showsPage();
      page.socket.ends();
    }
    expect(page.sockets.length - 1).toBe(5);
  });

  it("of 1,000 pages that lose the server at one moment do not come at one moment", async () => {
    let seed = 7;
    const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const clock = new FakeClock(chance);
    const worlds = Array.from({ length: 1000 }, () => setup({ clock }));
    for (const { into } of worlds) await into("live");
    const from = clock.now();
    for (const { page } of worlds) page.socket.ends();
    await clock.pass(1_000);
    const first = worlds.map(({ page }) => page.sockets[1].at - from);
    expect(Math.min(...first)).toBeGreaterThanOrEqual(500);
    for (let at = 500; at < 1000; at += 10) {
      expect(first.filter((ms) => ms >= at && ms < at + 100).length).toBeLessThanOrEqual(250);
    }
  });

  it("do not start in a hidden tab, but when the user comes back", async () => {
    const { page, clock, connection, into } = setup();
    await into("waiting");
    page.isHidden = true;
    await clock.pass(60_000);
    connection.wake("the network is back");
    expect(connection.state).toBe("waiting");
    page.isHidden = false;
    connection.wake("the user is back");
    expect(connection.state).toBe("reconnecting");
  });

  it("start again if the network comes back in the middle of one, but not for the user", async () => {
    const { page, connection, into } = setup();
    await into("reconnecting");
    const { length } = page.sockets;
    connection.wake("the user is back");
    expect(page.sockets).toHaveLength(length);
    connection.wake("the network is back");
    expect(page.sockets).toHaveLength(length + 1);
    expect(page.sockets[length - 1].readyState).toBe(3);
    page.socket.ends();
    const old = page.answer;
    connection.wake("the network is back");
    old("page");
    await settle();
    expect(connection.state).toBe("reconnecting");
  });

  it("end the request for the page, and its answer then counts no more", async () => {
    const { page, connection, answers, into } = setup();
    await into("connecting");
    page.socket.ends();
    connection.disconnect();
    expect(page.signal!.aborted).toBe(true);
    await answers("page");
    expect(connection.state).toBe("off");
    expect(page.errors).toEqual([]);
  });

  it("end with disconnect, and only connect starts them again", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    connection.disconnect();
    connection.leave();
    connection.comeBack();
    connection.wake("the user is back");
    connection.wake("the network is back");
    await clock.pass(600_000);
    expect(connection.state).toBe("off");
    expect(page.sockets).toHaveLength(1);
    connection.connect();
    expect(page.sockets).toHaveLength(2);
    expect(page.errors).toEqual([]);
  });

  it("go on if a hook ends the connection", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    (connection as any).world.changed = () => connection.state === "waiting" && connection.disconnect();
    page.socket.ends();
    await clock.pass(60_000);
    expect(connection.state).toBe("off");
    expect(page.errors).toEqual([]);
    expect(clock.open).toBe(0);
  });

  it("start only one connection if the app ends the old one and starts again in a hook", async () => {
    const restart = ({ page, connection }: ReturnType<typeof setup>, hook: "closed" | "opened") => {
      const { world } = connection as any;
      const old = world[hook];
      world[hook] = () => {
        old();
        world[hook] = old;
        connection.disconnect();
        connection.connect();
        page.log.push("restarted");
      };
    };
    const ends: Record<string, (world: ReturnType<typeof setup>) => void> = {
      "live, closes": ({ page }) => page.socket.ends(),
      "live, 4001": ({ page }) => page.socket.ends(4001),
      "live, disconnect": ({ connection }) => connection.disconnect(),
      "live, leave": ({ connection }) => connection.leave(),
      "connecting, closes": ({ page }) => page.socket.ends(),
      "http, closes": ({ page }) => page.socket.ends(),
      "http, an action": ({ connection }) => connection.busy(true),
      "http, no network": ({ connection }) => connection.hasNoNetwork(),
      "connecting, opens": () => {},
    };
    for (const [name, end] of Object.entries(ends)) {
      sessionStorage.clear();
      const world = setup();
      const { page, clock, connection } = world;
      await world.into(name.split(",")[0] as ConnectionState);
      if (connection.state === "http") await clock.pass(1_000);
      restart(world, name.endsWith("opens") ? "opened" : "closed");
      sessionStorage.clear();
      if (page.socket.readyState === 0) page.socket.opens();
      end(world);
      await settle();
      expect([name, connection.state, page.log[page.log.length - 1]]).toEqual([name, "connecting", "restarted"]);
      expect(page.sockets.filter(({ readyState }) => readyState !== 3)).toEqual([page.socket]);
      expect([name, page.errors, clock.open]).toEqual([name, [], 1]);
      await clock.pass(3_000);
      await world.answers("page");
      expect([name, connection.state]).toEqual([name, "http"]);
    }
  });

  it("do not tell that the server ended the page if the app acts on the change itself", async () => {
    const { page, connection, into } = setup();
    await into("live");
    (connection as any).world.changed = () => connection.state === "off" && connection.connect();
    page.socket.ends(4001);
    expect([connection.state, page.log.includes("ended")]).toEqual(["connecting", false]);
  });

  it.each(["opened", "closed", "changed", "message"] as const)("go on after an error in the hook %s", async (hook) => {
    const { page, clock, connection, live } = setup();
    (connection as any).world[hook] = () => {
      throw new Error("broken");
    };
    connection.connect();
    live();
    expect(connection.state).toBe("live");
    page.socket.ends();
    expect(connection.state).toBe("waiting");
    await clock.pass(1_000);
    live();
    expect(connection.state).toBe("live");
    expect(page.errors[0]).toContain("broken");
  });

  it("a browser that refuses the address of the WebSocket gets the page over HTTP", async () => {
    const { page, connection, answers } = setup();
    (connection as any).world.openSocket = () => {
      throw new Error("SecurityError");
    };
    connection.connect();
    await answers("page");
    expect(connection.state).toBe("http");
    expect(page.errors).toHaveLength(1);
  });
});

describe("two addresses, because middleware can refuse the first one", () => {
  const [NAMED, PLAIN] = ["ws://app/live?sig=1&lvt-page=abc", "ws://app/live?sig=1"];
  const start = () => {
    const world = setup();
    world.page.urls = [NAMED, PLAIN];
    world.connection.connect();
    return world;
  };
  const urls = ({ page }: ReturnType<typeof setup>) => page.sockets.map(({ url }) => url);

  it("the second one goes in the same try, and brings the page", () => {
    const world = start();
    world.page.socket.onerror!(new Event("error"));
    world.page.socket.ends();
    expect(urls(world)).toEqual([NAMED, PLAIN]);
    expect(world.page.asked).toBe(0);
    world.live();
    expect(world.page.log).toEqual(["off -> connecting: the page starts", "opened", "connecting -> live: the WebSocket brought the page"]);
  });

  it("the limit is for both together, and HTTP comes after both", async () => {
    const world = start();
    await world.clock.pass(2_000);
    world.page.socket.ends();
    await world.clock.pass(999);
    expect([world.page.asked, world.page.socket.readyState]).toEqual([0, 0]);
    await world.clock.pass(1);
    expect([world.page.asked, world.page.socket.readyState]).toEqual([1, 3]);
  });

  it("tells only the error of the last one", async () => {
    const world = start();
    for (let i = 0; i < 2; i++) {
      world.page.socket.onerror!(new Event("error"));
      world.page.socket.ends();
    }
    expect(world.page.log.filter((line) => line === "failed")).toHaveLength(1);
    expect([urls(world), world.page.asked]).toEqual([[NAMED, PLAIN], 1]);
    await world.answers("page");
    await world.clock.pass(1_000);
    expect(urls(world)[2]).toBe(NAMED); // the next try
  });

  it("the second one does not go if the first one opened", async () => {
    const world = start();
    world.page.socket.opens();
    world.page.socket.ends();
    expect([urls(world), world.page.asked]).toEqual([[NAMED], 1]);
  });

  it("the second one goes if the browser refuses the first one", () => {
    const world = setup();
    const { openSocket } = (world.connection as any).world;
    (world.connection as any).world.openSocket = (url: string) => {
      if (url === NAMED) throw new Error("SyntaxError");
      return openSocket(url);
    };
    world.page.urls = [NAMED, PLAIN];
    world.connection.connect();
    expect(urls(world)).toEqual([PLAIN]);
  });
});

describe("the mark ~back in the address", () => {
  const URL = "ws://app/live?q=1&lvt-page=abc.123";
  const next = async (world: ReturnType<typeof setup>) => {
    const { length } = world.page.sockets;
    await passUntil(world.clock, () => world.page.sockets.length > length);
    return world.page.socket.url;
  };
  const start = (isEmbed = false) => {
    const world = setup();
    Object.assign(world.page, { urls: [URL], isEmbed });
    world.connection.connect();
    return world;
  };

  it("comes after a WebSocket brought the page, in each later try", async () => {
    const world = start();
    expect(world.page.socket.url).toBe(URL);
    world.live();
    world.page.socket.ends();
    expect(await next(world)).toBe(`${URL}~back`);
    world.page.socket.ends();
    await world.answers("page");
    expect(await next(world)).toBe(`${URL}~back`);
    world.connection.leave();
    world.connection.comeBack();
    expect(world.page.socket.url).toBe(`${URL}~back`);
  });

  it("does not come if only HTTP brought the page, or if the WebSocket opened and brought no tree", async () => {
    const world = start();
    world.page.socket.opens();
    world.page.socket.brings("something");
    world.page.socket.ends();
    await world.answers("page");
    expect(await next(world)).toBe(URL);
  });

  it("does not come from a client in a page that it does not own", async () => {
    const world = start(true);
    world.live();
    world.page.socket.ends();
    expect(await next(world)).toBe(URL);
  });

  it("does not come after the app ended the connection, because the next page can be a different one", async () => {
    const world = start();
    world.live();
    world.connection.disconnect();
    world.connection.connect();
    expect(world.page.socket.url).toBe(URL);
  });
});

describe("a page with Loading", () => {
  const start = async () => {
    const world = setup();
    Object.assign(world.page, { urls: [], isLoading: true });
    world.connection.connect();
    return world;
  };
  const asksAt = async ({ page, clock, answers }: ReturnType<typeof setup>, answer: PageAnswer, times: number) => {
    const waits: number[] = [];
    for (let i = 0; i < times; i++) {
      const from = clock.now();
      const { asked } = page;
      await passUntil(clock, () => page.asked > asked);
      waits.push((clock.now() - from) / 1000);
      await answers(answer);
    }
    return waits;
  };

  it("asks again until its data are there, and stays in the state http", async () => {
    const world = await start();
    const { page, clock, connection, answers } = world;
    await answers("later");
    expect(connection.state).toBe("http");
    page.log.length = 0;
    expect(await asksAt(world, "later", 4)).toEqual([1, 2, 4, 8]);
    expect(await asksAt(world, "none", 3)).toEqual([16, 30, 30]); // a break of the network too
    expect(page.fails).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    page.isLoading = false;
    await clock.pass(30_000);
    expect(page.asked).toBe(8);
    expect([connection.state, page.log, page.errors, clock.open]).toEqual(["http", [], [], 0]);
  });

  it("asks no more after its data came", async () => {
    const world = await start();
    await world.answers("later");
    await world.clock.pass(1_000);
    world.page.isLoading = false; // the answer shows them
    await world.answers("page");
    await world.clock.pass(600_000);
    expect([world.page.asked, world.connection.state]).toEqual([2, "http"]);
  });

  it("a click ends the open request, and the page asks again after it", async () => {
    const world = await start();
    const { page, clock, connection, answers } = world;
    await answers("later");
    await clock.pass(1_000);
    expect(page.asked).toBe(2);
    connection.busy(true);
    expect(page.signal!.aborted).toBe(true);
    await answers("page"); // too late
    await clock.pass(60_000);
    expect(page.asked).toBe(2); // not beside the click
    connection.busy(false);
    expect(page.asked).toBe(3);
    expect(page.fails).toEqual([0, 1, 1]);
    // The answer to the next click has the data.
    connection.busy(true);
    page.isLoading = false;
    connection.busy(false);
    await clock.pass(600_000);
    expect([page.asked, connection.state]).toEqual([3, "http"]);
  });

  it("ends a request without a piece of its answer, and goes on after the return of the user", async () => {
    const world = await start();
    const { page, clock, connection, answers } = world;
    await answers("later");
    await clock.pass(1_000);
    connection.wake("the user is back");
    expect(page.asked).toBe(2);
    await clock.pass(2_000);
    expect(page.asked).toBe(3);
    await clock.pass(30_000);
    expect([page.signal!.aborted, connection.state]).toEqual([true, "http"]);
    page.isHidden = true;
    await clock.pass(600_000);
    expect(page.asked).toBe(3);
    page.isHidden = false;
    connection.wake("the user is back");
    expect(page.asked).toBe(4);
  });

  it("the return of the user does not start a request beside a click that comes after the answer", async () => {
    const world = await start();
    const { page, clock, connection, answers } = world;
    await answers("later");
    await clock.pass(1_000);
    connection.wake("the user is back");
    page.isHidden = true;
    page.isLoading = false;
    page.urls = ["ws://app/live"];
    await answers("page");
    connection.busy(true);
    await clock.pass(60_000);
    expect([page.asked, page.sockets.length]).toEqual([2, 0]);
  });

  it("tries the WebSocket first, and then HTTP, never both at once", async () => {
    const world = await start();
    const { page, clock, connection, answers, live } = world;
    page.urls = ["ws://app/live"];
    await answers("later");
    await clock.pass(1_000);
    expect([page.sockets.length, page.asked]).toEqual([1, 1]);
    page.socket.opens();
    page.socket.ends(); // Mount failed
    expect(page.asked).toBe(2);
    await answers("later");
    await clock.pass(2_000);
    expect([page.sockets.length, page.asked]).toEqual([2, 2]);
    page.isLoading = false;
    live();
    await clock.pass(600_000);
    expect([connection.state, page.asked]).toEqual(["live", 2]);
  });

  it("does not wait for the WebSocket each time on a network that swallows it", async () => {
    const world = setup();
    world.page.isLoading = true;
    world.connection.connect();
    await world.clock.pass(3_000);
    await world.answers("later");
    expect(await asksAt(world, "later", 3)).toEqual([1, 2, 4]);
    expect(world.page.sockets).toHaveLength(1);
  });

  it("ends at an error that stays, also at the first load. A client that cannot load the page goes on", async () => {
    const world = await start();
    await world.answers("refused");
    expect(world.page.log.pop()).toBe("connecting -> off: the server refuses the page");

    const beside = await start();
    await beside.answers("later");
    await beside.clock.pass(1_000);
    await beside.answers("refused");
    expect(beside.page.log.pop()).toBe("http -> off: the server refuses the page");

    const embed = await start();
    embed.page.isEmbed = true;
    await embed.answers("later");
    expect(await asksAt(embed, "refused", 3)).toEqual([1, 2, 4]);
    expect(embed.connection.state).toBe("http");
  });
});

it("a client in a page that it does not own tries again after a refusal", async () => {
  const { page, clock, connection, into, answers } = setup();
  page.isEmbed = true;
  await into("live");
  page.socket.ends();
  await clock.pass(1_000);
  page.socket.ends();
  await answers("refused");
  expect(connection.state).toBe("waiting");
});

describe("the tries beside HTTP", () => {
  it("wait up to 5 minutes", async () => {
    const { page, clock, connection, into } = setup();
    await into("http");
    const waits: number[] = [];
    for (let i = 0; i < 11; i++) {
      const from = clock.now();
      const { length } = page.sockets;
      await passUntil(clock, () => page.sockets.length > length);
      waits.push((clock.now() - from) / 1000);
      page.socket.ends();
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
    expect(connection.state).toBe("http");
    // After a page of more than 10 seconds, the first wait is short again.
    connection.hasNoNetwork();
    await clock.pass(1_000);
    expect(connection.state).toBe("reconnecting");
  });

  it("end when an action starts, and the next wait is not longer", async () => {
    const { page, clock, connection, into } = setup();
    await into("http");
    for (let i = 0; i < 5; i++) {
      await clock.pass(1_000);
      expect(page.sockets).toHaveLength(2 + i);
      page.socket.opens();
      connection.busy(true);
      expect(page.socket.readyState).toBe(3);
      connection.busy(false);
    }
  });

  it("start after the open action, and not during it", async () => {
    const { page, clock, connection, into } = setup();
    await into("http");
    connection.busy(true);
    await clock.pass(60_000);
    expect(page.sockets).toHaveLength(1);
    connection.busy(false);
    expect(page.sockets).toHaveLength(2);
  });

  it("start at once for the user and the network, but not a second one for the user", async () => {
    const { page, connection, into } = setup();
    await into("http");
    connection.wake("the user is back");
    connection.wake("the user is back");
    expect(page.sockets).toHaveLength(2);
    connection.wake("the network is back");
    expect(page.sockets).toHaveLength(3);
  });
});

describe("the request for the page", () => {
  const open = async (state: "connecting" | "reconnecting") => {
    const world = setup();
    await world.into(state);
    world.page.socket.ends();
    return world;
  };

  it.each(["connecting", "reconnecting"] as const)("%s: ends after 30 seconds without a piece of the answer", async (state) => {
    const { page, clock, connection } = await open(state);
    await clock.pass(29_999);
    page.arrives();
    await clock.pass(29_999);
    expect(connection.state).toBe(state);
    await clock.pass(1);
    expect(connection.state).toBe("waiting");
    expect(page.signal!.aborted).toBe(true);
    page.arrives(); // too late
    await clock.pass(LONGEST_WAIT);
    expect(connection.state).toBe("reconnecting");
  });

  it("starts again if it brings nothing in 2 seconds after the return of the user", async () => {
    const { page, clock, connection, answers } = await open("reconnecting");
    const { asked } = page;
    connection.wake("the user is back");
    await clock.pass(1_999);
    page.arrives();
    await clock.pass(20_000);
    expect(page.asked).toBe(asked);
    connection.wake("the user is back");
    await clock.pass(2_000);
    expect(page.signal!.aborted).toBe(true);
    expect(connection.state).toBe("reconnecting");
    page.socket.ends();
    expect(page.asked).toBe(asked + 1);
    await answers("page");
    expect(connection.state).toBe("http");
  });

  it("gives no page if the client has an error in it", async () => {
    const { page, connection } = setup();
    (connection as any).world.getPage = () => {
      throw new Error("broken");
    };
    connection.connect();
    page.socket.ends();
    await settle();
    expect(connection.state).toBe("waiting");
  });
});

describe("a tab in which no WebSocket brought anything", () => {
  it("starts its next page with HTTP, and tries the WebSocket beside it at once", async () => {
    const before = setup();
    await before.into("connecting");
    await before.clock.pass(3_000);
    expect(sessionStorage.getItem(KEY)).toBeNull(); // possibly there is no network at all
    await before.answers("page");
    expect(sessionStorage.getItem(KEY)).toBe("1");

    const { page, connection, answers } = setup();
    connection.connect();
    expect([page.sockets.length, page.asked]).toEqual([0, 1]);
    await answers("page");
    expect(page.log).toContain("connecting -> http: the WebSocket did not open");
    expect(page.sockets).toHaveLength(1);
    page.socket.opens();
    expect(sessionStorage.getItem(KEY)).toBe("1");
    page.socket.brings("tree");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("does not wait again for a WebSocket that opens and then brings nothing", async () => {
    const first = setup();
    await first.into("connecting");
    first.page.socket.opens();
    await first.clock.pass(11_999);
    expect(first.page.asked).toBe(0);
    await first.clock.pass(1);
    expect(first.page.asked).toBe(1);
    await first.answers("page");
    expect(first.page.log).toContain("connecting -> http: the server gave no sign");
    await first.clock.pass(1_000);
    first.page.socket.opens();
    expect(sessionStorage.getItem(KEY)).toBe("1");

    const next = setup();
    next.connection.connect();
    expect([next.page.sockets.length, next.page.asked]).toEqual([0, 1]);
  });

  it("does not store it if the WebSocket brought a message and then stopped before the page", async () => {
    const { page, clock, connection, answers } = setup();
    connection.connect();
    page.socket.opens();
    page.socket.brings("pong");
    connection.send("click");
    await clock.pass(12_000);
    await answers("page");
    expect(page.log).toContain("connecting -> http: the WebSocket closed before the page");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("gets the page over HTTP first in each later try too", async () => {
    const { page, clock, connection, answers, into } = setup();
    await into("connecting");
    await clock.pass(3_000);
    await answers("page");
    connection.hasNoNetwork();
    const { length } = page.sockets;
    await clock.pass(2_000);
    expect(connection.state).toBe("reconnecting");
    expect(page.sockets).toHaveLength(length);
    await answers("page");
    expect(connection.state).toBe("http");
    expect(page.sockets).toHaveLength(length + 1);
  });

  it("works without sessionStorage", async () => {
    const { page, clock, connection, answers } = setup();
    (connection as any).world.storage = () => {
      throw new Error("SecurityError");
    };
    connection.connect();
    await clock.pass(3_000);
    await answers("page");
    expect(connection.state).toBe("http");
    expect(page.errors).toEqual([]);
  });
});

describe("the pings", () => {
  it("go out every 20 seconds, but not in a hidden tab, and any message answers them", async () => {
    const { page, clock, connection, into } = setup();
    page.pingEvery = 20_000;
    await into("live");
    await clock.pass(20_000);
    expect(JSON.parse(page.socket.sent[0])).toStrictEqual({ action: "__ping__", data: { wire: expect.any(Number) } });
    await clock.pass(9_999);
    page.socket.brings("any");
    expect(page.texts).toEqual(["tree", "any"]);
    page.isHidden = true;
    await clock.pass(60_000);
    expect(page.socket.pings).toBe(1);
    page.isHidden = false;
    await clock.pass(20_000);
    expect(connection.state).toBe("live");
    await clock.pass(1);
    expect(connection.state).toBe("waiting");
  });

  it("goes out 2 seconds after an action without a message, one for all actions", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    connection.send("one");
    await clock.pass(1_500);
    connection.send("two");
    expect(page.socket.pings).toBe(0);
    await clock.pass(500);
    expect(page.socket.pings).toBe(1);
    connection.send("three");
    page.socket.brings("pong");
    await clock.pass(60_000);
    expect(page.socket.pings).toBe(1);
    connection.send("four");
    page.socket.brings("answer");
    await clock.pass(60_000);
    expect(page.socket.pings).toBe(1);
    expect(connection.state).toBe("live");
  });

  it("keep the page after the return of the user if a message comes in 2 seconds", async () => {
    const good = setup();
    await good.into("live");
    good.connection.wake("the user is back");
    await good.clock.pass(1_999);
    good.page.socket.brings("pong");
    await good.clock.pass(60_000);
    expect(good.connection.state).toBe("live");

    const dead = setup();
    await dead.into("live");
    dead.connection.wake("the user is back");
    await dead.clock.pass(2_000);
    expect(dead.connection.state).toBe("waiting");
  });

  it("wait while the browser still sends a long message, and not on a dead connection", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    const { socket } = page;
    socket.bufferedAmount = 900_000;
    connection.send("a long text");
    for (let i = 0; i < 18; i++) {
      await clock.pass(1_000);
      socket.bufferedAmount -= 50_000;
    }
    expect(connection.state).toBe("live");
    await clock.pass(10_000);
    expect(connection.state).toBe("live");
    await clock.pass(1_000);
    expect(connection.state).toBe("waiting");

    const dead = setup();
    await dead.into("live");
    dead.page.socket.bufferedAmount = 900_000;
    dead.connection.send("a long text");
    await dead.clock.pass(12_000);
    expect(dead.connection.state).toBe("waiting");
  });

  it("say that an action did not go out if the WebSocket is not open", async () => {
    const { page, connection, into } = setup();
    expect(connection.send("a")).toBe(false);
    await into("live");
    expect(connection.send("b")).toBe(true);
    page.socket.readyState = 2;
    expect(connection.send("c")).toBe(false);
    expect(page.socket.sent).toEqual(["b"]);
  });
});

describe("a hidden tab", () => {
  const HIDDEN = { data: { wire: expect.any(Number), hidden: true } };

  it("sends one ping when it hides, no other one, and has no limit", async () => {
    const { page, clock, connection, into } = setup();
    page.pingEvery = 20_000;
    await into("live");
    connection.send("a click"); // the wait for its answer ends too
    page.isHidden = true;
    connection.hide();
    expect([page.socket.pings, page.socket.lastPing]).toEqual([1, HIDDEN]);
    connection.send("a save");
    connection.expect();
    await clock.pass(3_600_000);
    expect([page.socket.pings, connection.state]).toEqual([1, "live"]);
    page.isHidden = false;
    connection.wake("the user is back");
    expect(page.socket.pings).toBe(2);
    expect(page.socket.lastPing).toStrictEqual({ data: { wire: expect.any(Number) } });
    await clock.pass(2_000);
    expect(connection.state).toBe("waiting");
  });

  it("pings each 20 seconds again after the return of the user", async () => {
    const { page, clock, connection, into } = setup();
    page.pingEvery = 20_000;
    await into("live");
    page.isHidden = true;
    connection.hide();
    await clock.pass(60_000);
    page.isHidden = false;
    connection.wake("the user is back");
    page.socket.brings('{"pong":true}');
    const { pings } = page.socket;
    for (let i = 1; i <= 3; i++) {
      await clock.pass(20_000);
      expect(page.socket.pings).toBe(pings + i);
      page.socket.brings('{"pong":true}');
    }
  });

  it("ends the limit of a ping that waits", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    connection.send("a click");
    await clock.pass(5_000);
    page.isHidden = true;
    connection.hide();
    await clock.pass(60_000);
    expect([page.socket.pings, connection.state]).toEqual([2, "live"]);
  });

  it("says so at the start of a WebSocket that opens in the background", async () => {
    const { page, clock, connection } = setup();
    page.isHidden = true;
    connection.connect();
    page.socket.opens();
    expect(page.socket.lastPing).toEqual(HIDDEN);
    await clock.pass(60_000);
    expect([page.socket.pings, connection.state]).toEqual([1, "connecting"]);
  });

  it("does nothing without a WebSocket", async () => {
    const { page, connection, into } = setup();
    await into("http");
    connection.hide();
    connection.expect();
    connection.drop();
    expect([connection.state, page.errors]).toEqual(["http", []]);
  });
});

describe("the question if core has an action", () => {
  const start = async () => {
    const world = setup();
    await world.into("live");
    const answers: [number, boolean][] = [];
    return { ...world, answers, ask: (n: number) => world.connection.ask(n, (has) => answers.push([n, has])) };
  };

  it("goes with a ping, and the pong answers it. The page does not get the pong", async () => {
    const { page, clock, answers, ask } = await start();
    for (const n of [7, 8]) ask(n); // the second one does not wait for the first
    expect([page.socket.pings, page.socket.lastPing]).toEqual([2, { n: 8, data: { wire: expect.any(Number) } }]);
    page.texts.length = 0;
    page.socket.brings('{"pong":true}');
    page.socket.brings('{"pong":true,"n":9,"has":true}');
    page.socket.brings('{"pong":true,"n":8,"has":false}');
    page.socket.brings('{"pong":true,"n":7,"has":true}');
    page.socket.brings('{"pong":true,"n":7,"has":false}');
    await clock.pass(60_000);
    expect(answers).toEqual([[8, false], [7, true]]);
    expect(page.texts).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("has the answer no after 5 seconds, also if other messages come", async () => {
    const { page, clock, connection, answers, ask } = await start();
    ask(7);
    await clock.pass(4_999);
    page.socket.brings("any");
    expect(answers).toEqual([]);
    await clock.pass(1);
    expect(answers).toEqual([[7, false]]);
    await clock.pass(60_000);
    expect(connection.state).toBe("live");
  });

  it("has the answer no if the WebSocket closes, or if none is open", async () => {
    const { page, clock, answers, ask } = await start();
    ask(7);
    page.socket.ends();
    expect([answers, clock.open]).toEqual([[[7, false]], 1]); // the next try, and no timer of the question
    ask(8);
    expect(answers).toEqual([[7, false], [8, false]]);
    await clock.pass(60_000);
    expect(answers).toHaveLength(2);
  });

  it("goes out in a hidden tab too, because a form waits for it", async () => {
    const { page, clock, connection, answers, ask } = await start();
    page.isHidden = true;
    connection.hide();
    ask(7);
    expect(page.socket.lastPing).toEqual({ n: 7, data: { wire: expect.any(Number), hidden: true } });
    await clock.pass(60_000);
    expect([answers, connection.state]).toEqual([[[7, false]], "live"]);
  });
});

describe("what the page knows about the WebSocket", () => {
  it("the update of a posted action must come: a dead connection ends after 12 seconds", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    connection.expect();
    await clock.pass(2_000);
    expect(page.socket.pings).toBe(1);
    await clock.pass(10_000);
    expect(connection.state).toBe("waiting");
  });

  it("it brings nothing any more: the client connects again", async () => {
    const { page, clock, connection, into } = setup();
    await into("live");
    connection.drop();
    expect(page.log.slice(-2)).toEqual(["closed", "live -> waiting: the server gave no sign"]);
    await clock.pass(1_000);
    expect(page.sockets).toHaveLength(2);
  });

  it("it had an error", async () => {
    const { page, into } = setup();
    await into("live");
    page.socket.onerror!(new Event("error"));
    expect(page.log.pop()).toBe("failed");
  });
});

describe("the answer to the request for the page", () => {
  const read = (status: number, { url = "http://app/list", core = false, type = "application/json", fails = undefined as number | undefined } = {}) =>
    readPageAnswer(
      {
        status,
        ok: status < 300,
        url,
        redirected: url !== "http://app/list",
        headers: new Headers({ "Content-Type": type, ...(core && { "X-LiveTemplate-WebSocket": "enabled" }) }),
      } as Response,
      "http://app/list",
      fails
    );

  it.each([
    ["a page", 200, {}, "page"],
    ["a sign-in page at the same address", 200, { type: "text/html" }, "refused"],
    ["a different address", 200, { url: "http://app/login" }, "moved"],
    ["a different address with 401", 401, { url: "http://app/login" }, "moved"],
    ["401", 401, {}, "refused"],
    ["403", 403, {}, "refused"],
    ["404 of core", 404, { core: true }, "refused"],
    ["404 of a proxy", 404, {}, "none"],
    ["502", 502, {}, "none"],
    ["a different address with 503", 503, { url: "http://app/login" }, "none"],
    ["429", 429, {}, "none"],
  ] as const)("%s", (_, status, how, answer) => {
    expect(read(status, how)).toBe(answer);
  });

  it("the same address, asked with a part behind #", () => {
    const response = { status: 200, ok: true, redirected: true, url: "http://app/list", headers: new Headers({ "Content-Type": "application/json" }) };
    expect(readPageAnswer(response as Response, "http://app/list#row-7")).toBe("page");
    // Something in front of the app keeps the name of the page or not.
    for (const url of ["http://app/list", "http://app/list?lvt-page=abc.123"]) {
      expect(readPageAnswer({ ...response, url } as Response, "http://app/list?lvt-page=abc.123")).toBe("page");
    }
  });

  it("for a page with Loading, an error shows if it stays: a 4xx at once, 500 after 3 more tries, 502 to 504 after 6", () => {
    const answers = (status: number) => [0, 1, 2, 3, 4, 5, 6].map((fails) => read(status, { fails }));
    const [later, refused] = ["later", "refused"];
    expect(answers(404)).toEqual(Array(7).fill(refused));
    expect(answers(500)).toEqual([later, later, later, refused, refused, refused, refused]);
    for (const status of [502, 503, 504]) expect(answers(status)).toEqual([later, later, later, later, later, later, refused]);
    expect(answers(200)).toEqual(Array(7).fill("page"));
  });

  it("the second address goes if the first one gets a 4xx, and not after a different error", async () => {
    const original = globalThis.fetch;
    const { signal } = new AbortController();
    const asks = async (...statuses: number[]) => {
      const calls: unknown[][] = [];
      globalThis.fetch = (async (...call: unknown[]) => (calls.push(call), { status: statuses[calls.length - 1] })) as typeof fetch;
      const { status } = await askForPage(["/a?lvt-page=x", "/a"], signal);
      expect(calls[0][1]).toEqual({ credentials: "include", headers: { Accept: "application/json" }, signal });
      return [status, ...calls.map(([url]) => url)];
    };
    try {
      expect(await asks(403, 200)).toEqual([200, "/a?lvt-page=x", "/a"]);
      expect(await asks(403, 403)).toEqual([403, "/a?lvt-page=x", "/a"]);
      for (const status of [200, 500]) expect(await asks(status)).toEqual([status, "/a?lvt-page=x"]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
