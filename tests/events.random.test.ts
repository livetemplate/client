import { attachEvents, type Act } from "../events/attach";
import { choose, click, composing, leave, press, type } from "./helpers/user";

const RUNS = Number(process.env.EVENTS_RUNS ?? 1000);
/** The number of the first sequence, so that a long run can go in parts. */
const FROM = Number(process.env.EVENTS_FROM ?? 0);

const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector<T>(selector)!;
const wait = (ms: number) => jest.advanceTimersByTime(ms);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

/**
 * Random users. The page has one of each kind of element, and shows one of three records. This
 * table says by hand which action each act has, so it does not use the code under test.
 */
const html = `
  <i lvt-on:window:keydown="close" lvt-key="Escape"></i>
  <ul><li lvt-on:click="open">
    <b id="text">x</b>
    <label id="label">Done <input type="checkbox" id="box" lvt-on:change="toggle"></label>
    <label id="own" lvt-on:click="mark">Mark <input type="checkbox"></label>
    <select id="level" lvt-on:change="level"><option>1<option>2</select>
    <input type="radio" id="on" checked lvt-on:change="pick">
    <span lvt-on:click=""><i id="quiet">x</i></span>
    <form id="remove"><button name="delete">x</button></form>
  </li></ul>
  <form id="edit" name="save">
    <button id="preview" lvt-on:click="preview">p</button><button id="save">s</button>
    <input type="hidden" name="id">
    <input name="title" lvt-on:change="rename" lvt-on:keydown="look">
    <textarea name="body" lvt-on:input="draft" lvt-mod:debounce="150"></textarea>
  </form>
  <form lvt-form:no-intercept><button id="out" lvt-on:click="bye">o</button></form>
  <b id="talk" tabindex="0" lvt-on:keydown="start" lvt-on:keyup="stop" lvt-key=" ">t</b>
  <div lvt-on:keyup="mute" lvt-key="m"><b id="mic" tabindex="0" lvt-on:keydown="speak" lvt-key="m">m</b></div>
  <div lvt-on:keydown="next" lvt-key="Enter"><form><input type="checkbox" id="option"></form></div>
  <p lvt-on:input="seen"><input name="memo"></p>
  <input name="note">
  <input name="size" lvt-on:input="size" lvt-mod:throttle="100">
  <input name="tag" lvt-on:input="tag" lvt-on:keydown="add" lvt-key="Enter">
  <ol>${["a", "b"].map((id) => `<li data-key="row-${id}" lvt-on:click="look"><form name="done" class="row"><input type="hidden" name="of" value="${id}"><button>x</button></form>
    <form lvt-on:input="cell" lvt-mod:debounce="100"><input type="hidden" name="of" value="${id}"><input class="cell"></form></li>`).join("")}</ol>`;
const FIELDS = ["title", "body", "note", "memo", "size", "tag"];
const field = (name: string) => $<HTMLInputElement>(`[name=${name}]`);

function random(seed: number): (n: number) => number {
  let state = seed + 1;
  return (n) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
}

it(`${RUNS} sequences: one act has one action, and no text goes away or into a different record`, () => {
  let record = 1;
  /** What the server has, for each record and field. */
  let stored: Record<string, string> = {};
  let typed: Record<string, string> = {};
  let got: Act[] = [];
  /** An error in send only goes to the console. */
  let wrong = "";

  /** An update shows a record in the same elements. */
  const show = (next: number) => {
    // This field saves only when the user leaves it. The page must keep such a text, and not this code.
    if (document.activeElement === field("title") && next !== record) delete typed[`${record} title`];
    /** The client keeps a text that did not go out, if the record is the same (M4b). */
    const isKept = (name: string) => next === record && typed[`${record} ${name}`] !== undefined && typed[`${record} ${name}`] !== stored[`${record} ${name}`];
    record = next;
    document.querySelectorAll("ul li, input:not([type], .cell), textarea").forEach((el) => {
      el.setAttribute("data-id", `${record}`);
      el.setAttribute("data-key", `${record}`);
    });
    field("id").value = `${record}`;
    for (const name of FIELDS.filter((name) => !isKept(name))) field(name).value = stored[`${record} ${name}`] ?? `${record} ${name} empty`;
  };
  /** The texts of the fields before an update, and all that this page sent. */
  let before = new Map<Element, string>();
  let texts = new Set<string>();
  const isOther = (el: Element) => {
    const { value } = el as HTMLInputElement;
    return (before.get(el) !== value && !texts.has(value)) || undefined;
  };
  const shown = (next: number) => {
    before = new Map(FIELDS.map((name) => [field(name), field(name).value]));
    events.update(() => show(next));
  };
  const receive = (act: Act) => {
    got.push(act);
    const rowOf = act.element.closest("ol li")?.getAttribute("data-key") ?? "";
    if (rowOf && act.data.of !== rowOf.slice(4)) wrong = `${act.action} of ${rowOf} has ${act.data.of}`;
    for (const name of FIELDS) {
      const value = act.data[name] as string | undefined;
      if (value === undefined) continue;
      const [of, kind] = value.split(" ");
      if (kind !== name || (act.data.id ?? of) !== of) {
        wrong = `${act.action} has ${value} for ${act.data.id}`;
      }
      stored[`${of} ${name}`] = value;
      texts.add(value);
    }
    if (act.action === "open") shown((record % 3) + 1);
  };
  /** The user sends the form as it is, so what it shows is the last text. */
  const save = (act: () => void) => {
    for (const name of ["title", "body"]) typed[`${record} ${name}`] = field(name).value;
    act();
    return ["save"];
  };
  document.body.innerHTML = `<main>${html}</main>`;
  const end = new AbortController();
  let posts = 0; // the forms that the browser gets
  const browser = (e: Event) => {
    if (!e.defaultPrevented) posts++;
    e.preventDefault(); // jsdom cannot load a page
  };
  window.addEventListener("submit", browser, { signal: end.signal });
  const events = attachEvents($("main"), { send: receive, hasChange: () => true, isOther, signal: end.signal });

  for (let seed = FROM; seed < FROM + RUNS; seed++) {
    const pick = random(seed);
    stored = {};
    typed = {};
    texts = new Set();
    show(1);
    let count = 0;
    const steps: (() => string[])[] = [
      () => (click($("#text")), ["open"]),
      () => (click($("#label")), ["toggle"]),
      () => (click($("#box")), ["toggle"]),
      () => (press($("#box"), " "), ["toggle"]),
      () => (click($("#own")), ["mark"]),
      () => (choose($("#level"), "2"), ["level"]),
      () => (click($("#remove button")), ["delete"]),
      () => (press($("#remove button"), "Enter", { times: 1 + pick(3) }), ["delete"]),
      () => save(() => click($("#save"))),
      () => (click($("#preview")), ["preview"]),
      () => (press($("#preview"), " "), ["preview"]),
      () => (click($("#on")), wait(0), ["open"]),
      () => (click($("#quiet")), []),
      () => (press($("#mic"), "m", { times: 2 }), ["speak", "speak", "mute"]),
      () => (press($("#option"), "Enter", { times: 1 + pick(3) }), wait(0), ["next"]),
      () => (click($("#out")), ["bye"]),
      () => (press($("#out"), "Enter"), ["bye"]),
      () => (press($("#talk"), " ", { times: 2 }), ["start", "start", "stop"]),
      () => save(() => press(field("title"), "Enter", { times: 1 + pick(3) })),
      () => (press(field("title"), "Enter", composing), []),
      () => (press(field("tag"), "Enter"), ["add"]),
      () => (press(field(FIELDS[pick(FIELDS.length)]), "Escape"), ["close"]),
      () => (press(field(FIELDS[pick(FIELDS.length)]), "a"), []),
      () => (click(document.querySelectorAll(".row button")[pick(2)]), ["done"]),
      () => (type(document.querySelectorAll(".cell")[pick(2)], `${++count}`), []),
      () => (leave(), []),
      () => (shown(1 + pick(3)), []), // the server opens a record
      () => (wait(pick(200)), []),
    ];
    const typeText = () => {
      const name = FIELDS[pick(FIELDS.length)];
      const text = `${record} ${name} ${++count}`;
      type(field(name), text);
      typed[`${record} ${name}`] = text;
      return [];
    };
    const log: string[] = [];
    for (let i = 0; i < 9; i++) {
      got = [];
      posts = 0;
      const step = pick(2) ? typeText : steps[pick(steps.length)];
      // Saves and the action that listens to all keys come beside the action of the act.
      const expected = step();
      const own = got.filter((act) => !act.automatic && act.action !== "rename" && act.action !== "look").map((act) => act.action);
      log.push(step.toString().slice(6, 60) + ": " + got.map((act) => JSON.stringify([act.action, act.data])));
      if (`${own}` !== `${expected}`) throw new Error(`Sequence ${seed}: ${own} and not ${expected}\n${log.join("\n")}`);
      if (posts !== (expected[0] === "bye" ? 1 : 0)) throw new Error(`Sequence ${seed}: the browser got ${posts} forms\n${log.join("\n")}`);
    }
    leave();
    wait(1000);
    if (wrong) throw new Error(`Sequence ${seed}: ${wrong}\n${log.join("\n")}`);
    for (const [key, text] of Object.entries(typed)) {
      if (stored[key] !== text) throw new Error(`Sequence ${seed}: ${key} has ${stored[key]} and not ${text}\n${log.join("\n")}`);
    }
  }
  end.abort();
});
