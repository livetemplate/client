import type { RuleDecision, TreeNode } from "../types";
import { decodeKey } from "../utils/decode-key";
import { keyAttribute, type KeyAttribute } from "../utils/node-key";
import {
  afterElement, CONTENT, dropsLineBreak, forgetPieces, isOnlyText, pieceOf, scan, scanStatic, TEXT, type Context,
} from "./html-scanner";
import { emptyList, emptyRow, mark, numberRow } from "./marks";
import { isList, rowKey, type Merged } from "./merge";
import { rowForm, rowsAreElements, type RowForm } from "./row-element";

/** A list of which Patch must know the rows, old and new. */
export interface RowPlan {
  /** The list in the old tree. Undefined if the place had no list. */
  old: TreeNode | undefined;
  now: TreeNode;
  /** For each new row, its place in `old`, or -1. */
  from: number[];
  /** The attribute with the key. Undefined if the key is made from the content. */
  key: KeyAttribute | undefined;
  form: RowForm;
  /** The operations of the update changed it, and it is directly in the template of the page. */
  isTop: boolean;
  /** It is in a row of another list. */
  isInRow: boolean;
}

export interface SlotBefore {
  readonly html: string;
  /** How many elements are at the top of it, if the HTML shows that. */
  elements: number | undefined;
}

export interface Rendered {
  html: string;
  /** The old HTML of each marked slot, by the number in its mark. */
  slots: SlotBefore[];
  /** By the number in the rows and in the empty rows. */
  lists: RowPlan[];
  /** The number of marks and empty rows in `html`. */
  marks: number;
  /** Only rows of lists differ that are directly in the template of the page. */
  onlyRows: boolean;
  /** No tree was before it. */
  isFirst: boolean;
  /** For each list that operations changed: which of its rows are in `html`. */
  rules: RuleDecision[];
}

/**
 * Render: the HTML of a tree, without side effects. With the old tree it marks the
 * slots whose elements can be others now, and numbers the rows of each list that
 * changed. All else has the same elements as before, so its place says which one it is.
 *
 * With the `changes` of Merge it does not write a row that stays the same. One empty
 * row stands for each run of them.
 */
export function render(tree: TreeNode, old?: TreeNode, changes?: Merged["lists"]): Rendered {
  forgetPieces();
  const writer = new Writer(tree, changes);
  const { slots, lists } = writer;
  const html = old ? writer.part(tree, old, false) : fullHTML(tree);
  // It looks at the rows of each list, so the first update of the page does not have to.
  if (!old) placeAfter(CONTENT, tree);
  // A list in an attribute, or one whose rows are not one element each, has no row that Patch knows.
  const planned = new Set<unknown>(lists.map(({ now }) => now));
  const onlyRows = !!old && !!changes && Object.keys(tree).every((at) => tree[at] === old[at] || (changes.has(tree[at]) && planned.has(tree[at])));
  return { html, slots, lists, marks: writer.marks, onlyRows, isFirst: !old, rules: old ? writer.rules() : [] };
}

/** The HTML without marks, for a record or a listener. */
export function fullHTML(node: unknown): string {
  if (typeof node === "string") return node;
  if (node === null || node === undefined) return "";
  if (typeof node !== "object") return String(node);
  const { s: statics, d: rows } = node as TreeNode;
  if (!Array.isArray(statics)) return "";
  if (!Array.isArray(rows)) return rowHTML(node, statics);
  let html = "";
  for (const row of rows) html += rowHTML(row, statics);
  return html;
}

/** The HTML of one row, from the statics of its list. `start` can stand for the first of them. */
export function rowHTML(row: any, statics: string[], start = statics[0] ?? ""): string {
  let html = start;
  for (let i = 1; i < statics.length; i++) html += fullHTML(row[i - 1]) + statics[i];
  return html;
}

/** The HTML before and after the element of a row. */
export function textsAround(row: any, statics: string[], form: RowForm): { lead: string; end: string } {
  if (!form.varies) return form;
  const html = rowHTML(row, statics);
  const last = scan(form.around, html).tokens.filter(({ tag }) => tag !== TEXT).pop();
  return { lead: html.slice(0, html.indexOf("<")), end: html.slice(html.length - (last?.left ?? 0)) };
}

function isPart(value: any): value is TreeNode {
  return value !== null && typeof value === "object" && Array.isArray(value.s);
}

function sameTexts(a: string[], b: string[]): boolean {
  return a === b || (a.length === b.length && a.every((text, i) => text === b[i]));
}

class Writer {
  readonly slots: SlotBefore[] = [];
  readonly lists: RowPlan[] = [];
  marks = 0;

  /** Where the new and the old HTML are. A branch can end in a tag, so they can differ. */
  private now = CONTENT;
  private then = CONTENT;

  private isInRow = false;

  /** The lists of which only the rows that changed are written. */
  private readonly short = new Set<TreeNode>();

  constructor(private readonly tree: TreeNode, private readonly changes?: Merged["lists"]) {}

  /** By the list y of core's inspect/stages.json. */
  rules(): RuleDecision[] {
    const planned = new Set(this.lists.map(({ now }) => now));
    return Array.from(this.changes ?? [], ([list, { at }]) => ({
      rule: !planned.has(list) ? "y1" : this.short.has(list) ? "y3" : "y2",
      at,
      applied: true,
      because: "",
    }));
  }

  /** `inText`: the template has a text beside the slot. */
  part(value: any, old: any, inText: boolean): string {
    if (typeof value === "string" && value === old && this.now === this.then && isOnlyText(this.now, value)) return value;
    if (isPart(value) && isPart(old) && !value.d && !old.d && sameTexts(value.s!, old.s!)) {
      return this.slotsOf(value, old, value.s!);
    }
    const { now: start, then } = this;
    const isContent = start.inContent && then.inContent;
    let html: string | undefined;
    if (isContent && isList(value) && (value !== old || this.changes)) {
      html = this.list(value, isList(old) ? old : undefined);
      if (html !== undefined && isList(old)) return html;
    }
    html ??= fullHTML(value);
    this.now = placeAfter(start, value);
    this.then = value === old && start === then ? this.now : placeAfter(then, old);
    if (value === old || !isContent || !this.now.inContent || !this.then.inContent) return html;
    if (dropsLineBreak(start) && (html === "" || html.startsWith("\n"))) return html;
    // A mark is quicker than a look at all the rows of two lists.
    if (isList(value) && isList(old)) return this.mark(html, { get html() { return fullHTML(old); }, elements: undefined });
    const before = fullHTML(old);
    if (html === before || sameElements(start, html, then, before, inText)) return html;
    const elements = before.includes("<") ? pieceOf(then, before).elements : 0;
    return this.mark(html, { html: before, elements });
  }

  private slotsOf(node: any, old: any, statics: string[], start = statics[0] ?? ""): string {
    let html = start;
    if (statics.length) this.goOn(statics, 0);
    for (let i = 1; i < statics.length; i++) {
      const before = statics[i - 1];
      const inText = (before !== "" && !before.endsWith(">")) || /^[^<]/.test(statics[i]);
      html += this.part(node[i - 1], old[i - 1], inText) + statics[i];
      this.goOn(statics, i);
    }
    return html;
  }

  /** Over a static text. */
  private goOn(statics: string[], i: number): void {
    const { now, then } = this;
    this.now = scanStatic(now, statics, i).end;
    this.then = now === then ? this.now : scan(then, statics[i]).end;
  }

  private mark(html: string, before: SlotBefore): string {
    this.marks++;
    return mark(this.slots.push(before) - 1, html);
  }

  /** Undefined for a list of which Patch cannot count the rows. */
  private list(list: TreeNode, old: TreeNode | undefined): string | undefined {
    const rows: any[] = list.d;
    const before: any[] = old?.d ?? [];
    if (rows.length + before.length === 0) return old && "";
    // The parser drops a line break after the <pre> only if no mark is before it.
    if (rows.length === 0 && dropsLineBreak(this.now)) return undefined;
    if (this.now.loose.length + this.then.loose.length > 0) return undefined;
    const statics = rows.length ? list.s! : old!.s!;
    const form = rowForm(statics, this.now);
    const oldForm = before.length ? rowForm(old!.s!, this.then) : form;
    if (!form || !oldForm || (old && !rowsAreElements(old, oldForm))) return undefined;
    const from = this.placesOf(list, before, form.tag === oldForm.tag ? old : undefined);
    if (!rowsAreElements(list, form, old, from)) return undefined;

    const isTop = !!this.changes?.has(list) && Object.values(this.tree).includes(list);
    const number = this.lists.push({ old, now: list, from, key: keyAttribute(statics), form, isTop, isInRow: this.isInRow }) - 1;
    if (rows.length === 0) {
      this.marks++;
      this.short.add(list);
      return emptyList(number);
    }
    const sameStatics = before.length > 0 && sameTexts(list.s!, old!.s!);
    const now = afterElement(this.now);
    const then = afterElement(this.then);
    // In other elements than before, the parser can make something else of the same row.
    const leavesOut = this.changes && sameStatics && now === then;
    if (leavesOut) this.short.add(list);
    // The text after the list is in a last row without an end tag.
    const [last, lastBefore] = form.open ? [rows.length - 1, before.length - 1] : [-1, -1];
    const stays = (i: number): boolean =>
      from[i] >= 0 && rows[i] === before[from[i]] && i !== last && from[i] !== lastBefore;

    const { isInRow } = this;
    this.isInRow = true;
    let html = "";
    for (let i = 0; i < rows.length; ) {
      const kept = i;
      if (leavesOut) while (i < rows.length && stays(i)) i++;
      if (i > kept) {
        this.marks++;
        const { lead } = textsAround(rows[kept], statics, form);
        const { end } = textsAround(rows[i - 1], statics, form);
        html += lead + emptyRow(`<${form.tag}`, number, kept, i - kept) + end;
      }
      // What comes before this row is in the row before it, if that one is open.
      let start = form.open && i > kept ? statics[0].slice(form.lead.length) : statics[0];
      const first = i;
      let end = i;
      while (end < rows.length && !(leavesOut && stays(end))) end++;
      for (; i < end; i++) {
        const row = rows[i];
        const was = sameStatics && from[i] >= 0 ? before[from[i]] : undefined;
        const text = was ? this.slotsOf(row, was, statics, start) : rowHTML(row, statics, start);
        if (i === first) html += numberRow(text, number, i, end - i);
        else html += i === end - 1 ? numberRow(text, number, i, 0) : text;
        [this.now, this.then] = [now, then];
        start = statics[0];
      }
    }
    this.isInRow = isInRow;
    [this.now, this.then] = [now, then];
    return html;
  }

  /** The place in the old list of each row. Merge knows most of them, and the key the others. */
  private placesOf(list: TreeNode, before: any[], old: TreeNode | undefined): number[] {
    const rows: any[] = list.d;
    if (list === old) return rows.map((_, i) => i);
    if (!old) return rows.map(() => -1);
    if (hasHashes(rows, list) && hasHashes(before, old)) return placesByContent(rows, before);
    const change = this.changes?.get(list);
    const known = change?.old === old;
    const from = known ? change!.from.slice() : rows.map(() => -1);
    const keyOf = (row: any) => rowKey(row, list.m?.idKey);
    const oldKeyOf = (row: any) => rowKey(row, old.m?.idKey);
    const same = (row: any, was: any) => row === was || keyOf(row) === oldKeyOf(was);
    if (!known) {
      let [end, oldEnd] = [rows.length, before.length];
      let start = 0;
      while (start < end && start < oldEnd && same(rows[start], before[start])) from[start] = start++;
      while (end > start && oldEnd > start && same(rows[end - 1], before[oldEnd - 1])) from[--end] = --oldEnd;
    }
    const free = new Uint8Array(before.length).fill(1);
    let placed = 0;
    for (const place of from) {
      if (place >= 0) {
        free[place] = 0;
        placed++;
      }
    }
    if (placed === rows.length || placed === before.length) return from;

    // Rows with one key pair in order.
    const places = new Map<string | undefined, number>();
    const next: number[] = [];
    for (let j = before.length - 1; j >= 0; j--) {
      if (!free[j]) continue;
      const key = oldKeyOf(before[j]);
      next[j] = places.get(key) ?? -1;
      places.set(key, j);
    }
    from.forEach((place, i) => {
      if (place >= 0) return;
      const key = keyOf(rows[i]);
      const j = places.get(key) ?? -1;
      if (j < 0) return;
      from[i] = j;
      places.set(key, next[j]);
    });
    return from;
  }
}

const HASH = /^[0-9a-f]{12}(-\d+)?$/;

/** Whether core knows the rows only by their content. The hash of a second equal row ends in "-2". */
function hasHashes(rows: any[], { m, s }: TreeNode): boolean {
  if (m?.idKey !== "_k" || keyAttribute(s ?? [])) return false;
  return rows.length === 0 || HASH.test(rowKey(rows[0], "_k")!);
}

/**
 * The place in the old list of each row of a list without a key. Core sends a new row at the
 * end and takes one away, but the user sees that a line in the middle got a text. So its
 * operations do not say which row is which. Rows that are equal pair from both ends of the
 * list, and between rows whose content is there one time.
 */
function placesByContent(rows: any[], before: any[]): number[] {
  const from: number[] = new Array(rows.length).fill(-1);
  const hashOf = (row: any): string => {
    const key = rowKey(row, "_k")!;
    const end = key.indexOf("-");
    return end < 0 ? key : key.slice(0, end);
  };
  const same = (i: number, j: number): boolean => rows[i] === before[j] || hashOf(rows[i]) === hashOf(before[j]);
  const parts: [start: number, end: number, oldStart: number, oldEnd: number][] = [[0, rows.length, 0, before.length]];
  for (let part = parts.pop(); part; part = parts.pop()) {
    let [start, end, oldStart, oldEnd] = part;
    while (start < end && oldStart < oldEnd && same(start, oldStart)) from[start++] = oldStart++;
    while (start < end && oldStart < oldEnd && same(end - 1, oldEnd - 1)) from[--end] = --oldEnd;
    if (start === end || oldStart === oldEnd) continue;
    // -1 for a content that is there more than one time.
    const places = new Map<string, number>();
    for (let j = oldStart; j < oldEnd; j++) places.set(hashOf(before[j]), places.has(hashOf(before[j])) ? -1 : j);
    const seen = new Map<string, number>();
    for (let i = start; i < end; i++) seen.set(hashOf(rows[i]), seen.has(hashOf(rows[i])) ? -1 : i);
    const pairs: [number, number][] = [];
    for (const [hash, i] of seen) {
      const j = places.get(hash) ?? -1;
      if (i >= 0 && j >= 0) pairs.push([i, j]);
    }
    pairs.sort(([a], [b]) => a - b);
    for (const [i, j] of pairs) from[i] = j;
    if (pairs.every(([, j], n) => n === 0 || pairs[n - 1][1] < j)) {
      if (pairs.length === 0) continue;
      let [i, j] = [start, oldStart];
      for (const [next, oldNext] of [...pairs, [end, oldEnd]]) {
        if (i < next && j < oldNext) parts.push([i, next, j, oldNext]);
        [i, j] = [next + 1, oldNext + 1];
      }
      continue;
    }
    // A sort: the others pair in their order.
    const paired = new Set(pairs.map(([, j]) => j));
    const others = new Map<string, number[]>();
    for (let j = oldEnd - 1; j >= oldStart; j--) {
      const hash = hashOf(before[j]);
      if (paired.has(j)) continue;
      const all = others.get(hash);
      if (all) all.push(j);
      else others.set(hash, [j]);
    }
    for (let i = start; i < end; i++) if (from[i] < 0) from[i] = others.get(hashOf(rows[i]))?.pop() ?? -1;
  }
  return from;
}

/** Whether a slot has elements with the same names as before, so that they pair without a mark. */
function sameElements(now: Context, html: string, then: Context, before: string, inText: boolean): boolean {
  if (!html.includes("<") && !before.includes("<")) return inText || (html !== "" && before !== "");
  if (html === "" || before === "") return false;
  const { shape } = pieceOf(now, html);
  return shape !== undefined && shape === pieceOf(then, before).shape;
}

/** The place after the HTML of a value. */
function placeAfter(place: Context, value: any): Context {
  if (value === null || value === undefined) return place;
  if (typeof value !== "object") {
    const html = String(value);
    return isOnlyText(place, html) ? place : pieceOf(place, html).end;
  }
  if (!isPart(value)) return place;
  if (!isList(value)) return placeAfterParts(place, value, value.s!);
  if (place.inContent && value.d.length > 0) {
    const form = rowForm(value.s!, place);
    if (form && rowsAreElements(value, form)) return afterElement(place);
  }
  return value.d.reduce((at: Context, row: any) => placeAfterParts(at, row, value.s!), place);
}

function placeAfterParts(place: Context, values: any, statics: string[]): Context {
  for (let i = 0; i < statics.length; i++) {
    place = scanStatic(place, statics, i).end;
    if (i < statics.length - 1) place = placeAfter(place, values[i]);
  }
  return place;
}

/** The nodes that have no list with keys in `id`. */
const withoutIds = new WeakSet<object>();

/** The ids of the rows of each list whose key is `id`. `lists` is what Merge changed. */
export function rowIdsOf(tree: TreeNode, lists?: Merged["lists"]): Set<string> {
  const ids = new Set<string>();
  noteRowIds(tree, ids, lists);
  return ids;
}

/** True if there is a list with keys in `id`. */
function noteRowIds(node: any, ids: Set<string>, lists: Merged["lists"] | undefined): boolean {
  if (!isPart(node) || withoutIds.has(node)) return false;
  const found = Array.isArray(node.d) ? noteRows(node, ids, lists) : noteSlots(node, node.s!.length, ids, lists);
  if (!found) withoutIds.add(node);
  return found;
}

function noteRows(node: TreeNode, ids: Set<string>, lists: Merged["lists"] | undefined): boolean {
  const statics = node.s!;
  const change = lists?.get(node);
  const seen = change && withoutIds.has(change.old) && change.old.s === statics ? change : undefined;
  const idKey = node.m?.idKey;
  const attribute = keyAttribute(statics);
  const maybe = attribute ? attribute === "id" : idKey === "_k";
  let found = false;
  node.d.forEach((row: any, i: number) => {
    if (seen && row === seen.old.d[seen.from[i]]) return;
    if (maybe && (attribute || keyAttributeInside(row, statics) === "id")) {
      const key = rowKey(row, idKey);
      if (key) ids.add(decodeKey(key));
      found = true;
    }
    if (noteSlots(row, statics.length, ids, lists)) found = true;
  });
  return found;
}

function noteSlots(values: any, count: number, ids: Set<string>, lists: Merged["lists"] | undefined): boolean {
  let found = false;
  for (let i = 0; i < count - 1; i++) {
    if (typeof values[i] === "object" && noteRowIds(values[i], ids, lists)) found = true;
  }
  return found;
}

/**
 * The attribute that holds the key of a row, from the one part of the row that is
 * a block: core finds the key in an {{if}}, a {{with}} or a template too.
 */
function keyAttributeInside(row: any, statics: string[]): KeyAttribute | undefined {
  let block: any;
  for (let i = 0; i < statics.length - 1; i++) {
    const value = row?.[i];
    if (!value || typeof value !== "object") continue;
    if (block) return undefined;
    block = value;
  }
  if (!Array.isArray(block?.s)) return undefined;
  return keyAttribute(block.s) ?? keyAttributeInside(block, block.s);
}
