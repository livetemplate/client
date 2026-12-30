/**
 * @jest-environment node
 *
 * The line of actions over HTTP, with the real `fetch` of Node and a real server.
 */
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { RequestLine, type LineRequest } from "../transport/request-line";

const reply = (action: string, more = false) =>
  JSON.stringify({ tree: {}, meta: { success: true, errors: {}, action }, ...(more && { more }) });

/** One request that the server got. The test answers it. */
interface Got {
  body: string;
  request: IncomingMessage;
  response: ServerResponse;
}

let server: http.Server;
let base: string;
let got: Got[];
let line: RequestLine;
let log: string[];
let errors: unknown[][];

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((done) => setTimeout(done, 5));
  expect(ok()).toBe(true);
};
/** Waits long enough for a request that must not come. */
const quiet = () => new Promise((done) => setTimeout(done, 50));
const bodies = () => got.map(({ body }) => body);

const send = (name: string, more: Partial<LineRequest> = {}) =>
  line.send(
    { url: `${base}/list#row-7`, action: name, content: () => ({ headers: { "X-Test": "1" }, body: name }), ...more },
    {
      ended: (end) => {
        const what = "status" in end ? [end.status, end.message ? "message" : (end.text ?? "nothing")] : "url" in end ? [end.url] : [];
        if ("worked" in end && end.worked) what.push("worked");
        log.push([name, end.how, ...what].join(" "));
      },
      result: (message) => log.push(`${name} result ${message ? "message" : "nothing"}`),
    }
  );
const json = ({ response }: Got, text: string) => {
  response.setHeader("Content-Type", "application/json");
  response.end(text);
};

beforeEach(async () => {
  got = [];
  log = [];
  errors = [];
  server = http.createServer((request, response) => {
    const pieces: Buffer[] = [];
    request.on("data", (piece) => pieces.push(piece));
    request.on("end", () => got.push({ body: Buffer.concat(pieces).toString(), request, response }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  (globalThis as any).location = { href: `${base}/list` };
  line = new RequestLine({
    busy: (on) => log.push(on ? "busy" : "idle"),
    noNetwork: () => log.push("no network"),
    logger: { error: (...words: unknown[]) => errors.push(words) } as any,
  });
});

afterEach(async () => {
  line.leave();
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  delete (globalThis as any).location;
});

it("sends an action after the answer to the one before it", async () => {
  send("one");
  send("two");
  await until(() => got.length === 1);
  await quiet();
  expect(bodies()).toEqual(["one"]);
  expect(got[0].request.headers).toMatchObject({ accept: "application/json", "x-test": "1" });
  json(got[0], reply("one"));
  await until(() => got.length === 2);
  json(got[1], reply("two") + "\n");
  await until(() => log.includes("idle"));
  expect(log).toEqual(["busy", "one answered 200 message", "two answered 200 message", "idle"]);
});

it("makes the content when the request goes out, after the page shows the answer before it", async () => {
  let shows = 1;
  line.send(
    { url: base, action: "one", content: () => ({ body: `shows ${shows}` }) },
    { ended: () => shows++, result: () => {} }
  );
  line.send({ url: base, action: "two", content: () => ({ body: `shows ${shows}` }) }, { ended: () => {}, result: () => {} });
  await until(() => got.length === 1);
  json(got[0], reply("one"));
  await until(() => got.length === 2);
  expect(bodies()).toEqual(["shows 1", "shows 2"]);
});

it("goes on after a refusal, an answer without a text and a text that is no message", async () => {
  for (const name of ["refused", "ran", "html", "good"]) send(name);
  await until(() => got.length === 1);
  got[0].response.writeHead(403).end("not for you\n");
  await until(() => got.length === 2);
  got[1].response.writeHead(204).end();
  await until(() => got.length === 3);
  got[2].response.end("<p>Sign in</p>");
  await until(() => got.length === 4);
  json(got[3], reply("good"));
  await until(() => log.includes("idle"));
  expect(log.slice(1, -1)).toEqual([
    "refused answered 403 not for you",
    "ran posted",
    "html answered 200 <p>Sign in</p>",
    "good answered 200 message",
  ]);
  expect(errors).toEqual([]);
});

it("without a network, the open action has no answer, and the ones behind it did not go out", async () => {
  for (const name of ["one", "two", "three"]) send(name);
  await until(() => got.length === 1);
  got[0].request.socket.destroy();
  await until(() => log.includes("no network"));
  await quiet();
  expect(log).toEqual(["busy", "one unanswered", "two unsent", "three unsent", "no network", "idle"]);
  expect(new Set(bodies())).toEqual(new Set(["one"]));
  // The line works again when the page has a connection again.
  got = [];
  send("four");
  await until(() => got.length === 1);
  json(got[0], reply("four"));
  await until(() => log.includes("four answered 200 message"));
});

it("an answer that breaks in its first line is no answer", async () => {
  send("one");
  await until(() => got.length === 1);
  got[0].response.write(reply("one").slice(0, 20));
  await quiet();
  got[0].request.socket.destroy();
  await until(() => log.includes("idle"));
  expect(log).toEqual(["busy", "one unanswered", "no network", "idle"]);
});

describe("a newer text of a field", () => {
  const save = (text: string, field: string) => send(text, { field });

  const answerAll = async () => {
    for (let i = 0; !log.includes("idle"); i++) {
      await until(() => got.length > i || log.includes("idle"));
      if (got[i]) json(got[i], reply(got[i].body));
    }
  };

  it("goes in place of an older one that waits at the end of the line", async () => {
    for (const text of ["a", "ab", "abc", "abcd"]) save(text, "title");
    await answerAll();
    expect(bodies()).toEqual(["a", "abcd"]); // "a" was out already
    expect(log.slice(0, 3)).toEqual(["busy", "ab replaced", "abc replaced"]);
  });

  it("does not take the older one away from an action between them", async () => {
    save("first", "other");
    save("ab", "comment");
    send("next record");
    save("abc", "comment");
    save("Bob", "select of the record");
    save("abcd", "comment");
    await answerAll();
    expect(bodies()).toEqual(["first", "ab", "next record", "abc", "Bob", "abcd"]);
  });
});

describe("an answer in two pieces", () => {
  it("frees the line with the first piece, also if a character is cut", async () => {
    send("report");
    send("click");
    await until(() => got.length === 1);
    const { response } = got[0];
    response.setHeader("Content-Type", "application/json");
    response.write(reply("report", true) + "\n");
    await until(() => got.length === 2);
    json(got[1], reply("click"));
    await until(() => log.includes("click answered 200 message"));
    const text = Buffer.from(JSON.stringify({ tree: { 0: "Müller 😀" }, answers: 1 }) + "\n");
    const cut = text.indexOf(Buffer.from("ü")) + 1;
    response.write(text.subarray(0, cut));
    await quiet();
    expect(log).toEqual(["busy", "report answered 200 message", "click answered 200 message"]);
    response.end(text.subarray(cut));
    await until(() => log.includes("idle"));
    expect(log.slice(3)).toEqual(["report result message", "idle"]);
  });

  it("works with a middleware that collects both pieces", async () => {
    send("report");
    await until(() => got.length === 1);
    json(got[0], `${reply("report", true)}\n${reply("report")}\n`);
    await until(() => log.includes("idle"));
    expect(log).toEqual(["busy", "report answered 200 message", "report result message", "idle"]);
  });

  it.each(["ends", "breaks"])("asks for the full page if the answer %s without the second piece", async (how) => {
    send("report");
    await until(() => got.length === 1);
    got[0].response.write(reply("report", true) + "\n");
    await until(() => log.length === 2);
    if (how === "ends") got[0].response.end();
    else got[0].request.socket.destroy();
    await until(() => log.includes("idle"));
    // The network brought the first piece, so it is not gone.
    expect(log).toEqual(["busy", "report answered 200 message", "report result nothing", "idle"]);
  });

  it("three open results stop the line until one ends", async () => {
    for (const name of ["r1", "r2", "r3", "click"]) send(name);
    for (let i = 0; i < 3; i++) {
      await until(() => got.length === i + 1);
      got[i].response.write(reply(`r${i + 1}`, true) + "\n");
    }
    await quiet();
    expect(bodies()).toEqual(["r1", "r2", "r3"]);
    got[1].response.end(reply("r2"));
    await until(() => got.length === 4);
    expect(bodies()[3]).toBe("click");
  });
});

describe("a redirect", () => {
  const goes = (to: string, status = 303) => got[0].response.writeHead(status, { Location: to }).end();

  it.each(["html", "json"])("to a different page moves the page, with an answer in %s", async (type) => {
    send("save");
    await until(() => got.length === 1);
    goes("/login");
    await until(() => got.length === 2);
    if (type === "html") got[1].response.setHeader("Content-Type", "text/html").end("<p>Sign in</p>");
    else json(got[1], JSON.stringify({ tree: { s: ["a"] } }));
    await until(() => log.includes("idle"));
    expect(log).toEqual(["busy", `save moved ${base}/login`, "idle"]);
  });

  it.each([true, false])("to a page of the app, in a header or only in the text. The action worked: %s", async (done) => {
    const text = JSON.stringify({ location: "/orders?q=1#top", done });
    send("header");
    await until(() => got.length === 1);
    const { response } = got[0];
    response.setHeader("X-Lvt-Location", "/orders?q=1#top");
    if (done) response.setHeader("X-Lvt-Done", "1");
    json(got[0], text);
    send("text");
    await until(() => got.length === 2);
    json(got[1], text);
    await until(() => log.filter((entry) => entry.includes("moved")).length === 2);
    const end = `moved ${base}/orders?q=1#top${done ? " worked" : ""}`;
    expect(log.filter((entry) => entry.includes("moved"))).toEqual([`header ${end}`, `text ${end}`]);
  });

  it("to a page of the app that the answer has already gives this page too", async () => {
    const ends: unknown[] = [];
    line.send({ url: base, action: "save", content: () => ({ body: "" }) }, { ended: (end) => ends.push(end), result: () => {} });
    await until(() => got.length === 1);
    goes("/login?lvt-page=abc");
    await until(() => got.length === 2);
    json(got[1], JSON.stringify({ tree: { s: ["Sign in"] } }));
    await until(() => ends.length === 1);
    expect(ends).toMatchObject([{ how: "moved", url: `${base}/login`, page: { update: { tree: { s: ["Sign in"] } } } }]);
  });

  it("to this page, or to an address that answers the action, is an answer", async () => {
    send("save");
    await until(() => got.length === 1);
    goes("/list");
    await until(() => got.length === 2);
    json(got[1], JSON.stringify({ tree: { s: ["a"] } }));
    await until(() => log.includes("idle"));
    got = [];
    send("save");
    await until(() => got.length === 1);
    goes("/list/", 307);
    await until(() => got.length === 2);
    json(got[1], reply("save"));
    await until(() => log.filter((entry) => entry === "idle").length === 2);
    expect(log.filter((entry) => entry.startsWith("save"))).toEqual(["save answered 200 message", "save answered 200 message"]);
  });
});

it("sends what waits when the page goes away, and tells nobody", async () => {
  for (const name of ["one", "two", "three"]) send(name, { field: name });
  await until(() => got.length === 1);
  line.leave();
  await until(() => got.length === 3);
  expect(bodies().sort()).toEqual(["one", "three", "two"]);
  for (const one of got) json(one, reply(one.body));
  await quiet();
  expect(log).toEqual(["busy", "idle"]);
  // The page came back from the cache of the browser.
  send("four");
  await until(() => got.length === 4);
  json(got[3], reply("four"));
  await until(() => log.length === 5);
  expect(log.slice(2)).toEqual(["busy", "four answered 200 message", "idle"]);
});

it("lets a request go on after the page only if the browser has room for it", async () => {
  const original = globalThis.fetch;
  const calls: unknown[] = [];
  globalThis.fetch = (url, how) => {
    calls.push([(how!.body as string).length, how!.keepalive]);
    return original(url, how);
  };
  try {
    const long = (length: number) => send("long", { content: () => ({ body: "x".repeat(length) }) });
    send("open");
    for (const length of [70_000, 40_000, 40_000]) long(length);
    send("short");
    line.leave();
  } finally {
    globalThis.fetch = original;
  }
  expect(calls).toEqual([[4, undefined], [70_000, false], [40_000, true], [40_000, false], [5, true]]);
});

it("ends an open result when the page goes away", async () => {
  send("report");
  await until(() => got.length === 1);
  let isGone = false;
  got[0].response.on("close", () => (isGone = true)).write(reply("report", true) + "\n");
  await until(() => log.length === 2);
  line.leave();
  await until(() => isGone);
  expect(log).toEqual(["busy", "report answered 200 message", "idle"]);
});

it("goes on after an error in the code of the page", async () => {
  const bad = () => {
    throw new Error("broken");
  };
  line.send({ url: base, action: "bad", content: bad }, { ended: ({ how }) => log.push(how), result: () => {} });
  line.send({ url: base, action: "bad", content: () => ({ body: "bad" }) }, { ended: bad, result: () => {} });
  send("good");
  await until(() => got.length === 1);
  json(got[0], reply("bad"));
  await until(() => got.length === 2);
  json(got[1], reply("good"));
  await until(() => log.includes("good answered 200 message"));
  expect(log).toContain("unsent");
  expect(errors).toHaveLength(2);
});

it("goes on after an error in the hooks of the connection", async () => {
  const bad = () => {
    throw new Error("broken");
  };
  line = new RequestLine({ busy: bad, noNetwork: bad, logger: { error: (...words: unknown[]) => errors.push(words) } as any });
  send("one");
  await until(() => got.length === 1);
  got[0].request.socket.destroy();
  await until(() => log.includes("one unanswered"));
  got = [];
  send("two");
  await until(() => got.length === 1);
  json(got[0], reply("two"));
  await until(() => log.includes("two answered 200 message"));
});
