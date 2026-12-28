import type { TreeNode } from "../types";
import { parseIn } from "../utils/parse-page";
import { documentOf, elementsIn, isElement, nodesIn } from "../utils/read-node";
import { fullHTML, textsAround } from "./render";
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
