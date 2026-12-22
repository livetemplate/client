/**
 * morphdom walks the page and moves elements by their key. These pages are the
 * ones where it lost its place, or took an element from the wrong list.
 */
import { LiveTemplateClient } from "../livetemplate-client";

function open(live: string) {
  document.body.innerHTML = '<div data-lvt-id="w"></div>';
  const wrapper = document.body.firstElementChild as HTMLElement;
  const client = new LiveTemplateClient();
  (client as any).focusManager.attach(wrapper);
  const show = (html: string) => client.updateDOM(wrapper, { s: ["", ""], "0": { s: [html] } });
  show(live);
  return { wrapper, client, show };
}

const expectPage = (live: string, wanted: string) => {
  const page = open(live);
  page.show(wanted);
  const want = document.createElement("div");
  want.innerHTML = wanted;
  expect(page.wrapper.innerHTML).toBe(want.innerHTML);
  return page;
};

let error: jest.SpyInstance;
beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  error = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

// Without a name, only the key of the row keeps the field.
const field = (key: string) => `<p data-key="${key}"><input></p>`;

it("keeps the typed text when something comes before the list and its key is on the page again", () => {
  const { wrapper, show } = open(`<div>${field("a")}${field("b")}</div>`);
  const input = wrapper.querySelector("input")!;
  input.focus();
  input.value = "typed";
  show(`<div>Pinned</div><div>${field("a")}${field("b")}</div><div><p data-key="a">a</p></div>`);
  expect(input.isConnected).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(wrapper.querySelectorAll("input")[0].value).toBe("typed");
});

it("goes on until the page is right, when several elements move", () => {
  const moves = (n: number) => `<div><ul></ul><p data-key="a${n}">a</p><i>old</i><u>old</u></div>`;
  const moved = (n: number) => `<div><ul><p data-key="a${n}">a</p></ul></div>`;
  expectPage(moves(1) + moves(2) + moves(3), moved(1) + moved(2) + moved(3));
  const throws = (n: number) => `<div><s>x</s><b data-key="k${n}">k</b></div>`;
  const thrown = (n: number) => `<div><s>x<b data-key="k${n}">k</b><i>q</i></s><u>z</u></div>`;
  expectPage(throws(1) + moves(1), thrown(1) + moved(1));
  expectPage(throws(1) + throws(2) + moves(1), thrown(1) + thrown(2) + moved(1));
});

it("removes the old elements when the one that moved goes too", () => {
  expectPage(
    '<section data-key="b"><i>x</i></section><div data-key="a">a</div><b>old</b><b>old</b>',
    '<section data-key="b"><section data-key="a">a</section></section>'
  );
});

it("sees a move beside a list that changes only its rows", () => {
  document.body.innerHTML = '<div data-lvt-id="w"></div>';
  const wrapper = document.body.firstElementChild as HTMLElement;
  const client = new LiveTemplateClient();
  const row = (k: string) => ({ "0": k, "1": k });
  client.updateDOM(wrapper, {
    s: ["<ul>", "</ul><section>", "</section>"],
    "0": { d: ["x", "y"].map(row), s: ['<li data-key="', '">', "</li>"], m: { idKey: "0" } },
    "1": { s: ['<div><ol></ol><p data-key="a">a</p><i>old</i></div>'] },
  } as any);
  client.updateDOM(wrapper, {
    "0": [["o", ["y", "x"]]],
    "1": { s: ['<div><ol><p data-key="a">a</p></ol></div>'] },
  } as any);
  expect(wrapper.querySelector("section")!.innerHTML).toBe('<div><ol><p data-key="a">a</p></ol></div>');
  expect(wrapper.querySelector("ul")!.textContent).toBe("yx");
});

it("does not log an error for a move inside a row", () => {
  document.body.innerHTML = '<div data-lvt-id="w"></div>';
  const wrapper = document.body.firstElementChild as HTMLElement;
  const client = new LiveTemplateClient();
  client.updateDOM(wrapper, {
    s: ["<ul>", "</ul>"],
    "0": {
      d: [{ "0": "x", "1": { s: ['<ol></ol><p data-lvt-key="a">a</p><i>old</i>'] } }],
      s: ['<li data-key="', '">', "</li>"],
      m: { idKey: "0" },
    },
  } as any);
  client.updateDOM(wrapper, {
    "0": [["u", "x", { "1": { s: ['<ol><p data-lvt-key="a">a</p></ol>'] } }]],
  } as any);
  expect(wrapper.innerHTML).toBe('<ul><li data-key="x"><ol><p data-lvt-key="a">a</p></ol></li></ul>');
  expect(error).not.toHaveBeenCalled();
});

it("asks a guard one time for an update, also when the page is compared again", () => {
  const { wrapper, show } = open('<div lvt-guard><ul></ul><p data-key="a">a</p><i>old</i></div>');
  const asked = jest.fn();
  wrapper.addEventListener("lvt:before-update", asked);
  show('<div lvt-guard><ul><p data-key="a">a</p></ul></div>');
  expect(asked).toHaveBeenCalledTimes(1);
  expect(wrapper.querySelector("i")).toBeNull();
});
