import type { TreeNode } from "../types";
import { elementsIn, firstElementOf, hasAttribute, nameOf, nextElementOf } from "../utils/read-node";
import { takeMarks, type Marks } from "./marks";
import { parsePage } from "../utils/parse-page";
import type { PageMemory } from "./page-memory";
import { pathsTo } from "./patch-plan";
import { render, type RowPlan } from "./render";

/**
 * Notes which element is which row, for each list of a page that shows this tree. Then the
 * first update after a script moved a row does not have to find the rows again, and the
 * rows of a list without a key are known too. It only reads the page.
 */
export function noteRows(page: Element, tree: TreeNode, memory: PageMemory): void {
  // For a tree that stays the same, one empty row stands for all rows of a list.
  const rendered = render(tree, tree, new Map());
  if (rendered.lists.length === 0) return;
  const to = parsePage(page, rendered.html);
  const marks = takeMarks(to, rendered);
  if (!marks.lost) noteIn(page, to, marks, rendered.lists, pathsTo(marks.parts.keys(), to), memory);
}

function noteIn(live: Element, to: Element, marks: Marks, lists: RowPlan[], paths: Set<Node>, memory: PageMemory): void {
  const rows = new Map<TreeNode, (Element | undefined)[]>();
  const inside: [Element, Element][] = [];
  let el = firstElementOf(live);
  for (const wanted of elementsIn(to)) {
    const row = marks.rows.get(wanted);
    if (!row && paths.has(wanted) && el && !hasAttribute(el, "lvt-ignore")) inside.push([el, wanted]);
    let els: (Element | undefined)[] = [];
    if (row) {
      const { now } = lists[row.list];
      els = rows.get(now) ?? new Array(now.d.length).fill(undefined);
      rows.set(now, els);
    }
    for (let i = 0; i < (row?.count ?? 1); i++) {
      if (!el || nameOf(el) !== nameOf(wanted)) return;
      if (row) els[row.first + i] = el;
      el = nextElementOf(el);
    }
  }
  if (el) return;
  if (rows.size > 0) memory.noteRows(live, rows);
  for (const [a, b] of inside) noteIn(a, b, marks, lists, paths, memory);
}
