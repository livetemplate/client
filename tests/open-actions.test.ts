import { OpenActions } from "../state/open-actions";

describe("OpenActions", () => {
  let actions: OpenActions;
  const send = (over: "socket" | "request") => {
    const n = actions.next();
    actions.sent(n, over);
    return n;
  };

  beforeEach(() => {
    actions = new OpenActions();
  });

  it("counts from 1, and an action is open only after it was sent", () => {
    const n = actions.next();
    expect(n).toBe(1);
    expect(actions.isOpen(n)).toBe(false);
    actions.sent(n, "socket");
    expect(actions.isOpen(n)).toBe(true);
    expect(actions.next()).toBe(2);
  });

  it.each(["accepted", "refused", "lost"] as const)("ends an action that was %s", (result) => {
    const n = send("socket");
    expect(actions.end(n, result)).toEqual([{ n, result }]);
    expect(actions.isOpen(n)).toBe(false);
  });

  it("ends nothing for a number that is not open", () => {
    const n = send("socket");
    expect(actions.end(99, "accepted")).toEqual([]);
    expect(actions.isOpen(n)).toBe(true);
    actions.end(n, "accepted");
    expect(actions.end(n, "refused")).toEqual([]);
  });

  it("loses the actions of the socket before the one that has its reply", () => {
    const [first, second, answered, later] = [send("socket"), send("socket"), send("socket"), send("socket")];
    expect(actions.end(answered, "accepted")).toEqual([
      { n: first, result: "lost" },
      { n: second, result: "lost" },
      { n: answered, result: "accepted" },
    ]);
    expect(actions.isOpen(later)).toBe(true);
  });

  it("goes by the sequence of sending, not by the numbers", () => {
    const [early, late] = [actions.next(), actions.next()];
    actions.sent(late, "socket");
    actions.sent(early, "socket");
    expect(actions.end(late, "accepted")).toEqual([{ n: late, result: "accepted" }]);
    expect(actions.end(early, "accepted")).toEqual([{ n: early, result: "accepted" }]);
  });

  it("loses no request when a later request or the socket has an answer", () => {
    const [slow, quick, onSocket] = [send("request"), send("request"), send("socket")];
    expect(actions.end(quick, "accepted")).toEqual([{ n: quick, result: "accepted" }]);
    expect(actions.end(onSocket, "accepted")).toEqual([{ n: onSocket, result: "accepted" }]);
    expect(actions.isOpen(slow)).toBe(true);
  });

  it("loses no action of the socket when a request has its answer", () => {
    const [onSocket, request] = [send("socket"), send("request")];
    expect(actions.end(request, "accepted")).toEqual([{ n: request, result: "accepted" }]);
    expect(actions.isOpen(onSocket)).toBe(true);
  });

  it("loses the actions of a closed socket, and keeps the requests", () => {
    const [one, request, two] = [send("socket"), send("request"), send("socket")];
    expect(actions.socketClosed()).toEqual([
      { n: one, result: "lost" },
      { n: two, result: "lost" },
    ]);
    expect(actions.isOpen(request)).toBe(true);
    expect(actions.next()).toBe(4);
  });

  it("knows no action of a page that went away, and never uses a number again", () => {
    const [request, onSocket] = [send("request"), send("socket")];
    actions.reset();
    expect([actions.isOpen(request), actions.isOpen(onSocket)]).toEqual([false, false]);
    expect(actions.end(request, "accepted")).toEqual([]);
    expect(actions.next()).toBe(3);
  });
});
