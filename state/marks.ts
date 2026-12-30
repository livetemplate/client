import { isVoidTag, leadingTag } from "../utils/html-tags";
import {
  contains,
  dataOf,
  findAll,
  firstOf,
  getAttribute,
  insertBefore,
  isElement,
  nameOf,
  nextElementOf,
  nextOf,
  parentOf,
  previousOf,
  removeAttribute,
  removeNode,
  set,
  typeOf,
} from "../utils/read-node";
import type { Rendered } from "./render";

/**
 * The marks that Render writes and Patch takes out. No mark is ever in the page.
 *
 * A random text is in each mark. So an app that writes its own HTML cannot write a
 * mark by accident.
 */
const TOKEN = Math.random().toString(36).slice(2, 10);
const OPEN = `lvt[${TOKEN}:`;
const CLOSE = `lvt]${TOKEN}:`;
const EMPTY = `lvt-${TOKEN}:`;
const KEEP = "data-lvt-keep";
const ROW = "data-lvt-row";

/** The HTML of a slot, with a comment at both ends. It counts as one mark. */
export function mark(n: number, html: string): string {
  return `<!--${OPEN}${n}-->${html}<!--${CLOSE}${n}-->`;
}

/**
 * The place of a list that has no rows any more. It counts as one mark. It is no
 * element, because the parser puts a <tbody> around a <tr>, and a <div> ends a <p>.
 */
export function emptyList(list: number): string {
  return `<!--${EMPTY}${list}-->`;
}

/**
 * One empty row that stands for `count` rows from the row `first` on. `lead` is the
 * HTML of a row up to the name of its element, such as "\n  <li". It counts as one mark.
 */
export function emptyRow(lead: string, list: number, first: number, count: number): string {
  const tag = leadingTag(lead)!;
  const open = `${lead} ${KEEP}="${TOKEN}:${list}:${first}:${count}">`;
  return isVoidTag(tag) ? open : `${open}</${tag}>`;
}

const rowNumber = (list: number, at: number, count: number): string => `${TOKEN}:${list}:${at}:${count}`;

/**
 * The HTML of a row with its number on its element. Only the first row of a run has one,
 * with the count of the rows, and the last row, with the count 0. It counts as no mark.
 */
export function numberRow(html: string, list: number, at: number, count: number): string {
  return html.replace(/<[a-zA-Z][^\s/>]*/, (tag) => `${tag} ${ROW}="${rowNumber(list, at, count)}"`);
}

/** A row of a list, or a run of rows for which an empty one stands. */
export interface RowsPart {
  kind: "rows";
  el: Element;
  list: number;
  first: number;
  count: number;
  /** The element is empty, and the page has the rows. */
  kept: boolean;
}

/** What the elements of one parent come from, in the order of the page. */
export type Part =
  | { kind: "static"; el: Element }
  /** Also a slot without elements, because the page can have some. */
  | { kind: "slot"; slot: number; els: Element[] }
  /** The place of a list without rows. */
  | { kind: "empty"; list: number }
  | RowsPart;

export interface Marks {
  /** For each element with marks in it, all that it holds. */
  parts: Map<Element, Part[]>;
  /** All rows of the lists of Render and all empty rows, also those in a marked slot. */
  rows: Map<Element, RowsPart>;
  /** The parser dropped a mark or a row, or made two rows of one. */
  lost: boolean;
}

/** Removes all marks from the parsed HTML of Render, and says what they said. */
export function takeMarks(root: Element, { slots, lists, marks: wanted }: Pick<Rendered, "slots" | "lists" | "marks">): Marks {
  const parts = new Map<Element, Part[]>();
  let found = 0;
  let lost = false;

  const rows = new Map<Element, RowsPart>();
  const seen = new Set<number>();
  findAll(root, `[${KEEP}],[${ROW}]`).forEach((el) => {
    const row = getAttribute(el, ROW);
    const kept = row === null;
    const value = (row ?? getAttribute(el, KEEP)!).split(":");
    if (value[0] !== TOKEN) return;
    removeAttribute(el, kept ? KEEP : ROW);
    const [list, first, count] = [+value[1], +value[2], +value[3]];
    if (kept) {
      rows.set(el, { kind: "rows", el, list, first, count, kept });
      found++;
      return;
    }
    // The parser can make two elements of one: `<a><div>`.
    if (count === 0 || seen.size === seen.add(list * 2 ** 32 + first).size) return;
    let last: Element | null = el;
    for (let i = 0; last && i < count; i++) {
      if (i > 0) last = nextElementOf(last);
      if (last) rows.set(last, { kind: "rows", el: last, list, first: first + i, count: 1, kept });
    }
    if (count > 1 && (!last || getAttribute(last, ROW) !== rowNumber(list, first + count - 1, 0))) lost = true;
  });

  const marks: Comment[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  // Most updates change only rows, and rows have no comments.
  const hasMarks = slots.length > 0 || lists.some(({ now }) => now.d.length === 0);
  while (hasMarks && walk.nextNode()) {
    const comment = walk.currentNode as Comment;
    if ([OPEN, CLOSE, EMPTY].some((start) => comment.data.startsWith(start))) marks.push(comment);
  }
  const number = ({ data }: Comment): number => Number(data.slice(OPEN.length));
  const spans = new Map<Node, { slot: number; end: Node }>();
  const empty = new Map<Node, number>();
  const opened = new Map<number, Comment>();
  const bodies = new Map<Node, Node | null>();
  for (const comment of marks) {
    const n = number(comment);
    if (comment.data.startsWith(OPEN)) {
      opened.set(n, comment);
      continue;
    }
    if (comment.data.startsWith(EMPTY)) {
      found++;
      intoTableBody(comment, comment, { html: lists[n].old!.s![0] }, bodies);
      empty.set(comment, n);
      continue;
    }
    const open = opened.get(n);
    if (!open) continue;
    found++;
    intoTableBody(open, comment, slots[n], bodies);
    // `<li>x` without an end tag takes the closing mark into the <li>.
    let end: Node | null = comment;
    while (end && end !== root && parentOf(end) !== parentOf(open)) end = parentOf(end);
    if (end && end !== root) spans.set(open, { slot: n, end });
  }

  const parents = new Set<Node | null>();
  for (const mark of [...spans.keys(), ...empty.keys()]) parents.add(parentOf(mark));
  for (const el of rows.keys()) parents.add(parentOf(el));
  for (const parent of parents) parts.set(parent as Element, readParts(parent as Element));
  for (const comment of marks) removeMark(comment);

  return { parts, rows, lost: lost || found !== wanted };

  function readParts(parent: Element): Part[] {
    const read: Part[] = [];
    let span: { slot: number; end: Node } | undefined;
    let els: Element[] = [];
    for (let n = firstOf(parent); n; n = nextOf(n)) {
      const opens = span ? undefined : spans.get(n);
      if (opens) {
        span = opens;
        els = [];
        read.push({ kind: "slot", slot: span.slot, els });
      } else if (isElement(n)) {
        if (span) els.push(n);
        else read.push(rows.get(n) ?? { kind: "static", el: n });
      } else if (!span && empty.has(n)) read.push({ kind: "empty", list: empty.get(n)! });
      if (n === span?.end) span = undefined;
    }
    return read;
  }
}

/**
 * The parser puts a <tr> in a <tbody>, but a mark before the first row stays in the
 * <table>. `before` is the old HTML at this place, and `bodies` has what each <tbody>
 * began with, so that the marks keep their order.
 */
function intoTableBody(
  open: Comment,
  close: Comment,
  before: { readonly html: string },
  bodies: Map<Node, Node | null>
): void {
  const table = parentOf(open);
  if (!table || nameOf(table) !== "TABLE") return;
  let next: Node | null = open;
  let empty = false;
  for (; next && !isElement(next); next = nextOf(next)) empty ||= next === close;
  if (!next || nameOf(next) !== "TBODY") return;
  // The closing mark can be in a row that is still open.
  const inBody = contains(next, close);
  // With an empty slot, both marks are before the body, and the row that went was in it.
  if (!inBody && !(empty && /^\s*<tr[\s>]/i.test(before.html))) return;
  if (!bodies.has(next)) bodies.set(next, firstOf(next));
  const first = bodies.get(next)!;
  insertBefore(next, open, first);
  if (!inBody) insertBefore(next, close, first);
}

/** Takes out a mark. The texts around it become one, as in the page. */
function removeMark(comment: ChildNode): void {
  const before = previousOf(comment);
  const after = nextOf(comment);
  removeNode(comment);
  if (before && after && typeOf(before) === Node.TEXT_NODE && typeOf(after) === Node.TEXT_NODE) {
    set(before, "nodeValue", dataOf(before)! + dataOf(after)!);
    removeNode(after);
  }
}
