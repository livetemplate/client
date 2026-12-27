/**
 * Random sequences of clicks, pushes and forms with a file. A small model of core makes the
 * messages, and the test gives them to the client in any sequence that two connections permit.
 * In the end, the page shows what the server has, and each form got its own result one time.
 * One sequence needs more than a second, so each test file takes a part of them. Jest runs the
 * files at the same time.
 */
import { LiveTemplateClient } from "../../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./mock-connect";

const NAME = "abcdefgh0123456789_-ABCDEFGHIJ";
const ID = `${NAME}.0123456789abcdefghijkl`;
const SEEDS = Number(process.env.SEEDS ?? 300);
const FROM = Number(process.env.FROM ?? 1);
const PARTS = 4;
const FULL = process.env.FULL === "1";
/** Nothing gets lost and no delay is long. Then the client never needs the full page. */
const CLEAN = process.env.CLEAN === "1";

function random(seed: number) {
  let a = seed * 2654435761;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HTML = [
  `<form name="a"><fieldset><input name="note"><input type="file"><button>A</button></fieldset></form>` +
    `<form name="b"><fieldset><input name="note"><input type="file"><button>B</button></fieldset></form><p id="v">`,
  `</p><p id="e">`,
  `</p><ul>`,
  `</ul>`,
];
const ROW = [`<li data-key="`, `">`, `</li>`];

interface Row { k: string; v: string }
interface State { v: string; e: string; rows: Row[] }

/** The page of one connection of core. */
class Conn {
  copy: State | undefined;
  place = Math.floor(Math.random() * 4e9) + 1;
  has: number[] = [];
  open = true;
  constructor(readonly s: State, readonly out: (m: object) => void) {}

  update(extra: object = {}): any {
    const { s, copy } = this;
    let tree: any = {};
    if (!copy) {
      tree = { s: HTML, 0: s.v, 1: s.e, 2: { s: ROW, d: s.rows.map((r) => ({ _k: r.k, 0: r.k, 1: r.v })), m: { idKey: "_k" } } };
    } else {
      if (copy.v !== s.v) tree[0] = s.v;
      if (copy.e !== s.e) tree[1] = s.e;
      const ops: any[] = [];
      for (const r of copy.rows) if (!s.rows.some((x) => x.k === r.k)) ops.push(["r", r.k]);
      for (const r of s.rows) {
        const old = copy.rows.find((x) => x.k === r.k);
        if (old && old.v !== r.v) ops.push(["u", r.k, { 1: r.v }]);
      }
      const added = s.rows.filter((r) => !copy.rows.some((x) => x.k === r.k));
      if (added.length) ops.push(["a", added.map((r) => ({ _k: r.k, 0: r.k, 1: r.v })), ROW, { idKey: "_k" }]);
      if (ops.length) tree[2] = ops;
    }
    this.copy = JSON.parse(JSON.stringify(s));
    return { tree, ...(copy ? {} : { wire: 4 }), ...extra };
  }
  send(m: object): number {
    this.out(m);
    return this.place++;
  }
}

export const testSequences = (part: number) => describe("random sequences of two connections", () => {
  let client: any;
  beforeEach(() => {
    installMockWebSocket();
    installFetchStub();
    jest.useFakeTimers();
    jest.spyOn(window, "scrollTo").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    client.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const run = async (seed: number) => {
    const rnd = random(seed);
    const int = (n: number) => Math.floor(rnd() * n);
    const log: string[] = [];
    const say = (s: string) => log.push(`${Math.round(performance.now())} ${s}`);
    const state: State = { v: "0", e: "", rows: [{ k: "r0", v: "x" }] };
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "page");
    wrapper.setAttribute("data-lvt-page", NAME);
    wrapper.innerHTML = HTML[0] + "0" + HTML[1] + HTML[2] + HTML[3];
    document.body.replaceChildren(wrapper);

    let conn: Conn;
    let quiet = false; // the end of the test: nothing more fails
    let dead = false;
    const later = (ms: number, f: () => void) => void setTimeout(f, ms);
    const wsDelay = () => (quiet ? 1 : !CLEAN && rnd() < 0.15 ? 1500 + int(3000) : int(40));
    /** The socket keeps the sequence. */
    const openConn = (socket: any) => {
      let free = 0;
      const mine: Conn = new Conn(state, (m) => {
        const text = JSON.stringify(m);
        if (dead && conn === mine) return void say(`dead: ${text.slice(0, 80)}`);
        free = Math.max(free, performance.now() + wsDelay());
        later(free - performance.now(), () => {
          if (!mine.open) return;
          say(`ws < ${text.slice(0, 200)}`);
          socket.onmessage?.(new MessageEvent("message", { data: text }));
        });
      });
      conn = mine;
      // state.e stays: core gives the error of a form to the new socket.
      const place = conn.place;
      conn.send(conn.update({ meta: { success: true, errors: {} }, page: ID, place }));
      socket.send = (text: string) => {
        if (dead) return;
        const m = JSON.parse(text);
        later(int(20), () => {
          if (!mine.open || conn !== mine) return;
          if (m.action === "__ping__") {
            if (m.n) later(0, () => conn.out({ pong: true, n: m.n, has: conn.has.includes(m.n) }));
            else conn.out({ pong: true });
          } else if (m.action === "__full__") {
            if (CLEAN) throw new Error(`asks for the full page\n${log.join("\n")}`);
            conn.copy = undefined;
            conn.send(conn.update({ meta: { success: true, errors: {}, action: "__full__" } }));
          } else {
            state.e = "";
            act();
            conn.send(conn.update({ meta: { success: true, errors: {}, action: "click" }, answers: m.n }));
          }
        });
      };
    };
    const act = () => {
      state.v = String(Number(state.v) + 1);
      const what = int(4);
      if (what === 0) state.rows.push({ k: `r${state.v}`, v: "new" });
      if (what === 1 && state.rows.length > 1) state.rows.splice(int(state.rows.length), 1);
      if (what === 2 && state.rows.length) state.rows[int(state.rows.length)].v = `v${state.v}`;
    };

    const want = new Map<number, { success?: boolean }>();
    const got: string[] = [];
    (globalThis.fetch as jest.Mock).mockImplementation((_url: string, { method, headers, body }: any) => {
      if (method === "HEAD") return Promise.resolve({ headers: new Map([["X-LiveTemplate-WebSocket", "enabled"]]) });
      const n = Number(headers["X-Lvt-N"]);
      return new Promise((resolve, reject) => {
        const cut = !CLEAN && !quiet && rnd() < 0.08;
        later(int(60), () => {
          if (cut) {
            say(`request ${n} never arrives`);
            return reject(new TypeError("cut"));
          }
          if (!n || !conn.open) return resolve(answer(410, {}, "")); // not a part of this test
          const mine = conn;
          mine.has.push(n);
          const gone = !CLEAN && !quiet && rnd() < 0.15; // the client loses the request before the method ends
          if (gone) reject(new TypeError("gone"));
          later(int(300), () => {
            if (!mine.open && typeof body === "string") return resolve(answer(410, {}, ""));
            if (!mine.open) mine.copy = undefined; // the browser can have lost messages
            let message: any;
            if (typeof body === "string") {
              if (CLEAN) say("WRONG: asks for the full page over HTTP");
              mine.copy = undefined;
              message = mine.update({ meta: { success: true, errors: {}, action: "__full__" }, answers: n });
            } else {
              state.e = "";
              const success = rnd() < 0.6;
              if (success) act();
              else state.e = `wrong ${n}`;
              if (FULL) mine.copy = undefined;
              const errors = success ? {} : { _general: state.e };
              message = mine.update({ meta: { success, errors, action: body.get("lvt-action") }, answers: n });
              want.set(n, { success });
              say(`server ran ${n} ${success}${mine.open ? "" : " for a closed socket"}`);
              if (!mine.open && conn.open) conn.send(conn.update()); // core tells the newer socket
            }
            if (gone && rnd() < 0.7) return void mine.send(message); // core knows it
            const place = mine.send({ answers: n, meta: message.meta, ...(message.tree.s ? {} : { changes: Object.keys(message.tree) }) });
            if (gone) return;
            const text = JSON.stringify(message);
            const how = quiet ? 0 : CLEAN ? rnd() / 2 : rnd();
            const wait = quiet ? 1 : int(CLEAN ? 600 : how > 0.8 ? 5000 : 80);
            later(wait, () => {
              if (how > 0.92) return reject(new TypeError("the answer is lost"));
              if (how > 0.87) return resolve(answer(204, {}, ""));
              say(`http < ${n} at ${place - conn.place} ${text.slice(0, 200)}`);
              resolve(answer(200, { "X-Lvt-Place": String(place) }, text));
            });
          });
        });
      });
    });
    const answer = (status: number, headers: object, text: string) => ({
      ok: status < 300, status, headers: new Map(Object.entries(headers)), text: async () => text,
    });

    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    wrapper.addEventListener("lvt:done", (e: any) => {
      const shown = wrapper.querySelector("#e")!.textContent;
      got.push(`${e.target.getAttribute("name")} ${e.detail.success} ${JSON.stringify(e.detail.errors)}`);
      say(`done ${e.target.getAttribute("name")} ${e.detail.success} ${JSON.stringify(e.detail.errors)} page: ${shown}`);
    }, true);
    let newest = 0;
    const back: string[] = [];
    const seen = new MutationObserver(() => {
      const v = Number(wrapper.querySelector("#v")?.textContent);
      if (v < newest) back.push(`${newest} to ${v}`);
      newest = Math.max(newest, v);
    });
    seen.observe(wrapper, { subtree: true, childList: true, characterData: true });
    const connecting = client.connect();
    await jest.advanceTimersByTimeAsync(5);
    let sockets = 0;
    const attach = () => {
      while (sockets < mockSockets.length) {
        const s: any = mockSockets[sockets++];
        s.simulateOpen();
        dead = false;
        openConn(s);
        say("a new socket");
      }
    };
    sockets = mockSockets.length - 1;
    attach();
    await jest.advanceTimersByTimeAsync(2000);
    await connecting;

    const forms: Promise<void>[] = [];
    for (let i = 0; i < 12; i++) {
      const what = rnd();
      if (what < 0.35) {
        const name = rnd() < 0.5 ? "a" : "b";
        const form = wrapper.querySelector<HTMLFormElement>(`form[name=${name}]`)!;
        if (form.getAttribute("aria-busy") !== "true") {
          const submission = client.formLifecycleManager.setActiveSubmission(form, null, null);
          const data = new FormData();
          data.append("lvt-action", name);
          say(`submit ${name} as ${client.actions.newest + 1}`);
          client.sendHTTPMultipart(form, name, data, submission);
        }
      } else if (what < 0.6) {
        client.send({ action: "click", data: {} });
      } else if (what < 0.9) {
        act();
        if (conn!.open) conn!.send(conn!.update());
      } else if (what < 0.95 && !CLEAN && process.env.CLOSE !== "0") {
        say("the socket closes");
        const s: any = mockSockets[mockSockets.length - 1];
        conn!.open = false;
        s.close();
        void client.performVisibilityReconnect();
      } else if (!CLEAN && process.env.CLOSE !== "0") {
        say("the socket is dead");
        dead = true;
      }
      for (let ms = int(rnd() < 0.2 ? 3000 : 60); ms > 0; ms -= 10) {
        await jest.advanceTimersByTimeAsync(10);
        attach();
      }
    }
    quiet = true;
    for (let i = 0; i < 700; i++) {
      await jest.advanceTimersByTimeAsync(100);
      attach();
    }
    const compare = (when: string) => {
      const q = (s: string) => wrapper.querySelector(s)!;
      const shown = { v: q("#v").textContent, e: q("#e").textContent, rows: [...wrapper.querySelectorAll("li")].map((li) => `${li.getAttribute("data-key")}=${li.textContent}`) };
      const real = { v: state.v, e: state.e, rows: state.rows.map((r) => `${r.k}=${r.v}`) };
      if (JSON.stringify(shown) !== JSON.stringify(real)) throw new Error(`${when}: ${JSON.stringify(shown)}\nserver: ${JSON.stringify(real)}\n${log.join("\n")}`);
    };
    const busy = [...wrapper.querySelectorAll("form")].filter((f) => f.getAttribute("aria-busy") === "true").length;
    if (busy) throw new Error(`${busy} forms wait for ever\n${log.join("\n")}`);
    // One more push, click and form.
    act();
    conn!.send(conn!.update());
    client.send({ action: "click", data: {} });
    await jest.advanceTimersByTimeAsync(12_000);
    attach();
    await jest.advanceTimersByTimeAsync(3000);
    compare("the page");
    // The page of a new socket can be older than the answer for the socket before.
    if (!log.some((l) => l.includes("for a closed socket")) && back.length) throw new Error(`the page went back from ${back}\n${log.join("\n")}`);
    const wrong = log.find((line) => line.includes("WRONG"));
    if (wrong) throw new Error(`${wrong}\n${log.join("\n")}`);
    // No form got a result that is not its own.
    for (const text of got) {
      const m = /wrong (\d+)/.exec(text);
      if (m && want.get(Number(m[1]))?.success !== false) throw new Error(`${text}\n${log.join("\n")}`);
    }
    return { got: got.length, forms: forms.length };
  };

  it(`end with the right page, part ${part} of ${PARTS}`, async () => {
    const failed: string[] = [];
    for (let seed = FROM + part - 1; seed < FROM + SEEDS; seed += PARTS) {
      try {
        await run(seed);
      } catch (error) {
        failed.push(`seed ${seed}: ${(error as Error).message}`);
      }
      client.disconnect();
      jest.clearAllTimers();
      mockSockets.length = 0;
    }
    if (failed.length) throw new Error(`${failed.length} of ${SEEDS} are wrong: ${failed.map((f) => /\d+/.exec(f)![0]).join(" ")}\n${failed[0]}`);
  }, 600_000);
});
