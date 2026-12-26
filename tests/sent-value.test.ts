/** Which value of a field a message has, for each type of control and each form of a message. */
import { LiveTemplateClient } from "../livetemplate-client";
import { sentValue } from "../state/sent-value";
import type { Value } from "../state/user-edits";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const options = (...values: string[]) => values.map((v) => `<option value="${v}"></option>`).join("");
const PAGE =
  `<form name="save"><input name="note"><textarea name="area"></textarea><input name="pin" data-lvt-redact="secret">` +
  `<input type="checkbox" name="done"><input type="checkbox" name="tag" value="a"><input type="checkbox" name="tag" value="b">` +
  `<input type="radio" name="color" value="red"><input type="radio" name="color" value="blue">` +
  `<select name="one">${options("x", "y")}</select><select name="many" multiple>${options("x", "y")}</select>` +
  `<input name="twice" id="t1"><input name="twice" id="t2"><button>Save</button></form>`;

describe.each(["a message as JSON", "a multipart message"])("in %s", (kind) => {
  let client: any;
  let wrapper: HTMLElement;
  const find = <T extends HTMLElement>(selector: string) => wrapper.querySelector<T>(selector)!;

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    localStorage.clear();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "sent-value");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    const connecting = client.connect();
    await new Promise((done) => setTimeout(done, 2));
    mockSockets[0].simulateOpen();
    await connecting;
    client.receive(JSON.stringify({ tree: { s: [PAGE] }, meta: { success: true, errors: {} } }));
  });
  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
  });

  function data(): Record<string, unknown> {
    const form = find<HTMLFormElement>("form");
    if (kind === "a multipart message") client.sendHTTPMultipart(form, "save", new FormData(form));
    else form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    return client.actions.get(1).data;
  }

  const choose = (selector: string, ...values: string[]) => {
    for (const option of Array.from(find<HTMLSelectElement>(selector).options)) option.selected = values.includes(option.value);
  };
  const JSON_HAS_THE_LAST = kind === "a message as JSON" ? ["y"] : ["x", "y"];

  it.each<[string, string, Value, () => void, Value?]>([
    ["a text", "[name=note]", "a", () => (find<HTMLInputElement>("[name=note]").value = "a")],
    ["an empty text", "[name=area]", "", () => {}],
    ["a private text", "[name=pin]", "1234", () => (find<HTMLInputElement>("[name=pin]").value = "1234")],
    ["a tick", "[name=done]", true, () => (find<HTMLInputElement>("[name=done]").checked = true)],
    ["no tick", "[name=done]", false, () => {}],
    ["a tick of a group", "[value=a]", true, () => (find<HTMLInputElement>("[value=a]").checked = true)],
    ["no tick beside a tick of its group", "[value=b]", false, () => (find<HTMLInputElement>("[value=a]").checked = true)],
    ["a radio group", "[name=color]", "blue", () => (find<HTMLInputElement>("[value=blue]").checked = true)],
    ["a radio group without a choice", "[name=color]", null, () => {}],
    ["a select", "[name=one]", "y", () => choose("[name=one]", "y")],
    ["a select without a choice", "[name=one]", null, () => (find<HTMLSelectElement>("[name=one]").selectedIndex = -1)],
    ["a select with multiple and one choice", "[name=many]", ["x"], () => choose("[name=many]", "x")],
    ["a select with multiple and no choice", "[name=many]", [], () => {}],
    // A message as JSON has only the last choice, so this edit does not count as sent.
    ["a select with multiple and two choices", "[name=many]", ["x", "y"], () => choose("[name=many]", "x", "y"), JSON_HAS_THE_LAST],
    ["the last of two fields with one name", "#t2", "b", () => (find<HTMLInputElement>("#t2").value = "b")],
  ])("%s", (_, selector, shown, change, sent = shown) => {
    change();
    expect(sentValue(find<HTMLInputElement>(selector), data(), shown, true)).toEqual(sent);
  });

  it("the first of two fields with one name counts as sent only if the message has its text", () => {
    find<HTMLInputElement>("#t1").value = "a";
    find<HTMLInputElement>("#t2").value = "b";
    expect(sentValue(find<HTMLInputElement>("#t1"), data(), "a", true)).toBe(kind === "a message as JSON" ? "b" : "a");
  });
});

it("a message that is not of the whole form says nothing about a name that it does not have", () => {
  document.body.innerHTML = PAGE;
  const values = Array.from(document.querySelectorAll("input, select, textarea"), (control) =>
    sentValue(control as HTMLInputElement, { id: 7 }, "", false)
  );
  expect(new Set(values)).toEqual(new Set([undefined]));
});

it("a form without a text field, for example a disabled one, says nothing about it", () => {
  document.body.innerHTML = PAGE;
  expect(sentValue(document.querySelector<HTMLInputElement>("[name=note]")!, {}, "", true)).toBeUndefined();
});

it("a field of a private form counts as sent, because the server knows only that there is a value", () => {
  document.body.innerHTML = PAGE;
  document.querySelector("form")!.setAttribute("data-lvt-redact", "");
  const sent = { note: { redacted: true, field: "note" } };
  expect(sentValue(document.querySelector<HTMLInputElement>("[name=note]")!, sent, "a", true)).toBe("a");
});
