/** Requests with files, with a false XMLHttpRequest. Its events come in the sequence of Chrome. */
import { FileRequests } from "../upload/file-request";

class FakeXHR {
  static HEADERS_RECEIVED = 2;
  static all: FakeXHR[] = [];
  upload: { onprogress?: (event: object) => void; onload?: () => void } = {};
  onreadystatechange?: () => void;
  onprogress?: () => void;
  onload?: () => void;
  onerror?: () => void;
  readyState = 0;
  status = 0;
  responseText = "";
  responseURL = "";
  withCredentials = false;
  aborted = false;
  headers: Record<string, string> = {};
  /** As the browser gives them. */
  answerHeaders = "content-type: application/json\r\n";
  body: unknown;
  url = "";

  constructor() {
    FakeXHR.all.push(this);
  }

  open(_: string, url: string): void {
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  getAllResponseHeaders(): string {
    return this.answerHeaders;
  }

  send(body: unknown): void {
    this.body = body;
  }

  abort(): void {
    this.aborted = true;
    this.readyState = 4;
    this.onreadystatechange?.();
  }

  sends(loaded: number, total = 100): void {
    this.upload.onprogress!({ loaded, total });
    if (loaded === total) this.upload.onload!();
  }

  heads(status = 200, url = new URL(this.url, location.href).href): void {
    Object.assign(this, { status, responseURL: url, readyState: 2 });
    this.onreadystatechange!();
  }

  gets(text: string): void {
    this.responseText += text;
    this.onprogress!();
  }

  answers(text: string, status = 200, url?: string): void {
    this.heads(status, url);
    this.gets(text);
    this.onload!();
  }
}

const reply = (action: string, more = false) =>
  JSON.stringify({ tree: {}, meta: { success: true, errors: {}, action }, ...(more && { more }) });
const file = (name: string, canRead = true) =>
  Object.assign(new File(["x"], name), {
    slice: () => ({ arrayBuffer: () => (canRead ? Promise.resolve(new ArrayBuffer(1)) : Promise.reject(new Error("NotReadableError"))) }),
  }) as File;
const tick = () => new Promise((done) => setTimeout(done));

describe("a request with files", () => {
  const original = global.XMLHttpRequest;
  let requests: FileRequests;
  let log: string[];
  let errors: unknown[][];
  let pieces: number;
  const xhr = (i: number) => FakeXHR.all[i];

  const send = (name: string, files = [file(`${name}.jpg`)]) =>
    requests.send(
      { url: "/list", action: name, files, content: () => ({ headers: { "X-Test": "1" }, body: name }) },
      {
        progress: (sent, all) => log.push(`${name} ${sent}/${all}`),
        ended: (end) => {
          const what = "status" in end ? [end.status, end.message ? "message" : (end.text ?? "nothing")] : "url" in end ? [end.url] : [];
          if ("worked" in end && end.worked) what.push("worked");
          if ("address" in end && end.address) what.push(end.address);
          if ("place" in end && end.place) what.push(`at ${end.place}`);
          if (end.how === "unsent" && end.unreadable) what.push(end.unreadable.name);
          log.push([name, end.how, ...what].join(" "));
        },
        arrives: () => pieces++,
        result: (message) => log.push(`${name} result ${message ? "message" : "nothing"}`),
      }
    );

  beforeEach(() => {
    (global as any).XMLHttpRequest = FakeXHR;
    FakeXHR.all = [];
    log = [];
    errors = [];
    pieces = 0;
    requests = new FileRequests({ error: (...words: unknown[]) => errors.push(words) } as any);
  });
  afterEach(() => {
    global.XMLHttpRequest = original;
  });

  it("tells its progress, and then its answer", () => {
    send("save");
    expect(xhr(0)).toMatchObject({ withCredentials: true, body: "save", headers: { Accept: "application/json", "X-Test": "1" } });
    xhr(0).sends(40);
    xhr(0).sends(100);
    xhr(0).answers(reply("save"));
    expect(log).toEqual(["save 40/100", "save 100/100", "save answered 200 message"]);
  });

  it("waits if two run, and goes when one ends", () => {
    for (const name of ["one", "two", "three", "four"]) send(name);
    expect(FakeXHR.all).toHaveLength(2);
    xhr(1).answers(reply("two"));
    expect(FakeXHR.all.map(({ body }) => body)).toEqual(["one", "two", "three"]);
    xhr(0).onerror!();
    return tick().then(() => expect(FakeXHR.all.map(({ body }) => body)).toEqual(["one", "two", "three", "four"]));
  });

  it("stops while it runs and while it waits, and then no hook hears of it", () => {
    const stops = ["one", "two", "three", "four"].map((name) => send(name));
    stops[2]();
    expect(FakeXHR.all).toHaveLength(2);
    stops[0]();
    expect(xhr(0).aborted).toBe(true);
    expect(FakeXHR.all.map(({ body }) => body)).toEqual(["one", "two", "four"]);
    stops[0]();
    expect(FakeXHR.all).toHaveLength(3);
    expect(log).toEqual([]);
  });

  it("stops all when the page goes away, and works again after it", () => {
    for (const name of ["one", "two", "three"]) send(name);
    requests.leave();
    expect(FakeXHR.all.map(({ aborted }) => aborted)).toEqual([true, true]);
    send("four");
    expect(xhr(2).body).toBe("four");
    expect(log).toEqual([]);
  });

  describe("without an answer", () => {
    // With HTTP/2, the action can run before Chrome tells that the full body went out.
    it.each([40, 100])("possibly ran, with %i percent of the body in the report of the browser", async (sent) => {
      send("save");
      xhr(0).sends(sent);
      xhr(0).onerror!();
      await tick();
      expect(log).toEqual([`save ${sent}/100`, "save unanswered"]);
    });

    it("possibly ran if the full body went out, also if the file changed after it", async () => {
      send("save", [file("changed.jpg", false)]);
      xhr(0).sends(100);
      xhr(0).onerror!();
      await tick();
      expect(log).toEqual(["save 100/100", "save unanswered"]);
    });

    it("ran nothing if the page could not make the request", () => {
      const ended = jest.fn();
      const content = () => {
        throw new Error("broken");
      };
      requests.send({ url: "/", action: "a", files: [], content }, { progress: () => {}, arrives: () => {}, ended, result: () => {} });
      expect(ended).toHaveBeenCalledWith({ how: "unsent" });
    });

    it("possibly ran if the answer broke in its first line", () => {
      send("save");
      xhr(0).heads();
      xhr(0).gets(reply("save").slice(0, 10));
      xhr(0).onerror!();
      expect(log).toEqual(["save unanswered"]);
    });

    it("names the file that the browser cannot read any more", async () => {
      send("save", [file("good.jpg"), file("changed.jpg", false)]);
      xhr(0).onerror!();
      await tick();
      expect(log).toEqual(["save unsent changed.jpg"]);
    });

    it("tells nothing if it stops during the look at its files", async () => {
      const stop = send("save");
      xhr(0).onerror!();
      stop();
      await tick();
      expect(log).toEqual([]);
    });
  });

  it("tells status 413 of a proxy, also if the connection then breaks during the body", () => {
    send("whole");
    xhr(0).sends(40);
    xhr(0).answers("<html>\n<h1>413 Request Entity Too Large</h1>", 413);
    send("broken");
    xhr(1).sends(40);
    xhr(1).heads(413);
    xhr(1).onerror!();
    expect(log.filter((entry) => entry.includes("answered"))).toEqual(["whole answered 413 <html>", "broken answered 413 nothing"]);
  });

  it("tells a text that is no message, and an answer without a text", () => {
    send("html");
    xhr(0).answers("<p>Sign in</p>");
    send("ran");
    xhr(1).answers("", 204);
    expect(log).toEqual(["html answered 200 <p>Sign in</p>", "ran posted"]);
  });

  describe("beside the WebSocket", () => {
    const answers = (headers: string, text: string, status = 200) => {
      send("save");
      const last = xhr(FakeXHR.all.length - 1);
      last.answerHeaders += headers;
      last.answers(text, status);
      return log.pop();
    };

    it("tells that the update goes over the WebSocket, and if the action worked", () => {
      expect(answers("", "", 204)).toBe("save posted");
      expect(answers("x-lvt-done: 1\r\n", "", 204)).toBe("save posted worked");
      expect(answers("x-lvt-done: 1\r\nx-lvt-address: /list?tab=2\r\n", "", 204)).toBe("save posted worked /list?tab=2");
    });

    it("tells the place of the update among the messages of the WebSocket, and the new address of the page", () => {
      expect(answers("x-lvt-place: 5001\r\n", reply("save"))).toBe("save answered 200 message at 5001");
      expect(answers("x-lvt-place: 5001\r\nx-lvt-address: /list?tab=2\r\n", reply("save"))).toBe(
        "save answered 200 message /list?tab=2 at 5001"
      );
    });

    it("tells the page that the browser must open, from a header or from the text", () => {
      const text = JSON.stringify({ location: "/orders", done: true });
      expect(answers("x-lvt-location: /orders\r\nx-lvt-done: 1\r\n", text)).toBe("save moved http://localhost/orders worked");
      expect(answers("x-lvt-location: /orders\r\n", "")).toBe("save moved http://localhost/orders");
      expect(answers("", text)).toBe("save moved http://localhost/orders worked");
      expect(answers("x-lvt-location: /orders\r\n", "", 204)).toBe("save moved http://localhost/orders");
      expect(answers("x-lvt-location: /orders\r\n", "broken", 500)).toBe("save answered 500 broken");
      expect(answers("", '{"location":')).toBe('save answered 200 {"location":');
    });

    it("tells each piece of the answer, because the WebSocket can wait for it", () => {
      send("save");
      xhr(0).heads();
      xhr(0).gets(reply("save").slice(0, 10));
      expect(pieces).toBe(1);
      xhr(0).gets(reply("save").slice(10));
      expect(pieces).toBe(2);
    });
  });

  it("tells a redirect to a different page, and not one that answers the action", () => {
    send("html");
    Object.assign(xhr(0), { answerHeaders: "Content-Type: text/html\r\n" }).answers("<p>Sign in</p>", 200, "http://localhost/login");
    send("json");
    xhr(1).answers(JSON.stringify({ tree: { s: ["a"] } }), 200, "http://localhost/other");
    send("same");
    xhr(2).answers(reply("same"), 200, "http://localhost/list/");
    expect(log).toEqual(["html moved http://localhost/login", "json moved http://localhost/other", "same answered 200 message"]);
  });

  it("an address with a part behind # is this page", () => {
    requests.send(
      { url: "/list#row-7", action: "save", files: [], content: () => ({ body: "" }) },
      { progress: () => {}, arrives: () => {}, ended: (end) => log.push(end.how), result: () => {} }
    );
    xhr(0).answers("<p>Saved</p>", 200, "http://localhost/list");
    expect(log).toEqual(["answered"]);
  });

  it("reads an answer in two pieces", () => {
    send("save");
    xhr(0).heads();
    xhr(0).gets(reply("save", true) + "\n{");
    expect(log).toEqual(["save answered 200 message"]);
    xhr(0).gets(reply("save").slice(1) + "\n");
    xhr(0).onload!();
    send("cut");
    xhr(1).heads();
    xhr(1).gets(reply("cut", true) + "\n");
    xhr(1).onerror!();
    expect(log).toEqual(["save answered 200 message", "save result message", "cut answered 200 message", "cut result nothing"]);
  });

  it("frees its place after an error in the code of the page", () => {
    const bad = () => {
      throw new Error("broken");
    };
    const hooks = { progress: bad, arrives: bad, ended: bad, result: () => {} };
    requests.send({ url: "/", action: "a", files: [], content: bad }, hooks);
    for (const action of ["b", "c"]) requests.send({ url: "/", action, files: [], content: () => ({ body: action }) }, hooks);
    xhr(1).sends(40);
    for (const i of [1, 2]) xhr(i).answers(reply("b"));
    send("good");
    expect(xhr(3).body).toBe("good");
    expect(errors).toHaveLength(9); // two more for each answer: a piece, and the end of the text
  });
});
