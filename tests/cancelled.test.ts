import { Delegation as EventDelegator, type DelegationContext as EventDelegationContext } from "./helpers/delegation";
import { setupHashLink, teardownHashLink } from "../dom/hash-link";
import { setupInvokerPolyfill, teardownInvokerPolyfill } from "../dom/invoker-polyfill";
import { LinkInterceptor } from "../dom/link-interceptor";
import { createLogger } from "../utils/logger";

const logger = createLogger({ scope: "test", level: "silent" });
let wrapper: HTMLElement;
let delegator: EventDelegator;
let links: LinkInterceptor;
let transport: boolean;
let confirm: jest.SpyInstance;
let cleanup: Array<() => void>;
const send = jest.fn();
const sendHTTPMultipart = jest.fn();
const setActiveSubmission = jest.fn();
const triggerPendingUploads = jest.fn();
const navigate = jest.fn();

const actions = () => send.mock.calls.map(([message]) => message.action);
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const answer = (yes: boolean) => confirm.mockImplementation(() => yes);
/** The timers that the client starts for the end of this task. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 5));

function page(html: string) {
  wrapper.innerHTML = html;
}

/** A listener of the page, which goes at the end of the test. */
function on(target: EventTarget, type: string, listener: (e: Event) => void, capture = false) {
  target.addEventListener(type, listener, capture);
  cleanup.push(() => target.removeEventListener(type, listener, capture));
}

/** Clicks. leftToBrowser then says if the browser would post the form, follow the link or run the command. */
function click(selector: string) {
  leftToBrowser = false;
  const stop = (e: Event) => {
    leftToBrowser = !e.defaultPrevented;
    e.preventDefault(); // jsdom cannot navigate
  };
  const element = $(selector);
  const type = element.closest("a, [command]") ? "click" : "submit";
  window.addEventListener(type, stop);
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  window.removeEventListener(type, stop);
}
let leftToBrowser = false;

function context(root: () => Element, sender = send): any {
  const handlers = new WeakMap();
  return {
    getWrapperElement: root,
    getRateLimitedHandlers: () => handlers,
    parseValue: (value: string) => value,
    send: sender,
    sendHTTPMultipart,
    setActiveSubmission,
    getWebSocketReadyState: () => 1,
    triggerPendingUploads,
    hasTransport: () => transport,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  cleanup = [];
  transport = true;
  history.replaceState(null, "", "/here?a=1");
  document.body.innerHTML = `<div data-lvt-id="cancelled"></div>`;
  wrapper = $("[data-lvt-id]");
  confirm = jest.spyOn(window, "confirm").mockImplementation(() => true);
  delegator = new EventDelegator(context(() => wrapper), logger);
  links = new LinkInterceptor({
    getWrapperElement: () => wrapper,
    handleNavigationResponse: jest.fn(),
    canSendNavigate: () => true,
    sendNavigate: (href) => {
      navigate(href);
      return true;
    },
  });
  delegator.setupEventDelegation();
  links.setup(wrapper);
});

afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  cleanup.forEach((fn) => fn());
  delegator.teardownForWrapper("cancelled");
  links.teardownForWrapper("cancelled");
  await nextTask();
});

describe.each([
  ["a button outside a form", `<button name="delete" ASK>x</button>`, "onclick"],
  ["the submit button of a form", `<form><button name="delete" ASK>x</button></form>`, "onclick"],
  ["a form", `<form ASK><button name="delete">x</button></form>`, "onsubmit"],
  ["a form with lvt-on:submit", `<form lvt-on:submit="delete" ASK><button>x</button></form>`, "onsubmit"],
  ["a button with lvt-on:click", `<button lvt-on:click="delete" ASK>x</button>`, "onclick"],
  ["another element with lvt-on:click", `<div lvt-on:click="delete" ASK><button>x</button></div>`, "onclick"],
])("%s", (_name, html, handler) => {
  describe.each([
    [handler, `${handler}="return confirm('Delete?')"`],
    ["data-confirm", `data-confirm="Delete?"`],
  ])("with %s", (_kind, ask) => {
    it("sends nothing after No", () => {
      answer(false);
      page(html.replace("ASK", ask));
      click("button");
      expect(confirm.mock.calls).toEqual([["Delete?"]]);
      expect(send).not.toHaveBeenCalled();
    });

    it("sends the action after Yes, without the text", () => {
      page(html.replace("ASK", ask));
      click("button");
      expect(confirm.mock.calls).toEqual([["Delete?"]]);
      expect(actions()).toEqual(["delete"]);
      expect(send.mock.calls[0][0].data).toEqual({});
    });
  });
});

describe("a click or a submit that a script of the page cancelled", () => {
  const cancel = (e: Event) => e.preventDefault();

  it.each([
    ["on the window in the capture phase", () => window, true],
    ["on the document, added after the client", () => document, false],
    ["on the body, added after the client", () => document.body, false],
  ])("sends nothing: a listener %s", (_name, target, capture) => {
    page(`<button lvt-on:click="save">x</button><form name="post"><button id="s">y</button></form><a href="/other">z</a>`);
    on(target(), "submit", cancel, capture);
    click("#s");
    on(target(), "click", cancel, capture);
    click("button");
    click("a");
    expect(send).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sends the actions of other events", () => {
    page(`<input lvt-on:input="search" lvt-on:keydown="key">`);
    on($("input"), "input", cancel);
    on($("input"), "keydown", cancel);
    $("input").dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    $("input").dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    expect(actions()).toEqual(["search", "key"]);
  });

  it("sends the action when the page submits the form again, with the button", () => {
    page(`<form name="post"><button name="delete">x</button></form>`);
    let sure = false;
    on($("form"), "submit", (e) => {
      if (!sure) e.preventDefault();
    });
    click("button");
    expect(send).not.toHaveBeenCalled();
    sure = true;
    $<HTMLFormElement>("form").requestSubmit($("button"));
    expect(actions()).toEqual(["delete"]);
    $<HTMLFormElement>("form").requestSubmit();
    expect(actions()).toEqual(["delete", "post"]);
  });
});

describe("listeners of the page on the document", () => {
  beforeEach(() => page(`
    <button name="menu">x</button><button name="save">y</button><a href="/here?a=2">z</a>
    <form name="other"></form><form name="post"><button id="s">s</button></form>`));

  it.each([
    ["click", "[name=save]", ["menu", "save"], 0],
    ["click", "a", ["menu"], 1],
    ["submit", "#s", ["other", "post"], 0],
  ])("can cause a %s in a %s: the client takes both", (type, selector, sent, links) => {
    let first = true;
    on(document, type, () => {
      if (!first) return;
      first = false;
      if (type === "click") $("[name=menu]").click();
      else $<HTMLFormElement>("[name=other]").requestSubmit();
    });
    click(selector);
    expect(actions()).toEqual(sent);
    expect(navigate).toHaveBeenCalledTimes(links);
    expect(leftToBrowser).toBe(false);
  });

  it("can stop the way of the event to the window: stopPropagation does not stop the client", () => {
    on(document, "click", (e) => e.stopPropagation());
    on(document, "submit", (e) => e.stopPropagation());
    ["[name=save]", "a", "#s"].forEach(click);
    expect(actions()).toEqual(["save", "post"]);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it.each(["click", "submit"])("stop the client and the question with stopImmediatePropagation: %s", (type) => {
    page(`<form name="post" data-confirm="Send?"><button>x</button></form><a href="/here?a=2" data-confirm="Go?">y</a>`);
    on(document, type, (e) => e.stopImmediatePropagation());
    click(type === "click" ? "a" : "button");
    expect(confirm).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("do not see that the client takes a submit or a link. A listener on the window does", () => {
    const seen: unknown[] = [];
    const see = (place: string) => (e: Event) => seen.push([place, e.type, e.defaultPrevented]);
    for (const type of ["click", "submit"]) {
      on(window, type, see("window"));
      on(document, type, see("document"));
    }
    click("a");
    $<HTMLFormElement>("[name=post]").requestSubmit();
    expect(seen).toEqual([
      ["document", "click", false],
      ["window", "click", true],
      ["document", "submit", false],
      ["window", "submit", true],
    ]);
  });

  it("leave no listener of the client behind", async () => {
    const add = jest.spyOn(document, "addEventListener");
    const remove = jest.spyOn(document, "removeEventListener");
    const left = () => add.mock.calls.filter(([, listener]) => !remove.mock.calls.some((call) => call[1] === listener));
    click("[name=save]");
    expect(add).toHaveBeenCalled();
    expect(left()).toEqual([]);

    on($("[name=menu]"), "click", (e) => e.stopPropagation());
    click("[name=menu]");
    await nextTask();
    expect(left()).toEqual([]);
    expect(actions()).toEqual(["save"]);
  });
});

describe("a listener of the page on the document that changes the page first", () => {
  const icon = "<i>x</i>";
  /** The listener removes the element or gives it a new content. */
  const change = (type: string, selector: string, html?: string) =>
    on(document, type, () => (html === undefined ? $(selector).remove() : ($(selector).innerHTML = html)));

  it.each([
    ["removes the menu around a button", `<p><button name="delete">x</button></p>`, "p", undefined],
    ["replaces the icon in a button", `<button name="delete">${icon}</button>`, "button", "Wait"],
    ["replaces the icon in an element with lvt-on:click", `<b lvt-on:click="delete">${icon}</b>`, "b", "Wait"],
    ["removes the menu of a button with form=\"\" in a form", `<form><p><button form="" name="delete">${icon}</button></p></form>`, "p", undefined],
  ])("%s: the client sends the action", (_name, html, selector, content) => {
    page(html);
    change("click", selector, content);
    click(html.includes(icon) ? "i" : "button");
    expect(actions()).toEqual(["delete"]);
  });

  it.each([
    ["in its form", `<form name="post"><p><button name="delete">x</button></p></form>`],
    ["with form=id", `<form name="post" id="f"></form><p><button form="f" name="delete">x</button></p>`],
  ])("removes a submit button %s: the client does not take it for a button outside a form", (_name, html) => {
    page(html);
    change("click", "p");
    click("button");
    expect(send).not.toHaveBeenCalled();
  });

  it("removes a link: the client follows it", () => {
    page(`<p><a href="/here?a=2">x</a></p>`);
    change("click", "p");
    click("a");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(leftToBrowser).toBe(false);
  });

  it("replaces the content of a link around the client: the client leaves it to the browser", () => {
    document.body.innerHTML = `<a href="/here?a=2"><span data-lvt-id="cancelled"><i>x</i></span></a>`;
    wrapper = $("[data-lvt-id]");
    change("click", "span", "Wait");
    click("i");
    expect(navigate).not.toHaveBeenCalled();
    expect(leftToBrowser).toBe(true);
  });

  it("removes a form: the client sends it, and closes its dialog", () => {
    wrapper.outerHTML = `<dialog open><div data-lvt-id="cancelled"></div></dialog>`;
    wrapper = $("[data-lvt-id]");
    page(`<form name="post" method="dialog"><input name="title" value="a"><button>x</button></form>`);
    delegator.setupEventDelegation(); // as the client does for a new wrapper
    const close = (($("dialog") as any).close = jest.fn());
    change("submit", "form");
    click("button");
    expect(send.mock.calls).toEqual([[{ action: "post", data: { title: "a" }, dialog: true }]]);
    expect(leftToBrowser).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("replaces the icon in a button with command: the command runs and the address changes", () => {
    setupInvokerPolyfill();
    setupHashLink();
    cleanup.push(teardownInvokerPolyfill, teardownHashLink);
    page(`<button command="show-modal" commandfor="dialog">${icon}</button><dialog id="dialog"></dialog>`);
    const showModal = (($("dialog") as any).showModal = jest.fn());
    change("click", "button", "Wait");
    click("i");
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#dialog");
  });

  it.each([
    ["a link", `<a href="/file" download data-confirm="Sure?">${icon}</a>`, "a"],
    ["a button", `<button name="delete" data-confirm="Sure?">${icon}</button>`, "button"],
  ])("replaces the icon in %s with data-confirm: No stops the click", (_name, html, selector) => {
    answer(false);
    page(html);
    change("click", selector, "Wait");
    click("i");
    expect(confirm.mock.calls).toEqual([["Sure?"]]);
    expect(send).not.toHaveBeenCalled();
    if (selector === "a") expect(leftToBrowser).toBe(false);
  });

  it("replaces the icon in a label with data-confirm: the client asks one time", () => {
    page(`<label lvt-on:click="pick" data-confirm="Sure?"><b>${icon}</b><input type="checkbox"></label>`);
    change("click", "b", "Wait");
    click("i");
    expect($<HTMLInputElement>("input").checked).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("disables a button: nothing goes, as in a form of the browser. After a setTimeout, all goes", async () => {
    page(`<button id="a" name="save">x</button><form name="post"><button id="b">y</button></form>`);
    const disable = (e: Event) => ((e.target as HTMLButtonElement).disabled = true);
    let wait = true;
    on(document, "click", (e) => (wait ? setTimeout(disable, 0, e) : disable(e)));
    ["#a", "#b"].forEach(click);
    await nextTask();
    expect($("#a").matches(":disabled") && $("#b").matches(":disabled")).toBe(true);
    expect(actions()).toEqual(["save", "post"]);

    wait = false;
    document.querySelectorAll("button").forEach((button) => (button.disabled = false));
    ["#a", "#b"].forEach(click);
    expect(actions()).toEqual(["save", "post"]);
  });
});

it("a click on a slotted element does not find the elements of the shadow tree", () => {
  page(`<div lvt-on:click="open"><b>x</b></div>`);
  $("[lvt-on\\:click]").attachShadow({ mode: "open" }).innerHTML = `<a href="/here?a=2" lvt-on:click="inside"><slot></slot></a>`;
  click("b");
  expect(actions()).toEqual(["open"]);
  expect(navigate).not.toHaveBeenCalled();
});

describe("a button with command", () => {
  const html = (attribute: string) => `
    <button command="show-modal" commandfor="dialog" ${attribute}>x</button><dialog id="dialog"></dialog>`;
  let showModal: jest.Mock;
  const setup = (attribute: string) => {
    page(html(attribute));
    showModal = ($("dialog") as any).showModal = jest.fn();
  };

  beforeEach(() => {
    setupInvokerPolyfill();
    setupHashLink();
    cleanup.push(teardownInvokerPolyfill, teardownHashLink);
  });

  it.each([
    ["with lvt-on:click", `lvt-on:click="load" data-confirm="Sure?"`, ["load"]],
    ["alone", `data-confirm="Sure?"`, []],
  ])("%s: No opens no dialog and keeps the address, and Yes opens it", async (_name, attribute, sent) => {
    setup(attribute);
    for (const connectAgain of [false, true]) {
      if (connectAgain) delegator.setupEventDelegation();
      answer(false);
      confirm.mockClear();
      click("button");
      expect(confirm.mock.calls).toEqual([["Sure?"]]);
      expect(leftToBrowser).toBe(false);
      expect(send).not.toHaveBeenCalled();
      expect(showModal).not.toHaveBeenCalled();
      expect(location.hash).toBe("");
    }
    answer(true);
    click("button");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(actions()).toEqual(sent);
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#dialog");
  });

  it("does nothing if a listener that the page added later cancels the click", () => {
    setup("");
    on(document, "click", (e) => e.preventDefault());
    click("button");
    expect(showModal).not.toHaveBeenCalled();
    expect(location.hash).toBe("");
  });

  it("inside an element with an action asks the question of that element", () => {
    page(`<div lvt-on:click="open" data-confirm="Open?">${html("")}</div>`);
    answer(false);
    click("button");
    expect(confirm.mock.calls).toEqual([["Open?"]]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a link with lvt-on:click", () => {
  beforeEach(() => page(`<a href="/here?a=2" lvt-on:click="go"><i>x</i></a>`));

  it("sends its action, also after the listeners are connected again", () => {
    click("i");
    expect(actions()).toEqual(["go"]);
    delegator.setupEventDelegation();
    history.replaceState(null, "", "/here?a=1");
    click("i");
    expect(actions()).toEqual(["go", "go"]);
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it("stops the jump of href=#, so the page need not cancel the click", () => {
    page(`<a href="#" lvt-on:click="go">x</a>`);
    click("a");
    expect(actions()).toEqual(["go"]);
    expect(leftToBrowser).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([[true], [false]])("asks one time, also if the link code runs first: Yes %s", (yes) => {
    answer(yes);
    $("a").setAttribute("data-confirm", "Go?");
    delegator.setupEventDelegation();
    click("i");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actions()).toEqual(yes ? ["go"] : []);
    expect(navigate).toHaveBeenCalledTimes(yes ? 1 : 0);
  });
});

describe("data-confirm", () => {
  it("asks for a click on an icon in the button", () => {
    answer(false);
    page(`<button name="delete" data-confirm="Delete?"><svg><path/></svg></button>`);
    click("path");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["the button", `<form data-confirm="Form?"><button data-confirm="Button?">x</button></form>`, ["Button?"]],
    ["the form, if the button has no question", `<form data-confirm="Form?"><button>x</button></form>`, ["Form?"]],
    ["nothing, if the text of the button is empty", `<form data-confirm="Form?"><button data-confirm="">x</button></form>`, []],
    ["a button outside its form", `<form id="f"></form><button form="f" data-confirm="Button?">x</button>`, ["Button?"]],
  ])("asks for a submit with the text of %s", (_name, html, asked) => {
    page(html);
    click("button");
    expect(confirm.mock.calls.flat()).toEqual(asked);
    expect(actions()).toEqual(["submit"]);
  });

  it("asks with the text of the form when a script submits it", () => {
    answer(false);
    page(`<form data-confirm="Form?"><button data-confirm="Button?">x</button></form>`);
    $<HTMLFormElement>("form").requestSubmit();
    expect(confirm.mock.calls).toEqual([["Form?"]]);
    expect(send).not.toHaveBeenCalled();
  });

  it("asks one time for a click on a submit button that also has lvt-on:click", async () => {
    page(`<form name="post"><button lvt-on:click="count" data-confirm="Sure?">x</button></form>`);
    click("button");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actions()).toEqual(["count"]); // M5e decision 4: the action of the button, and the form stays

    await nextTask();
    answer(false);
    $<HTMLFormElement>("form").requestSubmit($("button"));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(actions()).toEqual(["count"]);
  });

  it("asks one time for a click on a label, which the browser repeats on the field", () => {
    page(`<label lvt-on:click="pick" data-confirm="Sure?"><b>x</b><input type="checkbox"></label>`);
    click("b");
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks again for each click and submit of a script in the same task", () => {
    page(`<button name="delete" data-confirm="Delete?">x</button>
      <form name="post" data-confirm="Send?"><button id="s" data-confirm="Button?">y</button></form>`);
    const form = $<HTMLFormElement>("form");
    const twice: Array<[() => void, string]> = [
      [() => $("[name=delete]").click(), "delete"],
      [() => form.requestSubmit(), "post"],
      [() => $("#s").click(), "post"],
    ];
    for (const [act, action] of twice) {
      send.mockClear();
      confirm.mockReset().mockReturnValueOnce(true).mockReturnValue(false);
      act();
      act();
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(actions()).toEqual([action]);
    }
  });

  it("does not ask for an element behind the one that acts", () => {
    page(`<div lvt-on:click="open" data-confirm="Open?"><button lvt-on:click="star">x</button></div>`);
    click("button");
    expect(confirm).not.toHaveBeenCalled();
    expect(actions()).toEqual(["star"]);
  });

  it("asks for a link around an element that acts, and No stops both", () => {
    answer(false);
    page(`<a href="/here?a=2" data-confirm="Go?"><i lvt-on:click="star">x</i></a>`);
    click("i");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does not ask if a script of the page cancelled the click", () => {
    page(`<button name="delete" data-confirm="Delete?" onclick="return false">x</button>`);
    click("button");
    expect(confirm).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not ask for a disabled button, for other events, or outside the wrapper", () => {
    page(`<button name="delete" data-confirm="?" disabled>x</button><input lvt-on:input="type" data-confirm="?">`);
    document.body.insertAdjacentHTML("beforeend", `<button name="other" id="other" data-confirm="?">x</button>`);
    click("button");
    click("#other");
    $("input").dispatchEvent(new Event("input", { bubbles: true }));
    expect(confirm).not.toHaveBeenCalled();
    expect(send.mock.calls).toEqual([[{ action: "type", data: { value: "" } }]]);
  });

  it("asks for a click on a link, and No stops the browser too", () => {
    answer(false);
    page(`<a id="in" href="/here?a=2" data-confirm="Go?">x</a><a id="out" href="/file" download data-confirm="Get?">y</a>`);
    click("#in");
    expect(navigate).not.toHaveBeenCalled();
    click("#out");
    expect(leftToBrowser).toBe(false);
    expect(confirm.mock.calls).toEqual([["Go?"], ["Get?"]]);

    answer(true);
    click("#out");
    expect(leftToBrowser).toBe(true);
    click("#in");
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  describe.each([
    ["before the client is connected", false, ""],
    ["for a form with lvt-form:no-intercept", true, "lvt-form:no-intercept"],
  ])("%s", (_name, connected, attribute) => {
    beforeEach(() => {
      transport = connected;
      page(`<form method="post" ${attribute}><button name="delete" data-confirm="Delete?" lvt-form:disable-with="Wait">x</button></form>`);
    });

    it("No stops the form post of the browser", () => {
      answer(false);
      click("button");
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(leftToBrowser).toBe(false);
    });

    it("Yes lets the browser post the form", () => {
      click("button");
      expect(leftToBrowser).toBe(true);
      expect($("button").textContent).toBe("x");
      expect(send).not.toHaveBeenCalled();
    });
  });

  it("No leaves the form as it is: no lock, no text of the button, no upload, no event", () => {
    answer(false);
    page(`<form name="post" data-confirm="Send?">
      <input type="file" name="photo"><input type="file" name="big" lvt-upload="big">
      <button name="save" lvt-form:disable-with="Wait">Save</button>
    </form>`);
    Object.defineProperty($("[name=photo]"), "files", { value: [new File(["x"], "x.png")] });
    const pending = jest.fn();
    $("form").addEventListener("lvt:pending", pending);
    click("button");
    expect($("button").textContent).toBe("Save");
    expect($<HTMLButtonElement>("button").disabled).toBe(false);
    for (const spy of [send, sendHTTPMultipart, setActiveSubmission, triggerPendingUploads, pending]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("a refused button leaves no trace in the next submit", () => {
    page(`<form name="post"><button name="delete" value="7" data-confirm="Delete?">x</button></form>`);
    answer(false);
    click("button");
    $<HTMLFormElement>("form").requestSubmit();
    expect(send.mock.calls).toEqual([[{ action: "post", data: {} }]]);
  });

  it.each([[true], [false]])("a form with method=dialog closes its dialog only after Yes: %s", (yes) => {
    answer(yes);
    page(`<dialog open><form method="dialog"><button name="delete" data-confirm="Delete?">x</button></form></dialog>`);
    const close = jest.fn();
    ($("dialog") as any).close = close;
    click("button");
    expect(leftToBrowser).toBe(false);
    expect(close).toHaveBeenCalledTimes(yes ? 1 : 0);
    expect(actions()).toEqual(yes ? ["delete"] : []);
  });

  it("asks at the click, before the wait of a debounce", () => {
    jest.useFakeTimers();
    page(`<button lvt-on:click="save" lvt-mod:debounce="300" data-confirm="Save?">x</button>`);
    click("button");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    jest.advanceTimersByTime(300);
    expect(actions()).toEqual(["save"]);

    answer(false);
    click("button");
    jest.advanceTimersByTime(300);
    expect(actions()).toEqual(["save"]);
  });

  it("counts the time of the question for a throttle", async () => {
    let now = 1000;
    jest.spyOn(performance, "now").mockImplementation(() => now);
    page(`<button lvt-on:click="save" lvt-mod:throttle="500" data-confirm="Save?">x</button>`);
    click("button");
    await nextTask();
    // M5e decision 5: no question for a click that the throttle drops.
    click("button");
    await nextTask();
    expect(confirm).toHaveBeenCalledTimes(1);
    // A question stops all timers of the page. The throttle counts the time of the clock.
    now += 600;
    click("button");
    expect(actions()).toEqual(["save", "save"]);
  });

  it("is not a part of the data", () => {
    page(`
      <button id="a" name="one" data-id="1" data-confirm="?">x</button>
      <button id="b" lvt-on:click="two" data-id="2" data-confirm="?">x</button>
      <form name="three"><button id="c" data-id="3" data-confirm="?">x</button></form>
      <p lvt-on:window:resize="four" data-id="4" data-confirm="?"></p>`);
    delegator.setupEventDelegation();
    ["#a", "#b", "#c"].forEach((id) => click(id));
    window.dispatchEvent(new Event("resize"));
    expect(send.mock.calls.map(([message]) => message.data)).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }]);
    expect(confirm).toHaveBeenCalledTimes(3);
  });

  it("asks one time if one client is inside another", () => {
    page(`<div data-lvt-id="inner"><form name="post" data-confirm="Send?"><button>x</button></form></div>`);
    const inner = $("[data-lvt-id=inner]");
    const sendInner = jest.fn();
    const other = new EventDelegator(context(() => inner, sendInner), logger);
    other.setupEventDelegation();
    click("button");
    other.teardownForWrapper("inner");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled(); // M5e decision 1: the nearest root takes the event
    expect(sendInner).toHaveBeenCalledTimes(1);
  });
});

it("takes a click that is on its way when the listeners are set up", () => {
  page(`<button lvt-on:click="go">x</button>`);
  on($("button"), "click", () => delegator.setupEventDelegation());
  click("button");
  expect(actions()).toEqual(["go"]);
});

it("a click that tears the client down on its way sends nothing", () => {
  page(`<button name="delete">x</button>`);
  on($("button"), "click", () => delegator.teardownForWrapper("cancelled"));
  click("button");
  expect(send).not.toHaveBeenCalled();
});

it("a torn down client listens no more", () => {
  page(`<button name="delete" data-confirm="?">x</button>`);
  delegator.teardownForWrapper("cancelled");
  links.teardownForWrapper("cancelled");
  click("button");
  expect(confirm).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

// closest() of jsdom reads parentElement, so the e2e tests of lvt have that name
it.each(["matches", "getRootNode", "closest"])("a click works in a form with a field named %s", (name) => {
  page(`<form name="save"><input name="${name}"><p lvt-on:click="open">Open</p><a href="/other">Other</a><button name="save">Save</button></form>`);
  Object.defineProperty($("form"), name, { value: $("input") }); // as a browser does, and jsdom does not
  click("p");
  click("a");
  click("[name=save]:not(form)");
  expect(actions()).toEqual(["open", "save"]);
});
