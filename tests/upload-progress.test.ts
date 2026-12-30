/** The progress of the files of a field, which the client shows itself. */
import * as read from "../utils/read-node";
import { PageHooks } from "../state/page-hooks";
import { UploadProgress } from "../upload/progress";
import { PatchPage } from "./helpers/patch-page";

const kilobytes = (n: number, name = "a") => new File([new Uint8Array(n * 1000)], name);

let progress: UploadProgress;
let page: PatchPage;

/** A page whose updates keep what the client owns, as PageHooks does it. */
function open(tree: any): void {
  page = new PatchPage(tree);
  const user = { keepAttributes: () => false } as any;
  const real = new PageHooks(user, undefined, { many: () => {} } as any);
  page.hooks.own = (live, to) => real.own(live, to);
  page.hooks.owned = (root) => real.owned(root);
  progress = new UploadProgress(() => page.root);
}
const update = (tree: any) => {
  page.show(tree);
  progress.show();
};
const inputs = () => page.all("input") as HTMLInputElement[];
const bars = () => page.all("[data-lvt-upload-progress]").map((bar) => bar.getAttribute("value") ?? bar.getAttribute("style")?.replace(/;$/, "") ?? null);

const input = `<input type="file" name="doc">`;
const bar = `<progress data-lvt-upload-progress="doc" value="0" max="100"></progress>`;
const div = `<div data-lvt-upload-progress="doc"></div>`;

it("a <progress> gets its value up to its max, and a different element the CSS variable", () => {
  open({ s: [`<form>${input}${bar}<progress data-lvt-upload-progress="doc"></progress>${div}</form>`] });
  const file = kilobytes(1);
  progress.starts(inputs()[0], "doc", [file]);
  expect(bars()).toEqual(["0", "0", "--lvt-upload-progress: 0%"]);
  progress.sent(inputs()[0], [file], 500, 1000);
  expect(bars()).toEqual(["50", "0.5", "--lvt-upload-progress: 50%"]);
  progress.clear(inputs()[0]);
  expect(bars()).toEqual(["0", null, null]);
});

it("several files count by their size, and one that waits counts too", () => {
  open({ s: [`<form>${input}<p>${bar}</p></form>`] });
  const [a, b] = [kilobytes(3), kilobytes(1, "b")];
  progress.starts(inputs()[0], "doc", [a, b]);
  progress.sent(inputs()[0], [a], 10, 10);
  expect(bars()).toEqual(["75"]);
  progress.sent(inputs()[0], [b], 10, 10);
  expect(bars()).toEqual(["100"]);
  progress.starts(inputs()[0], "doc", [b]);
  progress.sent(inputs()[0], [a], 10, 10); // the old choice
  expect(bars()).toEqual(["0"]);
});

it("an empty file has a progress too", () => {
  open({ s: [`<form>${input}${bar}</form>`] });
  const file = kilobytes(0);
  progress.starts(inputs()[0], "doc", [file]);
  progress.sent(inputs()[0], [file], 0, 0);
  expect(bars()).toEqual(["100"]);
});

describe("an update", () => {
  const at = (more: string, value: string, style: string) => ({
    s: [`<form><p>`, `</p>${input}<progress data-lvt-upload-progress="doc" max="100" value="`, `"></progress><div data-lvt-upload-progress="doc" class="`, `" style="`, `"></div></form>`],
    0: more, 1: value, 2: more, 3: style,
  });
  const send = () => {
    const file = kilobytes(1);
    progress.starts(inputs()[0], "doc", [file]);
    progress.sent(inputs()[0], [file], 400, 1000);
  };

  it("does not take the value away, and does not write the element", () => {
    open(at("x", "0", "color: red"));
    send();
    const shown = ["40", "color: red; --lvt-upload-progress: 40%"];
    expect(bars()).toEqual(shown);
    const changed = jest.spyOn(page.hooks, "before");
    page.show({ ...at("y", "0", "color: red"), 2: "x" });
    expect(bars()).toEqual(shown);
    expect(changed.mock.calls.length).toBe(0);
  });

  it("with a new value and a new style of the server: the progress stays, and the style is new", () => {
    open(at("x", "0", "color: red"));
    send();
    update(at("y", "7", "color: blue;"));
    expect(bars()).toEqual(["40", "color: blue; --lvt-upload-progress: 40%"]);
    progress.clear(inputs()[0]);
    expect(bars()).toEqual(["7", "color: blue"]);
    update(at("z", "7", "color: blue;"));
    update(at("z", "8", "color: green"));
    expect(bars()).toEqual(["8", "color: green"]);
  });

  it("brings a new element, and it shows the progress at once", () => {
    const tree = (more: string) => ({ s: [`<form>${input}`, `</form>`], 0: more });
    open(tree(""));
    send();
    update(tree(bar));
    expect(bars()).toEqual(["40"]);
  });
});

it("an element shows only the files of the nearest input of its field", () => {
  const row = (n: string) => `<li><form>${input}${bar}</form></li>`.replace("<li>", `<li data-key="${n}">`);
  open({ s: [`<ul>${row("1")}${row("2")}</ul><progress data-lvt-upload-progress="doc" value="0" max="100"></progress><progress data-lvt-upload-progress="other" value="3"></progress>`] });
  const file = kilobytes(1);
  progress.starts(inputs()[1], "doc", [file]);
  progress.sent(inputs()[1], [file], 1, 2);
  expect(bars()).toEqual(["0", "50", "50", "3"]);
});

it("an input that goes takes its progress with it", () => {
  open({ s: [`<form>`, `${bar}</form>`], 0: input });
  const file = kilobytes(1);
  progress.starts(inputs()[0], "doc", [file]);
  progress.sent(inputs()[0], [file], 1, 2);
  update({ s: [`<form>`, `${bar}</form>`], 0: "" });
  expect(bars()).toEqual(["0"]);
  const search = jest.spyOn(read, "findAll");
  progress.show();
  expect(search.mock.calls.length).toBe(0);
  search.mockRestore();
});
