/**
 * `lvt-el:reset` on an event of a form: what the user typed after the send stays, as it does
 * after the reset of a successful form. Without this the reset took it away.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

describe("lvt-el:reset after an action", () => {
  let client: any;
  let wrapper: HTMLElement;

  const tick = () => new Promise((done) => setTimeout(done, 2));
  const $ = (css: string) => wrapper.querySelector<HTMLInputElement>(css)!;
  const socket = () => mockSockets[mockSockets.length - 1];
  const type = (css: string, text: string) => {
    $(css).value = text;
    $(css).dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = () => wrapper.querySelector<HTMLFormElement>('form[name="add"]')!.requestSubmit();
  const answer = (success: boolean) => {
    const { n } = JSON.parse(socket().sent[socket().sent.length - 1]);
    client.receive(JSON.stringify({ tree: {}, meta: { action: "add", success, errors: {} }, n }));
  };
  const show = async (form: string) => {
    client.receive(JSON.stringify({ tree: { s: [form] }, meta: { success: true, errors: {} } }));
    await tick();
  };

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "reset-after-send");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    const connecting = client.connect();
    await tick();
    socket().simulateOpen();
    await connecting;
  });

  afterEach(() => client.disconnect());

  const FIELDS = '<input name="title"><input name="note"><button>Add</button>';

  it.each([
    ["success", true, ""],
    ["done", true, ""],
    ["error", false, ""],
    ["success", true, " lvt-form:preserve"],
  ])("keeps what the user typed after the send, on %s%#", async (on, success, more) => {
    await show(`<form name="add" lvt-el:reset:on:${on}${more}>${FIELDS}</form>`);
    type('[name="title"]', "milk");
    type('[name="note"]', "two");
    submit();
    type('[name="title"]', "bread");
    answer(success);
    expect($('[name="title"]').value).toBe("bread");
    expect($('[name="note"]').value).toBe("");
  });

  it("keeps the text that the user typed after the send in a form beside it", async () => {
    await show(
      `<form name="add">${FIELDS}</form><form lvt-el:reset:on:add:success><input name="other"><input name="old"></form>`
    );
    type('[name="old"]', "before");
    submit();
    type('[name="other"]', "after");
    answer(true);
    expect($('[name="other"]').value).toBe("after");
    expect($('[name="old"]').value).toBe("");
  });

  it("removes a text that the user typed before the send, also in the next action", async () => {
    await show(`<form name="add" lvt-el:reset:on:success>${FIELDS}</form>`);
    submit();
    type('[name="title"]', "bread");
    answer(true);
    submit();
    answer(true);
    expect($('[name="title"]').value).toBe("");
  });
});
