import { LiveTemplateClient } from "../../livetemplate-client";
import { HELD_WHILE_PART_TYPED, type Value } from "../../state/user-edits";
import { setOrigin } from "../../state/origins";
import { Line } from "../../events/line";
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

/** The saves only go out when a test says so: each one waits for a pause that does not come. */
let line: any;
const add = Line.prototype.add;
Line.prototype.add = function (this: Line, held, wait) {
  line = this;
  return add.call(this, held, held.act.automatic ? 3600000 : wait);
};
export const waitingSaves = (): { held: { act: { field?: Element } } }[] => line?.line ?? [];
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
  private again: string[] = [];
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
    const { update } = this.client.user;
    this.client.user.update = (live: Element, to: Element, write: () => void) => {
      if (this.fails && (live as HTMLInputElement).name === "day") throw new Error("on purpose");
      return update.call(this.client.user, live, to, write);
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
    this.send(name === undefined ? document.body : this.field(name), "pointerdown");
    if (name === undefined) (document.activeElement as HTMLElement).blur();
    else this.focus(this.field(name));
  }

  act(by: "automatic" | "click" | "submit", names: string[], box?: string): number {
    const { client } = this;
    if (by !== "automatic") this.send(document.body, "pointerdown");
    if (by === "automatic") {
      const save = waitingSaves().find(({ held }) => {
        const field = held.act.field as HTMLInputElement | undefined;
        return field?.name === names[0] && !(field.type === "radio" && !field.checked); // that one sends nothing
      });
      if (save) {
        line.isDue(save);
        return client.actions.newest;
      }
      const { value } = this.shows(names[0]);
      const data = { [names[0]]: Array.isArray(value) ? (value[0] ?? "") : value };
      const message = { action: "change", data };
      setOrigin(message, this.field(names[0]), "change");
      client.passOn(message, { automatic: true });
    } else if (by === "submit") {
      // The client sends a save that waits before the submit, if the form leaves out the field, as a
      // select without a choice. The world knows one action for each submit.
      line?.remove(() => true);
      this.field("save").dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    } else if (!box) {
      this.field("other").click();
    }
    return client.actions.newest;
  }

  timeIsOver(name: string): void {
    this.client.events.forget(this.field(name));
  }

  close(): void {
    // The world has no model of the flush at a break (M5e decision 10): here the saves still wait, as
    // the world says. events.test.ts and client-duties.test.ts have the flush.
    line?.remove(() => true);
    mockSockets[mockSockets.length - 1].close();
  }

  connect(): void {
    // As performVisibilityReconnect does, but without its wait for the server.
    this.client.repair.reconnect();
    this.client.resetSessionState();
    this.client.webSocketManager.transport.connect();
    mockSockets[mockSockets.length - 1].simulateOpen();
  }

  receive({ from, values, reset, read, result, min }: Answer, fails: boolean): void {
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
      read,
    };
    this.fails = fails;
    const socket = mockSockets[mockSockets.length - 1];
    const { length } = socket.sent;
    this.client.receive(JSON.stringify(message));
    this.fails = false;
    const out = socket.sent.slice(length).map((m: string) => JSON.parse(m));
    this.again = out.filter((m: any) => m.action === "change").flatMap((m: any) => Object.keys(m.data));
  }

  sentAgain(): string[] {
    return this.again.splice(0);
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
