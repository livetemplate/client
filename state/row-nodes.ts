import type { TreeNode } from "../types";
import { cloneOf, documentOf, elementsIn, insertBefore, isElement, nodesIn, parseIn } from "../utils/read-node";
import { chooseAsNew } from "../utils/select-choice";
import type { RowsPart } from "./marks";
import { fullHTML, textsAround, type RowPlan } from "./render";
import type { RowForm } from "./row-element";

/**
 * The elements of some rows of a list. A row without an end tag has the text before the
 * next row in it, so one more row is parsed. All rows have the same text before them.
 */
export function rowElements({ s, d, m }: TreeNode, form: RowForm, parent: Element, rows: number[]): Element[] {
  if (rows.length === 0) return [];
  const wanted = rows.map((i) => d[i]);
  if (form.open) wanted.push(wanted[0]);
  return elementsIn(parseIn(parent, fullHTML({ s, m, d: wanted }))).slice(0, rows.length);
}

/** What is between a row and the one before it. In a row without an end tag it is in that row. */
export function textsBefore({ s, d }: TreeNode, i: number, form: RowForm, parent: Element): ChildNode[] {
  const html = form.open ? "" : textsAround(d[i - 1], s!, form).end + textsAround(d[i], s!, form).lead;
  if (html === "") return [];
  if (/^\s*$/.test(html) && !html.includes("\r")) return [documentOf(parent).createTextNode(html)];
  const row = `<${form.tag}></${form.tag}>`;
  return nodesIn(parseIn(parent, row + html + row)).filter((n) => !isElement(n));
}

/** A copy of an element of the new HTML, with the rows for which an empty one stands. `open`: the elements that have one. */
export function inFullOf(to: Element, lists: RowPlan[], rows: Map<Element, RowsPart>, open: Set<Node>): Element {
  if (!open.has(to)) return to;
  const copy = cloneOf(to, false) as Element;
  for (const n of nodesIn(to)) {
    const row = rows.get(n as Element);
    if (row?.kept) {
      const { now, form } = lists[row.list];
      const each = rowElements(now, form, to, Array.from({ length: row.count }, (_, i) => row.first + i));
      each.forEach((el, i) => {
        if (i > 0) for (const text of textsBefore(now, row.first + i, form, to)) insertBefore(copy, text, null);
        insertBefore(copy, el, null);
      });
    } else {
      const inside = isElement(n) && open.has(n) ? inFullOf(n, lists, rows, open) : cloneOf(n, true);
      insertBefore(copy, inside, null);
    }
  }
  chooseAsNew(copy);
  return copy;
}
