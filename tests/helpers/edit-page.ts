import { LiveTemplateClient } from "../../livetemplate-client";
import { HELD_WHILE_PART_TYPED, type Value } from "../../state/user-edits";
import type { Answer, EditPage, Values } from "./edit-world";
import { installFetchStub, installMockWebSocket, mockSockets } from "./mock-connect";

const COLORS = ["red", "blue"];
const TAGS = ["x", "y", "z"];

/** The template: the HTML around the actions, and what each action writes. */
const S = [
  `<p>`, `</p><form name="save" lvt-form:preserve><input name="note" value="`, `"><textarea name="title">`,
  `</textarea><input type="date" name="day" value="`, `" min="`, `"><input type="checkbox" name="done" `,
  `>${COLORS[0]}<input type="radio" name="color" value="${COLORS[0]}" `, `><input type="radio" name="color" value="${COLORS[1]}" `,
  `><select multiple name="tags"><option `, `>${TAGS[0]}</option><option `, `>${TAGS[1]}</option><option `, `>${TAGS[2]}</option></select>`,
  `</form><button name="other">Other</button>`,
];
const slots = (v: Values, min: string, text: string): string[] => {
  const when = (is: boolean, mark: string) => (is ? mark : "");
  return [
    text, v.note as string, v.title as string, v.day as string, min, when(v.done as boolean, "checked"),
    ...COLORS.map((c) => when(v.color === c, "checked")),
    ...TAGS.map((t) => when(((v.tags ?? []) as string[]).includes(t), "selected")), "",
  ];
};

/** The real client, a page with a real form, and a server that sends what EditWorld tells it. */
export class ClientPage implements EditPage {
  readonly wrapper = document.createElement("div");
  readonly client: any;
  private readonly server: Values;
  private shown: string[] = [];
  private min = 2000;
  private messages = 0;
  private fails = false;
  private readonly parts = new Map<string, { text: string; attributes: string }>();

  private constructor(first: Values, private readonly html: string[]) {
    this.server = { ...first };
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    this.wrapper.setAttribute("data-lvt-id", "edit-page");
    this.wrapper.innerHTML = html.map((s, i) => s + (i < html.length - 1 ? slots(first, "2000-01-01", "0")[i] : "")).join("");
    document.body.replaceChildren(this.wrapper);
    this.client = new LiveTemplateClient({ logLevel: "silent" } as any);
    this.client.heartbeatMs = 0;
    for (const el of this.wrapper.querySelectorAll("input,textarea,select")) el.setAttribute("lvt-debounce", "3600000");
    const { update } = this.client.fields;
    this.client.fields.update = (live: Element, to: Element, write: () => void) => {
      if (this.fails && (live as HTMLInputElement).name === "day") throw new Error("on purpose");
      return update.call(this.client.fields, live, to, write);
    };
  }

  /** Without `preserve`, a successful submit empties the form. */
  static async open(first: Values, preserve = true): Promise<ClientPage> {
    const page = new ClientPage(first, preserve ? S : S.map((s) => s.replace(" lvt-form:preserve", "")));
    const connecting = page.client.connect();
    await new Promise((done) => setTimeout(done));
    mockSockets[0].simulateOpen();
    await connecting;
    page.receive({ from: "connect", t: 0, seq: 0, values: { ...first }, reset: [] }, false);
    return page;
  }

  destroy(): void {
    this.client.disconnect();
  }

  private field<T extends HTMLElement = HTMLInputElement>(name: string): T {
    return this.wrapper.querySelector<T>(`[name="${name}"]`)!;
  }

  private send(el: Element, type: string): void {
    el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  private focus(el: HTMLElement): void {
    if (document.activeElement !== el) el.focus();
  }

  type(name: string, value: Value, part = ""): void {
    if (name === "color") {
      this.wrapper.querySelector<HTMLInputElement>(`[value="${value}"]`)!.click();
    } else if (name === "done") {
      this.field(name).click();
    } else if (name === "tags") {
      const select = this.field<HTMLSelectElement>(name);
      for (const option of select.options) option.selected = (value as string[]).includes(option.value);
      this.send(select, "input");
      this.send(select, "change");
    } else {
      this.write(name, value as string, part);
      this.send(this.field(name), part ? "keyup" : "input"); // Chrome sends no input event for a part
    }
  }

  private write(name: string, value: string, part = ""): void {
    const el = this.field(name);
    this.parts.delete(name);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    if (!part) return;
    // As in Chrome: a write of the value or of one of these attributes removes the part.
    this.parts.set(name, { text: part, attributes: this.held(name) });
    Object.defineProperty(el, "validity", { configurable: true, get: () => ({ badInput: this.partOf(name) !== "" }) });
    Object.defineProperty(el, "value", {
      configurable: true,
      get: () => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.get!.call(el),
      set: (v) => this.write(name, v),
    });
  }

  private held(name: string): string {
    return HELD_WHILE_PART_TYPED.map((attr) => this.field(name).getAttribute(attr)).join();
  }

  private partOf(name: string): string {
    const part = this.parts.get(name);
    return part && part.attributes === this.held(name) ? part.text : "";
  }

  compose(name: string, value: string): void {
    const el = this.field(name);
    if (!el.dataset.composing) this.send(el, "compositionstart");
    el.dataset.composing = "1";
    this.write(name, value);
    this.send(el, "input");
  }

  endComposition(name: string): void {
    delete this.field(name).dataset.composing;
    this.send(this.field(name), "compositionend");
  }

  enter(name: string | undefined): void {
    if (name === undefined) (document.activeElement as HTMLElement).blur();
    else this.focus(this.field(name));
  }

  act(by: "automatic" | "click" | "submit", names: string[], box?: string): number {
    const { client } = this;
    if (by === "automatic") {
      const { waiting } = client.changeAutoWirer;
      for (const [el, { send, timer }] of waiting) {
        if (el.name !== names[0]) continue;
        clearTimeout(timer);
        waiting.delete(el);
        send();
        return client.actions.newest;
      }
      const el = this.field(names[0]);
      const data = { [names[0]]: el.type === "checkbox" ? el.checked : this.shows(names[0]).value };
      client.passOn({ action: "change", data }, { automatic: true });
    } else if (by === "submit") {
      this.field("save").dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    } else if (!box) {
      this.field("other").click();
    }
    return client.actions.newest;
  }

  close(): void {
    mockSockets[mockSockets.length - 1].close();
  }

  connect(): void {
    // As performVisibilityReconnect does, but without its wait for the server.
    this.client.repair.reconnect();
    this.client.resetSessionState();
    this.client.webSocketManager.transport.connect();
    mockSockets[mockSockets.length - 1].simulateOpen();
  }

  receive({ from, values, reset, result, min }: Answer, fails: boolean): void {
    Object.assign(this.server, values);
    if (min) this.min++;
    const now = slots(this.server, `${this.min}-01-01`, String(++this.messages));
    const isWhole = from === "connect" || from === "full";
    const tree: Record<string, unknown> = isWhole ? { s: this.html } : {};
    now.forEach((slot, i) => (isWhole || slot !== this.shown[i]) && (tree[i] = slot));
    this.shown = now;
    const meta = { success: result !== "refused", errors: {}, action: from === "full" ? "__full__" : undefined, capabilities: from === "connect" ? ["change"] : undefined };
    const message = {
      tree,
      meta: isWhole || result ? meta : undefined,
      answers: typeof from === "number" ? from : undefined,
      reset: reset.length ? reset : undefined,
    };
    this.fails = fails;
    this.client.receive(JSON.stringify(message));
    this.fails = false;
  }

  shows(name: string): { value: Value; part: string } {
    if (name === "color") {
      return { value: this.wrapper.querySelector<HTMLInputElement>("[name=color]:checked")?.value ?? null, part: "" };
    }
    const el = this.field(name);
    if (name === "done") return { value: el.checked, part: "" };
    if (name === "tags") return { value: Array.from(this.field<HTMLSelectElement>(name).selectedOptions, (o) => o.value), part: "" };
    return { value: el.value, part: this.partOf(name) };
  }
}
