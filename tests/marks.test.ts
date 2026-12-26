/**
 * @jest-environment jsdom
 */
import { emptyList, emptyRow, mark, numberRow, takeMarks, type Marks } from "../state/marks";
import { parse } from "./helpers/patch-page";

/** Takes the marks out of `html`, and gives what is left and what they said, by parent. */
function take(html: string, marks: number, slots: string[] = [], old = "") {
  const root = parse(html);
  const lists: any[] = [{ old: { s: [old], d: [{}] }, now: { d: [] }, from: [], key: undefined }];
  const taken = takeMarks(root, { slots: Array.from({ length: Math.max(marks, slots.length) }, (_, i) => ({ html: slots[i] ?? "", elements: undefined })), lists, marks });
  return { root, html: root.innerHTML, lost: taken.lost, parts: tell(taken), marks: taken };
}

const tell = ({ parts }: Marks): Record<string, string> =>
  Object.fromEntries(
    [...parts].map(([parent, all]) => [
      parent.nodeName,
      all
        .map((p) =>
          p.kind === "static" ? p.el.nodeName
          : p.kind === "slot" ? `${p.slot}(${p.els.map((e) => e.nodeName)})`
          : p.kind === "empty" ? `${p.list}-`
          : `${p.list}:${p.first}${p.kept ? `+${p.count}` : ""}`
        )
        .join(" "),
    ])
  );

describe("takeMarks", () => {
  it("says which elements a slot has, also when it has none", () => {
    const got = take(`<h1></h1>${mark(0, "a<i></i><b></b>")}${mark(1, "")}<p></p>`, 2);
    expect(got).toMatchObject({ html: "<h1></h1>a<i></i><b></b><p></p>", lost: false, parts: { DIV: "H1 0(I,B) 1() P" } });
  });

  it("makes one text of the texts around a mark, as in the page", () => {
    const { root } = take(`<p>a${mark(0, "b")}c</p>${mark(1, "")}d`, 2);
    expect(root.querySelector("p")!.childNodes).toHaveLength(1);
    expect(root.innerHTML).toBe("<p>abc</p>d");
    expect(root.childNodes).toHaveLength(2);
  });

  it("says which rows are in the HTML and which ones are not", () => {
    const html = `<ul>${emptyRow("\n<li", 0, 0, 5)}${numberRow('\n<li class="x">5</li>', 0, 5, 1)}${emptyRow("\n<li", 0, 6, 1)}</ul>`;
    const got = take(html, 2);
    expect(got).toMatchObject({ lost: false, parts: { UL: "0:0+5 0:5 0:6+1" } });
    expect(got.html).toBe('<ul>\n<li></li>\n<li class="x">5</li>\n<li></li></ul>');
  });

  it("counts the rows between the first and the last one of a run", () => {
    const run = (between: string) =>
      take(`<ul>${numberRow("<li></li>", 0, 4, 3)}${between}${numberRow("<li></li>", 0, 6, 0)}<li></li></ul>`, 0);
    expect(run("<li><ul><li></li></ul></li>")).toMatchObject({ lost: false, parts: { UL: "0:4 0:5 0:6 LI" } });
    expect(run("").lost).toBe(true);
    expect(run("<li></li><li></li>").lost).toBe(true);
  });

  it("reads a slot in a slot, and rows in a slot", () => {
    const got = take(mark(0, `<ul>${mark(1, "<li></li>")}</ul>`) + mark(2, numberRow("<i></i>", 0, 0, 1)), 3);
    expect(got).toMatchObject({ lost: false, html: "<ul><li></li></ul><i></i>", parts: { DIV: "0(UL) 2(I)", UL: "1(LI)" } });
  });

  it("says that a mark is lost", () => {
    expect(take(`<textarea>${mark(0, "a")}</textarea>`, 1).lost).toBe(true);
    expect(take(`<p title="${mark(0, "a")}"></p>`, 1).lost).toBe(true);
  });

  it("leaves the comments and the attributes of the app", () => {
    const html = '<!--lvt[0--><li data-lvt-keep="x:0:0:1"></li><!--lvt]0-->';
    expect(take(html, 0)).toMatchObject({ html, lost: false, parts: {} });
  });

  it("ends a slot at the row that the parser did not close", () => {
    const got = take(`<ul>${mark(0, "<li>a<li>b")}</ul>`, 1);
    expect(got).toMatchObject({ lost: false, html: "<ul><li>a</li><li>b</li></ul>", parts: { UL: "0(LI,LI)" } });
  });

  it("puts marks in the <tbody> that the parser makes", () => {
    const got = take(`<table>${mark(0, "<tr></tr>")}${mark(1, "")}<tr></tr></table>`, 2, ["", "<tr></tr>"]);
    expect(got).toMatchObject({ lost: false, parts: { TBODY: "0(TR) 1() TR" } });
    expect(got.html).toBe("<table><tbody><tr></tr><tr></tr></tbody></table>");
  });

  it.each([
    ["a table without rows has no <tbody>", "<table>\n", "\n</table>", { TABLE: "0-" }],
    ["it is in the <tbody> of the template", "<table><tbody>", "</tbody></table>", { TBODY: "0-" }],
    ["it is after a <thead>", "<table><thead></thead>", "</table>", { TABLE: "THEAD 0-" }],
    ["its rows were in the <tbody> of the rows after it", "<table>", "<tbody><tr></tr></tbody></table>", { TBODY: "0- TR" }],
  ])("says where the place of an empty list is: %s", (_name, before, after, parts) => {
    const got = take(`${before}${emptyList(0)}${after}`, 1, [], "<tr>");
    expect(got).toMatchObject({ html: before + after, lost: false });
    expect(got.parts).toEqual(parts);
  });

  it("puts marks in the <tbody> that the parser makes, also if a row in them is open", () => {
    const got = take(`<table>${mark(0, "<tr><td>x")}<tr></tr></table>`, 1, [""]);
    expect(got).toMatchObject({ lost: false, parts: { TBODY: "0(TR) TR" } });
    expect(got.html).toBe("<table><tbody><tr><td>x</td></tr><tr></tr></tbody></table>");
  });

  it("takes one row for a row that the parser makes two of", () => {
    const { marks } = take(`${numberRow("<a><div>", 0, 0, 1)}</div></a><a></a>`, 0);
    expect(marks.rows.size).toBe(1);
  });
});
