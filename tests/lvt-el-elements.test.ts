import { lvtElElements } from "../utils/lvt-el-elements";

const at = (html: string, root = "div"): string => {
  document.body.innerHTML = `<div id="root" ${html.startsWith("@") ? html.slice(1).split("|")[0] : ""}>${html.split("|").pop()}</div>`;
  return lvtElElements(document.querySelector(root)!).map((el) => el.id).join(" ");
};

afterEach(() => (document.body.innerHTML = ""));

it("finds each element with an lvt-el: attribute, in the order of the page, and the root too", () => {
  expect(at('@lvt-el:reset:on:success|<p id="a"><b id="b" lvt-el:addClass:on:click="x"></b></p><i id="c" lvt-el:reset:on:save-draft:success></i>')).toBe("root b c");
});

it.each([
  ["a name with a point and a brace", '<p id="a" lvt-el:addClass:on:a.b{c}="x"></p>', "a"],
  ["a name that a value or a text has", '<p id="a" title="lvt-el:reset:on:click">lvt-el:reset:on:error &lt;p lvt-el:x="1"&gt;</p>', ""],
  ["an attribute that only looks like it", '<p id="a" data-lvt-el:x="1" xlvt-el:x="1"></p><p id="b" lvt-el:x="1"></p>', "b"],
  ["an element in an <svg>", '<svg><g id="a" lvt-el:toggleClass:on:click="on"></g></svg>', "a"],
  ["the content of a <template>", '<template><p id="a" lvt-el:x="1"></p></template>', ""],
])("knows %s", (_, html, want) => expect(at(html)).toBe(want));

it("finds them in the document, and in a form with fields named as the properties", () => {
  document.body.innerHTML = '<form id="f" lvt-el:reset:on:success><input name="getAttributeNames"><input name="matches"><input name="querySelectorAll"></form>';
  const form = document.querySelector("form")!;
  expect(lvtElElements(document)).toEqual([form]);
  expect(lvtElElements(form)).toEqual([form]);
});
