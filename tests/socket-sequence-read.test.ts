import { LiveTemplateClient } from "../livetemplate-client";
import { SocketSequence } from "../state/socket-sequence";

describe("an answer with the read fields, while a different request is open", () => {
  const meta = { success: true, errors: {} };
  const rule = { rule: "o1", at: "Page", applied: true, because: "" };

  it("is applied at once, if it changes other places", () => {
    const client = { act: jest.fn(), useResult: jest.fn(), lost: jest.fn(), askForFullPage: jest.fn() };
    const sequence = new SocketSequence(client);
    sequence.start(10);
    sequence.request(1);
    sequence.arrive({ kind: "result", answers: 1, meta, changes: ["0"] } as any);
    const later = { kind: "page" as const, rule, update: { tree: { 1: "new" }, meta, answers: 2, read: ["title"] } };
    sequence.arrive(later as any);

    expect(client.act).toHaveBeenCalledWith(later);
    sequence.end();
  });
});

describe("a late answer, of which only the result counts", () => {
  it("keeps the read fields", () => {
    const client = new LiveTemplateClient() as any;
    const act = jest.spyOn(client, "act").mockImplementation(() => {});
    client.actions.waits = () => true;
    const meta = { success: true, errors: {} };
    client.useResult({ kind: "page", update: { tree: { 0: "old" }, meta, answers: 1, reset: ["a"], read: ["b"] } });

    expect(act).toHaveBeenCalledWith({ kind: "page", update: { tree: {}, meta, answers: 1, reset: ["a"], read: ["b"] } }, { overSocket: true });
  });
});
