import { OpenActions, type ActionEnd, type ActionResult, type OpenAction } from "../state/open-actions";

describe("OpenActions", () => {
  let actions: OpenActions;
  let ends: ActionEnd[];
  const sent = (n: number, over: OpenAction["over"], action?: string) => actions.sent({ n, over, action, data: {} });
  const send = (over: OpenAction["over"], action?: string) => {
    const n = actions.next();
    sent(n, over, action);
    return n;
  };
  /** The ends since the last look. */
  const ended = () => ends.splice(0).map(({ n, result }) => ({ n, result }));
  const end = (n: number, result: ActionResult) => {
    actions.end(n, result);
    return ended();
  };

  beforeEach(() => {
    ends = [];
    actions = new OpenActions((e) => {
      expect(actions.isOpen(e.n)).toBe(false);
      ends.push(e);
    });
  });

  it("counts from 1, and an action is open only after it was sent", () => {
    const n = actions.next();
    expect([n, actions.newest]).toEqual([1, 1]);
    expect(actions.isOpen(n)).toBe(false);
    sent(n, "socket");
    expect(actions.isOpen(n)).toBe(true);
    expect(actions.next()).toBe(2);
  });

  it.each(["accepted", "refused", "lost"] as const)("ends an action that was %s", (result) => {
    const n = send("socket");
    expect(end(n, result)).toEqual([{ n, result }]);
    expect(actions.isOpen(n)).toBe(false);
  });

  it("ends nothing for a number that is not open", () => {
    const n = send("socket");
    expect(end(99, "accepted")).toEqual([]);
    expect(actions.isOpen(n)).toBe(true);
    end(n, "accepted");
    expect(end(n, "refused")).toEqual([]);
  });

  it("loses the actions of the socket before the one that has its reply", () => {
    const [first, second, answered, later] = [send("socket"), send("socket"), send("socket"), send("socket")];
    expect(end(answered, "accepted")).toEqual([
      { n: first, result: "lost" },
      { n: second, result: "lost" },
      { n: answered, result: "accepted" },
    ]);
    expect(actions.isOpen(later)).toBe(true);
  });

  it("goes by the sequence of sending, not by the numbers", () => {
    const [early, late] = [actions.next(), actions.next()];
    sent(late, "socket");
    sent(early, "socket");
    expect(end(late, "accepted")).toEqual([{ n: late, result: "accepted" }]);
    expect(end(early, "accepted")).toEqual([{ n: early, result: "accepted" }]);
  });

  it("loses no request when a later request or the socket has an answer", () => {
    const [slow, quick, onSocket] = [send("request"), send("request"), send("socket")];
    expect(end(quick, "accepted")).toEqual([{ n: quick, result: "accepted" }]);
    expect(end(onSocket, "accepted")).toEqual([{ n: onSocket, result: "accepted" }]);
    expect(actions.isOpen(slow)).toBe(true);
  });

  it("loses no action of the socket when a request has its answer", () => {
    const [onSocket, request] = [send("socket"), send("request")];
    expect(end(request, "accepted")).toEqual([{ n: request, result: "accepted" }]);
    expect(actions.isOpen(onSocket)).toBe(true);
  });

  it("loses the actions of a closed socket, and keeps the requests", () => {
    const [one, request, two] = [send("socket"), send("request"), send("socket")];
    actions.socketClosed();
    expect(ended()).toEqual([
      { n: one, result: "lost" },
      { n: two, result: "lost" },
    ]);
    expect(actions.isOpen(request)).toBe(true);
    expect(actions.next()).toBe(4);
  });

  it("knows no action of a page that went away, and never uses a number again", () => {
    const [request, onSocket] = [send("request"), send("socket")];
    actions.reset();
    expect(ends).toEqual([]);
    expect([actions.isOpen(request), actions.isOpen(onSocket)]).toEqual([false, false]);
    expect(end(request, "accepted")).toEqual([]);
    expect(actions.next()).toBe(3);
  });

  it("gives each end with all that is known about the action", () => {
    const element = document.createElement("form");
    const action: OpenAction = { n: actions.next(), action: "save", over: "socket", submission: 4, element, data: { note: "a" } };
    actions.sent(action);
    const last = send("socket", "other");
    expect(actions.get(action.n)).toBe(action);
    expect(actions.ending(last, "refused")).toEqual([
      { ...action, result: "lost" },
      { n: last, action: "other", over: "socket", data: {}, result: "refused" },
    ]);
    expect(actions.isOpen(action.n)).toBe(true);
    actions.end(last, "refused");
    expect(ends[0]).toEqual({ ...action, result: "lost" });
    expect(ends[0].element).toBe(element);
  });

  it("has all ends done before it tells the first one", () => {
    const [one, two] = [send("socket"), send("socket")];
    const open: boolean[] = [];
    (actions as any).onEnd = () => open.push(actions.isOpen(one), actions.isOpen(two));
    actions.end(two, "accepted");
    expect(open).toEqual([false, false, false, false]);
  });

  describe("without the number, from an older core", () => {
    const answer = (name?: string) => actions.answer(undefined, name)?.action.n;

    it("a reply answers the oldest action of the socket with its name", () => {
      const [first, other, second] = [send("socket", "save"), send("socket", "read"), send("socket", "save")];
      send("request", "post");
      expect([answer("save"), answer("save"), answer("save")]).toEqual([first, second, undefined]);
      expect([answer("read"), answer("post"), answer("no"), answer()]).toEqual([other, undefined, undefined, undefined]);
      expect(actions.hasNumbers).toBe(false);
    });

    it("the next socket or page can be of an older core again", () => {
      for (const goAway of [() => actions.socketClosed(), () => actions.reset()]) {
        actions.answer(send("socket"), undefined);
        expect(actions.hasNumbers).toBe(true);
        goAway();
        expect(actions.hasNumbers).toBe(false);
      }
    });

    it("the first number of a socket shows a newer core", () => {
      const [request, onSocket] = [send("request"), send("socket")];
      actions.answer(request, undefined);
      expect(actions.hasNumbers).toBe(false);
      actions.answer(onSocket, undefined);
      expect(actions.hasNumbers).toBe(true);
    });
  });

  it("loses no action whose reply arrived and waits", () => {
    const [answered, silent] = [send("socket"), send("socket")];
    actions.answer(answered, undefined);
    actions.socketClosed();
    expect(ended()).toEqual([{ n: silent, result: "lost" }]);
    expect(end(answered, "accepted")).toEqual([{ n: answered, result: "accepted" }]);
  });

  it("an answer is late after the answer to a request that went out later", () => {
    const [slow, onSocket, quick, later] = [send("request"), send("socket"), send("request"), send("request")];
    expect(actions.answer(quick, undefined)!.late).toBe(false);
    expect(actions.hasOvertaken).toBe(true);
    actions.answer(onSocket, undefined);
    expect(actions.answer(later, undefined)!.late).toBe(false);
    expect(actions.answer(slow, undefined, 7)!.late).toBe(true);
    expect(actions.hasOvertaken).toBe(false);
  });

  it("with the end of an upload, an answer is late after one that core made later", () => {
    const upload = () => {
      const n = actions.next();
      actions.sent({ n, over: "request", upload: true, data: {} });
      return n;
    };
    const [slow, quick] = [upload(), send("request")];
    expect(actions.answer(quick, undefined, 5)!.late).toBe(false);
    expect(actions.hasOvertaken).toBe(true);
    expect(actions.answer(slow, undefined, 6)!.late).toBe(false);

    const [first, second, next] = [send("request"), upload(), send("request")];
    expect(actions.answer(first, undefined, 9)!.late).toBe(false);
    expect(actions.answer(second, undefined, 8)!.late).toBe(true);
    expect(actions.answer(next, undefined, 10)!.late).toBe(false);

    const [file, form] = [upload(), send("request")];
    actions.answer(form, undefined);
    expect(actions.answer(file, undefined)!.late).toBe(false);
  });

  it("an answer is late if core made it before one that the page shows, and only the full page is right", () => {
    const [first, second] = [send("request"), send("request")]; // the network gives core the second one first
    expect(actions.answer(first, undefined, 5)!.late).toBe(false);
    const late = actions.answer(second, undefined, 4)!;
    expect([late.late, late.needsPage]).toEqual([true, true]);
  });

  it("the clock of a different server makes no answer late", () => {
    expect(actions.answer(send("request"), undefined, 9)!.late).toBe(false);
    expect(actions.answer(send("request"), undefined, 2)!.late).toBe(false);
  });

  it("is never late if the answer to a request comes over the socket", () => {
    const [form, upload] = [send("request"), actions.next()];
    actions.sent({ n: upload, over: "request", data: {}, upload: true });
    actions.answer(upload, undefined, 9);
    expect(actions.answer(form, undefined, undefined, true)!.late).toBe(false);
  });

  describe("a posted action, whose answer comes over the socket", () => {
    it("ends with no reply to a different action, and ends none", () => {
      const [before, posted, after] = [send("socket"), send("request"), send("socket")];
      actions.answerOnSocket(posted, true, true);
      expect(end(after, "accepted")).toEqual([{ n: before, result: "lost" }, { n: after, result: "accepted" }]);
      const later = send("socket");
      actions.answer(posted, undefined, undefined, true);
      expect(end(posted, "refused")).toEqual([{ n: posted, result: "refused" }]);
      expect(actions.isOpen(later)).toBe(true);
    });

    it.each([[true, "accepted"], [false, "lost"]])("ends with a closed socket, worked %s", (worked, result) => {
      const [open, closed] = [send("request"), send("request")];
      actions.answerOnSocket(open, worked, true);
      expect(ends).toEqual([]);
      actions.socketClosed();
      actions.answerOnSocket(closed, worked, false);
      expect(ended()).toEqual([{ n: open, result }, { n: closed, result }]);
    });

    it("does not change after its answer", () => {
      const posted = send("request");
      actions.answer(posted, undefined, undefined, true);
      actions.answerOnSocket(posted, true, false);
      expect(ends).toEqual([]);
      expect(actions.get(posted)!.over).toBe("request");
    });
  });

  it("forgets an action of the queue, and only of the queue", () => {
    const [queued, onSocket] = [send("queue"), send("socket")];
    actions.socketClosed();
    expect(ended()).toEqual([{ n: onSocket, result: "lost" }]);
    actions.forget(queued);
    expect(actions.isOpen(queued)).toBe(false);
    sent(queued, "socket");
    actions.forget(queued);
    expect(actions.isOpen(queued)).toBe(true);
    expect(ends).toEqual([]);
  });

  it("an action from the queue goes to the end of the sequence", () => {
    const queued = send("queue");
    const extra = send("socket");
    sent(queued, "socket");
    expect(end(extra, "accepted")).toEqual([{ n: extra, result: "accepted" }]);
    expect(actions.isOpen(queued)).toBe(true);
  });

  it("says when each save has its answer, or after some time", async () => {
    jest.useFakeTimers();
    try {
      const save = (over: OpenAction["over"]) => (actions.sent({ n: actions.next(), over, data: {}, automatic: true }), actions.newest);
      const done: string[] = [];
      const wait = (name: string) => actions.saved(1000)?.then(() => done.push(name));
      send("socket");
      expect(wait("a click")).toBeUndefined();
      const [first, second] = [save("request"), save("request")];
      wait("both");
      actions.answer(first, undefined);
      await Promise.resolve();
      expect(done).toEqual([]);
      actions.end(second, "lost");
      await Promise.resolve();
      expect(done).toEqual(["both"]);
      expect(actions.saved(1000)).toBeUndefined();
      save("request");
      wait("no answer");
      await jest.advanceTimersByTimeAsync(999);
      expect(done).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(done).toEqual(["both", "no answer"]);
      wait("the page ends");
      actions.reset();
      await Promise.resolve();
      expect(done).toHaveLength(3);
    } finally {
      jest.useRealTimers();
    }
  });
});
